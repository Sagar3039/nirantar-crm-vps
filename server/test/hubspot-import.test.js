/**
 * "Import from HubSpot" (src/hubspot) against a real PostgreSQL and a local HTTP server that stands in for HubSpot.
 * Nothing here calls HubSpot: the handler's fetch sends its requests to the local server.
 */
import { test, before, after, beforeEach, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { buildApp } from "../src/app.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { JOB_HANDLERS } from "../src/jobs/handlers.js";
import { hubspotImportHandler, retryDelay } from "../src/hubspot/job.js";
import { createHubspot, HUBSPOT_HOST, HubspotError } from "../src/hubspot/client.js";
import { checkMapping, contactRow, emailOptOut, stageStatus, timeZoneOf, toItem } from "../src/hubspot/model.js";
import { workflowTriggerHandler } from "../src/workflows/handler.js";

const TOKEN = "made-up-hubspot-token-for-tests";
const KEY = "ab".repeat(32);
let db;
let app;
let mock;
let config;

/* ---- the stand-in for HubSpot ---------------------------------------------------------------------------------- */

const hub = { portal: "4242", data: {}, fail: [], requests: [], pageSize: 100 };
const PROPS = {
  contacts: [["firstname"], ["lastname"], ["email"], ["phone"], ["company"], ["lifecyclestage", "enumeration"], ["createdate", "datetime"], ["hs_email_optout", "bool"], ["hs_email_optout_77", "bool"], ["colour", "enumeration", [["r", "Red"], ["b", "Blue"]]], ["secret_calc", "string", null, true]],
  companies: [["name"], ["domain"], ["website"], ["phone"], ["city"]],
  deals: [["dealname"], ["amount", "number"], ["closedate", "datetime"], ["pipeline"], ["dealstage"]],
};
const PIPELINES = [{ id: "default", label: "Sales", stages: [
  { id: "new", label: "New", metadata: { isClosed: "false", probability: "0.2" } },
  { id: "won", label: "Closed won", metadata: { isClosed: "true", probability: "1.0" } },
  { id: "lost", label: "Closed lost", metadata: { isClosed: "true", probability: "0.0" } },
] }];
const person = (id, properties, companies = []) => ({ id: String(id), properties, ...(companies.length ? { associations: { companies: { results: companies.map((c) => ({ id: String(c), type: "contact_to_company" })) } } } : {}) });

function startMock() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    hub.requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization });
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    req.resume();
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: `token ${req.headers.authorization} is expired` });
    const failure = hub.fail.find((f) => f.path.test(url.pathname) && (!f.after || f.after === url.searchParams.get("after")) && f.times > 0);
    if (failure) {
      failure.times -= 1;
      return send(failure.status, { message: "leaky text", ...(failure.body || {}) }, failure.headers);
    }
    if (url.pathname === "/account-info/v3/details") return send(200, { portalId: Number(hub.portal) });
    if (url.pathname === "/crm/v3/pipelines/deals") return send(200, { results: PIPELINES });
    let m = url.pathname.match(/^\/crm\/v3\/properties\/(\w+)$/);
    if (m) return send(200, { results: PROPS[m[1]].map(([name, type = "string", options = null, hidden = false]) => ({ name, label: name.toUpperCase(), type, hidden, options: (options || []).map(([value, label]) => ({ value, label })) })) });
    m = url.pathname.match(/^\/crm\/v3\/objects\/(\w+)\/search$/);
    if (m && req.method === "POST") return send(200, { total: (hub.data[m[1]] || []).length, results: [] });
    m = url.pathname.match(/^\/crm\/v3\/objects\/(\w+)$/);
    if (m) {
      const all = hub.data[m[1]] || [];
      const from = Number(url.searchParams.get("after")) || 0;
      const size = Math.min(Number(url.searchParams.get("limit")) || 10, hub.pageSize);
      const wanted = new Set((url.searchParams.get("properties") || "").split(","));
      const results = all.slice(from, from + size).map((r) => ({ ...r, properties: Object.fromEntries(Object.entries(r.properties).filter(([k]) => wanted.has(k))) }));
      return send(200, { results, ...(from + size < all.length ? { paging: { next: { after: String(from + size), link: "http://evil.test/steal" } } } : {}) });
    }
    return send(404, {});
  });
  return new Promise((resolve) => { server.listen(0, "127.0.0.1", () => resolve(server)); });
}

