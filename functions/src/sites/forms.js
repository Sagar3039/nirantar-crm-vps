/**
 * Forms & surveys: pure helpers shared by the public submit endpoint and the tests.
 * Nothing here touches Firestore, so every rule is unit-testable.
 *
 * Form doc (collection "Form", written by the app, read by functions):
 *   { sub_account_id, agency_id?, name, status: "active"|"draft",
 *     steps: [{ id, title, show_if?: { field_id, equals }, fields: [Field] }],
 *     settings: { submit_text, next_text, theme: { primary, background, text, button_text_color },
 *                 on_submit: { type: "message"|"redirect", message, url },
 *                 tags: [string], notify_emails: [string], capture_utm: bool },
 *     submission_count, created_at, updated_at }
 *   Field: { id, type, label, placeholder, required, options: [string], map_to, param, default_value,
 *            show_if?: { field_id, equals }, min?, max? }
 */

const FIELD_TYPES = ["text", "email", "phone", "textarea", "number", "date", "dropdown", "radio", "checkboxes", "consent", "hidden"];

/** Contact fields a form field may be mapped onto ("cf:<CustomField id>" maps onto custom_fields). */
const STANDARD_MAP = [
  "full_name", "first_name", "last_name", "email", "phone", "company", "job_title", "website",
  "address", "city", "state", "postal_code", "country", "date_of_birth",
];

const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "fbclid"];

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const MAX_TEXT = 500;
const MAX_TEXTAREA = 5000;

function cleanStr(v, max = MAX_TEXT) {
  if (v === undefined || v === null) return "";
  return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
}

function isId(v) {
  return typeof v === "string" && ID_RE.test(v);
}

function isHttpUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function allFields(form) {
  return (Array.isArray(form?.steps) ? form.steps : []).flatMap((s) => (Array.isArray(s?.fields) ? s.fields : []));
}

/** Compare an answer with a rule value: arrays (checkboxes) match when they contain it. */
function answerEquals(answer, expected) {
  const want = String(expected ?? "").trim().toLowerCase();
  if (Array.isArray(answer)) return answer.some((a) => String(a).trim().toLowerCase() === want);
  if (typeof answer === "boolean") return String(answer) === want || (answer && want === "yes") || (!answer && want === "no");
  return String(answer ?? "").trim().toLowerCase() === want;
}

function ruleMatches(rule, answers) {
  if (!rule || !rule.field_id) return true;
  return answerEquals(answers?.[rule.field_id], rule.equals);
}

function isStepVisible(step, answers) {
  return ruleMatches(step?.show_if, answers);
}

function isFieldVisible(field, answers) {
  return ruleMatches(field?.show_if, answers);
}

/** Fields the visitor could actually see, given their answers (hidden steps and conditional fields drop out). */
function visibleFields(form, answers) {
  const out = [];
  for (const step of Array.isArray(form?.steps) ? form.steps : []) {
    if (!isStepVisible(step, answers)) continue;
    for (const f of Array.isArray(step.fields) ? step.fields : []) {
      if (f && f.type === "hidden") { out.push(f); continue; }
      if (isFieldVisible(f, answers)) out.push(f);
    }
  }
  return out;
}

function isEmpty(v) {
  return v === undefined || v === null || v === "" || v === false || (Array.isArray(v) && v.length === 0);
}

/**
 * Validates raw answers against the stored form definition. Unknown keys are dropped; values are coerced
 * and capped. Returns { ok, errors: { fieldId: message }, answers: { fieldId: value } }.
 */
function validateSubmission(form, rawAnswers) {
  const raw = rawAnswers && typeof rawAnswers === "object" && !Array.isArray(rawAnswers) ? rawAnswers : {};
  const errors = {};
  const answers = {};
  // Visibility depends on answers, so evaluate it on the raw values first, then validate only what was shown.
  const fields = visibleFields(form, raw);
  for (const f of fields) {
    if (!f || !isId(f.id)) continue;
    const label = cleanStr(f.label, 120) || "This field";
    const type = FIELD_TYPES.includes(f.type) ? f.type : "text";
    const v = raw[f.id];
    const options = Array.isArray(f.options) ? f.options.map((o) => cleanStr(o, 200)).filter(Boolean) : [];
    let value;
    switch (type) {
      case "email": {
        value = cleanStr(v, 254).toLowerCase();
        if (value && !EMAIL_RE.test(value)) errors[f.id] = "Enter a valid email address.";
        break;
      }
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
      case "date": {
        value = cleanStr(v, 10);
        if (value && (!DATE_RE.test(value) || Number.isNaN(new Date(`${value}T00:00:00Z`).getTime()))) errors[f.id] = "Enter a valid date.";
        break;
      }
      case "dropdown":
      case "radio": {
        value = cleanStr(v, 200);
        if (value && options.length && !options.includes(value)) errors[f.id] = "Choose one of the options.";
        break;
      }
      case "checkboxes": {
        const arr = Array.isArray(v) ? v : v ? [v] : [];
        value = [...new Set(arr.map((x) => cleanStr(x, 200)).filter(Boolean))].slice(0, 50);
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
    if (f.required && type !== "hidden" && isEmpty(value) && !errors[f.id]) {
      errors[f.id] = type === "consent" ? "You need to agree before continuing." : `${label} is required.`;
    }
    if (!isEmpty(value) || type === "consent") answers[f.id] = value;
  }
  return { ok: Object.keys(errors).length === 0, errors, answers };
}

/**
 * Turns answers into a Contact patch using each field's map_to. Email / phone fields without a mapping still
 * identify the contact (the first email / phone field wins).
 * Returns { fields: { first_name, ... }, custom: { [customFieldId]: value }, email, phone }.
 */
function contactPatch(form, answers, customFieldIds = new Set()) {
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
      if (isId(cfId) && customFieldIds.has(cfId)) custom[cfId] = Array.isArray(value) ? value.join(", ") : value;
      continue;
    }
    if (!STANDARD_MAP.includes(map)) continue;
    const str = Array.isArray(value) ? value.join(", ") : String(value);
    if (map === "full_name") {
      const [first, ...rest] = str.split(/\s+/).filter(Boolean);
      if (first) fields.first_name = first;
      if (rest.length) fields.last_name = rest.join(" ");
    } else if (map === "email") {
      email = str.toLowerCase();
    } else if (map === "phone") {
      phone = str;
    } else {
      fields[map] = str;
    }
  }
  if (email) fields.email = email;
  if (phone) fields.phone = phone;
  return { fields, custom, email, phone };
}

