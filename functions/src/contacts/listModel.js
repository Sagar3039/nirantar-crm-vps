/**
 * The Contacts list of a large sub-account, worked out on the server (pure: no Firestore). Same rules as the browser's
 * list for small sub-accounts - keep them in step (tests/contact-list-parity.test.js compares the two):
 *   AccountContacts.jsx (search, quick filters, sort), src/lib/smartListFilter.js (conditions),
 *   src/lib/contactListModel.js (last activity / DND / opportunity value sort), src/lib/crmModel.js (duplicates).
 */
const { evaluateFilters, filtersOf, importListKey, customFieldTypes } = require("../automation/smartListEval");
const { lastActivityOf } = require("../lib/lastActivity");

const low = (v) => String(v ?? "").trim().toLowerCase();

const toTime = (v) => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "object" && typeof v.toDate === "function") return v.toDate().getTime();
  if (typeof v === "object" && Number.isFinite(Number(v.seconds ?? v._seconds))) return Number(v.seconds ?? v._seconds) * 1000;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
};

/* ---- the request ------------------------------------------------------------------------------------------------ */

const str = (v, max = 200) => String(v ?? "").trim().slice(0, max);

/** At most 20 groups of 50 conditions, plain values only. */
function cleanConditions(f) {
  if (!f || !Array.isArray(f.groups)) return null;
  const groups = f.groups.slice(0, 20).map((g) => ({
    match: g?.match === "any" ? "any" : "all",
    conditions: (Array.isArray(g?.conditions) ? g.conditions : []).slice(0, 50)
      .filter((c) => c && c.field)
      .map((c) => ({
        field: str(c.field, 160),
        operator: str(c.operator, 40),
        value: Array.isArray(c.value) ? c.value.slice(0, 200).map((x) => str(x, 300)) : typeof c.value === "number" ? c.value : str(c.value, 500),
      })),
  })).filter((g) => g.conditions.length);
  return groups.length ? { match: f.match === "any" ? "any" : "all", groups } : null;
}

/** The list request in one known shape (unknown parts dropped, sizes capped). */
function cleanSpec(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const pick = (v) => (v && v !== "all" ? str(v) : null);
  return {
    search: str(s.search),
    status: pick(s.status),
    listStatus: pick(s.listStatus),
    source: pick(s.source),
    tag: pick(s.tag),
    hasPhone: s.hasPhone === true,
    hasEmail: s.hasEmail === true,
    conditions: cleanConditions(s.conditions),
    listId: s.listId ? str(s.listId, 128) : null,
    listTag: s.listTag ? str(s.listTag, 200) : null,
    sortField: /^[A-Za-z0-9_]{1,64}$/.test(String(s.sortField || "")) ? String(s.sortField) : "created_date",
    sortDirection: s.sortDirection === "asc" ? "asc" : "desc",
  };
}

/* ---- team members (contact owners) ------------------------------------------------------------------------------ */

const memberId = (m) => m?.id || m?.uid || null;

function resolveAssignee(value, members) {
  const raw = String(value ?? "").trim();
  if (!raw || !members?.length) return null;
  return members.find((m) => memberId(m) === raw)
    || members.find((m) => m?.email && low(m.email) === low(raw))
    || members.find((m) => m?.name && low(m.name) === low(raw))
    || null;
}

const assigneeLabel = (value, members) => {
  if (!value) return "";
  const m = resolveAssignee(value, members);
  return m ? m.name || m.email || String(value) : String(value);
};

/**
 * Conditions on "Assigned To" are answered through the team list, so a uid, an e-mail and a name all match (the saved
 * contact may hold any of the three). Returns the conditions with those rewritten to a marker the evaluator below knows.
 */
function ownerMatches(raw, cond, members) {
  const want = low(cond.value);
  const forms = new Set([low(raw)]);
  const owner = resolveAssignee(raw, members);
  if (owner) [memberId(owner), owner.email, owner.name].forEach((v) => { if (v) forms.add(low(v)); });
  forms.delete("");
  const target = resolveAssignee(cond.value, members);
  const same = Boolean(target && owner && memberId(target) === memberId(owner)) || forms.has(want);
  switch (cond.operator) {
    case "is": return same;
    case "is_not": return !same;
    case "contains": return [...forms].some((f) => f.includes(want));
    case "not_contains": return ![...forms].some((f) => f.includes(want));
    case "starts_with": return [...forms].some((f) => f.startsWith(want));
    default: return true;
  }
}

const isOwnerCondition = (c) => c?.field === "assigned_to" && !["is_empty", "is_not_empty"].includes(c.operator) && low(c.value) !== "";

/**
 * Condition groups on a contact. Owner conditions are evaluated here (they need the team), everything else by the
 * shared evaluator (automation/smartListEval.js), one condition at a time so any / all keep their meaning.
 */