/** The fetch the code is given: it may only ever be asked for HubSpot's own host; the request goes to the mock. */
const hubspotFetch = (url, init) => {
  assert.ok(String(url).startsWith(`${HUBSPOT_HOST}/`), `asked for ${url}`);
  assert.equal(init.redirect, "error");
  return fetch(String(url).replace(HUBSPOT_HOST, `http://127.0.0.1:${mock.address().port}`), init);
};

/* ---- helpers ---------------------------------------------------------------------------------------------------- */

const call = (method, url, uid = "agencyOwner", body) => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const q = async (sql, values = []) => (await db.pool.query(sql, values)).rows;
const job = async (id) => (await q("SELECT * FROM jobs WHERE id = $1", [id]))[0];
const contacts = (account = "S1") => q("SELECT * FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL ORDER BY email, id", [account]);
const byEmail = async (email, account = "S1") => (await contacts(account)).filter((c) => c.email === email);
const newRunner = (over = {}, opts = {}) => createJobRunner({ pool: db.pool, handlers: { ...JOB_HANDLERS, hubspot_import: { ...hubspotImportHandler(config), ...over } }, leaseMs: 30000, ...opts });
const drain = async (runner = newRunner()) => { while ((await runner.runOnce()) > 0); };
const connect = (account = "S1", uid = "agencyOwner") => ok("POST", `/v1/accounts/${account}/hubspot/connect`, { token: TOKEN }, uid);
const MAP = { contacts: { firstname: "first_name", lastname: "last_name", email: "email", phone: "phone", lifecyclestage: "status" }, companies: { name: "name", phone: "phone" }, deals: { dealname: "title", amount: "value", closedate: "close_date" } };
const start = (body = {}, uid, code = 201, account = "S1") => ok("POST", `/v1/accounts/${account}/hubspot/imports`, { objects: ["contacts"], mapping: MAP, mode: "create_update", ...body }, uid, code);
const run = async (body, uid) => {
  const r = await start(body, uid);
  await drain();
  return job(r.actionId);
};
let pipeline;

before(async () => {
  mock = await startMock();
  db = await startPg({ utf8: true });
  config = { logger: false, streamSecret: "test-secret", corsOrigins: [], credentialsKey: KEY, hubspotFetch };
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  for (const [id, agency] of [["S1", "A1"], ["S2", "A2"]]) await q("INSERT INTO sub_accounts (id, agency_id, name, country) VALUES ($1, $2, $1, 'IN') ON CONFLICT (id) DO NOTHING", [id, agency]);
  pipeline = (await ok("POST", "/v1/accounts/S1/pipelines", { name: "Main", stages: [{ name: "New" }, { name: "Done" }] }, "agencyOwner", 201)).pipeline;
});
after(async () => {
  await app?.close();
  await db?.stop();
  mock?.close();
});
beforeEach(async () => {
  Object.assign(hub, { portal: "4242", data: {}, fail: [], requests: [], pageSize: 100 });
  for (const t of ["jobs", "hubspot_connections", "hubspot_refs", "contacts", "companies", "deals", "email_suppressions", "rate_limits", "outbox"]) await q(`DELETE FROM ${t}`);
});

/* ---- pure -------------------------------------------------------------------------------------------------------- */

