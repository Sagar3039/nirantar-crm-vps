/**
 * Facebook / Instagram lead ads, pure parts: an ES-module port of functions/src/leadAds/fields.js (question key ->
 * contact field mapping, test-lead detection, tags). Keep in step with that file.
 */
import { normalizePhoneWithDefault, hasOwnCountryCode } from "../lib/phoneDefault.js";

/**
 * A lead's phone: a "+" number in E.164; one without its country code is kept as typed (7-15 digits) and the contact
 * save gives it the SUB-ACCOUNT's calling code (repo/intake.js, lib/phoneDefault.js), never a blanket +91.
 */
function leadPhone(v) {
  const s = String(v ?? "").trim();
  if (hasOwnCountryCode(s)) return normalizePhoneWithDefault(s, "");
  const n = s.replace(/\D/g, "").length;
  return n >= 7 && n <= 15 && /^[\d\s().-]+$/.test(s) ? s : "";
}

const STANDARD_TARGETS = ["first_name", "last_name", "full_name", "email", "phone", "company", "job_title", "address", "city", "state", "postal_code", "country", "date_of_birth", "website"];
const BY_TYPE = { FULL_NAME: "full_name", FIRST_NAME: "first_name", LAST_NAME: "last_name", EMAIL: "email", WORK_EMAIL: "email", PHONE: "phone", WORK_PHONE_NUMBER: "phone", CITY: "city", STATE: "state", PROVINCE: "state", COUNTRY: "country", ZIP: "postal_code", POST_CODE: "postal_code", STREET_ADDRESS: "address", DOB: "date_of_birth", COMPANY_NAME: "company", JOB_TITLE: "job_title" };
const BY_KEY = { full_name: "full_name", first_name: "first_name", last_name: "last_name", email: "email", work_email: "email", phone_number: "phone", phone: "phone", work_phone_number: "phone", city: "city", state: "state", province: "state", country: "country", zip_code: "postal_code", zip: "postal_code", post_code: "postal_code", postal_code: "postal_code", street_address: "address", date_of_birth: "date_of_birth", dob: "date_of_birth", company_name: "company", job_title: "job_title" };
const MAX_FIELDS = 100;
const MAX_VALUES = 20;
const MAX_VALUE_LEN = 2000;
const EMAIL_RE = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]{2,}$/;
const TEST_RE = /^<test lead: dummy data for [^>]*>$/i;
const CUSTOM_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const str = (v, max = MAX_VALUE_LEN) => (v === undefined || v === null ? "" : String(v)).trim().slice(0, max);
const isTestValue = (v) => TEST_RE.test(String(v || "").trim());

export function isValidTarget(t) {
  if (t === "" || t === "tag") return true;
  if (STANDARD_TARGETS.includes(t)) return true;
  return typeof t === "string" && t.startsWith("custom:") && CUSTOM_ID_RE.test(t.slice(7));
}
function defaultTarget(q) {
  const type = String(q?.type || "").toUpperCase();
  if (BY_TYPE[type]) return BY_TYPE[type];
  return BY_KEY[String(q?.key || "").toLowerCase()] || "";
}
const targetFor = (key, mapping, q) => (mapping && Object.prototype.hasOwnProperty.call(mapping, key) && isValidTarget(mapping[key]) ? mapping[key] : defaultTarget(q || { key }));

export function humanize(key) {
  const s = String(key || "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "Answer";
}

export function parseFieldData(fieldData) {
  const out = [];
  for (const f of Array.isArray(fieldData) ? fieldData.slice(0, MAX_FIELDS) : []) {
    const key = str(f?.name, 200);
    if (!key) continue;
    const raw = Array.isArray(f.values) ? f.values : f.values === undefined || f.values === null ? [] : [f.values];
    out.push({ key, values: raw.slice(0, MAX_VALUES).map((v) => str(typeof v === "object" ? JSON.stringify(v) : v)).filter(Boolean) });
  }
  return out;
}

export function normalizeQuestions(questions) {
  const out = [];
  const seen = new Set();
  for (const q of Array.isArray(questions) ? questions.slice(0, MAX_FIELDS) : []) {
    const key = str(q?.key, 200);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label: str(q.label, 300) || humanize(key), type: str(q.type, 60).toUpperCase() || "CUSTOM", options: Array.isArray(q.options) ? q.options.slice(0, 50).map((o) => str(o?.value ?? o?.key ?? o, 200)).filter(Boolean) : [] });
  }
  return out;
}

