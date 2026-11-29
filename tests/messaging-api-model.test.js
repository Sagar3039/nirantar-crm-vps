/**
 * Messaging parity routing (src/lib/messagingApiModel.js): recordings / SMS provider / recovery callables follow the
 * conversations flag, sender-identity callables the email (marketing) flag, bulk SMS / WhatsApp the conversations flag,
 * and the recordings list query.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { bulkMessagingRoute, messagingCallableRoute, recordingsQuery } from "../src/lib/messagingApiModel.js";

const PG = { VITE_CRM_API_URL: "https://api.test", VITE_CONVERSATIONS_BACKEND: "postgres", VITE_CONVERSATIONS_PG_ACCOUNTS: "S1", VITE_MARKETING_BACKEND: "postgres", VITE_MARKETING_PG_ACCOUNTS: "S1" };

test("conversation callables go to the VPS only for moved sub-accounts", () => {
  for (const name of ["smsSettings", "saveRecordingSettings", "deleteCallRecording", "setRecordingLegalHold", "recoverMissedTexts"]) {
    assert.equal(messagingCallableRoute(name, { accountId: "S1" }, PG), `/v1/callables/${name}`);
    assert.equal(messagingCallableRoute(name, { accountId: "S2" }, PG), null);
    assert.equal(messagingCallableRoute(name, { accountId: "S1" }, {}), null);
  }
});

test("email identity callables follow the email flag and subAccountId", () => {
  assert.equal(messagingCallableRoute("createEmailIdentity", { subAccountId: "S1" }, PG), "/v1/callables/createEmailIdentity");
  assert.equal(messagingCallableRoute("getEmailStatus", { subAccountId: "S2" }, PG), null);
  assert.equal(messagingCallableRoute("sendTestEmail", { subAccountId: "S1" }, PG), null, "not on the VPS: stays on Firebase");
  assert.equal(messagingCallableRoute("unknown", { accountId: "S1" }, PG), null);
});

test("bulk SMS / WhatsApp route; email bulk is not this route", () => {
  assert.equal(bulkMessagingRoute({ channel: "sms", accountId: "S1" }, PG), "/v1/accounts/S1/messaging/bulk");
  assert.equal(bulkMessagingRoute({ channel: "whatsapp", accountId: "S1" }, PG), "/v1/accounts/S1/messaging/bulk");
  assert.equal(bulkMessagingRoute({ channel: "email", accountId: "S1" }, PG), null);
  assert.equal(bulkMessagingRoute({ channel: "sms", accountId: "S2" }, PG), null);
});

test("recordings query: only set filters, ISO dates, cursor and limit", () => {
  assert.deepEqual(recordingsQuery({ kind: "all", direction: "inbound", phone: "5551234567", since: "2026-11-01T00:00:00.000Z" }, { cursor: "c1", limit: 25 }), {
    direction: "inbound", phone: "5551234567", since: "2026-11-01T00:00:00.000Z", cursor: "c1", limit: "25",
  });
});
