// Run with: cd functions && node --test test/billing.test.js
const test = require("node:test");
const assert = require("node:assert");
const core = require("../src/billing/core");
const { mock } = require("../src/billing/provider");
const { createBillingService } = require("../src/billing/service");
const { createPaymentsService } = require("../src/billing/payments");

// ---- tiny in-memory Firestore (equality queries, transactions) ----
function makeDb() {
  const store = new Map();
  let n = 0;
  const ref = (coll, id) => {
    const key = `${coll}/${id}`;
    return {
      id,
      get: async () => ({ id, exists: store.has(key), data: () => JSON.parse(JSON.stringify(store.get(key))) }),
      set: async (d, opts) => { const next = JSON.parse(JSON.stringify(d)); store.set(key, opts?.merge && store.has(key) ? { ...store.get(key), ...next } : next); },
      create: async (d) => { if (store.has(key)) throw new Error("exists"); store.set(key, JSON.parse(JSON.stringify(d))); },
      delete: async () => { store.delete(key); },
      update: async (upd) => { if (!store.has(key)) throw new Error("not found"); store.set(key, { ...store.get(key), ...upd }); },
    };
  };
  const query = (coll, filters = [], lim = Infinity) => ({
    where: (f, op, v) => query(coll, [...filters, [f, v]], lim),
    limit: (x) => query(coll, filters, x),
    get: async () => {
      const docs = [];
      for (const [k, v] of store) {
        if (!k.startsWith(`${coll}/`)) continue;
        if (filters.every(([f, val]) => v[f] === val)) docs.push({ id: k.slice(coll.length + 1), data: () => JSON.parse(JSON.stringify(v)) });
      }
      const sliced = docs.slice(0, lim);
      return { docs: sliced, empty: sliced.length === 0 };
    },
  });
  return {
    store,
    collection: (coll) => ({
      doc: (id) => ref(coll, id === undefined ? `auto${++n}` : id),
      add: async (d) => { const id = `auto${++n}`; store.set(`${coll}/${id}`, JSON.parse(JSON.stringify(d))); return { id }; },
      where: (...a) => query(coll).where(...a),
    }),
    runTransaction: async (fn) => fn({
      get: (r) => r.get(),
      set: (r, d, o) => r.set(d, o),
      update: (r, d) => r.update(d),
    }),
  };
}

const GOOD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };
const card = (number) => ({ ...GOOD, number });

function setup() {
  const db = makeDb();
  const clock = { t: Date.UTC(2026, 10, 1) };
  const svc = createBillingService({ db, provider: mock, clock: () => clock.t });
  db.store.set("Agency/A", { name: "Agency A", owner_email: "o@a.com" });
  db.store.set("SubAccount/s1", { name: "Client One", agency_id: "A", email: "c@one.com" });
  return { db, svc, clock };
}

test("core: cards, proration, usage maths", () => {
  assert.equal(core.luhnValid("4242424242424242"), true);
  assert.equal(core.luhnValid("4242424242424241"), false);
  assert.equal(core.validateCard({ ...GOOD, exp_year: 2020 }).ok, false);
  assert.equal(core.validateCard({ ...GOOD, cvc: "12" }).ok, false);
  assert.equal(core.validateCard({ number: "378282246310005", exp_month: 1, exp_year: 2099, cvc: "1234" }).card.brand, "amex");
  const p = core.prorate({ oldPrice: 3000, newPrice: 9000, periodStart: 0, periodEnd: 30, now: 15 });
  assert.deepEqual([p.credit, p.charge, p.net], [1500, 4500, 3000]);
  assert.equal(core.smsSegments("a".repeat(160)), 1);
  assert.equal(core.smsSegments("a".repeat(161)), 2);
  assert.equal(core.smsSegments("नमस्ते".repeat(20)), 2);
  assert.equal(core.usageCost("sms_outbound", 3), 23700);
  assert.equal(core.withMarkup(10000, 50), 15000);
  assert.equal(core.callMinutes(61), 2);
});

test("GHL signup: card required to start the 14-day trial; trial auto-bills the chosen plan", async () => {
  const { svc, clock } = setup();
  const acc = await svc.ensureAccount("agency_A");
  assert.equal(acc.status, "incomplete");
  assert.equal((await svc.getAccess({ agencyId: "A" })).state, "setup_required");
  await assert.rejects(svc.createSubAccount("A", { name: "X" }), /free trial/);
  await assert.rejects(svc.startTrial("agency_A", { planId: "starter" }), /Add a card/);
  const r = await svc.startTrial("agency_A", { planId: "starter", card: GOOD });
  assert.equal(r.account.status, "trialing");
  assert.equal(r.account.plan_id, "starter");
  assert.equal(r.account.entitlements.trial_days_left, 14);
  assert.equal((await svc.listInvoices("agency_A")).length, 0); // nothing charged up front
  await assert.rejects(svc.startTrial("agency_A", { planId: "starter" }), /already been used/);
  clock.t += 15 * core.DAY;
  assert.equal((await svc.renew("agency_A", clock.t)).result, "paid");
  const after = await svc.getAccount("agency_A");
  assert.equal(after.status, "active");
  assert.equal((await svc.listInvoices("agency_A"))[0].total_cents, 9700);
});

