import { useEffect, useMemo, useState } from "react";
import { collection, doc, getDoc, getDocs, limit, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { accountOnVps, vpsList } from "@/lib/vpsRecords";
import { mergeTags, tagKey, withAddedTags } from "@/lib/tagNames";

/**
 * The tags a sub-account already has, for the tag suggestions: the saved tag list (SubAccount.tags_meta with colours
 * and parents, and SubAccount.tags, what Settings > Tags keeps) plus the Tag collection (workflow / pipeline tags).
 * That is one document and one small query - never the contacts (a sub-account can have ~79k of them). A page that
 * already holds some contacts' tags (or the server's tag facets) passes them as `extra`; they are added after.
 *
 * Read once per sub-account and kept for a few minutes (several tag boxes on one page share it).
 * -> { tags: [{ name, color?, parent_name? }], loading }
 *
 * New tags: the server adds a tag put on a contact to the saved list (functions/src/contacts/accountTagList.js, from
 * the Contact audit trigger). So it is suggested at once in this tab too, a tag added in a tag box is remembered here
 * (rememberAccountTags - TagSuggestInput calls it) and every open tag box of that sub-account lists it straight away.
 */
const TTL_MS = 3 * 60 * 1000;
const TAG_DOCS_MAX = 1000;
const cache = new Map(); // accountId -> { at, promise }
const local = new Map(); // accountId -> names added in this tab (kept until the tab closes; deduped against the list)
const listeners = new Set(); // (accountId) => void
const owners = new WeakMap(); // a tags array this hook returned -> its accountId (so a tag box knows whose tags it has)
const NONE = [];

async function readAccountTags(accountId) {
  const [sub, tagDocs] = await Promise.all([
    getDoc(doc(db, "SubAccount", accountId)).then((s) => (s.exists() ? s.data() : null)).catch(() => null),
    // the tag list: the VPS's account_tags for a sub-account on the VPS (GET /tags), else the Tag collection
    (accountOnVps(accountId)
      ? vpsList(accountId, "Tag", {})
      : getDocs(query(collection(db, "Tag"), where("sub_account_id", "==", accountId), limit(TAG_DOCS_MAX))).then((s) => s.docs.map((d) => d.data())))
      .catch(() => []),
  ]);
  const meta = (Array.isArray(sub?.tags_meta) ? sub.tags_meta : []).filter((m) => m && typeof m.name === "string");
  const byKey = new Map(meta.map((m) => [tagKey(m.name), m]));
  return mergeTags(meta, Array.isArray(sub?.tags) ? sub.tags : [], tagDocs).map((name) => {
    const m = byKey.get(tagKey(name));
    return m ? { name, color: m.color, parent_name: m.parent_name || "" } : { name };
  });
}

export function loadAccountTags(accountId, { fresh = false } = {}) {
  if (!accountId) return Promise.resolve([]);
  const hit = cache.get(accountId);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const promise = readAccountTags(accountId).catch(() => []).then((tags) => withAddedTags(tags, local.get(accountId)));
  cache.set(accountId, { at: Date.now(), promise });
  return promise;
}

/** Forget the cached list (Settings > Tags changed it, or a test seeds a new one). */
export function forgetAccountTags(accountId) {
  if (accountId) { cache.delete(accountId); local.delete(accountId); } else { cache.clear(); local.clear(); }
}

/**
 * A tag (or tags) just added in this tab: suggested from now on in every tag box of that sub-account, without waiting
 * for the server to add it to the saved list or for the cache to expire. Known tags change nothing.
 */
export function rememberAccountTags(accountId, names) {
  if (!accountId) return;
  const before = local.get(accountId) || [];
  const next = mergeTags(before, Array.isArray(names) ? names : [names]);
  if (next.length === before.length) return;
  local.set(accountId, next);
  const hit = cache.get(accountId);
  if (hit) cache.set(accountId, { at: hit.at, promise: hit.promise.then((tags) => withAddedTags(tags, next)) });
  for (const fn of listeners) fn(accountId);
}

/**
 * The sub-account whose tags `tags` are: an array useAccountTags returned, or a list holding its records. Else null.
 */
export function accountOfTags(tags) {
  if (!tags || typeof tags !== "object") return null;
  if (owners.has(tags)) return owners.get(tags);
  if (!Array.isArray(tags)) return null;
  for (const t of tags) if (t && typeof t === "object" && owners.has(t)) return owners.get(t);
  return null;
}

export default function useAccountTags(accountId, extra) {
  const [state, setState] = useState({ accountId: null, tags: [] });
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    loadAccountTags(accountId).then((tags) => { if (alive) setState({ accountId, tags }); });
    return () => { alive = false; };
  }, [accountId]);
  const [added, setAdded] = useState(0);
  useEffect(() => {
    if (!accountId) return undefined;
    const fn = (id) => { if (id === accountId) setAdded((n) => n + 1); };
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, [accountId]);
  const saved = state.accountId === accountId ? state.tags : NONE;
  const tags = useMemo(() => {
    const mine = accountId ? withAddedTags(saved, local.get(accountId)) : saved;
    const out = !Array.isArray(extra) || !extra.length
      ? mine
      : (() => {
        const metaOf = new Map(mine.map((t) => [tagKey(t.name), t]));
        return mergeTags(mine, extra).map((name) => metaOf.get(tagKey(name)) || { name });
      })();
    if (accountId && out !== NONE) {
      owners.set(out, accountId);
      // Pages pass on lists built from these records ([...listed, ...tags]): the records say whose they are too.
      for (const t of out) if (t && typeof t === "object") owners.set(t, accountId);
    }
    return out;
    // `added` re-runs this when a tag box of this sub-account remembers a new tag.
  },[saved, extra, accountId, added]);
  return { tags, loading: Boolean(accountId) && state.accountId !== accountId };
}
