/**
 * Recycle Bin (pure helpers). A deleted contact is kept for RETENTION_DAYS as one RecycleBin document, then a Firestore
 * TTL policy on `expires_at` removes it for good (firestore.indexes.json). Restoring writes the contact back under its
 * own id, so its conversations, notes, tasks, opportunities and activity (which point at that id) belong to it again.
 *
 * RecycleBin/Contact_<contactId>   (server-only: firestore.rules denies every client read and write)
 *   record_type "contact", record_id, sub_account_id, agency_id
 *   name, email, phone, company, tags          what the bin lists (copies, so a list never reads `data`)
 *   name_lower, email_lower, phone_tail        search: prefix of the name / email, or of the phone's last 10 digits
 *   deleted_at (ISO), expires_at (Date: the TTL field), deleted_by { type, id, name }
 *   via        "manual" (a person in the app) | "bulk" (a bulk action) | "workflow" | "system"
 *   bulk_action_id, bulk_action_title          set when a bulk delete removed it ("Undo whole bulk delete")
 *   data       the contact document as it was (not indexed)
 *
 * A marker document under the same id with `skip` set and no sub_account_id (never listed) tells the delete trigger
 * not to keep a contact: the duplicates removed by a merge (their history moved to the contact that was kept).
 */
const RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const COLLECTION = "RecycleBin";
const MARKER_TTL_MS = DAY_MS;

/** Most contacts one restore / delete-forever call takes (the browser sends bigger selections in parts). */
const MAX_IDS_PER_CALL = 100;
/** Entries one "empty bin" / "undo bulk delete" call goes through (the browser calls again while `more`). */
const MAX_SWEEP_PER_CALL = 300;
const PAGE_MAX = 100;

const binId = (contactId) => `Contact_${contactId}`;
const str = (v) => (typeof v === "string" ? v.trim() : v === null || v === undefined ? "" : String(v).trim());