describe("model and client", () => {
  test("the vendored custom field rules are the web app's", () => {
    const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
    assert.equal(read("../src/hubspot/vendor/customFieldValues.js"), read("../../src/lib/customFieldValues.js"));
  });
  test("opt-outs: any subscription or a hard bounce counts, false does not", () => {
    assert.equal(emailOptOut({ hs_email_optout: "true" }), "unsubscribe");
    assert.equal(emailOptOut({ hs_email_optout_9: true }), "unsubscribe");
    assert.equal(emailOptOut({ hs_email_hard_bounce_reason_enum: "UNKNOWN_USER" }), "hard_bounce");
    assert.equal(emailOptOut({ hs_email_optout: "false", hs_email_quarantined: "false" }), null);
  });
  test("stages, primary company first, retry waits", () => {
    assert.deepEqual(PIPELINES[0].stages.map(stageStatus), ["open", "won", "lost"]);
    const raw = { id: 1, properties: {}, associations: { companies: { results: [{ id: "8", type: "contact_to_company_unlabeled" }, { id: "9", type: "contact_to_company" }] } } };
    assert.deepEqual(toItem("contacts", raw).companies, ["9", "8"]);
    assert.equal(timeZoneOf("america_slash_new_york"), "America/New_York");
    assert.equal(timeZoneOf("nowhere"), null);
    assert.equal(retryDelay({ retryAfterMs: 7000 }, 0), 7000);
    assert.equal(retryDelay({ daily: true }, 0), 3600000);
    assert.ok(retryDelay({}, 1) < retryDelay({}, 4));
    assert.equal(retryDelay({}, 40), 900000);
  });
  test("a row: custom field in its type, bad email left out with a warning, nothing to go on refused", () => {
    const cf = { id: "f1", field_name: "Colour", field_type: "dropdown", options: ["Red", "Blue"], object_type: "Contact" };
    const props = [{ name: "colour", type: "enumeration", options: [{ value: "r", label: "Red" }] }, { name: "email", type: "string" }, { name: "firstname", type: "string" }];
    const cfg = { fields: { contacts: checkMapping("contacts", { colour: "cf:f1", email: "email", firstname: "first_name" }, props, [cf]) } };
    const r = contactRow({ id: "1", props: { colour: "r", email: "not an email", firstname: "Ann" } }, cfg, { line: 4 });
    assert.deepEqual(r.row.custom_fields, { f1: "Red" });
    assert.equal(r.row.email, undefined);
    assert.match(r.row._warnings[0], /Invalid email/);
    assert.equal(contactRow({ id: "1", props: { colour: "r" } }, cfg, { line: 4 }).problem.outcome, "failed");
  });
  test("a mapping to someone else's custom field, an unknown field, or twice to one field is refused", () => {
    const props = [{ name: "email" }, { name: "x" }];
    assert.throws(() => checkMapping("contacts", { email: "cf:nope" }, props, []), /no longer exists/);
    assert.throws(() => checkMapping("contacts", { email: "dnd_settings" }, props, []), /no longer exists/);
    assert.throws(() => checkMapping("contacts", { email: "email", x: "email" }, props, []), /same field/);
    assert.throws(() => checkMapping("contacts", { x: "city" }, props, []), /at least a name/);
  });
  test("an error carries neither the token nor HubSpot's answer", async () => {
    const hs = createHubspot({ token: "wrong_token_wrong_token", fetchImpl: hubspotFetch });
    const err = await hs.portalId().catch((e) => e);
    assert.ok(err instanceof HubspotError);
    assert.equal(err.kind, "token");
    assert.doesNotMatch(JSON.stringify({ ...err, m: err.message, s: err.stack }), /wrong_token|expired/);
  });
});

/* ---- the connection ---------------------------------------------------------------------------------------------- */

