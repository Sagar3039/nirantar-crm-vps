/**
 * Live updates for the VPS screens that used to reload by hand or poll (Sites, Memberships, AI agents, reputation,
 * website chat): the per-sub-account SSE stream (contactsApi.subscribeAccount, shared with contacts) says which
 * record kind changed, and the screen reads its list again (once per burst). Rules: src/lib/liveUpdatesModel.js.
 */
import { useEffect, useRef } from "react";
import { subscribeAccount } from "@/lib/contactsApi";
import { LIVE_ENTITY_TYPES, debounced, wantsEvent } from "@/lib/liveUpdatesModel";

/** onChange(ev) after changes of `kind` records in the sub-account. -> unsubscribe */
export function watchLive(accountId, kind, onChange, { match = null, debounceMs = 400 } = {}) {
  const types = LIVE_ENTITY_TYPES[kind];
  if (!accountId || !types) return () => {};
  const d = debounced(onChange, debounceMs);
  const off = subscribeAccount(accountId, (ev) => { if (wantsEvent(ev, types, match)) d.push(ev); });
  return () => { d.cancel(); off(); };
}

/** Hook form: while `enabled`, calls the latest `onChange` after changes of `kind` records. */
export function useLiveReload(accountId, kind, onChange, { enabled = true, match = null, debounceMs = 400 } = {}) {
  const fn = useRef(onChange);
  fn.current = onChange;
  const matchRef = useRef(match);
  matchRef.current = match;
  useEffect(() => {
    if (!enabled || !accountId) return undefined;
    return watchLive(accountId, kind, (ev) => fn.current?.(ev), { match: matchRef.current ? (ev) => matchRef.current(ev) : null, debounceMs });
  }, [accountId, kind, enabled, debounceMs]);
}
