/**
 * Firestore export documents -> PostgreSQL rows (pure, no database). Used by load.mjs and verify.mjs.
 *
 * Every mapper takes an export record `{ path, id, createTime, updateTime, data }` and a context, and returns
 * `{ row, warnings }` or `{ reject: <reason> }` (or `{ skip: <reason> }` for documents that are simply not loaded,
 * e.g. an Activity without a contact). Fields that have no column are kept in the row's `extra` / `data` jsonb, so
 * nothing is lost. Strings are cleaned the way PostgreSQL needs (no NUL characters) and Firebase Storage links are
 * rewritten to the VPS files route (docs/vps/AUTH_STORAGE.md section 4).
 */
import { toIso } from "../../../server/src/repo/tenancy.js";
import { cleanTags, cleanTagName, tagKey } from "../../../server/src/lib/tags.js";
import { ADDRESS_KEYS } from "../../../server/src/lib/contactModel.js";

export { toIso, cleanTags, tagKey };

/* ---- storage links ---------------------------------------------------------------------------------------------- */

const BUCKET = String.raw`nirantarcrm\.(?:firebasestorage\.app|appspot\.com)`;
const PATH = String.raw`([^?#"'\s<>\\]+)`;
const QUERY = String.raw`(?:\?[^#"'\s<>\\]*)?`;
const STORAGE_PATTERNS = [
  new RegExp(String.raw`https?://firebasestorage\.googleapis\.com/v0/b/${BUCKET}/o/${PATH}${QUERY}`, "g"),
  new RegExp(String.raw`https?://${BUCKET}\.storage\.googleapis\.com/${PATH}${QUERY}`, "g"),
  new RegExp(String.raw`https?://storage\.googleapis\.com/${BUCKET}/${PATH}${QUERY}`, "g"),
  new RegExp(String.raw`gs://${BUCKET}/${PATH}`, "g"),
];
const STORAGE_HINT = /firebasestorage|storage\.googleapis\.com|gs:\/\/nirantarcrm/;

/**
 * Rewrites Firebase Storage URLs inside any string to `<base><object path>` (DECISIONS.md #7: files live on the VPS
 * disk under /srv/nirantar/files and are served through the API). `known` (optional Set of object paths from the
 * storage mirror's manifest) lets the report count links whose file no longer exists; they are rewritten anyway.
 */
export function createUrlRewriter({ base = "/api/v1/files/", known = null } = {}) {
  const stats = { strings: 0, links: 0, missing: 0, missingPaths: new Set() };
  const toNew = (raw) => {
    let p = raw;
    try { p = decodeURIComponent(raw); } catch { /* keep as is */ }
    p = p.replace(/^\/+/, "");
    stats.links++;
    if (known && !known.has(p)) { stats.missing++; if (stats.missingPaths.size < 100) stats.missingPaths.add(p); }
    return base + p.split("/").map(encodeURIComponent).join("/");
  };
  function rewrite(s) {
    if (typeof s !== "string" || !STORAGE_HINT.test(s)) return s;
    let out = s;
    for (const re of STORAGE_PATTERNS) out = out.replace(re, (_m, p) => toNew(p));
    if (out !== s) stats.strings++;
    return out;
  }
  return { rewrite, stats };
}

/* ---- value cleaning --------------------------------------------------------------------------------------------- */

/** Deep copy with NUL characters removed from strings (PostgreSQL text / jsonb refuse them) and links rewritten. */
export function cleanValue(v, ctx, counter) {
  if (typeof v === "string") {
    let s = v;
    if (s.includes("\u0000")) { s = s.replace(/\u0000/g, ""); if (counter) counter.nul = (counter.nul || 0) + 1; }
    return ctx?.urls ? ctx.urls.rewrite(s) : s;
  }
  if (Array.isArray(v)) return v.map((x) => cleanValue(x, ctx, counter));
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k.replace(/\u0000/g, "")] = cleanValue(x, ctx, counter);
    return o;
  }
  if (typeof v === "number" && !Number.isFinite(v)) return null;
  return v;
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
/** Text column: trimmed, "" -> null, numbers / booleans as text; anything else is not text (undefined). */
function asText(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") { const s = v.trim(); return s === "" ? null : s; }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return undefined;
}
function asTextList(v) {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) return undefined;
  const out = [];
  for (const x of v) { const s = asText(x); if (s) out.push(s); }
  return [...new Set(out)];
}

