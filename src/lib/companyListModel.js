/**
 * Contacts > Companies list: filters, sort and columns (pure, no imports: node tests load it directly,
 * tests/company-list.test.js). A company row is the grouped business CompaniesView builds:
 * { id, name, phone, email, website, address, city, state, country, postal_code, industry, description, created_at, contacts: [] }.
 */

/** Columns the table can show, in order. `locked` columns cannot be hidden. labelKey is in the "contacts" namespace. */
export const COMPANY_COLUMNS = [
  { key: "name", labelKey: "companies.view.cols.company", locked: true },
  { key: "phone", labelKey: "companies.fields.phone" },
  { key: "email", labelKey: "companies.fields.email" },
  { key: "website", labelKey: "companies.fields.website" },
  { key: "location", labelKey: "companies.fields.location" },
  { key: "contacts", labelKey: "companies.view.cols.contacts" },
  { key: "industry", labelKey: "companies.fields.industry" },
  { key: "address", labelKey: "companies.list.cols.address" },
  { key: "city", labelKey: "companies.list.cols.city" },
  { key: "state", labelKey: "companies.list.cols.state" },
  { key: "country", labelKey: "companies.list.cols.country" },
  { key: "postal_code", labelKey: "companies.list.cols.postal_code" },
  { key: "description", labelKey: "companies.list.cols.description" },
  { key: "created_at", labelKey: "companies.list.cols.created_at" },
];

export const DEFAULT_COLUMNS = ["name", "phone", "email", "website", "location", "contacts"];

const COLUMN_KEYS = new Set(COMPANY_COLUMNS.map((c) => c.key));

/** The visible column keys from a saved value: known keys only, in table order, name always first. */
export function normalizeColumns(saved) {
  const list = Array.isArray(saved) ? saved.filter((k) => COLUMN_KEYS.has(k)) : DEFAULT_COLUMNS;
  const set = new Set(list.length ? list : DEFAULT_COLUMNS);
  set.add("name");
  return COMPANY_COLUMNS.map((c) => c.key).filter((k) => set.has(k));
}

