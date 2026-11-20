// Agency / subscription lifecycle and SaaS billing correctness:
//   B9    suspension pauses billing, deletion cancels it, resuming restarts the clock at now, disputes
//   B13   per-subscriber price snapshot (platform and SaaS), deliberate repricing only
//   B16   atomic, idempotent SaaS client sign-up
//   P3-6  add-ons prorated on monthly <-> yearly switches, credit never applied twice
//   B6    platform admin wallet / credit adjustments (service level; the callable is in billing-platform-admin.test.js)
//   P7-5  undoing a sub-account deletion re-checks the plan limit
//   P7-6  founding-member claims, add-ons billed in the free year, the free year survives a plan change
// memoryDb has real transaction semantics, so the races here are real races.
// Run with: cd functions && node --test test/billing-lifecycle-saas.test.js
const test = require("node:test");
const assert = require("node:assert");
const core = require("../src/billing/core");
const { mock } = require("../src/billing/provider");
const { createBillingService } = require("../src/billing/service");
const { createLifecycle } = require("../src/billing/lifecycle");
const { fromLegacy } = require("../src/billing/providers/legacy");
const { createRazorpayClient } = require("../src/billing/providers/razorpayClient");
const { createRazorpayProvider } = require("../src/billing/providers/razorpay");
const { handleRazorpayWebhook } = require("../src/billing/razorpayWebhook");
const { makeDb } = require("./helpers/memoryDb");
const { fakeRazorpay } = require("./helpers/fakeRazorpay");

const T0 = Date.UTC(2026, 10, 1);
const quiet = { error: () => {}, warn: () => {}, log: () => {} };
const GOOD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };
const DECLINED_ON_CHARGE = { ...GOOD, number: "4000000000000341" };
const INR_PRICES = {
  INR: {
    starter: { month: 800000, year: 8000000 }, unlimited: { month: 1200000, year: 12000000 }, agency_pro: { month: 1400000, year: 14000000 },
    addons: { workflow_premium: { month: 50000 }, conversation_ai: 300000 }, pause: { month: 150000 },
    wallet: { topup_min: 50000, topup_max: 1500000 },
  },
};
const realError = console.error;
test.before(() => { console.error = () => {}; });
test.after(() => { console.error = realError; });

function setupMock({ legacyOver = {}, seed = {} } = {}) {
  const clock = { t: T0 };
  const charges = [];
  const detached = [];
  const legacy = {
    ...mock,
    charge: async (a) => { charges.push(a); return mock.charge(a); },
    detachCard: async (id) => { detached.push(id); return { ok: true }; },
    ...legacyOver,
  };
  const provider = fromLegacy(legacy, { name: "mock" });
  const db = makeDb({
    "Agency/A": { name: "Agency A", owner_email: "o@a.com" }, "SubAccount/s1": { name: "Client One", agency_id: "A", email: "c@one.com" },
    ...seed,
  });
  const lifecycle = createLifecycle({ db, clock: () => clock.t, deleteAuthUser: async () => {} });
  const svc = createBillingService({ db, provider, clock: () => clock.t, lifecycle });
  return { clock, db, svc, charges, detached, provider, lifecycle };
}

function setupRp() {
  const clock = { t: T0 };
  const rp = fakeRazorpay({ now: () => clock.t });
  const client = createRazorpayClient({ keyId: rp.keyId, keySecret: rp.keySecret, fetchImpl: rp.fetch, sleep: async () => {} });
  const provider = createRazorpayProvider({ keyId: rp.keyId, keySecret: rp.keySecret, webhookSecret: rp.webhookSecret, client, clock: () => clock.t });
  const db = makeDb({ "Agency/A": { name: "Agency A", owner_email: "o@a.com" }, "BillingConfig/prices": INR_PRICES });
  const svc = createBillingService({ db, provider, clock: () => clock.t });
  const hook = (body, opts) => {
    const { rawBody, headers } = rp.signed(body, opts);
    return handleRazorpayWebhook({ rawBody, headers, provider, svc, db, clock: () => clock.t, logger: quiet });
  };
  return { clock, rp, provider, db, svc, hook };
}
async function addMandate(ctx, key = "agency_A") {
  const { checkout } = await ctx.svc.startPaymentMethodSetup(key, { method: "card" });
  return ctx.svc.completePaymentMethodSetup(key, ctx.rp.payCheckout(checkout.order_id));
}
const invoices = (svc, key = "agency_A") => svc.listInvoices(key);
const docs = (db, prefix) => [...db.store.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => ({ id: k.slice(prefix.length), ...v }));
const events = (db, type) => docs(db, "BillingEvent/").filter((e) => e.type === type);
const put = (db, path, patch) => db.store.set(path, { ...db.store.get(path), ...patch });

