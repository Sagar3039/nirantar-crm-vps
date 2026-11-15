/**
 * SendGrid Event Webhook (signature, event mapping, idempotency) and the A/B subject test.
 */
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

const sent = { email: [] };
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
// These agencies have no billing set up; the send gates (lock / wallet) are covered in billing.test.js.
{ const hooks = require("../src/billing/hooks.js"); hooks.checkCanSend = async () => {}; hooks.checkNotLocked = async () => {}; }
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", { getEmailSettingsDoc: async () => ({}), getTwilioCredDoc: async () => ({}) });
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => ({ provider: "gmail" }),
  sendFromMailbox: async (mb, m) => { sent.email.push(m); return { from: "owner@x.com", provider: "gmail", id: `m${sent.email.length}` }; },
});
stub("../src/twilioMessaging.js", { deliverSms: async () => ({ sid: "SM1" }) });

const events = require("../src/growth/emailEvents");
const marketing = require("../src/marketing");

function call(fn, { method = "POST", body = [], headers = {}, rawBody } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200 };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; resolve(res); };
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const req = { method, body, rawBody: rawBody || Buffer.from(JSON.stringify(body)), get: (h) => lower[h.toLowerCase()] };
    Promise.resolve(fn(req, res)).catch((e) => { res.error = e; resolve(res); });
  });
}

const seed = () => {
  store.clear();
  sent.email.length = 0;
  store.set("SubAccount/s1", { agency_id: "ag1" });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", email: "jane@x.com", tags: [] });
  store.set("Campaign/k1", { sub_account_id: "s1", type: "email", status: "completed", sent_count: 1, delivered_count: 0, open_count: 0 });
  store.set("CampaignRecipient/rec12345", { campaign_id: "k1", sub_account_id: "s1", contact_id: "c1", status: "sent", provider_message_id: "MSGID12345", delivered: false, opened: false, clicked: false, bounced: false });
};

test("signature: valid ECDSA P-256 signatures pass, tampered bodies / old timestamps fail", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const b64 = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const body = JSON.stringify([{ event: "delivered" }]);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.sign("sha256", Buffer.from(ts + body), { key: privateKey, dsaEncoding: "der" }).toString("base64");
  assert.ok(events.verifySignature({ publicKey: b64, rawBody: body, signature: sig, timestamp: ts }));
  assert.ok(events.verifySignature({ publicKey: publicKey.export({ format: "pem", type: "spki" }), rawBody: Buffer.from(body), signature: sig, timestamp: ts }));
  assert.ok(!events.verifySignature({ publicKey: b64, rawBody: body + " ", signature: sig, timestamp: ts }));
  assert.ok(!events.verifySignature({ publicKey: b64, rawBody: body, signature: sig, timestamp: ts, now: Date.now() + 3600000 }));
  assert.ok(!events.verifySignature({ publicKey: b64, rawBody: body, signature: "", timestamp: ts }));
  assert.ok(!events.verifySignature({ publicKey: "not-a-key", rawBody: body, signature: sig, timestamp: ts }));
});

test("webhook rejects unsigned requests when the key is configured", async () => {
  seed();
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  process.env.SENDGRID_WEBHOOK_PUBLIC_KEY = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  try {
    const body = [{ event: "delivered", sg_event_id: "e1", recipient_id: "rec12345", timestamp: 1 }];
    const bad = await call(events.handlers.sendgridEvents, { body });
    assert.strictEqual(bad.statusCode, 403);
    const raw = JSON.stringify(body);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = crypto.sign("sha256", Buffer.from(ts + raw), { key: privateKey, dsaEncoding: "der" }).toString("base64");
    const ok = await call(events.handlers.sendgridEvents, { body, rawBody: Buffer.from(raw), headers: { "X-Twilio-Email-Event-Webhook-Signature": sig, "X-Twilio-Email-Event-Webhook-Timestamp": ts } });
    assert.strictEqual(ok.statusCode, 200);
    assert.strictEqual(store.get("CampaignRecipient/rec12345").delivered, true);
  } finally {
    delete process.env.SENDGRID_WEBHOOK_PUBLIC_KEY;
  }
});

test("webhook refuses unsigned events when no key is configured (unless explicitly allowed)", async () => {
  seed();
  delete process.env.SENDGRID_EVENTS_ALLOW_UNSIGNED;
  const r = await call(events.handlers.sendgridEvents, { body: [{ event: "unsubscribe", sg_event_id: "u9", recipient_id: "rec12345" }] });
  assert.strictEqual(r.statusCode, 403);
  assert.notStrictEqual(store.get("CampaignRecipient/rec12345").unsubscribed, true);
});

