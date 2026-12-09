/**
 * The duplicate rule (src/lib/contactMatch.js), owner's request: email first, phone second.
 *   same email -> that contact is updated, a new phone replaces the old one (old kept in additional_phones);
 *   no email match, same phone -> the existing contact stays exactly as it is, no new contact;
 *   neither -> a new contact.
 * Checked on every path: the pure rule, the contact import job (and its summary counts), "Add Contact", the public API,
 * forms / lead-ads intake, inbound SMS / email matching and the Duplicates view. Real PostgreSQL.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { importPlanner } from "../src/lib/importModel.js";
import { decideMatch, groupDuplicates, matchOrderOf, matchPhoneKey, phoneChangePatch, MATCH_MESSAGES } from "../src/lib/contactMatch.js";
import { emailMatchUpdate, findMatchingContact } from "../src/repo/contactMatch.js";
import { findIntakeContact, matchedBy, saveIntakeContact } from "../src/repo/intake.js";
import { findContactByPhone } from "../src/conversations/repo.js";
import { withTx } from "../src/db/tx.js";

let db;
let app;
let runner;
const config = { logger: false, streamSecret: "test-secret", corsOrigins: [] };

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  runner = createJobRunner({ pool: db.pool, chunkSize: 50, leaseMs: 30000 });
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
const row = (id) => db.pool.query("SELECT * FROM contacts WHERE id = $1", [id]).then((r) => r.rows[0]);
const count = (where, args = []) => db.pool.query(`SELECT count(*)::int AS n FROM contacts WHERE sub_account_id = 'S1' AND deleted_at IS NULL AND ${where}`, args).then((r) => r.rows[0].n);
const insert = async (id, { email = null, phone = null, first = id, created = "2026-01-01", extra = {} } = {}) => {
  await db.pool.query(
    "INSERT INTO contacts (id, sub_account_id, agency_id, first_name, email, phone, created_at, extra) VALUES ($1, 'S1', 'A1', $2, $3, $4, $5, $6)",
    [id, first, email, phone, created, extra],
  );
  return row(id);
};
const drain = async () => { while ((await runner.runOnce()) > 0); };

describe("the rule (pure)", () => {
  test("email first, then phone (last 10 digits / E.164), else nothing", () => {
    const byEmail = new Map([["a@x.test", { id: "E" }]]);
    const byPhone = new Map([["9876500001", { id: "P" }]]);
    const lookup = { byEmail: (k) => byEmail.get(k) || null, byPhone: (k) => byPhone.get(k) || null };
    assert.deepEqual(decideMatch({ email: " A@X.test ", phone: "9876500001" }, lookup), { contact: { id: "E" }, by: "email" }, "email wins over phone");
    assert.deepEqual(decideMatch({ email: "b@x.test", phone: "+91 98765 00001" }, lookup), { contact: { id: "P" }, by: "phone" });
    assert.deepEqual(decideMatch({ phone: "+919876500001" }, lookup).by, "phone", "E.164");
    assert.deepEqual(decideMatch({ phone: "098765-00001" }, lookup).by, "phone", "national prefix");
    assert.deepEqual(decideMatch({ email: "b@x.test", phone: "12345" }, lookup), { contact: null, by: null }, "too short to be a phone");
    assert.equal(matchPhoneKey("+91 (98765) 00001"), "9876500001");
  });

  test("phone replacement keeps the old number in additional_phones, once", () => {
    assert.deepEqual(phoneChangePatch({ phone: "+91 98765 00001", additional_phones: ["+1 555 000 1111"] }, "+91 98765 99999"),
      { phone: "+91 98765 99999", additional_phones: ["+91 98765 00001", "+1 555 000 1111"] });
    assert.equal(phoneChangePatch({ phone: "+91 98765 00001" }, "9876500001"), null, "same number written differently: nothing changes");
    assert.equal(phoneChangePatch({ phone: "+91 98765 00001" }, ""), null, "no incoming phone: keep it");
    assert.deepEqual(phoneChangePatch({ phone: "" }, "9876500002"), { phone: "9876500002", additional_phones: [] });
    assert.deepEqual(phoneChangePatch({ phone: "111 222 3333", additional_phones: ["9876500002"] }, "+91 98765 00002"),
      { phone: "+91 98765 00002", additional_phones: ["111 222 3333"] }, "the new number leaves the extra list; the old one joins it");
  });

  test("email-match update: fields overwrite, status / source / owner stay, tags added, phone rule", () => {
    const body = emailMatchUpdate(
      { id: "c", first_name: "Old", email: "a@x.test", phone: "9876500001", status: "customer", source: "Expo", assigned_to: "u1", tags: ["VIP"], additional_phones: [] },
      { first_name: "New", email: "A@x.test", phone: "9876500009", status: "lead", source: "website", assigned_to: "u2", tags: ["vip", "Web"], company: "", custom_fields: { f: "1" } },
    );
    assert.deepEqual(body, { first_name: "New", tags: ["VIP", "Web"], "custom_fields.f": "1", phone: "9876500009", additional_phones: ["9876500001"] });
  });

  test("Duplicates view groups: email first, then phone; an email match is not pulled elsewhere by its phone", () => {
    const groups = groupDuplicates([
      { id: "a", email: "a@x.test", phone: "1111111111", created: "2026-01-01" },
      { id: "b", email: "b@x.test", phone: "2222222222", created: "2026-01-02" },
      { id: "c", email: "A@x.test", phone: "2222222222", created: "2026-01-03" }, // email -> a (its phone does not join b)
      { id: "d", email: "d@x.test", phone: "+91 22222 22222", created: "2026-01-04" }, // no email match, phone -> b
      { id: "e", email: "e@x.test", created: "2026-01-05" },
    ]);
    assert.deepEqual(groups.map((g) => [g.reason, g.ids]), [["Same email", ["a", "c"]], ["Same phone", ["b", "d"]]]);
  });
});

describe("the sub-account's match-by choice (Settings > Contacts)", () => {
  test("primary / secondary preference -> match order", () => {
    assert.deepEqual(matchOrderOf(undefined), ["email", "phone"]);
    assert.deepEqual(matchOrderOf({ primary_preference: "Email or Phone", secondary_preference: "None" }), ["email", "phone"]);
    assert.deepEqual(matchOrderOf({ primary_preference: "Phone", secondary_preference: "Email" }), ["phone", "email"]);
    assert.deepEqual(matchOrderOf({ primary_preference: "Phone", secondary_preference: "None" }), ["phone"]);
    assert.deepEqual(matchOrderOf({ primary_preference: "Email", secondary_preference: "Email" }), ["email"]);
    assert.deepEqual(matchOrderOf({ primary_preference: "Fax" }), ["email", "phone"]);
    const lookup = { byEmail: () => ({ id: "E" }), byPhone: () => ({ id: "P" }) };
    assert.equal(decideMatch({ email: "a@x.test", phone: "+15550001111" }, lookup, ["phone", "email"]).contact.id, "P");
    assert.equal(decideMatch({ email: "a@x.test", phone: "" }, lookup, ["phone"]).contact, null);
    // CSV import plans with the same order
    const planner = importPlanner({ mode: "create_update", deduplicationSettings: { primary_preference: "Phone", secondary_preference: "Email" } });
    planner.addExisting({ id: "E", email: "a@x.test" });
    planner.addExisting({ id: "P", phone: "+1 555 000 1111" });
    planner.add({ email: "a@x.test", phone: "+1 555 000 1111" });
    assert.deepEqual([planner.plan[0].reason, planner.plan[0].target?.id], ["phone_match", "P"]);
  });

  test("Add Contact follows it: phone only never matches by email; phone first wins over email", async () => {
    const setPref = (v) => db.pool.query("UPDATE sub_accounts SET data = jsonb_set(coalesce(data, '{}'), '{deduplication_settings}', $1::jsonb) WHERE id = 'S1'", [JSON.stringify(v)]);
    try {
      const byMail = await insert("mb_mail", { email: "mb@x.test" });
      const byPhone = await insert("mb_phone", { phone: "+91 94444 00001" });
      await setPref({ primary_preference: "Phone", secondary_preference: "None" });
      const r1 = await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Only mail", email: "mb@x.test" }, "agencyOwner", 201);
      assert.notEqual(r1.contact.id, byMail.id, "email is not a match key now");
      await setPref({ primary_preference: "Phone", secondary_preference: "Email" });
      const r2 = await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Both", email: "mb@x.test", phone: "+91 94444 00001" });
      assert.deepEqual([r2.matched, r2.contact.id], ["phone", byPhone.id]);
      await setPref({ primary_preference: "Email", secondary_preference: "Phone" });
      const r3 = await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Both again", email: "mb@x.test", phone: "+91 94444 00001" });
      assert.deepEqual([r3.matched, r3.contact.id], ["email", byMail.id], "the default order still works");
    } finally {
      await db.pool.query("UPDATE sub_accounts SET data = data - 'deduplication_settings' WHERE id = 'S1'");
    }
  });
});

describe("contact import job", () => {
  const start = (body) => ok("POST", "/v1/accounts/S1/jobs/imports", body, "agencyOwner", 201);
  const run = async (mode, rows) => {
    const s = await start({ kind: "contacts", fileName: "dupes.csv", params: { mode } });
    await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/rows`, { part: 0, rows });
    await ok("POST", `/v1/accounts/S1/jobs/${s.actionId}/commit`, { parts: 1 });
    await drain();
    return (await ok("GET", `/v1/accounts/S1/jobs/${s.actionId}`)).job;
  };

  test("email match updates (new phone, old kept); phone match left unchanged; neither created; summary counts", async () => {
    const em = await insert("imp_e", { email: "imp.email@x.test", phone: "+91 90000 00001", first: "Emma" });
    const ph = await insert("imp_p", { email: "imp.phone@x.test", phone: "+91 90000 00002", first: "Phil" });
    const noMail = await insert("imp_n", { phone: "+91 90000 00003", first: "Nomail" });
    const j = await run("create_update", [
      { first_name: "Emma B", email: "IMP.EMAIL@x.test ", phone: "+91 90000 99999", city: "Pune", _row: 2 },
      { first_name: "Someone else", email: "different@x.test", phone: "090000 00002", city: "Goa", _row: 3 },
      { first_name: "Has mail now", email: "fill@x.test", phone: "9000000003", _row: 4 },
      { first_name: "Brand new", email: "brand.new@x.test", phone: "+91 90000 77777", _row: 5 },
    ]);
    assert.equal(j.status, "completed");
    assert.deepEqual([j.stats.created, j.stats.updated, j.stats.updated_by_email, j.stats.unchanged_by_phone, j.stats.duplicates || 0, j.stats.failed],
      [1, 1, 1, 2, 0, 0], JSON.stringify(j.stats));

    const e = await row(em.id);
    assert.deepEqual([e.first_name, e.phone, e.additional_phones, e.address.city], ["Emma B", "+91 90000 99999", ["+91 90000 00001"], "Pune"], "email match: updated, new phone, old phone kept");

    const p = await row(ph.id);
    assert.deepEqual([p.first_name, p.email, p.phone, p.version, p.updated_at.getTime()], [ph.first_name, ph.email, ph.phone, ph.version, ph.updated_at.getTime()], "phone match: not touched at all");
    const n = await row(noMail.id);
    assert.deepEqual([n.email, n.first_name, n.version], [null, "Nomail", noMail.version], "phone match where the contact has no email: still unchanged");
    assert.equal(await count("email_key IN ('different@x.test', 'fill@x.test')"), 0, "no duplicate made for the phone matches");
    assert.equal(await count("email_key = 'brand.new@x.test'"), 1);

    const reasons = j.errors.filter((x) => x.outcome === "skipped").map((x) => [x.row, x.reason]);
    assert.deepEqual(reasons, [[3, "Matched existing contact by phone - left unchanged"], [4, "Matched existing contact by phone - left unchanged"]]);
  });

  test("one smart list per contact: an update from a later import keeps the first list and never joins the new one", async () => {
    const first = await run("create_update", [{ first_name: "Lia", email: "lists@x.test", phone: "9744400101", import_lists: ["import_list_a"], _row: 2 }]);
    assert.equal(first.stats.created, 1);
    const second = await run("create_update", [
      { first_name: "Lia B", email: "LISTS@x.test", phone: "9744400109", import_lists: ["import_list_b"], _row: 2 }, // update
      { first_name: "New", email: "lists.new@x.test", phone: "9744400102", import_lists: ["import_list_b"], _row: 3 }, // create
    ]);
    assert.deepEqual([second.stats.created, second.stats.updated], [1, 1], JSON.stringify(second.stats));
    const updated = (await db.pool.query("SELECT first_name, import_lists FROM contacts WHERE email_key = 'lists@x.test'")).rows;
    assert.deepEqual(updated.map((r) => [r.first_name, r.import_lists]), [["Lia B", ["import_list_a"]]], "updated, still only in its first list");
    const created = (await db.pool.query("SELECT import_lists FROM contacts WHERE email_key = 'lists.new@x.test'")).rows;
    assert.deepEqual(created.map((r) => r.import_lists), [["import_list_b"]], "a new contact joins the new list");
    // a contact with no list yet joins the import's list when it is updated
    await insert("imp_nolist", { email: "nolist@x.test", phone: "9744400103" });
    await run("create_update", [{ email: "nolist@x.test", phone: "9744400103", city: "Pune", import_lists: ["import_list_c"], _row: 2 }]);
    const nl = (await db.pool.query("SELECT import_lists FROM contacts WHERE email_key = 'nolist@x.test'")).rows[0];
    assert.deepEqual(nl.import_lists, ["import_list_c"]);
  });

  test("the rule holds within one file and in the create / update modes", async () => {
    const j = await run("create_update", [
      { first_name: "First", email: "file1@x.test", phone: "9111100001", _row: 2 },
      { first_name: "Same phone", email: "file2@x.test", phone: "+91 91111 00001", _row: 3 }, // phone of row 2: left alone
      { first_name: "Same email", email: "FILE1@x.test", phone: "9111100009", _row: 4 }, // email of row 2: folded, phone replaced
    ]);
    assert.deepEqual([j.stats.created, j.stats.unchanged_by_phone], [1, 1]);
    const made = (await db.pool.query("SELECT * FROM contacts WHERE email_key = 'file1@x.test'")).rows;
    assert.equal(made.length, 1);
    assert.deepEqual([made[0].first_name, made[0].phone, made[0].additional_phones], ["Same email", "+919111100009", ["+919111100001"]], "written without +: the (Indian) sub-account's code");
    assert.equal(await count("email_key = 'file2@x.test'"), 0);

    await insert("imp_c", { email: "mode@x.test", phone: "9222200001" });
    const c = await run("create", [{ email: "mode@x.test", phone: "9222200009", _row: 2 }, { email: "other.mode@x.test", phone: "9222200001", _row: 3 }]);
    assert.deepEqual([c.stats.created, c.stats.duplicates, c.stats.unchanged_by_phone], [0, 1, 1], "create: email match skipped as a duplicate, phone match left unchanged");
    assert.equal((await row("imp_c")).phone, "9222200001");
    const u = await run("update", [{ email: "mode@x.test", phone: "9222200009", _row: 2 }, { email: "x.mode@x.test", phone: "9222200001", _row: 3 }, { email: "none@x.test", _row: 4 }]);
    assert.deepEqual([u.stats.updated_by_email, u.stats.unchanged_by_phone, u.stats.no_match], [1, 1, 1]);
    assert.deepEqual([(await row("imp_c")).phone, (await row("imp_c")).additional_phones], ["+919222200009", ["+919222200001"]]);
  });
});

describe("Add Contact (POST /accounts/:id/contacts)", () => {
  test("email match -> updated (200); phone match -> unchanged (200); neither -> created (201)", async () => {
    const first = await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Add", email: "add@x.test", phone: "+91 93333 00001", status: "customer" }, "agencyOwner", 201);
    assert.equal(first.matched, null);
    const id = first.contact.id;

    const byEmail = await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Add Two", email: " ADD@x.test", phone: "+91 93333 00009", status: "lead", source: "website", tags: ["Web"] });
    assert.deepEqual([byEmail.matched, byEmail.contact.id, byEmail.message], ["email", id, MATCH_MESSAGES.email]);
    const a = await row(id);
    assert.deepEqual([a.first_name, a.phone, a.additional_phones, a.status, a.tags], ["Add Two", "+91 93333 00009", ["+91 93333 00001"], "customer", ["Web"]]);

    const before = await row(id);
    const byPhone = await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Phone Twin", email: "twin@x.test", phone: "093333 00009" });
    assert.deepEqual([byPhone.matched, byPhone.contact.id, byPhone.message], ["phone", id, MATCH_MESSAGES.phone]);
    const after = await row(id);
    assert.deepEqual([after.first_name, after.email, after.version], [before.first_name, before.email, before.version], "left unchanged");
    assert.equal(await count("email_key = 'twin@x.test'"), 0);

    const fresh = await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Fresh", email: "fresh.add@x.test", phone: "+91 93333 77777" }, "agencyOwner", 201);
    assert.notEqual(fresh.contact.id, id);
    assert.equal((await ok("POST", "/v1/accounts/S1/contacts", { first_name: "No keys" }, "agencyOwner", 201)).matched, null);
  });

  test("a person who sees only their own contacts cannot reach someone else's by email or phone", async () => {
    await insert("add_other", { email: "owned@x.test", phone: "9444400001" });
    const restrictedApp = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { ...config, restrictAssignedContacts: true } });
    await restrictedApp.ready();
    try {
      for (const body of [{ first_name: "Mine", email: "owned@x.test" }, { first_name: "Mine", phone: "+91 94444 00001" }]) {
        const r = await restrictedApp.inject({ method: "POST", url: "/v1/accounts/S1/contacts", headers: auth("restricted"), payload: body });
        assert.equal(r.statusCode, 409, r.body);
      }
    } finally {
      await restrictedApp.close();
    }
    assert.equal((await row("add_other")).first_name, "add_other", "nothing written");
  });
});

describe("public API (POST /v1/contacts)", () => {
  let key;
  const api = (body) => app.inject({ method: "POST", url: "/v1/contacts", headers: { authorization: `Bearer ${key}`, "x-sub-account-id": "S1" }, payload: body });
  before(async () => {
    key = (await app.inject({ method: "POST", url: "/v1/agencies/A1/api-keys", headers: auth("agencyOwner"), payload: { name: "Dupes" } })).json().key.key;
  });

  test("email match updates (phone replaced, old kept), phone match unchanged, else 201", async () => {
    const c = await api({ first_name: "Api", email: "api.dupe@x.test", phone: "+919555500001" });
    assert.equal(c.statusCode, 201, c.body);
    const id = c.json().data.id;
    const e = await api({ last_name: "Updated", email: "API.DUPE@x.test", phone: "+919555500009" });
    assert.equal(e.statusCode, 200, e.body);
    assert.deepEqual([e.json().matched, e.json().data.id, e.json().data.phone, e.json().data.additional_phones, e.json().data.full_name],
      ["email", id, "+919555500009", ["+919555500001"], "Api Updated"]);
    const v = (await row(id)).version;
    const p = await api({ first_name: "Other", email: "someone@x.test", phone: "+91 95555 00009" });
    assert.equal(p.statusCode, 200, p.body);
    assert.deepEqual([p.json().matched, p.json().data.id], ["phone", id]);
    assert.equal((await row(id)).version, v, "left unchanged");
    assert.equal(await count("email_key = 'someone@x.test'"), 0);
  });
});

describe("forms and lead ads (repo/intake.js)", () => {
  const save = (args) => withTx(db.pool, { type: "form", id: "f", name: "Form", source: "form" }, (tx) => saveIntakeContact(tx, { accountId: "S1", source: "form", ...args }));

  test("email match updates with the new phone; phone-only match leaves the contact exactly as it is", async () => {
    const e = await insert("in_e", { email: "form.e@x.test", phone: "+919666600001" });
    const r1 = await save({ email: "Form.E@x.test", phone: "+919666600009", fields: { city: "Pune" }, tags: ["Form"] });
    assert.deepEqual([r1.created, r1.matchedBy, r1.row.id], [false, "email", e.id]);
    const a = await row(e.id);
    assert.deepEqual([a.phone, a.additional_phones, a.address.city, a.tags], ["+919666600009", ["+919666600001"], "Pune", ["Form"]]);

    const p = await insert("in_p", { phone: "+919666600002" });
    const r2 = await save({ email: "new.form@x.test", phone: "9666600002", fields: { city: "Goa", first_name: "X" }, tags: ["Form"] });
    assert.deepEqual([r2.created, r2.matchedBy, r2.row.id], [false, "phone", p.id]);
    const b = await row(p.id);
    assert.deepEqual([b.email, b.address.city, b.tags, b.version], [null, undefined, [], p.version], "no email filled, nothing written");
    assert.equal(await count("email_key = 'new.form@x.test'"), 0);

    const r3 = await save({ email: "brand.form@x.test", phone: "9666600077", fields: { first_name: "Brand" } });
    assert.deepEqual([r3.created, r3.matchedBy], [true, null]);
  });

  test("findIntakeContact: lead's own id, then email, then phone", async () => {
    const found = await withTx(db.pool, { type: "system", id: "t" }, async (tx) => [
      await findIntakeContact(tx, "S1", { email: "form.e@x.test", phone: "9666600002" }),
      await findIntakeContact(tx, "S1", { email: "nobody@x.test", phone: "9666600002" }),
      await findIntakeContact(tx, "S1", { contactId: "in_p", email: "form.e@x.test" }),
    ]);
    assert.deepEqual(found.map((r) => [r.id, matchedBy(r)]), [["in_e", "email"], ["in_p", "phone"], ["in_p", "id"]]);
    assert.ok(!Object.keys(found[0]).includes("matchedBy"), "the match kind is not a field of the row");
  });
});

describe("inbound SMS / email matching", () => {
  test("email first, then phone; SMS (phone only) and email (address only) find the same contacts", async () => {
    await insert("ib_old", { email: "ib@x.test", phone: "9777700001", created: "2026-01-01" });
    await insert("ib_new", { email: "ib.other@x.test", phone: "+91 97777 00001", created: "2026-02-01" });
    const m = await findMatchingContact(db.pool, "S1", { email: "IB.other@x.test", phone: "9777700001" });
    assert.deepEqual([m.contact.id, m.by], ["ib_new", "email"], "email beats the (older) phone match");
    assert.deepEqual((await findMatchingContact(db.pool, "S1", { email: "nobody@x.test", phone: "+919777700001" })).by, "phone");
    assert.equal((await findContactByPhone(db.pool, "S1", "+91 97777 00001")).id, "ib_old", "inbound SMS: oldest contact with that number");
    assert.equal(await findContactByPhone(db.pool, "S1", "123"), null);
    assert.equal((await findMatchingContact(db.pool, "S1", { email: " IB@X.TEST " })).contact.id, "ib_old", "inbound email: by address");
  });
});

describe("Duplicates view (contacts/query action duplicates)", () => {
  test("groups by email first, then phone", async () => {
    await db.pool.query("UPDATE contacts SET deleted_at = now() WHERE sub_account_id = 'S1'");
    await insert("dv_a", { email: "dv.a@x.test", phone: "9888800001", created: "2026-03-01" });
    await insert("dv_b", { email: "dv.b@x.test", phone: "9888800002", created: "2026-03-02" });
    await insert("dv_c", { email: "DV.A@x.test", phone: "9888800002", created: "2026-03-03" }); // email -> a; its phone does not pull in b
    await insert("dv_d", { phone: "+91 98888 00002", created: "2026-03-04" }); // phone -> b
    await insert("dv_e", { email: "dv.e@x.test", created: "2026-03-05" });
    const r = await ok("POST", "/v1/accounts/S1/contacts/query", { action: "duplicates", limit: 10 });
    assert.deepEqual(r.groups.map((g) => [g.reason, g.contacts.map((c) => c.id)]), [["Same email", ["dv_a", "dv_c"]], ["Same phone", ["dv_b", "dv_d"]]]);
    assert.equal(r.total, 2);
  });
});