test("legacy no-card trial still expires to trial_expired and starts the retention clock", async () => {
  const { svc, db, clock } = setup();
  const now = clock.t;
  db.store.set("BillingAccount/agency_A", { scope: "agency", owner_id: "A", agency_id: "A", customer_id: "cus_x", plan_kind: "platform", plan_id: "unlimited", interval: "monthly", status: "trialing", trial_end: now + 14 * core.DAY, current_period_start: now, current_period_end: now + 14 * core.DAY, addons: {}, credit_cents: 0, wallet: { balance_micros: 0, auto_recharge: { enabled: false }, block_on_empty: false } });
  clock.t += 15 * core.DAY;
  assert.equal((await svc.renew("agency_A", clock.t)).result, "trial_expired");
  const access = await svc.getAccess({ agencyId: "A" });
  assert.equal(access.state, "restricted");
  assert.equal(access.lock_reason, "trial_expired");
  assert.equal(access.deletion_days_left, 90);
});

test("card validation: bad number rejected, declined card never saved, 9995 saves but cannot pay", async () => {
  const { svc } = setup();
  await assert.rejects(svc.addPaymentMethod("agency_A", card("4242424242424241")), /invalid/);
  await assert.rejects(svc.addPaymentMethod("agency_A", card("4000000000000002")), /declined/);
  assert.equal((await svc.listPaymentMethods("agency_A")).length, 0);
  await svc.addPaymentMethod("agency_A", card("4000000000009995"));
  await assert.rejects(svc.subscribe("agency_A", { planId: "starter", interval: "monthly" }), /insufficient funds/);
  const acc = await svc.getAccount("agency_A");
  assert.equal(acc.status, "incomplete"); // unchanged
  const invs = await svc.listInvoices("agency_A");
  assert.equal(invs.filter((i) => i.status === "open").length, 0); // failed attempt voided, not left open
});

test("subscribe, upgrade with proration, downgrade creates credit, yearly switch", async () => {
  const { svc, clock } = setup();
  await svc.addPaymentMethod("agency_A", GOOD);
  const r = await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  assert.equal(r.invoice.total_cents, 9700);
  assert.equal(r.account.status, "active");

  clock.t += 15 * core.DAY; // ~half way
  const q = await svc.previewPlanChange("agency_A", { planId: "unlimited", interval: "monthly" });
  assert.ok(q.net_cents > 9000 && q.net_cents < 11500, `net ${q.net_cents}`);
  const up = await svc.subscribe("agency_A", { planId: "unlimited", interval: "monthly" });
  assert.equal(up.invoice.total_cents, q.net_cents);

  const down = await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  assert.equal(down.invoice.total_cents, 0);
  const acc = await svc.getAccount("agency_A");
  assert.ok(acc.credit_cents > 0);
  await assert.rejects(svc.subscribe("agency_A", { planId: "starter", interval: "monthly" }), /already on this plan/);

  const yr = await svc.subscribe("agency_A", { planId: "starter", interval: "yearly" });
  assert.equal(yr.account.interval, "yearly");
  assert.ok(yr.invoice.total_cents < 97000); // credit applied
});