async function activeStarter(ctx) {
  await ctx.svc.addPaymentMethod("agency_A", GOOD);
  await ctx.svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  return ctx.svc.getAccount("agency_A");
}

// ------------------------------------------------------------------- B9 ----
test("B9: a platform suspension pauses renewals and dunning; reactivating restarts the period at now, no catch-up", async () => {
  const ctx = setupMock();
  const { svc, clock, charges, db } = ctx;
  const acc = await activeStarter(ctx);
  const leftAtSuspension = 10 * core.DAY;
  clock.t = acc.current_period_end - leftAtSuspension;
  db.store.set("Agency/A", { ...db.store.get("Agency/A"), status: "suspended" });
  await svc.setPlatformSuspension("A", true, { by: "pa", reason: "abuse" });
  clock.t += 40 * core.DAY; // more than a month suspended: the period ended meanwhile
  const t = await svc.tick(clock.t);
  assert.equal(t.results.length, 0, "no renewal while suspended");
  assert.equal(charges.length, 1, "only the original subscription charge");
  assert.equal(await svc.renew("agency_A", clock.t).then((r) => r.skipped), "suspended");
  await assert.rejects(svc.subscribe("agency_A", { planId: "unlimited", interval: "monthly" }), (e) => e.code === "permission-denied");
  await assert.rejects(svc.setAddon("agency_A", "workflow_premium", true), (e) => e.code === "permission-denied");

  db.store.set("Agency/A", { ...db.store.get("Agency/A"), status: "active" });
  const r = await svc.setPlatformSuspension("A", false, { by: "pa" });
  assert.equal(r.changed, true);
  const after = await svc.getAccount("agency_A");
  assert.equal(after.current_period_end, clock.t + leftAtSuspension, "the paid time left at the suspension is kept, counted from now");
  assert.equal(after.platform_suspended, false);
  await svc.tick(clock.t + core.DAY);
  assert.equal(charges.length, 1, "nothing charged for the months suspended");
  await svc.tick(after.current_period_end);
  assert.equal(charges.length, 2, "the next renewal comes when the kept time runs out");
  assert.equal(events(db, "agency.billing_paused").length, 1);
  assert.equal(events(db, "agency.billing_resumed").length, 1);
});

test("B9: a debit that fails while the agency is suspended does not start dunning", async () => {
  const ctx = setupRp();
  const { svc, rp, clock, db } = ctx;
  await addMandate(ctx);
  await svc.startTrial("agency_A", { planId: "starter" });
  clock.t += 15 * core.DAY;
  await svc.renew("agency_A", clock.t); // debit pending
  await svc.setPlatformSuspension("A", true, { by: "pa" });
  const [inv] = await invoices(svc);
  await ctx.hook(rp.settle(inv.provider_charge_id, "failed"));
  const acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.status, acc.attempt_count || 0], ["trialing", 0]);
  assert.ok(db);
});

test("B9: deleting an agency cancels its subscription, voids unpaid invoices and cancels its saved cards at the provider", async () => {
  const ctx = setupMock();
  const { svc, db, detached, clock } = ctx;
  await activeStarter(ctx);
  await svc.addPaymentMethod("agency_A", { ...GOOD, number: "5555555555554444" });
  await svc.setAutoRecharge("agency_A", { enabled: true, threshold_cents: 1000, amount_cents: 2500 });
  db.store.set("BillingInvoice/open_1", { account_key: "agency_A", agency_id: "A", type: "subscription", status: "open", total_minor: 9700, on_failed: "dunning", created_at: new Date(T0).toISOString() });
  const out = await svc.closeAgencyBilling("A", { by: "pa" });
  assert.deepEqual([out.closed, out.payment_methods_removed, out.payment_methods_failed, out.invoices_voided], [true, 2, 0, 1]);
  assert.equal(detached.length, 2, "both cards cancelled at the provider");
  const acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.status, acc.cancel_reason, acc.canceled_by, acc.default_payment_method_id, acc.wallet.auto_recharge.enabled], ["canceled", "agency_deleted", "platform", null, false]);
  assert.equal(docs(db, "BillingPaymentMethod/").length, 0);
  assert.equal(db.store.get("BillingInvoice/open_1").status, "void");
  clock.t += 60 * core.DAY;
  assert.equal((await svc.tick(clock.t)).results.length, 0, "never renews again");
});

