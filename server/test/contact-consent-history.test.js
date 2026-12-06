/**
 * Consent history on the contact (src/records/contactConsent.js, plan task 1.9): GET /accounts/:a/contacts/:id/consent-history
 * lists the contact's STOP / START events (messaging_opt_events) newest first, only from the guard-checked sub-account,
 * and `current` per channel follows smsOptOutOf (the latest row per phone number decides).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { smsOptOutOf } from "../src/conversations/optOut.js";
import { contactPhoneTails, currentConsent } from "../src/records/contactConsent.js";

let db;
let app;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [] } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (url, uid = "agencyOwner") => app.inject({ method: "GET", url, headers: auth(uid) });
const makeContact = async (body, account = "S1", uid = "agencyOwner") => {
  const r = await app.inject({ method: "POST", url: `/v1/accounts/${account}/contacts`, headers: auth(uid), payload: body });
  assert.equal(r.statusCode, 201, r.body);
  return r.json().contact;
};
const optRow = (r) => db.pool.query(
  `INSERT INTO messaging_opt_events (sub_account_id, contact_id, phone_digits, channel, keyword, body, message_sid, source, sender, created_at)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
  [r.account || "S1", r.contactId ?? null, r.digits ?? null, r.channel || "sms", r.keyword, r.body ?? null, r.sid ?? null, r.source || "keyword", r.sender ?? null, r.at],
);
const history = async (account, id, uid = "agencyOwner") => {
  const r = await call(`/v1/accounts/${account}/contacts/${id}/consent-history`, uid);
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
};

test("pure helpers: phone tails and current status", () => {
  assert.deepEqual(contactPhoneTails({ phone: "+1 (555) 123-4567", additional_phones: ["15551234567", "+91 98765 43210", "123"] }), ["5551234567", "9876543210"]);
  const tails = ["5551234567", "9876543210"];
  const cur = currentConsent(tails, [
    { channel: "sms", tail: "5551234567", keyword: "start", source: "carrier_keyword", created_at: "2026-11-02T00:00:00.000Z" },
    { channel: "sms", tail: "9876543210", keyword: "stop", source: "twilio_21610", created_at: "2026-11-03T00:00:00.000Z" },
  ]);
  assert.equal(cur.sms.opted_out, true);
  assert.equal(cur.sms.source, "twilio_21610");
  assert.deepEqual(cur.sms.numbers.map((n) => n.opted_out), [false, true]);
  assert.equal(cur.whatsapp.opted_out, false);
  const noPhone = currentConsent([], [], [{ channel: "whatsapp", keyword: "stop", source: "keyword", created_at: "2026-11-04T00:00:00.000Z" }]);
  assert.equal(noPhone.whatsapp.opted_out, true);
  assert.equal(noPhone.whatsapp.since, "2026-11-04T00:00:00.000Z");
  assert.equal(noPhone.sms.opted_out, false);
});

test("history: own sub-account only, newest first, current after STOP then START", async () => {
  const c = await makeContact({ first_name: "Asha", phone: "+15551234567" });
  const twin = await makeContact({ first_name: "Asha", phone: "+15551234567" }, "S2", "otherOwner");
  const other = await makeContact({ first_name: "Ravi", phone: "+15550009999" });

  await optRow({ contactId: c.id, digits: "15551234567", keyword: "stop", body: "STOP", sid: "SM1", source: "carrier_keyword", sender: "+15550001111", at: "2026-11-01T10:00:00Z" });
  await optRow({ contactId: null, digits: "15551234567", keyword: "start", body: "START", sid: "SM2", source: "carrier_keyword", sender: "+15550001111", at: "2026-11-02T10:00:00Z" });
  await optRow({ contactId: c.id, digits: "15551234567", channel: "whatsapp", keyword: "stop", body: "stop", at: "2026-11-03T10:00:00Z" });
  // Another sub-account, the same number (and the twin contact): never shown in S1.
  await optRow({ account: "S2", contactId: twin.id, digits: "15551234567", keyword: "stop", body: "STOP", source: "carrier_keyword", at: "2026-11-04T10:00:00Z" });
  // Another contact of S1: not this contact's.
  await optRow({ contactId: other.id, digits: "15550009999", keyword: "stop", at: "2026-11-05T10:00:00Z" });

  const h = await history("S1", c.id);
  assert.deepEqual(h.items.map((i) => [i.channel, i.keyword]), [["whatsapp", "stop"], ["sms", "start"], ["sms", "stop"]]);
  assert.equal(h.items[1].source, "carrier_keyword");
  assert.equal(h.items[1].sender, "+15550001111");
  assert.equal(h.items[1].message_sid, "SM2");
  assert.equal(h.items[2].body, "STOP");
  assert.equal(h.items[0].created_at, "2026-11-03T10:00:00.000Z");
  // STOP then START: no longer opted out of SMS (as smsOptOutOf); WhatsApp STOP is current.
  assert.equal(h.current.sms.opted_out, false);
  assert.equal(await smsOptOutOf(db.pool, "S1", "+15551234567"), null);
  assert.equal(h.current.whatsapp.opted_out, true);
  assert.equal(h.current.whatsapp.since, "2026-11-03T10:00:00.000Z");

  // S2 sees only its own row for the same number.
  const h2 = await history("S2", twin.id, "otherOwner");
  assert.deepEqual(h2.items.map((i) => i.created_at), ["2026-11-04T10:00:00.000Z"]);
  assert.equal(h2.current.sms.opted_out, true);

  // Twilio 21610 later: opted out again, since that row, with its source.
  await optRow({ contactId: c.id, digits: "15551234567", keyword: "stop", source: "twilio_21610", sender: "+15550001111", at: "2026-11-06T10:00:00Z" });
  const h3 = await history("S1", c.id);
  assert.equal(h3.items[0].source, "twilio_21610");
  assert.deepEqual(h3.current.sms, {
    opted_out: true, since: "2026-11-06T10:00:00.000Z", source: "twilio_21610",
    numbers: [{ phone: "5551234567", opted_out: true, since: "2026-11-06T10:00:00.000Z", source: "twilio_21610" }],
  });
});

test("additional phones count; at most 100 rows", async () => {
  const c = await makeContact({ first_name: "Meera", phone: "+15557770000", additional_phones: ["+15558880000"] });
  for (let i = 0; i < 105; i += 1) {
    await optRow({ digits: "15558880000", keyword: i % 2 ? "start" : "stop", source: "carrier_keyword", at: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString() });
  }
  const h = await history("S1", c.id);
  assert.equal(h.items.length, 100);
  assert.equal(h.items[0].created_at, new Date(Date.UTC(2026, 9, 1, 0, 104)).toISOString());
  // Last row (i = 104) is a stop on the additional number; the primary number has none.
  assert.equal(h.current.sms.opted_out, true);
  assert.deepEqual(h.current.sms.numbers.map((n) => [n.phone, n.opted_out]), [["5557770000", false], ["5558880000", true]]);
});

test("guarded: another agency, a wrong sub-account and a missing contact get nothing", async () => {
  const c = await makeContact({ first_name: "Isha", phone: "+15556660000" });
  await optRow({ contactId: c.id, digits: "15556660000", keyword: "stop", at: "2026-11-07T10:00:00Z" });
  assert.equal((await call(`/v1/accounts/S1/contacts/${c.id}/consent-history`, "outsider")).statusCode, 403);
  assert.equal((await call(`/v1/accounts/S2/contacts/${c.id}/consent-history`, "otherOwner")).statusCode, 404);
  assert.equal((await call("/v1/accounts/S1/contacts/nope-not-there/consent-history")).statusCode, 404);
  const empty = await makeContact({ first_name: "Nobody" });
  const h = await history("S1", empty.id);
  assert.deepEqual(h.items, []);
  assert.equal(h.current.sms.opted_out, false);
  assert.equal(h.current.whatsapp.opted_out, false);
});
