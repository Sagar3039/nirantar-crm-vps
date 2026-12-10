/**
 * How the account-scoped Firestore reads and writes of the web app map to the VPS API for a sub-account that runs on
 * PostgreSQL (src/lib/backendFlagsModel.js decides per sub-account). Pure: no Firebase, no "@/" imports (Node tests
 * load it). The live side is src/lib/vpsRecords.js; docs/vps/FIRESTORE_LEFTOVERS.md lists every access path.
 *
 *   RECORD_COLLECTIONS   the small collections that live in account_records (server/src/records/routes.js):
 *                        full CRUD through /v1/accounts/:a/records/:collection
 *   LIST_ROUTES          collections with their own module tables: the list endpoint and the key of its answer, used
 *                        for reads (lookups, pickers, the contact page); their writes go through the module clients
 *   ACTIVITY             Activity documents the browser writes (tasks, notes, timeline entries): /v1/accounts/:a/activities
 */

/** Same list as server/src/records/routes.js COLLECTIONS (tests/vps-records.test.js keeps them equal). */
export const RECORD_COLLECTIONS = Object.freeze([
  "SmartList", "CompanyList", "SmsTemplate", "Snippet", "SnippetFolder", "Folder", "Task", "CountdownTimer", "AdCampaign", "Affiliate", "VersionSnapshot", "ContactFile", "BulkAction", "InvoiceTemplate", "Payment",
]);

/** Activity types the browser creates itself (server/src/records/activities.js BROWSER_TYPES). */
export const BROWSER_ACTIVITY_TYPES = Object.freeze(["task", "note", "appointment", "document", "opportunity"]);

const enc = encodeURIComponent;
const acc = (a) => `/v1/accounts/${enc(a)}`;

/**
 * Collection -> { path(accountId), key, query?(filters) }: GET answers { [key]: [...] }. The browser then applies the
 * equality filters itself (matchesFilters), so `_getDocs(coll, { field: value })` keeps its meaning.
 */
export const LIST_ROUTES = Object.freeze({
  Automation: { path: (a) => `${acc(a)}/workflows`, key: "workflows" },
  AutomationRun: { path: (a) => `${acc(a)}/workflow-runs`, key: "runs", query: (f) => ({ automation_id: f.automation_id, contact_id: f.contact_id, include_test: "1", limit: 2000 }) },
  AutomationVersion: { path: (a, f) => (f.automation_id ? `${acc(a)}/workflows/${enc(f.automation_id)}/versions` : null), key: "versions" },
  EmailTemplate: { path: (a) => `${acc(a)}/email-templates`, key: "templates" },
  Campaign: { path: (a) => `${acc(a)}/campaigns`, key: "campaigns" },
  Pipeline: { path: (a) => `${acc(a)}/pipelines`, key: "pipelines" },
  // the first 200 by name (pickers; the Companies list itself pages through contactsApi.pgListCompanies)
  Company: { path: (a) => `${acc(a)}/companies`, key: "companies", query: () => ({ limit: 200 }) },
  OpportunityView: { path: (a) => `${acc(a)}/opportunity-views`, key: "views" },
  TriggerLink: { path: (a) => `${acc(a)}/trigger-links`, key: "links" },
  CustomField: { path: (a) => `${acc(a)}/custom-schema`, key: "fields" },
  CustomValue: { path: (a) => `${acc(a)}/custom-values`, key: "values" },
  Form: { path: (a) => `${acc(a)}/forms`, key: "forms" },
  Course: { path: (a) => `${acc(a)}/memberships/content/course`, key: "items" },
  Lesson: { path: (a) => `${acc(a)}/memberships/content/lesson`, key: "items", query: (f) => ({ course_id: f.course_id }) },
  CourseModule: { path: (a) => `${acc(a)}/memberships/content/module`, key: "items", query: (f) => ({ course_id: f.course_id }) },
  Offer: { path: (a) => `${acc(a)}/memberships/offers`, key: "offers" },
  Tag: { path: (a) => `${acc(a)}/tags`, key: "tags" },
  ChatWidget: { path: (a) => `${acc(a)}/chat-widgets`, key: "widgets" },
  DocumentTemplate: { path: (a) => `${acc(a)}/document-templates`, key: "templates" },
  Review: { path: (a) => `${acc(a)}/reviews`, key: "reviews" },
  Appointment: { path: (a, f) => (f.contact_id ? `${acc(a)}/contacts/${enc(f.contact_id)}/appointments` : `${acc(a)}/appointments`), key: "appointments" },
  ScheduledMessage: { path: (a) => `${acc(a)}/scheduled-messages`, key: "scheduled", query: (f) => ({ contact_id: f.contact_id }) },
});

export const isRecordCollection = (coll) => RECORD_COLLECTIONS.includes(coll);
/** Can the VPS answer a read of this collection? (Activity: only the browser-written types, see activityQuery.) */
export const vpsReadable = (coll) => isRecordCollection(coll) || Object.prototype.hasOwnProperty.call(LIST_ROUTES, coll) || coll === "Activity";
/** Can the VPS take a write of this collection through the generic paths? */
export const vpsWritable = (coll) => isRecordCollection(coll) || coll === "Activity";

