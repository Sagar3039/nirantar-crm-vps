/* Copied unchanged from src/lib/customFieldTypes.js (tests/contact-filters.test.js checks they match). */
/**
 * Custom field types (Settings > Custom Fields), in GoHighLevel's order and words, and the settings each one has.
 * Pure: no React, no Firebase (Node tests load it; server/src/admin/customFieldConfig.js keeps the same rules).
 *
 * Stored on the CustomField record besides name / object / folder / type / options:
 *   placeholder    text shown in an empty input (forms, the contact page)          at most 200 characters
 *   description    help text under the field                                         at most 200 characters
 *   default_value  the value a new record starts with (text, number, option(s), true / false)
 *   required       forms ask for it (a form field can still be made optional on its own)
 *   currency       monetary: ISO code, e.g. "INR"
 *   accept / max_files   file upload: ".pdf,.jpg" and how many files (1-10)
 * Text box list: `options` are the labels of its boxes; the value is { <label>: text }.
 */

export const CUSTOM_FIELD_TYPES = Object.freeze([
  { value: "text", label: "Single line" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "textarea", label: "Multi line" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "textbox_list", label: "Text box list", options: "labels" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "number", label: "Number" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "phone", label: "Phone" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "monetary", label: "Monetary" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "dropdown", label: "Dropdown (single)", options: "choices" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "multiselect", label: "Dropdown (multiple)", options: "choices" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "radio", label: "Radio select", options: "choices" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "checkbox", label: "Checkbox", options: "choices" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "date", label: "Date picker" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "datetime", label: "Date & time" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "file", label: "File upload" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "signature", label: "Signature" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "user", label: "User" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "richtext", label: "Rich text" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "url", label: "URL" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
  { value: "email", label: "Email" }, // i18n-ignore: stored type names; shown translated in Settings > Custom Fields (settings:customFields.types)
]);

export const CUSTOM_FIELD_TYPE_LABELS = Object.freeze(Object.fromEntries(CUSTOM_FIELD_TYPES.map((t) => [t.value, t.label])));

/** "choices" (dropdown, radio, checkbox, multi-select), "labels" (text box list) or null. */
export const optionsKindOf = (type) => CUSTOM_FIELD_TYPES.find((t) => t.value === type)?.options || null;

export const MAX_HELP_TEXT = 200;
export const MAX_FILES = 10;

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const optionText = (o) => (isObj(o) ? String(o.value ?? o.label ?? o.name ?? "") : String(o ?? ""));
export const optionTexts = (cf) => (Array.isArray(cf?.options) ? cf.options.map(optionText).map((s) => s.trim()).filter(Boolean) : []);

/**
 * How a field is edited: text | textarea | textbox_list | number | monetary | phone | email | url | select | radio |
 * multi | checkbox | date | datetime | file | signature | user. Older / imported type names are read too.
 */
export function controlKindOf(cf) {
  const t = String(cf?.field_type || cf?.type || cf?.data_type || "text").trim().toLowerCase();
  const hasOptions = optionTexts(cf).length > 0;
  if (t === "textbox_list" || t === "text_box_list") return "textbox_list";
  if (/signature/.test(t)) return "signature";
  if (/file|upload/.test(t)) return "file";
  if (t === "datetime" || t === "date_time" || t === "date & time") return "datetime";
  if (t.includes("date")) return "date";
  if (/monetary|monetory|currency/.test(t)) return "monetary";
  if (/number|numeric|numerical|decimal|integer|float/.test(t)) return "number";
  if (/textarea|paragraph|large_text|long_text|multiline|multi_line|richtext|rich_text/.test(t)) return "textarea";
  if (/multi|checkbox_group|multiple/.test(t)) return "multi";
  if (t === "checkbox" || t === "checkboxes") return hasOptions ? "multi" : "checkbox";
  if (t === "radio") return "radio";
  if (/dropdown|select|single_options|picklist|option/.test(t)) return "select";
  if (t === "phone") return "phone";
  if (t === "email") return "email";
  if (t === "url" || t === "website") return "url";
  if (t === "user") return "user";
  return "text";
}

/** A value as one line of text (tables, merge tags, exports). */
export function customValueText(value) {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map(customValueText).filter(Boolean).join(", ");
  if (isObj(value)) {
    if (typeof value.url === "string") return value.name || value.url;
    return Object.entries(value).map(([k, v]) => (customValueText(v) ? `${k}: ${customValueText(v)}` : "")).filter(Boolean).join("; ");
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" && value.startsWith("data:image/")) return "(signature)";
  return String(value);
}

/** The settings form of a type: which extra boxes it shows. */
export function settingsOf(type) {
  const kind = controlKindOf({ field_type: type });
  return {
    options: optionsKindOf(type),
    placeholder: ["text", "textarea", "number", "monetary", "phone", "email", "url", "textbox_list"].includes(kind) || type === "richtext",
    defaultValue: !["file", "signature", "user"].includes(kind),
    currency: kind === "monetary",
    files: kind === "file",
  };
}

/**
 * The extra settings of a field form, cleaned (what is saved next to the name and type). Unknown keys are dropped;
 * values that don't fit the type are left out.
 */
export function cleanFieldConfig(form = {}) {
  const type = String(form.field_type || "text");
  const s = settingsOf(type);
  const text = (v, max = MAX_HELP_TEXT) => String(v ?? "").trim().slice(0, max);
  const out = { description: text(form.description), required: form.required === true };
  out.placeholder = s.placeholder ? text(form.placeholder) : "";
  if (s.currency) out.currency = text(form.currency, 3).toUpperCase().replace(/[^A-Z]/g, "") || "";
  if (s.files) {
    out.accept = text(form.accept, 200);
    const n = Math.floor(Number(form.max_files));
    out.max_files = Number.isFinite(n) ? Math.min(Math.max(n, 1), MAX_FILES) : 1;
  }
  out.default_value = s.defaultValue ? cleanDefault(type, form.default_value, optionTexts(form)) : null;
  return out;
}

function cleanDefault(type, v, options) {
  const kind = controlKindOf({ field_type: type, options });
  if (v === undefined || v === null || v === "") return null;
  if (kind === "checkbox") return v === true || v === "true";
  if (kind === "number" || kind === "monetary") {
    const n = Number(String(v).replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  if (kind === "multi") {
    const want = (Array.isArray(v) ? v : String(v).split(",")).map((x) => String(x).trim()).filter(Boolean);
    const ok = want.filter((x) => options.includes(x));
    return ok.length ? ok : null;
  }
  if (kind === "select" || kind === "radio") return options.includes(String(v)) ? String(v) : null;
  if (kind === "textbox_list") {
    if (!isObj(v)) return null;
    const out = {};
    for (const label of options) if (String(v[label] ?? "").trim()) out[label] = String(v[label]).trim().slice(0, 500);
    return Object.keys(out).length ? out : null;
  }
  if (kind === "date") return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : null;
  return String(v).slice(0, 2000);
}

/** Starting custom_fields of a new record: { <id>: default_value } for the fields that have one. */
export function defaultCustomValues(fields = []) {
  const out = {};
  for (const cf of fields || []) {
    if (cf?.id && cf.default_value !== undefined && cf.default_value !== null && cf.default_value !== "") out[cf.id] = cf.default_value;
  }
  return out;
}
