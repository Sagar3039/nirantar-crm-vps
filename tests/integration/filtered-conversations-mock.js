/**
 * Stand-in for src/components/conversations/useFilteredConversations.js in conversations-ux.integration.mjs: what the
 * VPS answers for the Filters drawer (the real query is tested in server/test/conversations.test.js). A test sets
 * globalThis.__fakeFilterMatches = { keys: [...], contacts: [...], hasMore } to play the server; unset = a Firestore
 * sub-account (no server query; the page filters what it has loaded).
 */
const OFF = { keys: null, contacts: [], loading: false, error: "", hasMore: false, loadMore() {} };

export default function useFilteredConversations(accountId, filters, opts = {}) {
  const f = globalThis.__fakeFilterMatches;
  globalThis.__filterHookCalls = [...(globalThis.__filterHookCalls || []).slice(-20), { accountId, filters, myUid: opts.myUid }];
  if (!f || !filters?.conditions?.length) return OFF;
  f.result ||= {
    keys: new Set(f.keys),
    contacts: f.contacts || [],
    loading: false,
    error: "",
    hasMore: Boolean(f.hasMore),
    loadMore: () => { f.loadMoreCalls = (f.loadMoreCalls || 0) + 1; },
  };
  return f.result;
}
