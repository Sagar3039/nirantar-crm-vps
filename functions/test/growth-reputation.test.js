/** Reputation: review requests (DND, missing link, SMS/email logging) and the public review widget. */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

const sent = { sms: [], email: [] };
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", { getEmailSettingsDoc: async () => ({}) });
stub("../src/twilioMessaging.js", { deliverSms: async (sub, { to, message }) => { sent.sms.push({ sub, to, message }); return { sid: "SM1", formattedTo: to, isWhatsApp: false }; } });
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => ({ provider: "gmail" }),
  sendFromMailbox: async (mb, m) => { sent.email.push(m); return { from: "owner@x.com", provider: "gmail" }; },
});

const rep = require("../src/growth/reputation");

const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([, v]) => v);
function seed({ link = "https://g.page/r/abc/review" } = {}) {
  store.clear(); sent.sms.length = 0; sent.email.length = 0;
  store.set("SubAccount/s1", { name: "Acme Dental", agency_id: "ag1" });
  store.set("ReputationSettings/s1", { sub_account_id: "s1", google_review_url: link, widget_enabled: true, widget_token: "tok123abc", widget_min_rating: 4 });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", email: "jane@x.com", phone: "+15551230001" });
  store.set("Contact/c2", { sub_account_id: "s1", first_name: "Bob", phone: "+15551230002", dnd_settings: { sms: true } });
}
const contact = (id) => ({ id, ...store.get(`Contact/${id}`) });
const sub = { id: "s1", name: "Acme Dental", agency_id: "ag1" };

test("SMS review request renders the link, logs ReviewRequest + Activity", async () => {
  seed();
  const r = await rep.sendReviewRequestToContact({ subAccountId: "s1", subAccount: sub, contact: contact("c1"), channel: "sms", sentBy: { uid: "u1", name: "Sam" } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(sent.sms.length, 1);
  assert.match(sent.sms[0].message, /https:\/\/g\.page\/r\/abc\/review/);
  assert.match(sent.sms[0].message, /Jane/);
  const reqs = all("ReviewRequest");
  assert.strictEqual(reqs.length, 1);
  assert.strictEqual(reqs[0].status, "sent");
  assert.strictEqual(reqs[0].agency_id, "ag1");
  const acts = all("Activity");
  assert.strictEqual(acts.length, 1);
  assert.strictEqual(acts[0].direction, "outbound");
  assert.strictEqual(acts[0].review_request, true);
});

test("email review request goes through the mailbox", async () => {
  seed();
  const r = await rep.sendReviewRequestToContact({ subAccountId: "s1", subAccount: sub, contact: contact("c1"), channel: "email", sentBy: { uid: "u1" } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(sent.email.length, 1);
  assert.match(sent.email[0].text, /g\.page/);
});

test("DND contact is skipped and nothing is sent", async () => {
  seed();
  const r = await rep.sendReviewRequestToContact({ subAccountId: "s1", subAccount: sub, contact: contact("c2"), channel: "sms" });
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /Do Not Disturb/);
  assert.strictEqual(sent.sms.length, 0);
  assert.strictEqual(all("ReviewRequest")[0].status, "skipped");
});

test("missing review link fails without sending", async () => {
  seed({ link: "" });
  const r = await rep.sendReviewRequestToContact({ subAccountId: "s1", subAccount: sub, contact: contact("c1"), channel: "sms" });
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /review link/i);
  assert.strictEqual(sent.sms.length, 0);
});

test("contact of another sub-account is refused", async () => {
  seed();
  const r = await rep.sendReviewRequestToContact({ subAccountId: "s2", subAccount: sub, contact: contact("c1"), channel: "sms" });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(sent.sms.length, 0);
});

test("widget: wrong token / disabled -> null; only approved reviews above the minimum are public", async () => {
  seed();
  store.set("Review/r1", { sub_account_id: "s1", status: "approved", rating: 5, reviewer_name: "A", review_text: "<b>Great</b>", owner_note: "secret" });
  store.set("Review/r2", { sub_account_id: "s1", status: "pending", rating: 5, reviewer_name: "B", review_text: "x" });
  store.set("Review/r3", { sub_account_id: "s1", status: "approved", rating: 2, reviewer_name: "C", review_text: "bad" });
  store.set("Review/r4", { sub_account_id: "s2", status: "approved", rating: 5, reviewer_name: "D", review_text: "other tenant" });
  assert.strictEqual(await rep.widgetReviews("s1", "wrong"), null);
  const data = await rep.widgetReviews("s1", "tok123abc");
  assert.strictEqual(data.count, 1);
  assert.strictEqual(data.reviews[0].reviewer_name, "A");
  assert.strictEqual(data.reviews[0].owner_note, undefined);
  store.set("ReputationSettings/s1", { ...store.get("ReputationSettings/s1"), widget_enabled: false });
  assert.strictEqual(await rep.widgetReviews("s1", "tok123abc"), null);
});

test("widget HTTP handler: 404 on bad token, JSON + JS on good token", async () => {
  seed();
  store.set("Review/r1", { sub_account_id: "s1", status: "approved", rating: 5, reviewer_name: "A", review_text: "Great" });
  const call = (path) => new Promise((resolve) => {
    const res = { headers: {}, statusCode: 200 };
    res.status = (c) => { res.statusCode = c; return res; };
    res.set = (k, v) => { if (typeof k === "object") Object.assign(res.headers, k); else res.headers[k] = v; return res; };
    res.json = (b) => { res.body = b; resolve(res); };
    res.send = (b) => { res.body = b; resolve(res); };
    rep.handlers.reviewWidget({ method: "GET", path, originalUrl: path, protocol: "https", get: () => "example.com" }, res);
  });
  assert.strictEqual((await call("/s1/nope.json")).statusCode, 404);
  const ok = await call("/s1/tok123abc.json");
  assert.strictEqual(ok.statusCode, 200);
  assert.strictEqual(ok.body.count, 1);
  assert.strictEqual(ok.headers["Access-Control-Allow-Origin"], "*");
  const js = await call("/s1/tok123abc.js");
  assert.match(js.body, /data-nirantar-reviews/);
  assert.match(js.body, /tok123abc\.json/);
});
