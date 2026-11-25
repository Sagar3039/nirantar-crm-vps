/**
 * Contact import into a large sub-account: which existing contacts can the file's rows match? Looked up by the rows' own
 * Contact IDs, emails and phones, never by reading the whole contact list (78,000 contacts = 126 MB).
 * The result is handed to planContactImport (csvHelper.js), which decides exactly as it does with the full list.
 *
 * Firestore only finds exact values, while the import compares emails in lower case and phones on their last 10 digits.
 * So every email / phone is looked up in the forms it may be stored in: as typed, the usual ones, and the ways this
 * sub-account really writes phones and emails (learned from a sample of its contacts). Pure: the reads are passed in.
 */
import { fieldPathSafe, importEmailKey, importPhoneKey, IMPORT_PROTECTED_FIELDS } from "../utils/csvHelper.js";
import { eachInSlices, runPool, withRetry } from "./importRun.js";

/** Firestore "in" takes at most 30 values; firestore.rules refuses more than about 15 document ids in one query. */
const IN_LIMIT = { id: 10, email: 30, phone: 30 };
const MAX_PHONE_FORMATS = 6;

/* ---- the forms a value may be stored in --------------------------------------------------------------------------- */

/** "+91 98765-43210" -> "+91 #####-#####" (its last 10 digits replaced), or "" when it has fewer than 10 digits. */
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

