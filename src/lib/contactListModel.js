/**
 * Sorting and quick filters for contact tables (the agency-wide Contacts page). Same field meanings as the
 * sub-account Contacts page and smart lists: "created" is created_date / created_at, "last activity" is the
 * server-kept last_activity_at, with the legacy fields for older contacts (see lastActivity.js).
 *
 * Pure: importable from Node tests.
 */
import { contactValue } from "./smartListFilter.js";
import { lastActivityOf as lastActivityValue } from "./lastActivity.js";

export const CONTACT_SORT_OPTIONS = [
  { key: "created_desc", label: "Newest first", field: "created_date", dir: "desc" },
  { key: "created_asc", label: "Oldest first", field: "created_date", dir: "asc" },
  { key: "name_asc", label: "Name A–Z", field: "name", dir: "asc" },
  { key: "name_desc", label: "Name Z–A", field: "name", dir: "desc" },
  { key: "activity_desc", label: "Most recent activity", field: "last_activity", dir: "desc" },
  { key: "activity_asc", label: "Least recent activity", field: "last_activity", dir: "asc" },
];

export const CONTACT_STATUSES = ["lead", "prospect", "customer", "churned", "unqualified"];

export const EMPTY_CONTACT_FILTERS = Object.freeze({ status: "all", tag: "all", subAccount: "all", hasPhone: false, hasEmail: false });

const toTime = (v) => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "object" && typeof v.toDate === "function") return v.toDate().getTime();
  if (typeof v === "object" && typeof v.seconds === "number") return v.seconds * 1000;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
};

/** When the contact was last active, or null (never the last edit: editing a contact is not activity). */
export function lastActivityOf(contact) {
  return lastActivityValue(contact);
}

/**
 * Comparator for "Last Activity" (the sub-account Contacts table): newest / oldest first by `dir`, contacts with no
 * activity yet last in either direction.
 */
export function compareByLastActivity(a, b, dir = "desc") {
  const ta = toTime(lastActivityOf(a));
  const tb = toTime(lastActivityOf(b));
  if (ta === null || tb === null) return ta === tb ? 0 : ta === null ? 1 : -1;
  return dir === "asc" ? ta - tb : tb - ta;
}

/** Comparable value for a sort field: dates as epoch ms (null when missing), text lower-cased. */
export function contactSortValue(contact, field) {
  const c = contact || {};
  if (field === "name") return `${c.first_name || ""} ${c.last_name || ""}`.trim().toLowerCase();
  if (field === "created_date") return toTime(contactValue(c, "created"));
  if (field === "last_activity" || field === "last_activity_at") return toTime(lastActivityOf(c));
  if (field === "tags") return (Array.isArray(c.tags) ? c.tags : []).join(", ").toLowerCase();
  const v = c[field];
  if (v === undefined || v === null || v === "") return null;
  return typeof v === "string" ? v.toLowerCase() : v;
}

/** New sorted array. Contacts without a value (no name, never active) always go last, in either direction. */
export function sortContacts(list, field = "created_date", dir = "desc") {
  const sign = dir === "asc" ? 1 : -1;
  return [...(Array.isArray(list) ? list : [])]
    .map((c, i) => ({ c, i, v: contactSortValue(c, field) }))
    .sort((a, b) => {
      const ae = a.v === null || a.v === "";
      const be = b.v === null || b.v === "";
      if (ae !== be) return ae ? 1 : -1;
      if (!ae && a.v !== b.v) return (a.v < b.v ? -1 : 1) * sign;
      return a.i - b.i; // stable
    })
    .map((x) => x.c);
}

export function countActiveContactFilters(filters = EMPTY_CONTACT_FILTERS) {
  const f = { ...EMPTY_CONTACT_FILTERS, ...filters };
  return [f.status !== "all", f.tag !== "all", f.subAccount !== "all", f.hasPhone, f.hasEmail].filter(Boolean).length;
}

/** Contacts matching every set quick filter (status, tag - case-insensitive -, sub-account, has phone / email). */
export function filterContacts(list, filters = EMPTY_CONTACT_FILTERS) {
  const f = { ...EMPTY_CONTACT_FILTERS, ...filters };
  const tag = String(f.tag || "").toLowerCase();
  return (Array.isArray(list) ? list : []).filter((c) => {
    if (f.status !== "all" && (c.status || "") !== f.status) return false;
    if (f.tag !== "all" && !(Array.isArray(c.tags) ? c.tags : []).some((t) => String(t).toLowerCase() === tag)) return false;
    if (f.subAccount !== "all" && c.sub_account_id !== f.subAccount) return false;
    if (f.hasPhone && !c.phone) return false;
    if (f.hasEmail && !c.email) return false;
    return true;
  });
}

/** Distinct tags across the contacts (first spelling wins, case-insensitive), sorted A-Z. */
export function contactTagOptions(list) {
  const seen = new Map();
  for (const c of Array.isArray(list) ? list : []) {
    for (const t of Array.isArray(c?.tags) ? c.tags : []) {
      const s = String(t || "").trim();
      if (s && !seen.has(s.toLowerCase())) seen.set(s.toLowerCase(), s);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}
