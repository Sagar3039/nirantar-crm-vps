/**
 * Phone numbers written without "+" use the SUB-ACCOUNT's country by default (lib/phoneDefault.js; owner, 2026-12:
 * "if a contact doesn't have the + in the front then it will use the sub account location", "it's only by default").
 * The pure rule, the shared copy, and against a real PostgreSQL: Add Contact / edit, the CSV import job, SMS sends
 * (Twilio is a fake fetch: nothing leaves the machine), and the one-off `phones` fix (dry run, apply, idempotent).
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { createConversationsContext } from "../src/conversations/context.js";
import { deliverSms } from "../src/conversations/send.js";
import * as repo from "../src/conversations/repo.js";
import * as M from "../src/conversations/model.js";
import { normalizePhoneWithDefault, subAccountDialCode, subAccountPhoneCountry, hasOwnCountryCode } from "../src/lib/phoneDefault.js";
import { normalizeAdditionalPhone, cleanAdditional } from "../src/lib/contactAdditional.js";
import { prepareAdditional } from "../src/lib/importModel.js";
import { subAccountLocation } from "../src/lib/contactLocation.js";
import { normalizePhone as webhookPhone } from "../src/workflows/webhook.js";
import { runContactDataFix, parseArgs, reportLines, phoneRule } from "../src/ops/contactDataFix.js";

const US = { id: "US1", timezone: "America/New_York", country: "United States", data: { phone_country_code: "+1" } };
const IN = { id: "IN1", timezone: "Asia/Kolkata", country: "India" };

describe("the rule", () => {
  test("server copy of phoneDefault.js equals the app's", () => {
    const a = fs.readFileSync(new URL("../src/lib/phoneDefault.js", import.meta.url), "utf8");
    const b = fs.readFileSync(new URL("../../src/lib/phoneDefault.js", import.meta.url), "utf8");
    assert.equal(a.replace(/\r\n/g, "\n"), b.replace(/\r\n/g, "\n"));
  });

  test("US: 10 and 11 digits", () => {
    assert.equal(normalizePhoneWithDefault("3174134633", "1"), "+13174134633");
    assert.equal(normalizePhoneWithDefault("(317) 413-4633", "1"), "+13174134633");
    assert.equal(normalizePhoneWithDefault("317.413.4633", "1"), "+13174134633");
    assert.equal(normalizePhoneWithDefault("13174134633", "1"), "+13174134633", "never +113174134633");
    assert.equal(normalizePhoneWithDefault("1 (317) 413-4633", "1"), "+13174134633");
    assert.equal(normalizePhoneWithDefault("317‑413‑4633", "1"), "+13174134633", "non-breaking hyphens");
    assert.equal(normalizePhoneWithDefault("'13174134633", "1"), "+13174134633", "a spreadsheet's leading apostrophe");
    assert.equal(normalizePhoneWithDefault("317-413-4633 ext 12", "1"), "+13174134633", "an extension is dropped");
  });

  test("India: 10 digits, 0-prefixed, already with 91", () => {
    assert.equal(normalizePhoneWithDefault("98765 43210", "91"), "+919876543210");
    assert.equal(normalizePhoneWithDefault("09876543210", "91"), "+919876543210", "trunk 0 dropped");
    assert.equal(normalizePhoneWithDefault("919876543210", "91"), "+919876543210");
    assert.equal(normalizePhoneWithDefault("0919876543210", "91"), "+919876543210");
    assert.equal(normalizePhoneWithDefault("9123456789", "91"), "+919123456789", "a national number that starts with 91");
  });

  test("UK 0-prefixed, \"00\" international, \"+\" kept, international without \"+\"", () => {
    assert.equal(normalizePhoneWithDefault("07700 900123", "44"), "+447700900123");
    assert.equal(normalizePhoneWithDefault("020 7946 0958", "44"), "+442079460958");
    assert.equal(normalizePhoneWithDefault("0044 7700 900123", "1"), "+447700900123");
    assert.equal(normalizePhoneWithDefault("00919876543210", "1"), "+919876543210");
    assert.equal(normalizePhoneWithDefault("+44 7700 900123", "1"), "+447700900123", "its own code, whatever the default");
    assert.equal(normalizePhoneWithDefault("+1 317 413 4633", "91"), "+13174134633");
    assert.equal(normalizePhoneWithDefault("61412345678", "1"), "+61412345678", "an Australian mobile written without +");
    assert.equal(normalizePhoneWithDefault("919876543210", "1"), "+919876543210");
    assert.equal(normalizePhoneWithDefault("13174134633", "91"), "+13174134633");
  });

  test("junk -> \"\"", () => {
    for (const junk of ["", null, undefined, "n/a", "none", "12345", "5550100", "call me", "1.31741E+10", "4.47819E+11", "+1 555 +44", "555-111-2222 / 555-333-4444", "52127430502"]) {
      assert.equal(normalizePhoneWithDefault(junk, "1"), "", JSON.stringify(junk));
    }
    assert.equal(normalizePhoneWithDefault("3174134633", ""), "", "no default: a number without + can't be read");
    assert.equal(hasOwnCountryCode(" +44 20"), true);
    assert.equal(hasOwnCountryCode("0044 20"), true);
    assert.equal(hasOwnCountryCode("020"), false);
  });

  test("the sub-account's calling code and flag: its setting, else its country / time zone, never the contact's", () => {
    assert.equal(subAccountDialCode(US), "1");
    assert.equal(subAccountDialCode(IN), "91");
    assert.equal(subAccountDialCode({ timezone: "Asia/Kolkata" }), "91");
    assert.equal(subAccountDialCode({ timezone: "Europe/London" }), "44");
    assert.equal(subAccountDialCode({ phone_country_code: "+44", timezone: "America/New_York" }), "44", "an explicit setting wins");
    assert.equal(subAccountDialCode({ country: "IN" }), "91");
    assert.equal(subAccountDialCode({}), "1");
    assert.equal(subAccountDialCode(null, ""), "");
    assert.equal(subAccountPhoneCountry(US), "US");
    assert.equal(subAccountPhoneCountry(IN), "IN");
    assert.equal(subAccountPhoneCountry({ phone_country_code: "+44", timezone: "America/New_York" }), "GB");
    assert.equal(subAccountPhoneCountry({}), null);
    assert.equal(repo.countryCodeForAccount({ timezone: "Asia/Kolkata" }), "91");
  });

  test("sends, additional phones, imports and webhooks use the same rule", () => {
    assert.equal(M.formatE164("13174134633", "1"), "+13174134633");
    assert.equal(M.formatE164("whatsapp:09876543210", "91"), "whatsapp:+919876543210");
    assert.equal(M.formatE164("+447700900123", "1"), "+447700900123");
    assert.equal(normalizeAdditionalPhone("13174134633", "1"), "+13174134633");
    assert.equal(normalizeAdditionalPhone("09876543210", "91"), "+919876543210");
    assert.equal(normalizeAdditionalPhone("5550100", "1"), "5550100", "unreadable: kept as written");
    assert.deepEqual(cleanAdditional({ primary: "+13174134633", values: "13174134633, 3174130000", kind: "phone", dialCode: "1" }).list, ["+13174130000"]);
    // A contact in Florida in an INDIAN sub-account: the sub-account's code, not the contact's country.
    const row = prepareAdditional({ phone: "", state: "Florida", additional_phones: "9876543210" }, subAccountLocation(IN));
    assert.equal(row.phone, "+919876543210");
    assert.equal(webhookPhone("3174134633", "1"), "+13174134633");
    assert.equal(phoneRule("13174134633", "+13174134633", "1"), "had_code");
    assert.equal(phoneRule("3174134633", "+13174134633", "1"), "national");
    assert.equal(phoneRule("09876543210", "+919876543210", "91"), "trunk_0");
    assert.equal(phoneRule("0044 7700", "+447700", "1"), "international_00");
    assert.equal(phoneRule("61412345678", "+61412345678", "1"), "international");
  });
});

describe("against PostgreSQL", () => {
  const KEY = "55".repeat(32);
  const box = createSecretBox(KEY);
  const AC = `AC${"7".repeat(32)}`;
  const twilio = [];
  const twilioFetch = async (url, opts = {}) => {
    const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
    twilio.push({ url, body });
    if (url.endsWith("/Messages.json")) return new Response(JSON.stringify({ sid: `SM${String(twilio.length).padStart(32, "0")}`, status: "queued" }), { status: 201, headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 404 });
  };
  const config = { logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: "https://crm.test", twilioFetch, billing: null };
  let db;
  let app;
  let runner;
  let cx;
  before(async () => {
    db = await startPg();
    await seedTenancy(db.pool);
    // S1: a US sub-account (like FranNest); S2: an Indian one (like Testing).
    await db.pool.query("UPDATE sub_accounts SET timezone = 'America/New_York', country = 'United States', data = data || '{\"phone_country_code\": \"+1\"}' WHERE id = 'S1'");
    await db.pool.query("UPDATE sub_accounts SET timezone = 'Asia/Kolkata', country = 'India' WHERE id = 'S2'");
    app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
    await app.ready();
    runner = createJobRunner({ pool: db.pool, chunkSize: 50, leaseMs: 30000 });
    cx = createConversationsContext({ pool: db.pool, config });
    // A stored "default country code" of 91 on the US sub-account's credentials (an inherited / wrong setting) must
    // not decide: the sub-account's location does.
    await repo.upsertTwilioCredDoc(db.pool, box, "pd1", { sub_account_id: "S1", agency_id: "A1", account_sid: AC, auth_token: "t", default_number: "+15550001111", assigned_numbers: ["+15550001111"], default_country_code: "91" });
    await repo.upsertTwilioCredDoc(db.pool, box, "pd2", { sub_account_id: "S2", agency_id: "A2", account_sid: AC, auth_token: "t", default_number: "+15550002222", assigned_numbers: ["+15550002222"], default_country_code: "1" });
  });
  after(async () => {
    await app?.close();
    await db?.stop();
  });
  const ok = async (method, url, body, code = 200, uid = "agencyOwner") => {
    const r = await app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
    assert.equal(r.statusCode, code, r.body);
    return r.json();
  };
  const row = (id) => db.pool.query("SELECT * FROM contacts WHERE id = $1", [id]).then((r) => r.rows[0]);
  const drain = async () => { while ((await runner.runOnce()) > 0); };

  test("Add Contact and edit: a number without + takes the sub-account's code; + numbers are kept", async () => {
    const us = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Us", email: "us@pd.test", phone: "13174134633", additional_phones: ["(317) 413-0000", "+44 7700 900123"] }, 201)).contact;
    let r = await row(us.id);
    assert.equal(r.phone, "+13174134633");
    assert.equal(r.phone_tail, "3174134633");
    assert.deepEqual(r.additional_phones, ["+13174130000", "+44 7700 900123"], "a + number is never rewritten");
    const ind = (await ok("POST", "/v1/accounts/S2/contacts", { first_name: "In", email: "in@pd.test", phone: "09876543210", state: "Florida" }, 201, "outsider")).contact;
    assert.equal((await row(ind.id)).phone, "+919876543210", "the Indian sub-account's code, not the contact's (Florida) country");
    const plus = (await ok("POST", "/v1/accounts/S2/contacts", { first_name: "Plus", email: "plus@pd.test", phone: "+1 317 413 4633" }, 201, "outsider")).contact;
    assert.equal((await row(plus.id)).phone, "+1 317 413 4633", "an explicit + wins");
    await ok("PATCH", `/v1/accounts/S1/contacts/${us.id}`, { phone: "3174139999" });
    r = await row(us.id);
    assert.equal(r.phone, "+13174139999");
    await ok("PATCH", `/v1/accounts/S1/contacts/${us.id}`, { phone: "nope" });
    assert.equal((await row(us.id)).phone, "nope", "a value that can't be read is stored as typed");
  });

  test("CSV import: primary and additional phones take the sub-account's code", async () => {
    const s = await ok("POST", "/v1/accounts/S1/jobs/imports", { kind: "contacts", fileName: "pd.csv", params: { mode: "create_update" } }, 201);
    await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/rows`, { part: 0, rows: [
      { first_name: "Imp", email: "imp@pd.test", phone: "13175550100", additional_phones: ["317 555 0111"], state: "Ontario", _row: 2 },
      { first_name: "Imp2", email: "imp2@pd.test", phone: "+61 412 345 678", _row: 3 },
    ] });
    await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/commit`, { parts: 1 });
    await drain();
    const j = (await ok("GET", `/v1/accounts/S1/jobs/${s.actionId}`)).job;
    assert.equal(j.status, "completed", JSON.stringify(j.errors));
    const imp = (await db.pool.query("SELECT * FROM contacts WHERE sub_account_id = 'S1' AND email_key = 'imp@pd.test'")).rows[0];
    assert.equal(imp.phone, "+13175550100");
    assert.deepEqual(imp.additional_phones, ["+13175550111"]);
    const imp2 = (await db.pool.query("SELECT * FROM contacts WHERE sub_account_id = 'S1' AND email_key = 'imp2@pd.test'")).rows[0];
    assert.equal(imp2.phone, "+61 412 345 678");
  });

  test("SMS: a number without + is sent with the sub-account's code, never the credentials' stored default", async () => {
    const cred = await repo.getCredFor(db.pool, box, "S1");
    assert.equal(cred.default_country_code, "1");
    assert.equal((await repo.getCredFor(db.pool, box, "S2")).default_country_code, "91");
    const a = await deliverSms(cx, "S1", { to: "13174134633", message: "hi" });
    assert.equal(a.formattedTo, "+13174134633");
    const b = await deliverSms(cx, "S1", { to: "(317) 413-4633", message: "hi" });
    assert.equal(b.formattedTo, "+13174134633");
    const c = await deliverSms(cx, "S2", { to: "09876543210", message: "hi" });
    assert.equal(c.formattedTo, "+919876543210");
    const d = await deliverSms(cx, "S2", { to: "+13174134633", message: "hi" });
    assert.equal(d.formattedTo, "+13174134633");
    assert.deepEqual(twilio.filter((x) => x.url.endsWith("/Messages.json")).map((x) => x.body.To), ["+13174134633", "+13174134633", "+919876543210", "+13174134633"]);
  });

  test("the phones fix: dry run writes nothing, apply rewrites, unreadable values are listed, a second run finds nothing", async () => {
    await db.pool.query(
      `INSERT INTO contacts (id, sub_account_id, first_name, phone, additional_phones, updated_at) VALUES
         ('ph1', 'S1', 'Had code', '13174134633', '{}', '2026-01-01T00:00:00Z'),
         ('ph2', 'S1', 'National', '(317) 413-1111', '{3174132222,+447700900123}', '2026-01-01T00:00:00Z'),
         ('ph3', 'S1', 'Junk', '3.17413E+10', '{}', '2026-01-01T00:00:00Z'),
         ('ph4', 'S1', 'Plus', '+1 317 413 4633', '{}', '2026-01-01T00:00:00Z'),
         ('ph5', 'S2', 'Trunk', '09876543210', '{}', '2026-01-01T00:00:00Z')`,
    );
    const outboxBefore = (await db.pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n;
    const dry = await runContactDataFix(db.pool, { command: "phones", accounts: ["S1", "S2"] });
    const s1 = dry.accounts.find((a) => a.accountId === "S1");
    assert.equal(s1.dialCode, "1");
    assert.ok(s1.changed >= 2);
    assert.ok(s1.examples.some((e) => e.value === "3.17413E+10"), JSON.stringify(s1.examples));
    assert.ok(reportLines(dry)[0].includes("dry run"));
    assert.equal((await row("ph1")).phone, "13174134633", "dry run wrote nothing");

    const done = await runContactDataFix(db.pool, { command: "phones", accounts: ["S1", "S2"], apply: true });
    assert.ok(done.accounts.find((a) => a.accountId === "S1").rules.had_code >= 1);
    const [p1, p2, p3, p4, p5] = await Promise.all(["ph1", "ph2", "ph3", "ph4", "ph5"].map(row));
    assert.equal(p1.phone, "+13174134633");
    assert.equal(p1.phone_tail, "3174134633", "phone_tail unchanged");
    assert.equal(new Date(p1.updated_at).toISOString(), "2026-01-01T00:00:00.000Z", "updated_at left alone");
    assert.equal(p2.phone, "+13174131111");
    assert.deepEqual(p2.additional_phones, ["+13174132222", "+447700900123"]);
    assert.equal(p3.phone, "3.17413E+10", "unreadable: unchanged");
    assert.equal(p4.phone, "+1 317 413 4633", "+ values never touched");
    assert.equal(p5.phone, "+919876543210", "the Indian sub-account's code");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n, outboxBefore, "no outbox events");

    const again = await runContactDataFix(db.pool, { command: "phones", accounts: ["S1", "S2"], apply: true });
    assert.equal(again.accounts.reduce((n, a) => n + a.changed, 0), 0, "idempotent");
    assert.deepEqual(parseArgs(["phones"]).command, "phones");
  });
});
