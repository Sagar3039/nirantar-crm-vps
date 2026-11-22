/**
 * Team-shared per-conversation state (Firestore `ConversationState`, doc id `${accountId}_${contactId}`) - pure logic,
 * unit-tested in tests/conversation-state.test.js. The hook that reads/writes it is src/lib/useConversationState.js.
 *
 * Document shape:
 *   sub_account_id, contact_id
 *   read_by:     { [uid]: ms }   per person: "I have seen everything up to the message with this timestamp"
 *   last_read_at: ms             the team: the newest message time anyone has read up to (0 = marked unread)
 *   last_read_by: uid
 *   starred_by:  [uid]           who starred the conversation (stars are personal, like GoHighLevel)
 *   updated_at:  ISO
 *
 * Read times are MESSAGE timestamps (never the wall clock), so a wrong computer clock cannot hide new messages.
 * Unread for the team = a customer message newer than last_read_at (see conversationReadModel.conversationReadState,
 * which takes this value as its `receipt`). Opening a conversation never writes here: only "Mark as read", a reply
 * from the composer, or the personal "mark read when I open them" preference do.
 *
 * Personal inbox preference (Users/{uid}.conversation_prefs, next to Users/{uid}.notifications):
 *   mark_read_on_open: true   clicking a conversation in the inbox marks it read (off unless the person switches it on)
 */

/** The person's inbox preferences from their Users doc (missing / malformed -> the defaults: everything off). */
export function conversationPrefsFrom(userDoc) {
  const p = userDoc?.conversation_prefs;
  return { mark_read_on_open: Boolean(p && typeof p === "object" && p.mark_read_on_open === true) };
}

export const conversationStateId = (accountId, contactId) => `${accountId}_${contactId}`;

/** The receipt to feed conversationReadState: the newer of the team read time and this person's own. */
export function stateReceipt(state, uid) {
  if (!state) return 0;
  const team = Number(state.last_read_at) || 0;
  const mine = uid ? Number(state.read_by?.[uid]) || 0 : 0;
  return Math.max(team, mine);
}

/** Combines a device receipt (localStorage cache) with the shared one. */
export function effectiveReceipt(localReceipt, state, uid) {
  return Math.max(Number(localReceipt) || 0, stateReceipt(state, uid));
}

export const isStarredBy = (state, uid) => Boolean(uid && Array.isArray(state?.starred_by) && state.starred_by.includes(uid));

/** Every conversation (contact id) this person starred. */
export function starredIds(states, uid) {
  const out = [];
  for (const s of Object.values(states || {})) if (isStarredBy(s, uid) && s.contact_id) out.push(s.contact_id);
  return out;
}

const baseFields = (accountId, contactId, nowIso) => ({ sub_account_id: accountId, contact_id: contactId, updated_at: nowIso });

/** Patch (setDoc merge) after this person read the conversation up to message time `seenUpTo`. Never moves back. */
export function readPatch(state, { accountId, contactId, uid, seenUpTo, nowIso = new Date().toISOString() }) {
  const upTo = Math.max(Number(seenUpTo) || 0, 0);
  const prevTeam = Number(state?.last_read_at) || 0;
  const prevMine = uid ? Number(state?.read_by?.[uid]) || 0 : 0;
  if (upTo <= prevTeam && upTo <= prevMine) return null; // nothing new
  return {
    ...baseFields(accountId, contactId, nowIso),
    last_read_at: Math.max(prevTeam, upTo),
    last_read_by: uid || null,
    read_by: { ...(state?.read_by || {}), ...(uid ? { [uid]: Math.max(prevMine, upTo) } : {}) },
  };
}

/** Patch that marks the conversation unread for the team (receipts cleared; the manual flag lives on the Activity). */
export function unreadPatch(state, { accountId, contactId, nowIso = new Date().toISOString() }) {
  const hadAny = (Number(state?.last_read_at) || 0) > 0 || Object.values(state?.read_by || {}).some((v) => Number(v) > 0);
  if (!hadAny) return null;
  const cleared = {};
  for (const k of Object.keys(state?.read_by || {})) cleared[k] = 0;
  return { ...baseFields(accountId, contactId, nowIso), last_read_at: 0, read_by: cleared };
}

/** Patch that stars / unstars for one person (null when nothing changes). */
export function starPatch(state, { accountId, contactId, uid, starred, nowIso = new Date().toISOString() }) {
  if (!uid) return null;
  const cur = Array.isArray(state?.starred_by) ? state.starred_by : [];
  const has = cur.includes(uid);
  if (has === Boolean(starred)) return null;
  return { ...baseFields(accountId, contactId, nowIso), starred_by: starred ? [...cur, uid] : cur.filter((x) => x !== uid) };
}
