import { collection, addDoc, setDoc, updateDoc, doc, arrayUnion, writeBatch } from "firebase/firestore";
import { db } from "../lib/firebase.js";
import { stripServerContactFields } from "../lib/lastActivity.js";
import {
  autoMapContactColumns, buildContactImportRecords, buildContactImportRecordsAsync, contactImportCustomFields, contactImportFields,
} from "../lib/contactImportModel.js";
import { customFieldLabel, customFieldValueOf, displayCustomFieldValue } from "../lib/customFieldValues.js";
import { eachInSlices, saveInBatches, yieldToEventLoop } from "../lib/importRun.js";
const _addDoc = async (coll, data) => { const ref = await addDoc(collection(db, coll), data); return { id: ref.id, ...data }; };
const _updateDoc = async (coll, id, data) => { await updateDoc(doc(db, coll, id), data); return { id, ...data }; };
/**
 * RFC-4180 Compliant CSV Parser & Exporter Utility for GoHighLevel Contact Management
 */

// Standard Header Alias Dictionary
const HEADER_ALIASES = {
  first_name: [
    "first_name", "first name", "firstname", "first", "fname",
    "given name", "given_name", "forename"
  ],
  last_name: [
    "last_name", "last name", "lastname", "last", "lname",
    "surname", "family name", "family_name"
  ],
  full_name: [
    "name", "full name", "fullname", "contact name", "contact_name"
  ],
  email: [
    "email", "email address", "email_address", "e-mail", "e_mail", "mail", "contact email"
  ],
  phone: [
    "phone", "phone number", "phone_number", "mobile", "mobile phone",
    "mobile_phone", "telephone", "cell", "cell phone", "contact phone"
  ],
  company: [
    "company", "company name", "company_name", "business name",
    "business_name", "organization", "organisation", "business"
  ],
  job_title: [
    "job_title", "job title", "title", "designation", "role", "position", "occupation"
  ],
  status: [
    "status", "contact type", "contact_type", "type", "stage",
    "lead status", "lead_status", "lifecycle stage"
  ],
  source: [
    "source", "contact source", "contact_source", "lead source", "lead_source", "origin"
  ],
  tags: [
    "tags", "tag", "labels", "label", "categories", "category", "contact tags"
  ],
  address: [
    "address", "street", "street address", "street_address", "address line 1", "address_1"
  ],
  city: [
    "city", "town", "locality"
  ],
  state: [
    "state", "province", "region", "territory"
  ],
  postal_code: [
    "postal code", "postal_code", "zip", "zip code", "zip_code", "postcode"
  ],
  website: [
    "website", "url", "web", "site", "website url", "company website"
  ],
  date_of_birth: [
    "date of birth", "date_of_birth", "dob", "birth date", "birthday"
  ],
  linkedin: [
    "linkedin", "linkedin url", "linkedin_url", "linkedin profile"
  ],
  timezone: [
    "timezone", "time zone", "time_zone", "tz"
  ],
  country: [
    "country", "nation"
  ]
};

/**
 * Normalizes a raw column header string to a canonical contact property key.
 * @param {string} rawHeader
 * @returns {string} Canonical key or original trimmed string
 */
export function normalizeHeaderKey(rawHeader) {
  if (!rawHeader) return "";
  const cleaned = rawHeader.toLowerCase().replace(/['"]/g, "").trim();

  for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.includes(cleaned) || aliases.includes(cleaned.replace(/[_-]/g, " "))) {
      return key;
    }
  }

  // Fallback: sanitized snake_case
  return cleaned.replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
}

/**
 * RFC-4180 CSV parser fed piece by piece: embedded commas / newlines in quotes, escaped quotes (""), CR, LF and CRLF,
 * a leading BOM. Cells are trimmed and rows without any value are left out. push(text) in any pieces (a quote or a
 * CRLF may be cut in two), then finish(); take() hands over the rows completed so far.
 */
export function createCsvParser() {
  let rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let cutQuote = false; // the last piece ended on a quote inside quotes: closing, or the first half of ""
  let cutReturn = false; // ... on a CR: an LF that follows belongs to it
  let atStart = true;

  const endField = () => {
    row.push(field.trim());
    field = "";
  };
  const endRow = () => {
    endField();
    if (row.some((cell) => cell.length > 0)) rows.push(row);
    row = [];
  };

  const push = (text) => {
    const len = text.length;
    if (!len) return;
    let i = atStart && text.charCodeAt(0) === 0xfeff ? 1 : 0;
    atStart = false;
    if (cutQuote) {
      cutQuote = false;
      if (text[i] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    }
    if (cutReturn) {
      cutReturn = false;
      if (text[i] === "\n") i++;
    }
    while (i < len) {
      if (quoted) {
        const q = text.indexOf('"', i);
        if (q < 0) {
          field += text.slice(i);
          return;
        }
        field += text.slice(i, q);
        if (q + 1 >= len) {
          cutQuote = true;
          return;
        }
        if (text[q + 1] === '"') {
          field += '"';
          i = q + 2;
        } else {
          quoted = false;
          i = q + 1;
        }
        continue;
      }
      let j = i;
      let c = -1;
      for (; j < len; j++) {
        c = text.charCodeAt(j);
        if (c === 44 || c === 10 || c === 13 || c === 34) break; // , LF CR "
      }
      if (j > i) field += text.slice(i, j);
      if (j >= len) return;
      i = j + 1;
      if (c === 44) endField();
      else if (c === 34) quoted = true;
      else {
        if (c === 13) {
          if (i >= len) cutReturn = true;
          else if (text.charCodeAt(i) === 10) i++;
        }
        endRow();
      }
    }
  };

  return {
    push,
    finish() {
      if (field.length > 0 || row.length > 0) endRow();
    },
    take() {
      const out = rows;
      rows = [];
      return out;
    },
  };
}

/**
 * The rows of a CSV text (see createCsvParser).
 * @param {string} text - Raw CSV text
 * @returns {Array<Array<string>>} 2D array of rows and cell strings
 */
export function parseRFC4180Csv(text) {
  if (!text || typeof text !== "string") return [];
  const parser = createCsvParser();
  parser.push(text);
  parser.finish();
  return parser.take();
}

const CSV_CHUNK_BYTES = 1024 * 1024;

const readBytes = (blob) => (typeof blob.arrayBuffer === "function"
  ? blob.arrayBuffer()
  : new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error("The file could not be read"));
    reader.readAsArrayBuffer(blob);
  }));

