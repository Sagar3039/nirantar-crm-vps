/**
 * Conversations / Dialer data on the VPS API (server/src/conversations). Firebase-zero: every sub-account is on the VPS. Same Firebase sign-in and the same live-update stream as contacts (contactsApi.subscribeAccount): events
 * carry ids only and watchers read again through the API.
 *
 *   usesPostgresConversations(accountId)
 *   callConversations(name, payload)          a conversations callable, routed: -> { data } like httpsCallable
 *   watchMessages / readMessages / allMessageIds   the inbox's message queries (Firestore-snapshot shaped)
 *   fetchStates / watchStates / markRead / markUnread / setStar   ConversationState
 *   patchMessages(accountId, writes) -> failed writes      read flags on messages
 *   addNote / deleteNote / listNotes, watchScheduled, logCall
 */
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { pgRequest, subscribeAccount } from "@/lib/contactsApi";
import { callableRoute, callLogBody, conversationKeyFor, conversationsBackendFor, messageQuery, refreshesOn, toSnapshot } from "@/lib/conversationsApiModel";
import { backendEnv } from "./backendEnv.js";

// One backend switch for every module (src/lib/backendEnv.js): the runtime list served by the API.
const env = backendEnv;
const enc = encodeURIComponent;
const acc = (accountId) => `/v1/accounts/${enc(accountId)}`;

export const usesPostgresConversations = (accountId) => conversationsBackendFor(accountId, env) === "postgres";

/** Calls a conversations callable, or its VPS API counterpart for a sub-account on PostgreSQL. -> { data } */
export async function callConversations(name, payload = {}) {
  // Firebase-zero: every sub-account is on the VPS. A callable without its own REST route (agency-level phone keys,
  // recordings, ...) is POST /v1/callables/<name> through src/lib/callable.js.
  const route = callableRoute(name, payload);
  if (!route) return httpsCallable(functions, name)(payload);
  return { data: await pgRequest(route.method, route.path, { body: route.body, ...(route.query ? { query: route.query } : {}) }) };
}

/* ---- messages ------------------------------------------------------------------------------------------------- */

export async function readMessages(accountId, spec, max, cursor = null) {
  const r = await pgRequest("GET", `${acc(accountId)}/messages`, { query: messageQuery(spec, { limit: max, cursor }) });
  return toSnapshot(r.messages || [], r.nextCursor);
}

/** Like onSnapshot of a "newest `max`" query: onSnap(snapshot) now and after every message change. -> unsubscribe */
export function watchMessages(accountId, spec, max, onSnap, onError = () => {}) {
  let live = true;
  let busy = false;
  let again = false;
  let timer = null;
  const load = async () => {
    if (busy) { again = true; return; }
    busy = true;
    try {
      const snap = await readMessages(accountId, spec, max);
      if (live) onSnap(snap);
    } catch (err) {
      if (live) onError(err);
    } finally {
      busy = false;
      if (again && live) { again = false; load(); }
    }
  };
  load();
  const wants = refreshesOn("message");
  const off = subscribeAccount(accountId, (ev) => {
    if (!wants(ev)) return;
    clearTimeout(timer);
    timer = setTimeout(load, 250); // a burst of messages (a bulk send) is one read
  });
  return () => { live = false; clearTimeout(timer); off(); };
}

/** Every message id of a conversation (paged). */
export async function allMessageIds(accountId, target) {
  const ids = new Set();
  const specs = [
    ...(target?.contactIds || []).map((contactId) => ({ contactId })),
    ...(target?.numbers?.length ? [{ noContact: true, numbers: target.numbers }] : []),
  ];
  for (const spec of specs) {
    let cursor = null;
    do {
      const r = await pgRequest("GET", `${acc(accountId)}/messages`, { query: messageQuery(spec, { limit: 500, cursor }) });
      (r.messages || []).forEach((m) => ids.add(m.id));
      cursor = r.nextCursor;
    } while (cursor);
  }
  return ids;
}

/** Writes read flags ({ id, patch }[]) on messages. -> the writes that FAILED (like writeActivityPatches). */
export async function patchMessages(accountId, writes) {
  if (!writes.length) return [];
  try {
    const out = [];
    for (let i = 0; i < writes.length; i += 500) {
      const part = writes.slice(i, i + 500);
      const r = await pgRequest("POST", `${acc(accountId)}/messages/patch`, { body: { writes: part.map((w) => ({ id: w.id, patch: w.patch })) } });
      const failed = new Set(r.failed || []);
      out.push(...part.filter((w) => failed.has(w.id)));
    }
    return out;
  } catch (err) {
    console.warn("Message read flags not saved:", err?.message || err);
    return writes;
  }
}

