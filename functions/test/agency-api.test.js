const test = require("node:test");
const assert = require("node:assert");
const { makeAgencyDb } = require("./helpers/agencyFakeDb");
const { createApiHandler, hashKey, cleanContactInput, hasPermission } = require("../src/agency/publicApi");

const KEY = "nnt_live_0123456789abcdef0123456789abcdef0123456789abcdef";
const OTHER_KEY = "nnt_live_ffffffffffffffffffffffffffffffffffffffffffffffff";

function setup({ perms = ["*"], limit = 120, keySub = null, planAccess = null } = {}) {
  const db = makeAgencyDb();
  const clock = { t: Date.UTC(2026, 10, 15, 10, 0, 0) };
  db.store.set("Agency/A1", { name: "A1", status: "active" });
  db.store.set("Agency/A2", { name: "A2", status: "active" });
  db.store.set("SubAccount/S1", { name: "S1", agency_id: "A1" });
  db.store.set("SubAccount/S2", { name: "S2", agency_id: "A1" });
  db.store.set("SubAccount/X1", { name: "X1", agency_id: "A2" });
  db.store.set("ApiKey/k1", { agency_id: "A1", key_hash: hashKey(KEY), permissions: perms, revoked_at: null, name: "k", ...(keySub ? { sub_account_id: keySub } : {}) });
  db.store.set("ApiKey/k2", { agency_id: "A1", key_hash: hashKey(OTHER_KEY), permissions: ["*"], revoked_at: "2026-01-01T00:00:00.000Z" });
  const h = createApiHandler({ db, now: () => clock.t, rateLimitPerMinute: limit, planAccess });
  const call = async (method, path, { key = KEY, sub = "S1", body, query = {} } = {}) => {
    const headers = {};
    if (key) headers.authorization = `Bearer ${key}`;
    if (sub) headers["x-sub-account-id"] = sub;
    const res = { code: 0, body: null, headers: {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; }, set(k, v) { this.headers[k] = v; } };
    await h.handle({ method, path, headers, query, body }, res);
    return res;
  };
  return { db, clock, call };
}

test("api: rejects missing, unknown and revoked keys", async () => {
  const { call } = setup();
  assert.equal((await call("GET", "/v1/contacts", { key: null })).code, 401);
  assert.equal((await call("GET", "/v1/contacts", { key: "nnt_live_nope_nope_nope_nope_nope" })).body.error.code, "invalid_api_key");
  assert.equal((await call("GET", "/v1/contacts", { key: OTHER_KEY })).body.error.code, "revoked_api_key");
});

test("api: requires a sub-account of the key's agency", async () => {
  const { call } = setup();
  assert.equal((await call("GET", "/v1/contacts", { sub: null })).body.error.code, "missing_sub_account");
  assert.equal((await call("GET", "/v1/contacts", { sub: "X1" })).code, 404);
  assert.equal((await call("GET", "/v1/contacts", { sub: "S1" })).code, 200);
});

test("api: a key bound to one sub-account cannot reach another", async () => {
  const { call } = setup({ keySub: "S1" });
  assert.equal((await call("GET", "/v1/contacts", { sub: "S2" })).code, 403);
  assert.equal((await call("GET", "/v1/contacts", { sub: "S1" })).code, 200);
});