/** UTF-8, or the UTF-16 a byte-order mark announces (Excel "Unicode text"). */
const encodingOf = (b) => (b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : "utf-8");

/**
 * parseRFC4180Csv of a File, 1 MB at a time with pauses, so a 30 MB file never freezes the tab.
 * onProgress({ percent, rows }); isCancelled() true stops it (the result is then null).
 */
export async function parseCsvFile(file, { onProgress = null, isCancelled = null, chunkBytes = CSV_CHUNK_BYTES } = {}) {
  const parser = createCsvParser();
  const rows = [];
  let decoder = null;
  const collect = () => { for (const r of parser.take()) rows.push(r); };
  for (let at = 0; at < file.size; at += chunkBytes) {
    if (isCancelled?.()) return null;
    const bytes = new Uint8Array(await readBytes(file.slice(at, at + chunkBytes)));
    decoder = decoder || new TextDecoder(encodingOf(bytes));
    parser.push(decoder.decode(bytes, { stream: true }));
    collect();
    onProgress?.({ percent: Math.min(100, Math.round(((at + bytes.length) / file.size) * 100)), rows: rows.length });
    await yieldToEventLoop();
  }
  if (decoder) parser.push(decoder.decode());
  parser.finish();
  collect();
  return isCancelled?.() ? null : rows;
}

/**
 * Parses raw tags string (comma/semicolon/pipe separated) into deduplicated array.
 * @param {string|Array} tagsInput
 * @returns {Array<string>}
 */
export function parseTagsArray(tagsInput) {
  if (!tagsInput) return [];
  if (Array.isArray(tagsInput)) {
    const seen = new Set();
    const result = [];
    for (const t of tagsInput) {
      const trimmed = String(t).trim();
      if (trimmed && !seen.has(trimmed.toLowerCase())) {
        seen.add(trimmed.toLowerCase());
        result.push(trimmed);
      }
    }
    return result;
  }

  const items = String(tagsInput).split(/[,;|]/).map(t => t.trim()).filter(Boolean);
  const seen = new Set();
  const result = [];
  for (const t of items) {
    if (!seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      result.push(t);
    }
  }
  return result;
}

/**
 * Normalizes contact status string to standard GoHighLevel lifecycle stage.
 * @param {string} status
 * @returns {"lead"|"prospect"|"customer"|"churned"|"unqualified"}
 */
export function normalizeContactStatus(status) {
  if (!status) return "lead";
  const s = String(status).toLowerCase().trim();
  if (s.includes("prospect")) return "prospect";
  if (s.includes("cust") || s.includes("client")) return "customer";
  if (s.includes("churn") || s.includes("lost")) return "churned";
  if (s.includes("unqual") || s.includes("disqual")) return "unqualified";
  return "lead";
}

/**
 * Converts parsed CSV rows into sanitized Contact objects.
 * @param {string} csvText
 * @param {string} subAccountId
 * @param {string} fileName - Optional source file name
 * @returns {Array<object>}
 */
export function parseContactsCsv(csvText, subAccountId = null, fileName = "") {
  return parseContactsCsvReport(csvText, subAccountId, fileName).contacts.map(({ _row, ...c }) => c);
}

/**
 * parseContactsCsv for imports that report every row: contacts carry `_row` (their line in the file, the header is
 * line 1; strip it before saving) and `rejected` lists the non-empty rows that were left out:
 * [{ row, label, reason, outcome: "failed" }].
 *
 * options.customFields (the sub-account's CustomField docs): columns are matched like the import wizard does
 * (src/lib/contactImportModel.js) - custom values go to custom_fields[<field id>] in their type, values that don't
 * fit are left out and listed in `_warnings`, columns matching no field are not imported. Without it (older callers
 * and tests) every unknown column is kept under its header in custom_fields.
 */