export function isoDate(value) {
  const s = str(value, 40);
  let y; let m; let d;
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (hit) [, y, m, d] = hit;
  else if ((hit = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) [, m, d, y] = hit;
  else return "";
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (Number.isNaN(date.getTime()) || date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) return "";
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function mergeLeadTags(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const t of Array.isArray(list) ? list : []) {
      const s = typeof t === "string" ? str(t, 60).replace(/[\r\n\t]+/g, " ") : "";
      if (!s || seen.has(s.toLowerCase())) continue;
      seen.add(s.toLowerCase());
      out.push(s);
    }
  }
  return out.slice(0, 100);
}

/** -> { fields, email, emailRaw, phone, phoneRaw, custom, tags, isTest, answers, labelled } (see the Firebase file) */
export function leadContactPatch(rows, { mapping = {}, questions = [], customFieldIds = new Set() } = {}) {
  const byKey = new Map((Array.isArray(questions) ? questions : []).map((q) => [q.key, q]));
  const fields = {};
  const custom = {};
  const tags = [];
  const answers = {};
  const labelled = [];
  let email = ""; let emailRaw = ""; let phone = ""; let phoneRaw = ""; let fullName = "";
  let isTest = false;
  for (const row of Array.isArray(rows) ? rows : []) {
    const q = byKey.get(row.key) || { key: row.key };
    const values = row.values || [];
    const joined = values.join(", ").slice(0, MAX_VALUE_LEN);
    answers[row.key] = joined;
    labelled.push({ key: row.key, label: q.label || humanize(row.key), value: joined });
    const testValue = values.some(isTestValue);
    if (testValue) isTest = true;
    const target = targetFor(row.key, mapping, q);
    if (!target || !values.length) continue;
    if (target === "tag") { for (const v of values) if (!isTestValue(v)) tags.push(v); continue; }
    if (target.startsWith("custom:")) {
      const id = target.slice(7);
      if (customFieldIds.has(id) && !testValue && !(id in custom)) custom[id] = joined;
      continue;
    }
    if (testValue) {
      if ((target === "full_name" || target === "first_name") && !fullName && !fields.first_name) fullName = "Test lead";
      continue;
    }
    const first = values[0];
    switch (target) {
      case "email":
        if (!email) { const e = str(first, 320).toLowerCase(); email = EMAIL_RE.test(e) ? e : ""; if (email) emailRaw = str(first, 320); }
        break;
      case "phone":
        if (!phone) { phone = leadPhone(first) || ""; if (phone) phoneRaw = str(first, 40); }
        break;
      case "full_name":
        if (!fullName) fullName = str(first, 200);
        break;
      case "date_of_birth": { const dd = isoDate(first); if (dd && !fields.date_of_birth) fields.date_of_birth = dd; break; }
      case "website":
        if (!fields.website) fields.website = str(first, 500);
        break;
      default:
        if (!fields[target]) fields[target] = str(first, target === "address" ? 500 : 200);
    }
  }
  if (fullName) {
    const parts = str(fullName, 200).split(/\s+/).filter(Boolean);
    if (!fields.first_name && parts[0]) fields.first_name = parts[0].slice(0, 100);
    if (!fields.last_name && parts.length > 1) fields.last_name = parts.slice(1).join(" ").slice(0, 100);
  }
  return { fields, email, emailRaw, phone, phoneRaw, custom, tags: mergeLeadTags(tags), isTest, answers, labelled };
}

export const customIdsIn = (mapping) => [...new Set(Object.values(mapping || {}).filter((t) => typeof t === "string" && t.startsWith("custom:")).map((t) => t.slice(7)).filter((id) => CUSTOM_ID_RE.test(id)))];
export const platformOf = (lead) => (["ig", "instagram"].includes(String(lead?.platform || "").toLowerCase()) ? "instagram" : "facebook");
