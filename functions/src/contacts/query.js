/**
 * contactsQuery: the Contacts list of a LARGE sub-account (thousands to hundreds of thousands of contacts).
 *
 * The browser used to download every contact to search, filter and sort them; 78,000 of them froze the tab. Small
 * sub-accounts still work that way. For large ones the browser reads plain pages straight from Firestore
 * (src/lib/contactsData.js) and asks this callable for everything that needs to look at all of them:
 *   contactsQuery({ action, accountId, ... })
 *     page       { spec, page, pageSize }        -> { total, contacts (full documents), page }
 *     ids        { spec }                        -> { total, ids }            "Select all 78,883"
 *     rows       { spec | ids, offset, limit }   -> { total, rows (compact), next }   bulk dialogs, Companies
 *     full       { spec | ids, offset, limit }   -> { total, contacts, next } CSV export
 *     counts     { lists: [SmartList id], specs: [spec] } -> { lists: { id: n }, specs: [n], total }
 *     facets     {}                              -> { tags: [{ name, count }], sources: [...] }
 *     duplicates { limit }                       -> { total, groups: [{ key, reason, contacts }] }
 *     warm       {}                              -> starts reading the contacts, so the first search is quick
 * spec: see listModel.cleanSpec (the same rules the browser applies to a small list).
 *
 * The contacts of a sub-account are kept in this instance's memory: read once (16 ranges in parallel), then kept fresh
 * with the few documents updated since (updated_at) and checked against the live count; a mismatch or 30 minutes reads
 * them again. Rows a person sees are always re-read from Firestore, so a page never shows stale values.
 * Who may ask: whoever may read the sub-account's contacts in the app (guard.requireAccountAccess = canReadTenantDoc).
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { FieldPath } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const guard = require("../lib/guard");
const model = require("./listModel");

const FULL_MAX_AGE_MS = 30 * 60 * 1000;
const CHECK_EVERY_MS = 15 * 1000;
const FORCED_MIN_MS = 10 * 1000;
const DELTA_MAX = 2000;
const MAX_TABLES = 3;
const MAX_PAGE_SIZE = 100;
const MAX_ROWS = 10000;
const MAX_FULL = 1000;
const MAX_IDS = 300000;
const RESULT_CACHE = 30;

// Document ids are random letters and digits: these cut them into about equal ranges that are read in parallel.
const RANGE_STARTS = ["", "4", "8", "C", "G", "K", "O", "S", "W", "a", "e", "i", "m", "q", "u", "y"];
const DROP = new Set(["import_file", "created_by_name", "created_by_id", "created_by", "actor_stamp", "last_actor"]);

const slim = (id, data) => {
  const out = { id };
  for (const k of Object.keys(data)) if (!DROP.has(k)) out[k] = data[k];
  return out;
};

const byAccount = (accountId) => db.collection("Contact").where("sub_account_id", "==", accountId);

async function readAll(accountId, total) {
  const rows = new Map();
  const keep = (snap) => snap.docs.forEach((d) => rows.set(d.id, slim(d.id, d.data())));
  if (total !== null && total <= 3000) {
    keep(await byAccount(accountId).get());
    return rows;
  }
  await Promise.all(RANGE_STARTS.map(async (from, i) => {
    let q = byAccount(accountId).orderBy(FieldPath.documentId());
    if (from) q = q.startAt(from);
    if (i < RANGE_STARTS.length - 1) q = q.endBefore(RANGE_STARTS[i + 1]);
    keep(await q.get());
  }));
  return rows;
}

const countOf = async (accountId) => {
  try {
    return (await byAccount(accountId).count().get()).data().count;
  } catch {
    return null;
  }
};

const tables = new Map(); // accountId -> { rows: Map, loadedAt, checkedAt, newest, version, results: Map, loading }

const newestOf = (rows) => {
  let max = "";
  for (const r of rows.values()) if (typeof r.updated_at === "string" && r.updated_at > max) max = r.updated_at;
  return max;
};

async function loadTable(accountId) {
  const total = await countOf(accountId);
  const rows = await readAll(accountId, total);
  const now = Date.now();
  return { rows, loadedAt: now, checkedAt: now, newest: newestOf(rows), version: now, results: new Map(), meta: null };
}

/** Applies what changed since the last look. False: too much changed (or it can't be told) - read everything again. */
async function refreshTable(accountId, t) {
  if (!t.newest) return false;
  let snap;
  try {
    snap = await byAccount(accountId).where("updated_at", ">", t.newest).limit(DELTA_MAX + 1).get();
  } catch {
    return false;
  }
  if (snap.size > DELTA_MAX) return false;
  snap.docs.forEach((d) => t.rows.set(d.id, slim(d.id, d.data())));
  if (snap.size) {
    t.newest = newestOf(t.rows);
    t.version += 1;
    t.results.clear();
  }
  const total = await countOf(accountId);
  if (total !== null && total !== t.rows.size) return false; // contacts were added without updated_at, or deleted
  t.checkedAt = Date.now();
  return true;
}