export function parseContactsCsvReport(csvText, subAccountId = null, fileName = "", options = {}) {
  const rows = parseRFC4180Csv(csvText);
  if (rows.length < 2) return { contacts: [], rejected: [] };

  if (Array.isArray(options?.customFields)) {
    const fields = contactImportFields(options.customFields);
    const mapping = autoMapContactColumns(rows[0], fields);
    const { records, invalid } = buildContactImportRecords({ rows: rows.slice(1), mapping, fields, accountId: subAccountId, fileName });
    return { contacts: records, rejected: invalid.map((r) => ({ ...r, outcome: "failed" })) };
  }

  const rawHeaders = rows[0];
  const canonicalHeaders = rawHeaders.map(h => normalizeHeaderKey(h));

  const contacts = [];
  const rejected = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length === 0 || !row.some(cell => cell.length > 0)) continue;

    // The first non-empty column wins: an export with two "First Name" columns (a standard one and an empty custom
    // field of the same name) must not blank the name.
    const rawData = {};
    canonicalHeaders.forEach((key, colIdx) => {
      if (key && row[colIdx] !== undefined && (rawData[key] === undefined || rawData[key] === "")) {
        rawData[key] = row[colIdx];
      }
    });

    let firstName = (rawData.first_name || "").trim();
    let lastName = (rawData.last_name || "").trim();

    // Fallback: If full_name is present but first_name is missing, split it
    if (!firstName && rawData.full_name) {
      const nameParts = rawData.full_name.trim().split(/\s+/);
      firstName = nameParts[0] || "";
      lastName = nameParts.slice(1).join(" ") || "";
    }

    // Require at least a first name or last name or company or email to consider valid row
    if (!firstName && !lastName && !rawData.email && !rawData.company) {
      rejected.push({ row: r + 1, label: String(rawData.phone || "").trim(), reason: "No name, email or company in this row", outcome: "failed" });
      continue;
    }

    const contact = {
      first_name: firstName || "Unknown",
      last_name: lastName || "",
      email: (rawData.email || "").trim(),
      phone: (rawData.phone || "").trim(),
      company: (rawData.company || "").trim(),
      job_title: (rawData.job_title || "").trim(),
      status: normalizeContactStatus(rawData.status),
      source: rawData.source ? rawData.source.toLowerCase().replace(/\s+/g, "_") : "import",
      created_source: "import",
      created_by_name: "CSV import",
      created_by_id: null,
      import_file: fileName || "",
      tags: parseTagsArray(rawData.tags),
      address: (rawData.address || "").trim(),
      city: (rawData.city || "").trim(),
      state: (rawData.state || "").trim(),
      postal_code: (rawData.postal_code || "").trim(),
      country: (rawData.country || "").trim(),
      website: (rawData.website || "").trim(),
      timezone: (rawData.timezone || "").trim(),
      date_of_birth: (rawData.date_of_birth || "").trim(),
      linkedin: (rawData.linkedin || "").trim()
    };

    if (subAccountId) {
      contact.sub_account_id = subAccountId;
    }

    // Extract any remaining non-standard fields as custom_fields
    const customFields = {};
    rawHeaders.forEach((originalHeader, idx) => {
      const canonical = canonicalHeaders[idx];
      const val = row[idx];
      if (val && !HEADER_ALIASES[canonical] && canonical !== "full_name" && canonical !== "contact_id") {
        customFields[originalHeader.trim()] = val;
      }
    });

    if (Object.keys(customFields).length > 0) {
      contact.custom_fields = customFields;
    }

    contact._row = r + 1;
    contacts.push(contact);
  }

  return { contacts, rejected };
}

/**
 * parseContactsCsvReport (with custom fields) of a File without freezing the tab, however many rows it has.
 * onProgress({ percent, rows }) while the file is read; isCancelled() true stops it (the result is then null).
 */
export async function parseContactsCsvFile(file, subAccountId = null, { customFields = [], onProgress = null, isCancelled = null } = {}) {
  const rows = await parseCsvFile(file, { onProgress, isCancelled });
  if (!rows) return null;
  if (rows.length < 2) return { contacts: [], rejected: [] };
  const fields = contactImportFields(customFields);
  const built = await buildContactImportRecordsAsync(
    { rows: rows.slice(1), mapping: autoMapContactColumns(rows[0], fields), fields, accountId: subAccountId, fileName: file.name || "" },
    { isCancelled },
  );
  return built && { contacts: built.records, rejected: built.invalid.map((r) => ({ ...r, outcome: "failed" })) };
}

/**
 * Escapes a single CSV value according to RFC-4180.
 * @param {any} val
 * @returns {string}
 */
