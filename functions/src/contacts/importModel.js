/**
 * Contact import rules on the server: the same decisions the browser import made (src/utils/csvHelper.js
 * planContactImport / buildImportUpdate / importRowFields and src/lib/importDuplicates.js stored*Forms), so a file
 * imported by the server job (contacts/importJob.js) gives the same contacts as before. Pure, no Firestore.
 * tests/contact-import-server-parity.test.js runs both copies on the same rows and checks they agree.
 */

/** Lower-cased trimmed email, or "" when absent. */
const importEmailKey = (v) => String(v || "").trim().toLowerCase();

/** Last 10 digits of a phone number (country-code agnostic), or "" when too short to match. */
const importPhoneKey = (v) => {
  const digits = String(v || "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : "";
};

/** Fields an import never writes onto an EXISTING contact (identity, tenancy and provenance). */
const IMPORT_PROTECTED_FIELDS = new Set([
  "id", "_id", "sub_account_id", "agency_id",
  "created_date", "created_at", "created_source", "created_by_name", "created_by_id",
  "import_file", "source", "status", "tags", "custom_fields", "import_lists",
]);

/** Kept by the server only (lastActivity.js) / the audit stamp: never copied from a file. */
const SERVER_CONTACT_FIELDS = ["last_activity_at", "last_activity_type"];
const ACTOR_STAMP_FIELDS = ["updated_by", "updated_by_source", "updated_by_at", "updated_by_ref", "updated_by_name"];
/** Import bookkeeping on a row: never written to a contact. */
const IMPORT_INTERNAL_KEYS = ["_row", "_warnings", "_clear", "_contact_id", "_import_id"];

const isBlank = (v) => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

/** Tags once each, trimmed: "Lead", "lead " and "LEAD" are one tag (the first spelling stays). src/lib/tagNames.js. */
function uniqueTags(list) {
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

/** The row as contact data: no server-kept fields, no bookkeeping; a file's "Last Activity At" kept as last_activity. */
function importRowFields(row) {
  if (!row || typeof row !== "object") return row;
  const out = { ...row };
  for (const f of SERVER_CONTACT_FIELDS) delete out[f];
  for (const f of ACTOR_STAMP_FIELDS) delete out[f];
  for (const k of IMPORT_INTERNAL_KEYS) delete out[k];
  if (!isBlank(row.last_activity_at) && isBlank(row.last_activity)) out.last_activity = row.last_activity_at;
  if (Array.isArray(row.tags)) out.tags = uniqueTags(row.tags);
  return out;
}

const IMPORT_NEVER_CLEARED = new Set(["first_name", "email", "phone", "full_name", ...IMPORT_PROTECTED_FIELDS]);

/** Can `key` be one segment of a Firestore field path ("custom_fields.<key>")? */
const fieldPathSafe = (key) => typeof key === "string" && key.length > 0 && !/[.~*/[\]]/.test(key) && !/^__.*__$/.test(key);

/** The partial update a row applies to an existing contact (csvHelper.buildImportUpdate). null: nothing to change. */
function buildImportUpdate(row, existing = {}) {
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
 * row's own id (_import_id); rows earlier in the list count too. -> [{ action, row, target?, reason? }]
 */
function importPlanner({ mode, deduplicationSettings } = {}) {
  const allowDuplicates = mode === "create_all" || deduplicationSettings?.allow_duplicates === true;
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
    const e = importEmailKey(row?.email);
    if (e && byEmail.has(e)) return { ...byEmail.get(e), by: "email" };
    const p = importPhoneKey(row?.phone);
    if (p && byPhone.has(p)) return { ...byPhone.get(p), by: "phone" };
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
    else plan.push({ action: "skip", row, reason: "duplicate" });
  };
  return { addExisting, add, plan };
}

function planContactImport(rows = [], existingContacts = [], opts = {}) {
  const planner = importPlanner(opts);
  (existingContacts || []).forEach(planner.addExisting);
  (rows || []).forEach(planner.add);
  return planner.plan;
}

// ---- the forms an email / phone may be stored in (importDuplicates.js) -------------------------------------------

const MAX_PHONE_FORMATS = 6;

function phoneFormat(phone) {
  const s = String(phone ?? "").trim();
  if (s.replace(/\D/g, "").length < 10) return "";
  const out = s.split("");
  for (let i = out.length - 1, left = 10; i >= 0 && left > 0; i--) {
    if (/\d/.test(out[i])) {
      out[i] = "#";
      left--;
    }
  }
  return out.join("");
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const words = (s) => s.replace(/(^|[._+-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());
const casing = (local, domain) => (email) => {
  const at = email.lastIndexOf("@");
  return at < 0 ? local(email) : `${local(email.slice(0, at))}@${domain(email.slice(at + 1))}`;
};
const same = (s) => s;
const upper = (s) => s.toUpperCase();
const EMAIL_CASINGS = [casing(cap, same), casing(words, same), casing(upper, upper), casing(cap, cap), casing(words, cap), casing(same, cap), casing(upper, same)];

/**
 * How a sub-account writes phones and emails, learned from a sample of its contacts. Plain data (it is kept on the job
 * between runs): { phones: [format, ...], emails: [index into EMAIL_CASINGS, ...] }.
 */
function storedFormats(contacts = []) {
  const phones = new Map();
  const emails = new Set();
  for (const c of contacts) {
    const f = phoneFormat(c?.phone);
    if (f) phones.set(f, (phones.get(f) || 0) + 1);
    const e = String(c?.email ?? "").trim();
    const low = e.toLowerCase();
    if (e !== low) EMAIL_CASINGS.forEach((as, i) => { if (as(low) === e) emails.add(i); });
  }
  const top = [...phones.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_PHONE_FORMATS).map(([f]) => f);
  return { phones: top, emails: [...emails].sort((a, b) => a - b) };
}

function storedEmailForms(raw, formats = {}) {
  const typed = String(raw ?? "").trim();
  if (!typed) return [];
  const low = typed.toLowerCase();
  return [...new Set([typed, low, ...(formats.emails || []).map((i) => EMAIL_CASINGS[i]).filter(Boolean).map((as) => as(low))])];
}

function storedPhoneForms(raw, formats = {}, dialCodes = ["91", "1"]) {
  const typed = String(raw ?? "").trim();
  const digits = typed.replace(/\D/g, "");
  if (digits.length < 7) return [];
  if (digits.length < 10) return [...new Set([typed, digits, `+${digits}`])];
  const last10 = digits.slice(-10);
  const country = digits.slice(0, -10).replace(/^0+/, "");
  const out = [typed, digits, last10];
  if (country) out.push(`+${country}${last10}`);
  else for (const d of dialCodes) out.push(`+${d}${last10}`);
  for (const f of formats.phones || []) {
    let i = 0;
    out.push(f.replace(/#/g, () => last10[i++]));
  }
  return [...new Set(out)];
}

// ---- rows the browser sends --------------------------------------------------------------------------------------

/** Who / what the row is, for the error list (bulkActionModel.rowLabel). */
function rowLabel(row) {
  const r = row || {};
  const name = `${r.first_name && r.first_name !== "Unknown" ? r.first_name : ""} ${r.last_name || ""}`.trim();
  return String(name || String(r.email || r.phone || r.company || "").trim()).slice(0, 120);
}

const SAFE_KEY = /^(?!__.*__$)[A-Za-z0-9_][A-Za-z0-9_ .-]{0,99}$/;

/**
 * A row as the browser sent it, cleaned: only plain values, no server-kept / tenancy fields, bookkeeping kept.
 * Returns null for something that is not a row.
 */
function cleanRow(raw, accountId) {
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
function importWriteError(err) {
  const code = String(err?.code ?? "");
  if (code === "3" || code.includes("invalid-argument") || code.includes("INVALID_ARGUMENT")) {
    return `A value in this row can't be saved: ${String(err?.message || "").slice(0, 160)}`;
  }
  return String(err?.message || "Could not be saved").slice(0, 200);
}

/**
 * The phone part of an email-match update (server/src/lib/contactMatch.js phoneChangePatch): a different phone replaces
 * the contact's phone and the old number is kept in additional_phones. -> { phone, additional_phones } | null
 */
function phoneChangePatch(existing, incomingPhone) {
  const next = String(incomingPhone ?? "").trim();
  if (!next) return null;
  const keyOf = (v) => importPhoneKey(v) || String(v ?? "").replace(/\D/g, "");
  const old = String(existing?.phone ?? "").trim();
  if (old && keyOf(old) === keyOf(next)) return null;
  const extra = (Array.isArray(existing?.additional_phones) ? existing.additional_phones : []).filter((x) => x && keyOf(x) !== keyOf(next));
  const additional = old && !extra.some((x) => keyOf(x) === keyOf(old)) ? [old, ...extra] : extra;
  return { phone: next, additional_phones: additional.slice(0, 50) };
}

/** An import update with the phone rule applied (null when nothing is left to write). */
function withPhoneRule(patch, target, row) {
  if (!patch || !("phone" in patch)) return patch;
  const out = { ...patch };
  const change = phoneChangePatch(target, row?.phone);
  delete out.phone;
  if (change) Object.assign(out, change);
  return Object.keys(out).length ? out : null;
}

const SKIP_REASON = {
  duplicate: "Duplicate of an existing contact (same email) - skipped",
  phone_match: "Matched existing contact by phone - left unchanged",
  no_match: "No existing contact with this email or phone to update - skipped",
};

module.exports = {
  importEmailKey, importPhoneKey, IMPORT_PROTECTED_FIELDS, importRowFields, buildImportUpdate, fieldPathSafe,
  importPlanner, planContactImport, storedFormats, storedEmailForms, storedPhoneForms, rowLabel, cleanRow,
  importWriteError, SKIP_REASON, EMAIL_CASINGS, uniqueTags, phoneChangePatch, withPhoneRule,
};
