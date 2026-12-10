import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { subscribeAccount } from "@/lib/contactsApi";
import { useTranslation } from "@/i18n/react";

/**
 * The newest page read again, put behind the older messages already on screen. A gap (more new messages than one page)
 * drops the older ones: "Show older messages" loads them again.
 */
function mergeNewest(shown, page) {
  const first = page.messages[0]?.seq;
  const older = shown.messages.filter((m) => m.seq < first);
  if (!older.length || older[older.length - 1].seq < first - 1) return page;
  return { messages: [...older, ...page.messages], hasMore: shown.hasMore };
}

/**
 * The messages of one open Team Chat / group thread: loaded, live, paged and marked read while on screen.
 * list(accountId, id, { before }) -> { messages (oldest first, with seq), hasMore }; entity: the live event's type.
 */
export default function useThread({ accountId, id, entity, lastRead, list, markRead, onRead }) {
  const { t } = useTranslation("conversations");
  const [shown, setShown] = useState({ messages: [], hasMore: false, loaded: false, failed: false });
  const [loadingMore, setLoadingMore] = useState(false);
  const readUpTo = useRef(lastRead);

  const load = useCallback(async () => {
    try {
      const page = await list(accountId, id);
      setShown((s) => ({ ...mergeNewest(s, page), loaded: true, failed: false }));
    } catch (err) {
      console.warn("Chat thread:", err?.message || err);
      setShown((s) => ({ ...s, loaded: true, failed: !s.messages.length }));
    }
  }, [accountId, id, list]);
  useEffect(() => {
    load();
    return subscribeAccount(accountId, (ev) => { if (ev?.type === "resync" || (ev?.entity_type === entity && ev.entity_id === id)) load(); });
  }, [accountId, id, entity, load]);

  // Read: what is on screen while the window is in front.
  const lastSeq = shown.messages[shown.messages.length - 1]?.seq || 0;
  useEffect(() => {
    const mark = () => {
      if (document.visibilityState === "hidden" || lastSeq <= readUpTo.current) return;
      readUpTo.current = lastSeq;
      markRead(accountId, id, lastSeq).then(onRead).catch((err) => console.warn("Chat read mark:", err?.message || err));
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [accountId, id, lastSeq, markRead, onRead]);

  const older = async () => {
    setLoadingMore(true);
    try {
      const page = await list(accountId, id, { before: shown.messages[0]?.seq });
      setShown((s) => ({ ...s, messages: [...page.messages, ...s.messages], hasMore: page.hasMore }));
    } catch (err) {
      toast.error(err?.message || t("teamChat.errors.load"));
    } finally {
      setLoadingMore(false);
    }
  };
  /** A message just sent or changed here. */
  const put = (m) => setShown((s) => ({ ...s, messages: s.messages.some((x) => x.id === m.id) ? s.messages.map((x) => (x.id === m.id ? m : x)) : [...s.messages, m].sort((a, b) => a.seq - b.seq) }));
  return { shown, loadingMore, load, older, put, readUpTo };
}
