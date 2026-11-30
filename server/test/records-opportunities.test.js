/**
 * POST /v1/accounts/:a/deals/stage-history (src/records/opportunityHistory.js): the Forecast tab's stage history of
 * many deals at once, only opportunity entries, only deals the caller may read ("only assigned data").
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";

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

const call = (method, url, uid = "agencyOwner", body) => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const entry = (id, dealId, type = "opportunity", extra = {}) => db.pool.query(
  "INSERT INTO activities (id, sub_account_id, type, direction, status, title, data, created_at) VALUES ($1, 'S1', $2, 'internal', 'completed', 'Moved', $3, now())",
  [id, type, { deal_id: dealId, from_stage_id: "a", to_stage_id: "b", ...extra }],
);

test("stage history: opportunity entries of the named deals, newest last; restricted staff see only their deals", async () => {
  await ok("GET", "/v1/accounts/S1/pipelines");
  const d1 = (await ok("POST", "/v1/accounts/S1/deals", { title: "One", owner_id: "agencyOwner" }, "agencyOwner", 201)).deal;
  const d2 = (await ok("POST", "/v1/accounts/S1/deals", { title: "Two", owner_id: "restricted" }, "agencyOwner", 201)).deal;
  await entry("histAct0000000000001", d1.id);
  await entry("histAct0000000000002", d2.id);
  await entry("histAct0000000000003", d1.id, "note");
  const all = (await ok("POST", "/v1/accounts/S1/deals/stage-history", { deal_ids: [d1.id, d2.id, "bad id!"] })).activities;
  const mine = all.filter((a) => a.id.startsWith("histAct"));
  assert.deepEqual(mine.map((a) => a.id).sort(), ["histAct0000000000001", "histAct0000000000002"]);
  assert.equal(mine[0].from_stage_id, "a");
  const restricted = (await ok("POST", "/v1/accounts/S1/deals/stage-history", { deal_ids: [d1.id, d2.id] }, "restricted")).activities.filter((a) => a.id.startsWith("histAct"));
  assert.deepEqual(restricted.map((a) => a.deal_id), [d2.id]);
  assert.deepEqual((await ok("POST", "/v1/accounts/S1/deals/stage-history", { deal_ids: [] })).activities, []);
  assert.equal((await call("POST", "/v1/accounts/S1/deals/stage-history", "agencyOwner", { deal_ids: "x" })).statusCode, 400);
  assert.equal((await call("POST", "/v1/accounts/S1/deals/stage-history", "agencyOwner", { deal_ids: Array.from({ length: 301 }, (_, i) => `d${i}`) })).statusCode, 400);
  assert.equal((await call("POST", "/v1/accounts/S1/deals/stage-history", "outsider", { deal_ids: [d1.id] })).statusCode, 403);
  assert.equal((await ok("POST", "/v1/accounts/S2/deals/stage-history", { deal_ids: [d1.id] }, "otherOwner")).activities.length, 0);
});
