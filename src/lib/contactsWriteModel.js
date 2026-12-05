/**
 * Every contact / company write of the app goes through src/lib/contactsWrite.js, which sends it to Firestore or to
 * the VPS API (server/) per sub-account, with the same flag as the reads (contactsApiModel.contactsBackendFor).
 * This file is the pure part (no Firebase, no "@/" imports; tests/contacts-write.test.js loads it):
 *
 *   createContactsWriter({ backendFor, firestore, postgres })   the router: each call goes to firestore[name] or
 *       postgres[name] by the sub-account's backend. Both implement the same methods (WRITE_METHODS).
 *   pgWriter(api, { now })   the PostgreSQL implementation, on the HTTP calls of contactsApi.js (injected).
 *   toApiPatch(patch)        a Firestore-style update (dotted custom_fields.<id>, arrayUnion / arrayRemove on tags,
 *                            deleteField) -> { body, tags } for the API.
 *   isPgJobId(id)            ids of API jobs ("job_...") vs Firestore BulkAction ids (20 letters / digits).
 *   followJob(...)           follows an API job like bulkActions.followBulkAction follows a BulkAction record.
 */
import { parseStart } from "./bulkScheduleModel.js";

export const WRITE_METHODS = [
  "createContact", "updateContact", "deleteContact", "changeContactTags",
  "createCompany", "updateCompany", "deleteCompany",
  "mergeContacts",
  "startContactsJob", "startTagJob",
  "listRecycleBin", "recycleBinSummary", "restoreContacts", "purgeContacts", "startRecycleBinJob",
  "importTransport",
];

/** The router. backendFor(accountId) -> "postgres" | "firestore". Methods take accountId first, or { accountId }. */
export function createContactsWriter({ backendFor, firestore, postgres }) {
  const out = {};
  for (const name of WRITE_METHODS) {
    out[name] = (first, ...rest) => {
      const accountId = first && typeof first === "object" ? first.accountId : first;
      const impl = backendFor(accountId) === "postgres" ? postgres : firestore;
      if (typeof impl?.[name] !== "function") throw new Error(`${name} is not available for this sub-account.`);
      return impl[name](first, ...rest);
    };
  }
  out.backendFor = backendFor;
  return out;
}

export const isPgJobId = (id) => typeof id === "string" && id.startsWith("job_");

/** A Firestore FieldValue sentinel's kind ("arrayUnion", "deleteField", ...) or null. */
export function fieldValueKind(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const m = v._methodName || v.methodName;
  if (typeof m !== "string") return null;
  return m.replace(/^FieldValue\./, "");
}
const fieldValueElements = (v) => (Array.isArray(v?._elements) ? v._elements : Array.isArray(v?.elements) ? v.elements : []);

const MERGE_PATHS = ["custom_fields.", "dnd_settings."];

/**
 * A Firestore-style patch -> { body, tags: { add, remove } | null } for PATCH /contacts/:id (+ POST .../tags).
 * deleteField() clears the field (null); serverTimestamp() is left out (the server stamps updated_at itself); a
 * `dnd` map (some pages wrote the channel map there) becomes the boolean the API keeps; Dates become ISO text.
 * Throws for what the API cannot apply (another dotted path, arrayUnion on a field other than tags, increment).
 */
export function toApiPatch(patch = {}) {
  const body = {};
  let tags = null;
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === undefined || k === "updated_at" || k === "id") continue;
    if (k.includes(".") && !MERGE_PATHS.some((p) => k.startsWith(p))) throw new Error(`${k} cannot be saved for this sub-account.`);
    const kind = fieldValueKind(v);
    if (kind) {
      if (kind === "deleteField") body[k] = null;
      else if (kind === "serverTimestamp") continue;
      else if ((kind === "arrayUnion" || kind === "arrayRemove") && k === "tags") {
        tags ||= { add: [], remove: [] };
        tags[kind === "arrayUnion" ? "add" : "remove"].push(...fieldValueElements(v).map(String));
      } else throw new Error(`${k} cannot be saved this way for this sub-account (${kind}).`);
      continue;
    }
    if (v instanceof Date) body[k] = v.toISOString();
    else if (k === "dnd" && v && typeof v === "object") body[k] = Boolean(v.all);
    else body[k] = v;
  }
  return { body, tags };
}

