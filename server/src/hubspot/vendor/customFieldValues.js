/**
 * Custom fields (CustomField docs: field_name, field_type, options, folder, object_type, unique_key) and the values a
 * record keeps for them, for imports and exports. Pure: no Firebase and no "@/" imports, so Node tests and
 * functions/scripts can load it.
 *
 * Where values live: record.custom_fields[<CustomField id>] (the contact page, the opportunity window, smart lists,
 * merge tags and exports all read that key first). Older data may hold a value under the field's name or merge-tag
 * key instead (customFieldValueOf reads those too).
 *
 * Stored shapes per type (what the inputs that edit them expect):
 *   text / textarea / dropdown / radio   string (a dropdown value spelled like its option)
 *   number / monetary                    number
 *   date                                 "YYYY-MM-DD" (<input type="date">)
 *   checkbox                             boolean; a checkbox field with options (and multi-select) -> array of options
 */

const lc = (v) => String(v ?? "").trim().toLowerCase();

/** "First_Name", " first-name ", "{{contact.first_name}}", "First Name" -> "first name". */
export function normalizeFieldName(v) {
  return String(v ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/[{}"'`]/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/* ── Field definitions ──────────────────────────────────────────────────────────────────────── */

/** The object a field belongs to: "Contact" (also when unset, as in older docs), "Opportunity", "Business" or as stored. */
export function customFieldObject(cf) {
  const raw = String(cf?.object_type ?? cf?.model ?? "").trim();
  const t = raw.toLowerCase();
  if (!t || t.startsWith("contact")) return "Contact";
  if (t.startsWith("opportunit") || t === "deal" || t === "deals") return "Opportunity";
  if (t.startsWith("business") || t.startsWith("compan")) return "Business";
  return raw;
}

export const isCustomFieldFor = (cf, object) => Boolean(cf) && customFieldObject(cf) === object;

/**
 * The key part of a field's merge tag ({{contact.company_size}} -> "company size", normalised), else its normalised
 * name. Used to match file headers and older values saved under a key.
 */
export function customFieldKeyName(cf) {
  const tag = String(cf?.unique_key || cf?.field_key || "");
  const m = tag.match(/^\s*\{?\{?\s*(?:[a-z_]+\.)?([a-z0-9_ -]+?)\s*\}?\}?\s*$/i);
  if (m && m[1]) return normalizeFieldName(m[1]);
  return normalizeFieldName(cf?.field_name || cf?.name || "");
}

export const customFieldLabel = (cf) => String(cf?.field_name || cf?.name || cf?.label || "Custom field");

/**
 * What kind of value a field holds: "text" | "textarea" | "number" | "date" | "checkbox" | "dropdown" | "multi".
 * Accepts the app's types (Settings > Custom Fields) and GoHighLevel-style names from snapshots / older data.
 */
export function customFieldKind(cf) {
  const t = lc(cf?.field_type || cf?.type || cf?.data_type || "text");
  const hasOptions = Array.isArray(cf?.options) && cf.options.length > 0;
  if (t.includes("date")) return "date";
  if (/number|numeric|monetary|currency|decimal|integer|float/.test(t)) return "number";
  if (/textarea|paragraph|large_text|long_text|multiline/.test(t)) return "textarea";
  if (/multi|checkbox_group|multiple/.test(t)) return "multi";
  if (t === "checkbox" || t === "checkboxes") return hasOptions ? "multi" : "checkbox";
  if (/dropdown|select|radio|single_options|picklist|option/.test(t)) return "dropdown";
  return "text";
}

const TYPE_LABELS = {
  text: "Single line", textarea: "Paragraph", number: "Number", monetary: "Monetary", date: "Date", checkbox: "Checkbox",
  dropdown: "Dropdown", radio: "Radio", multiple_options: "Multi-select", multi_select: "Multi-select",
  multiselect: "Multi-select", textbox_list: "Text box list", datetime: "Date & time", phone: "Phone", email: "Email", url: "URL",
  file: "File upload", signature: "Signature", user: "User", richtext: "Rich text",
};
const KIND_LABELS = { text: "Single line", textarea: "Paragraph", number: "Number", date: "Date", checkbox: "Checkbox", dropdown: "Dropdown", multi: "Multi-select" };

/** The type as Settings > Custom Fields names it ("Date", "Dropdown", ...). */
export function customFieldTypeLabel(cf) {
  const t = lc(cf?.field_type || cf?.type || cf?.data_type || "text");
  if (customFieldKind(cf) === "multi") return "Multi-select";
  return TYPE_LABELS[t] || KIND_LABELS[customFieldKind(cf)];
}

/* ── Reading values ─────────────────────────────────────────────────────────────────────────── */

const present = (v) => v !== undefined && v !== null && v !== "";

/** A record's value for a field: by id, else (older data) by its merge-tag key, slug or name. undefined when none. */
export function customFieldValueOf(values, cf) {
  if (!values || typeof values !== "object" || !cf) return undefined;
  if (present(values[cf.id])) return values[cf.id];
  const name = customFieldLabel(cf);
  const keyName = customFieldKeyName(cf);
  for (const k of [name, keyName.replace(/ /g, "_"), keyName]) if (k && present(values[k])) return values[k];
  const want = new Set([normalizeFieldName(name), keyName]);
  const hit = Object.keys(values).find((k) => want.has(normalizeFieldName(k)) && present(values[k]));
  return hit === undefined ? undefined : values[hit];
}

/** A stored value as text for a CSV cell: Yes / No for checkboxes, "a, b" for lists. */
export function displayCustomFieldValue(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.filter((x) => x !== null && x !== undefined && x !== "").map(String).join(", ");
  if (typeof value === "object") {
    if (typeof value.toDate === "function") return value.toDate().toISOString();
    return "";
  }
  return String(value);
}

/* ── Parsing cells ──────────────────────────────────────────────────────────────────────────── */

/** "₹1,50,000", "$1,250.50", "Rs. 500", "INR 1,000", "(75)", "1.234,56", "45%" -> number. Blank -> null. Text -> { error }. */
export function parseImportNumber(raw) {
  const original = String(raw ?? "").trim();
  if (!original) return { value: null };
  let s = original;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1).trim(); }
  s = s.replace(/^rs\.?\s*/i, "").replace(/^[A-Z]{3}\s?/, "").replace(/\s?[A-Z]{3}$/, "").replace(/\s*\/-$/, "");
  s = s.replace(/\p{Sc}/gu, "").replace(/[\s'’]/g, "").replace(/%$/, "");
  if (s.startsWith("-")) { negative = !negative; s = s.slice(1); } else if (s.startsWith("+")) s = s.slice(1);
  s = s.replace(/\p{Sc}/gu, "").replace(/^rs\.?/i, "");
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", "."); // 1.234,56
  else s = s.replace(/,/g, "");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return { error: `“${original}” isn't a number` };
  const n = Number(s);
  return { value: negative && n !== 0 ? -n : n };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthOf = (name) => {
  const k = lc(name).replace(/\.$/, "").slice(0, 3);
  const i = MONTHS.indexOf(k === "sep" || k === "sept" ? "sep" : k);
  return i < 0 ? null : i + 1;
};
const pad = (n) => String(n).padStart(2, "0");
const validYmd = (y, m, d) => y >= 1800 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
/** Two-digit years: the nearest past-or-near-future century ("88" -> 1988, "25" -> 2025). */
const fullYear = (y, now = new Date()) => {
  if (y >= 100) return y;
  const thisYear = now.getUTCFullYear();
  const candidate = 2000 + y;
  return candidate > thisYear + 10 ? 1900 + y : candidate;
};
const SHORT_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/;

/**
 * Which way round "03/04/2026" is meant for a column: "mdy" only when some value has a middle part over 12, "dmy"
 * when some first part is over 12, else `fallback` (day first: the Indian / most of the world's habit).
 */
export function detectDateOrder(values = [], fallback = "dmy") {
  let dmy = false;
  let mdy = false;
  for (const v of values || []) {
    const m = String(v ?? "").trim().match(SHORT_DATE);
    if (!m) continue;
    if (Number(m[1]) > 12) dmy = true;
    if (Number(m[2]) > 12) mdy = true;
  }
  if (mdy && !dmy) return "mdy";
  if (dmy) return "dmy";
  return fallback;
}

/** True when the column has short dates that read differently day-first and month-first, and nothing settles it. */
export function hasAmbiguousDates(values = []) {
  let ambiguous = false;
  for (const v of values || []) {
    const m = String(v ?? "").trim().match(SHORT_DATE);
    if (!m) continue;
    if (Number(m[1]) > 12 || Number(m[2]) > 12) return false;
    if (m[1] !== m[2]) ambiguous = true;
  }
  return ambiguous;
}

/**
 * Date text -> "YYYY-MM-DD". Reads YYYY-MM-DD (with or without a time), DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY (month
 * first when order is "mdy"), "14 May 1990", "14-May-90", "May 14, 1990". Blank -> null. Unreadable -> { error }.
 */
export function parseImportDate(raw, order = "dmy") {
  const original = String(raw ?? "").trim();
  if (!original) return { value: null };
  let y; let m; let d;
  let hit = original.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (hit) [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else if ((hit = original.match(SHORT_DATE))) {
    const a = Number(hit[1]);
    const b = Number(hit[2]);
    y = fullYear(Number(hit[3]));
    [d, m] = order === "mdy" ? [b, a] : [a, b];
  } else if ((hit = original.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]+([A-Za-z]{3,9})\.?[\s\-/.,]+(\d{2}|\d{4})$/))) {
    [d, m, y] = [Number(hit[1]), monthOf(hit[2]), fullYear(Number(hit[3]))];
  } else if ((hit = original.match(/^([A-Za-z]{3,9})\.?[\s\-/.]+(\d{1,2})(?:st|nd|rd|th)?,?[\s\-/.]+(\d{2}|\d{4})$/))) {
    [m, d, y] = [monthOf(hit[1]), Number(hit[2]), fullYear(Number(hit[3]))];
  }
  if (!validYmd(y, m, d)) return { error: `“${original}” isn't a date we can read` };
  return { value: `${y}-${pad(m)}-${pad(d)}` };
}

const YES = new Set(["yes", "y", "true", "t", "1", "on", "checked", "✓", "✔", "x"]);
const NO = new Set(["no", "n", "false", "f", "0", "off", "unchecked", "-"]);

/** Yes / No / TRUE / 1 / 0 / ✓ -> boolean. Blank -> null. Anything else -> { error }. */
export function parseImportBoolean(raw) {
  const original = String(raw ?? "").trim();
  if (!original) return { value: null };
  const s = original.toLowerCase();
  if (YES.has(s)) return { value: true };
  if (NO.has(s)) return { value: false };
  return { error: `“${original}” isn't Yes or No` };
}

const optionList = (cf) => (Array.isArray(cf?.options) ? cf.options : [])
  .map((o) => (o && typeof o === "object" ? o.value ?? o.label ?? o.name : o))
  .filter((o) => o !== null && o !== undefined && String(o).trim() !== "")
  .map(String);
const optionKey = (v) => lc(v).replace(/\s+/g, " ");
const listed = (opts) => (opts.length > 6 ? `${opts.slice(0, 6).join(", ")}, ...` : opts.join(", "));

/**
 * One cell for one custom field -> { value } (in the field's stored shape), { empty: true } (blank cell) or
 * { error } (a sentence naming the value and the field; the import leaves that value out and lists the reason).
 * opts.dateOrder: "dmy" (default) | "mdy" for short dates.
 */
export function coerceCustomFieldValue(cf, raw, { dateOrder = "dmy" } = {}) {
  const kind = customFieldKind(cf);
  const label = customFieldLabel(cf);
  const text = kind === "textarea" ? String(raw ?? "").replace(/^\s+|\s+$/g, "") : String(raw ?? "").trim();
  if (!text) return { empty: true };
  const type = lc(cf?.field_type || cf?.type);
  // Text box list: "Label: text; Label 2: text" (a bare text goes in the first box). Stored as { <label>: text }.
  if (type === "textbox_list") {
    const labels = optionList(cf).map(String);
    const out = {};
    for (const part of text.split(/[;\n]/).map((x) => x.trim()).filter(Boolean)) {
      const m = /^([^:]{1,120}):\s*(.*)$/.exec(part);
      const label = m && labels.find((l) => optionKey(l) === optionKey(m[1]));
      if (label) out[label] = m[2].trim();
      else if (labels[0] && !out[labels[0]]) out[labels[0]] = part;
    }
    return Object.keys(out).length ? { value: out } : { value: text };
  }
  // File upload: links, kept as [{ name, url }].
  if (type === "file" || type === "file_upload") {
    const urls = text.split(/[\s,;|]+/).filter((u) => /^https?:\/\//i.test(u));
    return urls.length ? { value: urls.map((url) => ({ name: url.split("/").pop() || url, url })) } : { error: `“${text.slice(0, 60)}” isn't a file link for ${label}` };
  }
  if (kind === "number") {
    const n = parseImportNumber(text);
    return n.error ? { error: `${n.error} for ${label}` } : { value: n.value };
  }
  if (kind === "date") {
    const d = parseImportDate(text, dateOrder);
    return d.error ? { error: `${d.error} for ${label} (use DD/MM/YYYY or YYYY-MM-DD)` } : { value: d.value };
  }
  if (kind === "checkbox") {
    const b = parseImportBoolean(text);
    return b.error ? { error: `${b.error} for ${label}` } : { value: b.value };
  }
  const opts = optionList(cf);
  if (kind === "dropdown") {
    if (!opts.length) return { value: text };
    const hit = opts.find((o) => optionKey(o) === optionKey(text));
    return hit !== undefined ? { value: hit } : { error: `“${text}” isn't an option for ${label} (${listed(opts)})` };
  }
  if (kind === "multi") {
    const parts = text.split(/[,;|]/).map((p) => p.trim()).filter(Boolean);
    if (!opts.length) return { value: Array.from(new Set(parts)) };
    const out = [];
    const unknown = [];
    for (const p of parts) {
      const hit = opts.find((o) => optionKey(o) === optionKey(p));
      if (hit === undefined) unknown.push(p);
      else if (!out.includes(hit)) out.push(hit);
    }
    if (unknown.length) return { error: `“${unknown.join(", ")}” ${unknown.length > 1 ? "aren't options" : "isn't an option"} for ${label} (${listed(opts)})` };
    return { value: out };
  }
  return { value: text };
}