export function escapeCsvField(val) {
  if (val === null || val === undefined) return '""';
  const str = String(val);
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Exports contacts to an RFC-4180 compliant CSV string. Headers are the import's field names, so the file imports
 * back as it was (Contacts > Import matches them; "Contact ID" finds the contact to update).
 * @param {Array<object>} contacts
 * @param {Array<object>} customFieldDefs - the sub-account's CustomField docs: only Contact fields that are not a copy
 *   of a standard field become columns (Opportunity / Business fields and the seeded "First Name", "Email", ... never)
 * @returns {string} CSV text
 */
export function exportContactsToCsv(contacts = [], customFieldDefs = []) {
  if (!contacts || contacts.length === 0) {
    return "";
  }

  const standardColumns = [
    { key: "first_name", label: "First Name" },
    { key: "last_name", label: "Last Name" },
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone" },
    { key: "company", label: "Business Name" },
    { key: "job_title", label: "Job Title" },
    { key: "status", label: "Status" },
    { key: "source", label: "Source" },
    { key: "tags", label: "Tags", format: (v) => Array.isArray(v) ? v.join(", ") : (v || "") },
    { key: "address", label: "Street Address" },
    { key: "city", label: "City" },
    { key: "state", label: "State" },
    { key: "postal_code", label: "Postal Code" },
    { key: "country", label: "Country" },
    { key: "website", label: "Website" },
    { key: "date_of_birth", label: "Date Of Birth" },
    { key: "timezone", label: "Time Zone" },
    { key: "linkedin", label: "LinkedIn URL" },
    { key: "created_date", label: "Created Date" }
  ];

  // The contact custom fields (a value saved under the field's name by an older import is read too)
  const customCols = contactImportCustomFields(customFieldDefs).map(cf => ({
    key: `custom_${cf.id}`,
    label: customFieldLabel(cf),
    isCustom: true,
    field: cf
  }));

  const allColumns = [...standardColumns, ...customCols, { key: "id", label: "Contact ID" }];

  // Header line
  const headerLine = allColumns.map(col => escapeCsvField(col.label)).join(",");

  // Rows
  const rowLines = contacts.map(c => {
    return allColumns.map(col => {
      let rawVal;
      if (col.isCustom) {
        rawVal = displayCustomFieldValue(customFieldValueOf(c.custom_fields, col.field));
      } else if (col.format) {
        rawVal = col.format(c[col.key]);
      } else {
        rawVal = c[col.key] ?? "";
      }
      return escapeCsvField(rawVal);
    }).join(",");
  });

  return [headerLine, ...rowLines].join("\n");
}

/**
 * Triggers a browser file download for CSV content.
 * @param {string} csvContent
 * @param {string} filename
 */
export function downloadCsvFile(csvContent, filename = "contacts.csv") {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

// ─────────────────────────────────────────────────────────────
// Contact import: duplicate matching & import modes
// ─────────────────────────────────────────────────────────────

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

const isBlank = (v) => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

/**
 * An import row without the server-kept last activity (last_activity_at / last_activity_type: only the server writes
 * them, firestore.rules refuses them from a browser). A file that carries one ("Last Activity At" column) keeps its
 * date as the legacy `last_activity`, which the lists read for contacts with no recorded activity yet and the
 * backfill folds in.
 */
export function importRowFields(row) {
  if (!row || typeof row !== "object") return row;
  const out = stripServerContactFields(row);
  for (const k of IMPORT_INTERNAL_KEYS) delete out[k];
  if (!isBlank(row.last_activity_at) && isBlank(row.last_activity)) out.last_activity = row.last_activity_at;
  return out;
}

/** Import bookkeeping on a row (contactImportModel.buildContactImportRecords): never written to a contact. */
const IMPORT_INTERNAL_KEYS = ["_row", "_warnings", "_clear", "_contact_id", "_import_id"];

/** Fields a blank cell never clears on an existing contact (identity; status / source / tags / provenance). */
const IMPORT_NEVER_CLEARED = new Set(["first_name", "email", "phone", "full_name", ...IMPORT_PROTECTED_FIELDS]);

/**
 * Can `key` be one segment of a Firestore field path in an update ("custom_fields.<key>")? Ids of any shape can
 * (also ones starting with a digit); only ".", "~", "*", "/", "[", "]" and "__x__" names can't.
 */
export const fieldPathSafe = (key) => typeof key === "string" && key.length > 0 && !/[.~*/[\]]/.test(key) && !/^__.*__$/.test(key);

/**
 * The partial update an import row applies to an existing contact: every non-empty mapped field,
 * custom fields merged per key, tags and the import's list added (never removed). Status / source are only filled when
 * the existing contact has none, so an import cannot demote a customer back to "lead".
 * Custom fields are written one field path each (custom_fields.<id>), so values the file does not map stay as they
 * are; only when a key can't be a field path is the merged map written instead (never both: Firestore refuses a
 * map and a path inside it in one update). `_clear` (from "Don't update empty values" switched off) blanks those
 * fields when the contact has a value.
 * Returns null when there is nothing to change.
 */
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
  const have = new Set((Array.isArray(existing.tags) ? existing.tags : []).map((t) => String(t).toLowerCase()));
  const newTags = (Array.isArray(row?.tags) ? row.tags : []).filter((t) => t && !have.has(String(t).toLowerCase()));
  if (newTags.length) patch.tags = newTags; // applied with arrayUnion
  // The import's smart list (backgroundImport.js): added to the lists the contact is in already.
  const inLists = new Set(Array.isArray(existing.import_lists) ? existing.import_lists : []);
  const newLists = (Array.isArray(row?.import_lists) ? row.import_lists : []).filter((k) => k && !inLists.has(k));
  if (newLists.length) patch.import_lists = newLists; // applied with arrayUnion
  return Object.keys(patch).length ? patch : null;
}

/**
 * Decides what happens to each import row. Rows are matched to existing contacts on their Contact ID first (a
 * "Contact ID" column: row._contact_id), then email, then phone - and to rows earlier in the same file on email /
 * phone. A row with none of those (row._import_id, see importDuplicates.js) matches only the contact an earlier,
 * interrupted run of the same file already made from it.
 *
 * mode:
 *   "create"        create new contacts; rows matching an existing contact are skipped as duplicates
 *                   (unless deduplicationSettings.allow_duplicates is true, then they are created)
 *   "create_update" update the matching contact, create the rest
 *   "update"        update the matching contact, skip rows with no match
 *   "create_all"    create every row (duplicates allowed)
 *   undefined       legacy behaviour: skip duplicates unless allow_duplicates is true
 *
 * Returns [{ action: "create" | "update" | "skip", row, target?, reason? }] in row order. For
 * "update", `target` is the matched contact ({ id, ... }) or the pending "create" plan entry of an
 * earlier row of the same file (its id is only known once it is written).
 */
export function planContactImport(rows = [], existingContacts = [], opts = {}) {
  const planner = importPlanner(opts);
  (existingContacts || []).forEach(planner.addExisting);
  (rows || []).forEach(planner.add);
  return planner.plan;
}

/** planContactImport step by step: addExisting(contact) for each existing contact, then add(row) for each row -> plan. */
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
  const findMatch = (row) => {
    const id = String(row?._contact_id ?? "").trim();
    if (id && byId.has(id)) return byId.get(id);
    const e = importEmailKey(row?.email);
    if (e && byEmail.has(e)) return byEmail.get(e);
    const p = importPhoneKey(row?.phone);
    if (p && byPhone.has(p)) return byPhone.get(p);
    return (row?._import_id && byId.get(row._import_id)) || null;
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
    if (mode === "create_update" || mode === "update") {
      plan.push({ action: "update", row, target: match.existing || match.pending });
    } else {
      plan.push({ action: "skip", row, reason: "duplicate" });
    }
  };
  return { addExisting, add, plan };
}

