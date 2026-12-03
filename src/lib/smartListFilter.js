/**
 * Smart list conditions for Contacts (pure, no Firebase).
 *
 * A saved SmartList stores `filters`:
 *   { match: "all" | "any", groups: [ { match: "all" | "any", conditions: [ { field, operator, value } ] } ] }
 * Groups are combined with the top-level `match`; conditions inside a group with the group's `match`.
 * Fields: any standard contact field, `custom.<customFieldId>`, `tags`, `created`, `last_activity` (the server-kept
 * Contact.last_activity_at only: messages and calls, empty for a contact never contacted; lastActivity.js).
 * Older lists (status / tag / source / hasPhone / hasEmail / contact_ids) still work: see legacyToFilters.
 * `assigned_to` holds a team member's uid (older contacts: an email or name). Pass the team list
 * (listAssignees) to buildFieldCatalog so a condition typed as a name / email / uid matches all three forms.
 */

import { resolveAssignee } from "./assignees.js";
import { lastActivityOf } from "./lastActivity.js";

/**
 * Standard fields, in the filter drawer's sections (GoHighLevel: Contact information, DND, Contact activity).
 * The keys are the server's (server/src/lib/contactFilterSql.js FIELDS: tests/contact-filters.test.js keeps them in
 * step). `type` picks the operators (OPERATORS) and the value editor.
 */
export const FIELD_SECTIONS = ["Contact information", "DND", "Contact activity"];
const INFO = "Contact information";
const ACT = "Contact activity";
export const STANDARD_FIELDS = [
  { key: "first_name", label: "First Name", type: "text", section: INFO },
  { key: "last_name", label: "Last Name", type: "text", section: INFO },
  { key: "full_name", label: "Full Name", type: "text", section: INFO },
  { key: "email", label: "Email", type: "text", section: INFO },
  { key: "phone", label: "Phone", type: "text", section: INFO },
  { key: "company", label: "Business Name", type: "text", section: INFO },
  { key: "job_title", label: "Job Title", type: "text", section: INFO },
  { key: "status", label: "Contact Type", type: "select", options: ["lead", "prospect", "customer", "churned", "unqualified"], section: INFO },
  { key: "source", label: "Contact Source", type: "text", section: INFO },
  { key: "created_source", label: "Source Type", type: "text", section: INFO },
  { key: "assigned_to", label: "Owner", type: "text", assignee: true, section: INFO },
  { key: "address", label: "Street Address", type: "text", section: INFO },
  { key: "city", label: "City", type: "text", section: INFO },
  { key: "state", label: "State", type: "text", section: INFO },
  { key: "postal_code", label: "Postal Zip Code", type: "text", section: INFO },
  { key: "country", label: "Country", type: "text", section: INFO },
  { key: "website", label: "Website", type: "text", section: INFO },
  { key: "timezone", label: "Timezone", type: "text", section: INFO },
  { key: "date_of_birth", label: "Date of Birth", type: "date", section: INFO },
  { key: "lead_score", label: "Lead Score", type: "number", section: INFO },
  { key: "tags", label: "Tag", type: "tags", section: INFO },
  { key: "created", label: "Created", type: "date", section: INFO },
  { key: "created_by", label: "Created By", type: "text", section: INFO },
  { key: "updated_by", label: "Last Updated By", type: "text", section: INFO },
  { key: "dnd", label: "DND All", type: "boolean", section: "DND" },
  { key: "dnd_sms", label: "SMS DND", type: "boolean", section: "DND" },
  { key: "dnd_email", label: "Email DND", type: "boolean", section: "DND" },
  { key: "dnd_calls", label: "Calls & Voicemails DND", type: "boolean", section: "DND" },
  { key: "dnd_whatsapp", label: "WhatsApp DND", type: "boolean", section: "DND" },
  { key: "import_list", label: "Import", type: "multi", section: ACT },
  { key: "last_activity", label: "Last Activity", type: "date", section: ACT },
  { key: "last_activity_type", label: "Last Activity Type", type: "text", section: ACT },
  { key: "updated", label: "Updated", type: "date", section: ACT },
];

