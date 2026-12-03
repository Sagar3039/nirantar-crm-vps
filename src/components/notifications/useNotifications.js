import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mergeSources, pollVps, vpsFeedPage, vpsUnreadIds } from "./notificationsApi";
import { NOTIFICATION_PAGE_SIZE, UNREAD_CAP } from "./notificationUtils";

/** Live ids of the user's unread notifications (capped at UNREAD_CAP + 1, enough for "99+"). */
export function useUnreadIds(uid) {
  const [ids, setIds] = useState([]); // polled (server/src/admin/notifications.js)
  useEffect(() => {
    setIds([]);
    if (!uid) return undefined;
    return pollVps(async () => setIds(await vpsUnreadIds()));
  }, [uid]);
  return useMemo(() => ids.slice(0, UNREAD_CAP + 1), [ids]);
}

/** Re-renders every `ms` while `active`, so "5m ago" labels keep up. Returns the current time. */
export function useNow(ms = 60_000, active = true) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms, active]);
  return now;
}

/**
 * The Notifications page feed: the first page polled (new notifications appear at the top), "Load more" appends older
 * pages by cursor. mode: "all" | "unread". Returns { items, loading, error, hasMore, loadingMore, loadMore, patchItems, retry }.
 */
export function useNotificationFeed(uid, mode = "all") {
  const [state, setState] = useState({ items: [], cursor: null, more: false, loading: true, error: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const olderRef = useRef(false);
  const busyRef = useRef(false);

  useEffect(() => {
    olderRef.current = false;
    setLoadingMore(false);
    if (!uid) {
      setState({ items: [], cursor: null, more: false, loading: false, error: null });
      return undefined;
    }
    setState({ items: [], cursor: null, more: false, loading: true, error: null });
    let first = true;
    return pollVps(async () => {
      try {
        const page = await vpsFeedPage(mode, null, NOTIFICATION_PAGE_SIZE);
        setState((prev) => {
          if (!olderRef.current) return { items: page.items, cursor: page.cursor, more: Boolean(page.cursor), loading: false, error: null };
          const fresh = new Map(page.items.map((n) => [n.id, n]));
          return { ...prev, items: mergeSources(prev.items.filter((n) => !fresh.has(n.id)), page.items), loading: false, error: null };
        });
      } catch (err) {
        if (first) setState((prev) => ({ ...prev, loading: false, error: err || new Error("failed") }));
        throw err;
      } finally {
        first = false;
      }
    });
  }, [uid, mode, attempt]);

  const loadMore = useCallback(async () => {
    if (!uid || !state.more || !state.cursor || busyRef.current) return false;
    busyRef.current = true;
    setLoadingMore(true);
    try {
      const page = await vpsFeedPage(mode, state.cursor, NOTIFICATION_PAGE_SIZE);
      olderRef.current = true;
      setState((prev) => ({ ...prev, items: mergeSources(prev.items, page.items), cursor: page.cursor, more: Boolean(page.cursor) }));
      return true;
    } finally {
      busyRef.current = false;
      setLoadingMore(false);
    }
  }, [uid, mode, state.more, state.cursor]);

  /** Local edit of the loaded list (optimistic read/unread/remove). */
  const patchItems = useCallback((fn) => setState((prev) => ({ ...prev, items: fn(prev.items) })), []);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  return { items: state.items, loading: state.loading, error: state.error, hasMore: state.more, loadingMore, loadMore, patchItems, retry };
}