test("B9: a card the provider refuses to cancel is kept marked, and reported; the deletion still goes ahead", async () => {
  const ctx = setupMock({ legacyOver: { detachCard: async () => { throw new Error("provider down"); } } });
  const { svc, db } = ctx;
  await activeStarter(ctx);
  const out = await svc.closeAgencyBilling("A", { by: "pa" });
  assert.deepEqual([out.payment_methods_removed, out.payment_methods_failed], [0, 1]);
  const [pm] = docs(db, "BillingPaymentMethod/");
  assert.deepEqual([pm.detach_failed, pm.status, pm.is_default], [true, "inactive", false]);
  assert.equal(events(db, "billing.payment_method_detach_failed").length, 1);
});

test("B9: a dispute suspension blocks subscribe / start_trial until the platform resumes; a second dispute keeps the first status", async () => {
  const ctx = setupMock();
  const { svc, clock } = ctx;
  const acc = await activeStarter(ctx);
  await svc.recordChargeback("agency_A", { chargeId: "ch_1", amountCents: 9700, reason: "fraudulent", disputeId: "dp_1" });
  clock.t += core.DAY;
  await svc.recordChargeback("agency_A", { chargeId: "ch_2", amountCents: 9700, reason: "duplicate", disputeId: "dp_2" });
  let cur = await svc.getAccount("agency_A");
  assert.deepEqual([cur.status, cur.previous_status, cur.suspended_at, cur.dispute_count], ["suspended", "active", T0, 2], "the second dispute keeps the first suspension's status and time");
  await assert.rejects(svc.subscribe("agency_A", { planId: "starter", interval: "monthly" }), (e) => e.code === "permission-denied" && /dispute/.test(e.message));
  await assert.rejects(svc.startTrial("agency_A", { planId: "starter" }), (e) => e.code === "permission-denied");
  await assert.rejects(svc.resumeSubscription("agency_A", {}), (e) => e.code === "permission-denied");
  clock.t = acc.current_period_end + 20 * core.DAY; // the period ended while suspended
  await svc.resumeSubscription("agency_A", { admin: true });
  cur = await svc.getAccount("agency_A");
  assert.equal(cur.status, "active");
  assert.equal(cur.current_period_end, clock.t + (acc.current_period_end - T0), "the time left when suspended is kept from now");
  // A redelivered dispute is still a no-op after the resume.
  const dup = await svc.recordChargeback("agency_A", { chargeId: "ch_1", disputeId: "dp_1" });
  assert.equal(dup.duplicate, true);
  assert.equal((await svc.getAccount("agency_A")).status, "active");
});

test("B9: a renewal that was already due when the agency was suspended starts its new period at the resume, not before", async () => {
  const ctx = setupMock();
  const { svc, clock, charges } = ctx;
  const acc = await activeStarter(ctx);
  clock.t = acc.current_period_end + core.DAY; // due, not renewed yet
  await svc.setPlatformSuspension("A", true);
  clock.t += 10 * core.DAY;
  await svc.setPlatformSuspension("A", false);
  const r = await svc.renew("agency_A", clock.t);
  assert.equal(r.result, "paid");
  const cur = await svc.getAccount("agency_A");
  assert.equal(cur.current_period_start, clock.t);
  assert.equal(cur.current_period_end, core.addPeriod(clock.t, "monthly"));
  assert.equal(charges.length, 2);
});