const DATE_PRESETS = [
  { key: "today", label: "is today", noValue: true },
  { key: "yesterday", label: "is yesterday", noValue: true },
  { key: "tomorrow", label: "is tomorrow", noValue: true },
  { key: "this_week", label: "is this week", noValue: true },
  { key: "last_week", label: "is last week", noValue: true },
  { key: "this_month", label: "is this month", noValue: true },
  { key: "last_month", label: "is last month", noValue: true },
  { key: "this_quarter", label: "is this quarter", noValue: true },
  { key: "this_year", label: "is this year", noValue: true },
  { key: "last_year", label: "is last year", noValue: true },
];

/** Operators per type. The first ones keep the keys older saved lists use; the server knows every key. */
export const OPERATORS = {
  text: [
    { key: "is", label: "is" },
    { key: "is_not", label: "is not" },
    { key: "contains", label: "contains" },
    { key: "not_contains", label: "does not contain" },
    { key: "starts_with", label: "starts with" },
    { key: "is_empty", label: "is empty", noValue: true },
    { key: "is_not_empty", label: "is not empty", noValue: true },
    { key: "ends_with", label: "ends with" },
    { key: "is_any_of", label: "is any of", list: true },
    { key: "is_none_of", label: "is none of", list: true },
  ],
  select: [
    { key: "is", label: "is" },
    { key: "is_not", label: "is not" },
    { key: "is_empty", label: "is empty", noValue: true },
    { key: "is_not_empty", label: "is not empty", noValue: true },
    { key: "is_any_of", label: "is any of", list: true },
    { key: "is_none_of", label: "is none of", list: true },
  ],
  multi: [
    { key: "has_any", label: "has any of", list: true },
    { key: "has_all", label: "has all of", list: true },
    { key: "has_none", label: "has none of", list: true },
    { key: "is_empty", label: "is empty", noValue: true },
    { key: "is_not_empty", label: "is not empty", noValue: true },
  ],
  number: [
    { key: "eq", label: "equals" },
    { key: "gt", label: "greater than" },
    { key: "lt", label: "less than" },
    { key: "is_empty", label: "is empty", noValue: true },
    { key: "is_not_empty", label: "is not empty", noValue: true },
    { key: "neq", label: "does not equal" },
    { key: "gte", label: "greater than or equal to" },
    { key: "lte", label: "less than or equal to" },
    { key: "between", label: "is between", range: true },
  ],
  tags: [
    { key: "has_any", label: "has any of" },
    { key: "has_all", label: "has all of" },
    { key: "has_none", label: "has none of" },
    { key: "is_empty", label: "has no tags", noValue: true },
    { key: "is_not_empty", label: "has any tag", noValue: true },
  ],
  date: [
    { key: "before", label: "is before" },
    { key: "after", label: "is after" },
    { key: "within_last", label: "within the last (days)", days: true, chip: "within the last {n} days" },
    { key: "more_than_days_ago", label: "more than N days ago", days: true, chip: "more than {n} days ago" },
    { key: "is_empty", label: "is empty", noValue: true },
    { key: "is_not_empty", label: "is not empty", noValue: true },
    { key: "is", label: "is on" },
    { key: "is_not", label: "is not on" },
    { key: "between", label: "is between", range: true },
    { key: "within_next", label: "within the next (days)", days: true, chip: "within the next {n} days" },
    ...DATE_PRESETS,
  ],
  boolean: [
    { key: "is_true", label: "is enabled", noValue: true },
    { key: "is_false", label: "is disabled", noValue: true },
  ],
  presence: [
    { key: "is_not_empty", label: "has a value", noValue: true },
    { key: "is_empty", label: "is empty", noValue: true },
  ],
};

/**
 * The filter type of a custom field (same rules as the server's customFieldFilterType):
 * text | select | multi | number | date | boolean | presence (file upload, signature).
 */