function matchesConditions(contact, filters, { types, members, now }) {
  const groups = (filters?.groups || []).filter((g) => (g?.conditions || []).some((c) => c && c.field));
  if (!groups.length) return true;
  if (!groups.some((g) => g.conditions.some(isOwnerCondition))) return evaluateFilters(contact, filters, types, now);
  const one = (c) => (isOwnerCondition(c)
    ? ownerMatches(contact.assigned_to, c, members)
    : evaluateFilters(contact, { match: "all", groups: [{ match: "all", conditions: [c] }] }, types, now));
  const group = (g) => {
    const conds = g.conditions.filter((c) => c && c.field);
    return g.match === "any" ? conds.some(one) : conds.every(one);
  };
  return filters.match === "any" ? groups.some(group) : groups.every(group);
}

const countConditions = (f) => (f?.groups || []).reduce((n, g) => n + (g?.conditions || []).filter((c) => c && c.field).length, 0);

/** A test for "is this contact in the list": list = the SmartList document (or null). */
function buildMatcher(spec, { list = null, types = {}, members = [], now = Date.now() } = {}) {
  const ctx = { types, members, now };
  const tag = spec.tag ? low(spec.tag) : null;
  const listTag = spec.listTag ? low(spec.listTag) : null;
  const search = low(spec.search);
  const digits = /^[\d\s()+.-]+$/.test(search) ? search.replace(/\D/g, "") : "";
  const listFilters = list ? filtersOf(list) : null;
  const listIds = list && Array.isArray(list.contact_ids) && list.contact_ids.length ? new Set(list.contact_ids.map(String)) : null;
  const listKey = importListKey(list);
  const listConds = countConditions(listFilters) > 0;
  const hasTag = (c, t) => Array.isArray(c.tags) && c.tags.some((x) => low(x) === t);
  return (c) => {
    if (spec.listStatus && c.status !== spec.listStatus) return false;
    if (list) {
      const inImport = Boolean(listIds?.has(c.id)) || Boolean(listKey && Array.isArray(c.import_lists) && c.import_lists.includes(listKey));
      if (listIds || listKey) {
        if (!inImport && !(listConds && matchesConditions(c, listFilters, ctx))) return false;
      } else if (!matchesConditions(c, listFilters, ctx)) return false;
    }
    if (listTag && !hasTag(c, listTag)) return false;
    if (spec.status && c.status !== spec.status) return false;
    if (spec.source && c.source !== spec.source) return false;
    if (tag && !hasTag(c, tag)) return false;
    if (spec.hasPhone && !c.phone) return false;
    if (spec.hasEmail && !c.email) return false;
    if (spec.conditions && !matchesConditions(c, spec.conditions, ctx)) return false;
    if (search) {
      const corpus = `${c.first_name || ""} ${c.last_name || ""} ${c.email || ""} ${c.phone || ""} ${c.company || ""} ${c.job_title || ""} ${Array.isArray(c.tags) ? c.tags.join(" ") : ""}`.toLowerCase();
      if (!corpus.includes(search)) {
        // "913 555 0100" also finds "(913) 555-0100": compare digits only when nothing but digits was typed.
        if (digits.length < 4 || !String(c.phone || "").replace(/\D/g, "").includes(digits)) return false;
      }
    }
    return true;
  };
}

/* ---- sorting ----------------------------------------------------------------------------------------------------- */

const dndLabel = (c) => {
  if (c.dnd === true) return "all";
  const merged = { ...(c.dnd && typeof c.dnd === "object" ? c.dnd : {}), ...(c.dnd_settings && typeof c.dnd_settings === "object" ? c.dnd_settings : {}) };
  if (merged.all) return "all";
  return Object.keys(merged).filter((k) => merged[k] === true).sort().join(", ");
};

/** The value a contact is sorted by (computed once per contact, then compared). */
function sortKey(c, field, members) {
  if (field === "last_activity_at" || field === "last_activity") return toTime(lastActivityOf(c));
  if (field === "lead_score") return Number(c.lead_score ?? c.score ?? 0) || 0;
  if (field === "assigned_to") return assigneeLabel(c.assigned_to, members).toLowerCase();
  if (field === "name") return `${c.first_name || ""} ${c.last_name || ""}`.trim().toLowerCase();
  if (field === "dnd") return dndLabel(c);
  if (field === "linkedin_url") return String(c.linkedin_url || c.linkedin || "").toLowerCase();
  if (field === "opportunity_value") return Number(c.opportunity_value) || 0;
  if (field === "tags") return (Array.isArray(c.tags) ? c.tags : []).join(", ").toLowerCase();
  const v = c[field];
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v.toLowerCase();
  if (typeof v === "number" || typeof v === "boolean") return v;
  const t = toTime(v);
  return t === null ? String(v).toLowerCase() : t;
}

