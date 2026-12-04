/**
 * Conversations read / unread - pure logic (no Firebase / React imports, unit-tested in
 * tests/conversation-read.test.js). The inbox list, the open conversation, the header toggle, the bulk bar, the
 * per-conversation count and the "Unread" badge all go through these functions so they can never disagree.
 *
 * Shared by the whole team, like GoHighLevel: when anyone marks a conversation read it is read for everyone.
 *
 * Opening a conversation NEVER marks it read (the owner: "I want it to stay unread until I click read"). It stays
 * unread - bold, dot / count, in the Unread tab, in the badges and the tab title - until someone:
 *   - presses "Mark as read" (chat header, row hover action, bulk bar, "Mark all as read", Shift+I), or
 *   - replies to it (like GoHighLevel: a message a person sends handles everything the customer said before it), or
 *   - has switched on the personal preference "Mark conversations as read when I open them" (off by default) and
 *     clicks the conversation in the inbox.
 * A new customer message after that makes it unread again.
 *
 * How state is stored
 *  - Shared (Firestore, Activity docs):
 *      read: true            the customer's message has been read by someone on the team
 *      manual_unread_at: ms  someone explicitly marked the conversation unread; set on the LAST message of the thread
 *                            and cleared (null) when the conversation is marked read
 *      automated: true       sent by a workflow / bulk campaign, not typed by a person
 *  - This browser only (localStorage), for instant feedback and for people who cannot write Activity docs:
 *      read receipts   { conversationId: ms }  "I have seen everything up to the message with this timestamp".
 *                      It is the timestamp of a MESSAGE, never the wall clock, so a wrong computer clock cannot hide
 *                      new messages (clock ahead) or keep read ones unread (clock behind).
 *      manual unread   { conversationId: ms }  fallback when the shared flag could not be saved
 *      manual seen     { conversationId: ms }  the exact manual_unread_at value this person already dismissed
 *
 * What makes a conversation UNREAD
 *   Walk back from the newest message to the last time the TEAM engaged: a message typed by a person, or an inbound
 *   call that was answered. Notes, workflow/bulk messages and ringing calls do not count as engagement. Every customer
 *   message after that point (texts, WhatsApp, emails, website chat, Facebook and Instagram messages and MISSED calls)
 *   that has not been read is an unread message. Messages the team sends on any channel never make a thread unread.
 *   Also unread: it was manually marked unread and not marked read (or replied to) since.
 *   Whether it is open on screen does not matter.
 */

/**
 * Did the customer send this Activity? Its stored direction decides; only records without one fall back to the old
 * title guess ("SMS Received", "Inbound call"). The guess used to win over an explicit direction, so an outbound or
 * workflow email whose subject said "Order Received" was shown as the customer's message and made the thread unread.
 */
export function activityIsInbound(a) {
  if (!a) return false;
  if (a.direction) return a.direction === "inbound";
  const title = String(a.title || "");
  return title.includes("Received") || title.includes("Inbound");
}

export const isInboundMessage = (m) => Boolean(m && (m.isIncoming || m.from === "contact" || m.direction === "inbound"));

/** Messages that count for read state: everything except internal notes. */
export const visibleThread = (thread) => (thread || []).filter((m) => m && m.type !== "note");

export const lastVisibleMessage = (thread) => {
  const t = visibleThread(thread);
  return t[t.length - 1] || null;
};

const MISSED_CALL = new Set(["missed", "no-answer", "no_answer", "noanswer", "busy", "failed", "canceled", "cancelled", "voicemail"]);
const ANSWERED_CALL = new Set(["completed", "answered", "in-progress", "in_progress", "connected"]);
const callStatus = (m) => String(m?.status || "").toLowerCase();

/** An inbound call nobody picked up: this is what the team has to follow up on. */
export const isMissedCall = (m) => Boolean(m && m.type === "call" && isInboundMessage(m) && MISSED_CALL.has(callStatus(m)));