export function customFieldFilterType(cf = {}) {
  const t = String(cf.field_type || cf.type || cf.data_type || "text").trim().toLowerCase();
  const hasOptions = Array.isArray(cf.options) && cf.options.length > 0;
  if (/file|signature|upload/.test(t)) return "presence";
  if (t.includes("date") || t === "time") return "date";
  if (/number|numeric|numerical|monetary|monetory|currency|decimal|integer|float/.test(t)) return "number";
  if (/multi|checkbox_group|multiple/.test(t)) return "multi";
  if (t === "checkbox" || t === "checkboxes") return hasOptions ? "multi" : "boolean";
  if (/dropdown|select|radio|single_options|picklist|option/.test(t)) return "select";
  return "text";
}

const optionText = (o) => (o && typeof o === "object" ? String(o.value ?? o.label ?? o.name ?? "") : String(o ?? ""));

const DAY = 86400000;

/**
 * Field catalogue: standard fields plus the sub-account's contact custom fields.
 * `members` (the team list: [{ id, name, email }]) lets `assigned_to` conditions resolve owners.
 */
export function buildFieldCatalog(customFields = [], { members = [] } = {}) {
  const custom = (customFields || []).map((cf) => {
    const type = customFieldFilterType(cf);
    const options = Array.isArray(cf.options) ? cf.options.map(optionText).filter(Boolean) : [];
    return {
      key: `custom.${cf.id}`, label: cf.field_name || cf.name || cf.label || "Custom field", type, custom: true, altKey: cf.field_name || null,
      ...(options.length ? { options } : {}), section: String(cf.folder || "").trim() || "Custom fields",
    };
  });
  const team = Array.isArray(members) ? members : [];
  const standard = STANDARD_FIELDS.map((f) => (f.assignee ? { ...f, members: team } : f));
  return [...standard, ...custom];
}

/** The catalogue in drawer sections: [{ section, fields }], standard sections first, then custom field folders. */
export function catalogSections(catalog, query = "") {
  const q = String(query || "").trim().toLowerCase();
  const out = new Map(FIELD_SECTIONS.map((s) => [s, []]));
  for (const f of catalog) {
    if (q && !f.label.toLowerCase().includes(q) && !String(f.section || "").toLowerCase().includes(q)) continue;
    const s = f.section || (f.custom ? "Custom fields" : INFO);
    if (!out.has(s)) out.set(s, []);
    out.get(s).push(f);
  }
  return [...out.entries()].filter(([, fields]) => fields.length)
    .map(([section, fields]) => ({ section, fields: [...fields].sort((a, b) => a.label.localeCompare(b.label)) }));
}

export function fieldDef(catalog, key) {
  return catalog.find((f) => f.key === key) || { key, label: key, type: "text" };
}

export const operatorsFor = (type) => OPERATORS[type] || OPERATORS.text;

export function emptyCondition(catalog = STANDARD_FIELDS) {
  const f = catalog[0] || STANDARD_FIELDS[0];
  return { field: f.key, operator: operatorsFor(f.type)[0].key, value: "" };
}

export const emptyFilters = () => ({ match: "all", groups: [{ match: "all", conditions: [] }] });

const toTime = (v) => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "object" && typeof v.toDate === "function") return v.toDate().getTime();
  if (typeof v === "object" && typeof v.seconds === "number") return v.seconds * 1000;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
};

/** Raw value of a field on a contact. */
export function contactValue(contact, key, catalog = STANDARD_FIELDS) {
  const c = contact || {};
  if (key === "full_name") return `${c.first_name || ""} ${c.last_name || ""}`.trim();
  if (key === "created") return c.created_date || c.created_at || c.createdAt || null;
  if (key === "last_activity") return lastActivityOf(c);
  if (key === "tags") return Array.isArray(c.tags) ? c.tags : [];
  // The scoring backend writes `score`; older / manual records use `lead_score`.
  if (key === "lead_score") return c.lead_score ?? c.score;
  if (key === "updated") return c.updated_at || c.updated_date || null;
  if (key === "import_list") return Array.isArray(c.import_lists) ? c.import_lists : [];
  if (key === "postal_code") return c.postal_code ?? c.zip;
  if (key === "dnd" || key.startsWith("dnd_")) {
    const d = { ...(c.dnd && typeof c.dnd === "object" ? c.dnd : {}), ...(c.dnd_settings && typeof c.dnd_settings === "object" ? c.dnd_settings : {}) };
    if (key === "dnd") return c.dnd === true || d.all === true || d.all === "true";
    const v = d[key.slice(4)];
    return v === true || v === "true";
  }
  if (key.startsWith("custom.")) {
    const id = key.slice(7);
    const cf = c.custom_fields || {};
    if (cf[id] !== undefined) return cf[id];
    const def = catalog.find((f) => f.key === key);
    return def?.altKey ? cf[def.altKey] : undefined;
  }
  return c[key];
}

