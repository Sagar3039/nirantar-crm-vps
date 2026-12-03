/**
 * Smart lists and filtered selections on the server: a list spec (what the Contacts page shows) -> repo filters for
 * whereFor, with the saved smart list and the custom field types loaded. Used by the list / count routes, the
 * contactsQuery actions (select all, export, list counts, tag facets) and the bulk-action jobs, so every place that
 * filters contacts answers the same way (lib/contactFilterSql.js).
 *
 * spec (src/lib/contactListQuery.serverSpec): { search, status, listStatus, source, tag, hasPhone, hasEmail,
 *   conditions, listId, listTag, sortField, sortDirection, tz }
 */
import { InputError } from "../lib/contactModel.js";
import { cleanTimeZone, countConditions } from "../lib/contactFilterSql.js";
import { tagKey } from "../lib/tags.js";
import { loadFilterContext } from "./contacts.js";

const str = (v, max = 200) => (v === undefined || v === null ? "" : String(v).trim().slice(0, max));
const pick = (v) => (v && v !== "all" ? str(v) : null);

/** Condition groups from a request: an object, or JSON text (a query-string parameter). */
export function parseConditions(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  let v = raw;
  if (typeof raw === "string") {
    if (raw.length > 64 * 1024) throw new InputError("The filters are too large.");
    try {
      v = JSON.parse(raw);
    } catch {
      throw new InputError("The filters are not valid JSON.");
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v) || !Array.isArray(v.groups)) throw new InputError("Filters need groups.");
  return countConditions(v) > 0 ? v : null;
}

/** The older flat smart-list fields as condition groups (src/lib/smartListFilter.legacyToFilters). */
export function legacyToFilters(list) {
  const conditions = [];
  if (list?.status && list.status !== "all") conditions.push({ field: "status", operator: "is", value: list.status });
  if (list?.tag && list.tag !== "all") conditions.push({ field: "tags", operator: "has_any", value: [list.tag] });
  if (list?.source && list.source !== "all") conditions.push({ field: "source", operator: "is", value: list.source });
  if (list?.hasPhone) conditions.push({ field: "phone", operator: "is_not_empty", value: "" });
  if (list?.hasEmail) conditions.push({ field: "email", operator: "is_not_empty", value: "" });
  return { match: "all", groups: [{ match: "all", conditions }] };
}

/** A saved SmartList document -> whereFor's `list` ({ ids, importList, conditions }). */
export function smartListSelection(doc) {
  const conditions = doc?.filters && Array.isArray(doc.filters.groups) ? doc.filters : legacyToFilters(doc);
  const ids = Array.isArray(doc?.contact_ids) ? doc.contact_ids.filter((x) => typeof x === "string" && x).slice(0, 100000) : [];
  const importList = typeof doc?.import_list === "string" && doc.import_list ? doc.import_list : null;
  return { ids, importList, conditions: countConditions(conditions) > 0 ? conditions : null };
}

export async function loadSmartList(db, accountId, listId) {
  const { rows } = await db.query("SELECT doc FROM account_records WHERE collection = 'SmartList' AND id = $1 AND sub_account_id = $2", [String(listId), accountId]);
  if (!rows[0]) {
    const e = new InputError("This smart list no longer exists.");
    e.statusCode = 404;
    e.code = "not-found";
    throw e;
  }
  return rows[0].doc || {};
}

/** A list spec -> plain repo filters (no database yet) + the smart list id to load. `none`: nothing can match. */
export function specFilters(raw = {}) {
  const s = raw && typeof raw === "object" ? raw : {};
  const status = pick(s.status);
  const listStatus = pick(s.listStatus);
  if (status && listStatus && status !== listStatus) return { none: true };
  const tags = [pick(s.tag), pick(s.listTag)].filter(Boolean);
  return {
    filters: {
      q: str(s.search),
      status: status || listStatus,
      source: pick(s.source),
      tags: [],
      tagsAll: tags.map(tagKey),
      hasEmail: s.hasEmail === true || s.hasEmail === "1",
      hasPhone: s.hasPhone === true || s.hasPhone === "1",
      conditions: parseConditions(s.conditions),
    },
    listId: s.listId ? str(s.listId, 128) : null,
    tz: s.tz,
    sort: s.sortField,
    direction: s.sortDirection === "asc" ? "asc" : "desc",
  };
}

/**
 * Adds the saved smart list (listId) and the filter context (custom field types, time zone, now) to repo filters.
 * Mutates and returns `filters`.
 */
export async function resolveFilters(db, accountId, filters, { listId = null, tz = null, now = new Date() } = {}) {
  if (listId) filters.list = smartListSelection(await loadSmartList(db, accountId, listId));
  if (countConditions(filters.conditions) > 0 || countConditions(filters.list?.conditions) > 0) {
    filters.filterCtx = await loadFilterContext(db, accountId, { tz: cleanTimeZone(tz), now });
  }
  return filters;
}