test("GHL dunning: full access for 21 days, retries until day 30, then locked; new card recovers", async () => {
  const { svc, clock } = setup();
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  await svc.addPaymentMethod("agency_A", card("4000000000000341"), { makeDefault: true }); // saves, fails on charge

  clock.t += 31 * core.DAY;
  const failedAt = clock.t;
  let r = await svc.renew("agency_A", clock.t);
  assert.equal(r.result, "past_due");
  assert.equal((await svc.getAccount("agency_A")).attempt_count, 1);
  assert.equal(r.failure.code, "card_declined");
  let access = await svc.getAccess({ agencyId: "A" });
  assert.equal(access.state, "grace");
  assert.equal(access.grace_days_left, 21);
  await svc.assertCanSend("s1").catch((e) => assert.doesNotMatch(e.message, /inactive/)); // still usable

  // retries happen on day 3, 7, 14, 21 and 30 after the first failure
  const retryDays = [];
  for (let i = 0; i < 10; i++) {
    const acc = await svc.getAccount("agency_A");
    if (!acc.next_retry_at) break;
    clock.t = acc.next_retry_at;
    r = await svc.renew("agency_A", clock.t);
    retryDays.push(Math.round((clock.t - failedAt) / core.DAY));
    if (retryDays.at(-1) === 21) {
      assert.equal((await svc.getAccess({ agencyId: "A" })).state, "restricted"); // grace over: locked
    } else if (retryDays.at(-1) < 21) {
      assert.equal((await svc.getAccess({ agencyId: "A" })).state, "grace");
    }
  }
  assert.deepEqual(retryDays, [3, 7, 14, 21, 30]);
  assert.equal(r.result, "unpaid");
  assert.equal((await svc.listInvoices("agency_A")).filter((i) => i.status === "open").length, 1); // reused, not duplicated
  access = await svc.getAccess({ agencyId: "A" });
  assert.equal(access.state, "restricted");
  assert.equal(access.lock_reason, "payment_failed");
  assert.equal(access.deletion_days_left, 90);

  // customer adds a working card and retries
  const pm = await svc.addPaymentMethod("agency_A", { ...GOOD, number: "5555555555554444" }, { makeDefault: true });
  assert.ok(pm.id);
  await svc.retryOpenInvoice("agency_A");
  const acc = await svc.getAccount("agency_A");
  assert.equal(acc.status, "active");
  assert.ok(acc.current_period_end > clock.t);
});

test("cancel at period end, resume, then cancel completes at renewal", async () => {
  const { svc, clock } = setup();
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  await svc.cancelSubscription("agency_A");
  assert.equal((await svc.getAccount("agency_A")).cancel_at_period_end, true);
  await svc.resumeSubscription("agency_A");
  assert.equal((await svc.getAccount("agency_A")).cancel_at_period_end, false);
  await svc.cancelSubscription("agency_A");
  clock.t += 31 * core.DAY;
  assert.equal((await svc.renew("agency_A", clock.t)).result, "canceled");
});

test("add-ons: prorated charge, appear on renewal invoice", async () => {
  const { svc, clock } = setup();
  await assert.rejects(svc.setAddon("agency_A", "nope", true), /Unknown add-on/);
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  clock.t += 15 * core.DAY;
  await svc.setAddon("agency_A", "workflow_premium", true);
  const acc = await svc.getAccount("agency_A");
  assert.ok(acc.addons.workflow_premium);
  clock.t += 16 * core.DAY;
  await svc.renew("agency_A", clock.t);
  const latest = (await svc.listInvoices("agency_A"))[0];
  assert.equal(latest.subtotal_cents, 9700 + 1000);
});

test("wallet: top-up, usage debits agency at base rate, idempotent per ref, auto-recharge", async () => {
  const { svc } = setup();
  await svc.addPaymentMethod("agency_A", GOOD);
  await assert.rejects(svc.topUp("agency_A", { amountCents: 100 }), /between/);
  const t = await svc.topUp("agency_A", { amountCents: 2000 });
  assert.equal(t.balance_micros, 20000000);

  const u = await svc.recordUsage({ accountId: "s1", category: "sms_outbound", units: 2, ref: "SM1" });
  assert.equal(u.charged_micros, 15800);
  assert.equal(u.pay_key, "agency_A");
  assert.equal((await svc.recordUsage({ accountId: "s1", category: "sms_outbound", units: 2, ref: "SM1" })).skipped, "duplicate");
  assert.equal((await svc.getAccount("agency_A")).wallet.balance_micros, 20000000 - 15800);

  await svc.setAutoRecharge("agency_A", { enabled: true, threshold_cents: 1999, amount_cents: 5000 });
  const r = await svc.recordUsage({ accountId: "s1", category: "call_outbound", units: 1, ref: "CA1" });
  assert.equal(r.recharge.recharged, true);
  assert.ok((await svc.getAccount("agency_A")).wallet.balance_micros > 20000000);

  const usage = await svc.getUsage("A", { periods: 1 });
  assert.equal(usage[0].by_category.sms_outbound.units, 2);
  assert.equal(usage[0].by_account.s1.units, 3);
});

