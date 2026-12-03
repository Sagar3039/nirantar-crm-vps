/**
 * The conversations that match the inbox's Filters drawer, found by the VPS (every conversation of the sub-account,
 * paged 200 at a time - never every contact). Firestore sub-accounts have no such query: `enabled` is false and the
 * page filters what it has loaded (src/lib/conversationContactFilters.js matchesContactFilters).
 *
 *   const matches = useFilteredConversations(accountId, filters, { enabled, myUid });
 *   matches.keys        Set of conversation keys (contact id, or n:<digits>) found so far, or null (no filters / off)
 *   matches.contacts    their contacts as the server returned them (to add to the inbox's contact book)
 *   matches.loading / error / hasMore / loadMore()
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { listConversationsPage } from "@/lib/conversationsApi";
import { contactFilterQuery, hasContactFilters } from "@/lib/conversationContactFilters";

const PAGE = 200;
const idle = { keys: null, contacts: [], loading: false, error: "", cursor: null };

export default function useFilteredConversations(accountId, filters, { enabled = true, myUid = null } = {}) {
  const [s, setS] = useState(idle);
  const query = enabled && hasContactFilters(filters) ? JSON.stringify(contactFilterQuery(filters, { myUid })) : "";
  const run = useRef(0);

  const fetchPage = useCallback(async (cursor, mine) => {
    setS((p) => ({ ...p, loading: true, error: "" }));
    try {
      const r = await listConversationsPage(accountId, JSON.parse(query), { cursor, limit: PAGE });
      if (run.current !== mine) return;
      setS((p) => {
        const keys = new Set(cursor ? p.keys || [] : []);
        r.conversations.forEach((c) => keys.add(c.id));
        const found = r.conversations.map((c) => c.contact).filter(Boolean);
        return { keys, contacts: cursor ? [...p.contacts, ...found] : found, loading: false, error: "", cursor: r.nextCursor };
      });
    } catch (err) {
      if (run.current !== mine) return;
      setS((p) => ({ ...p, loading: false, error: err?.message || "error" }));
    }
  }, [accountId, query]);

  useEffect(() => {
    const mine = ++run.current;
    if (!query || !accountId) { setS(idle); return; }
    setS({ ...idle, keys: new Set(), loading: true });
    fetchPage(null, mine);
  }, [accountId, query, fetchPage]);

  const loadMore = useCallback(() => {
    if (s.loading || !s.cursor) return;
    fetchPage(s.cursor, run.current);
  }, [s.loading, s.cursor, fetchPage]);

  return { keys: s.keys, contacts: s.contacts, loading: s.loading, error: s.error, hasMore: Boolean(s.cursor), loadMore };
}
