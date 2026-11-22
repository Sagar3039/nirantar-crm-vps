/**
 * Conversations read / unread - pure logic (no Firebase / React imports, unit-tested in
 * tests/conversation-read.test.js). The inbox list, the open conversation, the header toggle, the bulk bar, the
 * per-conversation count and the "Unread" badge all go through these functions so they can never disagree.
 *
 * Shared by the whole team, like GoHighLevel: when anyone opens a conversation it is read for everyone.
 *
 * How state is stored
 *  - Shared (Firestore, Activity docs):
 *      read: true            the customer's message has been read by someone on the team
 *      manual_unread_at: ms  someone explicitly marked the conversation unread; set on the LAST message of the thread
 *                            and cleared (null) the moment the conversation is opened or marked read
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
 *   Also unread: it was manually marked unread and not opened / marked read since.
 *   Exception: while it is open and being looked at it is being read - unless the person deliberately marked the open
 *   conversation unread ("held"), in which case it stays unread until they open it again.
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
 *   "neutral"   changes nothing: workflow / bulk messages, a call that is still ringing
 */
export function messageRole(m) {
  if (!m) return "neutral";
  if (isInboundMessage(m)) {
    if (m.type !== "call") return "customer";
    if (isMissedCall(m)) return "customer";
    return ANSWERED_CALL.has(callStatus(m)) ? "team" : "neutral";
  }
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
 * @param opts.isOpen            the conversation is currently open on screen and being looked at
 * @param opts.held              the open conversation was deliberately marked unread and must stay unread
 * @returns {{unread, inboundUnread, manualUnread, manualAt, unreadMessages}}
 *          unreadMessages = how many customer messages are waiting (the number GHL shows on the conversation)
 */
export function conversationReadState(thread, { receipt = 0, localManualAt = 0, dismissedManualAt = 0, isOpen = false, held = false } = {}) {
  const last = lastVisibleMessage(thread);
  if (!last) return { unread: false, inboundUnread: false, manualUnread: false, manualAt: 0, unreadMessages: 0 };

  const rcpt = Number(receipt) || 0;
  const manualAt = Math.max(Number(last.manual_unread_at) || 0, Number(localManualAt) || 0);

  // The flag is a specific value; this person dismissing THAT value (opening the conversation) clears it for them even
  // if the shared write failed, while a teammate flagging it again later creates a new value that shows again.
  const manualUnread = manualAt > 0 && manualAt !== (Number(dismissedManualAt) || 0);
  const unreadMessages = unreadTail(thread).filter((m) => isMessageUnread(m, rcpt)).length;
  const inboundUnread = unreadMessages > 0;

  const beingRead = Boolean(isOpen) && !held;
  return { unread: !beingRead && (inboundUnread || manualUnread), inboundUnread, manualUnread, manualAt, unreadMessages };
}

/** Does opening this conversation have anything to clear? */
export function needsMarkRead(thread, { localManualAt = 0 } = {}) {
  if (Number(localManualAt) > 0) return true;
  if (visibleThread(thread).some((m) => Number(m.manual_unread_at) > 0)) return true;
  return recentCustomerMessages(thread).some((m) => !m.read);
}

/**
 * Should the open conversation be marked read automatically right now?
 * Not while nobody is looking (tab hidden or window not focused: it is not "reading"), and not while the person has
 * deliberately held the conversation unread.
 */
export function shouldAutoMarkRead({ activeId, held = false, visible = true, thread = [], localManualAt = 0 } = {}) {
  if (!activeId || held || !visible) return false;
  return needsMarkRead(thread, { localManualAt });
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

/**
 * The page opened this conversation by itself (page load). Once the team has sent a message in it that is newer than
 * `baselineTs` (the newest message when it was auto-opened) the person has clearly engaged with it.
 */
export function hasRepliedSince(thread, baselineTs = 0) {
  const last = lastVisibleMessage(thread);
  return Boolean(last && !isInboundMessage(last) && last.automated !== true && (Number(last.timestamp) || 0) > (Number(baselineTs) || 0));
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

/** What to show next to a conversation: a number when customer messages are waiting, otherwise a plain dot, or nothing. */
export function unreadBadge(row) {
  if (!row?.isUnread) return null;
  const n = Number(row.unreadMessages) || 0;
  return n > 1 ? { kind: "count", count: n > 99 ? "99+" : String(n) } : { kind: "dot" };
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