test("rebilling (GHL model): agency wallet pays base; client wallet pays markup; agency earns the margin; markup is Agency Pro only", async () => {
  const { svc } = setup();
  await svc.addPaymentMethod("agency_A", GOOD);
  // trial plan = Unlimited: rebilling at cost is allowed, markup is not
  await svc.setRebilling("agency_A", { enabled: true, markup_percent: 0 });
  await assert.rejects(svc.setRebilling("agency_A", { enabled: true, markup_percent: 100 }), /Agency Pro/);
  await svc.subscribe("agency_A", { planId: "agency_pro", interval: "monthly" });
  await svc.setRebilling("agency_A", { enabled: true, markup_percent: 100 });
  await svc.addPaymentMethod("sub_s1", GOOD);
  await svc.topUp("sub_s1", { amountCents: 1000 });
  await svc.topUp("agency_A", { amountCents: 1000 });

  const u = await svc.recordUsage({ accountId: "s1", category: "email", units: 1000, ref: "E1" });
  assert.equal(u.base_micros, 675000);
  assert.equal(u.charged_micros, 1350000);
  assert.equal(u.pay_key, "sub_s1");
  assert.equal((await svc.getAccount("agency_A")).wallet.balance_micros, 10000000 - 675000); // agency paid base
  assert.equal((await svc.getAccount("sub_s1")).wallet.balance_micros, 10000000 - 1350000); // client paid markup
  assert.equal((await svc.getAccount("agency_A")).earnings_micros, 675000);

  await svc.setWalletOptions("sub_s1", { block_on_empty: true });
  await svc.adjustWallet("sub_s1", { amountMicros: -(await svc.getAccount("sub_s1")).wallet.balance_micros });
  await assert.rejects(svc.assertCanSend("s1"), /Wallet balance is too low/);
  await assert.rejects(svc.setRebilling("agency_A", { enabled: true, markup_percent: -5 }), /between/);
});

test("platform plan without rebilling feature cannot enable it", async () => {
  const { svc } = setup();
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  await assert.rejects(svc.setRebilling("agency_A", { enabled: true, markup_percent: 10 }), /not included/);
});

test("SaaS mode: needs Agency Pro + Stripe connect; client onboarding charges and lists", async () => {
  const { svc } = setup();
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.subscribe("agency_A", { planId: "unlimited", interval: "monthly" });
  await assert.rejects(svc.saveSaasPlan("A", { name: "Gold", price_monthly_cents: 9900 }), /Agency Pro/);
  await svc.subscribe("agency_A", { planId: "agency_pro", interval: "monthly" });
  await assert.rejects(svc.saveSaasPlan("A", { name: "Gold", price_monthly_cents: 9900 }), /Connect/);
  await svc.connectStripe("agency_A", { businessName: "Agency A" });
  const plan = await svc.saveSaasPlan("A", { name: "Gold", price_monthly_cents: 9900, trial_days: 0, setup_fee_cents: 5000 });
  assert.equal(plan.price_yearly_cents, 99000);

  const res = await svc.createSaasClient("A", { planId: plan.id, interval: "monthly", client: { name: "Dentist Co", email: "d@x.com" }, card: GOOD });
  assert.equal(res.invoice.total_cents, 14900);
  const subs = await svc.listSaasSubscriptions("A");
  assert.equal(subs.length, 1);
  assert.equal(subs[0].status, "active");
  const stats = await svc.saasStats("A", subs);
  assert.equal(stats.mrr_cents, 9900);
  assert.equal(stats.revenue_cents, 14900);
  await assert.rejects(svc.deleteSaasPlan("A", plan.id), /subscribers/);
  await svc.saasSubscriptionAction("A", subs[0].id, "cancel_now");
  assert.equal((await svc.listSaasSubscriptions("A"))[0].status, "canceled");
});

test("payments module: invoice -> hosted pay -> transaction -> refund; needs Stripe connect", async () => {
  const { svc, db } = setup();
  const pay = createPaymentsService({ db, provider: mock, billing: svc });
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", customer_email: "p@x.com", items: [{ name: "Cleaning", qty: 2, unit_cents: 5000 }], tax_percent: 10, discount_percent: 10 });
  assert.equal(inv.total_cents, 9900); // 10000 - 10% + 10%
  await assert.rejects(pay.save("invoice", "s1", { customer_name: "", items: [] }), /customer name|at least one/i);
  await pay.invoiceAction("s1", inv.id, "send");

  await assert.rejects(pay.publicPay("invoice", inv.public_token, { card: GOOD }), /not finished setting up/);
  await svc.connectStripe("sub_s1", {});
  await assert.rejects(pay.publicPay("invoice", inv.public_token, { card: card("4000000000000341") }), /declined/);
  const ok = await pay.publicPay("invoice", inv.public_token, { card: GOOD });
  assert.equal(ok.amount_cents, 9900);
  assert.equal((await pay.list("invoice", "s1"))[0].status, "paid");
  await assert.rejects(pay.publicPay("invoice", inv.public_token, { card: GOOD }), /paid/);

  const txs = await pay.list("transaction", "s1");
  assert.equal(txs.filter((t) => t.status === "succeeded").length, 1);
  assert.equal(txs.filter((t) => t.status === "failed").length, 1);
  await pay.refund("s1", txs.find((t) => t.status === "succeeded").id);
  assert.equal((await pay.list("invoice", "s1"))[0].status, "refunded");
  // tenant isolation: another account cannot touch it
  await assert.rejects(pay.invoiceAction("other", inv.id, "void"), /Not found/);

  const prod = await pay.save("product", "s1", { name: "Membership", price_cents: 2900, interval: "month" });
  const link = await pay.save("link", "s1", { name: "Join", items: [{ name: "Membership", qty: 1, unit_cents: 2900, product_id: prod.id }] });
  await pay.publicPay("link", link.public_token, { card: GOOD, payer: { email: "m@x.com", name: "Mo" } });
  assert.equal((await pay.list("subscription", "s1")).length, 1);
});

