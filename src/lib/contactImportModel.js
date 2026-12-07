/**
 * Contact CSV import (Contacts > Import, Settings > Import Data, "Upload CSV Directly"): which fields a column can go
 * to, how file headers are matched to them, and how each row becomes a contact record. Pure (Node tests load it).
 *
 * Targets (GoHighLevel's mapping step):
 *   standard fields   STANDARD_CONTACT_IMPORT_FIELDS - top-level contact keys the app reads
 *   custom fields     the sub-account's CustomField docs of object Contact, key "cf:<CustomField id>", stored in
 *                     contact.custom_fields[<id>] in the field's type (src/lib/customFieldValues.js)
 * Custom fields named like a standard field (Settings > Custom Fields seeds "First Name", "Email", "Tags", "Contact
 * Source", ...) are not offered twice: the standard field is the target. Opportunity and Business fields never are.
 *
 * Header matching, each field once, first column first:
 *   1. exact (case / space / underscore / punctuation-insensitive) name or key of a standard field
 *   2. exact name, merge-tag key ({{contact.x}} or x) or id of a custom field
 *   3. a synonym of a standard field ("Designation" -> Job Title only when no custom field is named Designation)
 */
import {
  normalizeFieldName, customFieldObject, customFieldKeyName, customFieldKind, customFieldTypeLabel, customFieldLabel,
  coerceCustomFieldValue, parseImportDate, detectDateOrder,
} from "./customFieldValues.js";
import { eachInSlices } from "./importRun.js";
import { lt } from "./libText.js";
import { mergeTags, splitTagCell, tagsFromCell } from "./tagNames.js";
import { cleanAdditional, ADDITIONAL_IMPORT_LIMIT } from "./contactAdditional.js";
import { normalizePhoneWithDefault, hasOwnCountryCode } from "./phoneDefault.js";

const N = normalizeFieldName;

/**
 * kind: text (default) | tags | status | date | datetime | match (Contact ID: finds the contact to update, never written)
 *   | emails / phones (Additional Emails / Additional Phones: lists under the primary Email / Phone, several values in
 *   one cell split on , ; | or new lines - GoHighLevel's columns; the server normalises phones and merges on update)
 * names: what a header may be called to match exactly (besides the label and key); aliases: synonyms (pass 3).
 */
export const STANDARD_CONTACT_IMPORT_FIELDS = [
  { key: "id", en: "Contact ID", kind: "match", names: ["contact id", "contact_id", "record id"], aliases: [] },
  { key: "first_name", en: "First Name", names: [], aliases: ["firstname", "first", "fname", "given name", "forename"] },
  { key: "last_name", en: "Last Name", names: [], aliases: ["lastname", "last", "lname", "surname", "family name"] },
  { key: "full_name", en: "Full Name", names: ["name"], aliases: ["fullname", "contact name", "contact full name", "customer name", "lead name"] },
  { key: "email", en: "Email", names: [], aliases: ["email address", "e mail", "e mail address", "mail", "contact email", "email id"] },
  { key: "phone", en: "Phone", names: [], aliases: ["phone number", "mobile", "mobile number", "mobile phone", "telephone", "tel", "cell", "cell phone", "contact phone", "contact number", "whatsapp", "whatsapp number"] },
  { key: "additional_emails", en: "Additional Emails", kind: "emails", names: ["additional email", "additional email addresses", "additional email address", "other emails", "other email", "secondary emails", "secondary email"], aliases: ["alternate email", "alternate emails", "alternative email", "email 2"] },
  { key: "additional_phones", en: "Additional Phones", kind: "phones", names: ["additional phone", "additional phone numbers", "additional phone number", "other phones", "other phone", "secondary phones", "secondary phone"], aliases: ["alternate phone", "alternate phones", "alternative phone", "phone 2"] },
  { key: "company", en: "Business Name", names: ["company"], aliases: ["company name", "organization", "organisation", "business", "firm"] },
  { key: "job_title", en: "Job Title", names: [], aliases: ["title", "designation", "role", "position", "occupation"] },
  { key: "status", en: "Contact Type", kind: "status", names: ["status"], aliases: ["type", "lead status", "lifecycle stage", "contact status"] },
  { key: "source", en: "Contact Source", names: ["source"], aliases: ["lead source", "origin"] },
  // GoHighLevel exports and imports one "Tags" column: "VIP, Lead" (several tags in one cell, different per row).
  { key: "tags", en: "Tags", kind: "tags", names: [], aliases: ["tag", "contact tags", "contact tag", "tag list", "tags list", "labels", "label"] },
  { key: "address", en: "Street Address", names: ["address"], aliases: ["street", "address line 1", "address 1", "address1"] },
  { key: "city", en: "City", names: [], aliases: ["town", "locality"] },
  { key: "state", en: "State", names: [], aliases: ["province", "region", "territory", "state region"] },
  { key: "postal_code", en: "Postal Code", names: [], aliases: ["zip", "zip code", "zipcode", "postcode", "pin code", "pincode", "pin"] },
  { key: "country", en: "Country", names: [], aliases: ["nation"] },
  { key: "website", en: "Website", names: [], aliases: ["url", "web", "site", "website url", "company website"] },
  { key: "timezone", en: "Time Zone", names: ["timezone"], aliases: ["tz"] },
  { key: "date_of_birth", en: "Date Of Birth", kind: "date", names: [], aliases: ["dob", "birth date", "birthday", "birthdate"] },
  { key: "linkedin", en: "LinkedIn URL", names: ["linkedin"], aliases: ["linkedin profile", "linkedin link"] },
  { key: "assigned_to", en: "Contact Owner", names: ["assigned to"], aliases: ["owner", "assigned user", "assignee", "assigned"] },
  { key: "created_date", en: "Created Date", kind: "datetime", names: ["date created"], aliases: ["created", "created at", "created on", "date added"] },
];
// `en` is the English name (matched against CSV headers with `names`); `label` is that name in the person's language.
for (const f of STANDARD_CONTACT_IMPORT_FIELDS) {
  Object.defineProperty(f, "label", { enumerable: true, get: () => lt(`contactImport.fields.${f.key}`, {}, f.en) });
}