/** A contact from the API's Recycle Bin list as a row of the Recycle Bin page (functions/src/recycleBin/model.js). */
export function binRow(c, { now = Date.now(), retentionDays = 30 } = {}) {
  const name = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || c.phone || "Unnamed contact";
  const at = Date.parse(c.deleted_at || "");
  const daysLeft = Number.isFinite(at) ? Math.max(0, Math.ceil((at + retentionDays * 86400000 - now) / 86400000)) : retentionDays;
  return {
    id: c.id, contact_id: c.id, name, email: c.email || "", phone: c.phone || "", company: c.company || "",
    deleted_at: c.deleted_at || null, deleted_by: c.deleted_by_name || c.deleted_by || "", via: c.deleted_via || "manual",
    bulk_action_id: c.delete_action_id || null, days_left: daysLeft,
  };
}

/** The bulk dialogs' schedule -> what the API takes ({ mode: "now" } | { mode: "scheduled", start_at }). */
export function apiSchedule(schedule) {
  if (!schedule || schedule.mode === "now") return null;
  if (schedule.mode === "scheduled") {
    const t = schedule.start_at ? Date.parse(schedule.start_at) : parseStart(schedule.start_local, schedule.tz);
    if (!Number.isFinite(t)) throw new Error("Pick when it should run.");
    return { mode: "scheduled", start_at: new Date(t).toISOString() };
  }
  throw new Error("Sending in batches (drip) is not available for this sub-account yet. Run it now or at one time.");
}

const RUNNING = ["queued", "preparing", "scheduled", "in_progress", "paused"];

/**
 * Follows an API job: onUpdate(record) on every change; resolves with the final record (null when it can't be read).
 * getJob(id) -> record; subscribe(accountId, fn) -> unsubscribe (the SSE stream; job events have entity_type "job").
 * A slow poll covers a stream that is down. `.stop()` on the promise ends the watch (the job carries on).
 */