test("tick renews only due accounts", async () => {
  const { svc, clock } = setup();
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  assert.equal((await svc.tick(clock.t)).results.length, 0);
  clock.t += 31 * core.DAY;
  const out = await svc.tick(clock.t);
  assert.equal(out.results[0].result, "paid");
});

// ======================= plan access / limits =======================
const onPlan = async (svc, planId) => {
  await svc.addPaymentMethod("agency_A", GOOD);
  return svc.subscribe("agency_A", { planId, interval: "monthly" });
};
const on = (m) => Object.keys(m).filter((k) => m[k]).sort();

test("access: each plan exposes only its own modules and features", async () => {
  const { svc } = setup();
  await onPlan(svc, "starter");
  const s = await svc.getAccess({ agencyId: "A" });
  assert.equal(s.modules.contacts, true);
  assert.equal(s.modules.ai_agents, false);
  assert.equal(s.modules.memberships, false);
  assert.equal(s.modules.app_marketplace, false);
  assert.deepEqual([s.features.saas_mode, s.features.rebilling, s.features.api_access, s.features.white_label, s.features.snapshots], [false, false, false, false, false]);

  await svc.subscribe("agency_A", { planId: "unlimited", interval: "monthly" });
  const u = await svc.getAccess({ agencyId: "A" });
  assert.equal(u.modules.memberships, true);
  assert.equal(u.modules.ai_agents, false);
  assert.deepEqual([u.features.rebilling, u.features.api_access, u.features.snapshots, u.features.saas_mode], [true, true, true, false]);

  await svc.subscribe("agency_A", { planId: "agency_pro", interval: "monthly" });
  const p = await svc.getAccess({ agencyId: "A" });
  assert.equal(on(p.modules).length, core.MODULES.length);
  assert.equal(p.features.saas_mode, true);
});

test("access: add-ons unlock exactly what they advertise", async () => {
  const { svc } = setup();
  await onPlan(svc, "starter");
  assert.equal((await svc.getAccess({ agencyId: "A" })).modules.ai_agents, false);
  await svc.setAddon("agency_A", "conversation_ai", true);
  const a = await svc.getAccess({ agencyId: "A" });
  assert.equal(a.modules.ai_agents, true);
  assert.equal(a.features.conversation_ai, true);
  assert.equal(a.features.workflow_premium, false);
  assert.equal(a.modules.memberships, false); // still plan-gated
  await svc.setAddon("agency_A", "conversation_ai", false);
  assert.equal((await svc.getAccess({ agencyId: "A" })).modules.ai_agents, false);
});

test("access: inactive subscription => restricted; sending is blocked", async () => {
  const { svc } = setup();
  await svc.startTrial("agency_A", { planId: "unlimited", card: GOOD });
  await svc.setWalletOptions("agency_A", { block_on_empty: false });
  assert.equal((await svc.getAccess({ agencyId: "A" })).state, "ok"); // trial
  await svc.assertCanSend("s1"); // allowed during trial
  await svc.cancelSubscription("agency_A"); // cancelling a trial ends it now
  const access = await svc.getAccess({ agencyId: "A" });
  assert.equal(access.state, "restricted");
  assert.equal(access.lock_reason, "canceled");
  await assert.rejects(svc.assertCanSend("s1"), /inactive/);
  await assert.rejects(svc.createSubAccount("A", { name: "X" }), /inactive/);
});

test("limits: Starter allows 3 sub-accounts (GHL), Unlimited many; protected fields cannot be forged", async () => {
  const { svc } = setup(); // setup() already has one sub-account (s1)
  await onPlan(svc, "starter");
  await svc.createSubAccount("A", { name: "Second" });
  await svc.createSubAccount("A", { name: "Third" });
  await assert.rejects(svc.createSubAccount("A", { name: "Fourth" }), /includes 3 sub-accounts/);
  await svc.subscribe("agency_A", { planId: "unlimited", interval: "monthly" });
  const created = await svc.createSubAccount("A", { name: "Fourth", agency_id: "EVIL", saas_plan_id: "x", created_via: "saas", email: "a@b.co", owner_uid: "someone-else" }, { createdBy: "me" });
  assert.equal(created.agency_id, "A");
  assert.equal(created.saas_plan_id, undefined);
  assert.equal(created.created_via, undefined);
  assert.equal(created.owner_uid, undefined); // may only name yourself
  assert.equal((await svc.countAgency("A")).sub_accounts, 4);
  await assert.rejects(svc.createSubAccount("A", { name: "  " }), /required/);
});