/** The plain value of a column for sorting, filtering and CSV. */
export function companyValue(b, key) {
  const c = b || {};
  switch (key) {
    case "contacts": return Array.isArray(c.contacts) ? c.contacts.length : Number(c.contact_count || 0);
    case "location": return [c.city, c.state].filter(Boolean).join(", ");
    case "website": return String(c.website || "").replace(/^https?:\/\//i, "");
    default: return c[key] == null ? "" : String(c[key]);
  }
}

/** Fields the Filters panel offers. type "number" fields take gt / lt; text fields take the text operators. */
export const FILTER_FIELDS = [
  { key: "name", labelKey: "companies.view.cols.company", type: "text" },
  { key: "industry", labelKey: "companies.fields.industry", type: "text" },
  { key: "city", labelKey: "companies.list.cols.city", type: "text" },
  { key: "state", labelKey: "companies.list.cols.state", type: "text" },
  { key: "country", labelKey: "companies.list.cols.country", type: "text" },
  { key: "postal_code", labelKey: "companies.list.cols.postal_code", type: "text" },
  { key: "phone", labelKey: "companies.fields.phone", type: "text" },
  { key: "email", labelKey: "companies.fields.email", type: "text" },
  { key: "website", labelKey: "companies.fields.website", type: "text" },
  { key: "contacts", labelKey: "companies.view.cols.contacts", type: "number" },
];

export const TEXT_OPS = ["contains", "not_contains", "is", "is_not", "empty", "not_empty"];
export const NUMBER_OPS = ["gt", "lt", "eq", "empty", "not_empty"];

export const opsFor = (field) => ((FILTER_FIELDS.find((f) => f.key === field)?.type === "number") ? NUMBER_OPS : TEXT_OPS);
export const opNeedsValue = (op) => op !== "empty" && op !== "not_empty";

const norm = (v) => String(v ?? "").trim().toLowerCase();

/** True when one company matches one rule { field, op, value }. Rules missing a needed value match everything. */
export function matchesRule(b, rule) {
  if (!rule || !rule.field || !rule.op) return true;
  const isNumber = FILTER_FIELDS.find((f) => f.key === rule.field)?.type === "number";
  const raw = companyValue(b, rule.field);
  if (rule.op === "empty") return isNumber ? Number(raw) === 0 : norm(raw) === "";
  if (rule.op === "not_empty") return isNumber ? Number(raw) > 0 : norm(raw) !== "";
  if (String(rule.value ?? "").trim() === "") return true;
  if (isNumber) {
    const n = Number(raw);
    const v = Number(rule.value);
    if (!Number.isFinite(v)) return true;
    if (rule.op === "gt") return n > v;
    if (rule.op === "lt") return n < v;
    if (rule.op === "eq") return n === v;
    return true;
  }
  const have = norm(raw);
  const want = norm(rule.value);
  switch (rule.op) {
    case "contains": return have.includes(want);
    case "not_contains": return !have.includes(want);
    case "is": return have === want;
    case "is_not": return have !== want;
    default: return true;
  }
}

/** Companies matching every rule ("all") or at least one ("any"). */
export function applyCompanyFilters(list, rules = [], match = "all") {
  const active = (rules || []).filter((r) => r && r.field && r.op && (!opNeedsValue(r.op) || String(r.value ?? "").trim() !== ""));
  if (!active.length) return list || [];
  return (list || []).filter((b) => (match === "any" ? active.some((r) => matchesRule(b, r)) : active.every((r) => matchesRule(b, r))));
}

/** The number of rules that filter (complete ones). */
export const activeRuleCount = (rules = []) => (rules || []).filter((r) => r && r.field && r.op && (!opNeedsValue(r.op) || String(r.value ?? "").trim() !== "")).length;

/** A sorted copy. sort = { key, dir: "asc" | "desc" }; empty values go last either way; ties keep name order. */
export function sortCompanies(list, sort) {
  const rows = [...(list || [])];
  if (!sort || !sort.key) return rows;
  const dir = sort.dir === "desc" ? -1 : 1;
  const numeric = sort.key === "contacts";
  const dateKey = sort.key === "created_at";
  return rows.sort((a, b) => {
    const va = companyValue(a, sort.key);
    const vb = companyValue(b, sort.key);
    if (numeric) {
      const d = (Number(va) - Number(vb)) * dir;
      if (d) return d;
    } else {
      const ea = String(va).trim() === "";
      const eb = String(vb).trim() === "";
      if (ea !== eb) return ea ? 1 : -1;
      const d = dateKey
        ? (Date.parse(va) || 0) - (Date.parse(vb) || 0)
        : String(va).localeCompare(String(vb), undefined, { sensitivity: "base", numeric: true });
      if (d) return d * dir;
    }
    return String(a?.name || "").localeCompare(String(b?.name || ""), undefined, { sensitivity: "base" });
  });
}

/** Clicking a header: a new column sorts ascending (contacts: descending first), the same column flips. */
export function nextSort(current, key) {
  if (current?.key === key) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  return { key, dir: key === "contacts" ? "desc" : "asc" };
}

/** Selection key of a company row (the grouping key: its name, case-insensitive). */
export const companyKey = (b) => norm(b?.name);

/** A saved company list (or the screen) -> what a list keeps: { rules, match, sort, columns }. */
export function companyListView(l) {
  return {
    rules: Array.isArray(l?.rules) ? l.rules : [],
    match: l?.match === "any" ? "any" : "all",
    sort: l?.sort ? { key: l.sort.key, dir: l.sort.dir } : null,
    columns: normalizeColumns(l?.columns),
  };
}

// Key order differs after a trip through the database (jsonb), so rules are compared field by field.
const viewText = (l) => {
  const v = companyListView(l);
  return JSON.stringify([v.rules.map((r) => [r?.field, r?.op, r?.value ?? ""]), v.match, v.sort && [v.sort.key, v.sort.dir], v.columns]);
};
/** True when the screen no longer shows the saved list as it was saved. */
export const companyListChanged = (saved, view) => viewText(saved) !== viewText(view);

const REPEATED_COMPANY_FIELDS = new Set(["name", "website", "industry", "description", "domain", "postal_code", "email", "phone", "address", "street_address", "city", "state", "country"]);
/** A custom field named like one of the company form's own inputs ("Business Website"). */
export const repeatsCompanyField = (cf) => REPEATED_COMPANY_FIELDS.has(
  String(cf?.field_name || cf?.name || "").trim().toLowerCase().replace(/^(business|company)\s+/, "").replace(/\s+/g, "_"),
);