/** Ways people capitalise an email: "asha.rao@gmail.com" -> "Asha.rao@gmail.com", "Asha.Rao@Gmail.com", ... */
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const words = (s) => s.replace(/(^|[._+-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());
const casing = (local, domain) => (email) => {
  const at = email.lastIndexOf("@");
  return at < 0 ? local(email) : `${local(email.slice(0, at))}@${domain(email.slice(at + 1))}`;
};
const same = (s) => s;
const upper = (s) => s.toUpperCase();
const EMAIL_CASINGS = [casing(cap, same), casing(words, same), casing(upper, upper), casing(cap, cap), casing(words, cap), casing(same, cap), casing(upper, same)];

/** How this sub-account writes phones and emails: { phones: [format, ...] (commonest first), emails: [casing, ...] }. */
export function storedFormats(contacts = []) {
  const phones = new Map();
  const emails = new Set();
  for (const c of contacts) {
    const f = phoneFormat(c?.phone);
    if (f) phones.set(f, (phones.get(f) || 0) + 1);
    const e = String(c?.email ?? "").trim();
    const low = e.toLowerCase();
    if (e !== low) EMAIL_CASINGS.filter((as) => as(low) === e).forEach((as) => emails.add(as));
  }
  const top = [...phones.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_PHONE_FORMATS).map(([f]) => f);
  return { phones: top, emails: [...emails] };
}

/** The forms an email may be stored in (see the file comment). */
export function storedEmailForms(raw, formats = {}) {
  const typed = String(raw ?? "").trim();
  if (!typed) return [];
  const low = typed.toLowerCase();
  return [...new Set([typed, low, ...(formats.emails || []).map((as) => as(low))])];
}

/** The forms a phone may be stored in (see the file comment). [] when it is too short to match anything. */
export function storedPhoneForms(raw, formats = {}, dialCodes = ["91", "1"]) {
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

/* ---- rows nothing can be matched on ------------------------------------------------------------------------------- */

function hash53(str, seed) {
  let a = 0xdeadbeef ^ seed;
  let b = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    a = Math.imul(a ^ ch, 2654435761);
    b = Math.imul(b ^ ch, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}

/** What differs between two runs of the same file: the dates, the tags the import adds, the resolved owner. */
const NOT_THE_ROW = new Set(["created_date", "updated_at", "created_by_id", "created_by_name", "created_source", "import_file", "tags", "import_lists", "assigned_to"]);

/**
 * A row without an email or phone can't be recognised by them when an import that stopped half-way is run again. It gets
 * its contact id from the file name, its line and its values instead (row._import_id), so the same row of the same file
 * is the same contact the second time.
 */
export function stampImportIds(rows, lines, { accountId = "", fileName = "" } = {}) {
  rows.forEach((row, i) => {
    if (importEmailKey(row.email) || importPhoneKey(row.phone)) return;
    const values = Object.entries(row).filter(([k]) => !k.startsWith("_") && !NOT_THE_ROW.has(k)).sort(([a], [b]) => (a < b ? -1 : 1));
    const key = JSON.stringify([accountId, fileName, lines[i], values]);
    row._import_id = [1, 2].map((seed) => hash53(key, seed).toString(36).padStart(11, "0")).join("");
  });
}

/* ---- the look-up --------------------------------------------------------------------------------------------------- */

/** Only what the plan and buildImportUpdate read of an existing contact: 75,000 matches stay small in memory. */
function slimmer(rows, mode) {
  const keys = new Set();
  const custom = new Set();
  if (mode === "create_update" || mode === "update") {
    ["status", "source", "tags", "import_lists", "last_activity"].forEach((k) => keys.add(k));
    const addPath = (p) => (p.startsWith("custom_fields.") ? custom.add(p.slice(14)) : keys.add(p));
    for (const row of rows) {
      for (const k of Object.keys(row)) if (!IMPORT_PROTECTED_FIELDS.has(k) && !k.startsWith("_")) addPath(k);
      for (const ck of Object.keys(row.custom_fields || {})) custom.add(ck);
      for (const p of row._clear || []) addPath(String(p || ""));
    }
  }
  const list = [...keys];
  // A key that can't be a field path makes the update write the whole merged map: then all of it is needed.
  const wholeMap = [...custom].some((ck) => !fieldPathSafe(ck));
  return (c) => {
    const out = { id: c.id, email: c.email, phone: c.phone };
    for (const k of list) if (c[k] !== undefined) out[k] = c[k];
    if (custom.size && c.custom_fields && typeof c.custom_fields === "object") {
      out.custom_fields = wholeMap ? c.custom_fields : Object.fromEntries(Object.entries(c.custom_fields).filter(([ck]) => custom.has(ck)));
    }
    return out;
  };
}

const contactIdOf = (row) => String(row?._contact_id ?? "").trim();

/**
 * The existing contacts the rows may match, in id order (the order a full list comes in).
 *   whereIn(field, values)  the sub-account's contacts whose "id" / "email" / "phone" is one of a few values (IN_LIMIT)
 *   sample()                some of its contacts (to learn how phones / emails are written there)
 * onProgress(rowsChecked, rows); shouldStop() true ends it early. A lost connection is waited out, then thrown: never
 * treated as "no duplicates".
 * -> { existing, stopped }
 */
export async function findExistingForImport(rows, {
  whereIn, sample = null, dialCodes = ["91", "1"], mode, concurrency = 16, onProgress = null, shouldStop = null, retry = {},
} = {}) {
  const slim = slimmer(rows, mode);
  const found = new Map();
  const opts = { ...retry, shouldStop };
  const formats = storedFormats(sample ? await withRetry(sample, opts) : []);

  let doneChunks = 0;
  let shown = 0;
  const lookUp = async (field, values, chunksAfter) => {
    const chunks = [];
    for (let i = 0; i < values.length; i += IN_LIMIT[field]) chunks.push(values.slice(i, i + IN_LIMIT[field]));
    const all = doneChunks + chunks.length + chunksAfter;
    await runPool(chunks, concurrency, async (chunk) => {
      for (const c of await withRetry(() => whereIn(field, chunk), opts)) found.set(c.id, slim(c));
      doneChunks += 1;
      shown = Math.max(shown, Math.floor((doneChunks / all) * rows.length));
      onProgress?.(shown, rows.length);
    }, { shouldStop });
  };
  const unique = async (list, forms) => {
    const out = new Set();
    await eachInSlices(list, (row) => { for (const f of forms(row)) out.add(f); });
    return [...out];
  };

  // Contact IDs first, then emails, then phones: a row that is matched needs no further look-up (findMatch's order).
  const guess = (list, perRow) => Math.ceil((list.length * perRow) / IN_LIMIT.email);
  const ids = await unique(rows, (r) => [contactIdOf(r), r._import_id].filter(Boolean));
  let left = rows;
  onProgress?.(0, rows.length);
  await lookUp("id", ids, guess(rows, 4));
  left = left.filter((r) => !found.has(contactIdOf(r)));

  await lookUp("email", await unique(left, (r) => storedEmailForms(r.email, formats)), guess(left.filter((r) => importPhoneKey(r.phone)), 3));
  const emailKeys = new Set([...found.values()].map((c) => importEmailKey(c.email)));
  left = left.filter((r) => !emailKeys.has(importEmailKey(r.email) || null));

  await lookUp("phone", await unique(left, (r) => storedPhoneForms(r.phone, formats, dialCodes)), 0);
  if (shouldStop?.()) return { existing: [], stopped: true };
  onProgress?.(rows.length, rows.length);
  return { existing: [...found.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), stopped: false };
}
