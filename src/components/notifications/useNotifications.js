import { useCallback, useEffect, useRef, useState } from "react";
import { getDocs, onSnapshot } from "firebase/firestore";
import { feedQuery, toNotification, unreadQuery } from "./notificationsApi";
import { NOTIFICATION_PAGE_SIZE, UNREAD_CAP, mergeLiveWindow, mergePages } from "./notificationUtils";

/** Live ids of the user's unread notifications (capped at UNREAD_CAP + 1, enough for "99+"). */
export function useUnreadIds(uid) {
  const [ids, setIds] = useState([]);
  useEffect(() => {
    if (!uid) {
      setIds([]);
      return undefined;
    }
    return onSnapshot(
      unreadQuery(uid, UNREAD_CAP + 1),
      (snap) => setIds(snap.docs.map((d) => d.id)),
      (err) => console.warn("[notifications] unread count failed:", err?.code || err?.message)
    );
  }, [uid]);
  return ids;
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
 * The Notifications page feed. The first page is live (new notifications appear at the top, read/removed ones update);
 * "Load more" appends older pages with startAfter on created_at desc. mode: "all" | "unread".
 * Returns { items, loading, error, hasMore, loadingMore, loadMore, patchItems, retry }.
 */
export function useNotificationFeed(uid, mode = "all") {
  const [state, setState] = useState({ items: [], loading: true, error: null, hasMore: false });
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const cursorRef = useRef(null); // last DocumentSnapshot fetched (live window, then the last older page)
  const olderLoadedRef = useRef(false);
  const genRef = useRef(0);
  const busyRef = useRef(false);

  useEffect(() => {
    const gen = ++genRef.current;
    cursorRef.current = null;
    olderLoadedRef.current = false;
    busyRef.current = false;
    setLoadingMore(false);
    if (!uid) {
      setState({ items: [], loading: false, error: null, hasMore: false });
      return undefined;
    }
    setState({ items: [], loading: true, error: null, hasMore: false });
    return onSnapshot(
      feedQuery(uid, mode),
      (snap) => {
        if (gen !== genRef.current) return;
        const windowDocs = snap.docs.map(toNotification);
        const removed = snap.docChanges().filter((c) => c.type === "removed").map((c) => toNotification(c.doc));
        if (!olderLoadedRef.current) cursorRef.current = snap.docs[snap.docs.length - 1] || null;
        setState((prev) => ({
          items: mergeLiveWindow(prev.items, windowDocs, removed, NOTIFICATION_PAGE_SIZE),
          loading: false,
          error: null,
          hasMore: olderLoadedRef.current ? prev.hasMore : snap.docs.length >= NOTIFICATION_PAGE_SIZE,
        }));
      },
      (err) => {
        if (gen !== genRef.current) return;
        console.warn(`[notifications] ${mode} feed failed:`, err?.code || err?.message);
        setState((prev) => ({ ...prev, loading: false, error: err || new Error("failed") }));
      }
    );
  }, [uid, mode, attempt]);

  const loadMore = useCallback(async () => {
    if (!uid || !cursorRef.current || busyRef.current) return false;
    const gen = genRef.current;
    busyRef.current = true;
    setLoadingMore(true);
    try {
      const snap = await getDocs(feedQuery(uid, mode, cursorRef.current));
      if (gen !== genRef.current) return false;
      if (snap.docs.length) cursorRef.current = snap.docs[snap.docs.length - 1];
      olderLoadedRef.current = true;
      const page = snap.docs.map(toNotification);
      setState((prev) => ({ ...prev, items: mergePages(prev.items, page), hasMore: snap.docs.length >= NOTIFICATION_PAGE_SIZE }));
      return true;
    } catch (err) {
      console.warn("[notifications] load more failed:", err?.code || err?.message);
      throw err;
    } finally {
      if (gen === genRef.current) {
        busyRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [uid, mode]);

  /** Local edit of the loaded list (optimistic read/unread/remove for pages that are not live). */
  const patchItems = useCallback((fn) => setState((prev) => ({ ...prev, items: fn(prev.items) })), []);

  const retry = useCallback(() => setAttempt((a) => a + 1), []);

  return { ...state, loadingMore, loadMore, patchItems, retry };
}