/** A failed contact write in plain words. */
export function importWriteError(err) {
  const code = String(err?.code || "");
  if (code.includes("permission-denied")) return "You don't have permission to save this contact";
  if (code.includes("unavailable")) return "Connection lost while saving";
  if (code.includes("invalid-argument")) return `A value in this row can't be saved: ${String(err?.message || "").slice(0, 160)}`;
  return String(err?.message || "Could not be saved").slice(0, 200);
}

/**
 * The first 200 rows go out at once, then 40 a second: the triggers that follow every contact (audit log, lead score,
 * workflows) keep up with about 35-40 a second, and a faster import would hold up other people's workflows.
 * 75,000 rows take about half an hour.
 */
export const IMPORT_PACE = Object.freeze({ perSecond: 40, burst: 200 });

/** Saves import operations ({ kind: "create" | "update", id, data }) to Firestore, 200 in one batched write. */
const firestoreImportWriter = {
  newId: () => doc(collection(db, "Contact")).id,
  async commit(ops) {
    const batch = writeBatch(db);
    for (const op of ops) {
      const ref = doc(db, "Contact", op.id);
      if (op.kind === "create") batch.set(ref, op.data);
      else batch.update(ref, op.data);
    }
    await batch.commit();
  },
  async saveOne(op) {
    const ref = doc(db, "Contact", op.id);
    if (op.kind === "create") await setDoc(ref, op.data);
    else await updateDoc(ref, op.data);
  },
  addToTags: (tags) => arrayUnion(...tags),
  batchSize: 200,
  inFlight: 4,
  pace: IMPORT_PACE,
};

/** A writer that saves one contact at a time ({ add(data) -> { id }, update(id, data) }): 15 side by side. */
const singleWriter = (write) => ({
  newId: () => null,
  async saveOne(op) {
    if (op.kind === "create") op.id = (await write.add(op.data))?.id || null;
    else await write.update(op.id, op.data);
  },
  addToTags: (tags) => tags,
  batchSize: 15,
  inFlight: 1,
  singles: 15,
});

/**
 * Imports an array of contact objects: batched writes (200 contacts each, 4 under way at a time, ids made beforehand).
 * A batch the database refuses is saved one contact at a time, so a bad row only fails itself, with its reason. A lost
 * connection is waited out (importRun.withRetry); when it does not come back the import stops: `interrupted`.
 * @param {Array<object>} contacts
 * @param {Function} onProgress - Optional callback (processedCount, totalCount, counts) - counts: { imported, updated,
 *   errors, skippedDuplicates, skippedNoMatch } so far
 * @param {Array<object>} existingContacts - Existing sub-account contacts (with ids): all of them, or those the rows
 *   may match (src/lib/importDuplicates.js)
 * @param {object} deduplicationSettings - Deduplication preferences
 * @param {object} importMeta - { fileName, mode } (mode: see planContactImport); optional shouldStop() (checked before
 *   each batch, stops the import when it returns true), retry (importRun.withRetry options) and write: { add(data) ->
 *   { id }, update(id, data) }, or a batch writer like firestoreImportWriter (tests)
 * @returns {Promise<{ imported: number, updated: number, errors: number, skippedDuplicates: number,
 *   skippedNoMatch: number, createdIds: string[], updatedIds: string[], failures: { index, reason }[],
 *   skips: { index, reason: "duplicate" | "no_match" }[], written: index[], stopped: boolean, interrupted: Error|null }>}
 *   (index: position in `contacts`, all lists in row order; written: the rows saved, rows folded into an earlier row of
 *   the same file included)
 */