/**
 * How a message affects "has the team dealt with this?":
 *   "customer"  a customer message that can be unread (text, WhatsApp, email, website chat / Facebook / Instagram
 *               message - Activity types sms, whatsapp, email, live_chat, facebook, instagram - or a missed call)
 *   "team"      a person on the team handled it: a message they sent, or an inbound call they answered
 *   "neutral"   changes nothing: workflow / bulk messages, a call that is still ringing, and a reply that is only on
 *               this screen so far (still sending, or failed to send - it has no saved document): a reply that never
 *               went out has not answered the customer
 */
export function messageRole(m) {
  if (!m) return "neutral";
  if (isInboundMessage(m)) {
    if (m.type !== "call") return "customer";
    if (isMissedCall(m)) return "customer";
    return ANSWERED_CALL.has(callStatus(m)) ? "team" : "neutral";
  }
  if (typeof m.id !== "string" && (m.status === "sending" || m.status === "failed")) return "neutral";
  return m.automated === true ? "neutral" : "team";
}

/** The messages that could be unread: everything after the last time the team engaged (oldest -> newest). */
export function unreadTail(thread) {
  const t = visibleThread(thread);
  let start = 0;
  for (let i = t.length - 1; i >= 0; i--) {
    if (messageRole(t[i]) === "team") { start = i + 1; break; }
  }
  return t.slice(start).filter((m) => messageRole(m) === "customer");
}

/**
 * The customer messages worth stamping read:true when someone reads or replies: the waiting ones plus the ones the
 * team's latest reply answered (everything since the second-to-last time the team engaged). Bounded, so a long old
 * thread is never rewritten wholesale, yet a reply always leaves the messages it answered marked read.
 */
function recentCustomerMessages(thread) {
  const t = visibleThread(thread);
  let teamSeen = 0;
  let start = 0;
  for (let i = t.length - 1; i >= 0; i--) {
    if (messageRole(t[i]) === "team" && ++teamSeen === 2) { start = i + 1; break; }
  }
  return t.slice(start).filter((m) => messageRole(m) === "customer");
}

const isMessageUnread = (m, rcpt) => !(m.read === true || (rcpt > 0 && rcpt >= (Number(m.timestamp) || 0)));

/**
 * @param thread   canonical message list of the conversation (oldest -> newest)
 * @param opts.receipt           local "seen up to" message time for this conversation (ms, 0 = never)
 * @param opts.localManualAt     local manual-unread time (ms, 0 = none)
 * @param opts.dismissedManualAt the manual_unread_at value this person already dismissed (ms, 0 = none)
 * @returns {{unread, inboundUnread, manualUnread, manualAt, unreadMessages}}
 *          unreadMessages = how many customer messages are waiting (the number GHL shows on the conversation)
 * Being open on screen changes nothing: only marking it read (or replying) does.
 */
export function conversationReadState(thread, { receipt = 0, localManualAt = 0, dismissedManualAt = 0 } = {}) {
  const last = lastVisibleMessage(thread);
  if (!last) return { unread: false, inboundUnread: false, manualUnread: false, manualAt: 0, unreadMessages: 0 };

  const rcpt = Number(receipt) || 0;
  const manualAt = Math.max(Number(last.manual_unread_at) || 0, Number(localManualAt) || 0);

  // The flag is a specific value; this person dismissing THAT value (marking the conversation read) clears it for them
  // even if the shared write failed, while a teammate flagging it again later creates a new value that shows again.
  const manualUnread = manualAt > 0 && manualAt !== (Number(dismissedManualAt) || 0);
  const unreadMessages = unreadTail(thread).filter((m) => isMessageUnread(m, rcpt)).length;
  const inboundUnread = unreadMessages > 0;

  return { unread: inboundUnread || manualUnread, inboundUnread, manualUnread, manualAt, unreadMessages };
}

/**
 * Keyboard shortcut for the open conversation, Gmail style: Shift+I marks it read, Shift+U marks it unread.
 * Never while typing (inputs, text areas, editable content, selects) and never with Ctrl / Cmd / Alt held, so it cannot
 * clash with typing a capital letter or with browser shortcuts. Takes a keydown event (or a plain object like one).
 * @returns {"read" | "unread" | null}
 */
export function readShortcut(e) {
  if (!e || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.isComposing) return null;
  const t = e.target;
  const tag = String(t?.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t?.isContentEditable) return null;
  const key = String(e.key || "").toLowerCase();
  if (key === "i") return "read";
  if (key === "u") return "unread";
  return null;
}