test("limits: users and contacts are unlimited on every plan (GHL); removed users never counted", async () => {
  const { svc, db } = setup();
  await onPlan(svc, "starter");
  for (let i = 0; i < 20; i++) db.store.set(`Users/u${i}`, { agency_id: "A", status: i % 2 ? "removed" : "active" });
  assert.equal((await svc.countAgency("A")).users, 10);
  await svc.assertWithinLimit("A", "users"); // no seat cap
  const a = await svc.getAccess({ agencyId: "A" });
  assert.deepEqual([a.limits.users, a.limits.contacts, a.limits.sub_accounts], [-1, -1, 3]);
  await assert.rejects(svc.assertFeature("A", "white_label"), /not included in your Starter plan/);
});

test("GHL parity: premium workflow actions need the add-on and cost $0.01 each; inbound SMS & recordings meter", async () => {
  const { svc } = setup();
  await onPlan(svc, "starter");
  await svc.topUp("agency_A", { amountCents: 1000 });
  await assert.rejects(svc.meterPremiumAction("s1", "wf1"), /Workflow Premium Actions add-on/);
  await svc.setAddon("agency_A", "workflow_premium", true);
  const r = await svc.meterPremiumAction("s1", "wf1");
  assert.equal(r.charged_micros, 10000);
  assert.equal((await svc.meterPremiumAction("s1", "wf1")).skipped, "duplicate");
  assert.equal((await svc.recordUsage({ accountId: "s1", category: "sms_inbound", units: 1, ref: "in:SM9" })).charged_micros, 7900);
  assert.equal((await svc.recordUsage({ accountId: "s1", category: "call_recording", units: 4, ref: "rec:RE1" })).charged_micros, 10000);
  assert.equal((await svc.recordUsage({ accountId: "s1", category: "mms_outbound", units: 1 })).charged_micros, 20000);
  assert.equal(core.RATE_CARD.call_outbound.micros, 18000);
});

test("access: SaaS sub-account sees only its SaaS plan tools, never more than the agency has", async () => {
  const { svc, db } = setup();
  await onPlan(svc, "unlimited");
  await svc.subscribe("agency_A", { planId: "agency_pro", interval: "monthly" });
  await svc.connectStripe("agency_A", {});
  const plan = await svc.saveSaasPlan("A", { name: "Lite", price_monthly_cents: 4900, features: { contacts: true, conversations: true, payments: true, ai_agents: true } });
  // everything not listed is switched off by cleanSaasPlan(features[f] = Boolean(input.features[f]))
  const res = await svc.createSaasClient("A", { planId: plan.id, interval: "monthly", client: { name: "Client X", email: "x@x.com" }, card: GOOD });
  const acc = await svc.getAccess({ agencyId: "A", accountId: res.sub_account_id });
  assert.equal(acc.source, "saas");
  assert.deepEqual(on(acc.modules), ["ai_agents", "contacts", "conversations", "payments", "phone_system", "recordings"]);
  // a non-SaaS sub-account just inherits the agency plan
  const normal = await svc.getAccess({ agencyId: "A", accountId: "s1" });
  assert.equal(normal.source, "agency");
  assert.equal(normal.modules.memberships, true);
  // agency downgrades below what the SaaS plan sells => intersect
  await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  const capped = await svc.getAccess({ agencyId: "A", accountId: res.sub_account_id });
  assert.equal(capped.modules.ai_agents, false);
  // cancelled SaaS sub-account => restricted
  const subs = await svc.listSaasSubscriptions("A");
  await svc.saasSubscriptionAction("A", subs[0].id, "cancel_now");
  assert.equal((await svc.getAccess({ agencyId: "A", accountId: res.sub_account_id })).state, "restricted");
  void db;
});

test("lifecycle: pause, resume, admin cancel with reason tracking and retention checks", async () => {
  const { svc, clock } = setup();
  await onPlan(svc, "starter");

  // Pause ($27 pause plan)
  const pauseRes = await svc.pauseSubscription("agency_A", { reason: "summer_vacation" });
  assert.equal(pauseRes.account.status, "paused");
  assert.equal(pauseRes.invoice.total_cents, 2700);
  let access = await svc.getAccess({ agencyId: "A" });
  assert.equal(access.state, "restricted");
  assert.equal(access.lock_reason, "paused");
  assert.equal(access.deletion_at, null); // paused data is kept

  // Resume from pause
  const resumeRes = await svc.resumeSubscription("agency_A");
  assert.equal(resumeRes.account.status, "active");
  access = await svc.getAccess({ agencyId: "A" });
  assert.equal(access.state, "ok");

  // Admin Cancel immediately
  const cancelRes = await svc.adminCancelSubscription("agency_A", { reason: "policy_violation", immediately: true });
  assert.equal(cancelRes.account.status, "canceled");
  access = await svc.getAccess({ agencyId: "A" });
  assert.equal(access.state, "restricted");
  assert.equal(access.in_retention, true);
  assert.equal(access.retention_days_left, 90);

  // Time travel 91 days forward -> retention expires
  clock.t += 91 * core.DAY;
  access = await svc.getAccess({ agencyId: "A" });
  assert.equal(access.in_retention, false);
});