/**
 * Builds a row from a document: `take(field, convert)` returns the converted value and marks the field as used when
 * the conversion works; fields never taken (or whose value has the wrong type) end up in `rest`.
 */
function picker(doc, warnings) {
  const used = new Set();
  return {
    used,
    take(field, convert = asText) {
      if (!(field in doc)) return convert === asTextList ? [] : null;
      const v = convert(doc[field]);
      if (v === undefined) { warnings.push(`${field}: unexpected type (kept in extra)`); return convert === asTextList ? [] : null; }
      used.add(field);
      return v;
    },
    rest() {
      const r = {};
      for (const [k, v] of Object.entries(doc)) if (!used.has(k)) r[k] = v;
      return r;
    },
  };
}

function timeOf(...candidates) {
  for (const c of candidates) { const t = toIso(c); if (t) return t; }
  return null;
}

const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 200 && !id.includes("/");

function checkPath(rec, collection) {
  if (!rec || typeof rec !== "object" || !isObj(rec.data)) return "not an export record";
  if (!validId(rec.id)) return "invalid document id";
  if (rec.path !== `${collection}/${rec.id}`) return `path is not ${collection}/{id}`;
  return null;
}

/* ---- context ---------------------------------------------------------------------------------------------------- */

/**
 * ctx: { subAccounts: Map<id, { agency_id }>, companies: Map<id, sub_account_id>, urls (rewriter), keepOrphans,
 *        onlySub (id or null), now (ms) }
 */
export function newContext(opts = {}) {
  return { subAccounts: new Map(), companies: new Map(), urls: createUrlRewriter(opts.files || {}), keepOrphans: false, onlySub: null, now: Date.now(), ...opts };
}

function scope(doc, ctx) {
  const sub = asText(doc.sub_account_id);
  if (!sub) return { reject: "missing sub_account_id" };
  if (ctx.onlySub && sub !== ctx.onlySub) return { skip: "other sub-account" };
  if (!ctx.subAccounts.has(sub) && !ctx.keepOrphans) return { reject: "sub-account not in the SubAccount export" };
  return { sub, agency: asText(doc.agency_id) || ctx.subAccounts.get(sub)?.agency_id || null };
}

/* ---- contacts --------------------------------------------------------------------------------------------------- */

export const CONTACT_COLUMNS = {
  id: "text", sub_account_id: "text", agency_id: "text", first_name: "text", last_name: "text", email: "text", phone: "text",
  additional_emails: "text[]", additional_phones: "text[]", company_name: "text", company_id: "text", job_title: "text",
  status: "text", source: "text", tags: "text[]", assigned_to: "text", dnd: "boolean", dnd_settings: "jsonb", address: "jsonb",
  custom_fields: "jsonb", import_lists: "text[]", created_source: "text", extra: "jsonb", last_activity_at: "timestamptz",
  last_activity_type: "text", created_at: "timestamptz", updated_at: "timestamptz", created_by: "text", updated_by: "text",
  updated_by_source: "text", deleted_at: "timestamptz", deleted_by: "text", deleted_via: "text", delete_action_id: "text",
};

const TEXT_FIELDS = ["first_name", "last_name", "email", "phone", "job_title", "status", "source", "assigned_to", "created_source", "last_activity_type", "updated_by", "updated_by_source"];

