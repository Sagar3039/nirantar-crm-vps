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

export const STANDARD_FIELDS = [
  { key: "first_name", label: "First Name", type: "text" },
  { key: "last_name", label: "Last Name", type: "text" },
  { key: "full_name", label: "Full Name", type: "text" },
  { key: "email", label: "Email", type: "text" },
  { key: "phone", label: "Phone", type: "text" },
  { key: "company", label: "Business Name", type: "text" },
  { key: "job_title", label: "Job Title", type: "text" },
  { key: "status", label: "Contact Status", type: "select", options: ["lead", "prospect", "customer", "churned", "unqualified"] },
  { key: "source", label: "Source", type: "text" },
  { key: "assigned_to", label: "Assigned To", type: "text", assignee: true },
  { key: "address", label: "Street Address", type: "text" },
  { key: "city", label: "City", type: "text" },
  { key: "state", label: "State / Region", type: "text" },
  { key: "postal_code", label: "Postal Code", type: "text" },
  { key: "country", label: "Country", type: "text" },
  { key: "website", label: "Website", type: "text" },
  { key: "timezone", label: "Timezone", type: "text" },
  { key: "date_of_birth", label: "Date of Birth", type: "date" },
  { key: "lead_score", label: "Lead Score", type: "number" },
  { key: "tags", label: "Tags", type: "tags" },
  { key: "created", label: "Date Created", type: "date" },
  { key: "last_activity", label: "Last Activity", type: "date" },
];

export const OPERATORS = {
  text: [
    { key: "is", label: "is" },
    { key: "is_not", label: "is not" },
    { key: "contains", label: "contains" },
    { key: "not_contains", label: "does not contain" },
    { key: "starts_with", label: "starts with" },
    { key: "is_empty", label: "is empty", noValue: true },
    { key: "is_not_empty", label: "is not empty", noValue: true },
  ],
  select: [
    { key: "is", label: "is" },
    { key: "is_not", label: "is not" },
    { key: "is_empty", label: "is empty", noValue: true },
    { key: "is_not_empty", label: "is not empty", noValue: true },
  ],
  number: [
    { key: "eq", label: "equals" },
    { key: "gt", label: "greater than" },
    { key: "lt", label: "less than" },
    { key: "is_empty", label: "is empty", noValue: true },
    { key: "is_not_empty", label: "is not empty", noValue: true },
  ],
  tags: [
    { key: "has_any", label: "has any of" },
    { key: "has_all", label: "has all of" },
    { key: "has_none", label: "has none of" },
    { key: "is_empty", label: "has no tags", noValue: true },
  ],
  date: [
    { key: "before", label: "is before" },
    { key: "after", label: "is after" },
    { key: "within_last", label: "within the last (days)" },
    { key: "more_than_days_ago", label: "more than N days ago" },
    { key: "is_empty", label: "is empty", noValue: true },
    { key: "is_not_empty", label: "is not empty", noValue: true },
  ],
};

const DAY = 86400000;

/**
 * Field catalogue: standard fields plus the sub-account's contact custom fields.
 * `members` (the team list: [{ id, name, email }]) lets `assigned_to` conditions resolve owners.
 */
export function buildFieldCatalog(customFields = [], { members = [] } = {}) {
  const custom = (customFields || []).map((cf) => {
    const t = String(cf.field_type || cf.type || cf.data_type || "").toLowerCase();
    const type = t.includes("date") ? "date" : t === "number" || t.includes("monetary") || t.includes("numeric") ? "number" : "text";
    return { key: `custom.${cf.id}`, label: cf.field_name || cf.name || cf.label || "Custom field", type, custom: true, altKey: cf.field_name || null };
  });
  const team = Array.isArray(members) ? members : [];
  const standard = STANDARD_FIELDS.map((f) => (f.assignee ? { ...f, members: team } : f));
  return [...standard, ...custom];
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

  if (def.type === "tags") {
    const have = new Set(asList(raw));
    const want = asList(cond.value);
    if (op === "has_any") return want.some((t) => have.has(t));
    if (op === "has_all") return want.every((t) => have.has(t));
    if (op === "has_none") return !want.some((t) => have.has(t));
    return true;
  }
  if (def.type === "date") {
    const t = toTime(raw);
    if (op === "within_last") { const n = Number(cond.value); return t !== null && Number.isFinite(n) && t >= now - n * DAY && t <= now + DAY; }
    if (op === "more_than_days_ago") { const n = Number(cond.value); return t !== null && Number.isFinite(n) && t < now - n * DAY; }
    const ref = toTime(cond.value);
    if (t === null || ref === null) return false;
    if (op === "before") return t < ref;
    // A plain date ("2026-03-01") means the whole day: "after" starts the next day.
    if (op === "after") return String(cond.value).length <= 10 ? t >= ref + DAY : t > ref;
    return true;
  }
  if (def.type === "number") {
    const a = Number(raw); const b = Number(cond.value);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (op === "eq") return a === b;
    if (op === "gt") return a > b;
    if (op === "lt") return a < b;
    return true;
  }
  if (def.assignee || cond.field === "assigned_to") return evaluateAssignee(raw, cond, def.members || []);
  const a = String(raw ?? "").trim().toLowerCase();
  const b = String(cond.value ?? "").trim().toLowerCase();
  if (op === "is") return a === b;
  if (op === "is_not") return a !== b;
  if (op === "contains") return a.includes(b);
  if (op === "not_contains") return !a.includes(b);
  if (op === "starts_with") return a.startsWith(b);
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
