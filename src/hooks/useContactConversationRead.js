/**
 * Read / unread of ONE contact's conversation, for the contact page's conversation panel - the same rules, the same
 * shared writes and the same device storage as the Conversations inbox (lib/conversationReadModel.js,
 * lib/conversationReadStore.js, lib/useConversationState.js), so the header's "Mark as read" / "Mark as unread" does
 * exactly what the inbox's does and the inbox's Unread tab, badges and counts follow it.
 *
 *   const read = useContactConversationRead(accountId, contactId, messages, { open });
 *   read.isUnread / read.unreadMessages
 *   read.toggle()          the header button (toasts like the inbox)
 *   read.markRead() / read.markUnread()   -> resolves to the number of shared writes that failed (null: nothing to do)
 *
 * Opening the conversation does not mark it read (like the inbox and GoHighLevel), unless the person turned on
 * "Mark conversations as read when I open them" (Conversations > Settings): then it is marked read once when `open`.
 * `messages`: the panel's messages (inbox message shape: id, type, direction / isIncoming, timestamp, read,
 * manual_unread_at, automated).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { buildMarkReadWrites, buildMarkUnreadWrites, conversationReadState, manualFlagSeen, receiptAfterReading } from "@/lib/conversationReadModel";
import { effectiveReceipt } from "@/lib/conversationStateModel";
import { useConversationPrefs, useConversationStateDoc, writeConversationRead, writeConversationUnread } from "@/lib/useConversationState";
import {
  loadManualSeen, loadManualUnread, loadReadReceipts, manualSeenKey, manualUnreadKey, readReceiptsKey,
  saveManualSeen, saveManualUnread, saveReadReceipts, writeActivityPatches,
} from "@/lib/conversationReadStore";

const without = (map, id) => {
  if (!(id in map)) return map;
  const next = { ...map };
  delete next[id];
  return next;
};

export default function useContactConversationRead(accountId, contactId, messages = [], { open = false } = {}) {
  const { state, uid } = useConversationStateDoc(accountId, contactId);
  const prefs = useConversationPrefs(uid);
  const [receipts, setReceipts] = useState(() => loadReadReceipts(accountId));
  const [manualLocal, setManualLocal] = useState(() => loadManualUnread(accountId));
  const [manualSeen, setManualSeen] = useState(() => loadManualSeen(accountId));
  // Shared writes that succeeded, shown at once (the live message listener brings the same values a moment later).
  const [overrides, setOverrides] = useState({});

  useEffect(() => {
    setReceipts(loadReadReceipts(accountId));
    setManualLocal(loadManualUnread(accountId));
    setManualSeen(loadManualSeen(accountId));
    setOverrides({});
  }, [accountId, contactId]);

  // The inbox open in another tab marks it read / unread -> this panel follows straight away.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === readReceiptsKey(accountId)) setReceipts(loadReadReceipts(accountId));
      else if (e.key === manualUnreadKey(accountId)) setManualLocal(loadManualUnread(accountId));
      else if (e.key === manualSeenKey(accountId)) setManualSeen(loadManualSeen(accountId));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [accountId]);

  const thread = useMemo(
    () => (Object.keys(overrides).length ? messages.map((m) => (overrides[m.id] ? { ...m, ...overrides[m.id] } : m)) : messages),
    [messages, overrides]
  );
  const readState = useMemo(() => conversationReadState(thread, {
    receipt: effectiveReceipt(receipts[contactId], state, uid),
    localManualAt: manualLocal[contactId] || 0,
    dismissedManualAt: manualSeen[contactId] || 0,
  }), [thread, receipts, manualLocal, manualSeen, contactId, state, uid]);

  const applied = (writes, failed) => {
    const ok = writes.filter((w) => !failed.includes(w));
    if (ok.length) setOverrides((p) => ({ ...p, ...Object.fromEntries(ok.map((w) => [w.id, { ...(p[w.id] || {}), ...w.patch }])) }));
  };

  const markRead = useCallback(async () => {
    if (!contactId) return null;
    const seenUpTo = receiptAfterReading(thread, 0);
    const dismissed = manualFlagSeen(thread, manualLocal[contactId]);
    if (seenUpTo > 0) setReceipts((p) => { const n = { ...p, [contactId]: seenUpTo }; saveReadReceipts(accountId, n); return n; });
    if (dismissed > 0) setManualSeen((p) => { const n = { ...p, [contactId]: dismissed }; saveManualSeen(accountId, n); return n; });
    setManualLocal((p) => { const n = without(p, contactId); if (n !== p) saveManualUnread(accountId, n); return n; });
    if (seenUpTo > 0) writeConversationRead(accountId, contactId, state, seenUpTo);
    const writes = buildMarkReadWrites(thread, new Date().toISOString());
    const failed = await writeActivityPatches(accountId, writes);
    if (failed.length) console.warn("Some read updates could not be saved for the team:", failed.length);
    applied(writes, failed);
    return failed.length;
  }, [accountId, contactId, thread, manualLocal, state]);

  const markUnread = useCallback(async () => {
    if (!contactId) return null;
    const nowMs = Date.now();
    const writes = buildMarkUnreadWrites(thread, nowMs);
    if (!writes.length) return null;
    setReceipts((p) => { const n = without(p, contactId); if (n !== p) saveReadReceipts(accountId, n); return n; });
    writeConversationUnread(accountId, contactId, state);
    const failed = await writeActivityPatches(accountId, writes);
    applied(writes, failed);
    // Anyone who could not save it (read-only access, offline) still gets "unread" on this device.
    setManualLocal((p) => {
      const n = failed.length ? { ...p, [contactId]: nowMs } : without(p, contactId);
      if (n !== p) saveManualUnread(accountId, n);
      return n;
    });
    return failed.length;
  }, [accountId, contactId, thread, state]);

  const toggle = useCallback(async () => {
    if (readState.unread) {
      const failed = await markRead();
      if (failed) toast.warning("Marked as read on this device. The update could not be shared with the team.");
      else toast.success("Marked as read");
    } else {
      const failed = await markUnread();
      if (failed === null) toast.info("This conversation has no messages to mark as unread.");
      else if (failed) toast.warning("Marked as unread on this device only - you don't have permission to share it with the team.");
      else toast.success("Marked as unread");
    }
  }, [readState.unread, markRead, markUnread]);

  // "Mark conversations as read when I open them": once per contact, when the conversation is on screen.
  const autoRead = useRef("");
  useEffect(() => {
    if (!open || !prefs.mark_read_on_open || !contactId || autoRead.current === contactId) return;
    if (!messages.length) return;
    autoRead.current = contactId;
    if (readState.unread) markRead();
  }, [open, prefs.mark_read_on_open, contactId, messages.length, readState.unread, markRead]);

  return { isUnread: readState.unread, unreadMessages: readState.unreadMessages, markRead, markUnread, toggle };
}