function compareKeys(a, b) {
  if (a === b) return 0;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : 1;
  // Different kinds (a missing value next to a number): blanks first, like the browser's comparison of "" with text.
  const x = String(a ?? ""); const y = String(b ?? "");
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Sorted copy. Contacts with no activity yet go last in either direction, ties keep a stable order (id). */
function sortContacts(list, { sortField, sortDirection }, members = []) {
  const dir = sortDirection === "asc" ? 1 : -1;
  const activity = sortField === "last_activity_at" || sortField === "last_activity";
  const keyed = list.map((c) => ({ c, k: sortKey(c, sortField, members) }));
  keyed.sort((x, y) => {
    if (activity && (x.k === null || y.k === null)) {
      if (x.k === y.k) return x.c.id < y.c.id ? -1 : 1;
      return x.k === null ? 1 : -1;
    }
    const n = compareKeys(x.k, y.k) * dir;
    return n || (x.c.id < y.c.id ? -1 : x.c.id > y.c.id ? 1 : 0);
  });
  return keyed.map((e) => e.c);
}

/* ---- duplicates, tags, companies --------------------------------------------------------------------------------- */

function phoneKey(v) {
  const digits = String(v || "").replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length < 7) return "";
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/** Groups of contacts sharing an e-mail or phone, largest first (src/lib/crmModel.js findDuplicateGroups). */
function duplicateGroups(contacts) {
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const firstBy = new Map();
  const reasons = new Map();
  const add = (id, kind) => { if (!reasons.has(id)) reasons.set(id, new Set()); reasons.get(id).add(kind); };
  for (const c of contacts) parent.set(c.id, c.id);
  for (const c of contacts) {
    const keys = [];
    const e = low(c.email);
    if (e) keys.push(["email", `e:${e}`]);
    const p = phoneKey(c.phone);
    if (p) keys.push(["phone", `p:${p}`]);
    for (const [kind, k] of keys) {
      const first = firstBy.get(k);
      if (first === undefined) { firstBy.set(k, c.id); continue; }
      const ra = find(first); const rb = find(c.id);
      if (ra !== rb) parent.set(rb, ra);
      add(c.id, kind); add(first, kind);
    }
  }
  const groups = new Map();
  for (const c of contacts) {
    if (!reasons.has(c.id)) continue; // not a duplicate of anything
    const root = find(c.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(c);
  }
  return [...groups.entries()].filter(([, l]) => l.length > 1).map(([key, l]) => {
    const kinds = new Set(l.flatMap((c) => [...(reasons.get(c.id) || [])]));
    const reason = kinds.has("email") && kinds.has("phone") ? "Same email and phone" : kinds.has("email") ? "Same email" : "Same phone";
    const sorted = [...l].sort((a, b) => String(a.created_date || a.created_at || "").localeCompare(String(b.created_date || b.created_at || "")));
    return { key, reason, contacts: sorted };
  }).sort((a, b) => b.contacts.length - a.contacts.length);
}

/** [{ name, count }] by count then name; spellings that differ only in case are one entry (the commonest one wins). */
function tally(values, max) {
  const by = new Map();
  for (const v of values) {
    const name = String(v ?? "").trim();
    if (!name) continue;
    const k = name.toLowerCase();
    const e = by.get(k) || { count: 0, forms: new Map() };
    e.count += 1;
    e.forms.set(name, (e.forms.get(name) || 0) + 1);
    by.set(k, e);
  }
  return [...by.values()]
    .map((e) => ({ name: [...e.forms.entries()].sort((a, b) => b[1] - a[1])[0][0], count: e.count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, max);
}

function facets(contacts) {
  const tags = [];
  const sources = [];
  for (const c of contacts) {
    if (Array.isArray(c.tags)) for (const t of c.tags) tags.push(t);
    if (c.source) sources.push(c.source);
  }
  return { tags: tally(tags, 1000), sources: tally(sources, 200) };
}

/** Only what a bulk dialog, a picker or the Companies tab needs about a contact. */
const COMPACT_FIELDS = ["first_name", "last_name", "name", "full_name", "email", "phone", "company", "business_name", "job_title", "status", "source", "tags", "dnd", "dnd_settings", "assigned_to", "website", "city", "state", "country", "created_date", "sub_account_id"];
function compact(c) {
  const out = { id: c.id };
  for (const f of COMPACT_FIELDS) if (c[f] !== undefined && c[f] !== null && c[f] !== "" && !(Array.isArray(c[f]) && !c[f].length)) out[f] = c[f];
  return out;
}

module.exports = {
  cleanSpec, cleanConditions, buildMatcher, sortContacts, sortKey, duplicateGroups, facets, tally, compact, phoneKey,
  assigneeLabel, resolveAssignee, customFieldTypes, countConditions,
};