test("api: contacts create, list with pagination, get, patch and tenant isolation", async () => {
  const { db, call } = setup();
  const created = await call("POST", "/v1/contacts", { body: { first_name: "Ann", email: "ANN@x.com", tags: ["a", "a", "b"] } });
  assert.equal(created.code, 201);
  const c = created.body.data;
  assert.equal(c.email, "ann@x.com");
  assert.deepEqual(c.tags, ["a", "b"]);
  assert.equal(c.sub_account_id, "S1");
  assert.equal(c.agency_id, "A1");
  assert.equal(c.created_via, "api");

  const dup = await call("POST", "/v1/contacts", { body: { email: "ann@x.com" } });
  assert.equal(dup.code, 409);
  assert.equal(dup.body.error.existing_id, c.id);

  for (let i = 0; i < 3; i++) await call("POST", "/v1/contacts", { body: { first_name: `P${i}` } });
  db.store.set("Contact/other", { first_name: "Other", sub_account_id: "S2", agency_id: "A1" });

  const p1 = await call("GET", "/v1/contacts", { query: { limit: "2" } });
  assert.equal(p1.body.data.length, 2);
  assert.ok(p1.body.next_cursor);
  const p2 = await call("GET", "/v1/contacts", { query: { limit: "2", cursor: p1.body.next_cursor } });
  assert.equal(p2.body.data.length, 2);
  assert.equal(p2.body.next_cursor, null);
  const ids = [...p1.body.data, ...p2.body.data].map((x) => x.id);
  assert.ok(!ids.includes("other"));

  const byEmail = await call("GET", "/v1/contacts", { query: { email: "ANN@x.com" } });
  assert.equal(byEmail.body.data.length, 1);

  assert.equal((await call("GET", `/v1/contacts/${c.id}`)).body.data.first_name, "Ann");
  assert.equal((await call("GET", "/v1/contacts/other")).code, 404);

  const patched = await call("PATCH", `/v1/contacts/${c.id}`, { body: { last_name: "Lee", custom_fields: { plan: "pro" } } });
  assert.equal(patched.code, 200);
  assert.equal(patched.body.data.full_name, "Ann Lee");
  assert.equal(patched.body.data.sub_account_id, "S1");
  assert.equal((await call("PATCH", "/v1/contacts/other", { body: { last_name: "x" } })).code, 404);
  assert.equal((await call("PATCH", `/v1/contacts/${c.id}`, { body: { sub_account_id: "S2" } })).body.error.code, "unknown_fields");
});

test("api: contact validation", () => {
  assert.throws(() => cleanContactInput({}), /at least one/);
  assert.throws(() => cleanContactInput({ email: "bad" }), /valid address/);
  assert.throws(() => cleanContactInput({ first_name: "a", tags: "x" }), /tags/);
  assert.throws(() => cleanContactInput({ first_name: "a", custom_fields: { "bad key": 1 } }), /custom field key/);
  assert.deepEqual(cleanContactInput({ phone: "+1 (555) 123-4567" }), { phone: "+15551234567" });
});

test("api: opportunities resolve pipeline + stage and validate contact tenancy", async () => {
  const { db, call } = setup();
  db.store.set("Pipeline/p1", { name: "Sales", sub_account_id: "S1", is_default: true, stages: [{ id: "st2", name: "Won", order: 1 }, { id: "st1", name: "New", order: 0 }] });
  db.store.set("Pipeline/px", { name: "Other", sub_account_id: "S2", stages: [] });
  db.store.set("Contact/c1", { first_name: "Bo", last_name: "Ek", sub_account_id: "S1" });
  db.store.set("Contact/c2", { first_name: "Zed", sub_account_id: "S2" });

  const a = await call("POST", "/v1/opportunities", { body: { title: "Deal A", value: 500, contact_id: "c1" } });
  assert.equal(a.code, 201);
  assert.equal(a.body.data.pipeline_id, "p1");
  assert.equal(a.body.data.stage, "New");
  assert.equal(a.body.data.stage_id, "st1");
  assert.equal(a.body.data.contact_name, "Bo Ek");
  assert.ok(db.store.has(`Deal/${a.body.data.id}`));

  const byId = (await call("POST", "/v1/opportunities", { body: { title: "B", stage_id: "st2" } })).body.data;
  assert.equal(byId.stage, "Won");
  assert.equal(byId.stage_id, "st2");
  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", stage: "nope" } })).body.error.code, "invalid_stage");
  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", pipeline_id: "px" } })).code, 404);
  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", contact_id: "c2" } })).code, 404);
  assert.equal((await call("POST", "/v1/opportunities", { body: { value: 3 } })).body.error.code, "missing_title");
  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", value: -1 } })).body.error.code, "invalid_value");

  const list = await call("GET", "/v1/opportunities", { query: { pipeline_id: "p1" } });
  assert.equal(list.body.data.length, 2);

  // A stage given by name (any case) also stores the matched stage's id.
  const byName = (await call("POST", "/v1/opportunities", { body: { title: "C", stage: "won" } })).body.data;
  assert.equal(byName.stage, "Won");
  assert.equal(byName.stage_id, "st2");
});