// ------------------------------------------------------------------ B13 ----
test("B13: a subscriber keeps the price they subscribed at; changing the owner's prices needs a deliberate repricing", async () => {
  const ctx = setupRp();
  const { svc, rp, clock, db } = ctx;
  await addMandate(ctx);
  const s = await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  await svc.completeInvoicePayment("agency_A", rp.payCheckout(s.checkout.order_id));
  let acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.price_snapshot.amount_minor, acc.price_snapshot.currency, acc.price_minor], [800000, "inr", 800000]);
  assert.match(acc.plan_version, /^inr-/);
  const v1 = acc.plan_version;
  // The owner raises Starter to INR 9,000.
  db.store.set("BillingConfig/prices", { INR: { ...INR_PRICES.INR, starter: { month: 900000, year: 9000000 }, version: 2 } });
  clock.t = acc.current_period_end + 1000;
  await svc.renew("agency_A", clock.t);
  const rn = (await invoices(svc)).find((i) => i.type === "subscription" && i.on_paid?.kind === "renewal");
  assert.equal(rn.total_minor, 800000, "renewed at the subscriber's own price");
  await ctx.hook(rp.settle(rn.provider_charge_id, "captured"));
  // A new subscriber pays the new price.
  db.store.set("Agency/B", { name: "Agency B", owner_email: "o@b.com" });
  assert.equal((await svc.previewPlanChange("agency_B", { planId: "starter", interval: "monthly" })).net_cents, 900000);
  // The deliberate migration.
  const re = await svc.repriceSubscription("agency_A", { by: "pa", reason: "2027 price list" });
  assert.deepEqual([re.before.price_minor, re.after.price_minor, re.after.plan_version], [800000, 900000, "inr-v2"]);
  acc = await svc.getAccount("agency_A");
  assert.notEqual(acc.plan_version, v1);
  assert.equal((await svc.summaryOf(acc)).price_cents, 900000);
});

test("B13: subscribers from before snapshots are snapshotted at today's price by the tick; SaaS price edits make a new plan version", async () => {
  const ctx = setupMock();
  const { svc, db, clock } = ctx;
  db.store.set("BillingAccount/agency_A", {
    scope: "agency", owner_id: "A", agency_id: "A", currency: "usd", plan_kind: "platform", plan_id: "unlimited", interval: "yearly", status: "active",
    current_period_start: T0 - core.DAY, current_period_end: T0 + 300 * core.DAY, addons: {}, credit_cents: 0, wallet: { balance_micros: 0 },
  });
  await svc.tick(clock.t);
  const acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.price_snapshot.amount_minor, acc.price_snapshot.interval, acc.plan_version], [297000, "yearly", "usd-code-2026-11"]);

  // SaaS: the client keeps its price when the agency edits the plan.
  await svc.addPaymentMethod("agency_A", GOOD);
  put(db, "BillingAccount/agency_A", { plan_id: "agency_pro", price_snapshot: null, stripe_connect: { connected: true, account_id: "acct_1" } });
  const plan = await svc.saveSaasPlan("A", { name: "Gold", price_monthly_cents: 5000 });
  assert.equal(plan.version, 1);
  const c = await svc.createSaasClient("A", { planId: plan.id, interval: "monthly", client: { name: "Shop", email: "shop@x.com" }, card: GOOD, requestId: "req-gold-1" });
  const edited = await svc.saveSaasPlan("A", { name: "Gold", price_monthly_cents: 7000 }, plan.id);
  assert.equal(edited.version, 2);
  assert.equal((await svc.saveSaasPlan("A", { name: "Gold+", price_monthly_cents: 7000 }, plan.id)).version, 2, "a rename is not a new price version");
  const client = await svc.getAccount(`sub_${c.sub_account_id}`);
  assert.deepEqual([client.price_minor, client.plan_version], [5000, 1]);
  clock.t = client.current_period_end + 1000;
  await svc.renew(`sub_${c.sub_account_id}`, clock.t);
  const rn = (await invoices(svc, `sub_${c.sub_account_id}`)).find((i) => i.on_paid?.kind === "renewal");
  assert.equal(rn.total_minor, 5000, "renewed at the client's own price");
});