const STANDARD_TYPE_LABEL = { match: "ID", tags: "Tags", status: "Dropdown", date: "Date", datetime: "Date", emails: "Email list", phones: "Phone list" };
const STANDARD_GROUP = "Standard fields";
const CUSTOM_GROUP = "Custom fields";

/** Exact names of each standard field (label, key, extra names), normalised. */
const STANDARD_NAMES = new Map(STANDARD_CONTACT_IMPORT_FIELDS.map((f) => [f.key, new Set([N(f.en), N(f.key), ...f.names.map(N)])]));

/** The standard field a custom field duplicates (same name or merge-tag key), else null. */
export function shadowedStandardKey(cf) {
  const names = [N(customFieldLabel(cf)), customFieldKeyName(cf)];
  for (const [key, set] of STANDARD_NAMES) {
    if (key === "id") continue;
    if (names.some((n) => n && set.has(n))) return key;
  }
  return null;
}

/** The sub-account's custom fields a contact import can fill: Contact object, not a copy of a standard field. */
export function contactImportCustomFields(docs = []) {
  return (docs || []).filter((cf) => cf && cf.id && customFieldObject(cf) === "Contact" && !shadowedStandardKey(cf));
}

/**
 * Every target of a contact import, standard first:
 * { key, label, group, typeLabel, kind, standard?: true, custom?: CustomField doc }.
 */
