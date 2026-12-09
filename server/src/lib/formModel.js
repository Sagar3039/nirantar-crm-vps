/**
 * Forms and surveys, pure helpers: an ES-module port of functions/src/sites/forms.js (validateSubmission,
 * contactPatch, labelledAnswers, sanitizeUtm / sanitizePage, publicFormView, onSubmitAction, notifyEmails, formTags,
 * mergeTags) and functions/src/lib/guard.js normalizePhoneNumber. Keep in step with those files.
 */
export const FIELD_TYPES = ["text", "email", "phone", "textarea", "number", "date", "dropdown", "radio", "checkboxes", "consent", "hidden"];
export const STANDARD_MAP = ["full_name", "first_name", "last_name", "email", "phone", "company", "job_title", "website", "address", "city", "state", "postal_code", "country", "date_of_birth"];
import attributionLib from "./attribution.cjs";

const { CAPTURE_PARAMS } = attributionLib;
export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "fbclid"];
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_TEXT = 500;
const MAX_TEXTAREA = 5000;

export function cleanStr(v, max = MAX_TEXT) {
  if (v === undefined || v === null) return "";
  // eslint-disable-next-line no-control-regex
  return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
}
export const isFormId = (v) => typeof v === "string" && ID_RE.test(v);
export function isHttpUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

const allFields = (form) => (Array.isArray(form?.steps) ? form.steps : []).flatMap((s) => (Array.isArray(s?.fields) ? s.fields : []));

function answerEquals(answer, expected) {
  const want = String(expected ?? "").trim().toLowerCase();
  if (Array.isArray(answer)) return answer.some((a) => String(a).trim().toLowerCase() === want);
  if (typeof answer === "boolean") return String(answer) === want || (answer && want === "yes") || (!answer && want === "no");
  return String(answer ?? "").trim().toLowerCase() === want;
}
const ruleMatches = (rule, answers) => (!rule || !rule.field_id ? true : answerEquals(answers?.[rule.field_id], rule.equals));

function visibleFields(form, answers) {
  const out = [];
  for (const step of Array.isArray(form?.steps) ? form.steps : []) {
    if (!ruleMatches(step?.show_if, answers)) continue;
    for (const f of Array.isArray(step.fields) ? step.fields : []) {
      if (f && f.type === "hidden") { out.push(f); continue; }
      if (ruleMatches(f?.show_if, answers)) out.push(f);
    }
  }
  return out;
}
const isEmpty = (v) => v === undefined || v === null || v === "" || v === false || (Array.isArray(v) && v.length === 0);

/** -> { ok, errors: { fieldId: message }, answers: { fieldId: value } } */
export function validateSubmission(form, rawAnswers) {
  const raw = rawAnswers && typeof rawAnswers === "object" && !Array.isArray(rawAnswers) ? rawAnswers : {};
  const errors = {};
  const answers = {};
  for (const f of visibleFields(form, raw)) {
    if (!f || !isFormId(f.id)) continue;
    const label = cleanStr(f.label, 120) || "This field";
    const type = FIELD_TYPES.includes(f.type) ? f.type : "text";
    const v = raw[f.id];
    const options = Array.isArray(f.options) ? f.options.map((o) => cleanStr(o, 200)).filter(Boolean) : [];
    let value;
    switch (type) {
      case "email":
        value = cleanStr(v, 254).toLowerCase();
        if (value && !EMAIL_RE.test(value)) errors[f.id] = "Enter a valid email address.";
        break;
      case "phone": {
        value = cleanStr(v, 40);
        const digits = value.replace(/\D/g, "");
        if (value && (digits.length < 7 || digits.length > 15 || /[^\d\s()+.-]/.test(value))) errors[f.id] = "Enter a valid phone number.";
        break;
      }
      case "textarea":
        value = cleanStr(v, MAX_TEXTAREA);
        break;
      case "number": {
        const s = cleanStr(v, 40);
        if (s === "") { value = ""; break; }
        const n = Number(s);
        if (!Number.isFinite(n)) { errors[f.id] = "Enter a number."; value = ""; break; }
        if (f.min !== undefined && f.min !== "" && n < Number(f.min)) errors[f.id] = `Enter ${f.min} or more.`;
        if (f.max !== undefined && f.max !== "" && n > Number(f.max)) errors[f.id] = `Enter ${f.max} or less.`;
        value = n;
        break;
      }
      case "date":
        value = cleanStr(v, 10);
        if (value && (!DATE_RE.test(value) || Number.isNaN(new Date(`${value}T00:00:00Z`).getTime()))) errors[f.id] = "Enter a valid date.";
        break;
      case "dropdown":
      case "radio":
        value = cleanStr(v, 200);
        if (value && options.length && !options.includes(value)) errors[f.id] = "Choose one of the options.";
        break;
      case "checkboxes": {
        const list = Array.isArray(v) ? v : v ? [v] : [];
        value = [...new Set(list.map((x) => cleanStr(x, 200)).filter(Boolean))].slice(0, 50);
        if (options.length && value.some((x) => !options.includes(x))) errors[f.id] = "Choose from the listed options.";
        break;
      }
      case "consent":
        value = v === true || v === "true" || v === "on" || v === 1;
        break;
      case "hidden":
        value = cleanStr(v, MAX_TEXT) || cleanStr(f.default_value, MAX_TEXT);
        break;
      default:
        value = cleanStr(v, MAX_TEXT);
    }
    if (f.required && type !== "hidden" && isEmpty(value) && !errors[f.id]) errors[f.id] = type === "consent" ? "You need to agree before continuing." : `${label} is required.`;
    if (!isEmpty(value) || type === "consent") answers[f.id] = value;
  }
  return { ok: Object.keys(errors).length === 0, errors, answers };
}