describe("connecting", () => {
  test("a good token is kept sealed and never comes back", async () => {
    const r = await connect();
    assert.equal(r.connected, true);
    assert.equal(r.portal_id, "4242");
    const [row] = await q("SELECT * FROM hubspot_connections");
    assert.match(row.token_enc, /^v1\./);
    const texts = [JSON.stringify(r), JSON.stringify(row), (await call("GET", "/v1/accounts/S1/hubspot")).body, (await call("GET", "/v1/accounts/S1/hubspot/overview")).body];
    for (const t of texts) assert.ok(!t.includes(TOKEN), t);
  });
  test("a bad token: our own words, a 400, nothing saved", async () => {
    const r = await call("POST", "/v1/accounts/S1/hubspot/connect", "agencyOwner", { token: "pat-na1-bad-bad-bad-bad-bad" });
    assert.equal(r.statusCode, 400);
    assert.match(r.json().error.message, /did not accept/);
    assert.ok(!r.body.includes("pat-na1-bad"), r.body);
    assert.equal((await q("SELECT 1 FROM hubspot_connections")).length, 0);
    for (const token of ["", "short", "has spaces in it and more", "x".repeat(300)]) assert.equal((await call("POST", "/v1/accounts/S1/hubspot/connect", "agencyOwner", { token })).statusCode, 400);
  });
  test("only a sub-account admin connects; a person without the import right sees nothing; the other tenant neither", async () => {
    await connect("S1", "subAdmin");
    for (const uid of ["staff", "viewer", "outsider", "otherOwner"]) {
      assert.equal((await call("POST", "/v1/accounts/S1/hubspot/connect", uid, { token: TOKEN })).statusCode, 403, uid);
      assert.equal((await call("DELETE", "/v1/accounts/S1/hubspot", uid)).statusCode, 403, uid);
    }
    assert.equal((await call("GET", "/v1/accounts/S1/hubspot", "staff")).statusCode, 200);
    for (const uid of ["staffNoImport", "viewer", "outsider", "otherOwner"]) {
      assert.equal((await call("GET", "/v1/accounts/S1/hubspot", uid)).statusCode, 403, uid);
      assert.equal((await call("GET", "/v1/accounts/S1/hubspot/overview", uid)).statusCode, 403, uid);
      assert.equal((await call("POST", "/v1/accounts/S1/hubspot/imports", uid, { objects: ["contacts"], mapping: MAP })).statusCode, 403, uid);
    }
    assert.equal((await call("POST", "/v1/accounts/S1/hubspot/imports", "staffNoEdit", { objects: ["contacts"], mapping: MAP, mode: "create_update" })).statusCode, 403);
    assert.deepEqual(await ok("GET", "/v1/accounts/S2/hubspot", undefined, "otherOwner"), { connected: false, can_connect: true });
    assert.equal((await call("GET", "/v1/accounts/S2/hubspot/overview", "otherOwner")).statusCode, 400);
  });
  test("disconnect forgets the token", async () => {
    await connect();
    assert.deepEqual(await ok("DELETE", "/v1/accounts/S1/hubspot"), { connected: false });
    assert.equal((await q("SELECT 1 FROM hubspot_connections")).length, 0);
  });
  test("overview: counts, a small sample, properties without the hidden ones, default mapping, pipelines; a missing scope is said", async () => {
    hub.data = { contacts: Array.from({ length: 12 }, (_, i) => person(i, { firstname: `P${i}`, email: `p${i}@x.test` })), companies: [person(1, { name: "Acme" })] };
    hub.fail = [{ path: /objects\/deals/, status: 403, times: 9 }];
    await connect();
    const o = await ok("GET", "/v1/accounts/S1/hubspot/overview");
    assert.equal(o.objects.contacts.count, 12);
    assert.equal(o.objects.contacts.sample.length, 5);
    assert.equal(o.objects.contacts.sample[0].firstname, "P0");
    assert.equal(o.objects.contacts.mapping.firstname, "first_name");
    assert.ok(!o.objects.contacts.properties.some((p) => p.name === "secret_calc"));
    assert.deepEqual(o.objects.deals, { missing_scope: true });
    assert.deepEqual(o.pipelines, []);
  });
});

/* ---- the import -------------------------------------------------------------------------------------------------- */