// ------------------------------------------------------------------ B16 ----
async function saasAgency(ctx) {
  await ctx.svc.addPaymentMethod("agency_A", GOOD);
  await ctx.svc.subscribe("agency_A", { planId: "agency_pro", interval: "monthly" });
  put(ctx.db, "BillingAccount/agency_A", { stripe_connect: { connected: true, account_id: "acct_1" } });
  return ctx.svc.saveSaasPlan("A", { name: "Gold", price_monthly_cents: 5000, setup_fee_cents: 1000 });
}
const subAccounts = (db) => docs(db, "SubAccount/").filter((s) => s.agency_id === "A" && s.created_via === "saas");

test("B16: a declined first payment leaves nothing half-created; retrying the same request creates exactly one client", async () => {
  const ctx = setupMock();
  const { svc, db } = ctx;
  const plan = await saasAgency(ctx);
  const req = { planId: plan.id, interval: "monthly", client: { name: "Shop", email: "Shop@X.com" }, requestId: "req-shop-0001" };
  await assert.rejects(svc.createSaasClient("A", { ...req, card: DECLINED_ON_CHARGE }), /declined/);
  assert.equal(subAccounts(db).length, 0, "no sub-account without a payment");
  assert.equal(docs(db, "BillingAccount/sub_").length, 0, "no billing account left behind");
  assert.equal(docs(db, "BillingPaymentMethod/").filter((p) => p.account_key.startsWith("sub_")).length, 0, "the declined card is removed");
  const [signup] = docs(db, "SaasSignup/");
  assert.equal(signup.status, "failed");

  const ok = await svc.createSaasClient("A", { ...req, card: GOOD });
  assert.equal(ok.ok, true);
  assert.equal(ok.sub_account_id, signup.sub_account_id, "the reserved id is reused");
  const again = await svc.createSaasClient("A", { ...req, card: GOOD });
  assert.deepEqual([again.duplicate, again.sub_account_id, again.subscription_id], [true, ok.sub_account_id, ok.subscription_id]);
  assert.equal(subAccounts(db).length, 1, "one client, however often the request is sent");
  const acc = await svc.getAccount(`sub_${ok.sub_account_id}`);
  assert.deepEqual([acc.plan_kind, acc.status, acc.agency_id], ["saas", "active", "A"]);
  assert.equal(docs(db, "SaasSubscription/").length, 1);
  assert.equal(docs(db, "Pipeline/").filter((p) => p.sub_account_id === ok.sub_account_id).length > 0, true, "default pipelines seeded");
  const paid = (await invoices(svc, `sub_${ok.sub_account_id}`)).filter((i) => i.status === "paid");
  assert.equal(paid.length, 1);
  assert.equal(paid[0].total_minor, 6000, "plan + setup fee, charged once");
});

test("B16: two identical requests at the same time create one client and charge once", async () => {
  const ctx = setupMock();
  const { svc, db, charges } = ctx;
  const plan = await saasAgency(ctx);
  const before = charges.length;
  const req = { planId: plan.id, interval: "monthly", client: { name: "Twin", email: "twin@x.com" }, card: GOOD, requestId: "req-twin-0001" };
  const out = await Promise.allSettled([svc.createSaasClient("A", req), svc.createSaasClient("A", req)]);
  assert.ok(out.some((o) => o.status === "fulfilled" && o.value.ok));
  for (const o of out) if (o.status === "rejected") assert.match(o.reason.message, /in progress|already saved/);
  assert.equal(subAccounts(db).length, 1);
  assert.equal(charges.length - before, 1);
});

test("B16: with an asynchronous first payment the client is created only when the payment succeeds (webhook)", async () => {
  const ctx = setupMock();
  const { svc, db, provider } = ctx;
  const plan = await saasAgency(ctx);
  const realCharge = provider.chargeOffSession;
  provider.chargeOffSession = async () => ({ status: "pending", paymentId: "pay_async_1", orderId: null });
  const r = await svc.createSaasClient("A", { planId: plan.id, interval: "monthly", client: { name: "Slow", email: "slow@x.com" }, card: GOOD, requestId: "req-slow-0001" });
  provider.chargeOffSession = realCharge;
  assert.deepEqual([r.ok, r.status], [false, "pending"]);
  assert.equal(subAccounts(db).length, 0, "not before the money");
  await svc.applyPaymentOutcome({ reference: r.invoice.id, status: "succeeded", paymentId: "pay_async_1", source: "webhook" });
  const [sub] = subAccounts(db);
  assert.equal(sub.id, r.sub_account_id);
  assert.equal((await svc.getAccount(`sub_${sub.id}`)).plan_kind, "saas");
  assert.equal(db.store.get(`SaasSubscription/${r.subscription_id}`).status, "active");
});