/** The sub-account's contacts (Map id -> contact), fresh to within CHECK_EVERY_MS. `fresh`: read again now. */
async function tableFor(accountId, { fresh = false } = {}) {
  const held = tables.get(accountId);
  if (held?.loading) return held.loading;
  const now = Date.now();
  const usable = held && now - held.loadedAt < FULL_MAX_AGE_MS && !(fresh && now - held.loadedAt > FORCED_MIN_MS);
  if (usable && now - held.checkedAt < CHECK_EVERY_MS) return held;
  const work = (async () => {
    if (usable && (await refreshTable(accountId, held))) return held;
    return loadTable(accountId);
  })();
  tables.set(accountId, { ...(held || {}), loading: work });
  try {
    const t = await work;
    delete t.loading;
    tables.delete(accountId); // re-inserted last: the Map's order is the order of use
    tables.set(accountId, t);
    while (tables.size > MAX_TABLES) tables.delete(tables.keys().next().value);
    return t;
  } catch (err) {
    if (held?.rows) tables.set(accountId, { ...held, loading: undefined });
    else tables.delete(accountId);
    throw err;
  }
}

/** Custom field types, team members and (when asked for) the saved list a spec needs. */
async function contextFor(accountId, t, spec) {
  if (!t.meta || Date.now() - t.meta.at > 5 * 60 * 1000) {
    const [fields, members] = await Promise.all([
      db.collection("CustomField").where("sub_account_id", "==", accountId).get().then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))).catch(() => []),
      teamOf(accountId),
    ]);
    // Older imports stored a custom value under the field's name instead of its id: read both.
    const alt = fields.filter((f) => f.field_name).map((f) => [f.id, f.field_name]);
    t.meta = { at: Date.now(), types: model.customFieldTypes(fields), members, alt };
  }
  const used = JSON.stringify([spec.conditions || null]);
  let list = null;
  if (spec.listId) {
    const snap = await db.collection("SmartList").doc(spec.listId).get();
    if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "This smart list no longer exists.");
    list = { id: snap.id, ...snap.data() };
  }
  const refs = used + JSON.stringify(list?.filters || null);
  for (const [id, name] of t.meta.alt) {
    if (!refs.includes(`custom.${id}`)) continue;
    for (const r of t.rows.values()) {
      const cf = r.custom_fields;
      if (cf && cf[id] === undefined && cf[name] !== undefined) cf[id] = cf[name];
    }
  }
  return { list, types: t.meta.types, members: t.meta.members };
}

async function teamOf(accountId) {
  try {
    const [assigned, sub] = await Promise.all([
      db.collection("Users").where("assigned_subaccounts", "array-contains", accountId).get(),
      db.collection("SubAccount").doc(accountId).get(),
    ]);
    const agencyId = sub.exists ? sub.data().agency_id : null;
    const owners = agencyId ? await db.collection("Users").where("agency_id", "==", agencyId).get().catch(() => null) : null;
    const out = new Map();
    for (const d of [...assigned.docs, ...(owners ? owners.docs : [])]) {
      const u = d.data();
      out.set(d.id, { id: d.id, email: u.email || "", name: u.full_name || u.display_name || u.name || "" });
    }
    return [...out.values()];
  } catch {
    return [];
  }
}

/** Ids of the contacts in the list, in order (kept for the next page of the same list). */
async function resultIds(accountId, t, spec) {
  const key = JSON.stringify(spec);
  const ctx = await contextFor(accountId, t, spec);
  const listStamp = ctx.list ? JSON.stringify([ctx.list.filters || null, ctx.list.updated_at || null, ctx.list.import_list || null, (ctx.list.contact_ids || []).length]) : "";
  const hit = t.results.get(key);
  // "within the last N days" moves with the clock: a kept result is used for two minutes at most.
  if (hit && hit.listStamp === listStamp && Date.now() - hit.at < 2 * 60 * 1000) return hit.ids;
  const test = model.buildMatcher(spec, ctx);
  const matched = [];
  for (const r of t.rows.values()) if (test(r)) matched.push(r);
  const ids = model.sortContacts(matched, spec, ctx.members).map((r) => r.id);
  t.results.delete(key);
  t.results.set(key, { ids, at: Date.now(), listStamp });
  while (t.results.size > RESULT_CACHE) t.results.delete(t.results.keys().next().value);
  return ids;
}

/** Full, current documents for these ids (deleted ones and other sub-accounts' are left out). */
async function readDocs(accountId, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 300) {
    const refs = ids.slice(i, i + 300).map((id) => db.collection("Contact").doc(id));
    const snaps = typeof db.getAll === "function" ? await db.getAll(...refs) : await Promise.all(refs.map((r) => r.get()));
    for (const s of snaps) if (s.exists && s.data().sub_account_id === accountId) out.push({ id: s.id, ...s.data() });
  }
  return out;
}