/** Milliseconds of a Firestore Timestamp, a Date, an ISO string or a number; null when it is none of them. */
function toMs(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  if (typeof v.toMillis === "function") return v.toMillis();
  if (typeof v === "object" && Number.isFinite(v._seconds)) return v._seconds * 1000 + Math.floor((v._nanoseconds || 0) / 1e6);
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

function contactName(c = {}) {
  return [str(c.first_name), str(c.last_name)].filter(Boolean).join(" ")
    || str(c.full_name) || str(c.name) || str(c.email) || str(c.phone) || str(c.company_name) || "Unnamed contact";
}

/** The last 10 digits of a phone number (Indian mobile numbers without +91 / 0), "" when it has fewer than 4. */
function phoneTail(phone) {
  const d = str(phone).replace(/\D/g, "");
  return d.length >= 4 ? d.slice(-10) : "";
}

/** How it went: the kind of actor that deleted it. */
function viaOf(actor, bulkAction) {
  if (bulkAction?.id) return "bulk";
  if (actor?.type === "user") return "manual";
  if (actor?.type === "workflow") return "workflow";
  return "system";
}

/**
 * The RecycleBin document for a contact deleted at `now` (ms). `data`: the contact as it was (no id inside).
 * `actor`: { type, id, name } of whoever deleted it (null: the system). `bulkAction`: { id, title } of a bulk delete.
 */
function buildEntry(contactId, data, { actor = null, bulkAction = null, now = Date.now(), agencyId = null } = {}) {
  const contact = { ...(data || {}) };
  delete contact.id;
  const name = contactName(contact);
  const email = str(contact.email);
  const phone = str(contact.phone);
  return {
    record_type: "contact",
    record_id: String(contactId),
    sub_account_id: str(contact.sub_account_id),
    agency_id: str(contact.agency_id) || agencyId || null,
    name,
    email: email || null,
    phone: phone || null,
    company: str(contact.company || contact.company_name || contact.business_name) || null,
    tags: Array.isArray(contact.tags) ? contact.tags.map(str).filter(Boolean).slice(0, 10) : [],
    name_lower: name.toLowerCase(),
    email_lower: email.toLowerCase(),
    phone_tail: phoneTail(phone),
    deleted_at: new Date(now).toISOString(),
    expires_at: new Date(now + RETENTION_DAYS * DAY_MS),
    deleted_by: actor ? { type: str(actor.type) || "system", id: str(actor.id) || null, name: str(actor.name).slice(0, 120) || null } : { type: "system", id: "system", name: "System" },
    via: viaOf(actor, bulkAction),
    bulk_action_id: bulkAction?.id ? String(bulkAction.id) : null,
    bulk_action_title: bulkAction?.id ? str(bulkAction.title).slice(0, 200) || null : null,
    data: contact,
  };
}

/** The "do not keep this one" marker (merge). Has no sub_account_id, so no list ever shows it. */
function skipMarker(reason, { now = Date.now(), extra = {} } = {}) {
  return { skip: String(reason || "skip"), ...extra, created_at: new Date(now).toISOString(), expires_at: new Date(now + MARKER_TTL_MS) };
}

/** True for a usable entry of this sub-account (not a marker, not past its time). */
function isLiveEntry(entry, accountId, now = Date.now()) {
  if (!entry || entry.skip || entry.record_type !== "contact") return false;
  if (accountId && entry.sub_account_id !== accountId) return false;
  const exp = toMs(entry.expires_at);
  return exp === null || exp > now;
}

/**
 * The contact document a restore writes: the kept data, a fresh updated_at (the large-account search index picks up
 * the change from it), restored_at / restored_by (the audit log says "Contact Restored", workflows do not see a new
 * contact) and the audit stamp of the person restoring it.
 */
function restoredContact(entry, { now = Date.now(), uid = null, stamp = null } = {}) {
  const at = new Date(now).toISOString();
  const out = { ...(entry.data || {}), sub_account_id: entry.sub_account_id, updated_at: at, restored_at: at, restored_by: uid || null };
  delete out.id;
  return stamp ? { ...out, ...stamp } : out;
}

/** What a list row shows (never the whole contact). */
function summaryOf(id, entry, now = Date.now()) {
  const exp = toMs(entry.expires_at);
  return {
    id: entry.record_id || String(id).replace(/^Contact_/, ""),
    name: entry.name || "Unnamed contact",
    email: entry.email || null,
    phone: entry.phone || null,
    company: entry.company || null,
    tags: Array.isArray(entry.tags) ? entry.tags : [],
    deleted_at: entry.deleted_at || null,
    expires_at: exp === null ? null : new Date(exp).toISOString(),
    days_left: exp === null ? null : Math.max(0, Math.ceil((exp - now) / DAY_MS)),
    deleted_by: entry.deleted_by?.name || null,
    deleted_by_type: entry.deleted_by?.type || "system",
    via: entry.via || "system",
    bulk_action_id: entry.bulk_action_id || null,
    bulk_action_title: entry.bulk_action_title || null,
  };
}

/**
 * How a search box value is looked up: { field, from, to } (a prefix range on one field), or null for no search.
 *   has "@"                     email prefix (lower case)
 *   mostly digits (3 or more)   prefix of the phone's last 10 digits (more than 10 typed: the last 10)
 *   anything else               name prefix (lower case)
 */
function searchPlan(q) {
  const s = str(q).toLowerCase().slice(0, 100);
  if (!s) return null;
  const range = (field, v) => ({ field, from: v, to: `${v}` });
  if (s.includes("@")) return range("email_lower", s);
  const digits = s.replace(/\D/g, "");
  const rest = s.replace(/[\d\s()+.-]/g, "");
  if (digits.length >= 3 && !rest) return range("phone_tail", digits.length > 10 ? digits.slice(-10) : digits);
  return range("name_lower", s);
}

/** Unique, non-empty, Firestore-safe ids (max `max`). Throws { code: "invalid-argument" } on a bad list. */
function cleanIds(ids, max = MAX_IDS_PER_CALL) {
  if (!Array.isArray(ids) || !ids.length) throw Object.assign(new Error("Choose at least one contact."), { code: "invalid-argument" });
  const out = [...new Set(ids.map((v) => str(v)).filter((v) => v && /^[A-Za-z0-9_-]{1,128}$/.test(v)))];
  if (!out.length) throw Object.assign(new Error("Choose at least one contact."), { code: "invalid-argument" });
  if (out.length > max) throw Object.assign(new Error(`At most ${max} contacts at a time.`), { code: "invalid-argument" });
  return out;
}

module.exports = {
  RETENTION_DAYS, DAY_MS, COLLECTION, MAX_IDS_PER_CALL, MAX_SWEEP_PER_CALL, PAGE_MAX,
  binId, toMs, contactName, phoneTail, viaOf, buildEntry, skipMarker, isLiveEntry, restoredContact, summaryOf, searchPlan, cleanIds,
};