export async function batchImportContacts(contacts, onProgress = null, existingContacts = [], deduplicationSettings = null, importMeta = {}) {
  const writer = !importMeta?.write ? firestoreImportWriter : importMeta.write.saveOne ? importMeta.write : singleWriter(importMeta.write);
  const indexOf = new Map((contacts || []).map((c, i) => [c, i]));

  const planner = importPlanner({ mode: importMeta?.mode, deduplicationSettings });
  await eachInSlices(existingContacts || [], planner.addExisting, { size: 5000 });
  await eachInSlices(contacts || [], planner.add, { size: 5000 });
  const { plan } = planner;
  const skips = plan.filter((p) => p.action === "skip").map((p) => ({ index: indexOf.get(p.row), reason: p.reason }));
  const skippedDuplicates = skips.filter((s) => s.reason === "duplicate").length;
  const skippedNoMatch = skips.filter((s) => s.reason === "no_match").length;

  // Rows that update a contact created earlier in this same file are folded into that create.
  const work = [];
  const foldedInto = new Map(); // base row -> the later rows folded into it
  for (const step of plan) {
    if (step.action === "create") work.push(step);
    else if (step.action === "update" && step.target?.action === "create") {
      const base = step.target.row;
      foldedInto.set(base, [...(foldedInto.get(base) || []), step.row]);
      const extra = buildImportUpdate(step.row, base) || {};
      const { tags: extraTags, import_lists: extraLists, ...rest } = extra;
      for (const [k, v] of Object.entries(rest)) {
        if (k.startsWith("custom_fields.")) base.custom_fields = { ...(base.custom_fields || {}), [k.slice(14)]: v };
        else base[k] = v;
      }
      if (extraTags?.length) base.tags = Array.from(new Set([...(base.tags || []), ...extraTags]));
      if (extraLists?.length) base.import_lists = Array.from(new Set([...(base.import_lists || []), ...extraLists]));
    } else if (step.action === "update") work.push(step);
  }

  const opFor = (step) => {
    const now = new Date().toISOString();
    if (step.action === "create") {
      const contactData = importRowFields(step.row);
      return {
        kind: "create",
        id: step.row?._import_id || writer.newId(),
        data: {
          ...contactData,
          created_source: "import",
          created_by_name: "CSV import",
          created_by_id: null,
          import_file: contactData.import_file || importMeta?.fileName || "",
          source: contactData.source || "import",
          created_date: contactData.created_date || now,
          updated_at: now
        }
      };
    }
    const patch = buildImportUpdate(step.row, step.target);
    if (!patch) return { kind: "update", id: step.target.id, noop: true };
    const { tags, import_lists: lists, ...fields } = patch;
    const data = { ...fields, updated_at: now, last_import_file: importMeta?.fileName || step.row?.import_file || "" };
    if (tags?.length) data.tags = writer.addToTags(tags);
    if (lists?.length) data.import_lists = writer.addToTags(lists);
    return { kind: "update", id: step.target.id, data };
  };

  let imported = 0;
  let updated = 0;
  let errors = 0;
  let processed = 0;
  const outcome = new Array(work.length);
  const report = () => onProgress?.(
    Math.min(contacts.length, processed + skippedDuplicates + skippedNoMatch), contacts.length,
    { imported, updated, errors, skippedDuplicates, skippedNoMatch },
  );

  const { stopped, fatal } = await saveInBatches(work.length, (i) => {
    try {
      return opFor(work[i]);
    } catch (error) {
      return { kind: work[i].action, id: null, data: null, broken: error };
    }
  }, {
    commit: writer.commit ? (ops) => writer.commit(ops) : null,
    saveOne: async (op) => {
      if (op.broken) throw op.broken;
      await writer.saveOne(op);
    },
    batchSize: writer.batchSize,
    inFlight: writer.inFlight,
    singles: writer.singles,
    pace: writer.pace || null,
    shouldStop: importMeta?.shouldStop,
    retry: importMeta?.retry,
    onResult: (i, res) => {
      outcome[i] = res;
      if (!res.ok) {
        errors++;
        if (errors <= 20) console.error("Failed to import contact row:", res.error);
      } else if (res.kind === "create") imported++;
      else updated++;
      res.op.data = null; // done with: let go of the row's copy
    },
    onBatch: (size) => {
      processed += size;
      report();
    },
  });
  if (work.length === 0) {
    processed = (contacts || []).length;
    report();
  }

  const createdIds = [];
  const updatedIds = [];
  const failures = [];
  const written = [];
  outcome.forEach((res, i) => {
    const row = work[i].row;
    if (!res.ok) {
      failures.push({ index: indexOf.get(row), reason: importWriteError(res.error) });
      return;
    }
    for (const r of [row, ...(foldedInto.get(row) || [])]) written.push(indexOf.get(r));
    if (res.op.id) (res.kind === "create" ? createdIds : updatedIds).push(res.op.id);
  });

  return { imported, updated, errors, skippedDuplicates, skippedNoMatch, createdIds, updatedIds, failures, skips, written, stopped, interrupted: fatal };
}

// ─────────────────────────────────────────────────────────────
// Company Bulk CSV Utilities
// ─────────────────────────────────────────────────────────────

const COMPANY_HEADER_ALIASES = {
  name: [
    "name", "company", "company name", "company_name", "business name",
    "business_name", "business", "organization", "organisation",
    "account name", "account_name", "client name", "client", "corp", "corporation"
  ],
  phone: [
    "phone", "phone number", "phone_number", "company phone", "business phone",
    "telephone", "tel", "mobile", "cell", "contact phone", "business_phone"
  ],
  email: [
    "email", "email address", "company email", "business email",
    "business_email", "e-mail", "mail", "contact email"
  ],
  website: [
    "website", "url", "web", "site", "company website", "company_website",
    "company_url", "domain", "web address", "homepage"
  ],
  industry: [
    "industry", "sector", "category", "business type", "vertical", "type"
  ],
  address: [
    "address", "street", "street address", "street_address", "address line 1",
    "address_1", "location"
  ],
  city: [
    "city", "town", "locality"
  ],
  state: [
    "state", "province", "region", "territory"
  ],
  postal_code: [
    "postal code", "postal_code", "zip", "zip code", "zip_code", "postcode"
  ],
  country: [
    "country", "nation"
  ],
  description: [
    "description", "notes", "about", "overview", "bio", "details", "summary"
  ],
  employees: [
    "employees", "employee count", "company size", "size"
  ],
  annual_revenue: [
    "annual revenue", "revenue", "turnover"
  ]
};

