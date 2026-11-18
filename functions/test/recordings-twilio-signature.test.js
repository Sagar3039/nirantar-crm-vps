// Run with: cd functions && node --test test/recordings-twilio-signature.test.js
// Twilio webhook signature validation (lib/twilioSignature.js): only URLs that really lead to the function handling
// the request are accepted - no attacker-chosen Host, no replay of a request signed for another endpoint, no
// query string bolted onto a signed URL.
const test = require("node:test");
const assert = require("node:assert");
const twilio = require("twilio");

process.env.GCLOUD_PROJECT = "nirantarcrm";
delete process.env.APP_BASE_URL;
delete process.env.TWILIO_WEBHOOK_HOSTS;
const { isValidTwilioRequest, candidateUrls, idempotencyToken } = require("../src/lib/twilioSignature");

const TOKEN = "secret-token";
const BODY = { AccountSid: "AC" + "0".repeat(32), CallSid: "CA" + "1".repeat(32), RecordingSid: "RE" + "2".repeat(32) };
const CF = "us-central1-nirantarcrm.cloudfunctions.net";

/** A request as Cloud Functions gen2 hands it over: the function name is stripped from the path. */
function req({ signedUrl, path = "/", query = "", headers = {}, body = BODY, token = TOKEN }) {
  const h = { host: CF, ...headers };
  if (signedUrl) h["x-twilio-signature"] = twilio.getExpectedTwilioSignature(token, signedUrl, body);
  const url = `${path}${query ? `?${query}` : ""}`;
  return { method: "POST", body, headers: h, originalUrl: url, url, get: (k) => h[k.toLowerCase()] };
}

test.afterEach(() => {
  delete process.env.FUNCTION_TARGET;
  delete process.env.K_SERVICE;
  delete process.env.APP_BASE_URL;
});

test("accepts the function's own Cloud Functions URL, with its exact query", () => {
  const q = "accountId=a1&trigger=auto";
  const r = req({ signedUrl: `https://${CF}/recordingStatus?${q}`, query: q });
  assert.ok(isValidTwilioRequest(r, TOKEN, { functionName: "recordingStatus" }));
  assert.ok(!isValidTwilioRequest(r, "wrong-token", { functionName: "recordingStatus" }));
});

test("a request signed for ANOTHER endpoint can't be replayed against this one", () => {
  const signedForSms = req({ signedUrl: `https://${CF}/smsInbound` });
  assert.ok(isValidTwilioRequest(signedForSms, TOKEN, { functionName: "smsInbound" }));
  assert.ok(!isValidTwilioRequest(signedForSms, TOKEN, { functionName: "recordingStatus" }));
  assert.ok(!isValidTwilioRequest(signedForSms, TOKEN, { functionName: "voiceOutbound" }));
  // ...not even by addressing it at a sub-path of this function
  const subPath = req({ signedUrl: `https://${CF}/smsInbound`, path: "/smsInbound" });
  assert.ok(!isValidTwilioRequest(subPath, TOKEN, { functionName: "recordingStatus" }));
});

test("an attacker-controlled Host / X-Forwarded-Host is ignored", () => {
  const evil = "evil.example";
  const r = req({ signedUrl: `https://${evil}/recordingStatus?accountId=a1`, query: "accountId=a1", headers: { "x-forwarded-host": evil, host: evil } });
  assert.ok(!isValidTwilioRequest(r, TOKEN, { functionName: "recordingStatus" }));
  assert.ok(!candidateUrls(r, "recordingStatus").some((u) => u.includes(evil)));
});

test("a query string can't be added to a URL Twilio signed without one", () => {
  const r = req({ signedUrl: `https://${CF}/voiceInbound`, query: "accountId=b1" });
  assert.ok(!isValidTwilioRequest(r, TOKEN, { functionName: "voiceInbound" }));
  const plain = req({ signedUrl: `https://${CF}/voiceInbound` });
  assert.ok(isValidTwilioRequest(plain, TOKEN, { functionName: "voiceInbound" }));
});

test("the hosting rewrite of THIS function on our hosting domains still validates", () => {
  const signed = "https://nirantarcrm.web.app/webhooks/voice-inbound";
  const r = req({ signedUrl: signed, path: "/webhooks/voice-inbound", headers: { "x-forwarded-host": "nirantarcrm.web.app" } });
  assert.ok(isValidTwilioRequest(r, TOKEN, { functionName: "voiceInbound" }));
  assert.ok(!isValidTwilioRequest(r, TOKEN, { functionName: "voiceOutbound" }));
  // custom app domain configured through APP_BASE_URL
  process.env.APP_BASE_URL = "https://app.example.com";
  const custom = req({ signedUrl: "https://app.example.com/webhooks/message-status", path: "/webhooks/message-status", headers: { "x-forwarded-host": "app.example.com" } });
  assert.ok(isValidTwilioRequest(custom, TOKEN, { functionName: "smsStatusCallback" }));
});

test("the function's own Cloud Run host is accepted; another service's is not", () => {
  const own = "recordingstatus-abc123-uc.a.run.app";
  const r = req({ signedUrl: `https://${own}/?accountId=a1`, query: "accountId=a1", headers: { host: own } });
  assert.ok(isValidTwilioRequest(r, TOKEN, { functionName: "recordingStatus" }));
  const other = "attacker-abc123-uc.a.run.app";
  const r2 = req({ signedUrl: `https://${other}/?accountId=a1`, query: "accountId=a1", headers: { host: other } });
  assert.ok(!isValidTwilioRequest(r2, TOKEN, { functionName: "recordingStatus" }));
});

test("without an explicit name the runtime's FUNCTION_TARGET / K_SERVICE decides (SMS webhooks rely on it)", () => {
  const r = req({ signedUrl: `https://${CF}/smsInbound` });
  process.env.FUNCTION_TARGET = "smsInbound";
  assert.ok(isValidTwilioRequest(r, TOKEN));
  process.env.FUNCTION_TARGET = "recordingStatus";
  assert.ok(!isValidTwilioRequest(r, TOKEN));
  delete process.env.FUNCTION_TARGET;
  process.env.K_SERVICE = "smsinbound";
  assert.ok(isValidTwilioRequest(r, TOKEN));
});

test("missing signature or token is rejected; the idempotency header is read", () => {
  const r = req({});
  assert.ok(!isValidTwilioRequest(r, TOKEN, { functionName: "recordingStatus" }));
  assert.ok(!isValidTwilioRequest(req({ signedUrl: `https://${CF}/recordingStatus` }), "", { functionName: "recordingStatus" }));
  assert.strictEqual(idempotencyToken(req({ headers: { "i-twilio-idempotency-token": " abc " } })), "abc");
  assert.strictEqual(idempotencyToken(req({})), null);
});