/**
 * An answer in the custom field's stored shape: a list for multi-select / checkbox-with-options fields, a number for
 * number / monetary fields, one text otherwise (src/lib/customFieldTypes.js).
 */
export function customAnswer(def, value) {
  const t = String(def?.field_type || "").toLowerCase();
  const multi = /multi|multiple|checkbox_group/.test(t) || (t === "checkbox" && Array.isArray(def?.options) && def.options.length > 0);
  if (multi) return (Array.isArray(value) ? value : String(value).split(",")).map((x) => String(x).trim()).filter(Boolean);
  if (/number|numeric|monetary|currency|decimal|float|integer/.test(t)) {
    const n = Number(String(Array.isArray(value) ? value[0] : value).replace(/,/g, ""));
    if (Number.isFinite(n)) return n;
  }
  if (t === "checkbox" && !Array.isArray(value) && typeof value !== "string") return value === true;
  return Array.isArray(value) ? value.join(", ") : value;
}

/** -> { fields: { first_name, ... }, custom: { [customFieldId]: value }, email, phone } */
export function contactPatch(form, answers, customFieldIds = new Set()) {
  const fields = {};
  const custom = {};
  let email = "";
  let phone = "";
  for (const f of allFields(form)) {
    if (!f || !(f.id in (answers || {}))) continue;
    const value = answers[f.id];
    if (isEmpty(value)) continue;
    const map = String(f.map_to || "");
    if (f.type === "email" && !email) email = String(value);
    if (f.type === "phone" && !phone) phone = String(value);
    if (!map) continue;
    if (map.startsWith("cf:")) {
      const cfId = map.slice(3);
      if (isFormId(cfId) && customFieldIds.has(cfId)) custom[cfId] = customAnswer(customFieldIds.types?.get(cfId), value);
      continue;
    }
    if (!STANDARD_MAP.includes(map)) continue;
    const str = Array.isArray(value) ? value.join(", ") : String(value);
    if (map === "full_name") {
      const [first, ...rest] = str.split(/\s+/).filter(Boolean);
      if (first) fields.first_name = first;
      if (rest.length) fields.last_name = rest.join(" ");
    } else if (map === "email") email = str.toLowerCase();
    else if (map === "phone") phone = str;
    else fields[map] = str;
  }
  if (email) fields.email = email;
  if (phone) fields.phone = phone;
  return { fields, custom, email, phone };
}

/** "cf:<id>" ids a form maps onto (checked against custom_field_defs). */
export const mappedCustomFieldIds = (form) => [...new Set(allFields(form).map((f) => String(f?.map_to || "")).filter((m) => m.startsWith("cf:")).map((m) => m.slice(3)).filter(isFormId))];

export const labelledAnswers = (form, answers) => allFields(form)
  .filter((f) => f && f.id in (answers || {}))
  .map((f) => ({ field_id: f.id, label: cleanStr(f.label, 120) || f.id, type: f.type, value: answers[f.id] }));

export function formatValue(v) {
  if (Array.isArray(v)) return v.join(", ");
  if (v === true) return "Yes";
  if (v === false) return "No";
  return String(v ?? "");
}

export function sanitizeUtm(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  // The report / CSV keys, then every other ad parameter a landing page may carry (lib/attribution.cjs).
  for (const k of [...new Set([...UTM_KEYS, ...CAPTURE_PARAMS])]) {
    const v = cleanStr(raw[k], 200);
    if (v) out[k] = v;
  }
  return out;
}