const plain = (v) => v === null || ["string", "number", "boolean"].includes(typeof v);

/** { field: value } equality filters without the tenant key and empty values (it is the route's sub-account). */
export function cleanFilters(filters = {}) {
  const out = {};
  for (const [k, v] of Object.entries(filters || {})) {
    if (k === "sub_account_id" || v === undefined) continue;
    out[k] = v;
  }
  return out;
}

/** Firestore `==` semantics for the browser-side filtering of module lists (an array field never equals a scalar). */
export function matchesFilters(doc, filters = {}) {
  for (const [k, v] of Object.entries(cleanFilters(filters))) {
    const have = doc?.[k];
    if (plain(v)) { if ((have ?? null) !== v) return false; } else if (JSON.stringify(have) !== JSON.stringify(v)) return false;
  }
  return true;
}

/** -> { path, query } of the list request, or null when the VPS can't answer this read. */
export function listRequest(accountId, coll, filters = {}) {
  const f = cleanFilters(filters);
  if (isRecordCollection(coll)) {
    const where = Object.fromEntries(Object.entries(f).filter(([, v]) => plain(v)));
    return { path: `${acc(accountId)}/records/${enc(coll)}`, query: Object.keys(where).length ? { where: JSON.stringify(where) } : {}, key: "records" };
  }
  if (coll === "Activity") return activityQuery(accountId, f);
  const r = LIST_ROUTES[coll];
  if (!r) return null;
  const path = r.path(accountId, f);
  if (!path) return null;
  return { path, query: r.query ? r.query(f) : {}, key: r.key };
}

/**
 * Activity reads on the VPS through /activities: only the browser-written types (the filter `type` must name them).
 * Messages / calls / the whole timeline are read through the conversations / contacts clients.
 */
export function activityQuery(accountId, f = {}) {
  if (f.type === undefined) return null;
  const types = [f.type].flat();
  if (!types.length || !types.every((t) => BROWSER_ACTIVITY_TYPES.includes(t))) return null;
  const where = {};
  const query = { type: types.join(",") };
  for (const [k, v] of Object.entries(f)) {
    if (k === "type") continue;
    if (k === "contact_id" || k === "status") query[k] = v;
    else if (plain(v)) where[k] = v;
  }
  if (Object.keys(where).length) query.where = JSON.stringify(where);
  return { path: `${acc(accountId)}/activities`, query, key: "activities" };
}

/**
 * A Firestore-style update ({ field: value | deleteField() | serverTimestamp() }) -> { patch, remove } for the
 * records / activities PATCH. `kind(v)` names the SDK sentinel ("deleteField", "serverTimestamp", ... or null).
 * Dotted paths ("a.b") are merged into a copy of the current value when `current` is given.
 */
export function toVpsPatch(update = {}, { kind = () => null, now = () => new Date().toISOString(), current = null } = {}) {
  const patch = {};
  const remove = [];
  for (const [k, v] of Object.entries(update || {})) {
    if (k === "id" || k === "sub_account_id" || v === undefined) continue;
    const s = kind(v);
    if (k.includes(".")) {
      const [head, ...rest] = k.split(".");
      const base = patch[head] ?? structuredCopy(current?.[head]) ?? {};
      setPath(base, rest, s === "deleteField" ? undefined : s === "serverTimestamp" ? now() : v);
      patch[head] = base;
      continue;
    }
    if (s === "deleteField") remove.push(k);
    else if (s === "serverTimestamp") patch[k] = now();
    else if (s) throw Object.assign(new Error(`${s}() is not supported for this record on the VPS.`), { code: "unimplemented" });
    else patch[k] = v;
  }
  return { patch, remove };
}

function structuredCopy(v) {
  return v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : undefined;
}
function setPath(obj, keys, value) {
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (!o[keys[i]] || typeof o[keys[i]] !== "object") o[keys[i]] = {};
    o = o[keys[i]];
  }
  if (value === undefined) delete o[keys[keys.length - 1]];
  else o[keys[keys.length - 1]] = value;
}

/** The SSE change events (contactsApi.subscribeAccount) that concern `coll` in the sub-account. */
export function eventConcerns(ev, coll) {
  if (!ev) return false;
  if (ev.type === "resync") return true;
  if (isRecordCollection(coll)) return ev.entity_type === "record" && String(ev.entity_id || "").startsWith(`${coll}:`);
  const kinds = EVENT_KINDS[coll];
  return Boolean(kinds && kinds.includes(ev.entity_type));
}
const EVENT_KINDS = Object.freeze({
  Activity: ["activity", "message"], Automation: ["automation"], AutomationRun: ["automation_run"], Pipeline: ["pipeline"], Deal: ["deal"],
  Appointment: ["appointment"], ChatWidget: ["chat_widget"], Review: ["review"], Form: ["form"],
});

/** The /account/:id part of a path, or null. */
export function accountIdFromPath(pathname = "") {
  const m = String(pathname || "").match(/^\/account\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