export function contactImportFields(customFieldDocs = []) {
  const standard = STANDARD_CONTACT_IMPORT_FIELDS.map((f) => ({
    key: f.key, label: f.label, en: f.en, group: STANDARD_GROUP, kind: f.kind || "text", typeLabel: STANDARD_TYPE_LABEL[f.kind] || "Text", standard: true,
  }));
  const custom = contactImportCustomFields(customFieldDocs)
    .map((cf) => ({
      key: `cf:${cf.id}`, label: customFieldLabel(cf), group: String(cf.folder || "").trim() || CUSTOM_GROUP,
      kind: customFieldKind(cf), typeLabel: customFieldTypeLabel(cf), custom: cf,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return [...standard, ...custom];
}

/**
 * Fields grouped for the field picker: "Standard fields", then custom fields by folder (A-Z, "Custom fields" last).
 * `query` keeps fields whose label, folder or type contains it (case-insensitive); empty groups are dropped.
 */
export function fieldGroups(fields = [], query = "") {
  const q = String(query || "").trim().toLowerCase();
  const keep = (f) => !q || [f.label, f.group, f.typeLabel].some((s) => String(s || "").toLowerCase().includes(q));
  const groups = new Map();
  for (const f of fields) {
    if (!keep(f)) continue;
    const g = f.group || (f.custom ? CUSTOM_GROUP : STANDARD_GROUP);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(f);
  }
  const order = (g) => (g === STANDARD_GROUP ? 0 : g === CUSTOM_GROUP ? 2 : 1);
  return [...groups.entries()]
    .sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b))
    .map(([label, list]) => ({ label, fields: list }));
}

/** The CSV header of a column without merge-tag dressing: "{{contact.industry}}" / "contact.industry" -> "industry". */
const headerName = (h) => N(String(h ?? "").replace(/^\s*\{\{\s*/, "").replace(/\s*\}\}\s*$/, "").replace(/^\s*contact\s*\.\s*/i, ""));
const rawHeader = (h) => String(h ?? "").trim().replace(/^(cf:|custom_fields\.|custom_)/, "");

/** A field key for each column ("" = not imported). See the file comment for the order. */
export function autoMapContactColumns(headers = [], fields = contactImportFields()) {
  const norm = headers.map(headerName);
  const mapping = headers.map(() => "");
  const used = new Set();
  const standard = fields.filter((f) => f.standard);
  const custom = fields.filter((f) => f.custom);
  const defs = new Map(STANDARD_CONTACT_IMPORT_FIELDS.map((f) => [f.key, f]));
  const claim = (i, key) => { mapping[i] = key; used.add(key); };
  const pass = (pick) => norm.forEach((h, i) => {
    if (mapping[i] || !h) return;
    const f = pick(h, i);
    if (f) claim(i, f.key);
  });

  pass((h) => standard.find((f) => !used.has(f.key) && (STANDARD_NAMES.get(f.key)?.has(h) || N(f.en || f.label) === h)));
  pass((h, i) => custom.find((f) => !used.has(f.key) && (
    N(f.label) === h || customFieldKeyName(f.custom) === h || f.custom.id === rawHeader(headers[i])
  )));
  pass((h) => standard.find((f) => !used.has(f.key) && (defs.get(f.key)?.aliases || []).map(N).includes(h)));
  return mapping;
}

/* ── Rows -> records ────────────────────────────────────────────────────────────────────────── */

const STATUS_VALUES = ["lead", "prospect", "customer", "churned", "unqualified"];

/** Contact type words -> lead / prospect / customer / churned / unqualified, else { error }. */
export function parseContactStatus(raw) {
  const original = String(raw ?? "").trim();
  if (!original) return { value: null };
  const s = original.toLowerCase();
  if (STATUS_VALUES.includes(s)) return { value: s };
  if (s.includes("prospect")) return { value: "prospect" };
  if (s.includes("cust") || s.includes("client")) return { value: "customer" };
  if (s.includes("churn") || s.includes("lost")) return { value: "churned" };
  if (s.includes("unqual") || s.includes("disqual")) return { value: "unqualified" };
  if (s.includes("lead") || s === "new" || s === "open") return { value: "lead" };
  return { error: `“${original}” isn't a contact type (Lead, Prospect, Customer, Churned or Unqualified)` };
}

/** A Tags cell: split on , ; | and line breaks, trimmed, quotes dropped, once each (tagNames.splitTagCell). */
const splitList = (v) => splitTagCell(v);

/** created_date: a full timestamp stays one (ISO), a plain date becomes "YYYY-MM-DD". */
function parseCreated(raw, order) {
  const s = String(raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const t = Date.parse(s);
    if (Number.isFinite(t)) return { value: new Date(t).toISOString() === s ? s : new Date(t).toISOString() };
  }
  return parseImportDate(s, order);
}

/** Fields a blank cell may clear on update ("Don't update empty values" off). Identity and import provenance never. */
const NEVER_CLEARED = new Set(["id", "first_name", "email", "phone", "full_name", "tags", "status", "source", "created_date", "additional_emails", "additional_phones"]);

/**
 * CSV data rows + column mapping -> { records, invalid }.
 *   records: contact data for runBackgroundImport, each with `_row` (its line; the header is line 1), and when needed
 *     `_warnings` (values left out: [reason]), `_clear` (field paths a blank cell clears on update) and `_contact_id`
 *     (a Contact ID column: matches the contact to update). Custom values are in custom_fields[<id>].
 *   invalid: [{ row, label, reason }] rows whose mapped columns are all empty.
 * opts: { rows, mapping (array or { colIndex: key }), fields (contactImportFields), skipEmpty ({ colIndex: false } =
 *   blank cells clear the field on update), dateOrder ("auto" | "dmy" | "mdy": how short dates are read in a date
 *   column whose values don't settle it - "auto" is day first), accountId, dialCode (the SUB-ACCOUNT's calling code:
 *   phones written without "+" become E.164 with it, lib/phoneDefault.js; the server does the same), fileName, now }
 */
export function buildContactImportRecords(opts = {}) {
  const builder = recordBuilder(opts);
  (opts.rows || []).forEach(builder.add);
  return builder.result;
}

/** buildContactImportRecords in slices with pauses (large files). null when isCancelled() stopped it. */
export async function buildContactImportRecordsAsync(opts = {}, { onProgress = null, isCancelled = null } = {}) {
  const builder = recordBuilder(opts);
  const finished = await eachInSlices(opts.rows || [], builder.add, { onSlice: onProgress, isCancelled });
  return finished ? builder.result : null;
}

function recordBuilder({ rows = [], mapping = [], fields = contactImportFields(), skipEmpty = {}, dateOrder = "auto", accountId = null, dialCode = null, fileName = "", now = new Date().toISOString(), tagColumns = {} } = {}) {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const tagCols = tagColumnList(tagColumns);
  const cols = (Array.isArray(mapping) ? mapping.map((k, i) => [i, k]) : Object.entries(mapping).map(([i, k]) => [Number(i), k]))
    .filter(([, k]) => k && byKey.has(k));
  const orderOf = new Map();
  for (const [i, k] of cols) {
    const f = byKey.get(k);
    const isDate = f.kind === "date" || f.kind === "datetime";
    if (!isDate) continue;
    // A column whose own values settle it (a part over 12) is read that way; the rest day first, or as the user chose.
    orderOf.set(i, detectDateOrder(rows.map((r) => r?.[i]), dateOrder === "mdy" ? "mdy" : "dmy"));
  }

  const records = [];
  const invalid = [];
  const add = (cells, r) => {
    const line = r + 2;
    const contact = {
      status: "lead", source: "import", created_source: "import", created_by_name: "CSV import", created_by_id: null,
      import_file: fileName || "contacts-import.csv", tags: [], created_date: now, updated_at: now,
    };
    if (accountId) contact.sub_account_id = accountId;
    const custom = {};
    const warnings = [];
    const clears = [];
    let hasValue = false;
    let fullName = "";

    for (const [i, key] of cols) {
      const f = byKey.get(key);
      const cell = String(cells?.[i] ?? "").trim();
      if (!cell) {
        if (skipEmpty?.[i] === false && !NEVER_CLEARED.has(key)) clears.push(f.custom ? `custom_fields.${f.custom.id}` : key);
        continue;
      }
      hasValue = true;
      if (f.custom) {
        const res = coerceCustomFieldValue(f.custom, cells[i], { dateOrder: orderOf.get(i) || "dmy" });
        if (res.error) warnings.push(res.error);
        else if (!res.empty) custom[f.custom.id] = res.value;
        continue;
      }
      switch (f.kind) {
        case "match": contact._contact_id = cell; break;
        // Several tag columns: "Lead" in one and "lead" in another is one tag (the first spelling stays).
        case "tags": contact.tags = mergeTags(contact.tags, splitList(cell)); break;
        // Additional Emails / Phones: lists of the primary (several columns add up); finished after the row (below).
        case "emails":
        case "phones": contact[key] = [...(contact[key] || []), cell]; break;
        case "status": {
          const s = parseContactStatus(cell);
          if (s.error) warnings.push(s.error);
          else contact.status = s.value;
          break;
        }
        case "date": {
          const d = parseImportDate(cell, orderOf.get(i));
          if (d.error) warnings.push(`${d.error} for ${f.label} (use DD/MM/YYYY or YYYY-MM-DD)`);
          else contact[key] = d.value;
          break;
        }
        case "datetime": {
          const d = parseCreated(cell, orderOf.get(i));
          if (d.error) warnings.push(`${d.error} for ${f.label}`);
          else contact[key] = d.value;
          break;
        }
        default:
          if (key === "full_name") fullName = cell;
          else contact[key] = cell;
      }
    }

    // "Also add value as a tag": the cell's own value (optionally prefixed, optionally split) joins the row's tags.
    for (const [i, opts] of tagCols) {
      const tags = tagsFromCell(cells?.[i], opts);
      if (!tags.length) continue;
      hasValue = true;
      contact.tags = mergeTags(contact.tags, tags);
    }

    if (fullName && !contact.first_name && !contact.last_name) {
      const parts = fullName.split(/\s+/);
      contact.first_name = parts[0] || "";
      contact.last_name = parts.slice(1).join(" ");
    }
    if (Object.keys(custom).length) contact.custom_fields = custom;
    // A phone without "+" is read with the sub-account's calling code ("13174134633" -> "+13174134633"); one that
    // can't be read stays as written.
    if (dialCode && typeof contact.phone === "string" && contact.phone.trim() && !hasOwnCountryCode(contact.phone)) {
      contact.phone = normalizePhoneWithDefault(contact.phone, dialCode) || contact.phone;
    }
    for (const [field, kind, primary] of [["additional_emails", "email", "email"], ["additional_phones", "phone", "phone"]]) {
      if (!contact[field]) continue;
      const r = cleanAdditional({ primary: contact[primary], values: contact[field], kind, dialCode: kind === "phone" ? dialCode : null, max: ADDITIONAL_IMPORT_LIMIT });
      // GoHighLevel: a row without a primary takes its first additional value as the primary.
      if (r.primary && !contact[primary]) contact[primary] = r.primary;
      if (r.list.length) contact[field] = r.list;
      else delete contact[field];
      if (r.dropped) warnings.push(`${r.dropped} ${kind === "email" ? "additional email(s) are not valid addresses" : "additional phone(s) are not phone numbers"} and were left out`);
      if (r.over) warnings.push(`Only the first ${ADDITIONAL_IMPORT_LIMIT} additional ${kind === "email" ? "emails" : "phones"} are kept`);
    }

    if (!hasValue) {
      if ((cells || []).some((c) => String(c ?? "").trim())) invalid.push({ row: line, label: "", reason: "None of the mapped columns has a value in this row" });
      return;
    }
    contact._row = line;
    if (warnings.length) contact._warnings = warnings;
    if (clears.length) contact._clear = clears;
    records.push(contact);
  };
  return { add, result: { records, invalid } };
}

/**
 * "Also add value as a tag" settings of the mapping step: { [columnIndex]: { on, prefix, split } } -> [[index, { prefix,
 * split }]] for the columns that are on. Works whether or not the column is also mapped to a field.
 */
export function tagColumnList(tagColumns = {}) {
  return Object.entries(tagColumns || {})
    .filter(([i, o]) => o && o.on !== false && Number.isInteger(Number(i)) && Number(i) >= 0)
    .map(([i, o]) => [Number(i), { prefix: String(o.prefix || "").slice(0, 60), split: o.split === true }]);
}

/** "cf:<id>" mapping keys -> the CustomField docs they point to, for the review step. */
export function mappedCustomFields(mapping = [], fields = []) {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const list = Array.isArray(mapping) ? mapping.map((k, i) => [i, k]) : Object.entries(mapping).map(([i, k]) => [Number(i), k]);
  return list.filter(([, k]) => k && byKey.get(k)?.custom).map(([i, k]) => ({ column: i, field: byKey.get(k) }));
}

const SHORT_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/;

/** Date columns (standard or custom) whose short dates could be read either way - the wizard asks which. */
export function ambiguousDateColumns(rows = [], mapping = [], fields = []) {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const list = Array.isArray(mapping) ? mapping.map((k, i) => [i, k]) : Object.entries(mapping).map(([i, k]) => [Number(i), k]);
  return list.filter(([i, k]) => {
    const f = byKey.get(k);
    if (!f || (f.kind !== "date" && f.kind !== "datetime")) return false;
    let either = false;
    for (const r of rows) {
      const m = SHORT_DATE.exec(String(r?.[i] ?? "").trim());
      if (!m) continue;
      if (Number(m[1]) > 12 || Number(m[2]) > 12) return false;
      if (m[1] !== m[2]) either = true;
    }
    return either;
  }).map(([i]) => i);
}

/** The first short date of these columns, to show in that question. */
export function shortDateSample(rows = [], columns = []) {
  for (const i of columns) {
    for (const r of rows) {
      const v = String(r?.[i] ?? "").trim();
      if (SHORT_DATE.test(v)) return v;
    }
  }
  return "";
}