test("lifecycle: invoice refunds and partial refunds", async () => {
  const { svc } = setup();
  const subRes = await onPlan(svc, "starter");
  const invoiceId = subRes.invoice.id;

  // Partial refund $30 (3000 cents)
  const partRefund = await svc.refundSubscription(invoiceId, { amountCents: 3000, reason: "downgrade_credit" });
  assert.equal(partRefund.ok, true);
  assert.equal(partRefund.refunded_cents, 3000);
  assert.equal(partRefund.status, "partially_refunded");

  // Full remainder refund
  const fullRefund = await svc.refundSubscription(invoiceId, { reason: "goodwill" });
  assert.equal(fullRefund.ok, true);
  assert.equal(fullRefund.refunded_cents, 6700);
  assert.equal(fullRefund.status, "refunded");

  // Cannot refund again once full
  await assert.rejects(svc.refundSubscription(invoiceId), /already been fully refunded/);
});

test("lifecycle: chargeback suspends account and records dispute", async () => {
  const { svc } = setup();
  await onPlan(svc, "starter");

  const cbRes = await svc.recordChargeback("agency_A", { chargeId: "ch_123", amountCents: 9700, reason: "fraudulent" });
  assert.equal(cbRes.ok, true);
  assert.equal(cbRes.account.status, "suspended");

  const access = await svc.getAccess({ agencyId: "A" });
  assert.equal(access.state, "restricted");
});

test("lifecycle: card expiration alert", async () => {
  const { svc, clock } = setup();
  // Attach card expiring soon (month 12, 2026 when clock is Nov 2026)
  clock.t = new Date("2026-11-01T00:00:00Z").getTime();
  await svc.addPaymentMethod("agency_A", { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2026, cvc: "123", name: "Card" }, { makeDefault: true });

  const alert = await svc.getCardExpirationAlert("agency_A");
  assert.equal(alert.expiring_soon, true);
  assert.equal(alert.card.last4, "4242");

  // Move forward so card is already in the past
  clock.t = new Date("2027-01-01T00:00:00Z").getTime();
  const alertPast = await svc.getCardExpirationAlert("agency_A");
  assert.equal(alertPast.expiring_soon, true);
});

test("webhooks: idempotent processing and dispute/failed handling", async () => {
  const { svc, db } = setup();
  const subRes = await onPlan(svc, "starter");
  const acc = await svc.getAccount("agency_A");

  // 1. Duplicate webhook test
  const event1 = {
    id: "evt_test_dup_1",
    type: "invoice.payment_succeeded",
    data: { object: { customer: acc.customer_id } },
  };
  const firstRun = await svc.processWebhookEvent(event1);
  assert.equal(firstRun.duplicate, false);
  const secondRun = await svc.processWebhookEvent(event1);
  assert.equal(secondRun.duplicate, true);

  // 2. Invoice payment failed webhook puts account in past_due
  const eventFailed = {
    id: "evt_test_failed_1",
    type: "invoice.payment_failed",
    data: { object: { customer: acc.customer_id } },
  };
  await svc.processWebhookEvent(eventFailed);
  const accFailed = await svc.getAccount("agency_A");
  assert.equal(accFailed.status, "past_due");

  // 3. Payment succeeded webhook recovers account to active
  const eventRecover = {
    id: "evt_test_recover_1",
    type: "invoice.payment_succeeded",
    data: { object: { customer: acc.customer_id } },
  };
  await svc.processWebhookEvent(eventRecover);
  const accRecovered = await svc.getAccount("agency_A");
  assert.equal(accRecovered.status, "active");
  void db, subRes;
});

test("api keys: plan gate on Starter, allowed on Unlimited, creation, masking, and revocation", async () => {
  const { svc } = setup();
  await onPlan(svc, "starter");

  // Blocked on Starter
  await assert.rejects(svc.createApiKey("A", { name: "Test Key" }), /API Access is not included in your Starter plan/);

  // Upgrade to Unlimited
  await svc.subscribe("agency_A", { planId: "unlimited", interval: "monthly" });

  // Creation returns full token once
  const created = await svc.createApiKey("A", { name: "Zapier Key" });
  assert.match(created.key, /^nnt_live_[a-f0-9]{48}$/);
  assert.equal(created.name, "Zapier Key");

  // List returns masked key
  const list = await svc.listApiKeys("A");
  assert.equal(list.length, 1);
  assert.equal(list[0].key, undefined); // full token not persisted in plain text
  assert.equal(list[0].prefix, created.prefix);

  // Revoke
  await svc.revokeApiKey("A", created.id);
  const listAfter = await svc.listApiKeys("A");
  assert.equal(listAfter.length, 0);
});

