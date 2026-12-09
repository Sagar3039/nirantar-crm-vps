/**
 * The VPS API for contacts and companies (server/, PostgreSQL), used only for sub-accounts the feature flag moves
 * (contactsApiModel.contactsBackendFor). Same Firebase sign-in: every call sends the user's Firebase ID token.
 * Live updates: one Server-Sent-Events stream per sub-account (shared by every listener on the page); the stream
 * sends ids only and the listeners read the records again through the API.
 */
import { auth } from "@/lib/firebase";
import { apiError, apiUrl, browserTimeZoneName, contactsBackendFor, jobFilters, specToQuery } from "@/lib/contactsApiModel";
import { importListKey } from "@/lib/smartListFilter";
import { backendEnv } from "./backendEnv.js";

// One backend switch for every module (src/lib/backendEnv.js): the runtime list served by the API.
const env = backendEnv;
const BASE = env.VITE_CRM_API_URL || "";

export const usesPostgres = (accountId) => contactsBackendFor(accountId, env) === "postgres";

async function request(method, path, { query, body } = {}) {
  const user = auth.currentUser;
  if (!user) throw apiError(401, { error: { message: "You must be signed in." } });
  const token = await user.getIdToken();
  const res = await fetch(apiUrl(BASE, path, query), {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, data);
  return data;
}

const acc = (accountId) => `/v1/accounts/${encodeURIComponent(accountId)}`;

/** One page of the Contacts list (search, quick filters, smart list, condition groups: all on the server). -> { contacts, nextCursor, total?, unsupported } */
export async function pgContactsPage(accountId, spec, { cursor = null, pageSize = 20, withTotal = false } = {}) {
  const plan = specToQuery(spec, { importListKey });
  if (plan.none) return { contacts: [], nextCursor: null, total: 0, unsupported: [] };
  if (plan.ids) {
    const all = plan.ids;
    const start = cursor ? Number(cursor) : 0;
    const part = all.slice(start, start + pageSize);
    const found = await pgContactsByIds(accountId, part);
    return { contacts: part.map((id) => found.get(id)).filter(Boolean), nextCursor: start + pageSize < all.length ? String(start + pageSize) : null, total: all.length, unsupported: plan.unsupported };
  }
  // POST: condition groups can be larger than a query string.
  const { sort, direction, ...filters } = plan.query;
  const r = await request("POST", `${acc(accountId)}/contacts/list`, { body: { filters, sort, direction, limit: pageSize, cursor, total: withTotal } });
  return { ...r, unsupported: plan.unsupported };
}

/** contactsQuery on the VPS (server/src/app.js POST .../contacts/query): select all, export, list counts, tag facets. */
export const pgContactsQuery = (accountId, payload) => request("POST", `${acc(accountId)}/contacts/query`, { body: { ...payload, tz: browserTimeZoneName() } });

export async function pgCountContacts(accountId, query = {}) {
  return (await request("GET", `${acc(accountId)}/contacts/count`, { query })).total;
}

export async function pgSearchContacts(accountId, term, { max = 20 } = {}) {
  return (await request("GET", `${acc(accountId)}/contacts/search`, { query: { q: term, limit: max } })).contacts || [];
}

/** -> Map(id -> contact) */
export async function pgContactsByIds(accountId, ids) {
  const out = new Map();
  const list = [...new Set((ids || []).filter(Boolean))];
  for (let i = 0; i < list.length; i += 1000) {
    const r = await request("POST", `${acc(accountId)}/contacts/lookup`, { body: { ids: list.slice(i, i + 1000) } });
    for (const c of r.contacts || []) out.set(c.id, c);
  }
  return out;
}

/** The contact, or null when it is not there (or not visible to this person). */
export async function pgGetContact(accountId, id) {
  try {
    return (await request("GET", `${acc(accountId)}/contacts/${encodeURIComponent(id)}`)).contact;
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/** Every company of the sub-account (the Companies tab lists them all), at most `max`. */
export async function pgListCompanies(accountId, { max = 5000 } = {}) {
  const out = [];
  let cursor = null;
  do {
    const r = await request("GET", `${acc(accountId)}/companies`, { query: { limit: 200, cursor } });
    out.push(...(r.companies || []));
    cursor = r.nextCursor;
  } while (cursor && out.length < max);
  return out;
}

/* ---- live updates ---------------------------------------------------------------------------------------------- */

const streams = new Map(); // accountId -> { listeners: Set, es, lastId, retry, timer }

function openStream(accountId, s) {
  request("POST", "/v1/stream-tickets", { body: { accountId } })
    .then(({ ticket }) => {
      if (!streams.has(accountId)) return;
      const es = new EventSource(apiUrl(BASE, `${acc(accountId)}/stream`, { ticket, last_event_id: s.lastId }));
      s.es = es;
      const fire = (ev) => s.listeners.forEach((fn) => { try { fn(ev); } catch (e) { console.warn("Contact stream listener:", e); } });
      es.addEventListener("change", (e) => {
        s.lastId = e.lastEventId || s.lastId;
        s.retry = 1000;
        fire(JSON.parse(e.data));
      });
      es.addEventListener("resync", () => fire({ type: "resync" }));
      es.onerror = () => {
        // The ticket in the URL is good for a minute: reconnect with a new one (and the last event id) instead.
        es.close();
        if (!streams.has(accountId)) return;
        s.timer = setTimeout(() => openStream(accountId, s), s.retry);
        s.retry = Math.min(s.retry * 2, 30000);
      };
    })
    .catch(() => {
      if (!streams.has(accountId)) return;
      s.timer = setTimeout(() => openStream(accountId, s), s.retry);
      s.retry = Math.min(s.retry * 2, 30000);
    });
}

/** fn({ type: "change", topic, entity_type, entity_id, changed } | { type: "resync" }) -> unsubscribe */
export function subscribeAccount(accountId, fn) {
  let s = streams.get(accountId);
  if (!s) {
    s = { listeners: new Set(), es: null, lastId: "", retry: 1000, timer: null };
    streams.set(accountId, s);
    openStream(accountId, s);
  }
  s.listeners.add(fn);
  return () => {
    s.listeners.delete(fn);
    if (!s.listeners.size) {
      streams.delete(accountId);
      clearTimeout(s.timer);
      s.es?.close();
    }
  };
}

/** Like onSnapshot(doc(db, "Contact", id)): onData(contact) now and after every change. -> unsubscribe */
export function watchContact(accountId, id, onData, onError = () => {}) {
  let live = true;
  const load = () => pgGetContact(accountId, id).then((c) => { if (live && c) onData(c); }).catch((err) => live && onError(err));
  load();
  const off = subscribeAccount(accountId, (ev) => {
    if (ev.type === "resync" || (ev.entity_type === "contact" && ev.entity_id === id)) load();
  });
  return () => { live = false; off(); };
}

/* ---- writes (contactsWrite.js decides when these are used) ------------------------------------------------------ */

const enc = encodeURIComponent;
export const pgRequest = request;

/**
 * The duplicate rule (server/src/lib/contactMatch.js) decides on the server: the contact returned may be an existing one,
 * updated (same email) or left unchanged (same phone only). Then contact[CONTACT_MATCHED] is "email" | "phone" (a
 * symbol: never saved back with the contact).
 */
export const CONTACT_MATCHED = Symbol("contactMatched");
export const pgCreateContact = async (accountId, body) => {
  const r = await request("POST", `${acc(accountId)}/contacts`, { body });
  return r.matched && r.contact ? Object.assign({ ...r.contact }, { [CONTACT_MATCHED]: r.matched }) : r.contact;
};
export const pgUpdateContact = async (accountId, id, body) => (await request("PATCH", `${acc(accountId)}/contacts/${enc(id)}`, { body })).contact;
export const pgDeleteContact = (accountId, id) => request("DELETE", `${acc(accountId)}/contacts/${enc(id)}`);
export const pgChangeContactTags = async (accountId, id, { add = [], remove = [] }) => (await request("POST", `${acc(accountId)}/contacts/${enc(id)}/tags`, { body: { add, remove } })).contact;
export const pgMergeContacts = (accountId, { primaryId, duplicateIds, fieldChoices }) => request("POST", `${acc(accountId)}/contacts/merge`, { body: { primaryId, duplicateIds, fieldChoices } });
export const pgAddNote = async (accountId, contactId, body) => (await request("POST", `${acc(accountId)}/contacts/${enc(contactId)}/notes`, { body: { body } })).activity;
export const pgUpdateNote = async (accountId, contactId, noteId, body) => (await request("PATCH", `${acc(accountId)}/contacts/${enc(contactId)}/notes/${enc(noteId)}`, { body: { body } })).activity;
export const pgDeleteNote = (accountId, contactId, noteId) => request("DELETE", `${acc(accountId)}/contacts/${enc(contactId)}/notes/${enc(noteId)}`);

export const pgCreateCompany = async (accountId, body) => (await request("POST", `${acc(accountId)}/companies`, { body })).company;
export const pgUpdateCompany = async (accountId, id, body) => (await request("PATCH", `${acc(accountId)}/companies/${enc(id)}`, { body })).company;
export const pgDeleteCompany = (accountId, id) => request("DELETE", `${acc(accountId)}/companies/${enc(id)}`);
export const pgLinkContacts = (accountId, companyId, contactIds) => request("POST", `${acc(accountId)}/companies/${enc(companyId)}/contacts`, { body: { contactIds } });
export const pgUnlinkContacts = (accountId, companyId, contactIds) => request("POST", `${acc(accountId)}/companies/${enc(companyId)}/contacts/unlink`, { body: { contactIds } });

/** Recycle Bin page of the API, in the shape recycleBinApi.listRecycleBin answers. */
export async function pgListRecycleBin(accountId, { q = "", cursor = "", limit = 50, bulkActionId = "" } = {}) {
  const r = await request("GET", `${acc(accountId)}/recycle-bin/contacts`, { query: { q, cursor, limit, bulk_action_id: bulkActionId, total: cursor ? "" : "1" } });
  return { items: r.contacts || [], more: Boolean(r.nextCursor), cursor: r.nextCursor || "", total: r.total, retention_days: 30 };
}
export const pgRestoreContacts = (accountId, ids) => request("POST", `${acc(accountId)}/recycle-bin/contacts/restore`, { body: { ids } });
export const pgPurgeContacts = (accountId, ids) => request("POST", `${acc(accountId)}/recycle-bin/contacts/purge`, { body: { ids } });

/* jobs (server/src/jobs): bulk actions, Recycle Bin and tag jobs, imports. Records are BulkAction-shaped. */
export const pgStartContactsJob = (accountId, body) => request("POST", `${acc(accountId)}/jobs/contacts`, { body });
/** "Tag by field value" dry run: { field, prefix, split, ids | spec } -> { label, total, with_value, distinct, too_many, tags } */
export const pgPreviewTagFromField = (accountId, body) => request("POST", `${acc(accountId)}/contacts/tag-from-field/preview`, { body });
export const pgStartRecycleBinJob = (accountId, body) => request("POST", `${acc(accountId)}/jobs/recycle-bin`, { body });
export const pgStartTagJob = (accountId, body) => request("POST", `${acc(accountId)}/jobs/tags`, { body });
export const pgStartImport = (accountId, body) => request("POST", `${acc(accountId)}/jobs/imports`, { body });
export const pgImportRows = (accountId, jobId, part, rows) => request("POST", `${acc(accountId)}/jobs/${enc(jobId)}/rows`, { body: { part, rows } });
export const pgCommitImport = (accountId, jobId, parts) => request("POST", `${acc(accountId)}/jobs/${enc(jobId)}/commit`, { body: { parts } });
export const pgCancelJob = (accountId, jobId) => request("POST", `${acc(accountId)}/jobs/${enc(jobId)}/cancel`, { body: {} });
export const pgGetJob = async (jobId) => (await request("GET", `/v1/jobs/${enc(jobId)}`)).job;
export const pgListJobs = async (accountId, { limit = 50, running = false, mine = false, types = null, before = null } = {}) =>
  (await request("GET", `${acc(accountId)}/jobs`, { query: { limit, running: running ? "1" : "", mine: mine ? "1" : "", types: Array.isArray(types) ? types.join(",") : "", before: before || "" } })).jobs || [];

/* ---- HighLevel parity (docs/vps/PARITY_CONTACTS.md, server/src/records/contactParity.js) ------------------------- */

/**
 * "Contact Details 12 / 4,475 < >": the contact's place in the list it was opened from (the list's filters and sort as
 * a spec, contactListQuery.serverSpec shape). -> { prevId, nextId, position, total } or null when the list cannot be
 * asked on the server (a hand-picked smart list).
 */
export async function pgContactNeighbours(accountId, contactId, spec = {}) {
  const plan = specToQuery(spec || {}, { importListKey });
  if (plan.none || plan.ids) return null;
  return request("GET", `${acc(accountId)}/contacts/${enc(contactId)}/neighbours`, { query: plan.query });
}

/** Checks the contact's email now. -> { verification: { status, reason, checked_at }, contact } */
export const pgVerifyContactEmail = (accountId, contactId) => request("POST", `${acc(accountId)}/contacts/${enc(contactId)}/verify-email`, { body: {} });

/** The contact's audit log (sub-account admins). -> { items, nextCursor } */
export const pgContactAuditLogs = (accountId, contactId, { cursor = null, limit = 25 } = {}) =>
  request("GET", `${acc(accountId)}/contacts/${enc(contactId)}/audit-logs`, { query: { cursor, limit } });

/** The contact's SMS / WhatsApp opt-out and opt-in events, newest first, and the current state per channel. -> { items, current } */
export const pgContactConsentHistory = (accountId, contactId) =>
  request("GET", `${acc(accountId)}/contacts/${enc(contactId)}/consent-history`);

/** Turns SMS back on for a contact that auto-DND turned off (repeated undeliverable texts). 412 when the contact replied STOP. */
export const pgUndoSmsAutoDnd = (accountId, contactId) =>
  request("POST", `${acc(accountId)}/contacts/${enc(contactId)}/sms-auto-dnd/undo`, { body: {} });

/** The list's filters (page spec) as the `filters` body of a server job (contactsApiModel.jobFilters). */
export const jobFiltersFor = (spec = {}) => jobFilters(spec, { importListKey });

/** A finished export job's CSV, as a Blob to save. */
export async function pgDownloadExport(accountId, jobId) {
  const user = auth.currentUser;
  if (!user) throw apiError(401, { error: { message: "You must be signed in." } });
  const res = await fetch(apiUrl(BASE, `${acc(accountId)}/jobs/${enc(jobId)}/export.csv`), { headers: { authorization: `Bearer ${await user.getIdToken()}` } });
  if (!res.ok) throw apiError(res.status, await res.json().catch(() => ({})));
  return res.blob();
}

/** Team members who can own / follow contacts of the sub-account: [{ id, name, email }]. */
export const pgListAssignees = async (accountId) => (await request("GET", `${acc(accountId)}/assignees`)).users || [];

/** Existing contacts with one of these emails / phones (exact email, last 10 phone digits). */
export const pgContactsByKeys = async (accountId, { emails = [], phones = [] } = {}) =>
  (await request("POST", `${acc(accountId)}/contacts/by-keys`, { body: { emails: emails.filter(Boolean), phones: phones.filter(Boolean) } })).contacts || [];

/** The sub-account's tag list (Settings > Tags). -> [{ name, color }] */
export const pgAccountTags = async (accountId) => (await request("GET", `${acc(accountId)}/tags`)).tags || [];
