/**
 * How the Contacts list of a LARGE sub-account gets one page (pure: no React, no Firebase).
 *
 * planContactList(spec) picks the cheapest way that gives the right answer:
 *   { kind: "indexed", filters: { status?, source?, tags?, importList? }, direction }  one page straight from Firestore
 *   { kind: "ids", ids }                                                  a saved list of given contacts
 *   { kind: "server", spec }                                              the contactsQuery callable: search, smart-list
 *                                                                         conditions, any other sort, combined filters
 * spec: { search, status, listStatus (a default list: Leads, Customers, ...), source, tag, hasPhone, hasEmail, conditions (filter groups), list (SmartList doc) | null,
 *         listTag (an import list known only by its tag), sortField, sortDirection }
 */
import { countConditions, filtersOf, importListKey } from "./smartListFilter.js";

const capitalise = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** The spellings a tag is likely stored in (the list matches tags whatever their case). */
export function tagForms(tag) {
  const t = String(tag || "").trim();
  if (!t) return [];
  const title = t.toLowerCase().replace(/(^|[\s_-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
  return [...new Set([t, t.toLowerCase(), t.toUpperCase(), capitalise(t.toLowerCase()), title])];
}

/** The [field, prefix] pairs a quick search runs (each is one small indexed query). */
export function searchSpecs(term, phoneForms = () => []) {
  const t = String(term || "").trim();
  if (!t) return [];
  const specs = new Set();
  const add = (field, v) => { if (v) specs.add(`${field}\u0000${v}`); };
  const digits = t.replace(/\D/g, "");
  if (digits.length >= 3 && /^[\d\s()+.-]+$/.test(t)) {
    add("phone", t);
    for (const v of phoneForms(t)) add("phone", v);
  } else {
    const first = t.split(/\s+/)[0];
    for (const v of new Set([first, first.toLowerCase(), capitalise(first.toLowerCase()), first.toUpperCase()])) {
      add("first_name", v);
      add("last_name", v);
    }
    for (const v of new Set([t, capitalise(t), t.toUpperCase()])) add("company", v);
    add("email", t.toLowerCase());
  }
  return [...specs].map((s) => s.split("\u0000"));
}

/** Only the parts of the spec that narrow the list, in the shape the contactsQuery callable takes. */
export function serverSpec(spec = {}) {
  const list = spec.list || null;
  const out = {
    search: String(spec.search || "").trim().slice(0, 200),
    status: spec.status && spec.status !== "all" ? String(spec.status) : null,
    source: spec.source && spec.source !== "all" ? String(spec.source) : null,
    tag: spec.tag && spec.tag !== "all" ? String(spec.tag) : null,
    listStatus: spec.listStatus || null,
    hasPhone: Boolean(spec.hasPhone),
    hasEmail: Boolean(spec.hasEmail),
    conditions: countConditions(spec.conditions) > 0 ? spec.conditions : null,
    listId: list?.id || null,
    listTag: !list && spec.listTag ? String(spec.listTag) : null,
    sortField: spec.sortField || "created_date",
    sortDirection: spec.sortDirection === "asc" ? "asc" : "desc",
  };
  return out;
}

export function planContactList(spec = {}) {
  const s = serverSpec(spec);
  const server = { kind: "server", spec: s };
  // A default list (Leads, Customers, ...) and a status filter that contradict each other: nothing can match.
  if (s.listStatus && s.status && s.listStatus !== s.status) return { kind: "none" };
  if (s.search || s.hasPhone || s.hasEmail || s.conditions || s.sortField !== "created_date") return server;

  const filters = {};
  if (s.status || s.listStatus) filters.status = s.status || s.listStatus;
  if (s.source) filters.source = s.source;
  if (s.tag) filters.tags = tagForms(s.tag);
  if (s.listTag) {
    if (filters.tags) return server;
    filters.tags = tagForms(s.listTag);
  }

  const list = spec.list || null;
  if (list) {
    const f = filtersOf(list);
    const ids = Array.isArray(list.contact_ids) ? list.contact_ids.filter(Boolean) : [];
    if (countConditions(f) > 0) return server;
    const key = importListKey(list);
    if (key) {
      if (ids.length || Object.keys(filters).length) return server;
      filters.importList = key;
      return { kind: "indexed", filters, direction: s.sortDirection };
    }
    if (ids.length) return Object.keys(filters).length ? server : { kind: "ids", ids };
  }
  // One narrowing filter has an index with the date; two at once do not.
  if (Object.keys(filters).length > 1) return server;
  return { kind: "indexed", filters, direction: s.sortDirection };
}

/** Is there anything to ask the server besides the default list? (used to tell "no contacts yet" from "no matches") */
export function isFiltered(spec = {}) {
  const s = serverSpec(spec);
  return Boolean(s.search || s.status || s.listStatus || s.source || s.tag || s.hasPhone || s.hasEmail || s.conditions || s.listId || s.listTag);
}