describe("importing", () => {
  test("pages of contacts, with tags, a smart list and links to companies; done again it updates", async () => {
    hub.pageSize = 4;
    hub.data = {
      companies: [person(50, { name: "Acme", phone: "+15550001111" }), person(51, { domain: "noname.test" })],
      contacts: Array.from({ length: 10 }, (_, i) => person(100 + i, { firstname: `P${i}`, email: `p${i}@x.test`, lifecyclestage: i ? "lead" : "evangelist" }, i === 3 ? [50] : [])),
    };
    await connect();
    const body = { objects: ["companies", "contacts"], links: true, tags: ["From HubSpot"], smart_list: "Hub people" };
    const j = await run(body);
    assert.equal(j.status, "completed_with_errors", JSON.stringify([j.last_error, j.errors]));
    assert.deepEqual([j.total, j.stats.processed, j.stats.created, j.stats.failed], [12, 12, 11, 1]);
    assert.match(j.errors[0].reason, /no company name/);
    const all = await contacts();
    assert.equal(all.length, 10);
    const p3 = all.find((c) => c.email === "p3@x.test");
    assert.equal(p3.company_name, "Acme");
    assert.equal(p3.company_id, (await q("SELECT id FROM companies"))[0].id);
    assert.ok(all.every((c) => c.tags.includes("From HubSpot")));
    assert.equal(all.find((c) => c.email === "p0@x.test").status, "customer");
    const [list] = await q("SELECT doc FROM account_records WHERE collection = 'SmartList' AND sub_account_id = 'S1'");
    assert.equal(list.doc.name, "Hub people");
    assert.ok(all.every((c) => JSON.stringify(c).includes(list.doc.import_list)));
    const pages = hub.requests.filter((r) => r.path === "/crm/v3/objects/contacts" && r.query.limit === "100");
    assert.deepEqual(pages.map((r) => r.query.after), [undefined, "4", "8"], "every page once, by cursor");
    assert.equal((await q("SELECT 1 FROM job_items WHERE job_id = $1", [j.id])).length, 0);

    // again, in HubSpot one person changed name and email, one is new
    hub.data.contacts[0].properties = { firstname: "Renamed", email: "new0@x.test" };
    hub.data.contacts.push(person(999, { firstname: "New", email: "fresh@x.test" }));
    const again = await run({ ...body, mode: "create" });
    assert.deepEqual([again.stats.created, again.stats.updated], [1, 11]);
    const now = await contacts();
    assert.equal(now.length, 11);
    assert.equal(now.find((c) => c.email === "new0@x.test").first_name, "Renamed");
    assert.equal((await q("SELECT 1 FROM companies")).length, 1);
  });

  test("the duplicate rule is the CSV import's: same email is one contact; allowed duplicates makes a new one, once", async () => {
    await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Mine", email: "dup@x.test", city: "Pune" }, "agencyOwner", 201);
    hub.data = { contacts: [person(1, { firstname: "Theirs", email: "dup@x.test" })] };
    await connect();
    let j = await run({ mode: "create" });
    assert.deepEqual([j.stats.created, j.stats.skipped], [0, 1]);
    assert.equal((await byEmail("dup@x.test"))[0].first_name, "Mine");
    j = await run({ mode: "create" });
    assert.equal((await byEmail("dup@x.test"))[0].first_name, "Mine", "one it left alone stays left alone");
    j = await run({ mode: "create_update" });
    assert.equal(j.stats.updated, 1);
    assert.equal((await byEmail("dup@x.test"))[0].first_name, "Theirs");

    await q("DELETE FROM hubspot_refs");
    await q("UPDATE sub_accounts SET data = jsonb_set(coalesce(data, '{}'), '{deduplication_settings}', '{\"allow_duplicates\": true}') WHERE id = 'S1'");
    try {
      await run({ mode: "create" });
      assert.equal((await byEmail("dup@x.test")).length, 2);
      await run({ mode: "create" });
      assert.equal((await byEmail("dup@x.test")).length, 2, "running it again makes no third one");
    } finally {
      await q("UPDATE sub_accounts SET data = data - 'deduplication_settings' WHERE id = 'S1'");
    }
  });

  test("opt-outs become email DND and a suppression, for new, updated and skipped contacts; DND is never cleared", async () => {
    await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Stop", email: "stop@x.test", dnd_settings: { email: true, sms: true } }, "agencyOwner", 201);
    await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Skip", email: "skip@x.test", dnd_settings: { sms: true } }, "agencyOwner", 201);
    hub.data = { contacts: [
      person(1, { firstname: "New", email: "optout@x.test", hs_email_optout: "true" }),
      person(2, { firstname: "Sub", email: "sub@x.test", hs_email_optout: "false", hs_email_optout_77: "true" }),
      person(3, { firstname: "Stop", email: "stop@x.test", hs_email_optout: "false" }),
      person(4, { firstname: "Skip", email: "skip@x.test", hs_email_optout: "true" }),
      person(5, { firstname: "Fine", email: "fine@x.test", hs_email_optout: "false" }),
    ] };
    await connect();
    await run({ mode: "create" });
    const dnd = async () => Object.fromEntries((await contacts()).map((c) => [c.email, c.dnd_settings]));
    let d = await dnd();
    assert.equal(d["optout@x.test"].email, true);
    assert.equal(d["sub@x.test"].email, true);
    assert.deepEqual([d["stop@x.test"].email, d["stop@x.test"].sms], [true, true]);
    assert.deepEqual([d["skip@x.test"].email, d["skip@x.test"].sms], [true, true]);
    assert.ok(!d["fine@x.test"].email);
    assert.deepEqual((await q("SELECT email_key, reason FROM email_suppressions ORDER BY 1")).map((r) => r.email_key), ["optout@x.test", "skip@x.test", "sub@x.test"]);
    // opted in again in HubSpot: our opt-out stays
    hub.data.contacts[0].properties.hs_email_optout = "false";
    await run({ mode: "create_update" });
    d = await dnd();
    assert.equal(d["optout@x.test"].email, true);
    assert.deepEqual([d["stop@x.test"].email, d["stop@x.test"].sms], [true, true]);
  });

  test("deals: stages, won and lost, the person they belong to; again it updates; an unmapped stage is skipped", async () => {
    hub.data = {
      contacts: [person(1, { firstname: "Ann", email: "ann@x.test" })],
      deals: [["a", "new", "1500.50"], ["b", "won", "10"], ["c", "lost", ""]].map(([id, dealstage, amount]) => ({
        id, properties: { dealname: `Deal ${id}`, dealstage, pipeline: "default", amount, closedate: "2026-03-04T00:00:00Z" }, associations: { contacts: { results: [{ id: "1", type: "deal_to_contact" }] } },
      })),
    };
    await connect();
    const [first, done] = pipeline.stages;
    const body = { objects: ["contacts", "deals"], pipeline_id: pipeline.id, stages: { "default:new": first.id, "default:won": done.id } };
    let j = await run(body);
    assert.deepEqual([j.stats.created, j.stats.skipped, j.stats.failed], [3, 1, 0], JSON.stringify(j.errors));
    const find = async () => Object.fromEntries((await q("SELECT * FROM deals")).map((d) => [d.title, d]));
    let d = await find();
    assert.deepEqual(Object.keys(d).sort(), ["Deal a", "Deal b"]);
    assert.equal(Number(d["Deal a"].value), 1500.5);
    assert.deepEqual([d["Deal a"].status, d["Deal b"].status], ["open", "won"]);
    assert.deepEqual([d["Deal a"].stage_id, d["Deal b"].stage_id], [first.id, done.id]);
    assert.equal(d["Deal a"].contact_id, (await contacts())[0].id);
    assert.equal(String(d["Deal a"].close_date).slice(0, 10), "2026-03-04");
    hub.data.deals[0].properties.amount = "99";
    j = await run(body);
    d = await find();
    assert.deepEqual([Object.keys(d).length, Number(d["Deal a"].value), j.stats.created], [2, 99, 0]);
    assert.equal((await call("POST", "/v1/accounts/S1/hubspot/imports", "agencyOwner", { ...body, mapping: MAP, pipeline_id: "nope" })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/hubspot/imports", "agencyOwner", { ...body, mapping: MAP, stages: { "default:new": "nope" } })).statusCode, 400);
  });

  test("do not trigger workflows: the events of the import say so and start nothing; without it they do not", async () => {
    hub.data = { contacts: [person(1, { firstname: "Q", email: "quiet@x.test" })] };
    await connect();
    await run({ skip_workflows: true });
    const events = await q("SELECT * FROM outbox WHERE sub_account_id = 'S1' AND entity_type = 'contact'");
    assert.ok(events.length);
    assert.ok(events.every((e) => e.actor.skip_automation === true && e.actor.source === "bulk"));
    // the trigger handler does not even look for workflows to start
    const asks = async (ev) => {
      let n = 0;
      await workflowTriggerHandler().handle(ev, { query: async () => { n += 1; return { rows: [], rowCount: 0 }; } });
      return n;
    };
    assert.equal(await asks(events[0]), 0);
    assert.ok(await asks({ ...events[0], actor: { ...events[0].actor, skip_automation: undefined } }) > 0);
    await q("DELETE FROM outbox");
    hub.data.contacts.push(person(2, { firstname: "L", email: "loud@x.test" }));
    await run({ skip_workflows: false });
    assert.ok((await q("SELECT actor FROM outbox WHERE entity_type = 'contact'")).every((e) => !e.actor.skip_automation));
  });

  test("429: waits as HubSpot asked, then goes on without losing or repeating a page; 5xx too", async () => {
    hub.pageSize = 2;
    hub.data = { contacts: Array.from({ length: 5 }, (_, i) => person(i, { firstname: `R${i}`, email: `r${i}@x.test` })) };
    await connect();
    const { actionId } = await start();
    hub.fail = [{ path: /objects\/contacts$/, after: "2", status: 429, times: 1, headers: { "retry-after": "7" } }, { path: /objects\/contacts$/, after: "4", status: 503, times: 1 }];
    await drain();
    let j = await job(actionId);
    assert.equal(j.status, "in_progress");
    assert.equal(j.lease_owner, null);
    const [{ wait }] = await q("SELECT extract(epoch FROM run_after - now())::float AS wait FROM jobs WHERE id = $1", [actionId]);
    assert.ok(wait > 4 && wait <= 7, String(wait));
    assert.match(j.last_error, /slow down/);
    const go = () => q("UPDATE jobs SET run_after = now() WHERE id = $1", [actionId]);
    await go();
    await drain();
    assert.equal((await job(actionId)).status, "in_progress", "the 503");
    await go();
    await drain();
    j = await job(actionId);
    assert.equal(j.status, "completed");
    assert.deepEqual([j.stats.created, j.total, (await contacts()).length], [5, 5, 5]);
  });

  test("a worker that dies: its half-done page is undone, another worker goes on from the same place", async () => {
    hub.pageSize = 3;
    hub.data = { contacts: Array.from({ length: 8 }, (_, i) => person(i, { firstname: `W${i}`, email: `w${i}@x.test` })) };
    await connect();
    const { actionId } = await start();
    const h = hubspotImportHandler(config);
    let chunks = 0;
    const dying = newRunner({ run: async (...args) => {
      const r = await h.run(...args);
      if (++chunks === 2) throw new Error("killed");
      return r;
    } });
    await drain(dying);
    let j = await job(actionId);
    assert.equal(j.status, "in_progress");
    assert.equal((await contacts()).length, 3, "the second page was rolled back");
    // as if the process had died holding the job: its lease runs out
    await q("UPDATE jobs SET run_after = now(), lease_owner = 'dead', lease_until = now() - interval '1 second' WHERE id = $1", [actionId]);
    await drain();
    j = await job(actionId);
    assert.equal(j.status, "completed", j.last_error);
    assert.deepEqual([j.stats.processed, j.stats.created, (await contacts()).length], [8, 8, 8]);
    const pages = hub.requests.filter((r) => r.path === "/crm/v3/objects/contacts" && r.query.limit === "100").map((r) => r.query.after || "0");
    assert.deepEqual(pages, ["0", "3", "6"], "the page already read is not read again");
  });

  test("cancel: stops at once, also while waiting for HubSpot", async () => {
    hub.data = { contacts: [person(1, { firstname: "C", email: "c@x.test" })] };
    await connect();
    const { actionId } = await start();
    hub.fail = [{ path: /objects\/contacts$/, status: 429, times: 99, headers: { "retry-after": "600" } }];
    await drain();
    await ok("POST", `/v1/accounts/S1/jobs/${actionId}/cancel`, {});
    await drain();
    assert.equal((await job(actionId)).status, "cancelled");
    assert.equal((await contacts()).length, 0);
  });

  test("the token revoked or HubSpot disconnected while it runs: the job ends and says why", async () => {
    hub.data = { contacts: [person(1, { firstname: "C", email: "c@x.test" })] };
    await connect();
    const a = await start();
    hub.fail = [{ path: /objects\/contacts$/, status: 401, times: 1 }];
    await drain();
    let j = await job(a.actionId);
    assert.equal(j.status, "failed");
    assert.match(j.last_error, /no longer accepts/);
    assert.doesNotMatch(JSON.stringify(j), new RegExp(`${TOKEN}|leaky`));
    const b = await start();
    await ok("DELETE", "/v1/accounts/S1/hubspot");
    await drain();
    j = await job(b.actionId);
    assert.match(`${j.status} ${j.last_error}`, /failed HubSpot was disconnected/);
  });

  test("one at a time; what the browser reads of it holds no token", async () => {
    hub.data = { contacts: [person(1, { firstname: "C", email: "c@x.test" })] };
    await connect();
    const a = await start();
    assert.equal((await call("POST", "/v1/accounts/S1/hubspot/imports", "agencyOwner", { objects: ["contacts"], mapping: MAP })).statusCode, 409);
    const seen = [(await call("GET", `/v1/accounts/S1/jobs/${a.actionId}`)).body, (await call("GET", "/v1/accounts/S1/jobs")).body, JSON.stringify(await q("SELECT * FROM hubspot_imports")), JSON.stringify(await q("SELECT * FROM outbox"))];
    for (const s of seen) assert.ok(!s.includes(TOKEN));
    assert.equal((await call("POST", "/v1/accounts/S1/hubspot/imports", "agencyOwner", { objects: [], mapping: MAP })).statusCode, 400);
  });

  test("tenants: the same HubSpot account in two sub-accounts stays apart", async () => {
    hub.data = { contacts: [person(1, { firstname: "Both", email: "both@x.test" })] };
    await connect();
    await run();
    await connect("S2", "otherOwner");
    await start({}, "otherOwner", 201, "S2");
    await drain();
    const [one] = await contacts("S1");
    const [two] = await contacts("S2");
    assert.notEqual(one.id, two.id);
    assert.deepEqual((await q("SELECT sub_account_id, record_id FROM hubspot_refs ORDER BY 1")).map((r) => [r.sub_account_id, r.record_id]), [["S1", one.id], ["S2", two.id]]);
    // a ref that points into another sub-account (it never should) is not followed
    await q("UPDATE hubspot_refs SET record_id = $1 WHERE sub_account_id = 'S2'", [one.id]);
    hub.data.contacts[0].properties.firstname = "Changed";
    await start({}, "otherOwner", 201, "S2");
    await drain();
    assert.equal((await contacts("S1"))[0].first_name, "Both");
    assert.equal((await contacts("S2"))[0].first_name, "Changed");
  });
});