/**
 * Normalizes a raw column header string to a canonical company property key.
 * @param {string} rawHeader
 * @returns {string} Canonical key or original trimmed string
 */
export function normalizeCompanyHeaderKey(rawHeader) {
  if (!rawHeader) return "";
  const cleaned = rawHeader.toLowerCase().replace(/['"]/g, "").trim();

  for (const [key, aliases] of Object.entries(COMPANY_HEADER_ALIASES)) {
    if (aliases.includes(cleaned) || aliases.includes(cleaned.replace(/[_-]/g, " "))) {
      return key;
    }
  }

  return cleaned.replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
}

/**
 * Converts parsed CSV rows into sanitized Company objects.
 * @param {string} csvText
 * @param {string} subAccountId
 * @returns {Array<object>}
 */
export function parseCompaniesCsv(csvText, subAccountId = null) {
  const rows = parseRFC4180Csv(csvText);
  if (rows.length < 2) return [];

  const rawHeaders = rows[0];
  const canonicalHeaders = rawHeaders.map(h => normalizeCompanyHeaderKey(h));

  const companies = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length === 0 || !row.some(cell => cell.length > 0)) continue;

    const rawData = {};
    canonicalHeaders.forEach((key, colIdx) => {
      if (key && row[colIdx] !== undefined) {
        rawData[key] = row[colIdx];
      }
    });

    let companyName = (rawData.name || "").trim();
    const website = (rawData.website || "").trim();
    const phone = (rawData.phone || "").trim();
    const email = (rawData.email || "").trim();

    // If company name is empty but website or email exists, infer fallback name
    if (!companyName) {
      if (website) {
        try {
          const urlObj = new URL(website.startsWith("http") ? website : `https://${website}`);
          const hostPart = urlObj.hostname.replace(/^www\./, "").split(".")[0];
          companyName = hostPart ? hostPart.charAt(0).toUpperCase() + hostPart.slice(1) : "";
        } catch {
          companyName = website;
        }
      } else if (email) {
        const domain = email.split("@")[1];
        if (domain) {
          const part = domain.split(".")[0];
          companyName = part ? part.charAt(0).toUpperCase() + part.slice(1) : "";
        }
      }
    }

    if (!companyName && !phone && !email && !website) {
      continue;
    }

    const company = {
      name: companyName || "Unnamed Company",
      company: companyName || "Unnamed Company",
      business_name: companyName || "Unnamed Company",
      website: website,
      phone: phone,
      business_phone: phone,
      email: email,
      business_email: email,
      industry: (rawData.industry || "").trim(),
      address: (rawData.address || "").trim(),
      street_address: (rawData.address || "").trim(),
      city: (rawData.city || "").trim(),
      state: (rawData.state || "").trim(),
      postal_code: (rawData.postal_code || "").trim(),
      country: (rawData.country || "").trim(),
      description: (rawData.description || "").trim(),
      employees: (rawData.employees || "").trim(),
      annual_revenue: (rawData.annual_revenue || "").trim()
    };

    if (subAccountId) {
      company.sub_account_id = subAccountId;
    }

    // Extract any remaining non-standard fields as custom_fields
    const customFields = {};
    rawHeaders.forEach((originalHeader, idx) => {
      const canonical = canonicalHeaders[idx];
      const val = row[idx];
      if (val && !COMPANY_HEADER_ALIASES[canonical]) {
        customFields[originalHeader.trim()] = val;
      }
    });

    if (Object.keys(customFields).length > 0) {
      company.custom_fields = customFields;
    }

    companies.push(company);
  }

  return companies;
}

/**
 * Exports companies to an RFC-4180 compliant CSV string.
 * @param {Array<object>} companies
 * @returns {string} CSV text
 */
export function exportCompaniesToCsv(companies = []) {
  if (!companies || companies.length === 0) return "";

  const columns = [
    { key: "name", label: "Company Name" },
    { key: "phone", label: "Phone" },
    { key: "email", label: "Email" },
    { key: "website", label: "Website" },
    { key: "industry", label: "Industry" },
    { key: "address", label: "Street Address" },
    { key: "city", label: "City" },
    { key: "state", label: "State" },
    { key: "postal_code", label: "Postal Code" },
    { key: "country", label: "Country" },
    { key: "contactsCount", label: "Associated Contacts", format: (c) => Array.isArray(c.contacts) ? c.contacts.length : (c.contacts_count || 0) },
    { key: "created_at", label: "Created Date" }
  ];

  const headerLine = columns.map(c => escapeCsvField(c.label)).join(",");
  const rowLines = companies.map(comp => {
    return columns.map(col => {
      let rawVal = "";
      if (col.format) {
        rawVal = col.format(comp);
      } else {
        rawVal = comp[col.key] || comp[`business_${col.key}`] || "";
      }
      return escapeCsvField(rawVal);
    }).join(",");
  });

  return [headerLine, ...rowLines].join("\n");
}