/** Contact/{id} (or the `data` of a RecycleBin entry) -> contacts row. */
export function mapContact(rec, ctx, { collection = "Contact" } = {}) {
  const bad = collection === "Contact" ? checkPath(rec, "Contact") : null;
  if (bad) return { reject: bad };
  const warnings = [];
  const counter = {};
  const doc = cleanValue(rec.data, ctx, counter);
  if (counter.nul) warnings.push("NUL characters removed");
  const s = scope(doc, ctx);
  if (s.reject || s.skip) return s;
  const p = picker(doc, warnings);
  p.used.add("sub_account_id");
  p.used.add("agency_id");
  const row = { id: rec.id, sub_account_id: s.sub, agency_id: s.agency };
  for (const f of TEXT_FIELDS) row[f] = p.take(f);
  row.company_name = p.take("company");
  if (row.company_name === null && "company_name" in doc) row.company_name = p.take("company_name");
  row.additional_emails = p.take("additional_emails", asTextList);
  row.additional_phones = p.take("additional_phones", asTextList);
  // company_id: only when the company exists in the same sub-account (composite foreign key); else kept in extra
  row.company_id = null;
  const cid = asText(doc.company_id);
  if (cid) {
    if (ctx.companies.get(cid) === s.sub) { row.company_id = cid; p.used.add("company_id"); }
    else warnings.push("company_id: company not in this sub-account (kept in extra)");
  } else if ("company_id" in doc) p.used.add("company_id");
  // tags: cleaned like the API (trimmed, single-spaced, once each ignoring case, first spelling)
  if ("tags" in doc) {
    if (Array.isArray(doc.tags) || typeof doc.tags === "string") {
      row.tags = cleanTags(doc.tags);
      p.used.add("tags");
      const n = Array.isArray(doc.tags) ? doc.tags.length : 1;
      if (row.tags.length !== n) warnings.push("tags: duplicates / blanks folded");
    } else { row.tags = []; warnings.push("tags: unexpected type (kept in extra)"); }
  } else row.tags = [];
  // dnd: boolean, or a legacy per-channel map ({ all, sms, ... }) which is folded into dnd_settings
  let dndSettings = isObj(doc.dnd_settings) ? doc.dnd_settings : null;
  if ("dnd_settings" in doc) { if (dndSettings || doc.dnd_settings === null) p.used.add("dnd_settings"); else warnings.push("dnd_settings: unexpected type (kept in extra)"); }
  row.dnd = false;
  if (typeof doc.dnd === "boolean") { row.dnd = doc.dnd; p.used.add("dnd"); }
  else if (doc.dnd === "true" || doc.dnd === "false") { row.dnd = doc.dnd === "true"; p.used.add("dnd"); }
  else if (isObj(doc.dnd)) {
    row.dnd = doc.dnd.all === true;
    dndSettings = { ...doc.dnd, ...(dndSettings || {}) };
    p.used.add("dnd");
    warnings.push("dnd: channel map folded into dnd_settings");
  } else if (doc.dnd === null) p.used.add("dnd");
  else if ("dnd" in doc) warnings.push("dnd: unexpected type (kept in extra)");
  row.dnd_settings = dndSettings || {};
  if ("custom_fields" in doc && (isObj(doc.custom_fields) || doc.custom_fields === null)) p.used.add("custom_fields");
  else if ("custom_fields" in doc) warnings.push("custom_fields: unexpected type (kept in extra)");
  row.custom_fields = isObj(doc.custom_fields) ? doc.custom_fields : {};
  row.import_lists = p.take("import_lists", asTextList);
  // address fields (top level in Firestore) -> address jsonb
  const address = {};
  for (const k of ADDRESS_KEYS) {
    if (!(k in doc)) continue;
    const v = asText(doc[k]);
    if (v === undefined) { warnings.push(`${k}: unexpected type (kept in extra)`); continue; }
    p.used.add(k);
    if (v !== null) address[k] = v;
  }
  row.address = address;
  // timestamps
  row.last_activity_at = null;
  if ("last_activity_at" in doc) { row.last_activity_at = toIso(doc.last_activity_at); if (row.last_activity_at || doc.last_activity_at === null) p.used.add("last_activity_at"); }
  const created = timeOf(doc.created_date) ?? (("created_date" in doc) ? null : timeOf(doc.created_at));
  if (created && toIso(doc.created_date)) p.used.add("created_date");
  else if (created) p.used.add("created_at");
  row.created_at = created || timeOf(rec.createTime) || new Date(ctx.now).toISOString();
  if (!created) warnings.push("created_date missing or invalid (document create time used)");
  row.updated_at = timeOf(doc.updated_at);
  if (row.updated_at) p.used.add("updated_at");
  else row.updated_at = timeOf(doc.updated_date, rec.updateTime) || row.created_at;
  row.created_by = p.take("created_by") ?? (asText(doc.created_by_id) || null);
  row.deleted_at = null; row.deleted_by = null; row.deleted_via = null; row.delete_action_id = null;
  row.extra = p.rest();
  return { row, warnings };
}

/**
 * RecycleBin/Contact_<id> (functions/src/recycleBin/model.js) -> a soft-deleted contacts row. Markers (`skip`),
 * other record types and entries past `expires_at` are skipped.
 */
