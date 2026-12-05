/**
 * A contact's country / time zone (lib/contactLocation.js) and its additional emails / phones (lib/contactAdditional.js):
 * the pure rules, the copies the app uses, and against a real PostgreSQL the import job, Add Contact, search and the
 * one-off fixes (ops/contactDataFix.js: location backfill, additional-fields migration, deleting those fields), each
 * with a dry run first.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { buildApp } from "../src/app.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { effectiveContactLocation, locationFill, normalizeTimeZone, subAccountLocation, countryCode, stateLocation } from "../src/lib/contactLocation.js";
import { cleanAdditional, splitAdditional, normalizeAdditionalPhone } from "../src/lib/contactAdditional.js";
import { prepareAdditional, buildImportUpdate } from "../src/lib/importModel.js";
import { parseContactInput } from "../src/lib/contactModel.js";
import { runContactDataFix, parseArgs, reportLines } from "../src/ops/contactDataFix.js";
import { exportHeader, exportLine } from "../src/jobs/contactParityHandlers.js";

const US_SUB = { id: "S1", timezone: "America/New_York", country: "United States", phone_country_code: "+1" };

describe("shared copies", () => {
  for (const f of ["contactLocation.js", "contactAdditional.js"]) {
    test(`server copy of ${f} equals the app's`, () => {
      const a = fs.readFileSync(new URL(`../src/lib/${f}`, import.meta.url), "utf8");
      const b = fs.readFileSync(new URL(`../../src/lib/${f}`, import.meta.url), "utf8");
      assert.equal(a.replace(/\r\n/g, "\n"), b.replace(/\r\n/g, "\n"));
    });
  }
});

describe("effective country / time zone", () => {
  test("the owner's contact: Orlando, Florida in a New York sub-account -> United States / America/New_York", () => {
    const e = effectiveContactLocation({ city: "Orlando", state: "Florida" }, US_SUB);
    assert.deepEqual(e, { country: "United States", countryCode: "US", timezone: "America/New_York", countrySource: "state", timezoneSource: "sub_account" });
  });
  test("owner 2026-12-05: time zone is the sub-account's whatever the state; an own value (imported column / picked) wins", () => {
    assert.equal(effectiveContactLocation({ state: "Texas" }, US_SUB).timezone, "America/New_York");
    assert.equal(effectiveContactLocation({ state: "California", country: "United States" }, US_SUB).timezone, "America/New_York");
    assert.equal(effectiveContactLocation({ country: "India" }, US_SUB).timezone, "America/New_York");
    assert.equal(effectiveContactLocation({ state: "Texas", timezone: "America/Chicago" }, US_SUB).timezone, "America/Chicago");
  });
  test("state names and abbreviations give that state's main zone", () => {
    const tz = (state) => effectiveContactLocation({ state }, null).timezone; // inference only when the sub-account has no zone
    assert.equal(tz("Texas"), "America/Chicago");
    assert.equal(tz("texas "), "America/Chicago");
    assert.equal(tz("TX"), "America/Chicago");
    assert.equal(tz("California"), "America/Los_Angeles");
    assert.equal(tz("Arizona"), "America/Phoenix");
    assert.equal(tz("new york"), "America/New_York");
    assert.equal(tz("Hawaii"), "Pacific/Honolulu");
    assert.equal(tz("Ontario"), "America/Toronto");
    assert.equal(effectiveContactLocation({ state: "Ontario" }, US_SUB).country, "Canada");
    assert.equal(effectiveContactLocation({ state: "Queensland" }, null).timezone, "Australia/Brisbane");
    assert.equal(stateLocation("WA", { prefer: "AU" }).zone, "Australia/Perth", "WA in an Australian sub-account");
    assert.equal(stateLocation("WA", {}).zone, "America/Los_Angeles");
  });
  test("no address: the sub-account's country and time zone, never the viewer's", () => {
    const e = effectiveContactLocation({}, US_SUB);
    assert.equal(e.country, "United States");
    assert.equal(e.timezone, "America/New_York");
    assert.equal(e.countrySource, "sub_account");
    // An Indian sub-account gets India; nothing at all -> blank (not a browser guess).
    assert.equal(effectiveContactLocation({}, { id: "S", timezone: "Asia/Kolkata" }).country, "India");
    assert.deepEqual(effectiveContactLocation({}, null), { country: "", countryCode: null, timezone: "", countrySource: null, timezoneSource: null });
    assert.equal(subAccountLocation({ data: { phone_country_code: "+44" } }).countryCode, "GB", "phone_country_code");
  });
  test("the contact's own values win; old zone spellings are read as IANA", () => {
    const e = effectiveContactLocation({ country: "India", timezone: "Asia/Calcutta", state: "Florida" }, US_SUB);
    assert.equal(e.country, "India");
    assert.equal(e.timezone, "Asia/Kolkata");
    assert.equal(effectiveContactLocation({ timezone: "GMT-5 US/Eastern (EST)" }, US_SUB).timezone, "America/New_York");
    assert.equal(normalizeTimeZone("GMT-5 America/New_York (EST)"), "America/New_York");
    assert.equal(normalizeTimeZone("PST"), "America/Los_Angeles");
    assert.equal(normalizeTimeZone("nonsense"), "");
  });
  test("a single-zone country and a phone with a country code", () => {
    assert.equal(effectiveContactLocation({ country: "United Kingdom" }, null).timezone, "Europe/London", "country zone only without a sub-account zone");
    assert.equal(effectiveContactLocation({ country: "United Kingdom" }, US_SUB).timezone, "America/New_York", "sub-account zone wins");
    const p = effectiveContactLocation({ phone: "+44 20 7946 0958" }, US_SUB);
    assert.deepEqual([p.country, p.timezone, p.countrySource], ["United Kingdom", "America/New_York", "phone"]);
    assert.equal(effectiveContactLocation({ phone: "+1 407 555 0100" }, US_SUB).countrySource, "phone");
    assert.equal(countryCode("USA"), "US");
  });
  test("locationFill only fills blanks", () => {
    assert.deepEqual(locationFill({ country: "Bahrain", timezone: "US/Eastern" }, US_SUB), {});
    assert.deepEqual(locationFill({ state: "Texas", timezone: "America/New_York" }, US_SUB), { country: "United States", countrySource: "state" });
  });
  test("new data keeps the IANA name of a time zone", () => {
    assert.equal(parseContactInput({ timezone: "GMT-5 US/Eastern (EST)" }).address.timezone, "America/New_York");
    assert.equal(parseContactInput({ timezone: "Mars/Base" }).address.timezone, "Mars/Base", "unknown text is kept as typed");
  });
});

describe("additional emails / phones", () => {
  test("split on , ; | and new lines, trimmed, once each, never the primary", () => {
    assert.deepEqual(splitAdditional("a@x.com; b@x.com|c@x.com\nd@x.com , e@x.com"), ["a@x.com", "b@x.com", "c@x.com", "d@x.com", "e@x.com"]);
    const r = cleanAdditional({ primary: "A@x.com", values: "a@x.com, b@x.com; B@X.com, not-an-email" });
    assert.deepEqual(r.list, ["b@x.com"]);
    assert.equal(r.dropped, 1);
  });
  test("phones in international form with the contact's country", () => {
    assert.equal(normalizeAdditionalPhone("(407) 555-0100", "US"), "+14075550100");
    assert.equal(normalizeAdditionalPhone("14075550100", "US"), "+14075550100");
    assert.equal(normalizeAdditionalPhone("+44 20 7946 0958", "US"), "+442079460958");
    assert.equal(normalizeAdditionalPhone("12", "US"), "");
    const r = cleanAdditional({ primary: "+1 407 555 0100", values: "407-555-0100 / 407.555.0111", kind: "phone", countryCode: "US" });
    assert.deepEqual(r.list, ["+14075550111"]);
  });
  test("a blank primary takes the first value; at most 10 on import; merged with what the contact has", () => {
    const r = cleanAdditional({ primary: "", values: "one@x.com,two@x.com" });
    assert.deepEqual([r.primary, r.list], ["one@x.com", ["two@x.com"]]);
    assert.equal(cleanAdditional({ primary: "", values: "one@x.com", promote: false }).primary, "");
    const many = Array.from({ length: 12 }, (_, i) => `p${i}@x.com`).join(",");
    assert.equal(cleanAdditional({ primary: "a@x.com", values: many, max: 10 }).list.length, 10);
    assert.deepEqual(cleanAdditional({ primary: "a@x.com", values: "n@x.com", existing: ["o@x.com"] }).list, ["o@x.com", "n@x.com"]);
  });
  test("an import row: cells become lists; an update merges", () => {
    const row = prepareAdditional({ email: "", phone: "4075550100", additional_emails: ["x@y.com, z@y.com"], additional_phones: "4075550100; 407 555 0111", state: "Florida" }, subAccountLocation(US_SUB));
    assert.equal(row.email, "x@y.com");
    assert.deepEqual(row.additional_emails, ["z@y.com"]);
    assert.deepEqual(row.additional_phones, ["+14075550111"]);
    const patch = buildImportUpdate({ email: "a@x.com", additional_emails: ["new@x.com"] }, { email: "a@x.com", additional_emails: ["old@x.com"] });
    assert.deepEqual(patch.additional_emails, ["old@x.com", "new@x.com"]);
    assert.equal(buildImportUpdate({ email: "a@x.com", additional_emails: ["old@x.com"] }, { email: "a@x.com", additional_emails: ["old@x.com"] }), null);
  });
  test("export: the lists' columns, and values still in the old custom fields go into them", () => {
    const fields = [{ id: "cfA", label: "Additional Emails", additional: "additional_emails" }, { id: "cfI", label: "Industry" }];
    const head = exportHeader(fields);
    assert.equal(head.split(",").filter((h) => h === "Additional Emails").length, 1);
    assert.ok(head.includes("Industry"));
    const line = exportLine({ id: "c1", email: "a@x.com", additional_emails: ["b@x.com"], custom_fields: { cfA: "c@x.com, b@x.com", cfI: "Food" } }, fields);
    assert.ok(line.includes('"b@x.com, c@x.com"'), line);
  });
});

describe("against PostgreSQL", () => {
  let db;
  let app;
  let runner;
  before(async () => {
    db = await startPg();
    app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "test-secret", corsOrigins: [] } });
    await app.ready();
    runner = createJobRunner({ pool: db.pool, chunkSize: 50, leaseMs: 30000 });
    await db.pool.query(
      `INSERT INTO sub_accounts (id, agency_id, name, timezone, country, data) VALUES ('S1', 'A1', 'Guerrilla', 'America/New_York', 'United States', '{"phone_country_code": "+1"}')
       ON CONFLICT (id) DO UPDATE SET timezone = EXCLUDED.timezone, country = EXCLUDED.country, data = EXCLUDED.data`,
    );
  });
  after(async () => {
    await app?.close();
    await db?.stop();
  });
  const ok = async (method, url, body, code = 200) => {
    const r = await app.inject({ method, url, headers: auth("agencyOwner"), ...(body !== undefined ? { payload: body } : {}) });
    assert.equal(r.statusCode, code, r.body);
    return r.json();
  };
  const drain = async () => { while ((await runner.runOnce()) > 0); };
  const byEmail = (e) => db.pool.query("SELECT * FROM contacts WHERE sub_account_id = 'S1' AND email_key = $1", [e]).then((r) => r.rows[0]);

  test("Add Contact saves the effective country / time zone; an explicit one stays", async () => {
    const a = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Fl", email: "fl@loc.test", city: "Orlando", state: "Florida" }, 201)).contact;
    assert.equal(a.country, "United States");
    assert.equal(a.timezone, "America/New_York");
    const b = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Tx", email: "tx@loc.test", state: "Texas" }, 201)).contact;
    assert.equal(b.timezone, "America/New_York", "sub-account zone, not Texas's");
    const c = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "In", email: "in@loc.test", country: "India", timezone: "Asia/Calcutta" }, 201)).contact;
    assert.deepEqual([c.country, c.timezone], ["India", "Asia/Kolkata"]);
  });

  test("import: blank country / time zone cells are saved with the effective values; additional lists are split and merged", async () => {
    await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Old", email: "old@loc.test", additional_emails: ["keep@loc.test"], country: "Canada" }, 201);
    const s = await ok("POST", "/v1/accounts/S1/jobs/imports", { kind: "contacts", fileName: "loc.csv", params: { mode: "create_update" } }, 201);
    await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/rows`, { part: 0, rows: [
      { first_name: "Milena", email: "milena@loc.test", city: "Tampa", state: "Florida", phone: "813 555 0100", additional_phones: ["813-555-0111; 8135550100"], additional_emails: ["m2@loc.test | MILENA@loc.test"], _row: 2 },
      { first_name: "Az", email: "az@loc.test", state: "AZ", timezone: "GMT-7 US/Arizona (MST)", _row: 3 },
      { first_name: "NoPrimary", additional_emails: ["first@loc.test, second@loc.test"], _row: 4 },
      { email: "old@loc.test", additional_emails: ["new@loc.test"], _row: 5 },
    ] });
    await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/commit`, { parts: 1 });
    await drain();
    const j = (await ok("GET", `/v1/accounts/S1/jobs/${s.actionId}`)).job;
    assert.equal(j.status, "completed", JSON.stringify(j.errors));
    const m = await byEmail("milena@loc.test");
    assert.deepEqual([m.address.country, m.address.timezone], ["United States", "America/New_York"]);
    assert.deepEqual(m.additional_phones, ["+18135550111"]);
    assert.deepEqual(m.additional_emails, ["m2@loc.test"]);
    const az = await byEmail("az@loc.test");
    assert.deepEqual([az.address.country, az.address.timezone], ["United States", "America/Phoenix"], "explicit zone normalised, country inferred");
    const np = await byEmail("first@loc.test");
    assert.deepEqual(np.additional_emails, ["second@loc.test"], "blank primary takes the first additional email");
    const old = await byEmail("old@loc.test");
    assert.deepEqual(old.additional_emails, ["keep@loc.test", "new@loc.test"]);
    assert.equal(old.address.country, "Canada", "an explicit country is never overwritten");
    assert.equal(old.address.timezone, "America/New_York", "the blank time zone is the sub-account's, not the contact's country");
  });

  test("search finds a contact by an additional email or phone", async () => {
    const r = await ok("GET", "/v1/accounts/S1/contacts?q=m2%40loc.test");
    assert.ok(r.contacts.some((c) => c.email === "milena@loc.test"), JSON.stringify(r.contacts.map((c) => c.email)));
    const p = await ok("GET", "/v1/accounts/S1/contacts?q=813-555-0111");
    assert.ok(p.contacts.some((c) => c.email === "milena@loc.test"));
  });

  test("location backfill: dry run writes nothing, apply fills blanks only, a second run finds nothing", async () => {
    await db.pool.query(
      `INSERT INTO contacts (id, sub_account_id, first_name, phone, address) VALUES
         ('bf1', 'S1', 'Blank', NULL, '{"city": "Dallas", "state": "texas"}'),
         ('bf2', 'S1', 'Nothing', NULL, '{}'),
         ('bf3', 'S1', 'Bahrain', NULL, '{"country": "Bahrain", "timezone": "GMT-5 US/Eastern (EST)"}'),
         ('bf4', 'S1', 'TzOnly', NULL, '{"timezone": "GMT-5 US/Eastern (EST)", "state": "Ohio"}')`,
    );
    const dry = await runContactDataFix(db.pool, { command: "location", accounts: ["S1"] });
    const a = dry.accounts[0];
    assert.equal(a.changed, 3);
    assert.deepEqual(a.country, { state: 2, sub_account: 1 });
    assert.deepEqual(a.timezone, { sub_account: 2 });
    assert.ok(a.suspicious.some((s) => s.country === "Bahrain" && /time zone is in United States/.test(s.reason)), JSON.stringify(a.suspicious));
    assert.ok(reportLines(dry)[0].includes("dry run"));
    assert.deepEqual((await db.pool.query("SELECT address FROM contacts WHERE id = 'bf1'")).rows[0].address, { city: "Dallas", state: "texas" }, "dry run wrote nothing");
    const done = await runContactDataFix(db.pool, { command: "location", accounts: ["S1"], apply: true });
    assert.equal(done.accounts[0].changed, 3);
    const rows = Object.fromEntries((await db.pool.query("SELECT id, address FROM contacts WHERE id LIKE 'bf%'")).rows.map((r) => [r.id, r.address]));
    assert.deepEqual([rows.bf1.country, rows.bf1.timezone], ["United States", "America/New_York"]);
    assert.deepEqual([rows.bf2.country, rows.bf2.timezone], ["United States", "America/New_York"]);
    assert.deepEqual(rows.bf3, { country: "Bahrain", timezone: "GMT-5 US/Eastern (EST)" }, "explicit values untouched");
    assert.deepEqual([rows.bf4.country, rows.bf4.timezone], ["United States", "GMT-5 US/Eastern (EST)"]);
    assert.equal((await runContactDataFix(db.pool, { command: "location", accounts: ["S1"], apply: true })).accounts[0].changed, 0, "idempotent");
  });

  test("additional-fields migration: dry run, apply, custom values emptied; definitions deleted only on request", async () => {
    await db.pool.query(
      `INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type, data) VALUES
         ('cfAE', 'S1', 'Contact', 'Additional Emails', 'text', '{}'), ('cfAP', 'S1', 'Contact', 'Additional Phones', 'text', '{}'),
         ('cfInd', 'S1', 'Contact', 'Industry', 'text', '{}')`,
    );
    await db.pool.query(
      `INSERT INTO contacts (id, sub_account_id, first_name, email, phone, additional_emails, address, custom_fields) VALUES
         ('mg1', 'S1', 'Mig', 'ceng@altavista.test', '15613019940', '{lipchik@att.test}', '{"country": "United States"}',
          '{"cfAE": "lipchik@att.test,lipchik33@yahoo.test, CENG@altavista.test", "cfAP": "+15617936099,+15617983905", "cfInd": "Food"}'),
         ('mg2', 'S1', 'Junk', 'j@x.test', NULL, '{}', '{}', '{"cfAE": "call me maybe"}')`,
    );
    const dry = await runContactDataFix(db.pool, { command: "additional", accounts: ["S1"] });
    assert.equal(dry.accounts[0].changed, 2);
    assert.equal((await db.pool.query("SELECT custom_fields FROM contacts WHERE id = 'mg1'")).rows[0].custom_fields.cfAE.length > 0, true, "dry run wrote nothing");
    const run = await runContactDataFix(db.pool, { command: "additional", accounts: ["S1"], apply: true });
    assert.deepEqual([run.accounts[0].changed, run.accounts[0].emailsAdded, run.accounts[0].phonesAdded, run.accounts[0].kept], [2, 1, 2, 1]);
    const m = (await db.pool.query("SELECT * FROM contacts WHERE id = 'mg1'")).rows[0];
    assert.deepEqual(m.additional_emails, ["lipchik@att.test", "lipchik33@yahoo.test"]);
    assert.deepEqual(m.additional_phones, ["+15617936099", "+15617983905"]);
    assert.deepEqual(m.custom_fields, { cfInd: "Food" });
    const junk = (await db.pool.query("SELECT custom_fields FROM contacts WHERE id = 'mg2'")).rows[0].custom_fields;
    assert.equal(junk.cfAE, "call me maybe", "a value that is not an email stays in the field");
    assert.equal((await runContactDataFix(db.pool, { command: "additional", accounts: ["S1"], apply: true })).accounts[0].changed, 1, "only the leftover remains");

    const del = await runContactDataFix(db.pool, { command: "delete-additional-fields", accounts: ["S1"] });
    assert.deepEqual(del.accounts[0].deleted.map((f) => f.id), ["cfAP"]);
    assert.deepEqual(del.accounts[0].kept.map((f) => f.id), ["cfAE"]);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM custom_field_defs WHERE id = 'cfAP'")).rows[0].n, 1, "dry run deletes nothing");
    await runContactDataFix(db.pool, { command: "delete-additional-fields", accounts: ["S1"], apply: true });
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM custom_field_defs WHERE id IN ('cfAP', 'cfAE', 'cfInd')")).rows[0].n, 2);
  });

  test("command line", () => {
    assert.deepEqual(parseArgs(["location", "--account", "S1", "--apply"]), { command: "location", accounts: ["S1"], apply: true, chunk: 5000, json: false });
    assert.throws(() => parseArgs(["drop-everything"]));
  });
});
