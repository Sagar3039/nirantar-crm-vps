/**
 * Keeps the sub-account's tag list (SubAccount.tags_meta + SubAccount.tags, what Settings > Tags shows and what the tag
 * boxes suggest) in step with the tags put on contacts. A tag added to a contact from ANY source - the contact form,
 * bulk tag jobs, CSV import, workflow Add tag, the public API, lead ads, inbound triggers - is added to the list the
 * moment the contact is written, so it is suggested next time without opening Settings > Tags.
 *
 * Runs from the Contact audit trigger (wave/audit.js auditContactWrite), which already gets every Contact write: no new
 * Cloud Function.
 *
 * Cost per Contact write
 *   - no tag added by the write (most writes): nothing read or written, pure compare of before/after.
 *   - tags added that this instance already knows the sub-account has (cache, KNOWN_TTL_MS): nothing read or written.
 *   - otherwise: one SubAccount read; and only when a tag really is new, one transaction (read + write) that appends it.
 *   Concurrent writes in one instance share one read per sub-account (in-flight promise), so an import writing
 *   thousands of contacts with the same tags costs about one SubAccount read per instance per KNOWN_TTL_MS, plus one
 *   write per genuinely new tag set.
 *
 * Names are compared like src/lib/tagNames.js: trimmed, single-spaced, ignoring case; an existing spelling is kept.
 */
const KNOWN_TTL_MS = 5 * 60 * 1000;
/** tags_meta lives inside the SubAccount document (1 MiB max): stop adding past this many tags. */
const MAX_LIST_TAGS = 2000;
const DEFAULT_TAG_COLOR = "#64748B";

const cleanTagName = (t) => (typeof t === "string" || typeof t === "number" ? String(t).trim().replace(/\s+/g, " ") : "");
const tagKey = (t) => cleanTagName(t).toLowerCase();

