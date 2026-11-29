/** Reputation on a real PostgreSQL: settings, review requests (SMS / email), reviews + review_received, widget, workflow step. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { sendReviewRequestAction } from "../src/reputation/index.js";
import { actionFor } from "../src/workflows/actions.js";
import { eventsFromOutbox } from "../src/workflows/sources.js";

const sms = [];
const mails = [];
const config = {
  logger: false, streamSecret: "s", corsOrigins: [], publicBaseUrl: "https://crm.example.test", publicApiUrl: "https://crm.example.test/api", emailTransport: null,
  reputationDeps: {
    sendSms: async (accountId, m) => { sms.push({ accountId, ...m }); return { sid: `SM${sms.length}`, formattedTo: m.to, formattedFrom: "+15550001111", isWhatsApp: false }; },
    email: { send: async (m) => { mails.push(m); return { id: `ses${mails.length}`, provider: "ses", from: "no-reply@example.test" }; } },
    apiUrl: "https://crm.example.test/api",
  },
};
let db;
let app;
before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  await db.pool.query(
    `INSERT INTO contacts (id, sub_account_id, agency_id, first_name, email, phone, dnd_settings) VALUES
     ('c1', 'S1', 'A1', 'Asha', 'asha@example.test', '+919800000001', '{}'), ('c2', 'S1', 'A1', 'Quiet', 'q@example.test', '+919800000002', '{"sms": true}'),
     ('c3', 'S1', 'A1', 'NoPhone', 'np@example.test', NULL, '{}')`,
  );
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => { await app?.close(); await db?.stop(); });

const call = (name, body, uid = "agencyOwner") => app.inject({ method: "POST", url: `/v1/callables/${name}`, headers: auth(uid), payload: { accountId: "S1", ...body } });

test("settings: link required, validation, server token, viewers refused", async () => {
  const none = await call("sendReviewRequest", { contactIds: ["c1"], channel: "sms" });
  assert.equal(none.statusCode, 409);
  assert.equal((await call("saveReputationSettings", { settings: { review_link: "javascript:x" } })).statusCode, 400);
  assert.equal((await call("saveReputationSettings", { settings: {} }, "viewer")).statusCode, 403);
  const r = await call("saveReputationSettings", { settings: { google_review_url: "https://g.page/r/abc", widget_enabled: true, widget_min_rating: 4 } });
  assert.equal(r.statusCode, 200, r.body);
  const s = r.json().settings;
  assert.match(s.widget_token, /^[0-9a-f]{32}$/);
  const again = (await call("saveReputationSettings", { settings: { google_review_url: "https://g.page/r/abc", widget_enabled: true } })).json().settings;
  assert.equal(again.widget_token, s.widget_token);
});

test("send review requests by SMS and email: DND, no phone, activity, log, recipient row", async () => {
  const r = await call("sendReviewRequest", { contactIds: ["c1", "c2", "c3", "nope"], channel: "sms" }, "subAdmin");
  assert.equal(r.statusCode, 200, r.body);
  const out = r.json();
  assert.deepEqual({ sent: out.sent, skipped: out.skipped, failed: out.failed }, { sent: 1, skipped: 3, failed: 0 });
  assert.match(sms[0].message, /^Hi Asha, thanks for choosing Sub One! .* https:\/\/g\.page\/r\/abc$/);
  const act = (await db.pool.query("SELECT * FROM activities WHERE contact_id = 'c1' AND type = 'sms'")).rows[0];
  assert.equal(act.direction, "outbound");
  assert.equal(act.data.review_request, true);
  const logs = (await db.pool.query("SELECT doc FROM app_review_requests ORDER BY created_at")).rows.map((x) => x.doc.status);
  assert.deepEqual(logs.sort(), ["sent", "skipped", "skipped"]);
  const e = await call("sendReviewRequest", { contactIds: ["c1"], channel: "email" });
  assert.equal(e.json().sent, 1);
  const m = mails[0];
  assert.equal(m.subject, "How did we do, Asha?");
  assert.match(m.html, /unsubscribe/i);
  assert.ok(m.headers["List-Unsubscribe"]);
  const rec = (await db.pool.query("SELECT * FROM campaign_recipients WHERE id = $1", [m.recipientId])).rows[0];
  assert.equal(rec.status, "sent");
  assert.equal(rec.parent_collection, "ReviewRequest");
  assert.equal((await db.pool.query("SELECT extra->>'last_review_request_at' AS t FROM contacts WHERE id = 'c1'")).rows[0].t !== null, true);
});

test("reviews: CRUD, review_received once, widget json / js", async () => {
  const add = async (body) => (await app.inject({ method: "POST", url: "/v1/accounts/S1/reviews", headers: auth("staff"), payload: body })).json().id;
  const r1 = await add({ reviewer_name: "Asha", rating: 5, review_text: "Great", status: "approved", contact_id: "c1", platform: "google", review_date: "2026-11-10" });
  await add({ reviewer_name: "Low", rating: 2, review_text: "Meh", status: "approved", reviewer_email: "asha@example.test" });
  await add({ reviewer_name: "Hidden", rating: 5, status: "pending" });
  const ev = (await db.pool.query("SELECT * FROM outbox WHERE topic = 'workflow.event' AND after->>'type' = 'review_received' ORDER BY id")).rows;
  assert.equal(ev.length, 2);
  const [e1] = eventsFromOutbox(ev[0]);
  assert.equal(e1.payload.rating, 5);
  assert.equal(e1.contactId, "c1");
  assert.equal(ev[1].after.contact_email, "asha@example.test");
  assert.equal((await app.inject({ method: "PATCH", url: `/v1/accounts/S1/reviews/${r1}`, headers: auth("staff"), payload: { reply: "Thanks!", status: "responded" } })).statusCode, 200);
  assert.equal((await app.inject({ method: "PATCH", url: `/v1/accounts/S2/reviews/${r1}`, headers: auth("otherOwner"), payload: { reply: "x" } })).statusCode, 404);
  const token = (await db.pool.query("SELECT doc->>'widget_token' AS t FROM app_reputation_settings WHERE id = 'S1'")).rows[0].t;
  const w = await app.inject({ method: "GET", url: `/v1/public/reviews/S1/${token}.json` });
  assert.equal(w.statusCode, 200);
  assert.deepEqual(w.json().reviews.map((r) => [r.reviewer_name, r.reply]), [["Asha", "Thanks!"]]);
  assert.equal(w.json().average, 5);
  const js = await app.inject({ method: "GET", url: `/v1/public/reviews/S1/${token}.js` });
  assert.match(js.headers["content-type"], /javascript/);
  assert.match(js.body, /crm\.example\.test\/api\/v1\/public\/reviews\/S1\//);
  assert.equal((await app.inject({ method: "GET", url: "/v1/public/reviews/S1/wrongtoken.json" })).statusCode, 404);
  const list = await app.inject({ method: "GET", url: "/v1/accounts/S1/reviews", headers: auth("viewer") });
  assert.equal(list.json().reviews.length, 3);
});

test("workflow step send_review_request", async () => {
  assert.ok(actionFor("send_review_request").external);
  const contact = { id: "c1", sub_account_id: "S1", first_name: "Asha", phone: "+919800000001", email: "asha@example.test", dnd_settings: {} };
  const run = { runId: "r1", automation: { id: "wf1", sub_account_id: "S1", owner_uid: "staff" }, contact, subAccount: { id: "S1", agency_id: "A1", name: "Sub One" } };
  const a = sendReviewRequestAction(db.pool, config, {});
  const x = { cfg: { channel: "sms" }, run, db: db.pool };
  const before = sms.length;
  const out = await a.send(x, a.prepare(x));
  assert.equal(out.ok, true);
  assert.equal(sms.length, before + 1);
  assert.equal(a.record(null, x, { channel: "sms" }), "Review request sent by SMS.");
  const logged = (await db.pool.query("SELECT doc FROM app_review_requests WHERE doc @> '{\"automation_id\": \"wf1\"}'")).rows[0].doc;
  assert.equal(logged.source, "workflow");
  await assert.rejects(a.send({ ...x, run: { ...run, contact: { ...contact, dnd_settings: { sms: true } } } }, { channel: "sms" }), /Do Not Disturb/);
  assert.throws(() => sendReviewRequestAction(db.pool, config, { AUTOMATED_SENDS: "off" }).prepare(x), /AUTOMATED_SENDS=off/);
  assert.equal((await a.preview(x)).outcome, "would_run");
});
