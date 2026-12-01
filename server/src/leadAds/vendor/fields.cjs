/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/leadAds/fields.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Facebook & Instagram Lead Ads: the pure parts (no Firestore, no network), shared by the webhook, the import and the
 * callable that saves a form's field mapping.
 *
 *   A lead (Graph API /{leadgen_id} or /{form_id}/leads) carries field_data: [{ name, values: [..] }]. `name` is the
 *   question's key: Meta's standard keys for the pre-filled questions ("full_name", "email", "phone_number", "city", ...)
 *   or the advertiser's own key for custom questions. The form (/{form_id}?fields=questions) lists the same keys with a
 *   label and a type (FULL_NAME, EMAIL, PHONE, CUSTOM, ...).
 *
 *   A form's mapping is { [question key]: target }:
 *     standard contact field   "first_name" | "last_name" | "full_name" (split) | "email" | "phone" | "company" |
 *                              "job_title" | "address" | "city" | "state" | "postal_code" | "country" |
 *                              "date_of_birth" | "website"
 *     "custom:<CustomField id>" a contact custom field of the sub-account
 *     "tag"                    each answer becomes a tag on the contact
 *     ""                       not saved to a field (the answer is still in the contact's activity)
 *   A key missing from the mapping uses defaultTarget() (standard questions map themselves; custom ones are not saved).
 *
 * Leads sent by Meta's Lead Ads Testing Tool carry "<test lead: dummy data for full_name>"-style values: they are
 * processed like any lead (so the whole path is tested) but placeholder values are not written to contact fields, and
 * the lead is flagged is_test.
 */

const STANDARD_TARGETS = Object.freeze([
  "first_name", "last_name", "full_name", "email", "phone", "company", "job_title", "address", "city", "state",
  "postal_code", "country", "date_of_birth", "website",
]);

/** Meta question type -> default target. */
const BY_TYPE = Object.freeze({
  FULL_NAME: "full_name",
  FIRST_NAME: "first_name",
  LAST_NAME: "last_name",
  EMAIL: "email",
  WORK_EMAIL: "email",
  PHONE: "phone",
  WORK_PHONE_NUMBER: "phone",
  CITY: "city",
  STATE: "state",
  PROVINCE: "state",
  COUNTRY: "country",
  ZIP: "postal_code",
  POST_CODE: "postal_code",
  STREET_ADDRESS: "address",
  DOB: "date_of_birth",
  COMPANY_NAME: "company",
  JOB_TITLE: "job_title",
});

/** field_data name (standard question key) -> default target, for leads whose form questions we don't have. */
const BY_KEY = Object.freeze({
  full_name: "full_name",
  first_name: "first_name",
  last_name: "last_name",
  email: "email",
  work_email: "email",
  phone_number: "phone",
  phone: "phone",
  work_phone_number: "phone",
  city: "city",
  state: "state",
  province: "state",
  country: "country",
  zip_code: "postal_code",
  zip: "postal_code",
  post_code: "postal_code",
  postal_code: "postal_code",
  street_address: "address",
  date_of_birth: "date_of_birth",
  dob: "date_of_birth",
  company_name: "company",
  job_title: "job_title",
});

const MAX_FIELDS = 100;
const MAX_VALUES = 20;
const MAX_VALUE_LEN = 2000;
const MAX_TAG_LEN = 60;
const EMAIL_RE = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]{2,}$/;
const TEST_RE = /^<test lead: dummy data for [^>]*>$/i;
const CUSTOM_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const str = (v, max = MAX_VALUE_LEN) => (v === undefined || v === null ? "" : String(v)).trim().slice(0, max);
const isTestValue = (v) => TEST_RE.test(String(v || "").trim());

/** Is `t` a target a mapping may store? */
function isValidTarget(t) {
  if (t === "" || t === "tag") return true;
  if (STANDARD_TARGETS.includes(t)) return true;
  return typeof t === "string" && t.startsWith("custom:") && CUSTOM_ID_RE.test(t.slice(7));
}

/** The target a question maps to when the form's mapping says nothing about it. */
function defaultTarget(question) {
  const type = String(question?.type || "").toUpperCase();
  if (BY_TYPE[type]) return BY_TYPE[type];
  const key = String(question?.key || question?.name || "").toLowerCase();
  return BY_KEY[key] || "";
}

/** mapping[key] when the form's mapping has a valid entry for it, else the default. */
function targetFor(key, mapping, question) {
  if (mapping && typeof mapping === "object" && Object.prototype.hasOwnProperty.call(mapping, key) && isValidTarget(mapping[key])) return mapping[key];
  return defaultTarget(question || { key });
}

/** field_data -> [{ key, values }] (strings, trimmed, capped). Entries without a key are dropped. */
function parseFieldData(fieldData) {
  const out = [];
  for (const f of Array.isArray(fieldData) ? fieldData.slice(0, MAX_FIELDS) : []) {
    const key = str(f?.name, 200);
    if (!key) continue;
    const raw = Array.isArray(f.values) ? f.values : f.values === undefined || f.values === null ? [] : [f.values];
    const values = raw.slice(0, MAX_VALUES).map((v) => str(typeof v === "object" ? JSON.stringify(v) : v)).filter(Boolean);
    out.push({ key, values });
  }
  return out;
}