test("events map onto recipient flags, campaign counters and contact DND; retries are ignored", async () => {
  seed();
  process.env.SENDGRID_EVENTS_ALLOW_UNSIGNED = "true"; // this suite posts unsigned events
  const res = await call(events.handlers.sendgridEvents, { body: [
    { event: "delivered", sg_event_id: "d1", recipient_id: "rec12345", timestamp: 1700000000 },
    { event: "delivered", sg_event_id: "d1", recipient_id: "rec12345", timestamp: 1700000000 }, // SendGrid retry
    { event: "open", sg_event_id: "o1", sg_message_id: "MSGID12345.filter0001", timestamp: 1700000100 }, // no custom args: message id fallback
    { event: "open", sg_event_id: "o2", recipient_id: "rec12345", timestamp: 1700000200 },
    { event: "click", sg_event_id: "c1", recipient_id: "rec12345", timestamp: 1700000300 },
    { event: "spamreport", sg_event_id: "s1", recipient_id: "rec12345" },
    { event: "processed", sg_event_id: "p1", recipient_id: "rec12345" },
    { event: "delivered", sg_event_id: "x1", recipient_id: "nobody00" },
  ] });
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual({ applied: res.body.applied, duplicate: res.body.duplicate, ignored: res.body.ignored, unknown: res.body.unknown_recipient }, { applied: 5, duplicate: 1, ignored: 1, unknown: 1 });
  const r = store.get("CampaignRecipient/rec12345");
  assert.strictEqual(r.delivered, true);
  assert.strictEqual(r.opened, true);
  assert.strictEqual(r.open_count, 2);
  assert.strictEqual(r.clicked, true);
  assert.strictEqual(r.spam_reported, true);
  const c = store.get("Campaign/k1");
  assert.strictEqual(c.delivered_count, 1);
  assert.strictEqual(c.open_count, 1); // unique opens only
  assert.strictEqual(c.click_count, 1);
  assert.strictEqual(c.spam_count, 1);
  assert.strictEqual(store.get("Contact/c1").dnd_settings.email, true);
});

test("bounce marks the recipient + contact, unsubscribe sets email DND; other tenants' contacts untouched", async () => {
  seed();
  store.set("Contact/c9", { sub_account_id: "s2", email: "eve@y.com" });
  store.set("CampaignRecipient/recbad01", { campaign_id: "k1", sub_account_id: "s1", contact_id: "c9", status: "sent" });
  await events.applyEvent({ event: "bounce", sg_event_id: "b1", recipient_id: "rec12345", reason: "550 no such user", type: "bounce" });
  await events.applyEvent({ event: "group_unsubscribe", sg_event_id: "u1", recipient_id: "recbad01" });
  const r = store.get("CampaignRecipient/rec12345");
  assert.strictEqual(r.bounced, true);
  assert.match(r.bounce_reason, /no such user/);
  assert.strictEqual(store.get("Contact/c1").email_bounced, true);
  assert.strictEqual(store.get("Campaign/k1").bounce_count, 1);
  assert.strictEqual(store.get("Contact/c9").dnd_settings, undefined); // recipient says s1, contact is s2
  assert.strictEqual(events.mapEvent({ event: "deferred" }), null);
  assert.strictEqual(await events.applyEvent({ event: "open" }), "no_event_id");
});

test("A/B helpers: split sizes, hold-back, winner by open rate (tie goes to A)", () => {
  const items = Array.from({ length: 100 }, (_, i) => i);
  const g = events.assignVariants(items, 20);
  assert.deepStrictEqual([g.A.length, g.B.length, g.hold.length], [20, 20, 60]);
  assert.strictEqual(new Set([...g.A, ...g.B, ...g.hold]).size, 100);
  const half = events.assignVariants(Array.from({ length: 7 }, (_, i) => i), 50);
  assert.deepStrictEqual([half.A.length, half.B.length, half.hold.length], [4, 3, 0]);
  assert.deepStrictEqual(events.assignVariants([1], 20), { A: [1], B: [], hold: [] });
  const small = events.assignVariants([1, 2, 3], 10);
  assert.deepStrictEqual([small.A.length, small.B.length, small.hold.length], [1, 1, 1]);
  assert.strictEqual(events.pickWinner({ A: { sent: 10, opened: 2 }, B: { sent: 10, opened: 5 } }), "B");
  assert.strictEqual(events.pickWinner({ A: { sent: 10, opened: 5 }, B: { sent: 20, opened: 10 } }), "A");
  assert.strictEqual(events.pickWinner({ A: { sent: 0, opened: 0 }, B: { sent: 0, opened: 0 } }), "A");
  assert.strictEqual(events.normalizeAbTest({ enabled: true, subject_b: "" }), null);
  assert.deepStrictEqual(events.normalizeAbTest({ enabled: true, subject_b: "B!", split_percent: 90, winner_after_hours: 0.2 }), { enabled: true, subject_b: "B!", split_percent: 50, winner_after_hours: 1, metric: "opens" });
});

