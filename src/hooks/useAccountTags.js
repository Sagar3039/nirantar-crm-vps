import { useEffect, useMemo, useState } from "react";
import { collection, doc, getDoc, getDocs, limit, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { mergeTags, tagKey } from "@/lib/tagNames";

/**
 * The tags a sub-account already has, for the tag suggestions: the saved tag list (SubAccount.tags_meta with colours
 * and parents, and SubAccount.tags, what Settings > Tags keeps) plus the Tag collection (workflow / pipeline tags).
 * That is one document and one small query - never the contacts (a sub-account can have ~79k of them). A page that
 * already holds some contacts' tags (or the server's tag facets) passes them as `extra`; they are added after.
 *
 * Read once per sub-account and kept for a few minutes (several tag boxes on one page share it).
 * -> { tags: [{ name, color?, parent_name? }], loading }
 */
const TTL_MS = 3 * 60 * 1000;
const TAG_DOCS_MAX = 1000;
const cache = new Map(); // accountId -> { at, promise }
const NONE = [];

async function readAccountTags(accountId) {
  const [sub, tagDocs] = await Promise.all([
    getDoc(doc(db, "SubAccount", accountId)).then((s) => (s.exists() ? s.data() : null)).catch(() => null),
    getDocs(query(collection(db, "Tag"), where("sub_account_id", "==", accountId), limit(TAG_DOCS_MAX)))
      .then((s) => s.docs.map((d) => d.data()))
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
  const promise = readAccountTags(accountId).catch(() => []);
  cache.set(accountId, { at: Date.now(), promise });
  return promise;
}

/** Forget the cached list (Settings > Tags changed it, or a test seeds a new one). */
export function forgetAccountTags(accountId) {
  if (accountId) cache.delete(accountId);
  else cache.clear();
}

export default function useAccountTags(accountId, extra) {
  const [state, setState] = useState({ accountId: null, tags: [] });
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    loadAccountTags(accountId).then((tags) => { if (alive) setState({ accountId, tags }); });
    return () => { alive = false; };
  }, [accountId]);
  const saved = state.accountId === accountId ? state.tags : NONE;
  const tags = useMemo(() => {
    if (!Array.isArray(extra) || !extra.length) return saved;
    const metaOf = new Map(saved.map((t) => [tagKey(t.name), t]));
    return mergeTags(saved, extra).map((name) => metaOf.get(tagKey(name)) || { name });
  }, [saved, extra]);
  return { tags, loading: Boolean(accountId) && state.accountId !== accountId };
}
