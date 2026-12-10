import { useCallback, useEffect, useState } from "react";
import { subscribeAccount } from "@/lib/contactsApi";
import { listTeamChats } from "@/lib/teamChatApi";

const NONE = { chats: [], unread: 0, loaded: false, failed: false };

/** The signed-in person's team chats, live (the tab's unread count and the Team Chat view). -> { chats, unread, loaded, failed, reload } */
export default function useTeamChats(accountId) {
  const [state, setState] = useState(NONE);
  const reload = useCallback(async () => {
    try {
      const r = await listTeamChats(accountId);
      setState({ ...r, loaded: true, failed: false });
    } catch (err) {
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