export function sanitizePage(raw) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  const url = cleanStr(raw.url, 1000);
  if (url && isHttpUrl(url)) out.url = url;
  const ref = cleanStr(raw.referrer, 1000);
  if (ref && isHttpUrl(ref)) out.referrer = ref;
  const title = cleanStr(raw.title, 200);
  if (title) out.title = title;
  if (isFormId(raw.site_id)) out.site_id = raw.site_id;
  if (isFormId(raw.page_id)) out.page_id = raw.page_id;
  return out;
}

const sanitizeColor = (v, fallback) => (/^#[0-9a-fA-F]{3,8}$/.test(String(v || "").trim()) ? String(v).trim() : fallback);

export function publicFormView(form, formId) {
  const s = form?.settings || {};
  const theme = s.theme || {};
  const steps = (Array.isArray(form?.steps) ? form.steps : []).slice(0, 20).map((st) => ({
    id: cleanStr(st.id, 64),
    title: cleanStr(st.title, 200),
    show_if: st.show_if?.field_id ? { field_id: cleanStr(st.show_if.field_id, 64), equals: cleanStr(st.show_if.equals, 200) } : null,
    fields: (Array.isArray(st.fields) ? st.fields : []).slice(0, 60).map((f) => ({
      id: cleanStr(f.id, 64),
      type: FIELD_TYPES.includes(f.type) ? f.type : "text",
      label: cleanStr(f.label, 300),
      placeholder: cleanStr(f.placeholder, 200),
      help: cleanStr(f.help, 300),
      required: Boolean(f.required),
      options: Array.isArray(f.options) ? f.options.map((o) => cleanStr(o, 200)).filter(Boolean).slice(0, 100) : [],
      param: cleanStr(f.param, 64),
      default_value: f.type === "hidden" ? cleanStr(f.default_value, 200) : "",
      show_if: f.show_if?.field_id ? { field_id: cleanStr(f.show_if.field_id, 64), equals: cleanStr(f.show_if.equals, 200) } : null,
      min: f.min ?? "",
      max: f.max ?? "",
    })),
  }));
  return {
    id: formId,
    name: cleanStr(form?.name, 200),
    steps,
    settings: {
      submit_text: cleanStr(s.submit_text, 60) || "Submit",
      next_text: cleanStr(s.next_text, 60) || "Next",
      capture_utm: s.capture_utm !== false,
      theme: {
        primary: sanitizeColor(theme.primary, "#2563eb"),
        background: sanitizeColor(theme.background, "#ffffff"),
        text: sanitizeColor(theme.text, "#0f172a"),
        button_text_color: sanitizeColor(theme.button_text_color, "#ffffff"),
      },
    },
  };
}

export function onSubmitAction(form) {
  const o = form?.settings?.on_submit || {};
  if (o.type === "redirect" && isHttpUrl(o.url)) return { type: "redirect", url: String(o.url) };
  return { type: "message", message: cleanStr(o.message, 1000) || "Thanks! We received your submission." };
}

export function notifyEmails(form) {
  const list = Array.isArray(form?.settings?.notify_emails) ? form.settings.notify_emails : [];
  return [...new Set(list.map((e) => cleanStr(e, 254).toLowerCase()).filter((e) => EMAIL_RE.test(e)))].slice(0, 10);
}

export function formTags(form) {
  const list = Array.isArray(form?.settings?.tags) ? form.settings.tags : [];
  return [...new Set(list.map((t) => cleanStr(t, 60)).filter(Boolean))].slice(0, 20);
}

export function mergeTags(existing, add) {
  const out = Array.isArray(existing) ? [...existing] : [];
  const lower = new Set(out.map((t) => String(t).toLowerCase()));
  for (const t of add || []) {
    if (!lower.has(String(t).toLowerCase())) { out.push(t); lower.add(String(t).toLowerCase()); }
  }
  return out;
}

/** guard.normalizePhoneNumber: E.164-ish, default country 91; null when not 7-15 digits. */
export function normalizePhoneNumber(rawPhone, defaultCountryCode = "91") {
  if (!rawPhone || typeof rawPhone !== "string") return null;
  const clean = rawPhone.trim();
  const digits = clean.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  if (clean.startsWith("+")) return `+${digits}`;
  const cc = String(defaultCountryCode || "91").replace(/\D/g, "");
  if (cc && digits.length > 10 && digits.startsWith(cc)) return `+${digits}`;
  return `+${cc}${digits}`;
}
