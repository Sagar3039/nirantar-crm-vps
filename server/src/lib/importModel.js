/**
 * Contact import rules (ESM copy of functions/src/contacts/importModel.js, which mirrors the browser import in
 * src/utils/csvHelper.js): the same row -> contact decisions, so a file imported into a PostgreSQL sub-account gives
 * the same contacts as on Firebase. Matching on stored email / phone forms is not needed here: PostgreSQL keeps
 * email_key and phone_tail (see migrations/001). Pure, no database. test/importModel.test.js checks the copy.
 */
import { createHash } from "node:crypto";
import { cleanAdditional, ADDITIONAL_IMPORT_LIMIT } from "./contactAdditional.js";
import { subAccountDialCode } from "./phoneDefault.js";
import { matchOrderOf } from "./contactMatch.js";

/** The built-in lists of the primary Email / Phone ("Additional Emails" / "Additional Phones" columns). */
export const ADDITIONAL_FIELDS = { additional_emails: { kind: "email", primary: "email" }, additional_phones: { kind: "phone", primary: "phone" } };

/**
 * A row's "Additional Emails" / "Additional Phones" (a cell or a list) as clean lists (lib/contactAdditional.js):
 * split on , ; | and new lines, trimmed, phones in international form with the sub-account's calling code, once
 * each, without the primary, at most 10 (GoHighLevel). A blank primary takes the first additional value.
 * `location`: the sub-account's (contactLocation.subAccountLocation). Returns a new row.
 */
export function prepareAdditional(row, location = null) {
  if (!row || typeof row !== "object") return row;
  const out = { ...row };
  for (const [field, { kind, primary }] of Object.entries(ADDITIONAL_FIELDS)) {
    if (isBlank(out[field])) {
      delete out[field];
      continue;
    }
    // Phones without "+" take the SUB-ACCOUNT's calling code (lib/phoneDefault.js), never the contact's own country.
    const dialCode = kind === "phone" ? location?.dialCode || subAccountDialCode(location, "1") : null;
    const r = cleanAdditional({ primary: out[primary], values: out[field], kind, dialCode, max: ADDITIONAL_IMPORT_LIMIT });
    if (r.primary && isBlank(out[primary])) out[primary] = r.primary;
    if (r.list.length) out[field] = r.list;
    else delete out[field];
  }
  return out;
}

/** Lower-cased trimmed email, or "" when absent. */
export const importEmailKey = (v) => String(v || "").trim().toLowerCase();