/** A form's questions (Graph `questions`) -> [{ key, label, type, options }] (only what the mapping UI and labels need). */
function normalizeQuestions(questions) {
  const out = [];
  const seen = new Set();
  for (const q of Array.isArray(questions) ? questions.slice(0, MAX_FIELDS) : []) {
    const key = str(q?.key, 200);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      label: str(q.label, 300) || humanize(key),
      type: str(q.type, 60).toUpperCase() || "CUSTOM",
      options: Array.isArray(q.options) ? q.options.slice(0, 50).map((o) => str(o?.value ?? o?.key ?? o, 200)).filter(Boolean) : [],
    });
  }
  return out;
}

/** "what_is_your_budget?" -> "What is your budget?" */
function humanize(key) {
  const s = String(key || "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "Answer";
}

/** "MM/DD/YYYY" (Meta's date-of-birth answer) or "YYYY-MM-DD" -> "YYYY-MM-DD"; "" when it isn't a real date. */
function isoDate(value) {
  const s = str(value, 40);
  let y;
  let m;
  let d;
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (hit) [, y, m, d] = hit;
  else if ((hit = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) [, m, d, y] = hit;
  else return "";
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (Number.isNaN(date.getTime()) || date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) return "";
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function normalizeEmail(value) {
  const s = str(value, 320).toLowerCase();
  return EMAIL_RE.test(s) ? s : "";
}

function cleanTag(v) {
  return str(v, MAX_TAG_LEN).replace(/[\r\n\t]+/g, " ");
}

function mergeTags(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const t of Array.isArray(list) ? list : []) {
      const s = typeof t === "string" ? cleanTag(t) : "";
      if (!s || seen.has(s.toLowerCase())) continue;
      seen.add(s.toLowerCase());
      out.push(s);
    }
  }
  return out.slice(0, 100);
}

/** The contact's tags as they are, plus the new ones it doesn't have yet (case-insensitive). */
function addTags(existing, add) {
  const have = Array.isArray(existing) ? existing.filter((t) => typeof t === "string" && t.trim()) : [];
  const seen = new Set(have.map((t) => t.trim().toLowerCase()));
  const out = [...have];
  for (const t of mergeTags(add)) {
    if (seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

function splitName(full) {
  const parts = str(full, 200).split(/\s+/).filter(Boolean);
  if (!parts.length) return { first_name: "", last_name: "" };
  return { first_name: parts[0].slice(0, 100), last_name: parts.slice(1).join(" ").slice(0, 100) };
}

/**
 * Lead answers -> what to write on the contact.
 *   rows            parseFieldData(lead.field_data)
 *   mapping         the form's saved mapping ({} = defaults)
 *   questions       normalizeQuestions(form.questions) (labels / types; optional)
 *   customFieldIds  Set of CustomField ids of this sub-account; "custom:<id>" targets outside it are ignored
 *   normalizePhone  (raw) => E.164 or null
 * Returns { fields, email, emailRaw, phone, phoneRaw, custom, tags, isTest, answers, labelled }:
 *   fields   standard fields (first_name, last_name, company, city, ...), never email / phone
 *   emailRaw, phoneRaw  the email / phone answer as typed (to find contacts that stored it that way)
 *   custom   { [customFieldId]: value }
 *   tags     answers mapped to "tag"
 *   answers  { key: "value" | "v1, v2" } (every answer, for the workflow trigger)
 *   labelled [{ key, label, value }] (every answer, for the activity)
 */
function contactPatch(rows, { mapping = {}, questions = [], customFieldIds = new Set(), normalizePhone = defaultNormalizePhone } = {}) {
  const byKey = new Map((Array.isArray(questions) ? questions : []).map((q) => [q.key, q]));
  const fields = {};
  const custom = {};
  const tags = [];
  const answers = {};
  const labelled = [];
  let email = "";
  let emailRaw = "";
  let phone = "";
  let phoneRaw = "";
  let fullName = "";
  let isTest = false;

  for (const row of Array.isArray(rows) ? rows : []) {
    const question = byKey.get(row.key) || { key: row.key };
    const values = row.values || [];
    const joined = values.join(", ").slice(0, MAX_VALUE_LEN);
    answers[row.key] = joined;
    labelled.push({ key: row.key, label: question.label || humanize(row.key), value: joined });
    const testValue = values.some(isTestValue);
    if (testValue) isTest = true;
    const target = targetFor(row.key, mapping, question);
    if (!target || !values.length) continue;

    if (target === "tag") {
      for (const v of values) if (!isTestValue(v)) tags.push(v);
      continue;
    }
    if (target.startsWith("custom:")) {
      const id = target.slice(7);
      if (customFieldIds.has(id) && !testValue && !(id in custom)) custom[id] = joined;
      continue;
    }
    if (testValue) {
      // Testing Tool placeholders: a name still makes the contact recognisable; nothing else is worth saving.
      if ((target === "full_name" || target === "first_name") && !fullName && !fields.first_name) fullName = "Test lead";
      continue;
    }
    const first = values[0];
    switch (target) {
      case "email":
        if (!email) {
          email = normalizeEmail(first);
          if (email) emailRaw = str(first, 320);
        }
        break;
      case "phone":
        if (!phone) {
          phone = normalizePhone(first) || "";
          if (phone) phoneRaw = str(first, 40);
        }
        break;
      case "full_name":
        if (!fullName) fullName = str(first, 200);
        break;
      case "date_of_birth": {
        const d = isoDate(first);
        if (d && !fields.date_of_birth) fields.date_of_birth = d;
        break;
      }
      case "website":
        if (!fields.website) fields.website = str(first, 500);
        break;
      default:
        if (!fields[target]) fields[target] = str(first, target === "address" ? 500 : 200);
    }
  }
  if (fullName) {
    const split = splitName(fullName);
    if (!fields.first_name && split.first_name) fields.first_name = split.first_name;
    if (!fields.last_name && split.last_name) fields.last_name = split.last_name;
  }
  return { fields, email, emailRaw, phone, phoneRaw, custom, tags: mergeTags(tags), isTest, answers, labelled };
}

/** Same rules as lib/guard.normalizePhoneNumber (kept here so this module has no Firebase requires). */
function defaultNormalizePhone(raw, defaultCountryCode = "91") {
  if (!raw || typeof raw !== "string") return null;
  const clean = raw.trim();
  const digits = clean.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  if (clean.startsWith("+")) return `+${digits}`;
  const cc = String(defaultCountryCode || "91").replace(/\D/g, "");
  if (cc && digits.length > 10 && digits.startsWith(cc)) return `+${digits}`;
  return `+${cc}${digits}`;
}

/**
 * The stored form of a mapping sent by the browser: only known question keys (when `questions` is given) and valid
 * targets. `customFieldIds` limits "custom:<id>" to the sub-account's own custom fields.
 */
function cleanMapping(input, { questions = null, customFieldIds = null } = {}) {
  const out = {};
  const keys = Array.isArray(questions) && questions.length ? new Set(questions.map((q) => q.key)) : null;
  for (const [k, v] of Object.entries(input && typeof input === "object" ? input : {}).slice(0, MAX_FIELDS)) {
    const key = str(k, 200);
    if (!key || (keys && !keys.has(key))) continue;
    const target = typeof v === "string" ? v.trim() : "";
    if (!isValidTarget(target)) continue;
    if (target.startsWith("custom:") && customFieldIds && !customFieldIds.has(target.slice(7))) continue;
    out[key] = target;
  }
  return out;
}

/** "custom:<id>" ids a mapping uses. */
function customIdsIn(mapping) {
  return [...new Set(Object.values(mapping || {}).filter((t) => typeof t === "string" && t.startsWith("custom:")).map((t) => t.slice(7)).filter((id) => CUSTOM_ID_RE.test(id)))];
}

/** "fb" / "ig" (Graph `platform`) -> "facebook" | "instagram". */
function platformOf(lead) {
  const p = String(lead?.platform || "").toLowerCase();
  return p === "ig" || p === "instagram" ? "instagram" : "facebook";
}

/** Graph created_time ("2026-11-20T10:00:00+0000" or unix seconds) -> ISO, or null. */
function leadTimeIso(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  const ms = Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : Date.parse(String(value).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

/** The activity text: one "Label: answer" line per answer, then where the lead came from. */
function activityText(labelled, attribution = {}) {
  const lines = (labelled || []).map((r) => `${r.label}: ${r.value || "(no answer)"}`);
  const from = [
    attribution.form_name && `Form: ${attribution.form_name}`,
    attribution.page_name && `Page: ${attribution.page_name}`,
    attribution.campaign_name ? `Campaign: ${attribution.campaign_name}` : attribution.campaign_id ? `Campaign ID: ${attribution.campaign_id}` : null,
    attribution.adset_name && `Ad set: ${attribution.adset_name}`,
    attribution.ad_name ? `Ad: ${attribution.ad_name}` : attribution.ad_id ? `Ad ID: ${attribution.ad_id}` : null,
    attribution.is_organic ? "Organic (not from an ad)" : null,
  ].filter(Boolean);
  return [...lines, ...(from.length ? ["", from.join(" · ")] : [])].join("\n").slice(0, 4000);
}

module.exports = {
  STANDARD_TARGETS,
  isValidTarget,
  defaultTarget,
  targetFor,
  parseFieldData,
  normalizeQuestions,
  humanize,
  isoDate,
  normalizeEmail,
  isTestValue,
  mergeTags,
  addTags,
  splitName,
  contactPatch,
  defaultNormalizePhone,
  cleanMapping,
  customIdsIn,
  platformOf,
  leadTimeIso,
  activityText,
};