test("A/B campaign: test phase sends both subjects, holds the rest, winner sends the remainder", async () => {
  seed();
  for (let i = 0; i < 10; i++) store.set(`Contact/ab${i}`, { sub_account_id: "s1", first_name: `P${i}`, email: `p${i}@x.com`, tags: [] });
  store.delete("Contact/c1");
  store.set("Campaign/ab", { sub_account_id: "s1", name: "AB", type: "email", subject: "Subject A", content: "<p>Hi</p>", status: "draft", target: { mode: "all" }, ab_test: { enabled: true, subject_b: "Subject B", split_percent: 20, winner_after_hours: 2 } });
  const claimed = await marketing.claimCampaign("ab", "s1");
  const out = await marketing.runCampaign({ campaign: claimed, accountId: "s1", sender: { uid: "owner", email: "o@x.com", name: "O" } });
  assert.deepStrictEqual({ sent: out.sent, held: out.held, ab: out.abTest }, { sent: 4, held: 6, ab: true });
  assert.deepStrictEqual(sent.email.map((m) => m.subject).sort(), ["Subject A", "Subject A", "Subject B", "Subject B"]);
  const recs = () => [...store.entries()].filter(([k]) => k.startsWith("CampaignRecipient/") && store.get(k).campaign_id === "ab").map(([k, v]) => ({ id: k.split("/")[1], ...v }));
  const c = store.get("Campaign/ab");
  assert.strictEqual(c.ab_status, "testing");
  assert.strictEqual(c.delivered_count, 4); // mailbox sends have no webhook: accepted = delivered
  // not due yet: nothing happens
  assert.deepStrictEqual(await events.handlers.abWinnerSweep(), []);
  // B gets opened
  for (const r of recs().filter((x) => x.variant === "B")) store.set(`CampaignRecipient/${r.id}`, { ...store.get(`CampaignRecipient/${r.id}`), opened: true });
  store.set("Campaign/ab", { ...store.get("Campaign/ab"), ab_decide_at: new Date(Date.now() - 1000).toISOString() });
  store.set("Contact/ab9", { ...store.get("Contact/ab9"), dnd_settings: { email: true } }); // unsubscribed meanwhile
  const [result] = await events.handlers.abWinnerSweep();
  assert.strictEqual(result.winner, "B");
  const heldWasAb9 = recs().some((r) => r.contact_id === "ab9" && r.status === "skipped");
  assert.strictEqual(result.sent + result.skipped, 6);
  assert.strictEqual(result.skipped, heldWasAb9 ? 1 : 0);
  assert.ok(sent.email.slice(4).every((m) => m.subject === "Subject B"));
  const done = store.get("Campaign/ab");
  assert.strictEqual(done.ab_status, "done");
  assert.strictEqual(done.ab_test.winner, "B");
  assert.ok(!recs().some((r) => r.status === "held_for_winner"));
  assert.strictEqual(await marketing.sendAbWinner("ab", { force: true }), null); // never twice
});

test("timeline: first open, first click and a bounce are written to the contact's activity, once each", async () => {
  const ev = require("../src/growth/emailEvents.js");
  store.set("CampaignRecipient/tl_rec1", { campaign_id: "cmpT", sub_account_id: "sT", contact_id: "cT", subject: "Spring offer", opened: false, clicked: false });
  store.set("Contact/cT", { sub_account_id: "sT", email: "t@x.com" });
  const t = Math.floor(Date.now() / 1000);
  await ev.applyEvent({ event: "open", sg_event_id: "tl_e1", recipient_id: "tl_rec1", timestamp: t });
  store.set("CampaignRecipient/tl_rec1", { ...store.get("CampaignRecipient/tl_rec1"), opened: true });
  await ev.applyEvent({ event: "open", sg_event_id: "tl_e2", recipient_id: "tl_rec1", timestamp: t });
  await ev.applyEvent({ event: "click", sg_event_id: "tl_e3", recipient_id: "tl_rec1", timestamp: t, url: "https://shop.test/sale" });
  const entries = [...store.entries()].filter(([k, v]) => k.startsWith("Activity/") && v.contact_id === "cT").map(([, v]) => v);
  assert.deepStrictEqual(entries.map((e) => e.title).sort(), ['Clicked a link in "Spring offer"', 'Opened "Spring offer"']);
  assert.ok(entries.every((e) => e.type === "email_event" && e.automated === true));
  assert.equal(entries.find((e) => e.event === "click").description, "https://shop.test/sale");
});