test("api: appointments date range with start_time cursor", async () => {
  const { db, call } = setup();
  for (let d = 1; d <= 5; d++) {
    db.store.set(`Appointment/a${d}`, { sub_account_id: "S1", start_time: `2026-11-0${d}T10:00:00.000Z` });
  }
  db.store.set("Appointment/z", { sub_account_id: "S2", start_time: "2026-11-02T10:00:00.000Z" });
  const r = await call("GET", "/v1/appointments", { query: { from: "2026-11-02T00:00:00Z", to: "2026-11-05T00:00:00Z", limit: "2" } });
  assert.deepEqual(r.body.data.map((x) => x.id), ["a2", "a3"]);
  const r2 = await call("GET", "/v1/appointments", { query: { from: "2026-11-02T00:00:00Z", to: "2026-11-05T00:00:00Z", limit: "2", cursor: r.body.next_cursor } });
  assert.deepEqual(r2.body.data.map((x) => x.id), ["a4"]);
  assert.equal(r2.body.next_cursor, null);
  assert.equal((await call("GET", "/v1/appointments", { query: { from: "nope" } })).code, 400);
});

test("api: permissions, routing and rate limit", async () => {
  const ro = setup({ perms: ["contacts.read"] });
  assert.equal((await ro.call("GET", "/v1/contacts")).code, 200);
  assert.equal((await ro.call("POST", "/v1/contacts", { body: { first_name: "x" } })).body.error.code, "insufficient_scope");
  assert.equal((await ro.call("GET", "/v1/opportunities")).code, 403);
  assert.equal((await ro.call("GET", "/v1/nothing")).code, 404);
  assert.equal((await ro.call("DELETE", "/v1/contacts")).code, 405);
  assert.equal((await ro.call("GET", "/api/v1/contacts")).code, 200);
  assert.ok(hasPermission(["opportunities.*"], "opportunities", "write"));

  const rl = setup({ limit: 2 });
  assert.equal((await rl.call("GET", "/v1/contacts")).code, 200);
  assert.equal((await rl.call("GET", "/v1/contacts")).code, 200);
  const third = await rl.call("GET", "/v1/contacts");
  assert.equal(third.code, 429);
  assert.ok(third.headers["Retry-After"]);
  rl.clock.t += 60000;
  assert.equal((await rl.call("GET", "/v1/contacts")).code, 200);
});

test("api: stamps last_used_at and refuses suspended agencies / paused sub-accounts", async () => {
  const { db, call } = setup();
  await call("GET", "/v1/contacts");
  assert.ok(db.store.get("ApiKey/k1").last_used_at);
  assert.equal(db.store.get("ApiKey/k1").key_hash, hashKey(KEY));
  db.store.set("SubAccount/S1", { name: "S1", agency_id: "A1", lifecycle_status: "paused" });
  assert.equal((await call("GET", "/v1/contacts")).body.error.code, "sub_account_inactive");
  db.store.set("Agency/A1", { name: "A1", status: "suspended" });
  assert.equal((await call("GET", "/v1/contacts")).body.error.code, "agency_suspended");
});

test("api: keys stop working when the plan loses API access or the subscription is locked", async () => {
  let access = { state: "ok", features: { api_access: true } };
  const { call } = setup({ planAccess: async () => access });
  assert.equal((await call("GET", "/v1/contacts")).code, 200);
  access = { state: "ok", features: { api_access: false } }; // downgraded to Starter
  const r = await call("GET", "/v1/contacts");
  assert.equal(r.code, 403);
  assert.equal(r.body.error.code, "plan_no_api_access");
  access = { state: "restricted", features: { api_access: true } }; // unpaid / cancelled / paused
  assert.equal((await call("GET", "/v1/contacts")).body.error.code, "subscription_inactive");
});

// ---- opportunities & pipelines (v1 additions) ----

