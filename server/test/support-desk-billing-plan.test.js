/**
 * Support plan follows billing (src/support/desk/model.js supportPlanFromBilling, service.js entitlementForAgency):
 *   - an agency's support plan (Free / Gold / Platinum) comes from its subscription plan (billing_accounts, scope agency)
 *     through the Support Desk > Settings mapping (default Starter / Unlimited -> Gold, Agency Pro -> Platinum);
 *   - "past due since" comes from billing: support continues for the grace days (14), then Free (the "cases are paused"
 *     screen); paying clears it;
 *   - the platform admin's override still wins; agencies without a subscription keep the admin's plan / the default.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import * as M from "../src/support/desk/model.js";

const DAY = 86400000;
let db;
let app;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], supportEmail: { send: async () => ({ id: "m" }) }, supportDeskSecret: "x" } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (uid, body) => app.inject({ method: "POST", url: "/v1/callables/support", headers: auth(uid), payload: body });
const ok = async (uid, body) => {
  const r = await call(uid, body);
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
};
const billing = (status, planId, doc = {}) => db.pool.query(
  `INSERT INTO billing_accounts (id, scope, owner_id, agency_id, status, plan_kind, plan_id, doc) VALUES ('acct_A1', 'agency', 'A1', 'A1', $1, 'platform', $2, $3)
   ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, plan_id = EXCLUDED.plan_id, doc = EXCLUDED.doc`,
  [status, planId, JSON.stringify(doc)],
);
const mine = async () => (await ok("staff", { action: "entitlement", accountId: "S1" })).entitlement;
const rowOf = async () => (await ok("platform", { action: "desk_entitlements", search: "A1" })).items.find((i) => i.agency_id === "A1");

describe("the rule", () => {
  const s = M.defaultSettings();
  const now = Date.parse("2026-12-20T00:00:00Z");
  test("plan mapping, ended subscriptions, past due from billing, override wins, no subscription = admin's plan", () => {
    assert.equal(M.resolveEntitlement(null, s, now, { status: "active", plan_id: "starter" }).tier, "gold");
    assert.equal(M.resolveEntitlement(null, s, now, { status: "trialing", plan_id: "agency_pro" }).tier, "platinum");
    assert.equal(M.resolveEntitlement(null, s, now, { status: "active", plan_id: "something_new" }).tier, s.default_tier);
    assert.equal(M.resolveEntitlement({ plan: "platinum" }, s, now, { status: "canceled", plan_id: "agency_pro" }).tier, "free");
    const grace = M.resolveEntitlement(null, s, now, { status: "past_due", plan_id: "agency_pro", past_due_since: now - 3 * DAY });
    assert.deepEqual([grace.tier, grace.status, grace.plan_source], ["platinum", "grace", "billing"]);
    assert.equal(grace.grace_until, new Date(now + 11 * DAY).toISOString());
    const lapsed = M.resolveEntitlement(null, s, now, { status: "past_due", plan_id: "agency_pro", past_due_since: now - 15 * DAY });
    assert.deepEqual([lapsed.tier, lapsed.status, lapsed.capabilities.open_case], ["free", "downgraded", false]);
    assert.equal(M.resolveEntitlement({ plan: "gold", override_tier: "platinum" }, s, now, { status: "past_due", plan_id: "starter", past_due_since: now - 40 * DAY }).tier, "platinum", "override wins");
    assert.equal(M.resolveEntitlement({ plan: "platinum" }, s, now, { status: "incomplete", plan_id: null }).tier, "platinum", "never subscribed: the admin's plan");
    assert.equal(M.resolveEntitlement({ plan: "platinum" }, s, now, null).plan_source, "manual");
    assert.throws(() => M.cleanSettings({ billing_plans: { starter: "diamond" } }), /Starter plan/);
    assert.equal(M.cleanSettings({ billing_plans: { starter: "free" } }).billing_plans.starter, "free");
  });
});

describe("live: billing drives the agency's support plan", () => {
  test("Agency Pro -> Platinum, no date typed by anybody", async () => {
    await billing("active", "agency_pro");
    const e = await mine();
    assert.deepEqual([e.tier, e.status, e.plan_source], ["platinum", "active", "billing"]);
    const row = await rowOf();
    assert.deepEqual([row.tier, row.plan_source, row.billing_plan], ["platinum", "billing", "agency_pro"]);
  });

  test("past due 3 days: grace with its end date; 20 days: Free, new cases refused with the overdue wording", async () => {
    await billing("past_due", "agency_pro", { past_due_since: Date.now() - 3 * DAY });
    const g = await mine();
    assert.deepEqual([g.tier, g.status], ["platinum", "grace"]);
    assert.ok(g.grace_until);
    assert.equal((await rowOf()).past_due_since.slice(0, 10), new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10), "past due since, from billing");

    await billing("past_due", "agency_pro", { past_due_since: Date.now() - 20 * DAY });
    const d = await mine();
    assert.deepEqual([d.tier, d.status, d.capabilities.open_case], ["free", "downgraded", false]);
    const r = await call("staff", { action: "create", topic: "bug", subject: "Broken", message: "It broke.", accountId: "S1" });
    assert.equal(r.statusCode, 412, r.body); // failed-precondition
    assert.match(r.body, /payment is overdue/);

    await billing("active", "agency_pro", { past_due_since: null });
    assert.equal((await mine()).tier, "platinum", "paid: back at once");
  });

  test("the platform admin's override still wins; the plan mapping is a setting", async () => {
    await billing("past_due", "starter", { past_due_since: Date.now() - 20 * DAY });
    await ok("platform", { action: "desk_entitlement_save", agencyId: "A1", entitlement: { plan: "gold", override_tier: "gold" } });
    assert.deepEqual([(await mine()).tier, (await mine()).status], ["gold", "active"]);
    await ok("platform", { action: "desk_entitlement_save", agencyId: "A1", entitlement: { plan: "gold", override_tier: null } });
    assert.equal((await mine()).tier, "free");

    await billing("active", "starter");
    assert.equal((await mine()).tier, "gold");
    const { settings } = await ok("platform", { action: "desk_settings" });
    await ok("platform", { action: "desk_settings_save", settings: { ...settings, billing_plans: { ...settings.billing_plans, starter: "platinum" } } });
    assert.equal((await mine()).tier, "platinum");
  });
});
