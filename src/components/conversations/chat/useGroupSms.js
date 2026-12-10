import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeAccount } from "@/lib/contactsApi";
import { getGroupSmsSettings, listGroups } from "@/lib/groupSmsApi";

const NONE = { enabled: false, numbers: [], threads: [], unread: 0, loaded: false, failed: false };

/** The sub-account's group texts, live. -> { enabled, numbers, threads, unread, loaded, failed, reload } */
export default function useGroupSms(accountId) {
  const [state, setState] = useState(NONE);
  const current = useRef(accountId);
  current.current = accountId; // an answer that comes after switching sub-account is dropped
  const reload = useCallback(async () => {
    try {
      const [s, l] = await Promise.all([getGroupSmsSettings(accountId), listGroups(accountId)]);
      if (current.current !== accountId) return;
      setState({ enabled: s?.enabled === true, numbers: s?.numbers || [], threads: l?.threads || [], unread: l?.unread || 0, loaded: true, failed: false });
    } catch (err) {
      if (current.current !== accountId) return;
      console.warn("Group messages:", err?.message || err);
      setState((p) => ({ ...p, loaded: true, failed: true }));
    }
  }, [accountId]);
  useEffect(() => {
    setState(NONE);
    if (!accountId) return undefined;
    let timer = null;
    reload();
    const off = subscribeAccount(accountId, (ev) => {
      if (ev?.type !== "resync" && ev?.entity_type !== "group_sms") return;
      clearTimeout(timer);
      timer = setTimeout(reload, 150);
    });
    return () => { clearTimeout(timer); off(); };
  }, [accountId, reload]);
  return { ...state, reload };
}
