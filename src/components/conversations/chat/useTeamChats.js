import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeAccount } from "@/lib/contactsApi";
import { listTeamChats } from "@/lib/teamChatApi";

const NONE = { chats: [], unread: 0, loaded: false, failed: false };

/** The signed-in person's team chats, live (the tab's unread count and the Team Chat view). -> { chats, unread, loaded, failed, reload } */
export default function useTeamChats(accountId) {
  const [state, setState] = useState(NONE);
  const current = useRef(accountId);
  current.current = accountId; // an answer that comes after switching sub-account is dropped
  const reload = useCallback(async () => {
    try {
      const r = await listTeamChats(accountId);
      if (current.current !== accountId) return;
      setState({ chats: r?.chats || [], unread: r?.unread || 0, loaded: true, failed: false });
    } catch (err) {
      if (current.current !== accountId) return;
      console.warn("Team chats:", err?.message || err);
      setState((s) => ({ ...s, loaded: true, failed: true }));
    }
  }, [accountId]);
  useEffect(() => {
    setState(NONE);
    if (!accountId) return undefined;
    let timer = null;
    reload();
    const off = subscribeAccount(accountId, (ev) => {
      if (ev?.type !== "resync" && ev?.entity_type !== "team_chat") return;
      clearTimeout(timer);
      timer = setTimeout(reload, 150);
    });
    return () => { clearTimeout(timer); off(); };
  }, [accountId, reload]);
  return { ...state, reload };
}