/** A contact's tags as clean names, once each (first spelling). Accepts an array or "a, b" text. */
function contactTags(tags) {
  const list = Array.isArray(tags) ? tags : typeof tags === "string" ? tags.split(/[,;]/) : [];
  const seen = new Set();
  const out = [];
  for (const t of list) {
    const name = cleanTagName(t);
    const key = name.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** Tags on `after` that were not on `before` (compared ignoring case and spaces). */
function addedTags(before, after) {
  if (!after) return [];
  const had = new Set(contactTags(before?.tags).map(tagKey));
  return contactTags(after.tags).filter((t) => !had.has(tagKey(t)));
}

/** The keys of the tags a SubAccount document lists (tags_meta names and tags). */
function listedKeys(sub) {
  const keys = new Set();
  for (const m of Array.isArray(sub?.tags_meta) ? sub.tags_meta : []) {
    const k = tagKey(m && typeof m === "object" ? m.name : m);
    if (k) keys.add(k);
  }
  for (const t of Array.isArray(sub?.tags) ? sub.tags : []) {
    const k = tagKey(t);
    if (k) keys.add(k);
  }
  return keys;
}

/** A tags_meta entry for a new tag, the shape Settings > Tags (TagsManager) keeps. */
function metaEntry(name, nowIso, rand = Math.random) {
  return {
    id: `tag_${Date.parse(nowIso) || Date.now()}_${rand().toString(36).substring(2, 6)}`,
    name,
    color: DEFAULT_TAG_COLOR,
    parent_id: null,
    parent_name: "",
    description: "",
    category_id: null,
    category_name: "",
    contact_count: 0,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

/**
 * The SubAccount patch that adds `names` not yet in `sub`'s list, or null when all are there (or the list is full).
 * Existing entries are kept as they are (colours, parents, ids); new ones are appended.
 */
function listPatch(sub, names, nowIso = new Date().toISOString(), { max = MAX_LIST_TAGS } = {}) {
  if (!sub) return null;
  const keys = listedKeys(sub);
  const fresh = [];
  for (const n of names) {
    const name = cleanTagName(n);
    const k = name.toLowerCase();
    if (!k || keys.has(k)) continue;
    keys.add(k);
    fresh.push(name);
  }
  if (!fresh.length) return null;
  const meta = Array.isArray(sub.tags_meta) ? sub.tags_meta : [];
  const tags = Array.isArray(sub.tags) ? sub.tags : [];
  const room = Math.max(0, max - Math.max(meta.length, tags.length));
  const add = fresh.slice(0, room);
  if (!add.length) return null;
  return {
    added: add,
    patch: {
      tags_meta: [...meta, ...add.map((n) => metaEntry(n, nowIso))],
      tags: [...tags, ...add.filter((n) => !tags.some((t) => tagKey(t) === tagKey(n)))],
    },
  };
}

/**
 * createAccountTagList({ db }) -> { onContactWrite(before, after), forget(subAccountId?) }
 * `db` is a firebase-admin Firestore (or a fake with collection().doc().get() and runTransaction()).
 */
function createAccountTagList({ db, now = () => Date.now(), ttlMs = KNOWN_TTL_MS, max = MAX_LIST_TAGS } = {}) {
  const known = new Map(); // subAccountId -> { at, keys: Set }
  const loading = new Map(); // subAccountId -> Promise<Set>

  const remember = (id, keys) => {
    const hit = known.get(id);
    if (hit && now() - hit.at < ttlMs) { for (const k of keys) hit.keys.add(k); return hit.keys; }
    const entry = { at: now(), keys: new Set(keys) };
    known.set(id, entry);
    return entry.keys;
  };

  const knownKeys = (id) => {
    const hit = known.get(id);
    if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.keys);
    if (loading.has(id)) return loading.get(id);
    const p = db.collection("SubAccount").doc(id).get()
      .then((snap) => remember(id, snap.exists ? listedKeys(snap.data()) : []))
      .finally(() => loading.delete(id));
    loading.set(id, p);
    return p;
  };

  const adding = new Map(); // `${id}|${key}` -> Promise (one transaction per new tag per instance at a time)

  async function addToList(id, names) {
    const ref = db.collection("SubAccount").doc(id);
    let added = [];
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) { added = []; return; }
      const sub = snap.data();
      remember(id, listedKeys(sub));
      const out = listPatch(sub, names, new Date(now()).toISOString(), { max });
      added = out ? out.added : [];
      if (out) tx.update(ref, out.patch);
    });
    remember(id, names.map(tagKey));
    return added;
  }

  /** Adds the tags this write put on the contact to its sub-account's list. -> the names added ([] mostly). */
  async function onContactWrite(before, after) {
    const id = String(after?.sub_account_id || after?.account_id || "").trim();
    if (!id || id.includes("/")) return [];
    const names = addedTags(before, after);
    if (!names.length) return [];
    let keys = known.get(id);
    keys = keys && now() - keys.at < ttlMs ? keys.keys : null;
    if (keys && names.every((n) => keys.has(tagKey(n)))) return [];
    keys = await knownKeys(id);
    const missing = names.filter((n) => !keys.has(tagKey(n)));
    if (!missing.length) return [];
    const flight = `${id}|${missing.map(tagKey).sort().join("|")}`;
    if (adding.has(flight)) { await adding.get(flight); return []; }
    const p = addToList(id, missing).finally(() => adding.delete(flight));
    adding.set(flight, p);
    return p;
  }

  return {
    onContactWrite,
    forget(id) { if (id) known.delete(id); else known.clear(); },
  };
}

let _default = null;
/** The instance-wide list keeper (one cache per Cloud Functions instance). */
function defaultAccountTagList() {
  if (!_default) _default = createAccountTagList({ db: require("../lib/admin").db });
  return _default;
}

module.exports = {
  KNOWN_TTL_MS, MAX_LIST_TAGS, cleanTagName, tagKey, contactTags, addedTags, listedKeys, metaEntry, listPatch,
  createAccountTagList, defaultAccountTagList,
};