/**
 * What to remember on this device after reading: "I have seen everything up to this message". Uses the newest
 * message's own timestamp (never the wall clock) and never moves backwards.
 */
export function receiptAfterReading(thread, previous = 0) {
  const last = lastVisibleMessage(thread);
  return Math.max(Number(previous) || 0, Number(last?.timestamp) || 0);
}

/** The manual_unread_at value to remember as dismissed after reading (0 = nothing to dismiss). */
export function manualFlagSeen(thread, localManualAt = 0) {
  const last = lastVisibleMessage(thread);
  return Math.max(Number(last?.manual_unread_at) || 0, Number(localManualAt) || 0);
}

/**
 * Firestore patches that mark a conversation read: the waiting customer messages (and the ones the latest reply
 * answered) -> read, and any manual-unread flag cleared. Older history is never rewritten.
 */
export function buildMarkReadWrites(thread, nowIso = new Date().toISOString()) {
  const tail = new Set(recentCustomerMessages(thread));
  const writes = [];
  for (const m of visibleThread(thread)) {
    if (typeof m.id !== "string") continue; // optimistic / unsaved messages have no document yet
    const patch = {};
    if (tail.has(m) && !m.read) { patch.read = true; patch.read_at = nowIso; }
    if (Number(m.manual_unread_at) > 0) patch.manual_unread_at = null;
    if (Object.keys(patch).length) writes.push({ id: m.id, patch });
  }
  return writes;
}

/**
 * Firestore patch that marks a conversation unread. Works whoever sent the last message: the flag lives on the last
 * message, and a customer message there is additionally set back to read:false.
 */
export function buildMarkUnreadWrites(thread, nowMs = Date.now()) {
  const last = lastVisibleMessage(thread);
  if (!last || typeof last.id !== "string") return [];
  const patch = { manual_unread_at: nowMs };
  if (messageRole(last) === "customer") { patch.read = false; patch.read_at = null; }
  return [{ id: last.id, patch }];
}

/** Number of distinct conversations that are unread. Pass ALL rows, never the filtered/searched list. */
export function countUnreadConversations(rows) {
  const seen = new Set();
  for (const r of rows || []) {
    const id = r?.contact?.id;
    if (r?.isUnread && id && !seen.has(id)) seen.add(id);
  }
  return seen.size;
}

/**
 * The count badge of an unread conversation: the number of customer messages waiting ("1" for a single one, "99+"
 * past 99). A conversation marked unread by hand with no counted messages also shows "1". Read: nothing.
 */
export function unreadBadge(row) {
  if (!row?.isUnread) return null;
  const n = Math.max(1, Number(row.unreadMessages) || 0);
  return { kind: "count", count: n > 99 ? "99+" : String(n) };
}

/**
 * After "Mark as read" on the open conversation: the unread conversation to open next, in the list as shown (its
 * tab, filters, search and sort) - the nearest one below it, else the nearest one above, else null (stay put).
 * `rows` = the shown list BEFORE the mark (so the position is known even in the Unread tab, which then drops it).
 */
export function nextUnreadRow(rows, currentId) {
  const list = (rows || []).filter((r) => r?.contact?.id);
  const at = list.findIndex((r) => r.contact.id === currentId);
  const isNext = (r) => r.isUnread && r.contact.id !== currentId;
  if (at < 0) return list.find(isNext) || null;
  for (let i = at + 1; i < list.length; i++) if (isNext(list[i])) return list[i];
  for (let i = at - 1; i >= 0; i--) if (isNext(list[i])) return list[i];
  return null;
}

/** localStorage-shaped map helpers (pure): drop ids from / add ids to a { id: ms } map. */
export const withoutKeys = (map, ids) => {
  const base = map || {};
  if (!(ids || []).some((id) => id in base)) return base; // same object when nothing changes, so React does not re-render
  const next = { ...base };
  for (const id of ids) delete next[id];
  return next;
};
export const withKeys = (map, ids, ms) => {
  const next = { ...(map || {}) };
  for (const id of ids || []) next[id] = ms;
  return next;
};