test("B16: a plan with a free trial and no setup fee creates the client at once; an existing sub-account gets plan_kind saas only when paid", async () => {
  const ctx = setupMock();
  const { svc, db } = ctx;
  await saasAgency(ctx);
  const trial = await svc.saveSaasPlan("A", { name: "Trial", price_monthly_cents: 3000, trial_days: 14 });
  const t = await svc.createSaasClient("A", { planId: trial.id, interval: "monthly", client: { name: "Tri", email: "tri@x.com" }, requestId: "req-tri-0001" });
  assert.equal(t.ok, true);
  assert.equal((await svc.getAccount(`sub_${t.sub_account_id}`)).status, "trialing");
  const gold = (await svc.listSaasPlans("A")).find((p) => p.name === "Gold");
  await svc.addPaymentMethod("sub_s1", DECLINED_ON_CHARGE);
  await assert.rejects(svc.createSaasClient("A", { planId: gold.id, interval: "monthly", subAccountId: "s1", requestId: "req-s1-00001" }), /declined/);
  const s1 = await svc.getAccount("sub_s1");
  assert.notEqual(s1.plan_kind, "saas", "a declined conversion changes nothing");
  assert.ok(db.store.has("SubAccount/s1"), "an existing sub-account is never removed");
});

// ----------------------------------------------------------------- P3-6 ----
test("P3-6: monthly -> yearly credits the add-ons' unused time and charges them for the year; yearly -> monthly gives credit", async () => {
  const ctx = setupMock();
  const { svc, clock } = ctx;
  await activeStarter(ctx);
  await svc.setAddon("agency_A", "workflow_premium", true); // $10 / month
  const acc = await svc.getAccount("agency_A");
  clock.t = acc.current_period_start + Math.round((acc.current_period_end - acc.current_period_start) / 2);
  const q = await svc.previewPlanChange("agency_A", { planId: "starter", interval: "yearly" });
  const line = (re) => q.lines.find((l) => re.test(l.description))?.amount_cents;
  assert.equal(line(/^Unused time on add-on/), -500, "half a month of the add-on credited");
  assert.equal(line(/^Add-on: Workflow Premium Actions \(yearly\)/), 12000, "the add-on for the new year");
  const r = await svc.subscribe("agency_A", { planId: "starter", interval: "yearly" });
  assert.equal(r.ok, true);
  let cur = await svc.getAccount("agency_A");
  assert.equal(cur.interval, "yearly");
  assert.equal(cur.addons.workflow_premium.price_minor, 1000);
  // Straight back to monthly: a big unused yearly remainder becomes account credit, never a cash refund.
  const back = await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  assert.equal(back.ok, true);
  cur = await svc.getAccount("agency_A");
  assert.ok(cur.credit_cents > 90000, `credit kept for later invoices (${cur.credit_cents})`);
  const last = (await invoices(svc))[0];
  assert.equal(last.total_minor, 0);
  assert.ok(last.lines.some((l) => /^Unused time on add-on/.test(l.description) && l.amount_cents < -10000));
});

