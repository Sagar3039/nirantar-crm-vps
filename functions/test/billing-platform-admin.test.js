// Platform-admin callables wired to billing: updateAgency / deleteAgency (agencies.js, B9) and the billing callable's
// admin_adjust / admin_adjustments / admin_reprice (api.js, B6 / B13): who may call them, what they change, the audit log.
// Mock payment provider (BILLING_PROVIDER unset), in-memory Firestore. No network.
// Run with: cd functions && node --test test/billing-platform-admin.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

delete process.env.BILLING_PROVIDER;
delete process.env.GCLOUD_PROJECT;

const db = makeDb();
const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };
stubMod("src/lib/admin", { admin: { auth: () => ({ deleteUser: async () => {} }), storage: () => ({ bucket: () => ({}) }) }, db });
stubMod("src/lib/rateLimit", { enforceRateLimit: async () => {} });

const { billing } = require("../src/billing/api");
const { updateAgency, deleteAgency } = require("../src/agencies");
const { billingService } = require("../src/billing/hooks");

const as = (uid) => ({ auth: { uid, token: {} } });
const call = (fn, uid, data) => fn.run({ ...as(uid), data });
const put = (k, v) => db.store.set(k, JSON.parse(JSON.stringify(v)));
const audits = (action) => [...db.store.entries()].filter(([k, v]) => k.startsWith("AuditLog/") && v.action === action).map(([, v]) => v);
const GOOD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };

test.before(async () => {
  put("Agency/A", { name: "Agency A", owner_email: "o@a.com", status: "active" });
  put("Agency/Z", { name: "Agency Z", owner_email: "o@z.com", status: "active" });
  put("Users/pa", { role: "platform_admin", status: "active", email: "admin@platform.com" });
  put("Users/ownerA", { role: "agency_owner", status: "active", agency_id: "A", email: "o@a.com" });
  const svc = billingService();
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  await svc.addPaymentMethod("agency_Z", GOOD);
  await svc.subscribe("agency_Z", { planId: "starter", interval: "monthly" });
});

test("updateAgency: suspending pauses the agency's billing, reactivating restarts it; only the platform admin can", async () => {
  await assert.rejects(call(updateAgency, "ownerA", { agencyId: "A", status: "active" }), (e) => e.code === "permission-denied");
  const r = await call(updateAgency, "pa", { agencyId: "A", status: "suspended", reason: "Terms violation" });
  assert.deepEqual([r.status, r.billing.changed], ["suspended", true]);
  let acc = db.store.get("BillingAccount/agency_A");
  assert.deepEqual([acc.platform_suspended, acc.platform_suspended_by, acc.platform_suspension_reason], [true, "pa", "Terms violation"]);
  assert.match(audits("agency.suspended")[0].summary, /billing paused/);
  // The suspended owner cannot subscribe their way out.
  await assert.rejects(call(billing, "ownerA", { action: "subscribe", planId: "unlimited", interval: "monthly" }), (e) => e.code === "permission-denied");
  const back = await call(updateAgency, "pa", { agencyId: "A", status: "active" });
  assert.equal(back.billing.changed, true);
  acc = db.store.get("BillingAccount/agency_A");
  assert.equal(acc.platform_suspended, false);
  assert.ok(acc.resumed_at);
  assert.equal((await call(updateAgency, "pa", { agencyId: "A", status: "active" })).billing.changed, false, "idempotent");
});

test("admin_adjust: platform admins only, reason required, ledger + audit log with the admin, idempotent by request id", async () => {
  await assert.rejects(call(billing, "ownerA", { action: "admin_adjust", kind: "wallet", amount_minor: 1000, reason: "self-service", request_id: "req-owner-1" }), (e) => e.code === "permission-denied");
  await assert.rejects(call(billing, "pa", { action: "admin_adjust", agencyId: "A", kind: "wallet", amount_minor: 1000, reason: "", request_id: "req-pa-0001" }), (e) => e.code === "invalid-argument");
  const req = { action: "admin_adjust", agencyId: "A", kind: "wallet", amount_minor: 1000, reason: "Goodwill for the outage", request_id: "req-pa-0002" };
  const a = await call(billing, "pa", req);
  assert.deepEqual([a.ok, a.duplicate, a.adjustment.admin_uid, a.adjustment.balance_after_minor, a.account.wallet.balance_micros], [true, false, "pa", 1000, 1000 * 10000]);
  const b = await call(billing, "pa", req);
  assert.equal(b.duplicate, true);
  assert.equal(db.store.get("BillingAccount/agency_A").wallet.balance_micros, 1000 * 10000, "applied once");
  const logged = audits("billing.adjustment");
  assert.equal(logged.length, 1, "audited once");
  assert.equal(logged[0].agency_id, "A");
  assert.match(logged[0].summary, /added \$10 wallet balance: Goodwill for the outage/);
  assert.equal(logged[0].metadata.adjustment_id, a.adjustment.id);
  const list = await call(billing, "pa", { action: "admin_adjustments", agencyId: "A" });
  assert.equal(list.adjustments.length, 1);
  await assert.rejects(call(billing, "ownerA", { action: "admin_adjustments" }), (e) => e.code === "permission-denied");
});

test("admin_reprice: platform admins only, with a reason, audited", async () => {
  await assert.rejects(call(billing, "ownerA", { action: "admin_reprice", reason: "cheaper please" }), (e) => e.code === "permission-denied");
  await assert.rejects(call(billing, "pa", { action: "admin_reprice", agencyId: "A" }), (e) => e.code === "invalid-argument");
  const r = await call(billing, "pa", { action: "admin_reprice", agencyId: "A", reason: "Move to the current price list" });
  assert.equal(r.after.price_minor, 9700);
  assert.equal(audits("billing.repriced").length, 1);
});

test("deleteAgency: the subscription is cancelled and saved cards removed before the agency goes; audited", async () => {
  await assert.rejects(call(deleteAgency, "ownerA", { agencyId: "Z" }), (e) => e.code === "permission-denied");
  const r = await call(deleteAgency, "pa", { agencyId: "Z" });
  assert.deepEqual([r.success, r.billing.closed, r.billing.payment_methods_removed], [true, true, 1]);
  assert.equal(db.store.has("Agency/Z"), false);
  const acc = db.store.get("BillingAccount/agency_Z");
  assert.deepEqual([acc.status, acc.cancel_reason, acc.default_payment_method_id], ["canceled", "agency_deleted", null]);
  assert.equal([...db.store.entries()].filter(([k, v]) => k.startsWith("BillingPaymentMethod/") && v.account_key === "agency_Z").length, 0);
  const [log] = audits("agency.deleted");
  assert.equal(log.metadata.subscription_cancelled, true);
  const t = await billingService().tick(Date.now() + 400 * 86400000);
  assert.equal(t.results.filter((x) => x.key === "agency_Z").length, 0, "never renewed again");
});