const toInt = (v, min, max, def) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

const cleanIds = (ids) => [...new Set((Array.isArray(ids) ? ids : []).map((x) => String(x || "").trim()).filter((x) => x && !x.includes("/")))].slice(0, MAX_ROWS);

/** Firestore Timestamps become ISO text: a callable can't send them as they are. */
function plain(v) {
  if (v === null || v === undefined || typeof v !== "object") return v;
  if (typeof v.toDate === "function") return v.toDate().toISOString();
  if (Array.isArray(v)) return v.map(plain);
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = plain(x);
  return out;
}

async function handle(data, accountId) {
  const d = data || {};
  const fresh = d.fresh === true;

  if (d.action === "warm") {
    const t = await tableFor(accountId);
    return { ready: true, total: t.rows.size };
  }

  // Chosen contacts: no need to look at the others.
  if ((d.action === "rows" || d.action === "full") && Array.isArray(d.ids)) {
    const docs = await readDocs(accountId, cleanIds(d.ids).slice(0, d.action === "full" ? MAX_FULL : MAX_ROWS));
    return d.action === "full" ? { total: docs.length, contacts: plain(docs), next: null } : { total: docs.length, rows: docs.map((c) => plain(model.compact(c))), next: null };
  }

  const spec = model.cleanSpec(d.spec);
  const t = await tableFor(accountId, { fresh });

  switch (d.action) {
    case "page": {
      const size = toInt(d.pageSize, 1, MAX_PAGE_SIZE, 20);
      const ids = await resultIds(accountId, t, spec);
      const pages = Math.max(1, Math.ceil(ids.length / size));
      const page = toInt(d.page, 1, pages, 1);
      const contacts = await readDocs(accountId, ids.slice((page - 1) * size, page * size));
      return { total: ids.length, page, contacts: plain(contacts) };
    }
    case "ids": {
      const ids = await resultIds(accountId, t, spec);
      return { total: ids.length, ids: ids.slice(0, MAX_IDS) };
    }
    case "rows": {
      const ids = await resultIds(accountId, t, spec);
      const offset = toInt(d.offset, 0, ids.length, 0);
      const limit = toInt(d.limit, 1, MAX_ROWS, MAX_ROWS);
      const part = ids.slice(offset, offset + limit);
      return { total: ids.length, rows: part.map((id) => plain(model.compact(t.rows.get(id)))), next: offset + part.length < ids.length ? offset + part.length : null };
    }
    case "full": {
      const ids = await resultIds(accountId, t, spec);
      const offset = toInt(d.offset, 0, ids.length, 0);
      const limit = toInt(d.limit, 1, MAX_FULL, MAX_FULL);
      const part = ids.slice(offset, offset + limit);
      return { total: ids.length, contacts: plain(await readDocs(accountId, part)), next: offset + part.length < ids.length ? offset + part.length : null };
    }
    case "counts": {
      const lists = {};
      for (const id of (Array.isArray(d.lists) ? d.lists : []).slice(0, 100).map(String)) {
        try {
          lists[id] = (await resultIds(accountId, t, model.cleanSpec({ listId: id }))).length;
        } catch (err) {
          if (err?.code !== "not-found") throw err;
        }
      }
      const specs = [];
      for (const s of (Array.isArray(d.specs) ? d.specs : []).slice(0, 20)) specs.push((await resultIds(accountId, t, model.cleanSpec(s))).length);
      return { total: t.rows.size, lists, specs };
    }
    case "facets":
      return { total: t.rows.size, ...model.facets(t.rows.values()) };
    case "duplicates": {
      const groups = model.duplicateGroups([...t.rows.values()]);
      const shown = groups.slice(0, toInt(d.limit, 1, 200, 100));
      const docs = new Map((await readDocs(accountId, shown.flatMap((g) => g.contacts.slice(0, 20).map((c) => c.id)))).map((c) => [c.id, c]));
      return {
        total: groups.length,
        groups: shown.map((g) => ({ key: g.key, reason: g.reason, size: g.contacts.length, contacts: plain(g.contacts.map((c) => docs.get(c.id)).filter(Boolean)) })).filter((g) => g.contacts.length > 1),
      };
    }
    default:
      throw new HttpsError("invalid-argument", "Unknown action.");
  }
}

async function handleContactsQuery(request) {
  const accountId = await guard.requireAccountAccess(request, request.data?.accountId);
  return handle(request.data, accountId);
}

const contactsQuery = onCall({ timeoutSeconds: 120, memory: "2GiB", maxInstances: 4, concurrency: 20 }, handleContactsQuery);

module.exports = { contactsQuery, handleContactsQuery, handle, tableFor, _tables: tables, MAX_IDS, RANGE_STARTS };