export function mapRecycleBin(rec, ctx) {
  const bad = checkPath(rec, "RecycleBin");
  if (bad) return { reject: bad };
  const e = rec.data;
  if (e.skip) return { skip: "merge marker" };
  if (e.record_type !== "contact") return { skip: `record type ${e.record_type || "unknown"}` };
  const id = asText(e.record_id) || (rec.id.startsWith("Contact_") ? rec.id.slice(8) : null);
  if (!validId(id)) return { reject: "RecycleBin entry without a contact id" };
  const exp = toIso(e.expires_at);
  if (exp && Date.parse(exp) <= ctx.now) return { skip: "expired (past the 30-day retention)" };
  if (!isObj(e.data)) return { reject: "RecycleBin entry without contact data" };
  const data = { ...e.data };
  if (!data.sub_account_id && e.sub_account_id) data.sub_account_id = e.sub_account_id;
  const m = mapContact({ path: `Contact/${id}`, id, createTime: rec.createTime, updateTime: rec.updateTime, data }, ctx, { collection: "RecycleBin" });
  if (!m.row) return m;
  m.row.deleted_at = toIso(e.deleted_at) || timeOf(rec.updateTime) || new Date(ctx.now).toISOString();
  m.row.deleted_by = isObj(e.deleted_by) ? asText(e.deleted_by.id) : asText(e.deleted_by);
  m.row.deleted_via = asText(e.via) || "manual";
  m.row.delete_action_id = asText(e.bulk_action_id);
  const binMeta = {};
  if (isObj(e.deleted_by)) binMeta.deleted_by = e.deleted_by;
  if (e.bulk_action_title) binMeta.bulk_action_title = e.bulk_action_title;
  if (Object.keys(binMeta).length) m.row.extra = { ...m.row.extra, _recycle_bin: cleanValue(binMeta, ctx) };
  return m;
}

/* ---- companies -------------------------------------------------------------------------------------------------- */

export const COMPANY_COLUMNS = {
  id: "text", sub_account_id: "text", agency_id: "text", name: "text", website: "text", phone: "text", email: "text",
  industry: "text", address: "jsonb", custom_fields: "jsonb", extra: "jsonb", created_at: "timestamptz",
  updated_at: "timestamptz", created_by: "text", updated_by: "text",
};

/** Company/{id} -> companies row. `business_*` / `company` fields fill empty columns but stay in extra too. */
export function mapCompany(rec, ctx) {
  const bad = checkPath(rec, "Company");
  if (bad) return { reject: bad };
  const warnings = [];
  const doc = cleanValue(rec.data, ctx);
  const s = scope(doc, ctx);
  if (s.reject || s.skip) return s;
  const p = picker(doc, warnings);
  p.used.add("sub_account_id");
  p.used.add("agency_id");
  const row = { id: rec.id, sub_account_id: s.sub, agency_id: s.agency };
  row.name = p.take("name") ?? asText(doc.company) ?? asText(doc.business_name) ?? "";
  if (!row.name) warnings.push("company without a name");
  row.website = p.take("website");
  row.phone = p.take("phone") ?? (asText(doc.business_phone) || null);
  row.email = p.take("email") ?? (asText(doc.business_email) || null);
  row.industry = p.take("industry");
  row.created_by = p.take("created_by");
  row.updated_by = p.take("updated_by");
  const address = {};
  for (const k of ADDRESS_KEYS) {
    if (!(k in doc)) continue;
    const v = asText(doc[k]);
    if (v === undefined) { warnings.push(`${k}: unexpected type (kept in extra)`); continue; }
    p.used.add(k);
    if (v !== null) address[k] = v;
  }
  row.address = address;
  if (isObj(doc.custom_fields)) p.used.add("custom_fields");
  row.custom_fields = isObj(doc.custom_fields) ? doc.custom_fields : {};
  const created = timeOf(doc.created_at) ? (p.used.add("created_at"), toIso(doc.created_at)) : timeOf(doc.created_date) ? (p.used.add("created_date"), toIso(doc.created_date)) : null;
  row.created_at = created || timeOf(rec.createTime) || new Date(ctx.now).toISOString();
  row.updated_at = toIso(doc.updated_at) ? (p.used.add("updated_at"), toIso(doc.updated_at)) : (timeOf(rec.updateTime) || row.created_at);
  row.extra = p.rest();
  return { row, warnings };
}

/* ---- activities (contact timeline) ------------------------------------------------------------------------------ */

export const ACTIVITY_COLUMNS = {
  id: "text", sub_account_id: "text", contact_id: "text", type: "text", body: "text", data: "jsonb",
  created_at: "timestamptz", created_by: "text",
};

