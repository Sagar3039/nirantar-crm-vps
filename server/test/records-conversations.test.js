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
import { applyEvent } from "../src/email/events.js";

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
    // a domain S1 verified (before the first send: the sender lookup is cached for 30 s)
    await db.pool.query("INSERT INTO email_domains (domain, owner_key, sub_account_id, agency_id, token, verified, ses_verified, ownership_ok, dkim_status, verified_at) VALUES ('brand-s1.test', 'S1', 'S1', 'A1', 'manual', true, true, true, 'SUCCESS', now()) ON CONFLICT DO NOTHING");
  });

  test("From: the choices are the platform default and the verified domains; anything else is refused, never swapped", async () => {
    const o = await ok("GET", "/v1/accounts/S1/messages/email/from-options");
    assert.equal(o.defaultFrom, "no-reply@example.test");
    assert.deepEqual(o.domains, ["brand-s1.test"]);
    assert.equal((await call("GET", "/v1/accounts/S1/messages/email/from-options", "outsider")).statusCode, 403);
    const before = transport.sent.length;
    await ok("POST", "/v1/accounts/S1/messages/email", { to: "eva@example.test", subject: "From", text: "x", contactId: contact.id, from: "Info@Brand-S1.test", transport: "workspace", senderName: "Info desk" }, "agencyOwner", 201);
    assert.equal(transport.sent.at(-1).from, "info@brand-s1.test");
    assert.equal(transport.sent.at(-1).fromName, "Info desk");
    for (const from of ["boss@unverified.test", "someone@example.test", "not-an-address"]) {
      const r = await call("POST", "/v1/accounts/S1/messages/email", "agencyOwner", { to: "eva@example.test", subject: "x", text: "y", from, transport: "workspace" });
      assert.equal(r.statusCode, 400, from);
    }
    assert.equal(transport.sent.length, before + 1, "nothing sent for a refused From");
  });

  test("rich text: the HTML is cleaned, a plain-text alternative is added, merge fields are filled with fallbacks", async () => {
    await db.pool.query("UPDATE contacts SET last_name = NULL WHERE id = $1", [contact.id]);
    const html = '<p style="text-align:center;color:#c00;background:url(https://track.test/p.gif)" onclick="x()">Hi <b>{{contact.first_name}}</b> {{contact.last_name|friend}}<script>alert(1)</script></p>'
      + '<ul><li>One</li></ul><a href="javascript:alert(1)">bad</a> <a href="https://ok.test">ok</a><img src="https://img.test/a.png" alt="a"><iframe src="https://x.test"></iframe>';
    const r = await ok("POST", "/v1/accounts/S1/messages/email", { to: "eva@example.test", subject: "Hello {{contact.first_name|there}}", html, contactId: contact.id }, "agencyOwner", 201);
    const m = transport.sent.at(-1);
    assert.equal(m.subject, "Hello Eva");
    assert.match(m.html, /<p style="text-align: center; color: #c00">Hi <b>Eva<\/b> friend<\/p>/);
    assert.match(m.html, /<ul><li>One<\/li><\/ul>/);
    assert.match(m.html, /<a href="https:\/\/ok.test">ok<\/a>/);
    assert.match(m.html, /<img src="https:\/\/img.test\/a.png" alt="a">/);
    for (const bad of [/script/i, /onclick/i, /javascript:/i, /iframe/i, /url\(/i, /\{\{/]) assert.doesNotMatch(m.html, bad);
    assert.match(m.text, /Hi Eva friend/);
    assert.match(m.text, /One/);
    const { rows } = await db.pool.query("SELECT body, data FROM activities WHERE id = $1", [r.activityId]);
    assert.match(rows[0].body, /Hi Eva friend/);
    assert.doesNotMatch(rows[0].data.html, /script/i);
  });

  test("merge fields only a reply has: the contact's last message, the client portal, the company", async () => {
    await db.pool.query("INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, title, body) VALUES ('actInbound000000001', 'S1', $1, 'email', 'inbound', 'received', 'Where is my order?', 'It has not arrived yet')", [contact.id]);
    await db.pool.query("UPDATE contacts SET company_name = 'Eva Bakes' WHERE id = $1", [contact.id]);
    const was = process.env.APP_ORIGIN;
    process.env.APP_ORIGIN = "https://crm.example.test/";
    try {
      await ok("POST", "/v1/accounts/S1/messages/email", { to: "eva@example.test", subject: "Re: {{message.subject}}", text: "You wrote by {{message.channel}}: {{message.body}}. Portal: {{client_portal.link}} ({{client_portal.email}}). {{company.name}} {{company.phone|no phone}}", contactId: contact.id }, "agencyOwner", 201);
    } finally {
      if (was === undefined) delete process.env.APP_ORIGIN; else process.env.APP_ORIGIN = was;
    }
    const m = transport.sent.at(-1);
    assert.equal(m.subject, "Re: Where is my order?");
    assert.equal(m.text, "You wrote by Email: It has not arrived yet. Portal: https://crm.example.test/portal/S1 (eva@example.test). Eva Bakes no phone");
  });

  test("merge fields in a plain email: a value, an empty value with no fallback, the sender", async () => {
    await ok("POST", "/v1/accounts/S1/messages/email", { to: "eva@example.test", subject: "Hi", text: "Dear {{contact.first_name}}{{contact.last_name}}, {{user.name}}", contactId: contact.id }, "agencyOwner", 201);
    // the fake sign-in has no display name: {{user.name}} is the sender's email name
    assert.equal(transport.sent.at(-1).text, "Dear Eva, agencyOwner");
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

  test("CC / BCC are sent and kept on the message; a bad or suppressed address is refused before anything goes out", async () => {
    const r = await ok("POST", "/v1/accounts/S1/messages/email", { to: "eva@example.test", cc: ["lee@example.test"], bcc: "max@example.test, eva@example.test", subject: "Copies", text: "Hi", contactId: contact.id }, "agencyOwner", 201);
    assert.deepEqual([transport.sent.at(-1).cc, transport.sent.at(-1).bcc], [["lee@example.test"], ["max@example.test"]]);
    const data = (await db.pool.query("SELECT data FROM activities WHERE id = $1", [r.activityId])).rows[0].data;
    assert.deepEqual([data.cc, data.bcc], [["lee@example.test"], ["max@example.test"]]);
    const before = transport.sent.length;
    const bad = await call("POST", "/v1/accounts/S1/messages/email", "agencyOwner", { to: "eva@example.test", cc: "not an address", subject: "x", text: "y" });
    assert.equal(bad.statusCode, 400);
    assert.match(bad.json().error.message, /CC: "not" is not a valid email address/);
    await db.pool.query("INSERT INTO email_suppressions (sub_account_id, email_key, reason) VALUES ('S1', 'gone@example.test', 'unsubscribe')");
    const no = await call("POST", "/v1/accounts/S1/messages/email", "agencyOwner", { to: "eva@example.test", bcc: "gone@example.test", subject: "x", text: "y" });
    assert.equal(no.statusCode, 400);
    assert.match(no.json().error.message, /gone@example\.test is on this sub-account's suppression list/);
    assert.equal(transport.sent.length, before);
  });

  test("a CC address that bounces is blocked itself; the contact the email was for is not", async () => {
    const r = await ok("POST", "/v1/accounts/S1/messages/email", { to: "eva@example.test", cc: "dead@example.test", subject: "Copies", text: "Hi", contactId: contact.id }, "agencyOwner", 201);
    const out = await applyEvent(db.pool, { provider: "ses", event_id: "ev_cc_bounce", kind: "bounce", permanent: true, message_id: r.id, sub_account_id: "S1", addresses: ["dead@example.test"], reason: "No such user" });
    assert.equal(out, "applied");
    const { rows } = await db.pool.query("SELECT email_key FROM email_suppressions WHERE sub_account_id = 'S1' AND email_key IN ('eva@example.test', 'dead@example.test')");
    assert.deepEqual(rows.map((x) => x.email_key), ["dead@example.test"]);
    assert.ok(!(await db.pool.query("SELECT dnd_settings FROM contacts WHERE id = $1", [contact.id])).rows[0].dnd_settings?.email);
    assert.notEqual((await db.pool.query("SELECT status FROM email_messages WHERE provider_message_id = $1", [r.id])).rows[0].status, "bounced");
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
