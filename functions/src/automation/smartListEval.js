/**
 * Saved smart lists (Contacts -> Smart Lists) evaluated on the server, for the "Scheduler" workflow trigger's
 * audience. Same rules as the browser's src/lib/smartListFilter.js (keep them in step):
 *   SmartList.filters = { match: "all" | "any", groups: [{ match, conditions: [{ field, operator, value }] }] }
 *   fields: standard contact fields, custom.<customFieldId>, tags, created, last_activity, lead_score
 *   (last_activity = Contact.last_activity_at, kept by the server; older contacts: their legacy fields, lib/lastActivity.js)
 * Older lists (status / tag / source / hasPhone / hasEmail / contact_ids) still work. `assigned_to` compares the
 * stored value as text (uid / email / name), without resolving team members.
 */

const { lastActivityOf } = require("../lib/lastActivity");

const DAY = 86400000;

const STANDARD_TYPES = {
  status: "select", date_of_birth: "date", lead_score: "number", tags: "tags", created: "date", last_activity: "date",
};

/** Field types for the sub-account's contact custom fields: { "custom.<id>": "date" | "number" | "text" }. */
function customFieldTypes(customFields = []) {
  const out = {};
  for (const cf of customFields || []) {
    const t = String(cf.field_type || cf.type || cf.data_type || "").toLowerCase();
    out[`custom.${cf.id}`] = t.includes("date") ? "date" : t === "number" || t.includes("monetary") || t.includes("numeric") ? "number" : "text";
  }
  return out;
}

const toTime = (v) => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "object" && typeof v.toDate === "function") return v.toDate().getTime();
  if (typeof v === "object" && Number.isFinite(Number(v.seconds ?? v._seconds))) return Number(v.seconds ?? v._seconds) * 1000;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
};

function contactValue(c = {}, key) {
  if (key === "full_name") return `${c.first_name || ""} ${c.last_name || ""}`.trim();
  if (key === "created") return c.created_date || c.created_at || c.createdAt || null;
  if (key === "last_activity") return lastActivityOf(c);
  if (key === "tags") return Array.isArray(c.tags) ? c.tags : [];
  if (key === "lead_score") return c.lead_score ?? c.score;
  if (key.startsWith("custom.")) return (c.custom_fields || {})[key.slice(7)];
  return c[key];
}

const isBlank = (v) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0);
const asList = (v) => (Array.isArray(v) ? v : String(v || "").split(",")).map((s) => String(s).trim().toLowerCase()).filter(Boolean);
const lower = (v) => String(v ?? "").trim().toLowerCase();

const NO_VALUE = new Set(["is_empty", "is_not_empty"]);

/** One condition (incomplete conditions pass, like the browser). */
function evaluateCondition(contact, cond, types = {}, now = Date.now()) {
  if (!cond || !cond.field || !cond.operator) return true;
  const type = types[cond.field] || STANDARD_TYPES[cond.field] || "text";
  const raw = contactValue(contact, cond.field);
  const op = cond.operator;
  if (op === "is_empty") return isBlank(raw);
  if (op === "is_not_empty") return !isBlank(raw);
  if (!NO_VALUE.has(op) && isBlank(cond.value)) return true;
  if (type === "tags") {
    const have = new Set(asList(raw));
    const want = asList(cond.value);
    if (op === "has_any") return want.some((t) => have.has(t));
    if (op === "has_all") return want.every((t) => have.has(t));
    if (op === "has_none") return !want.some((t) => have.has(t));
    return true;
  }
  if (type === "date") {
    const t = toTime(raw);
    if (op === "within_last") { const n = Number(cond.value); return t !== null && Number.isFinite(n) && t >= now - n * DAY && t <= now + DAY; }
    if (op === "more_than_days_ago") { const n = Number(cond.value); return t !== null && Number.isFinite(n) && t < now - n * DAY; }
    const ref = toTime(cond.value);
    if (t === null || ref === null) return false;
    if (op === "before") return t < ref;
    if (op === "after") return String(cond.value).length <= 10 ? t >= ref + DAY : t > ref;
    return true;
  }
  if (type === "number") {
    const a = Number(raw);
    const b = Number(cond.value);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (op === "eq") return a === b;
    if (op === "gt") return a > b;
    if (op === "lt") return a < b;
    return true;
  }
  const a = lower(raw);
  const b = lower(cond.value);
  if (op === "is") return a === b;
  if (op === "is_not") return a !== b;
  if (op === "contains") return a.includes(b);
  if (op === "not_contains") return !a.includes(b);
  if (op === "starts_with") return a.startsWith(b);
  return true;
}

function evaluateGroup(contact, group, types, now) {
  const conds = (group?.conditions || []).filter((c) => c && c.field);
  if (!conds.length) return true;
  return group.match === "any" ? conds.some((c) => evaluateCondition(contact, c, types, now)) : conds.every((c) => evaluateCondition(contact, c, types, now));
}

function evaluateFilters(contact, filters, types = {}, now = Date.now()) {
  const groups = (filters?.groups || []).filter((g) => (g?.conditions || []).some((c) => c && c.field));
  if (!groups.length) return true;
  return filters.match === "any" ? groups.some((g) => evaluateGroup(contact, g, types, now)) : groups.every((g) => evaluateGroup(contact, g, types, now));
}

function legacyToFilters(list) {
  const conditions = [];
  if (list?.status && list.status !== "all") conditions.push({ field: "status", operator: "is", value: list.status });
  if (list?.tag && list.tag !== "all") conditions.push({ field: "tags", operator: "has_any", value: [list.tag] });
  if (list?.source && list.source !== "all") conditions.push({ field: "source", operator: "is", value: list.source });
  if (list?.hasPhone) conditions.push({ field: "phone", operator: "is_not_empty", value: "" });
  if (list?.hasEmail) conditions.push({ field: "email", operator: "is_not_empty", value: "" });
  return { match: "all", groups: [{ match: "all", conditions }] };
}

function filtersOf(list) {
  if (list?.filters && Array.isArray(list.filters.groups)) return list.filters;
  return legacyToFilters(list);
}

const countConditions = (filters) => (filters?.groups || []).reduce((n, g) => n + (g?.conditions || []).filter((c) => c && c.field).length, 0);

/** The key an import's list stands for, or null: its contacts carry it in import_lists (src/lib/backgroundImport.js). */
const importListKey = (list) => (typeof list?.import_list === "string" && list.import_list ? list.import_list : null);

/**
 * Does the contact belong to the saved list? Import lists (import_list; older ones: contact_ids) include those contacts
 * plus condition matches.
 */
function matchesSmartList(contact, list, types = {}, now = Date.now()) {
  const filters = filtersOf(list);
  const ids = Array.isArray(list?.contact_ids) ? list.contact_ids : [];
  const key = importListKey(list);
  if (ids.length || key) {
    if (ids.includes(contact.id) || (key && Array.isArray(contact.import_lists) && contact.import_lists.includes(key))) return true;
    return countConditions(filters) > 0 && evaluateFilters(contact, filters, types, now);
  }
  return evaluateFilters(contact, filters, types, now);
}

module.exports = { customFieldTypes, contactValue, evaluateCondition, evaluateFilters, filtersOf, importListKey, matchesSmartList };