/** Last 10 digits of a phone number (country-code agnostic), or "" when too short to match. */
export const importPhoneKey = (v) => {
  const digits = String(v || "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : "";
};

/** Fields an import never writes onto an EXISTING contact (identity, tenancy and provenance). */
export const IMPORT_PROTECTED_FIELDS = new Set([
  "id", "_id", "sub_account_id", "agency_id",
  "created_date", "created_at", "created_source", "created_by_name", "created_by_id",
  "import_file", "source", "status", "tags", "custom_fields", "import_lists",
]);

/** Kept by the server only (lastActivity.js) / the audit stamp: never copied from a file. */
export const SERVER_CONTACT_FIELDS = ["last_activity_at", "last_activity_type"];
export const ACTOR_STAMP_FIELDS = ["updated_by", "updated_by_source", "updated_by_at", "updated_by_ref", "updated_by_name"];
/** Import bookkeeping on a row: never written to a contact. */
export const IMPORT_INTERNAL_KEYS = ["_row", "_warnings", "_clear", "_contact_id", "_import_id"];

export const isBlank = (v) => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

/** Tags once each, trimmed: "Lead", "lead " and "LEAD" are one tag (the first spelling stays). src/lib/tagNames.js. */
export function uniqueTags(list) {
  const seen = new Set();
  const out = [];
  for (const t of Array.isArray(list) ? list : []) {
    const s = typeof t === "string" ? t.trim() : "";
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
  }
  return out;
}

/**
 * The row as contact data: no server-kept fields, no bookkeeping; a file's "Last Activity At" kept as the legacy
 * last_activity (data only: an imported contact's "Last activity" stays blank until a message or call).
 */
export function importRowFields(row) {
  if (!row || typeof row !== "object") return row;
  const out = { ...row };
  for (const f of SERVER_CONTACT_FIELDS) delete out[f];
  for (const f of ACTOR_STAMP_FIELDS) delete out[f];
  for (const k of IMPORT_INTERNAL_KEYS) delete out[k];
  if (!isBlank(row.last_activity_at) && isBlank(row.last_activity)) out.last_activity = row.last_activity_at;
  if (Array.isArray(row.tags)) out.tags = uniqueTags(row.tags);
  return out;
}

// Additional emails / phones are merged on import (GoHighLevel), never cleared by a blank cell.
export const IMPORT_NEVER_CLEARED = new Set(["first_name", "email", "phone", "full_name", "additional_emails", "additional_phones", ...IMPORT_PROTECTED_FIELDS]);

/** Can `key` be one segment of a Firestore field path ("custom_fields.<key>")? */
export const fieldPathSafe = (key) => typeof key === "string" && key.length > 0 && !/[.~*/[\]]/.test(key) && !/^__.*__$/.test(key);

/** The partial update a row applies to an existing contact (csvHelper.buildImportUpdate). null: nothing to change. */
export function buildImportUpdate(row, existing = {}) {
  const patch = {};
  const clears = Array.isArray(row?._clear) ? row._clear : [];
  row = importRowFields(row);
  const custom = {};
  for (const [k, v] of Object.entries(row || {})) {
    if (IMPORT_PROTECTED_FIELDS.has(k) || isBlank(v)) continue;
    if (k.startsWith("custom_fields.")) {
      custom[k.slice(14)] = v;
      continue;
    }
    if (ADDITIONAL_FIELDS[k]) {
      // Merged with what the contact has (GoHighLevel: "combined with the ones already associated with the contact").
      const { kind, primary } = ADDITIONAL_FIELDS[k];
      const have = Array.isArray(existing[k]) ? existing[k] : [];
      const merged = cleanAdditional({ primary: isBlank(row[primary]) ? existing[primary] : row[primary], values: v, kind, existing: have }).list;
      if (JSON.stringify(have) !== JSON.stringify(merged)) patch[k] = merged;
      continue;
    }
    if (JSON.stringify(existing[k]) !== JSON.stringify(v)) patch[k] = v;
  }
  for (const k of ["status", "source"]) {
    if (!isBlank(row?.[k]) && isBlank(existing[k])) patch[k] = row[k];
  }
  if (row?.custom_fields && typeof row.custom_fields === "object") {
    for (const [ck, cv] of Object.entries(row.custom_fields)) {
      if (!isBlank(cv)) custom[ck] = cv;
    }
  }
  for (const path of clears) {
    const p = String(path || "");
    if (p.startsWith("custom_fields.")) {
      const id = p.slice(14);
      if (!(id in custom) && !isBlank(existing.custom_fields?.[id])) custom[id] = "";
    } else if (p && !IMPORT_NEVER_CLEARED.has(p) && !(p in patch) && !isBlank(existing[p])) {
      patch[p] = "";
    }
  }
  const changed = Object.entries(custom).filter(([ck, cv]) => JSON.stringify(existing.custom_fields?.[ck]) !== JSON.stringify(cv));
  if (changed.length) {
    if (changed.every(([ck]) => fieldPathSafe(ck))) {
      for (const [ck, cv] of changed) patch[`custom_fields.${ck}`] = cv;
    } else {
      patch.custom_fields = { ...(existing.custom_fields || {}), ...Object.fromEntries(changed) };
    }
  }
  const have = new Set((Array.isArray(existing.tags) ? existing.tags : []).map((t) => String(t).trim().toLowerCase()));
  const newTags = uniqueTags(row?.tags).filter((t) => !have.has(t.toLowerCase()));
  if (newTags.length) patch.tags = newTags; // applied with arrayUnion
  const inLists = new Set(Array.isArray(existing.import_lists) ? existing.import_lists : []);
  const newLists = (Array.isArray(row?.import_lists) ? row.import_lists : []).filter((k) => k && !inLists.has(k));
  if (newLists.length) patch.import_lists = newLists; // applied with arrayUnion
  return Object.keys(patch).length ? patch : null;
}

/**
 * What happens to each row (csvHelper.planContactImport): matched on Contact ID, then email, then phone, then the
 * row's own id (_import_id); rows earlier in the list count too. A row matched only by PHONE is skipped with reason
 * "phone_match" in every mode: the existing contact stays as it is (lib/contactMatch.js). -> [{ action, row, target?,
 * reason?, by? }] (by: "id" | "email" on an update)
 */
export function importPlanner({ mode, deduplicationSettings } = {}) {
  const allowDuplicates = mode === "create_all" || deduplicationSettings?.allow_duplicates === true;
  const matchOrder = matchOrderOf(deduplicationSettings);
  const byEmail = new Map();
  const byPhone = new Map();
  const byId = new Map();
  const index = (entry, data) => {
    const e = importEmailKey(data?.email);
    const p = importPhoneKey(data?.phone);
    if (e && !byEmail.has(e)) byEmail.set(e, entry);
    if (p && !byPhone.has(p)) byPhone.set(p, entry);
  };
  const addExisting = (c) => {
    if (c && c.id) {
      index({ existing: c }, c);
      byId.set(String(c.id), { existing: c });
    }
  };
  // The duplicate rule (server/src/lib/contactMatch.js): the row's Contact ID, else EMAIL, else PHONE, else the row's
  // own id (an earlier run of the same file). `by` says which.
  const findMatch = (row) => {
    const id = String(row?._contact_id ?? "").trim();
    if (id && byId.has(id)) return { ...byId.get(id), by: "id" };
    for (const k of matchOrder) {
      const e = k === "email" ? importEmailKey(row?.email) : "";
      if (e && byEmail.has(e)) return { ...byEmail.get(e), by: "email" };
      const p = k === "phone" ? importPhoneKey(row?.phone) : "";
      if (p && byPhone.has(p)) return { ...byPhone.get(p), by: "phone" };
    }
    return (row?._import_id && byId.has(row._import_id) && { ...byId.get(row._import_id), by: "id" }) || null;
  };
  const plan = [];
  const add = (row) => {
    const match = allowDuplicates && mode !== "create_update" && mode !== "update" ? null : findMatch(row);
    if (!match) {
      if (mode === "update") {
        plan.push({ action: "skip", row, reason: "no_match" });
        return;
      }
      const entry = { action: "create", row };
      plan.push(entry);
      index({ pending: entry }, row);
      return;
    }
    const target = match.existing || match.pending;
    // No email match but the same phone: the existing contact stays as it is, in every mode (nothing written).
    if (match.by === "phone") plan.push({ action: "skip", row, reason: "phone_match", target });
    else if (mode === "create_update" || mode === "update") plan.push({ action: "update", row, target, by: match.by });
    else plan.push({ action: "skip", row, reason: "duplicate", target });
  };
  return { addExisting, add, plan };
}

export function planContactImport(rows = [], existingContacts = [], opts = {}) {
  const planner = importPlanner(opts);
  (existingContacts || []).forEach(planner.addExisting);
  (rows || []).forEach(planner.add);
  return planner.plan;
}



/** Who / what the row is, for the error list (bulkActionModel.rowLabel). */
export function rowLabel(row) {
  const r = row || {};
  const name = `${r.first_name && r.first_name !== "Unknown" ? r.first_name : ""} ${r.last_name || ""}`.trim();
  return String(name || String(r.email || r.phone || r.company || "").trim()).slice(0, 120);
}

export const SAFE_KEY = /^(?!__.*__$)[A-Za-z0-9_][A-Za-z0-9_ .-]{0,99}$/;

/**
 * A row as the browser sent it, cleaned: only plain values, no server-kept / tenancy fields, bookkeeping kept.
 * Returns null for something that is not a row.
 */
export function cleanRow(raw, accountId) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!SAFE_KEY.test(k) && !IMPORT_INTERNAL_KEYS.includes(k)) continue;
    if (["id", "_id", "sub_account_id", "agency_id", "created_by_id", ...SERVER_CONTACT_FIELDS, ...ACTOR_STAMP_FIELDS].includes(k)) continue;
    if (typeof v === "function" || typeof v === "symbol") continue;
    out[k] = v;
  }
  out.sub_account_id = accountId;
  out._row = Number.isFinite(Number(raw._row)) ? Number(raw._row) : null;
  out._warnings = Array.isArray(raw._warnings) ? raw._warnings.map((w) => String(w).slice(0, 300)).slice(0, 20) : [];
  if (raw._clear !== undefined) out._clear = Array.isArray(raw._clear) ? raw._clear.map(String).slice(0, 200) : [];
  for (const k of ["_contact_id", "_import_id"]) {
    if (raw[k] !== undefined && raw[k] !== null && raw[k] !== "") out[k] = String(raw[k]).slice(0, 128);
    else delete out[k];
  }
  return out;
}

/** A failed write in plain words. */
export function importWriteError(err) {
  const code = String(err?.code ?? "");
  if (code === "3" || code.includes("invalid-argument") || code.includes("INVALID_ARGUMENT")) {
    return `A value in this row can't be saved: ${String(err?.message || "").slice(0, 160)}`;
  }
  return String(err?.message || "Could not be saved").slice(0, 200);
}

export const SKIP_REASON = {
  duplicate: "Duplicate of an existing contact (same email) - skipped",
  no_match: "No existing contact with this email or phone to update - skipped",
  phone_match: "Matched existing contact by phone - left unchanged",
};


/** The id a new contact made from this row gets: its own row id, else one made from the job and its line. */
export function createIdFor(jobId, row, index = 0) {
  if (row?._import_id) return String(row._import_id);
  const key = `${jobId}:${Number.isFinite(row?._row) && row._row !== null ? row._row : `i${index}`}`;
  return createHash("sha1").update(key).digest("base64url").replace(/[^A-Za-z0-9]/g, "x").slice(0, 20);
}
