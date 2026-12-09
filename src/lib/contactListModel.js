/**
 * Sorting and quick filters for contact tables (the agency-wide Contacts page). Same field meanings as the
 * sub-account Contacts page and smart lists: "created" is created_date / created_at, "last activity" is the
 * server-kept last_activity_at only (messages and calls; blank when none, see lastActivity.js).
 *
 * Pure: importable from Node tests.
 */
import { contactValue } from "./smartListFilter.js";
import { lastActivityOf as lastActivityValue } from "./lastActivity.js";

import { lt } from "./libText.js";
export const CONTACT_SORT_OPTIONS = [
  { key: "created_desc", get label() { return lt("contactList.contact_sort_options.created_desc", {}, "Newest first"); }, field: "created_date", dir: "desc" },
  { key: "created_asc", get label() { return lt("contactList.contact_sort_options.created_asc", {}, "Oldest first"); }, field: "created_date", dir: "asc" },
  { key: "name_asc", get label() { return lt("contactList.contact_sort_options.name_asc", {}, "Name A–Z"); }, field: "name", dir: "asc" },
  { key: "name_desc", get label() { return lt("contactList.contact_sort_options.name_desc", {}, "Name Z–A"); }, field: "name", dir: "desc" },
  { key: "activity_desc", get label() { return lt("contactList.contact_sort_options.activity_desc", {}, "Most recent activity"); }, field: "last_activity", dir: "desc" },
  { key: "activity_asc", get label() { return lt("contactList.contact_sort_options.activity_asc", {}, "Least recent activity"); }, field: "last_activity", dir: "asc" },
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

const DND_CHANNEL_LABELS = { email: "Email", sms: "SMS", calls: "Calls", call: "Calls", whatsapp: "WhatsApp", live_chat: "Website chat", facebook: "Facebook", instagram: "Instagram", gmb: "Google" };

/**
 * DND per channel. `dnd_settings` is what the server enforces (contact drawer, bulk "Do Not Disturb" -> dnd_settings.all);
 * `dnd` is the legacy copy the inbox also wrote, as an object - so `contact.dnd ? "Yes" : "No"` said "Yes" for
 * { all: false, sms: false } and "No" for contacts whose DND was only in dnd_settings. A bare `dnd: true` means all.
 */
export function contactDndChannels(contact) {
  const c = contact || {};
  if (c.dnd === true) return ["all"];
  const merged = { ...(c.dnd && typeof c.dnd === "object" ? c.dnd : {}), ...(c.dnd_settings && typeof c.dnd_settings === "object" ? c.dnd_settings : {}) };
  if (merged.all) return ["all"];
  return Object.keys(merged).filter((k) => merged[k] === true).sort();
}

/** "All channels", "Email, SMS" or "No" for the Contacts table's DND column. */
export function contactDndLabel(contact) {
  const on = contactDndChannels(contact);
  if (!on.length) return "No";
  if (on[0] === "all") return "All channels";
  return on.map((k) => DND_CHANNEL_LABELS[k] || k).join(", ");
}

/**
 * Contacts-table columns that no code path writes (yet): per-channel call / SMS / email stats, note / task counts,
 * and profile fields that have no input anywhere. They showed "—" for every contact, so the table hides them until a
 * writer exists. Listed in docs/audit/FIELD_SWEEP_2026-11-22.md.
 */
export const UNTRACKED_CONTACT_COLUMNS = Object.freeze([
  "follow_up_date", "notes_count", "tasks_count", "last_outbound_call", "last_inbound_call", "last_sms_date",
  "last_email_date", "total_calls", "total_sms", "total_emails", "twitter", "facebook", "middle_name", "suffix",
  "prefix", "nickname", "secondary_phone", "secondary_email", "fax", "contact_method",
]);
const UNTRACKED = new Set(UNTRACKED_CONTACT_COLUMNS);
export const isTrackedContactColumn = (key) => !UNTRACKED.has(key);

/** Comparable value for a sort field: dates as epoch ms (null when missing), text lower-cased. */
export function contactSortValue(contact, field) {
  const c = contact || {};
  if (field === "name") return `${c.first_name || ""} ${c.last_name || ""}`.trim().toLowerCase();
  if (field === "created_date") return toTime(contactValue(c, "created"));
  if (field === "last_activity" || field === "last_activity_at") return toTime(lastActivityOf(c));
  if (field === "tags") return (Array.isArray(c.tags) ? c.tags : []).join(", ").toLowerCase();
  if (field === "dnd") return contactDndChannels(c).length ? contactDndLabel(c).toLowerCase() : null;
  if (field === "linkedin_url") return String(c.linkedin_url || c.linkedin || "").toLowerCase() || null;
  if (field === "opportunity_value") {
    const n = Number(c.opportunity_value);
    return c.opportunity_value !== null && c.opportunity_value !== "" && Number.isFinite(n) ? n : null;
  }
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

/**
 * The industry most companies are in (ties: A-Z), or `fallback`. The Companies tab's "Top Industry" card used the
 * alphabetically first industry instead.
 */
export function topIndustry(companies, fallback = "General") {
  const counts = new Map();
  for (const b of Array.isArray(companies) ? companies : []) {
    const name = String(b?.industry || "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const cur = counts.get(key) || { name, n: 0 };
    cur.n += 1;
    counts.set(key, cur);
  }
  const best = [...counts.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))[0];
  return best ? best.name : fallback;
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

/* ---- HighLevel parity: the column chooser is remembered, a saved smart list shows "Unsaved changes" ------------ */

/** localStorage key of one person's Contacts columns in one sub-account. */
export const columnsStorageKey = (uid, accountId) => `contacts.columns.v1.${uid || "anon"}.${accountId || "-"}`;

/** Saved columns -> the ones that still exist (in the saved order), or null when nothing usable was saved. */
export function restoreColumns(raw, knownKeys) {
  let list = raw;
  if (typeof raw === "string") {
    try { list = JSON.parse(raw); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const known = new Set(knownKeys || []);
  const out = [...new Set(list.filter((k) => typeof k === "string" && known.has(k)))];
  return out.length ? out : null;
}

const sameList = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
const filterOn = (v) => v !== undefined && v !== null && v !== "" && v !== "all" && v !== false;

/**
 * What differs between a saved smart list and the list on screen. `current`: { sortField, sortDirection,
 * visibleColumns, filters: { status, source, tag, hasPhone, hasEmail }, conditions }. The quick filters and conditions
 * on screen are added ON TOP of the saved list, so any of them set is a change.
 * -> ["sort", "columns", "filters", "conditions"] (empty = nothing to save)
 */
export function smartListChanges(saved, current = {}) {
  if (!saved) return [];
  const out = [];
  if ((current.sortField || "created_date") !== (saved.sortField || "created_date") || (current.sortDirection || "desc") !== (saved.sortDirection || "desc")) out.push("sort");
  const savedCols = Array.isArray(saved.visibleColumns) && saved.visibleColumns.length ? saved.visibleColumns : null;
  if (savedCols && !sameList(savedCols, current.visibleColumns)) out.push("columns");
  const f = current.filters || {};
  if (["status", "source", "tag", "hasPhone", "hasEmail"].some((k) => filterOn(f[k]))) out.push("filters");
  const groups = current.conditions?.groups;
  if (Array.isArray(groups) && groups.some((g) => (g?.conditions || []).some((c) => c?.field))) out.push("conditions");
  return out;
}

/** The smart list update "Save" writes: the list with what is on screen folded in. */
export function smartListUpdate(saved, current = {}) {
  const f = current.filters || {};
  const patch = {
    sortField: current.sortField || "created_date",
    sortDirection: current.sortDirection || "desc",
    visibleColumns: Array.isArray(current.visibleColumns) && current.visibleColumns.length ? current.visibleColumns : null,
  };
  if (filterOn(f.status)) patch.status = f.status;
  if (filterOn(f.source)) patch.source = f.source;
  if (filterOn(f.tag)) patch.tag = f.tag;
  if (f.hasPhone) patch.hasPhone = true;
  if (f.hasEmail) patch.hasEmail = true;
  const groups = current.conditions?.groups;
  if (Array.isArray(groups) && groups.some((g) => (g?.conditions || []).some((c) => c?.field))) {
    const mine = saved?.filters?.groups || [];
    patch.filters = { ...(saved?.filters || {}), groups: [...mine, ...groups] };
  }
  return patch;
}

/** DND channels the Add Contact form offers (server dnd_settings keys; the filters use the same). */
export const ADD_DND_CHANNELS = ["sms", "email", "calls", "whatsapp", "facebook", "instagram", "gmb", "inbound"];

/** Add Contact "Do not disturb": { all } or the ticked channels -> dnd_settings, or null when nothing is on. */
export function dndSettingsFromForm(form) {
  if (!form || typeof form !== "object") return null;
  if (form.all) return { all: true };
  const out = {};
  for (const ch of ADD_DND_CHANNELS) if (form[ch]) out[ch] = true;
  return Object.keys(out).length ? out : null;
}

/** "Mark as default" (smart list tab menu): the list a person opens Contacts on, kept per person and sub-account. */
export const defaultListStorageKey = (uid, accountId) => `contacts.defaultList.${uid || "anon"}.${accountId || ""}`;
/** The remembered default list name, if that list still exists (built-in names always do). */
export function pickDefaultList(stored, builtIn = [], custom = []) {
  const name = typeof stored === "string" ? stored.trim() : "";
  if (!name) return null;
  return builtIn.includes(name) || custom.some((sl) => sl?.name === name) ? name : null;
}

/**
 * Where a built-in list's columns are remembered: "All" keeps the original key (columns chosen before lists had
 * their own), the others get their own. Saved smart lists keep their columns on the list itself: null.
 */
export function listColumnsKey(baseKey, listName, builtIn = []) {
  if (!builtIn.includes(listName)) return null;
  return listName === "All" ? baseKey : `${baseKey}.${listName}`;
}

/** Column order after dragging `key` onto `ontoKey` (it takes that place). "name" always stays first. */
export function moveColumn(list, key, ontoKey) {
  const cols = Array.isArray(list) ? [...list] : [];
  const from = cols.indexOf(key);
  const to = cols.indexOf(ontoKey);
  if (from < 0 || to < 0 || from === to || key === "name") return cols;
  cols.splice(from, 1);
  cols.splice(to, 0, key);
  const n = cols.indexOf("name");
  if (n > 0) { cols.splice(n, 1); cols.unshift("name"); }
  return cols;
}