/**
 * Activity/{id} with a contact_id -> contact_activities row (DESIGN.md section 2: the activity the contact page
 * needs; the rest of Activity moves with the conversations module). The whole document stays in `data` (the API
 * returns `{ ...data, id, type, body, created_date }`), `body` is a copy of the text. `contactSub(id)` tells the
 * contact's sub-account (undefined = not loaded); `types` (Set or null) limits the activity types.
 */
export function mapActivity(rec, ctx, contactSub, { types = null } = {}) {
  const bad = checkPath(rec, "Activity");
  if (bad) return { reject: bad };
  const doc = cleanValue(rec.data, ctx);
  const contactId = asText(doc.contact_id);
  if (!contactId) return { skip: "no contact_id (not a contact activity)" };
  const s = scope(doc, ctx);
  if (s.reject || s.skip) return s;
  const type = asText(doc.type) || "activity";
  if (types && !types.has(type)) return { skip: `type ${type} not selected` };
  const owner = contactSub(contactId);
  if (owner === undefined) return { reject: "contact not loaded (deleted or missing)" };
  if (owner !== s.sub) return { reject: "contact belongs to another sub-account" };
  const warnings = [];
  if (!asText(doc.type)) warnings.push("type missing (\"activity\" used)");
  const created = timeOf(doc.created_date, doc.created_at);
  if (!created) warnings.push("created_date missing or invalid (document create time used)");
  const data = { ...doc };
  for (const k of ["type", "contact_id", "sub_account_id", "created_date"]) delete data[k];
  const body = [doc.description, doc.body, doc.text, doc.note].map(asText).find((x) => x) ?? null;
  return {
    row: {
      id: rec.id, sub_account_id: s.sub, contact_id: contactId, type, body, data,
      created_at: created || timeOf(rec.createTime) || new Date(ctx.now).toISOString(),
      created_by: [doc.created_by, doc.sender_id, doc.owner_uid, doc.user_id].map(asText).find((x) => x) ?? null,
    },
    warnings,
  };
}

/* ---- tags ------------------------------------------------------------------------------------------------------- */

/**
 * The sub-account tag list (account_tags) gathered from every source, best first:
 *   1 SubAccount.tags_meta[] (name, color, created_at)  2 SubAccount.tags[]  3 Tag collection  4 tags on contacts.
 * The first spelling of a key from the best source wins; colour comes from tags_meta when it has one.
 */
export class TagCollector {
  constructor() { this.bySub = new Map(); this.counts = { tags_meta: 0, sub_tags: 0, tag_collection: 0, contacts: 0 }; }
  add(sub, name, rank, { color = null, created_at = null, source } = {}) {
    const clean = cleanTagName(name);
    const key = clean.toLowerCase();
    if (!sub || !key) return;
    let m = this.bySub.get(sub);
    if (!m) this.bySub.set(sub, (m = new Map()));
    const cur = m.get(key);
    if (!cur) { m.set(key, { name: clean, rank, color, created_at }); this.counts[source]++; return; }
    if (rank < cur.rank) { cur.name = clean; cur.rank = rank; }
    if (!cur.color && color) cur.color = color;
    if (!cur.created_at && created_at) cur.created_at = created_at;
  }
  addSubAccount(id, doc) {
    for (const t of Array.isArray(doc.tags_meta) ? doc.tags_meta : []) {
      if (!isObj(t)) continue;
      const color = typeof t.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(t.color.trim()) ? t.color.trim() : null;
      this.add(id, t.name, 1, { color, created_at: toIso(t.created_at), source: "tags_meta" });
    }
    for (const t of Array.isArray(doc.tags) ? doc.tags : []) this.add(id, t, 2, { source: "sub_tags" });
  }
  addTagDoc(doc) { this.add(asText(doc.sub_account_id), doc.name, 3, { created_at: toIso(doc.created_at), source: "tag_collection" }); }
  addContactTags(sub, tags) { for (const t of tags) this.add(sub, t, 4, { source: "contacts" }); }
  rows(now = new Date().toISOString()) {
    const out = [];
    for (const [sub, m] of this.bySub) {
      for (const [key, t] of m) out.push({ sub_account_id: sub, tag_key: key, name: t.name, color: t.color || "#64748B", created_at: t.created_at || now });
    }
    return out;
  }
}

export const TAG_COLUMNS = { sub_account_id: "text", tag_key: "text", name: "text", color: "text", created_at: "timestamptz" };