// ------------------------------------------------------------------- B6 ----
test("B6: platform adjustments need a reason, are written to an append-only ledger with the admin, and are idempotent by request id", async () => {
  const ctx = setupMock();
  const { svc, db } = ctx;
  await svc.ensureAccount("agency_A");
  const by = { uid: "pa1", email: "admin@platform.com" };
  await assert.rejects(svc.adminAdjust("agency_A", { kind: "wallet", amountMinor: 500, reason: " ", requestId: "req-000001", by }), /reason/);
  await assert.rejects(svc.adminAdjust("agency_A", { kind: "wallet", amountMinor: 0, reason: "goodwill", requestId: "req-000001", by }), /non-zero/);
  await assert.rejects(svc.adminAdjust("agency_A", { kind: "wallet", amountMinor: 1.5, reason: "goodwill", requestId: "req-000001", by }), /whole/);
  await assert.rejects(svc.adminAdjust("agency_A", { kind: "points", amountMinor: 5, reason: "goodwill", requestId: "req-000001", by }), /kind/);
  await assert.rejects(svc.adminAdjust("agency_A", { kind: "wallet", amountMinor: 5, reason: "goodwill", requestId: "x", by }), /request_id/);
  await assert.rejects(svc.adminAdjust("agency_A", { kind: "wallet", amountMinor: -1, reason: "claw back", requestId: "req-000002", by }), /at most/);

  const [a, b] = await Promise.all([1, 2].map(() => svc.adminAdjust("agency_A", { kind: "wallet", amountMinor: 2500, reason: "Outage goodwill", requestId: "req-000003", by })));
  assert.equal([a, b].filter((x) => x.duplicate).length, 1, "a double submit applies once");
  const acc = await svc.getAccount("agency_A");
  assert.equal(acc.wallet.balance_micros, 2500 * core.MICROS_PER_CENT);
  const adj = docs(db, "BillingAdjustment/");
  assert.equal(adj.length, 1);
  assert.deepEqual([adj[0].admin_uid, adj[0].admin_email, adj[0].reason, adj[0].balance_before_minor, adj[0].balance_after_minor], ["pa1", "admin@platform.com", "Outage goodwill", 0, 2500]);
  const wtx = docs(db, "WalletTransaction/").filter((w) => w.type === "adjustment");
  assert.deepEqual([wtx.length, wtx[0].admin_uid, wtx[0].amount_micros], [1, "pa1", 2500 * core.MICROS_PER_CENT]);
  await assert.rejects(svc.adminAdjust("agency_A", { kind: "wallet", amountMinor: 9999, reason: "different", requestId: "req-000003", by }), (e) => e.code === "already-exists");

  await svc.adminAdjust("agency_A", { kind: "credit", amountMinor: 1500, reason: "Service credit", requestId: "req-000004", by });
  await svc.adminAdjust("agency_A", { kind: "credit", amountMinor: -500, reason: "Corrected", requestId: "req-000005", by });
  assert.equal((await svc.getAccount("agency_A")).credit_cents, 1000);
  const list = await svc.listAdjustments("agency_A");
  assert.deepEqual(list.map((x) => x.amount_minor).sort((a, b) => a - b), [-500, 1500, 2500], "every adjustment is listed");
  assert.equal(list.length, 3);
  assert.equal(events(db, "admin.balance_adjusted").length, 3);
});

// ----------------------------------------------------------------- P7-5 ----
test("P7-5: undoing a sub-account deletion re-checks the plan limit (no Starter bypass through undo)", async () => {
  const ctx = setupMock();
  const { svc, db, lifecycle } = ctx;
  await activeStarter(ctx); // Starter: 3 sub-accounts
  db.store.delete("SubAccount/s1");
  const made = [];
  for (const n of ["One", "Two", "Three"]) made.push((await svc.createSubAccount("A", { name: n })).id);
  await lifecycle.scheduleSubAccountDeletion(made[0], { by: "owner" });
  await svc.createSubAccount("A", { name: "Replacement" }); // allowed: the pending one does not count
  await assert.rejects(lifecycle.undoSubAccountDeletion(made[0], { agencyWide: true }), (e) => e.code === "resource-exhausted" && /3 sub-accounts/.test(e.message));
  assert.equal(db.store.get(`SubAccount/${made[0]}`).lifecycle_status, "pending_deletion");
  await svc.subscribe("agency_A", { planId: "unlimited", interval: "monthly" });
  await lifecycle.undoSubAccountDeletion(made[0], { agencyWide: true });
  assert.equal(db.store.get(`SubAccount/${made[0]}`).lifecycle_status, "active");
});

test("P7-5: an undo and a create racing for the last Starter slot cannot both win", async () => {
  const ctx = setupMock();
  const { svc, db, lifecycle } = ctx;
  await activeStarter(ctx);
  db.store.delete("SubAccount/s1");
  const ids = [];
  for (const n of ["One", "Two", "Three"]) ids.push((await svc.createSubAccount("A", { name: n })).id);
  await lifecycle.scheduleSubAccountDeletion(ids[0], { by: "owner" });
  const out = await Promise.allSettled([lifecycle.undoSubAccountDeletion(ids[0], { agencyWide: true }), svc.createSubAccount("A", { name: "Race" })]);
  assert.equal(out.filter((o) => o.status === "fulfilled").length, 1);
  const live = docs(db, "SubAccount/").filter((s) => s.agency_id === "A" && s.lifecycle_status !== "pending_deletion");
  assert.equal(live.length, 3);
});

