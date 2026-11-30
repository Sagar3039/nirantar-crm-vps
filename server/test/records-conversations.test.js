/**
 * Conversations / marketing reads and sends the pages used to make in Firestore or through Cloud Functions, on a real
 * PostgreSQL (src/records/conversationStats.js, conversationEmail.js, marketingExtras.js): Analytics totals, Message
 * info extras, the composer e-mail (SES fake), the settings test e-mail and the affiliate referral counts.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createFakeTransport } from "../src/email/transport.js";

let db;
let app;
const transport = createFakeTransport();
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], emailTransport: transport, publicApiUrl: "https://crm.test/api" } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid = "agencyOwner", body) => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const act = (id, type, direction, daysAgo = 0) => db.pool.query(
  "INSERT INTO activities (id, sub_account_id, type, direction, status, body, data, created_at) VALUES ($1, 'S1', $2, $3, 'sent', 'x', '{}', now() - make_interval(days => $4))",
  [id, type, direction, daysAgo]);

describe("conversations analytics + message info", () => {
  test("stats: sent / received customer messages, last 7 days of the inbox (notes too)", async () => {
    await act("statA00000000000001", "sms", "outbound", 1);
    await act("statA00000000000002", "sms", "inbound", 1);
    await act("statA00000000000003", "email", "inbound", 30);
    await act("statA00000000000004", "note", "internal", 2);
    await act("statA00000000000005", "task", "internal", 1); // not a message
    const s = await ok("GET", "/v1/accounts/S1/conversations/stats");
    assert.deepEqual(s, { sent: 1, received: 2, last7: 3 });
    assert.deepEqual(await ok("GET", "/v1/accounts/S2/conversations/stats", undefined, "otherOwner"), { sent: 0, received: 0, last7: 0 });
    assert.equal((await call("GET", "/v1/accounts/S1/conversations/stats", "outsider")).statusCode, 403);
  });

  test("message extras: recipient by id or campaign + contact, origin campaign / bulk", async () => {
    await db.pool.query("INSERT INTO campaigns (id, sub_account_id, name) VALUES ('campX0000000000001', 'S1', 'Autumn sale')");
    await db.pool.query(`INSERT INTO campaign_recipients (id, campaign_id, sub_account_id, contact_id, email, status, opened, open_count, bounced, unsub_token)
                         VALUES ('rcpX00000000000001', 'campX0000000000001', 'S1', 'cntX0000000000001', 'a@x.test', 'sent', true, 2, false, 'secret-token')`);
    const r = await ok("GET", "/v1/accounts/S1/message-extras?campaign_id=campX0000000000001&contact_id=cntX0000000000001");
    assert.equal(r.recipient.id, "rcpX00000000000001");
    assert.equal(r.recipient.open_count, 2);
    assert.equal(r.recipient.unsub_token, undefined);
    assert.deepEqual(r.origin, { kind: "campaign", id: "campX0000000000001", name: "Autumn sale" });
    assert.equal((await ok("GET", "/v1/accounts/S1/message-extras?recipient_id=rcpX00000000000001")).recipient.email, "a@x.test");
    await db.pool.query("INSERT INTO jobs (id, sub_account_id, type, title) VALUES ('jobX00000000000001', 'S1', 'send_email', 'Bulk email: news')");
    assert.deepEqual((await ok("GET", "/v1/accounts/S1/message-extras?bulk_action_id=jobX00000000000001")).origin, { kind: "bulk", id: "jobX00000000000001", name: "Bulk email: news" });
    // another sub-account sees nothing of it
    const other = await ok("GET", "/v1/accounts/S2/message-extras?recipient_id=rcpX00000000000001", undefined, "otherOwner");
    assert.equal(other.recipient, null);
  });
});

describe("composer e-mail on the VPS", () => {
  let contact;
  before(async () => {
    contact = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Eva", email: "eva@example.test" }, "agencyOwner", 201)).contact;
  });

  test("sends through SES and stores the outbound e-mail in activities (outbox message.created)", async () => {
    const before = transport.sent.length;
    const r = await ok("POST", "/v1/accounts/S1/messages/email", { to: "eva@example.test", subject: "Hello", text: "Hi Eva", contactId: contact.id, senderName: "Sam" }, "agencyOwner", 201);
    assert.equal(transport.sent.length, before + 1);
    assert.equal(transport.sent.at(-1).subject, "Hello");
    const { rows } = await db.pool.query("SELECT type, direction, status, title, contact_id, data FROM activities WHERE id = $1", [r.activityId]);
    assert.equal(rows[0].type, "email");
    assert.equal(rows[0].direction, "outbound");
    assert.equal(rows[0].contact_id, contact.id);
    assert.equal(rows[0].data.contact_email, "eva@example.test");
    assert.ok((await db.pool.query("SELECT 1 FROM outbox WHERE entity_id = $1", [r.activityId])).rows.length >= 1);
    assert.equal(r.message.type, "email");
  });

  test("refusals: viewer, bad address, DND, another sub-account's contact", async () => {
    assert.equal((await call("POST", "/v1/accounts/S1/messages/email", "viewer", { to: "eva@example.test", subject: "x", text: "y" })).statusCode, 403);
    assert.equal((await call("POST", "/v1/accounts/S1/messages/email", "agencyOwner", { to: "nope", subject: "x", text: "y" })).statusCode, 400);
    await db.pool.query("UPDATE contacts SET dnd_settings = '{\"email\": true}' WHERE id = $1", [contact.id]);
    assert.equal((await call("POST", "/v1/accounts/S1/messages/email", "agencyOwner", { to: "eva@example.test", subject: "x", text: "y", contactId: contact.id })).statusCode, 400);
    await db.pool.query("UPDATE contacts SET dnd_settings = '{}' WHERE id = $1", [contact.id]);
    assert.equal((await call("POST", "/v1/accounts/S2/messages/email", "otherOwner", { to: "eva@example.test", subject: "x", text: "y", contactId: contact.id })).statusCode, 404);
  });

  test("settings test e-mail goes to the caller", async () => {
    const r = await ok("POST", "/v1/accounts/S1/email/test", {});
    assert.equal(r.to, "agencyOwner@example.test");
    assert.equal(transport.sent.at(-1).to, "agencyOwner@example.test");
  });
});

describe("affiliate referrals", () => {
  test("counts and referred contacts per code, this sub-account only", async () => {
    await ok("POST", "/v1/accounts/S1/contacts", { first_name: "R1", email: "r1@x.test", referred_by: "ANNA" }, "agencyOwner", 201);
    await ok("POST", "/v1/accounts/S1/contacts", { first_name: "R2", email: "r2@x.test", referred_by: "ANNA" }, "agencyOwner", 201);
    await ok("POST", "/v1/accounts/S1/contacts", { first_name: "R3", email: "r3@x.test", referred_by: "BEN" }, "agencyOwner", 201);
    const r = await ok("GET", "/v1/accounts/S1/contacts/referrals?codes=ANNA,BEN,NONE");
    assert.deepEqual(r.counts, { ANNA: 2, BEN: 1 });
    assert.equal(r.contacts.length, 3);
    assert.ok(r.contacts.every((c) => ["ANNA", "BEN"].includes(c.referred_by)));
    assert.deepEqual((await ok("GET", "/v1/accounts/S2/contacts/referrals?codes=ANNA", undefined, "otherOwner")).counts, {});
    assert.deepEqual(await ok("GET", "/v1/accounts/S1/contacts/referrals"), { counts: {}, contacts: [] });
  });
});