test("send gates: mailbox sends ignore an empty wallet but stop when locked; plan modules are enforced per sub-account", async () => {
  const { svc } = setup();
  await svc.startTrial("agency_A", { planId: "starter", card: GOOD });
  await svc.setWalletOptions("agency_A", { block_on_empty: true }); // $0 wallet that pauses sending
  await assert.rejects(svc.assertCanSend("s1"), /wallet balance is too low/i);
  await svc.assertCanSend("s1", { wallet: false }); // Gmail / Outlook mailbox: not the wallet's business
  await assert.rejects(svc.assertSubAccountModule("s1", "memberships", "Memberships"), /not included/);
  await assert.rejects(svc.assertSubAccountModule("s1", "ai_agents", "AI agents"), /not included/);
  await svc.setAddon("agency_A", "conversation_ai", true);
  await svc.assertSubAccountModule("s1", "ai_agents", "AI agents"); // the add-on unlocks AI agents on Starter
  await svc.cancelSubscription("agency_A");
  await assert.rejects(svc.assertCanSend("s1", { wallet: false }), /inactive/);
  await assert.rejects(svc.assertSubAccountModule("s1", "conversations", "Conversations"), /inactive/);
});

test("billing lock mirror: a trialing agency is open; a cancelled one is flagged for the Firestore rules", async () => {
  const { svc, db } = setup();
  await svc.startTrial("agency_A", { planId: "unlimited", card: GOOD });
  assert.equal(await svc.syncBillingLock("agency_A"), false);
  assert.equal(Boolean(db.store.get("Agency/A").billing_locked), false);
  await svc.cancelSubscription("agency_A");
  assert.equal(await svc.syncBillingLock("agency_A"), true);
  assert.equal(db.store.get("Agency/A").billing_locked, true);
  assert.equal(db.store.get("Agency/A").name, "Agency A", "only the lock fields are written");
});

test("SaaS: setup fee is charged at sign-up even with a free trial; a plan's own markup drives rebilling", async () => {
  const { svc, db } = setup();
  await onPlan(svc, "unlimited");
  await svc.subscribe("agency_A", { planId: "agency_pro", interval: "monthly" });
  await svc.connectStripe("agency_A", {});
  const plan = await svc.saveSaasPlan("A", { name: "Trial Gold", price_monthly_cents: 9900, trial_days: 14, setup_fee_cents: 5000, rebilling: { enabled: true, markup_percent: 50 } });
  await assert.rejects(svc.createSaasClient("A", { planId: plan.id, client: { name: "No Card Co", email: "n@x.com" } }), /payment method/);
  const res = await svc.createSaasClient("A", { planId: plan.id, interval: "monthly", client: { name: "Trial Co", email: "t@x.com" }, card: GOOD });
  assert.equal(res.invoice.total_cents, 5000, "setup fee billed now");
  assert.equal((await svc.getAccount(`sub_${res.sub_account_id}`)).status, "trialing");
  // Agency-wide rebilling is OFF, but this plan rebills at +50%.
  await svc.topUp("agency_A", { amountCents: 1000 });
  await svc.topUp(`sub_${res.sub_account_id}`, { amountCents: 1000 });
  const u = await svc.recordUsage({ accountId: res.sub_account_id, category: "email", units: 1000, ref: "SAAS1" });
  assert.equal(u.pay_key, `sub_${res.sub_account_id}`);
  assert.equal(u.charged_micros, 1012500); // 675000 x 1.5
  void db;
});

test("founding members: a free year with no card, limited seats", async () => {
  const { db, svc } = setup();
  db.store.set("BillingConfig/founding", { seats: 1, claimed: 0 });
  db.store.set("Agency/B", { name: "Agency B", owner_email: "o@b.com" });
  assert.equal((await svc.foundingOffer()).left, 1);
  const r = await svc.startTrial("agency_A", { planId: "unlimited", founding: true });
  assert.equal(r.account.status, "trialing");
  assert.equal(r.account.entitlements.trial_days_left, core.FOUNDING_DAYS);
  assert.equal((await svc.getAccount("agency_A")).founding_member, true);
  assert.equal((await svc.foundingOffer()).left, 0);
  await assert.rejects(svc.startTrial("agency_B", { planId: "unlimited", founding: true }), /founding-member places/);
});
