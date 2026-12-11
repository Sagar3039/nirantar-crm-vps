/**
 * Forms & surveys: client-side model. The server (functions/src/sites/forms.js) re-validates every submission
 * against the stored form, so these rules are for instant feedback only. Keep the two in step.
 * Shared by the builder (signed-in app) and the public renderer. Builder labels (field types, contact fields) come
 * from the sites dictionary when shown (./siteI18n.js). What is saved into the form or shown to its visitors (default
 * questions, validation messages) stays as written until forms get their own language (i18n-ignore).
 */
import { labelled } from "./siteI18n.js";

export const FIELD_TYPES = ["text", "email", "phone", "textarea", "number", "date", "dropdown", "radio", "checkboxes", "file", "signature", "captcha", "consent", "hidden"]
  .map((type) => labelled({ type }, "label", `sites:builder.field_types.${type}`));

export const OPTION_TYPES = new Set(["dropdown", "radio", "checkboxes"]);

/** Contact fields a form field can fill. Custom fields are added as "cf:<id>". */
export const STANDARD_MAP = ["full_name", "first_name", "last_name", "email", "phone", "company", "job_title", "website", "address", "city", "state", "postal_code", "country", "date_of_birth"]
  .map((key) => labelled({ key }, "label", `sites:builder.contact_fields.${key}`));

const STANDARD_NAMES = new Set(STANDARD_MAP.map(({ key }) => key.replace(/_/g, " ")));

/**
 * The custom fields offered under "Save answer to contact field". Every sub-account also has custom fields named like
 * the standard ones (Email, First Name, City...), which would show the same name twice; the one a question already
 * saves to stays in the list.
 */
export function mappableCustomFields(list, mapTo = "") {
  return (list || []).filter((f) => `cf:${f.id}` === mapTo || !STANDARD_NAMES.has(String(f.field_name || "").trim().toLowerCase()));
}

export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "fbclid"];

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function uid(prefix = "") {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return prefix + Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 10);
}

// Saved as the new question's label (shown to visitors): i18n-ignore
const DEFAULT_LABELS = {
  text: "Your answer", email: "Email", phone: "Phone", textarea: "Message", number: "Number", date: "Date",
  dropdown: "Choose one", radio: "Choose one", checkboxes: "Choose any", consent: "I agree to receive messages about my enquiry.",
  hidden: "UTM Source", file: "Upload File", signature: "Signature", captcha: "Bot Verification",
};

export function newField(type) {
  const f = {
    id: uid("f"),
    type,
    label: DEFAULT_LABELS[type] || "Question", // i18n-ignore
    placeholder: "",
    required: type === "email" || type === "consent",
    options: OPTION_TYPES.has(type) ? ["Option 1", "Option 2"] : [],
    map_to: type === "email" ? "email" : type === "phone" ? "phone" : "",
    show_if: null,
  };
  if (type === "hidden") Object.assign(f, { param: "utm_source", default_value: "", required: false });
  return f;
}

export function newStep(title = "") {
  return { id: uid("st"), title, show_if: null, fields: [] };
}

export function defaultForm(name = "New Form") {
  // i18n-ignore
  const nameField = { ...newField("text"), label: "Full Name", required: true, map_to: "full_name", placeholder: "Jane Doe" };
  const email = { ...newField("email"), placeholder: "jane@example.com" };
  const phone = { ...newField("phone"), required: false, placeholder: "+1 555 123 4567" };
  return {
    name,
    status: "active",
    steps: [{ ...newStep(""), fields: [nameField, email, phone] }],
    settings: {
      submit_text: "Submit",
      next_text: "Next",
      theme: { primary: "#2563eb", background: "#ffffff", text: "#0f172a", button_text_color: "#ffffff" },
      on_submit: { type: "message", message: "Thanks! We received your submission and will be in touch soon.", url: "" },
      tags: [],
      notify_emails: [],
      capture_utm: true,
    },
    submission_count: 0,
  };
}

export function answerEquals(answer, expected) {
  const want = String(expected ?? "").trim().toLowerCase();
  if (Array.isArray(answer)) return answer.some((a) => String(a).trim().toLowerCase() === want);
  if (typeof answer === "boolean") return String(answer) === want || (answer && want === "yes") || (!answer && want === "no");
  return String(answer ?? "").trim().toLowerCase() === want;
}

export function ruleMatches(rule, answers) {
  if (!rule || !rule.field_id) return true;
  return answerEquals(answers?.[rule.field_id], rule.equals);
}

export function visibleSteps(form, answers) {
  return (form?.steps || []).filter((s) => ruleMatches(s.show_if, answers));
}

export function isEmpty(v) {
  return v === undefined || v === null || v === "" || v === false || (Array.isArray(v) && v.length === 0);
}