// ----------------------------------------------------------------- P7-6 ----
test("P7-6: one founding seat per agency and per owner, claimed in one transaction with the trial", async () => {
  const ctx = setupMock({ seed: { "BillingConfig/founding": { seats: 5, claimed: 0 }, "Agency/B": { name: "B", owner_email: "O@A.com" }, "Agency/C": { name: "C", owner_email: "c@c.com" } } });
  const { svc, db } = ctx;
  await svc.startTrial("agency_A", { planId: "unlimited", founding: true });
  assert.deepEqual(db.store.get("FoundingClaim/A"), { ...db.store.get("FoundingClaim/A"), agency_id: "A", seat: 1 });
  await assert.rejects(svc.startTrial("agency_B", { planId: "unlimited", founding: true }), /already claimed a founding-member place for another agency/);
  assert.equal(db.store.get("BillingConfig/founding").claimed, 1, "a refused claim takes no seat");
  assert.equal((await svc.getAccount("agency_B")).status, "incomplete");
  // Parallel claims for the last seat: one wins, the seat count is exact.
  db.store.set("BillingConfig/founding", { seats: 2, claimed: 1 });
  db.store.set("Agency/D", { name: "D", owner_email: "d@d.com" });
  const out = await Promise.allSettled([svc.startTrial("agency_C", { planId: "unlimited", founding: true }), svc.startTrial("agency_D", { planId: "unlimited", founding: true })]);
  assert.equal(out.filter((o) => o.status === "fulfilled").length, 1);
  assert.equal(db.store.get("BillingConfig/founding").claimed, 2);
  assert.equal(docs(db, "FoundingClaim/").filter((c) => !c.kind).length, 2);
});

test("P7-6: founding members pay for add-ons in the free year (monthly cycle) and keep the free year when they change plan", async () => {
  const ctx = setupMock({ seed: { "BillingConfig/founding": { seats: 5, claimed: 0 } } });
  const { svc, clock, charges } = ctx;
  await svc.startTrial("agency_A", { planId: "unlimited", founding: true });
  const start = await svc.getAccount("agency_A");
  await assert.rejects(svc.setAddon("agency_A", "workflow_premium", true), /payment method/i, "add-ons are paid for, so a card is needed");
  await svc.addPaymentMethod("agency_A", GOOD);
  const r = await svc.setAddon("agency_A", "workflow_premium", true);
  assert.equal(r.ok, true);
  assert.equal(charges.at(-1).amount, 1000, "a month of the add-on, charged now");
  let acc = await svc.getAccount("agency_A");
  assert.equal(acc.addons_period_end, core.addPeriod(clock.t, "monthly"));
  assert.equal(acc.status, "trialing");

  // Plan change inside the free year: no charge, same end of the free year.
  const n = charges.length;
  const ch = await svc.subscribe("agency_A", { planId: "agency_pro", interval: "monthly" });
  assert.deepEqual([ch.ok, ch.founding], [true, true]);
  acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.plan_id, acc.status, acc.trial_end], ["agency_pro", "trialing", start.trial_end]);
  assert.equal(charges.length, n, "nothing charged for the plan in the free year");

  // The add-on cycle renews monthly during the free year.
  clock.t = acc.addons_period_end;
  const t = await svc.tick(clock.t);
  assert.equal(t.results[0].result, "paid");
  assert.equal(charges.at(-1).amount, 1000);
  acc = await svc.getAccount("agency_A");
  assert.equal(acc.addons_period_end, core.addPeriod(clock.t, "monthly"));
  assert.equal(acc.status, "trialing");

  // At the end of the free year the plan (at its snapshot price) and the add-on are billed together.
  clock.t = acc.trial_end;
  await svc.tick(clock.t);
  const last = charges.at(-1);
  assert.equal(last.amount, 49700 + 1000);
  assert.equal((await svc.getAccount("agency_A")).status, "active");
});
