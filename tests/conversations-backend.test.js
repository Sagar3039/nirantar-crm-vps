/**
 * Conversations / Dialer backend routing (src/lib/conversationsApiModel.js): the per-sub-account flag (Firestore stays
 * the default), the inbox queries and callables -> VPS API requests, the snapshot shape the inbox store reads, and that
 * every Conversations / Dialer data path goes through the router.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  callableRoute, callLogBody, conversationKeyFor, conversationsBackendFor, INBOX_MESSAGE_TYPES, messageQuery, refreshesOn, toSnapshot,
} from "../src/lib/conversationsApiModel.js";
import { INBOX_MESSAGE_TYPES as APP_TYPES } from "../src/lib/conversationChannels.js";
import { createInboxStore, messageKey } from "../src/lib/inboxWindow.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(root, p), "utf8");
const PG = { VITE_CONVERSATIONS_BACKEND: "postgres", VITE_CRM_API_URL: "https://api.example.test" };

test("Firestore stays the default; postgres only with the flag and an API URL, optionally per sub-account", () => {
  assert.equal(conversationsBackendFor("S1", {}), "firestore");
  assert.equal(conversationsBackendFor("S1", { VITE_CONVERSATIONS_BACKEND: "postgres" }), "firestore");
  assert.equal(conversationsBackendFor("S1", { VITE_CONTACTS_BACKEND: "postgres", VITE_CRM_API_URL: "https://x" }), "firestore", "the contacts flag does not move conversations");
  assert.equal(conversationsBackendFor("S1", PG), "postgres");
  const only = { ...PG, VITE_CONVERSATIONS_PG_ACCOUNTS: " S1 ,S7" };
  assert.equal(conversationsBackendFor("S1", only), "postgres");
  assert.equal(conversationsBackendFor("S2", only), "firestore");
  assert.equal(conversationsBackendFor(undefined, only), "firestore");
});

test("the inbox types are the app's", () => {
  assert.deepEqual(INBOX_MESSAGE_TYPES, APP_TYPES);
});

test("inbox queries -> GET /messages query", () => {
  assert.deepEqual(messageQuery({ inbox: true }, { limit: 1500 }), { limit: 1500 });
  assert.deepEqual(messageQuery({ direction: "inbound", inbox: true }, { limit: 500 }), { limit: 500, direction: "inbound" });
  assert.deepEqual(messageQuery({ contactId: "c1", inbox: true }, { limit: 15 }), { limit: 15, contact_id: "c1" });
  assert.deepEqual(messageQuery({ noContact: true, field: "from_number", numbers: ["+1 555", "+91 98"] }, { limit: 200, cursor: "abc" }), { limit: 200, unassigned: "1", numbers: "+1 555,+91 98", cursor: "abc" });
  assert.equal(messageQuery({}, { limit: 99999 }).limit, 1500, "capped like the API");
});

test("API messages -> a snapshot the inbox store reads (and the next page's cursor on the last doc)", () => {
  const msgs = [
    { id: "m2", contact_id: "c1", type: "sms", direction: "inbound", created_date: "2026-11-29T10:00:02.000Z", description: "b" },
    { id: "m1", contact_id: "c1", type: "sms", direction: "outbound", created_date: "2026-11-29T10:00:01.000Z", description: "a" },
  ];
  const snap = toSnapshot(msgs, "CURSOR");
  assert.equal(snap.size, 2);
  assert.equal(snap.metadata.fromCache, false);
  assert.equal(snap.docs[0].id, "m2");
  assert.deepEqual(snap.docs[0].data(), { contact_id: "c1", type: "sms", direction: "inbound", created_date: "2026-11-29T10:00:02.000Z", description: "b" });
  assert.equal(snap.docs[1]._cursor, "CURSOR");
  assert.equal(toSnapshot([], null).empty, true);
  const store = createInboxStore((a) => ({ ...a, isIncoming: a.direction === "inbound" }));
  store.live("window", snap, { max: 1500, fresh: true });
  const groups = store.groups();
  const key = messageKey({ contact_id: "c1" });
  assert.deepEqual((groups[key] || []).map((m) => m.id).sort(), ["m1", "m2"]);
  // A later read without m1 (deleted) drops it: the store compares the whole list.
  store.live("window", toSnapshot([msgs[0]]), { max: 1500 });
  assert.deepEqual((store.groups()[key] || []).map((m) => m.id), ["m2"]);
});

test("conversation keys: contact ids as they are, numbers as n:<last 10 digits>", () => {
  assert.equal(conversationKeyFor("AbC123xyz"), "AbC123xyz");
  assert.equal(conversationKeyFor("+91 98765 43210"), "n:9876543210");
  assert.equal(conversationKeyFor("whatsapp:+15550001111"), "n:5550001111");
  assert.equal(conversationKeyFor("15550001111"), "n:5550001111");
  assert.equal(conversationKeyFor(""), null);
});

test("callables -> VPS API requests", () => {
  assert.deepEqual(callableRoute("sendSms", { accountId: "S1", to: "+1", message: "m", from: "+2", fromChosen: true, contactId: "c", scheduledMessageId: "x" }), {
    method: "POST", path: "/v1/accounts/S1/messages/sms", body: { to: "+1", message: "m", from: "+2", fromChosen: true, contactId: "c" },
  });
  assert.deepEqual(callableRoute("scheduleMessage", { accountId: "S1", op: "create", channel: "sms", contactId: "c", body: "b", send_at: "t" }), {
    method: "POST", path: "/v1/accounts/S1/scheduled-messages", body: { channel: "sms", contactId: "c", body: "b", send_at: "t" },
  });
  assert.deepEqual(callableRoute("scheduleMessage", { accountId: "S1", op: "update", id: "s 1", body: "b2" }), { method: "PATCH", path: "/v1/accounts/S1/scheduled-messages/s%201", body: { body: "b2" } });
  assert.deepEqual(callableRoute("scheduleMessage", { accountId: "S1", op: "cancel", id: "s1" }), { method: "POST", path: "/v1/accounts/S1/scheduled-messages/s1/cancel", body: {} });
  assert.equal(callableRoute("scheduleMessage", { accountId: "S1", op: "update" }), null);
  assert.deepEqual(callableRoute("getTwilioVoiceToken", { accountId: "S1" }), { method: "POST", path: "/v1/accounts/S1/voice/token", body: {} });
  assert.deepEqual(callableRoute("invoke", { accountId: "S1", action: "setCallHold", callSid: "CA1", hold: true }), { method: "POST", path: "/v1/accounts/S1/voice/invoke", body: { action: "setCallHold", callSid: "CA1", hold: true } });
  assert.deepEqual(callableRoute("bulkJobs", { accountId: "S1", action: "conversation_delete_job", conversations: [{ contactIds: ["c"] }] }), {
    method: "POST", path: "/v1/accounts/S1/jobs/conversations-delete", body: { conversations: [{ contactIds: ["c"] }] },
  });
  assert.equal(callableRoute("bulkJobs", { accountId: "S1", action: "tag_job" }), null, "other jobs stay on their own route");
  assert.equal(callableRoute("sendEmail", { accountId: "S1" }), null, "email is not on the VPS yet");
  assert.equal(callableRoute("sendSms", { to: "+1" }), null, "no sub-account, no route");
});

test("live updates and the after-call log", () => {
  const msg = refreshesOn("message");
  assert.equal(msg({ type: "change", entity_type: "message" }), true);
  assert.equal(msg({ type: "resync" }), true);
  assert.equal(msg({ type: "change", entity_type: "contact" }), false);
  assert.deepEqual(callLogBody({ callSid: "CA1", patch: { notes: "n" } }), { callSid: "CA1", patch: { notes: "n" } });
});

test("every Conversations / Dialer data path goes through the router", () => {
  // Firebase-zero: every sub-account's messages and conversation state come from the VPS API, no Firestore path left
  const inbox = read("src/components/conversations/useInboxMessages.js");
  for (const [fn, call] of [["function watchNewest", "pgWatchMessages("], ["async function readNewest", "pgReadMessages("], ["export async function allThreadMessageIds", "pgAllMessageIds("], ["const loadOlder", "pgReadMessages("]]) {
    const at = inbox.indexOf(fn);
    assert.ok(at >= 0, fn);
    assert.ok(inbox.slice(at, at + 700).includes(call), `${fn} reads the VPS API`);
  }
  const state = read("src/lib/useConversationState.js");
  for (const [fn, call] of [["export function writeConversationRead", "pg.markRead("], ["export function writeConversationUnread", "pg.markUnread("], ["export function writeConversationStar", "pg.setStar("]]) {
    const at = state.indexOf(fn);
    assert.ok(state.slice(at, at + 300).includes(call), fn);
  }
  for (const f of ["src/components/conversations/useInboxMessages.js", "src/lib/useConversationState.js", "src/pages/account/Conversations.jsx", "src/lib/conversationReadStore.js"]) {
    assert.doesNotMatch(read(f), /firebase\/firestore|usesPostgresConversations/, f);
  }
  const callables = {
    "src/lib/conversationMessaging.js": ['routed("sendSms"', 'routed("scheduleMessage"'],
    "src/lib/smsService.js": ['callConversations("sendSms"'],
    "src/lib/twilioTokenGenerator.js": ['callConversations("getTwilioVoiceToken"'],
    "src/lib/recordingService.js": ['callConversations("invoke"'],
    "src/lib/bulkActions.js": ["/jobs/conversations-delete"], // VPS only (Firebase is sign-in only)
    "src/components/Dialer.jsx": ['callConversations("sendSms"', 'callConversations("invoke", { action: "endCall"', 'callConversations("invoke", { action: "setCallHold"', "pgLogCall(accountId"],
  };
  for (const [file, needles] of Object.entries(callables)) {
    const src = read(file);
    for (const n of needles) assert.ok(src.includes(n), `${file}: ${n}`);
    assert.ok(!/httpsCallable\(functions, "(sendSms|invoke|getTwilioVoiceToken|scheduleMessage)"\)/.test(src), `${file} calls a conversations callable directly`);
  }
  const page = read("src/pages/account/Conversations.jsx");
  // The read flags' shared write lives in lib/conversationReadStore.js (the inbox and the contact page both use it).
  assert.match(page, /from "@\/lib\/conversationReadStore"/);
  assert.match(read("src/lib/conversationReadStore.js"), /async function writeActivityPatches\(accountId, writes\) \{\s*(if \(!writes\.length\) return \[\];\s*)?return pgPatchMessages\(accountId, writes\);/);
  assert.match(page, /await pgAddNote\(accountId, targetContact\.id, text(, \{ mentions: [^}]*\})?\);/);
  assert.match(read("src/components/conversations/ScheduledMessages.jsx"), /return watchScheduled\(accountId, contactId, setItems\);/);
  // The notes of the Conversations panel (the rail's Notes view until railPanels/NotesPanel.jsx lands).
  const panel = read("src/components/conversations/contactPanel/NotesFallbackPanel.jsx");
  for (const n of ["pgListNotes(accountId, contact.id)", "pgAddNote(accountId, contact.id", "pgDeleteNote(accountId, noteId)"]) assert.ok(panel.includes(n), n);
});