export function followJob(actionId, onUpdate, { getJob, subscribe, pollMs = 4000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let stop = () => {};
  const done = new Promise((resolve) => {
    let finished = false;
    let off = null;
    let timer = null;
    let inFlight = false;
    const end = (v) => {
      if (finished) return;
      finished = true;
      clearTimer(timer);
      off?.();
      resolve(v);
    };
    const load = async () => {
      if (finished || inFlight) return;
      inFlight = true;
      try {
        const j = await getJob(actionId);
        if (finished) return;
        if (!j) return end(null);
        if (!off && subscribe && j.sub_account_id) {
          off = subscribe(j.sub_account_id, (ev) => { if (ev.type === "resync" || (ev.entity_type === "job" && ev.entity_id === actionId)) load(); });
        }
        try { onUpdate?.(j); } catch (e) { console.warn("Bulk action watcher failed:", e); }
        if (!RUNNING.includes(j.status)) return end(j);
      } catch {
        return end(null);
      } finally {
        inFlight = false;
      }
      clearTimer(timer);
      timer = setTimer(load, pollMs);
    };
    load();
    stop = () => end(null);
  });
  done.stop = () => stop();
  return done;
}

/** The rows in parts of at most `maxRows` rows and `maxBytes` of JSON (what one call carries). */
export function partsOf(rows, { maxRows = 1000, maxBytes = 900 * 1000 } = {}) {
  const parts = [];
  let cur = [];
  let size = 2;
  for (const r of rows) {
    const n = JSON.stringify(r).length + 1;
    if (cur.length && (cur.length >= maxRows || size + n > maxBytes)) {
      parts.push(cur);
      cur = [];
      size = 2;
    }
    cur.push(r);
    size += n;
  }
  if (cur.length) parts.push(cur);
  return parts;
}

/**
 * The PostgreSQL implementation of the write methods. api: the pg* functions of contactsApi.js (pgCreateContact,
 * pgUpdateContact, ...). Same arguments and answers as the Firestore implementation in contactsWrite.js.
 */
export function pgWriter(api, { now = () => Date.now() } = {}) {
  const jobAnswer = (r) => ({ actionId: r.total || r.status !== "completed" ? r.actionId : null, total: r.total, title: r.title, status: r.status, batches: 1 });
  return {
    createContact: (accountId, data) => api.pgCreateContact(accountId, toApiPatch(data).body),
    async updateContact(accountId, id, patch) {
      const { body, tags } = toApiPatch(patch);
      let contact = null;
      if (tags && (tags.add.length || tags.remove.length)) contact = await api.pgChangeContactTags(accountId, id, tags);
      if (Object.keys(body).length) contact = await api.pgUpdateContact(accountId, id, body);
      return contact || { id, ...body };
    },
    deleteContact: async (accountId, id) => { await api.pgDeleteContact(accountId, id); return true; },
    changeContactTags: (accountId, id, { add = [], remove = [] } = {}) => (add.length || remove.length ? api.pgChangeContactTags(accountId, id, { add, remove }) : null),

    createCompany: (accountId, data) => api.pgCreateCompany(accountId, toApiPatch(data).body),
    async updateCompany(accountId, id, patch) {
      const { body } = toApiPatch(patch);
      return Object.keys(body).length ? api.pgUpdateCompany(accountId, id, body) : { id };
    },
    deleteCompany: async (accountId, id) => { await api.pgDeleteCompany(accountId, id); return true; },

    mergeContacts: ({ accountId, primaryId, duplicateIds, fieldChoices }) => api.pgMergeContacts(accountId, { primaryId, duplicateIds, fieldChoices }),

    async startContactsJob({ accountId, op, contactIds, spec = null, params = null, origin = "contacts", schedule = null }) {
      // add_to_workflow / remove_from_workflow / export / verify_email run as server jobs too (server/src/jobs/contactParityHandlers.js).
      // `spec`: "Select all" on a filtered list / smart list - the server works out every match (no id list to send).
      const s = apiSchedule(schedule);
      const who = spec ? { spec } : { ids: contactIds };
      return jobAnswer(await api.pgStartContactsJob(accountId, { op, ...who, params, origin, ...(s ? { schedule: s } : {}) }));
    },
    async startTagJob({ accountId, op, tag = null, to = null, tags = null }) {
      const r = await api.pgStartTagJob(accountId, op === "rename" ? { op, tag, to } : { op, tags });
      return { actionId: r.actionId, total: r.total, title: r.title };
    },

    async listRecycleBin({ accountId, q = "", bulkActionId = "", cursor = "", limit = 50 }) {
      const r = await api.pgListRecycleBin(accountId, { q, cursor, limit, bulkActionId });
      return { ...r, items: (r.items || []).map((c) => binRow(c, { now: now() })) };
    },
    async recycleBinSummary(accountId) {
      const r = await api.pgListRecycleBin(accountId, { limit: 1 });
      return { total: r.total || 0, retention_days: 30 };
    },
    async restoreContacts(accountId, ids) {
      const list = [...new Set(ids)];
      const r = await api.pgRestoreContacts(accountId, list);
      const restored = (r.restored || []).length;
      return { restored, already: 0, missing: list.length - restored, failed: 0, names: [] };
    },
    async purgeContacts(accountId, ids) {
      const r = await api.pgPurgeContacts(accountId, [...new Set(ids)]);
      return { deleted: (r.purged || []).length };
    },
    async startRecycleBinJob({ accountId, op, ids = null, bulkActionId = null }) {
      const r = await api.pgStartRecycleBinJob(accountId, { op, ...(ids ? { ids: [...new Set(ids)] } : {}), ...(bulkActionId ? { bulkActionId } : {}) });
      return { actionId: r.total ? r.actionId : null, total: r.total, title: r.title };
    },

    /** The calls an import makes (backgroundImport.js / serverImport.js): start, rows, commit, cancel. */
    importTransport(accountId, kind) {
      return {
        start: async (start) => {
          const r = await api.pgStartImport(accountId, { kind, ...start });
          return { actionId: r.actionId, total: r.total };
        },
        rows: (actionId, part, rows) => api.pgImportRows(accountId, actionId, part, rows),
        commit: async (actionId, parts) => {
          const r = await api.pgCommitImport(accountId, actionId, parts);
          return { total: r.total };
        },
        cancel: (actionId) => api.pgCancelJob(accountId, actionId),
      };
    },
  };
}