/** Errors for the visible fields of one step: { fieldId: message }. Shown to the form's visitors: English for now (i18n-ignore). */
export function validateFields(fields, answers) {
  const errors = {};
  for (const f of fields) {
    if (f.type === "hidden" || !ruleMatches(f.show_if, answers)) continue;
    const v = answers[f.id];
    const label = f.label || "This field";
    if (f.type === "captcha" && v !== true) {
      errors[f.id] = "Please complete the bot verification.";
      continue;
    }
    if (f.required && isEmpty(typeof v === "string" ? v.trim() : v)) {
      errors[f.id] = f.type === "consent" ? "You need to agree before continuing." : `${label} is required.`;
      continue;
    }
    if (isEmpty(v)) continue;
    if (f.type === "email" && !EMAIL_RE.test(String(v).trim())) errors[f.id] = "Enter a valid email address.";
    if (f.type === "phone") {
      const digits = String(v).replace(/\D/g, "");
      if (digits.length < 7 || digits.length > 15 || /[^\d\s()+.-]/.test(String(v))) errors[f.id] = "Enter a valid phone number.";
    }
    if (f.type === "number") {
      const n = Number(v);
      if (!Number.isFinite(n)) errors[f.id] = "Enter a number.";
      else if (f.min !== undefined && f.min !== "" && n < Number(f.min)) errors[f.id] = `Enter ${f.min} or more.`;
      else if (f.max !== undefined && f.max !== "" && n > Number(f.max)) errors[f.id] = `Enter ${f.max} or less.`;
    }
  }
  return errors;
}

/** Every field before `fieldId` in form order: the only fields a condition may depend on. */
export function fieldsBefore(form, fieldId) {
  const out = [];
  for (const s of form?.steps || []) {
    for (const f of s.fields || []) {
      if (f.id === fieldId) return out;
      if (f.type !== "hidden") out.push(f);
    }
  }
  return out;
}

export function fieldsBeforeStep(form, stepId) {
  const out = [];
  for (const s of form?.steps || []) {
    if (s.id === stepId) return out;
    for (const f of s.fields || []) if (f.type !== "hidden") out.push(f);
  }
  return out;
}

export function allFields(form) {
  return (form?.steps || []).flatMap((s) => s.fields || []);
}

export function formatAnswer(v) {
  if (Array.isArray(v)) return v.join(", ");
  if (v === true) return "Yes";
  if (v === false) return "No";
  return v === undefined || v === null ? "" : String(v);
}

/** RFC 4180 CSV with a BOM so Excel opens UTF-8 correctly. Cells that start with = + - @ are neutralised. */
export function toCsv(rows) {
  const cell = (v) => {
    let s = v === undefined || v === null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

/** Header + rows for a form's submissions: one column per field (current and removed), then meta. */
export function submissionsToRows(form, submissions) {
  const cols = [];
  const seen = new Set();
  for (const f of allFields(form)) {
    if (!seen.has(f.id)) { seen.add(f.id); cols.push({ id: f.id, label: f.label || f.id }); }
  }
  for (const s of submissions) {
    for (const a of s.answers_labelled || []) {
      if (!seen.has(a.field_id)) { seen.add(a.field_id); cols.push({ id: a.field_id, label: a.label || a.field_id }); }
    }
  }
  const header = ["Submitted At", ...cols.map((c) => c.label), ...UTM_KEYS, "Page URL", "Contact ID"];
  const body = submissions.map((s) => [
    s.created_at || "",
    ...cols.map((c) => formatAnswer(s.answers?.[c.id])),
    ...UTM_KEYS.map((k) => s.utm?.[k] || ""),
    s.page?.url || "",
    s.contact_id || "",
  ]);
  return [header, ...body];
}

export function embedSnippet({ origin, accountId, formId }) {
  const src = `${origin}/f/${accountId}/${formId}?embed=1`;
  const frameId = `nirantar-form-${formId}`;
  return `<iframe id="${frameId}" src="${src}" title="Form" style="width:100%;border:0;overflow:hidden;min-height:420px" scrolling="no" loading="lazy"></iframe>
<script>
(function(){var f=document.getElementById("${frameId}");if(!f)return;
var q=window.location.search;if(q){try{var u=new URL(f.src);new URLSearchParams(q).forEach(function(v,k){if(!u.searchParams.has(k))u.searchParams.set(k,v)});u.searchParams.set("parent_url",window.location.href);f.src=u.toString()}catch(e){}}
window.addEventListener("message",function(e){if(e.origin!=="${origin}"||!e.data||e.data.type!=="nirantar-form-height"||e.data.formId!=="${formId}")return;f.style.height=e.data.height+"px";if(e.data.redirect&&String(e.data.redirect).indexOf("http")===0)window.location.href=e.data.redirect;});})();
</script>`;
}
