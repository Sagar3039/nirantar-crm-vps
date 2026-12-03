/**
 * What this browser keeps about read / unread (see conversationReadModel.js "How state is stored"), shared by the
 * Conversations inbox and the contact page's conversation panel so both read and write the SAME keys: marking a
 * conversation read on the contact page shows as read in the inbox (also in another open tab: `storage` events), and
 * the other way round. Plus the shared write of the read flags on the messages (Firestore Activity docs, or the VPS
 * API for sub-accounts on PostgreSQL).
 */
import { doc, updateDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { patchMessages as pgPatchMessages, usesPostgresConversations } from "@/lib/conversationsApi";

export const readReceiptsKey = (accountId) => `nirantar_read_receipts_${accountId}`;
export const manualUnreadKey = (accountId) => `nirantar_manual_unread_${accountId}`;
export const manualSeenKey = (accountId) => `nirantar_manual_seen_${accountId}`;

function load(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}
function save(key, map, what) {
  try {
    localStorage.setItem(key, JSON.stringify(map));
  } catch (err) {
    console.warn(`Conversations: failed to save ${what} to localStorage:`, err);
  }
}

/** { conversationId: ms } "seen everything up to the message with this time". */
export const loadReadReceipts = (accountId) => load(readReceiptsKey(accountId));
export const saveReadReceipts = (accountId, map) => save(readReceiptsKey(accountId), map, "read receipts");
/** Manual "mark unread" kept on this device - the fallback for people who cannot write the shared flag. */
export const loadManualUnread = (accountId) => load(manualUnreadKey(accountId));
export const saveManualUnread = (accountId, map) => save(manualUnreadKey(accountId), map, "manual unread");
/** The exact manual-unread flag value this person has already dismissed, per conversation. */
export const loadManualSeen = (accountId) => load(manualSeenKey(accountId));
export const saveManualSeen = (accountId, map) => save(manualSeenKey(accountId), map, "manual seen");

/** Writes Activity patches ({ id, patch }[]); resolves to the writes that FAILED (permission / offline). */
export async function writeActivityPatches(accountId, writes) {
  if (!writes.length) return [];
  if (usesPostgresConversations(accountId)) return pgPatchMessages(accountId, writes); // VPS API (same contract)
  const results = await Promise.allSettled(writes.map((w) => updateDoc(doc(db, "Activity", w.id), w.patch)));
  return writes.filter((_, i) => results[i].status === "rejected");
}