/* ---- conversation state --------------------------------------------------------------------------------------- */

/** -> [ConversationState docs]: the newest ones and this person's starred ones, or the ones of `keys`. */
export async function fetchStates(accountId, keys = null) {
  const query = keys ? { keys: keys.map(conversationKeyFor).filter(Boolean).join(",") } : {};
  if (keys && !query.keys) return [];
  return (await pgRequest("GET", `${acc(accountId)}/conversation-states`, { query })).states || [];
}

export function watchStates(accountId, onDocs, keys = null) {
  let live = true;
  const load = () => fetchStates(accountId, keys).then((docs) => { if (live) onDocs(docs); }).catch((err) => console.warn("Conversation states:", err?.message || err));
  load();
  const wants = refreshesOn("conversation_state");
  const off = subscribeAccount(accountId, (ev) => { if (wants(ev)) load(); });
  return () => { live = false; off(); };
}

const stateCall = async (accountId, contactId, verb, body) => {
  const key = conversationKeyFor(contactId);
  if (!key) return true;
  try {
    await pgRequest("POST", `${acc(accountId)}/conversations/${enc(key)}/${verb}`, { body });
    return true;
  } catch (err) {
    console.warn("Conversation state not saved:", err?.message || err);
    return false;
  }
};
export const markRead = (accountId, contactId, seenUpTo) => stateCall(accountId, contactId, "read", { seenUpTo });
export const markUnread = (accountId, contactId) => stateCall(accountId, contactId, "unread", {});
export const setStar = (accountId, contactId, starred) => stateCall(accountId, contactId, "star", { starred: Boolean(starred) });

/* ---- notes, scheduled messages, calls ------------------------------------------------------------------------- */

export const addNote = async (accountId, contactId, body, { mentions = [] } = {}) => (await pgRequest("POST", `${acc(accountId)}/conversations/${enc(contactId)}/notes`, { body: { body, ...(mentions.length ? { mentions } : {}) } })).message;
export const updateNote = async (accountId, noteId, body) => (await pgRequest("PATCH", `${acc(accountId)}/notes/${enc(noteId)}`, { body: { body } })).message;
export const deleteNote = (accountId, noteId) => pgRequest("DELETE", `${acc(accountId)}/notes/${enc(noteId)}`);
export const listNotes = async (accountId, contactId) =>
  ((await pgRequest("GET", `${acc(accountId)}/conversations/${enc(contactId)}/messages`, { query: { limit: 200 } })).messages || []).filter((m) => m.type === "note");

/** Live list of a contact's scheduled messages (ScheduledMessage-shaped docs). -> unsubscribe */
export function watchScheduled(accountId, contactId, onDocs) {
  let live = true;
  const load = () => pgRequest("GET", `${acc(accountId)}/scheduled-messages`, { query: { contact_id: contactId } })
    .then((r) => { if (live) onDocs(r.scheduled || []); })
    .catch((err) => console.warn("Scheduled messages:", err?.message || err));
  load();
  const wants = refreshesOn("scheduled_message");
  const off = subscribeAccount(accountId, (ev) => { if (wants(ev)) load(); });
  return () => { live = false; off(); };
}

/** The dialer's after-call notes: patches the server's call record, or creates one (`activity`) when it has none. */
export const logCall = (accountId, { callSid, patch, activity }) => pgRequest("POST", `${acc(accountId)}/calls/log`, { body: callLogBody({ callSid, patch, activity }) });

/* ---- inbox list with the Filters drawer (server/src/conversations/repo.js listConversations) --------------------- */

/** One page of the conversations that match `query` (contactFilterQuery). -> { conversations, nextCursor } */
export async function listConversationsPage(accountId, query = {}, { cursor = null, limit = 200 } = {}) {
  const r = await pgRequest("GET", `${acc(accountId)}/conversations`, { query: { ...query, limit, ...(cursor ? { cursor } : {}) } });
  return { conversations: r.conversations || [], nextCursor: r.nextCursor || null };
}