/** Labelled answers in form order, for the timeline, notification email and CSV. */
function labelledAnswers(form, answers) {
  return allFields(form)
    .filter((f) => f && f.id in (answers || {}))
    .map((f) => ({ field_id: f.id, label: cleanStr(f.label, 120) || f.id, type: f.type, value: answers[f.id] }));
}

function formatValue(v) {
  if (Array.isArray(v)) return v.join(", ");
  if (v === true) return "Yes";
  if (v === false) return "No";
  return String(v ?? "");
}

function sanitizeUtm(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of UTM_KEYS) {
    const v = cleanStr(raw[k], 200);
    if (v) out[k] = v;
  }
  return out;
}

function sanitizePage(raw) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  const url = cleanStr(raw.url, 1000);
  if (url && isHttpUrl(url)) out.url = url;
  const ref = cleanStr(raw.referrer, 1000);
  if (ref && isHttpUrl(ref)) out.referrer = ref;
  const title = cleanStr(raw.title, 200);
  if (title) out.title = title;
  if (isId(raw.site_id)) out.site_id = raw.site_id;
  if (isId(raw.page_id)) out.page_id = raw.page_id;
  return out;
}

function sanitizeColor(v, fallback) {
  const s = String(v || "").trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : fallback;
}

/** What a visitor's browser receives: no staff emails, no tags, no internal mapping ids beyond field ids. */
function publicFormView(form, formId) {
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

/** The after-submit action returned to the browser once the server has accepted a submission. */
function onSubmitAction(form) {
  const o = form?.settings?.on_submit || {};
  if (o.type === "redirect" && isHttpUrl(o.url)) return { type: "redirect", url: String(o.url) };
  return { type: "message", message: cleanStr(o.message, 1000) || "Thanks! We received your submission." };
}

function notifyEmails(form) {
  const list = Array.isArray(form?.settings?.notify_emails) ? form.settings.notify_emails : [];
  return [...new Set(list.map((e) => cleanStr(e, 254).toLowerCase()).filter((e) => EMAIL_RE.test(e)))].slice(0, 10);
}

function formTags(form) {
  const list = Array.isArray(form?.settings?.tags) ? form.settings.tags : [];
  return [...new Set(list.map((t) => cleanStr(t, 60)).filter(Boolean))].slice(0, 20);
}

/** Merges tags case-insensitively, keeping the existing spelling. */
function mergeTags(existing, add) {
  const out = Array.isArray(existing) ? [...existing] : [];
  const lower = new Set(out.map((t) => String(t).toLowerCase()));
  for (const t of add || []) {
    if (!lower.has(String(t).toLowerCase())) { out.push(t); lower.add(String(t).toLowerCase()); }
  }
  return out;
}

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function notificationEmail(form, rows, { contactName, page } = {}) {
  const name = cleanStr(form?.name, 200) || "Form";
  const subject = `New submission: ${name}${contactName ? ` from ${contactName}` : ""}`;
  const text = [
    `A new submission arrived on "${name}".`,
    "",
    ...rows.map((r) => `${r.label}: ${formatValue(r.value)}`),
    page?.url ? `\nPage: ${page.url}` : "",
  ].join("\n");
  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:600px;color:#0f172a">
<h2 style="font-size:18px;margin:0 0 12px">New submission: ${esc(name)}</h2>
<table style="border-collapse:collapse;width:100%;font-size:14px">${rows
    .map((r) => `<tr><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;color:#475569;width:40%">${esc(r.label)}</td><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0">${esc(formatValue(r.value))}</td></tr>`)
    .join("")}</table>${page?.url ? `<p style="font-size:12px;color:#64748b;margin-top:16px">Page: ${esc(page.url)}</p>` : ""}</div>`;
  return { subject, text, html };
}

module.exports = {
  FIELD_TYPES,
  STANDARD_MAP,
  UTM_KEYS,
  EMAIL_RE,
  cleanStr,
  isId,
  isHttpUrl,
  allFields,
  answerEquals,
  isStepVisible,
  isFieldVisible,
  visibleFields,
  validateSubmission,
  contactPatch,
  labelledAnswers,
  formatValue,
  sanitizeUtm,
  sanitizePage,
  sanitizeColor,
  publicFormView,
  onSubmitAction,
  notifyEmails,
  formTags,
  mergeTags,
  notificationEmail,
};