/**
 * Imports an array of company objects in asynchronous batches.
 * Saves directly into Firestore 'Company' collection.
 * @param {Array<object>} companies
 * @param {Function} onProgress - Optional progress callback
 * @param {Array<object>} existingCompanies - Existing companies list to check duplicates
 * @param {string} accountId - Subaccount ID
 * @param {"skip"|"update"|"create_all"} duplicateStrategy
 * @returns {Promise<{ imported: number, updated: number, errors: number, skippedDuplicates: number, createdIds: string[] }>}
 */
export async function batchImportCompanies(
  companies,
  onProgress = null,
  existingCompanies = [],
  accountId = null,
  duplicateStrategy = "skip"
) {
  const BATCH_SIZE = 15;
  let imported = 0;
  let updated = 0;
  let errors = 0;
  let skippedDuplicates = 0;
  const createdIds = [];
  const now = new Date().toISOString();

  // Create lookup of existing companies by normalized name
  const existingMap = new Map();
  (existingCompanies || []).forEach(b => {
    const key = (b.name || b.company || b.business_name || "").toLowerCase().trim();
    if (key) existingMap.set(key, b);
  });

  for (let i = 0; i < companies.length; i += BATCH_SIZE) {
    const rawBatch = companies.slice(i, i + BATCH_SIZE);
    const writePromises = [];

    for (const c of rawBatch) {
      const compNameKey = (c.name || "").toLowerCase().trim();
      const existing = existingMap.get(compNameKey);

      if (existing && duplicateStrategy === "skip") {
        skippedDuplicates++;
        continue;
      }

      if (existing && duplicateStrategy === "update" && existing.id) {
        // Merge updates
        const updates = {
          updated_at: now
        };
        if (c.website && !existing.website) updates.website = c.website;
        if (c.phone && !existing.phone && !existing.business_phone) {
          updates.phone = c.phone;
          updates.business_phone = c.phone;
        }
        if (c.email && !existing.email && !existing.business_email) {
          updates.email = c.email;
          updates.business_email = c.email;
        }
        if (c.industry && !existing.industry) updates.industry = c.industry;
        if (c.address && !existing.address && !existing.street_address) {
          updates.address = c.address;
          updates.street_address = c.address;
        }
        if (c.city && !existing.city) updates.city = c.city;
        if (c.state && !existing.state) updates.state = c.state;
        if (c.postal_code && !existing.postal_code) updates.postal_code = c.postal_code;
        if (c.country && !existing.country) updates.country = c.country;
        if (c.description && !existing.description) updates.description = c.description;

        writePromises.push(
          _updateDoc("Company", existing.id, updates).then(() => ({ type: "update", id: existing.id }))
        );
      } else {
        // Create new company document
        const newPayload = {
          ...c,
          sub_account_id: accountId || c.sub_account_id || null,
          created_at: now,
          updated_at: now
        };
        writePromises.push(
          _addDoc("Company", newPayload).then(res => {
            if (compNameKey) existingMap.set(compNameKey, { ...newPayload, id: res.id });
            return { type: "create", id: res.id };
          })
        );
      }
    }

    const results = await Promise.allSettled(writePromises);
    for (const res of results) {
      if (res.status === "fulfilled") {
        if (res.value?.type === "update") {
          updated++;
        } else {
          imported++;
          if (res.value?.id) createdIds.push(res.value.id);
        }
      } else {
        errors++;
        console.error("Failed to import company row:", res.reason);
      }
    }

    if (onProgress) {
      onProgress(imported + updated, companies.length);
    }
  }

  return { imported, updated, errors, skippedDuplicates, createdIds };
}

/**
 * Generates sample CSV template content for importing companies.
 * @returns {string} CSV template content
 */
export function generateCompanySampleCsv() {
  const headers = [
    "Company Name", "Phone", "Email", "Website", "Industry",
    "Street Address", "City", "State", "Postal Code", "Country", "Description"
  ];
  const sampleRows = [
    [
      "Acme Innovations", "+1 555-0142", "contact@acmeinnovations.com",
      "https://acmeinnovations.com", "Technology", "100 Market Street, Suite 400",
      "San Francisco", "CA", "94105", "United States", "Enterprise B2B SaaS platform"
    ],
    [
      "Apex Logistics LLC", "+1 555-0178", "info@apexlogistics.com",
      "https://apexlogistics.com", "Logistics", "420 Harbor Blvd",
      "Chicago", "IL", "60601", "United States", "Global freight and supply chain solutions"
    ],
    [
      "Summit Health Group", "+1 555-0199", "support@summithealth.com",
      "https://summithealth.com", "Healthcare", "850 Medical Parkway",
      "Austin", "TX", "78701", "United States", "Regional outpatient medical clinics"
    ]
  ];

  const headerLine = headers.map(escapeCsvField).join(",");
  const rows = sampleRows.map(row => row.map(escapeCsvField).join(","));
  return [headerLine, ...rows].join("\n");
}

/**
 * Downloads a sample company CSV template for users.
 * @param {string} filename
 */
export function downloadCompanySampleCsv(filename = "companies-template.csv") {
  const content = generateCompanySampleCsv();
  downloadCsvFile(content, filename);
}