function seedTeam(db) {
  db.store.set("Users/u1", { full_name: "Uma One", status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"] });
  db.store.set("Users/u2", { full_name: "Out Sider", status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S2"] });
  db.store.set("Users/u3", { full_name: "Gone", status: "disabled", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"] });
  db.store.set("Users/boss", { display_name: "Boss", status: "active", role: "agency_owner", agency_id: "A1" });
  db.store.set("Users/xboss", { display_name: "Other Boss", status: "active", role: "agency_owner", agency_id: "A2" });
}

test("api: a sub-account with no pipeline gets the three default pipelines before its first opportunity", async () => {
  const { db, call } = setup();
  const r = await call("POST", "/v1/opportunities", { body: { title: "First" } });
  assert.equal(r.code, 201);
  for (const k of ["cold", "warm", "hot"]) assert.ok(db.store.has(`Pipeline/S1_${k}`), `S1_${k} created`);
  const cold = db.store.get("Pipeline/S1_cold");
  assert.equal(cold.is_default, true);
  assert.equal(cold.sub_account_id, "S1");
  assert.equal(cold.agency_id, "A1");
  assert.equal(r.body.data.pipeline_id, "S1_cold");
  assert.equal(r.body.data.stage_id, "cold_new_lead");
  assert.equal(r.body.data.stage, "New Lead");
  assert.equal(r.body.data.status, "open");
  assert.equal(r.body.data.source, "API");
  // No currency, country or time zone saved: the product default (INR), not USD (dealModel.currencyFor).
  assert.equal(r.body.data.currency, "INR");
  assert.ok(r.body.data.last_stage_change && r.body.data.last_status_change);
  // Never again once it has pipelines.
  await call("POST", "/v1/opportunities", { body: { title: "Second" } });
  assert.equal([...db.store.keys()].filter((k) => k.startsWith("Pipeline/")).length, 3);

  const list = await call("GET", "/v1/pipelines");
  assert.equal(list.code, 200);
  assert.deepEqual(list.body.data.map((p) => p.id), ["S1_cold", "S1_hot", "S1_warm"]);
  assert.deepEqual(list.body.data[0].stages.map((s) => s.id), ["cold_new_lead", "cold_contacted", "cold_proposal", "cold_closed"]);
  assert.equal((await call("GET", "/v1/pipelines", { sub: "S2" })).body.data.length, 0, "other sub-accounts see only their own");
});

test("api: create accepts owner (team members only), source, lost reason, probability and a contact by email / phone", async () => {
  const { db, call } = setup();
  seedTeam(db);
  db.store.set("SubAccount/S1", { name: "S1", agency_id: "A1", business_currency: "inr" });
  db.store.set("Pipeline/p1", { name: "Sales", sub_account_id: "S1", is_default: true, stages: [{ id: "st1", name: "New", order: 0 }, { id: "st2", name: "Won", order: 1 }] });
  db.store.set("Contact/c1", { first_name: "Bo", last_name: "Ek", email: "bo@x.com", phone: "+15551234567", company: "Ek AB", sub_account_id: "S1" });
  db.store.set("Contact/c2", { first_name: "Zed", email: "zed@x.com", sub_account_id: "S2" });

  const a = (await call("POST", "/v1/opportunities", { body: {
    title: "Big", value: "1200", owner_id: "u1", source: "Webinar", status: "LOST", lost_reason: "Price too high", probability: 30, contact_email: "BO@x.com",
  } })).body.data;
  assert.equal(a.owner_id, "u1");
  assert.equal(a.owner_name, "Uma One");
  assert.equal(a.source, "Webinar");
  assert.equal(a.status, "lost");
  assert.equal(a.lost_reason, "Price too high");
  assert.ok(a.lost_at);
  assert.equal(a.probability, 30);
  assert.equal(a.value, 1200);
  assert.equal(a.currency, "INR");
  assert.equal(a.contact_id, "c1");
  assert.equal(a.contact_company, "Ek AB");
  assert.equal(a.created_via, "api");
  assert.deepEqual(a.follower_ids, []);

  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", contact_phone: "+1 (555) 123-4567" } })).body.data.contact_id, "c1");
  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", owner_id: "boss" } })).body.data.owner_name, "Boss");
  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", status: "open", lost_reason: "x" } })).body.data.lost_reason, null, "only lost deals keep a reason");
  for (const owner of ["u2", "u3", "xboss", "nobody"]) {
    assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", owner_id: owner } })).body.error.code, "invalid_owner", owner);
  }
  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", contact_email: "zed@x.com" } })).body.error.code, "contact_not_found");
  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", contact_email: "nope" } })).body.error.code, "invalid_email");
  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", probability: 150 } })).body.error.code, "invalid_probability");
  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", status: "pending" } })).body.error.code, "invalid_status");
  assert.equal((await call("POST", "/v1/opportunities", { body: { title: "B", close_date: "soon" } })).body.error.code, "invalid_date");
});

test("api: get, patch and delete one opportunity (tenant-safe, through dealWriteFields)", async () => {
  const { db, call, clock } = setup();
  seedTeam(db);
  db.store.set("Pipeline/p1", { name: "Sales", sub_account_id: "S1", is_default: true, stages: [{ id: "st1", name: "New", order: 0 }, { id: "st2", name: "Proposal", order: 1 }] });
  db.store.set("Pipeline/p2", { name: "Renewals", sub_account_id: "S1", stages: [{ id: "r1", name: "Due", order: 0 }, { id: "r2", name: "Renewed", order: 1 }] });
  db.store.set("Pipeline/px", { name: "Other", sub_account_id: "S2", stages: [{ id: "x1", name: "X" }] });
  db.store.set("Deal/other", { title: "Theirs", sub_account_id: "S2", agency_id: "A1" });
  const d = (await call("POST", "/v1/opportunities", { body: { title: "Deal", value: 100 } })).body.data;
  const created = db.store.get(`Deal/${d.id}`);

  const got = await call("GET", `/v1/opportunities/${d.id}`);
  assert.equal(got.code, 200);
  assert.equal(got.body.data.title, "Deal");
  assert.equal((await call("GET", "/v1/opportunities/other")).code, 404);

  clock.t += 60000;
  const moved = await call("PATCH", `/v1/opportunities/${d.id}`, { body: { stage: "proposal", value: 250 } });
  assert.equal(moved.code, 200);
  assert.equal(moved.body.data.stage_id, "st2");
  assert.equal(moved.body.data.stage, "Proposal");
  assert.equal(moved.body.data.value, 250);
  assert.notEqual(db.store.get(`Deal/${d.id}`).last_stage_change, created.last_stage_change);
  assert.equal(db.store.get(`Deal/${d.id}`).sub_account_id, "S1");

  const won = (await call("PATCH", `/v1/opportunities/${d.id}`, { body: { status: "Won", owner_id: "u1" } })).body.data;
  assert.equal(won.status, "won");
  assert.ok(won.won_at);
  assert.equal(won.owner_name, "Uma One");

  // Moving to another pipeline without a stage lands in its first stage.
  const other = (await call("PATCH", `/v1/opportunities/${d.id}`, { body: { pipeline_id: "p2" } })).body.data;
  assert.equal(other.pipeline_id, "p2");
  assert.equal(other.stage_id, "r1");

  assert.equal((await call("PATCH", `/v1/opportunities/${d.id}`, { body: { stage_id: "st1" } })).body.error.code, "invalid_stage", "st1 is not in p2");
  assert.equal((await call("PATCH", `/v1/opportunities/${d.id}`, { body: { pipeline_id: "px" } })).code, 404);
  assert.equal((await call("PATCH", `/v1/opportunities/${d.id}`, { body: { sub_account_id: "S2" } })).body.error.code, "unknown_fields");
  assert.equal((await call("PATCH", `/v1/opportunities/${d.id}`, { body: {} })).body.error.code, "empty_patch");
  assert.equal((await call("PATCH", `/v1/opportunities/${d.id}`, { body: { owner_id: "u2" } })).body.error.code, "invalid_owner");
  assert.equal((await call("PATCH", "/v1/opportunities/other", { body: { title: "x" } })).code, 404);
  assert.equal(db.store.get("Deal/other").title, "Theirs");

  assert.equal((await call("DELETE", "/v1/opportunities/other")).code, 404);
  assert.ok(db.store.has("Deal/other"));
  const del = await call("DELETE", `/v1/opportunities/${d.id}`);
  assert.equal(del.code, 200);
  assert.equal(del.body.data.deleted, true);
  assert.ok(!db.store.has(`Deal/${d.id}`));
  assert.equal((await call("DELETE", "/v1/opportunities")).code, 405);
});

test("api: opportunities list filters, lowercased status and created-date range with cursor", async () => {
  const { db, call } = setup();
  const put = (id, extra) => db.store.set(`Deal/${id}`, { title: id, sub_account_id: "S1", pipeline_id: "p1", stage_id: "st1", status: "open", ...extra });
  put("d1", { created_at: "2026-11-01T10:00:00.000Z", owner_id: "u1", contact_id: "c1" });
  put("d2", { created_at: "2026-11-02T10:00:00.000Z", status: "won", stage_id: "st2" });
  put("d3", { created_at: "2026-11-03T10:00:00.000Z", owner_id: "u1" });
  put("d4", { created_at: "2026-11-04T10:00:00.000Z", owner_id: "u1", pipeline_id: "p2" });
  put("d5", { created_at: "2026-11-05T10:00:00.000Z", owner_id: "u1" });
  db.store.set("Deal/z", { title: "z", sub_account_id: "S2", owner_id: "u1", created_at: "2026-11-03T00:00:00.000Z" });
  const ids = (r) => r.body.data.map((x) => x.id);

  assert.deepEqual(ids(await call("GET", "/v1/opportunities", { query: { status: "WON" } })), ["d2"]);
  assert.deepEqual(ids(await call("GET", "/v1/opportunities", { query: { stage_id: "st2" } })), ["d2"]);
  assert.deepEqual(ids(await call("GET", "/v1/opportunities", { query: { owner_id: "u1", pipeline_id: "p1" } })), ["d1", "d3", "d5"]);
  assert.deepEqual(ids(await call("GET", "/v1/opportunities", { query: { contact_id: "c1" } })), ["d1"]);
  assert.equal((await call("GET", "/v1/opportunities", { query: { status: "maybe" } })).body.error.code, "invalid_status");
  assert.equal((await call("GET", "/v1/opportunities", { query: { created_after: "yesterday" } })).body.error.code, "invalid_date");

  const range = { created_after: "2026-11-02T00:00:00Z", created_before: "2026-11-05T00:00:00Z" };
  assert.deepEqual(ids(await call("GET", "/v1/opportunities", { query: range })), ["d2", "d3", "d4"]);
  const p1 = await call("GET", "/v1/opportunities", { query: { ...range, owner_id: "u1", limit: "1" } });
  assert.deepEqual(ids(p1), ["d3"]);
  const p2 = await call("GET", "/v1/opportunities", { query: { ...range, owner_id: "u1", limit: "1", cursor: p1.body.next_cursor } });
  assert.deepEqual(ids(p2), ["d4"]);
  assert.equal(p2.body.next_cursor, null);
  assert.equal((await call("GET", "/v1/opportunities", { query: { ...range, cursor: "z" } })).body.error.code, "invalid_cursor");
});

test("api: opportunity scopes - read-only keys cannot change or delete", async () => {
  const ro = setup({ perms: ["opportunities.read"] });
  ro.db.store.set("Deal/d1", { title: "x", sub_account_id: "S1" });
  assert.equal((await ro.call("GET", "/v1/opportunities/d1")).code, 200);
  assert.equal((await ro.call("GET", "/v1/pipelines")).code, 200);
  assert.equal((await ro.call("PATCH", "/v1/opportunities/d1", { body: { title: "y" } })).body.error.code, "insufficient_scope");
  assert.equal((await ro.call("DELETE", "/v1/opportunities/d1")).body.error.code, "insufficient_scope");
  assert.ok(ro.db.store.has("Deal/d1"));
});

test("api: audit log - writes are stamped with the key (Done By: the key, API Key); deletes are logged directly", async () => {
  const { db, call } = setup();
  const { freshStamp } = require("../src/audit/model");
  db.store.set("Pipeline/p1", { name: "Sales", sub_account_id: "S1", is_default: true, stages: [{ id: "st1", name: "New", order: 0 }] });
  const c = (await call("POST", "/v1/contacts", { body: { first_name: "Ann", email: "ann@x.com" } })).body.data;
  const stored = db.store.get(`Contact/${c.id}`);
  assert.deepEqual(freshStamp(null, stored), { by: "k1", source: "api", ref: "k1", name: "k" });
  assert.equal(c.updated_by_source, undefined, "the API answer does not carry the stamp");
  const before = db.store.get(`Contact/${c.id}`);
  await new Promise((r) => setTimeout(r, 2)); // a later stamp time
  await call("PATCH", `/v1/contacts/${c.id}`, { body: { last_name: "Lee" } });
  assert.equal(freshStamp(before, db.store.get(`Contact/${c.id}`)).source, "api");
  const d = (await call("POST", "/v1/opportunities", { body: { title: "Deal A", value: 5 } })).body.data;
  assert.equal(db.store.get(`Deal/${d.id}`).updated_by_source, "api");
  await call("DELETE", `/v1/opportunities/${d.id}`);
  const del = [...db.store.entries()].find(([k, v]) => k.startsWith("AuditLog/") && v.action === "opportunity.deleted")[1];
  assert.deepEqual([del.module, del.document_id, del.document_name, del.actor.type, del.actor.name, del.actor.label, del.sub_account_id, del.agency_id], ["opportunities", d.id, "Deal A", "api_key", "k", "API Key", "S1", "A1"]);
});
