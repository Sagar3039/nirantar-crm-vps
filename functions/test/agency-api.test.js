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