const isBlank = (v) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0);
const asList = (v) => (Array.isArray(v) ? v : String(v || "").split(",")).map((s) => String(s).trim().toLowerCase()).filter(Boolean);

const lower = (v) => String(v ?? "").trim().toLowerCase();

/** Text forms an owner value can be matched by: the stored value plus the resolved member's uid, email and names. */
function assigneeForms(value, members) {
  const forms = new Set([lower(value)]);
  const m = resolveAssignee(value, members);
  if (m) [m.id, m.uid, m.email, m.name, m.full_name, m.display_name].forEach((v) => { if (v) forms.add(lower(v)); });
  forms.delete("");
  return forms;
}

/** `assigned_to` text operators, resolved through the team so uid / email / name records all match. */
function evaluateAssignee(raw, cond, members) {
  const want = lower(cond.value);
  const have = assigneeForms(raw, members);
  const target = resolveAssignee(cond.value, members);
  const owner = resolveAssignee(raw, members);
  const sameMember = Boolean(target && owner && (target === owner || ((target.id || target.uid) && (target.id || target.uid) === (owner.id || owner.uid))));
  const same = sameMember || have.has(want);
  const op = cond.operator;
  if (op === "is") return same;
  if (op === "is_not") return !same;
  if (op === "contains") return [...have].some((f) => f.includes(want));
  if (op === "not_contains") return ![...have].some((f) => f.includes(want));
  if (op === "starts_with") return [...have].some((f) => f.startsWith(want));
  return true;
}

/** Does one condition hold for the contact? Incomplete conditions (no value where one is needed) pass. */
export function evaluateCondition(contact, cond, catalog = STANDARD_FIELDS, now = Date.now()) {
  if (!cond || !cond.field || !cond.operator) return true;
  const def = fieldDef(catalog, cond.field);
  const raw = contactValue(contact, cond.field, catalog);
  const op = cond.operator;
  if (op === "is_empty") return isBlank(raw);
  if (op === "is_not_empty") return !isBlank(raw);
  const needsValue = !(operatorsFor(def.type).find((o) => o.key === op)?.noValue);
  if (needsValue && isBlank(cond.value)) return true;

  if (def.type === "boolean") {
    const yes = raw === true || ["true", "yes", "1", "on", "checked"].includes(lower(raw));
    if (op === "is_true") return yes;
    if (op === "is_false") return !yes;
    return true;
  }
  if (def.type === "tags" || def.type === "multi") {
    const have = new Set(asList(raw));
    const want = asList(cond.value);
    if (op === "has_any") return want.some((t) => have.has(t));
    if (op === "has_all") return want.every((t) => have.has(t));
    if (op === "has_none") return !want.some((t) => have.has(t));
    return true;
  }
  if (def.type === "date") return evaluateDate(raw, op, cond.value, now);
  if (def.type === "number") {
    const a = toNumber(raw);
    if (op === "neq") { const b = toNumber(cond.value); return b === null || a !== b; }
    if (op === "between") {
      const [lo, hi] = rangeOf(cond.value).map(toNumber);
      if (a === null) return false;
      if (lo === null && hi === null) return true;
      const [x, y] = lo !== null && hi !== null && lo > hi ? [hi, lo] : [lo, hi];
      return (x === null || a >= x) && (y === null || a <= y);
    }
    const b = toNumber(cond.value);
    if (a === null || b === null) return false;
    if (op === "eq") return a === b;
    if (op === "gt") return a > b;
    if (op === "lt") return a < b;
    if (op === "gte") return a >= b;
    if (op === "lte") return a <= b;
    return true;
  }
  if (def.assignee || cond.field === "assigned_to") return evaluateAssignee(raw, cond, def.members || []);
  // A stored list (a multi-select kept in a dropdown field) matches when one of its items does.
  const parts = Array.isArray(raw) ? raw.map(lower) : [lower(raw && typeof raw === "object" ? Object.values(raw).join(", ") : raw)];
  const a = parts.join(", ");
  if (op === "is_any_of" || op === "is_none_of") {
    const want = asList(cond.value);
    const hit = parts.some((x) => want.includes(x));
    return op === "is_any_of" ? hit : !hit;
  }
  const b = String(cond.value ?? "").trim().toLowerCase();
  if (op === "is") return parts.includes(b);
  if (op === "is_not") return !parts.includes(b);
  if (cond.field === "phone" && /^[\d\s()+.-]+$/.test(b) && b.replace(/\D/g, "").length >= 3) {
    const d = a.replace(/\D/g, "");
    const want = b.replace(/\D/g, "");
    if (op === "contains") return d.includes(want);
    if (op === "not_contains") return !d.includes(want);
    if (op === "starts_with") return d.startsWith(want) || a.startsWith(b);
    if (op === "ends_with") return d.endsWith(want);
  }
  if (op === "contains") return a.includes(b);
  if (op === "not_contains") return !a.includes(b);
  if (op === "starts_with") return a.startsWith(b);
  if (op === "ends_with") return a.endsWith(b);
  return true;
}

const toNumber = (v) => {
  if (v === undefined || v === null || v === "" || typeof v === "boolean") return null;
  const n = Number(String(v).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
};
const rangeOf = (v) => (Array.isArray(v) ? [v[0], v[1]] : v && typeof v === "object" ? [v.from, v.to] : [v, null]);

/** "YYYY-MM-DD" of a time in the browser's time zone. */
const localDay = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const dayStart = (ymd) => new Date(`${ymd}T00:00:00`).getTime();
const addDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00`); d.setDate(d.getDate() + n); return localDay(d.getTime()); };

/** [start, end) local days of a calendar period around `now`. */
function periodOf(op, now) {
  const today = localDay(now);
  const d = new Date(`${today}T00:00:00`);
  const y = d.getFullYear();
  const m = d.getMonth();
  const ymd = (yy, mm, dd) => localDay(new Date(yy, mm, dd).getTime());
  const monday = addDays(today, -((d.getDay() + 6) % 7));
  switch (op) {
    case "today": return [today, addDays(today, 1)];
    case "yesterday": return [addDays(today, -1), today];
    case "tomorrow": return [addDays(today, 1), addDays(today, 2)];
    case "this_week": return [monday, addDays(monday, 7)];
    case "last_week": return [addDays(monday, -7), monday];
    case "this_month": return [ymd(y, m, 1), ymd(y, m + 1, 1)];
    case "last_month": return [ymd(y, m - 1, 1), ymd(y, m, 1)];
    case "this_quarter": { const q = m - (m % 3); return [ymd(y, q, 1), ymd(y, q + 3, 1)]; }
    case "this_year": return [ymd(y, 0, 1), ymd(y + 1, 0, 1)];
    case "last_year": return [ymd(y - 1, 0, 1), ymd(y, 0, 1)];
    default: return null;
  }
}

function evaluateDate(raw, op, value, now) {
  // A date-only value ("2026-03-01") is that day here, not midnight UTC.
  // Older operators read the value as before (the server's Firestore list model does the same: parity tests).
  const t0 = toTime(raw);
  // The newer ones read a date-only value ("2026-03-01") as that day here, not midnight UTC.
  const t = typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()) ? dayStart(raw.trim()) : t0;
  if (op === "within_last") { const n = Number(value); return t0 !== null && Number.isFinite(n) && t0 >= now - n * DAY && t0 <= now + DAY; }
  if (op === "more_than_days_ago") { const n = Number(value); return t0 !== null && Number.isFinite(n) && t0 < now - n * DAY; }
  if (op === "within_next") { const n = Number(value); const today = dayStart(localDay(now)); return t !== null && Number.isFinite(n) && t >= today && t < dayStart(addDays(localDay(now), n + 1)); }
  const period = periodOf(op, now);
  if (period) return t !== null && t >= dayStart(period[0]) && t < dayStart(period[1]);
  if (op === "between") {
    const [a, b] = rangeOf(value).map((v) => (v ? String(v).slice(0, 10) : null));
    if (t === null) return false;
    const [lo, hi] = a && b && a > b ? [b, a] : [a, b];
    return (!lo || t >= dayStart(lo)) && (!hi || t < dayStart(addDays(hi, 1)));
  }
  if (op === "is" || op === "is_not") {
    const d = String(value || "").slice(0, 10);
    const inDay = t !== null && t >= dayStart(d) && t < dayStart(addDays(d, 1));
    return op === "is" ? inDay : !inDay;
  }
  const ref = toTime(value);
  if (t0 === null || ref === null) return false;
  if (op === "before") return t0 < ref;
  // A plain date ("2026-03-01") means the whole day: "after" starts the next day.
  if (op === "after") return String(value).length <= 10 ? t0 >= ref + DAY : t0 > ref;
  return true;
}

function evaluateGroup(contact, group, catalog, now) {
  const conds = (group?.conditions || []).filter((c) => c && c.field);
  if (!conds.length) return true;
  return group.match === "any"
    ? conds.some((c) => evaluateCondition(contact, c, catalog, now))
    : conds.every((c) => evaluateCondition(contact, c, catalog, now));
}

export function evaluateFilters(contact, filters, catalog = STANDARD_FIELDS, now = Date.now()) {
  const groups = (filters?.groups || []).filter((g) => (g?.conditions || []).some((c) => c && c.field));
  if (!groups.length) return true;
  return filters.match === "any"
    ? groups.some((g) => evaluateGroup(contact, g, catalog, now))
    : groups.every((g) => evaluateGroup(contact, g, catalog, now));
}

/** Converts the old flat smart-list shape into condition groups. */
export function legacyToFilters(list) {
  const conditions = [];
  if (list?.status && list.status !== "all") conditions.push({ field: "status", operator: "is", value: list.status });
  if (list?.tag && list.tag !== "all") conditions.push({ field: "tags", operator: "has_any", value: [list.tag] });
  if (list?.source && list.source !== "all") conditions.push({ field: "source", operator: "is", value: list.source });
  if (list?.hasPhone) conditions.push({ field: "phone", operator: "is_not_empty", value: "" });
  if (list?.hasEmail) conditions.push({ field: "email", operator: "is_not_empty", value: "" });
  return { match: "all", groups: [{ match: "all", conditions }] };
}

/** Filters to evaluate for a saved list (new `filters`, else converted legacy fields). */
export function filtersOf(list) {
  if (list?.filters && Array.isArray(list.filters.groups)) return list.filters;
  return legacyToFilters(list);
}

export function countConditions(filters) {
  return (filters?.groups || []).reduce((n, g) => n + (g?.conditions || []).filter((c) => c && c.field).length, 0);
}

/** The key an import's list stands for, or null: its contacts carry it in import_lists. */
export const importListKey = (list) => (typeof list?.import_list === "string" && list.import_list ? list.import_list : null);

/**
 * Does the contact belong to the saved list? Lists built from an import (import_list; older ones: contact_ids) include
 * those contacts plus anything the conditions match.
 */
export function matchesSmartList(contact, list, catalog = STANDARD_FIELDS, now = Date.now()) {
  const filters = filtersOf(list);
  const ids = Array.isArray(list?.contact_ids) ? list.contact_ids : [];
  const key = importListKey(list);
  if (ids.length || key) {
    if (ids.includes(contact.id) || (key && Array.isArray(contact.import_lists) && contact.import_lists.includes(key))) return true;
    return countConditions(filters) > 0 && evaluateFilters(contact, filters, catalog, now);
  }
  return evaluateFilters(contact, filters, catalog, now);
}

/* ---- the filter drawer ------------------------------------------------------------------------------------------- */

/** GoHighLevel shape: conditions in a group are ANDed ("Add nested filter"), groups are ORed ("Add Filter"). */
export const emptyDrawerFilters = () => ({ match: "any", groups: [] });

const valueText = (v) => {
  if (Array.isArray(v)) return v.filter((x) => String(x ?? "").trim()).join(", ");
  if (v && typeof v === "object") return [v.from, v.to].map((x) => String(x ?? "").trim() || "…").join(" – ");
  return String(v ?? "").trim();
};

/** "Tag has any of vip, hot", "Created is today" (chips and summaries). */
export function describeCondition(cond, catalog = STANDARD_FIELDS) {
  const def = fieldDef(catalog, cond?.field);
  const op = operatorsFor(def.type).find((o) => o.key === cond?.operator);
  const label = def.label || cond?.field || "";
  if (!op) return label;
  if (op.noValue) return `${label} ${op.label}`;
  let v = valueText(cond.value);
  if (def.assignee && v) v = resolveAssignee(v, def.members || [])?.name || v;
  if (op.days) return `${label} ${op.chip.replace("{n}", v || "…")}`;
  return `${label} ${op.label} ${v || "…"}`;
}

/** Conditions that have a field, without empty groups (what Apply keeps). Owner conditions carry the member's other forms. */
export function cleanDrawerFilters(filters, catalog = STANDARD_FIELDS) {
  const groups = (filters?.groups || [])
    .map((g) => ({
      match: g?.match === "any" ? "any" : "all",
      conditions: (g?.conditions || []).filter((c) => c && c.field && c.operator).map((c) => {
        const def = fieldDef(catalog, c.field);
        if (!def.assignee || !["is", "is_not"].includes(c.operator) || !c.value) return { field: c.field, operator: c.operator, value: c.value ?? "" };
        const m = resolveAssignee(c.value, def.members || []);
        const aliases = m ? [m.id, m.uid, m.email, m.name, m.full_name].filter((x) => x && x !== c.value) : [];
        return { field: c.field, operator: c.operator, value: c.value, ...(aliases.length ? { aliases } : {}) };
      }),
    }))
    .filter((g) => g.conditions.length);
  return groups.length ? { match: filters?.match === "all" ? "all" : "any", groups } : null;
}

/** The filters without one condition (a chip's x); null when nothing is left. */
export function removeCondition(filters, gi, ci) {
  const groups = (filters?.groups || []).map((g, i) => (i === gi ? { ...g, conditions: g.conditions.filter((_, j) => j !== ci) } : g)).filter((g) => (g.conditions || []).length);
  return groups.length ? { ...filters, groups } : null;
}

/** The value a field's condition starts with when its operator changes (keeps what still fits). */
export function valueForOperator(def, operatorKey, previous) {
  const op = operatorsFor(def.type).find((o) => o.key === operatorKey);
  if (!op || op.noValue) return "";
  if (op.range) return previous && typeof previous === "object" && !Array.isArray(previous) ? previous : { from: "", to: "" };
  if (op.list || def.type === "tags" || def.type === "multi") return Array.isArray(previous) ? previous : String(previous ?? "").trim() ? [String(previous)] : [];
  if (Array.isArray(previous)) return previous[0] ?? "";
  if (previous && typeof previous === "object") return "";
  return previous ?? "";
}

/* ---- sharing (GoHighLevel: a list is its creator's unless shared) ------------------------------------------------ */

/** "everyone" (older lists, and the default), "private" (only its creator) or "shared" (creator + shared_with). */
export const SMART_LIST_VISIBILITY = Object.freeze([
  { value: "everyone", label: "Everyone in this sub-account" },
  { value: "private", label: "Only me" },
  { value: "shared", label: "Me and chosen team members" },
]);

/** Can this person see the saved list? Sub-account admins see every list (to manage them). */
export function canSeeSmartList(list, uid, { admin = false } = {}) {
  const v = list?.visibility || "everyone";
  if (v === "everyone" || admin) return true;
  if (uid && list?.created_by === uid) return true;
  return v === "shared" && Boolean(uid) && Array.isArray(list?.shared_with) && list.shared_with.includes(uid);
}
