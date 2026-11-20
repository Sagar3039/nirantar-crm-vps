// Usage metering and wallet integrity: who pays the provider (D3), atomic usage posting (B4), overdraft controls (B10),
// failed-message credit-back, GSM-7 segments, ledger pagination / CSV, and the review fixes on auto-recharge, refunds and
// default payment methods. memoryDb has real transaction semantics (a transaction whose reads changed runs again), so
// the races here are real races.
// Run with: cd functions && node --test test/billing-metering.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../src/billing/core");
const { mock } = require("../src/billing/provider");
const { createBillingService } = require("../src/billing/service");
const { createRazorpayClient } = require("../src/billing/providers/razorpayClient");
const { createRazorpayProvider } = require("../src/billing/providers/razorpay");
const { handleRazorpayWebhook } = require("../src/billing/razorpayWebhook");
const { whoPays, emailAccountOf, twilioAccountOf, mergePolicy, describePolicy } = require("../src/billing/whoPays");
const { usageEventId, mergeUsageDocs, ROLLUP_SHARDS } = require("../src/billing/metering");
const { makeDb, pauseAfterRead } = require("./helpers/memoryDb");
const { fakeRazorpay } = require("./helpers/fakeRazorpay");

const T0 = Date.UTC(2026, 10, 1);
const DAY = core.DAY;
const USD = core.MICROS_PER_USD;
const quiet = { error: () => {}, warn: () => {}, log: () => {} };
const ALL_TELEPHONY = { platform_telephony: { sms_outbound: true, sms_inbound: true, mms_outbound: true, whatsapp: true, call_outbound: true, call_inbound: true, call_recording: true } };

const agencyDoc = (over = {}) => ({
  scope: "agency", owner_id: "A", agency_id: "A", currency: "usd", customer_id: "cus_A", plan_kind: "platform", plan_id: "unlimited",
  interval: "monthly", status: "active", current_period_start: T0, current_period_end: T0 + 30 * DAY, addons: {}, credit_cents: 0,
  wallet: { balance_micros: 0, auto_recharge: { enabled: false, threshold_cents: 1000, amount_cents: 2500 }, block_on_empty: true },
  rebilling: { enabled: false, markup_percent: 0 }, earnings_micros: 0, created_at: new Date(T0).toISOString(), ...over,
});
const subDoc = (over = {}) => ({
  scope: "subaccount", owner_id: "s1", agency_id: "A", currency: "usd", plan_kind: "platform", plan_id: null, status: "none",
  wallet: { balance_micros: 0, auto_recharge: { enabled: false, threshold_cents: 1000, amount_cents: 2500 }, block_on_empty: true },
  rebilling: { enabled: false, markup_percent: 0 }, earnings_micros: 0, created_at: new Date(T0).toISOString(), ...over,
});

function setup({ agency = {}, sub = null, policy = null, subAccount = {} } = {}) {
  const clock = { t: T0 };
  const db = makeDb({
    "Agency/A": { name: "Agency A", owner_email: "o@a.com" },
    "SubAccount/s1": { name: "Client One", agency_id: "A", ...subAccount },
    "BillingAccount/agency_A": agencyDoc(agency),
    ...(sub ? { "BillingAccount/sub_s1": subDoc(sub) } : {}),
    ...(policy ? { "BillingConfig/usage_policy": policy } : {}),
  });
  const svc = createBillingService({ db, provider: mock, clock: () => clock.t });
  return { db, svc, clock };
}
const wallet = (db, key = "agency_A") => db.store.get(`BillingAccount/${key}`).wallet.balance_micros;
const ledger = (db, key) => [...db.store.entries()].filter(([k, v]) => k.startsWith("WalletTransaction/") && v.account_key === key).map(([, v]) => v);
const events = (db) => [...db.store.entries()].filter(([k]) => k.startsWith("UsageEvent/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const fund = (db, key, micros) => { const a = db.store.get(`BillingAccount/${key}`); db.store.set(`BillingAccount/${key}`, { ...a, wallet: { ...a.wallet, balance_micros: micros } }); };

// ------------------------------------------------------------- who pays ----
test("who pays (D3): AI and premium actions are the platform's; email only on the platform key; telephony only when switched on and platform-managed", () => {
  const p = (cat, account, policy) => whoPays(cat, { account, policy: mergePolicy(policy) });
  assert.deepEqual([p("ai_agent").payer, p("ai_agent").billed], ["platform", true]);
  assert.equal(p("workflow_premium", "customer").billed, true, "a platform fee whatever the account");
  assert.deepEqual([p("email", "platform").billed, p("email", "customer").billed, p("email", null).billed], [true, false, false]);
  assert.equal(p("email", "customer").reason, "own_provider");
  for (const cat of ["sms_outbound", "sms_inbound", "mms_outbound", "whatsapp", "call_outbound", "call_inbound", "call_recording"]) {
    assert.equal(p(cat, "platform").billed, false, `${cat}: no platform telephony yet`);
    assert.equal(p(cat, "platform", ALL_TELEPHONY).billed, true, `${cat}: switched on, platform-managed numbers`);
    assert.equal(p(cat, "customer", ALL_TELEPHONY).billed, false, `${cat}: the customer's own Twilio is never billed`);
    assert.equal(p(cat, null, ALL_TELEPHONY).billed, false, `${cat}: unknown account is not billed`);
  }
  assert.equal(p("call_outbound", "platform", { platform_telephony: { call_outbound: "yes" } }).billed, false, "only an explicit true switches it on");
  // Whose account: env key / the unowned platform default = platform; anything an agency or sub-account saved = customer.
  assert.equal(emailAccountOf(null, { usedEnvKey: true }), "platform");
  assert.equal(emailAccountOf({ sub_account_id: "agency_default", api_key: "k" }), "platform");
  assert.equal(emailAccountOf({ sub_account_id: "agency_default", agency_id: "A", api_key: "k" }), "customer");
  assert.equal(emailAccountOf({ sub_account_id: "agency_default:A", api_key: "k" }), "customer");
  assert.equal(emailAccountOf({ sub_account_id: "s1", api_key: "k", api_key_inherited: true, api_key_source: "agency_default" }), "platform");
  assert.equal(emailAccountOf({ sub_account_id: "s1", api_key: "k", api_key_inherited: true, api_key_source: "agency_default:A", api_key_agency_id: "A" }), "customer");
  assert.deepEqual([twilioAccountOf({ account_sid: "AC1" }), twilioAccountOf({ platform_managed: true }), twilioAccountOf(null)], ["customer", "platform", null]);
  assert.deepEqual(describePolicy(["ai_agent", "email", "sms_outbound"]), { ai_agent: "wallet", email: "wallet_when_platform_email", sms_outbound: "own_provider" });
});

test("BYO usage is metered with charge 0 and never touches a wallet (no more LC Phone / LC Email rates on the customer's own accounts)", async () => {
  const { db, svc } = setup({ agency: { rebilling: { enabled: true, markup_percent: 0 } }, sub: {} });
  fund(db, "agency_A", 5 * USD);
  const r = await svc.recordUsage({ accountId: "s1", category: "sms_outbound", units: 3, ref: "SM_byo", account: "customer" });
  assert.deepEqual([r.billed, r.reason, r.charged_micros], [false, "own_provider", 0]);
  await svc.recordUsage({ accountId: "s1", category: "call_inbound", units: 4, ref: "CA_byo" }); // account unknown
  await svc.recordUsage({ accountId: "s1", category: "email", units: 10, ref: "EM_byo", account: "customer" });
  assert.equal(wallet(db), 5 * USD);
  assert.equal(wallet(db, "sub_s1"), 0);
  assert.equal(ledger(db, "agency_A").length + ledger(db, "sub_s1").length, 0, "no ledger rows for usage nobody pays the platform for");
  const ev = db.store.get(`UsageEvent/${usageEventId("SM_byo")}`);
  assert.deepEqual([ev.billed, ev.reason, ev.payer, ev.units, ev.charged_micros], [false, "own_provider", "customer", 3, 0]);
  const [u] = await svc.getUsage("A", { periods: 1 });
  assert.deepEqual(u.by_category.sms_outbound, { units: 3, cost_micros: 0 }, "units still reported");
  assert.deepEqual([u.by_category.call_inbound.units, u.by_category.email.units, u.total_micros], [4, 10, 0]);
  // A BYO send is never blocked by an empty wallet; a locked account still is.
  fund(db, "agency_A", 0);
  const gate = await svc.assertCanSend("s1", { service: "sms_outbound", account: "customer" });
  assert.deepEqual([gate.billed, gate.wallet_checked], [false, false]);
  await assert.rejects(svc.assertCanSend("s1", { service: "email", account: "platform" }), /wallet balance is too low/);
});

// ------------------------------------------------------------- B4 atomic ----
test("B4: duplicate callbacks at the same moment post once (voicemail + recording status for one RecordingSid)", async () => {
  const { db, svc } = setup({ policy: ALL_TELEPHONY });
  fund(db, "agency_A", USD);
  const rec = (n) => svc.recordUsage({ accountId: "s1", category: "call_recording", units: 2, ref: "rec:RE1", account: "platform", meta: { n } });
  const out = await Promise.all([rec(1), rec(2), rec(3), rec(4)]);
  assert.equal(out.filter((r) => r.event_id && !r.skipped).length, 1);
  assert.equal(out.filter((r) => r.skipped === "duplicate").length, 3);
  assert.equal(wallet(db), USD - 5000);
  assert.equal(ledger(db, "agency_A").length, 1);
  assert.equal(events(db).length, 1);
  // A retry long after is still a duplicate.
  assert.equal((await rec(5)).skipped, "duplicate");
  assert.equal(wallet(db), USD - 5000);
});

test("B4: a posting whose event read was overtaken retries and finds the duplicate; a top-up during it is not lost", async () => {
  const { db, svc } = setup({ agency: { rebilling: { enabled: true, markup_percent: 0 } }, sub: {} });
  fund(db, "agency_A", USD);
  fund(db, "sub_s1", USD);
  const gate = pauseAfterRead(db, "UsageEvent");
  const first = svc.recordUsage({ accountId: "s1", category: "email", units: 100, ref: "EM_race", account: "platform" });
  await gate.reached;
  gate.restore(); // everything else runs normally now
  const second = await svc.recordUsage({ accountId: "s1", category: "email", units: 100, ref: "EM_race", account: "platform" });
  await svc.adjustWallet("agency_A", { amountMicros: 2 * USD, description: "top-up during the posting" });
  gate.release();
  const a = await first;
  assert.equal([a, second].filter((r) => r.skipped === "duplicate").length, 1);
  assert.equal(wallet(db), 3 * USD - 67500, "one debit, and the concurrent credit kept");
  assert.equal(wallet(db, "sub_s1"), USD - 67500);
  assert.equal(ledger(db, "agency_A").filter((t) => t.type === "usage").length, 1);
});

test("B4: agency debit, client debit and earnings move together or not at all", async () => {
  const { db, svc } = setup({ agency: { plan_id: "agency_pro", rebilling: { enabled: true, markup_percent: 100 } }, sub: {} });
  fund(db, "agency_A", USD);
  fund(db, "sub_s1", 1000); // cannot pay a $0.02 AI reply at +100%
  await assert.rejects(svc.authorizeUsage({ accountId: "s1", category: "ai_agent", originKey: "ai:x1" }), (e) => e.code === "resource-exhausted");
  assert.deepEqual([wallet(db), wallet(db, "sub_s1"), db.store.get("BillingAccount/agency_A").earnings_micros], [USD, 1000, 0], "nothing moved");
  assert.equal(events(db).length, 0, "no event without its debits");
  fund(db, "sub_s1", USD);
  const r = await svc.authorizeUsage({ accountId: "s1", category: "ai_agent", originKey: "ai:x1" });
  assert.deepEqual([r.charged_micros, r.base_micros, r.pay_key], [40000, 20000, "sub_s1"]);
  assert.deepEqual([wallet(db), wallet(db, "sub_s1"), db.store.get("BillingAccount/agency_A").earnings_micros], [USD - 20000, USD - 40000, 20000]);
});

test("B4: roll-ups go to shards after the posting, idempotently; a burst does not contend on one document", async () => {
  const { db, svc } = setup();
  fund(db, "agency_A", 10 * USD);
  await Promise.all(Array.from({ length: 40 }, (_, i) => svc.recordUsage({ accountId: "s1", category: "email", units: 1, ref: `EM_${i}`, account: "platform" })));
  const shards = [...db.store.keys()].filter((k) => k.startsWith("BillingUsage/agency_A_202611_s"));
  assert.ok(shards.length > 1 && shards.length <= ROLLUP_SHARDS, `${shards.length} shards`);
  assert.equal(db.store.has("BillingUsage/agency_A_202611"), false, "the legacy single document is no longer written");
  let [u] = await svc.getUsage("A", { periods: 1 });
  assert.deepEqual([u.by_category.email.units, u.total_micros, u.by_account.s1.units], [40, 40 * 675, 40]);
  // Rolling an event up again adds nothing.
  for (const e of events(db).slice(0, 5)) await svc.metering.rollup(e.id);
  [u] = await svc.getUsage("A", { periods: 1 });
  assert.equal(u.total_micros, 40 * 675);
  // Legacy month documents are still counted alongside the shards.
  db.store.set("BillingUsage/agency_A_202611", { total_micros: 1000, base_micros: 1000, by_category: { email: { units: 2, cost_micros: 1000 } }, by_account: {} });
  [u] = await svc.getUsage("A", { periods: 1 });
  assert.deepEqual([u.by_category.email.units, u.total_micros], [42, 40 * 675 + 1000]);
  assert.deepEqual(mergeUsageDocs("202611", [null, { total_micros: 5, by_account: { s9: { units: 1, cost_micros: 5, by_category: { email: { units: 1, cost_micros: 5 } } } } }]).by_account.s9.by_category.email, { units: 1, cost_micros: 5 });
});

test("B4: contention never drops billing - retried, then queued for the sweep, which posts it once", async () => {
  const { db, svc } = setup();
  fund(db, "agency_A", USD);
  const real = db.runTransaction;
  let fail = 3;
  db.runTransaction = (fn, o) => (fail-- > 0 ? Promise.reject(Object.assign(new Error("ABORTED: too much contention on these documents."), { code: 10 })) : real(fn, o));
  const r = await svc.recordUsage({ accountId: "s1", category: "email", units: 10, ref: "EM_busy", account: "platform" });
  db.runTransaction = real;
  assert.equal(r.queued, true);
  assert.equal(db.store.get(`UsageEvent/${usageEventId("EM_busy")}`).status, "queued");
  assert.equal(wallet(db), USD, "nothing moved yet");
  assert.equal((await svc.recordUsage({ accountId: "s1", category: "email", units: 10, ref: "EM_busy", account: "platform" })).skipped, "duplicate", "a provider retry while queued is not a second charge");
  const swept = await svc.sweepUsage();
  assert.equal(swept.usage.posted, 1);
  assert.equal(wallet(db), USD - 6750);
  assert.equal(db.store.get(`UsageEvent/${usageEventId("EM_busy")}`).status, "posted");
  assert.equal((await svc.sweepUsage()).usage.posted, 0, "posted once");
  const [u] = await svc.getUsage("A", { periods: 1 });
  assert.equal(u.total_micros, 6750);
  // When even the queue write fails, a prepaid send is refused (never sent unbilled).
  db.runTransaction = () => Promise.reject(Object.assign(new Error("UNAVAILABLE"), { code: 14 }));
  const col = db.collection;
  db.collection = (n) => { const c = col(n); return n !== "UsageEvent" ? c : { ...c, doc: (id) => ({ ...c.doc(id), create: async () => { throw Object.assign(new Error("UNAVAILABLE"), { code: 14 }); } }) }; };
  await assert.rejects(svc.metering.post({ accountId: "s1", category: "email", units: 1, ref: "EM_down", account: "platform" }, { mode: "authorize" }), (e) => e.code === "unavailable");
  db.runTransaction = real;
  db.collection = col;
});

// ----------------------------------------------------------- B10 floors ----
test("B10: outbound usage never takes a wallet below zero (shortfall recorded); inbound usage is always recorded", async () => {
  const { db, svc } = setup({ policy: ALL_TELEPHONY });
  fund(db, "agency_A", 3000);
  const out = await svc.recordUsage({ accountId: "s1", category: "email", units: 10, ref: "EM_floor", account: "platform" });
  assert.deepEqual([wallet(db), out.uncollected_micros], [0, 6750 - 3000]);
  assert.equal(db.store.get(`UsageEvent/${usageEventId("EM_floor")}`).uncollected_micros, 3750);
  await svc.recordUsage({ accountId: "s1", category: "sms_inbound", units: 1, ref: "in:SM_in", account: "platform" });
  assert.equal(wallet(db), -7900, "inbound cannot be refused: recorded in full");
  // A wallet the platform extends credit to (spend block off) may go negative for outbound too.
  const a = db.store.get("BillingAccount/agency_A");
  db.store.set("BillingAccount/agency_A", { ...a, wallet: { ...a.wallet, block_on_empty: false } });
  await svc.recordUsage({ accountId: "s1", category: "email", units: 1, ref: "EM_credit", account: "platform" });
  assert.equal(wallet(db), -7900 - 675);
});

test("B10: prepaid sends - refused when the wallet cannot cover them, captured once, given back when the send fails", async () => {
  const { db, svc } = setup();
  fund(db, "agency_A", 1000);
  await assert.rejects(svc.authorizeUsage({ accountId: "s1", category: "ai_agent", originKey: "ai:a1" }), /wallet balance is too low/);
  fund(db, "agency_A", 50000);
  const t = await svc.authorizeUsage({ accountId: "s1", category: "ai_agent", originKey: "ai:a1" });
  assert.equal(t.status, "authorized");
  assert.equal(wallet(db), 30000, "taken before the model call");
  const cap = await svc.recordUsage({ accountId: "s1", category: "ai_agent", ref: "ai:a1", account: "platform", providerRef: "msg_1" });
  assert.equal(cap.captured, true);
  assert.equal(wallet(db), 30000, "capture moves no money");
  assert.equal((await svc.authorizeUsage({ accountId: "s1", category: "ai_agent", originKey: "ai:a1" })).skipped, "duplicate", "a retry of the same step is not charged again");
  const t2 = await svc.authorizeUsage({ accountId: "s1", category: "email", units: 2, originKey: "email:x", account: "platform" });
  assert.equal(wallet(db), 30000 - 1350);
  await svc.voidUsage(t2.ref, { reason: "provider_rejected" });
  await svc.voidUsage(t2.ref, { reason: "provider_rejected" });
  assert.equal(wallet(db), 30000, "given back once");
  assert.equal(ledger(db, "agency_A").filter((r) => r.type === "usage_refund").length, 1);
  const [u] = await svc.getUsage("A", { periods: 1 });
  assert.deepEqual([u.by_category.ai_agent.units, u.by_category.email?.units || 0], [1, 0], "a voided send leaves the usage totals");
  // A customer-paid send needs no prepay.
  assert.equal(await svc.authorizeUsage({ accountId: "s1", category: "email", originKey: "email:byo", account: "customer" }), null);
});

test("B10: the premium action add-on gate, then a prepaid charge that an empty wallet refuses", async () => {
  const { db, svc } = setup();
  await assert.rejects(svc.meterPremiumAction("s1", "wf:r1:n1:0"), /add-on/);
  const a = db.store.get("BillingAccount/agency_A");
  db.store.set("BillingAccount/agency_A", { ...a, addons: { workflow_premium: { added_at: "x" } } });
  await assert.rejects(svc.meterPremiumAction("s1", "wf:r1:n1:0"), /wallet balance is too low/);
  fund(db, "agency_A", 20000);
  assert.equal((await svc.meterPremiumAction("s1", "wf:r1:n1:0")).charged_micros, 10000);
  assert.equal((await svc.meterPremiumAction("s1", "wf:r1:n1:0")).skipped, "duplicate");
  assert.equal(wallet(db), 10000);
});

test("B10: paused, pending-deletion and locked sub-accounts cannot send, even on their own provider", async () => {
  for (const life of ["paused", "pending_deletion"]) {
    const { svc } = setup({ subAccount: { lifecycle_status: life } });
    await assert.rejects(svc.assertCanSend("s1", { wallet: false }), life === "paused" ? /paused/ : /scheduled for deletion/);
    await assert.rejects(svc.assertCanSend("s1", { service: "sms_outbound", account: "customer" }));
    await assert.rejects(svc.callGate("s1", { account: "customer" }));
  }
  const { svc } = setup({ agency: { status: "canceled", terminated_at: T0 } });
  await assert.rejects(svc.assertCanSend("s1", { service: "sms_outbound", account: "customer" }), /inactive/);
});

test("B10: voice - customer-paid calls get no limit; platform-paid calls need a funded wallet and get timeLimit from the balance", async () => {
  const { db, svc } = setup({ policy: ALL_TELEPHONY, agency: { rebilling: { enabled: true, markup_percent: 0 } }, sub: {} });
  assert.deepEqual(await svc.callGate("s1", { account: "customer" }), { time_limit_s: null, billed: false });
  await assert.rejects(svc.callGate("s1", { account: "platform" }), (e) => e.code === "resource-exhausted");
  fund(db, "agency_A", 10 * USD);
  fund(db, "sub_s1", 18000 * 3 + 100); // 3 minutes at $0.018 (rebilled at cost): the client wallet runs out first
  assert.deepEqual(await svc.callGate("s1", { account: "platform" }), { time_limit_s: 180, billed: true });
  fund(db, "sub_s1", 100 * USD);
  assert.equal((await svc.callGate("s1", { account: "platform" })).time_limit_s, 4 * 60 * 60, "capped at 4 hours");
});

test("B10: a cached OK cannot overspend - reused at most as often as the wallet could pay at check time", async () => {
  const path = require("node:path");
  const db = makeDb({ "Agency/A": { name: "A" }, "SubAccount/s1": { agency_id: "A" }, "BillingAccount/agency_A": agencyDoc({ wallet: { balance_micros: 3 * 675, block_on_empty: true, auto_recharge: { enabled: false } } }) });
  const abs = require.resolve(path.join(__dirname, "../src/lib/admin"));
  const prev = require.cache[abs];
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: { db, admin: { auth: () => ({}), storage: () => ({ bucket: () => ({}) }) } } };
  delete require.cache[require.resolve("../src/billing/hooks")];
  const hooks = require("../src/billing/hooks");
  try {
    const opts = { service: "email", account: "platform", units: 1 };
    await hooks.checkCanSend("s1", opts); // checks the wallet: 3 emails affordable
    fund(db, "agency_A", 0); // spent elsewhere
    let passed = 0;
    for (let i = 0; i < 10; i++) { try { await hooks.checkCanSend("s1", opts); passed++; } catch { break; } }
    assert.equal(passed, 2, "two more cached passes (3 affordable), then the empty wallet is seen");
    // Lock-only checks (no wallet) are cached as before.
    await hooks.checkCanSend("s1", { wallet: false });
    const sub = db.store.get("SubAccount/s1");
    db.store.set("SubAccount/s1", { ...sub, lifecycle_status: "paused" });
    await hooks.checkCanSend("s1", { wallet: false });
    // Prepaid path: refused with the user-facing message.
    await assert.rejects(hooks.checkCanSend("s1", { ...opts, originKey: "email:o1" }), /paused/);
  } finally {
    if (prev) require.cache[abs] = prev; else delete require.cache[abs];
    delete require.cache[require.resolve("../src/billing/hooks")];
  }
});

test("rebilling is re-checked against the plan (02-D13) and the sub-account wallet flag follows a SaaS plan override (02-D14)", async () => {
  const { db, svc } = setup({ agency: { plan_id: "unlimited", rebilling: { enabled: true, markup_percent: 50 } }, sub: {} });
  let p = await svc.payerFor("s1");
  assert.deepEqual([p.rebill, p.markupPercent], [true, 0], "Unlimited rebills at cost only");
  const a = db.store.get("BillingAccount/agency_A");
  db.store.set("BillingAccount/agency_A", { ...a, plan_id: "starter" });
  p = await svc.payerFor("s1");
  assert.equal(p.rebill, false, "a downgraded agency stops rebilling at once");
  db.store.set("BillingAccount/agency_A", { ...a, plan_id: "agency_pro", rebilling: { enabled: false, markup_percent: 0 } });
  db.store.set("SaasPlan/sp1", { agency_id: "A", name: "Gold", rebilling: { enabled: true, markup_percent: 25 }, features: { conversations: true } });
  db.store.set("BillingAccount/sub_s1", subDoc({ plan_kind: "saas", saas_plan_id: "sp1", status: "active", current_period_end: T0 + 30 * DAY }));
  p = await svc.payerFor("s1");
  assert.deepEqual([p.rebill, p.markupPercent], [true, 25]);
  assert.equal((await svc.getAccess({ agencyId: "A", accountId: "s1" })).agency_rebilling, true, "the sub-account sees its own wallet");
});

// ------------------------------------------------- failed SMS credit-back ----
test("a failed / undelivered message is credited back once when the platform paid; a BYO one just leaves the totals", async () => {
  const { db, svc } = setup({ policy: ALL_TELEPHONY });
  fund(db, "agency_A", USD);
  await svc.recordUsage({ accountId: "s1", category: "sms_outbound", units: 2, ref: "SM_fail", account: "platform", providerRef: "SM_fail" });
  assert.equal(wallet(db), USD - 15800);
  assert.equal((await svc.refundFailedMessage("s2", "SM_fail")).ignored, "unknown_message", "another sub-account's callback changes nothing");
  await svc.refundFailedMessage("s1", "SM_fail", "undelivered");
  await svc.refundFailedMessage("s1", "SM_fail", "failed");
  assert.equal(wallet(db), USD);
  assert.equal(db.store.get(`UsageEvent/${usageEventId("SM_fail")}`).void_reason, "provider_undelivered");
  // A prepaid platform SMS is found through its provider ref.
  const t = await svc.authorizeUsage({ accountId: "s1", category: "sms_outbound", units: 1, originKey: "sms:o1", account: "platform" });
  await svc.recordUsage({ accountId: "s1", category: "sms_outbound", units: 1, ref: t.ref, account: "platform", providerRef: "SM_pre" });
  assert.equal(wallet(db), USD - 7900);
  await svc.refundFailedMessage("s1", "SM_pre", "failed");
  assert.equal(wallet(db), USD);
  await svc.recordUsage({ accountId: "s1", category: "sms_outbound", units: 1, ref: "SM_byo", account: "customer", providerRef: "SM_byo" });
  await svc.refundFailedMessage("s1", "SM_byo", "failed");
  const [u] = await svc.getUsage("A", { periods: 1 });
  assert.equal(u.by_category.sms_outbound.units, 0);
});

// ------------------------------------------------------------- segments ----
test("SMS segments: GSM-7 extension characters count twice, accents outside GSM-7 and emoji switch to UCS-2", () => {
  const s = core.smsSegments;
  assert.equal(s("a".repeat(160)), 1);
  assert.equal(s("a".repeat(161)), 2);
  assert.equal(s("€".repeat(80)), 1, "80 x 2 septets = 160");
  assert.equal(s("€".repeat(81)), 2);
  assert.equal(s(`${"a".repeat(159)}{`), 2, "an extension character that does not fit");
  assert.equal(s(`${"a".repeat(152)}€${"a".repeat(152)}`), 3, "306 septets, but the escape pair at the part boundary is not split");
  assert.equal(core.smsEncoding("Ça va? è é ü ñ"), "gsm7");
  assert.equal(core.smsEncoding("á"), "ucs2", "á is Latin-1 but not GSM-7 (was counted as GSM)");
  assert.equal(s("á".repeat(71)), 2);
  assert.equal(s("😀".repeat(35)), 1, "35 emoji = 70 UTF-16 units");
  assert.equal(s("😀".repeat(36)), 2);
  assert.equal(s("नमस्ते".repeat(20)), 2);
  assert.equal(s(""), 1);
});

// --------------------------------------------------------------- ledger ----
test("ledger: newest first, paginated past 1,000 rows, nothing dropped; CSV export; sub-account viewers never see the agency's cost", async () => {
  const { db, svc } = setup();
  for (let i = 0; i < 1105; i++) {
    db.store.set(`WalletTransaction/t${String(i).padStart(5, "0")}`, {
      account_key: "sub_s1", type: "usage", description: i === 7 ? "Line, with \"quotes\"" : `Usage ${i}`, category: "email", units: 1,
      amount_micros: -675, balance_after_micros: -675 * (i + 1), base_micros: 600, rebilled: true,
      created_at: new Date(T0 + Math.floor(i / 3) * 1000).toISOString(), // equal timestamps: ties broken by id
    });
  }
  db.store.set("WalletTransaction/other", { account_key: "agency_A", type: "usage", amount_micros: -1, created_at: new Date(T0 + DAY).toISOString() });
  const seen = [];
  let cursor = null;
  do {
    const page = await svc.listLedger("sub_s1", { limit: 400, cursor, hideAgencyCost: true });
    seen.push(...page.transactions);
    cursor = page.next_cursor;
  } while (cursor);
  assert.equal(seen.length, 1105);
  assert.equal(new Set(seen.map((t) => t.id)).size, 1105, "no row twice");
  assert.equal(seen[0].id, "t01104", "newest first");
  assert.ok(seen.every((t, i) => i === 0 || seen[i - 1].created_at >= t.created_at));
  assert.ok(seen.every((t) => !("base_micros" in t) && !("rebilled" in t)), "agency cost hidden");
  assert.equal((await svc.listLedger("sub_s1", { limit: 5 })).transactions[0].base_micros, 600, "the agency sees it");
  await assert.rejects(svc.listLedger("sub_s1", { cursor: "not-a-cursor" }), /cursor/);
  const csv = await svc.exportLedgerCsv("sub_s1", { hideAgencyCost: true });
  const lines = csv.csv.trim().split("\n");
  assert.equal(lines.length, 1106);
  assert.equal(lines[0], "date,type,description,category,units,amount,balance_after,currency,reference");
  assert.ok(csv.csv.includes('"Line, with ""quotes"""'));
  assert.ok(lines[1].includes(",-0.000675,"));
  assert.ok((await svc.exportLedgerCsv("sub_s1")).csv.split("\n")[0].endsWith(",base_cost"));
});

// ------------------------------------------------- review fixes (engine) ----
function setupRp() {
  const clock = { t: T0 };
  const rp = fakeRazorpay({ now: () => clock.t });
  const client = createRazorpayClient({ keyId: rp.keyId, keySecret: rp.keySecret, fetchImpl: rp.fetch, sleep: async () => {} });
  const provider = createRazorpayProvider({ keyId: rp.keyId, keySecret: rp.keySecret, webhookSecret: rp.webhookSecret, client, clock: () => clock.t });
  const db = makeDb({
    "Agency/A": { name: "Agency A", owner_email: "o@a.com" }, "SubAccount/s1": { name: "Client One", agency_id: "A" },
    "BillingConfig/prices": { INR: { starter: { month: 800000, year: 8000000 }, unlimited: { month: 1200000, year: 12000000 }, agency_pro: { month: 2000000, year: 20000000 }, addons: { workflow_premium: 50000, conversation_ai: 300000 }, pause: 150000, wallet: { topup_min: 50000, topup_max: 1500000 }, usage: { email: 500 } } },
  });
  const svc = createBillingService({ db, provider, clock: () => clock.t });
  const hook = (body) => { const { rawBody, headers } = rp.signed(body); return handleRazorpayWebhook({ rawBody, headers, provider, svc, db, clock: () => clock.t, logger: quiet }); };
  return { clock, rp, provider, db, svc, hook };
}
async function addMandate(ctx, key = "agency_A") {
  const { checkout } = await ctx.svc.startPaymentMethodSetup(key, { method: "card" });
  return ctx.svc.completePaymentMethodSetup(key, ctx.rp.payCheckout(checkout.order_id, { method: "card" }));
}

test("auto-recharge: an uncertain error keeps the slot, and the next run re-drives the SAME attempt (one debit, credited once)", async () => {
  const ctx = setupRp();
  await addMandate(ctx);
  await ctx.svc.setAutoRecharge("agency_A", { enabled: true, threshold_cents: 100000, amount_cents: 500000 });
  // Razorpay creates the payment, then the answer is lost (503 on a POST is never retried by the client).
  const auth = `Basic ${Buffer.from(`${ctx.rp.keyId}:${ctx.rp.keySecret}`).toString("base64")}`;
  let tripped = false;
  ctx.rp.failNext(({ method, path, body }) => {
    if (tripped || method !== "POST" || path !== "/payments/create/recurring") return null;
    tripped = true;
    return async () => {
      await ctx.rp.fetch(`https://api.razorpay.com/v1${path}`, { method, body: JSON.stringify(body), headers: { Authorization: auth, "Content-Type": "application/json" } });
      return { ok: false, status: 503, text: async () => JSON.stringify({ error: { code: "SERVER_ERROR", description: "upstream timeout" } }) };
    };
  });
  const r1 = await ctx.svc.maybeAutoRecharge("agency_A");
  ctx.rp.clearFail();
  assert.deepEqual([r1.recharged, r1.uncertain], [false, true]);
  const acc1 = await ctx.svc.getAccount("agency_A");
  const slot = acc1.auto_recharge_state.pending_invoice;
  assert.ok(slot, "the slot is kept");
  assert.equal(acc1.auto_recharge_state.failures || 0, 0, "an uncertain answer is not a failure");
  const debits = () => [...ctx.rp.state.payments.values()].filter((p) => p.recurring).length;
  assert.equal(debits(), 1);
  // Before the fix: freed slot + back-off -> a NEW invoice 10 minutes later -> a second debit.
  ctx.clock.t += 11 * 60 * 1000;
  await ctx.svc.maybeAutoRecharge("agency_A");
  await ctx.svc.sweepUsage(); // the sweep re-drives too
  assert.equal(debits(), 1, "no second debit");
  assert.equal((await ctx.svc.getAccount("agency_A")).auto_recharge_state.pending_invoice, slot, "same invoice, same attempt key");
  const payments = [...ctx.rp.state.payments.values()].filter((p) => p.recurring);
  assert.equal(payments.length, 1);
  await ctx.hook(ctx.rp.settle(payments[0].id, "captured"));
  assert.equal((await ctx.svc.getAccount("agency_A")).wallet.balance_micros, 500000 * core.MICROS_PER_CENT, "₹5,000 credited once");
});

test("auto-recharge: after a failure and its back-off, the sweep retries even though no debit comes (Razorpay)", async () => {
  const ctx = setupRp();
  await addMandate(ctx);
  await ctx.svc.setAutoRecharge("agency_A", { enabled: true, threshold_cents: 100000, amount_cents: 500000 });
  ctx.rp.failNext(({ method, path }) => (method === "POST" && path === "/payments/create/recurring"
    ? { ok: false, status: 400, text: async () => JSON.stringify({ error: { code: "BAD_REQUEST_ERROR", description: "Payment failed", reason: "payment_failed" } }) } : null));
  const r = await ctx.svc.maybeAutoRecharge("agency_A");
  ctx.rp.clearFail();
  assert.equal(r.recharged, false);
  const st = (await ctx.svc.getAccount("agency_A")).auto_recharge_state;
  assert.deepEqual([st.failures, st.pending_invoice], [1, null]);
  assert.equal((await ctx.svc.sweepUsage()).recharge.tried, 0, "still backing off");
  ctx.clock.t = st.next_attempt_at + 1;
  const sw = await ctx.svc.sweepUsage();
  assert.equal(sw.recharge.tried, 1);
  assert.equal(ctx.rp.count("POST", "/payments/create/recurring"), 2, "retried once the back-off is over");
});

test("refunds: only for paid invoices, monotonic, floored at zero; an admin refund holds the money first", async () => {
  const ctx = setupRp();
  const { svc, rp, provider, db } = ctx;
  await svc.ensureAccount("agency_A");
  const { checkout, invoice_id: invId } = await svc.startTopUp("agency_A", { amountMinor: 200000 });
  // A refund before the payment is recorded: retried later (the webhook answers 500), nothing applied.
  const early = await ctx.hook(rp.event("refund.processed", { refund: { id: "rfnd_early", entity: "refund", amount: 1000, payment_id: "pay_unknown", status: "processed" }, payment: { id: "pay_unknown" } }));
  assert.equal(early.status, 200, "unknown payment: ignored");
  const paid = rp.payCheckout(checkout.order_id, { method: "upi" });
  await svc.completeTopUp("agency_A", paid);
  assert.equal(wallet(db), 200000 * core.MICROS_PER_CENT);
  // Unpaid (void) invoice: noted for review, no wallet movement, status untouched.
  db.store.set("BillingInvoice/inv_void", { account_key: "agency_A", type: "wallet_topup", status: "void", total_minor: 1000, provider_charge_id: "pay_v" });
  const v = await svc.recordRefund({ invoiceId: "inv_void", refundId: "rf_v", amountMinor: 1000, status: "failed", source: "webhook" });
  assert.equal(v.ignored, "not_paid");
  assert.equal(db.store.get("BillingInvoice/inv_void").status, "void", "a refund.failed no longer marks it paid");
  db.store.set("BillingInvoice/inv_pending", { account_key: "agency_A", type: "wallet_topup", status: "pending", total_minor: 1000 });
  await assert.rejects(svc.recordRefund({ invoiceId: "inv_pending", refundId: "rf_p", amountMinor: 1000, source: "webhook" }), /retried later/);
  // Dashboard refund larger than what is left: debited to zero, the rest recorded as unrecovered.
  await svc.adjustWallet("agency_A", { amountMicros: -150000 * core.MICROS_PER_CENT });
  const dash = await provider.refund({ paymentId: paid.razorpay_payment_id, amountMinor: 80000, idempotencyKey: "dashboard_refund_big" });
  const evt = () => rp.event("refund.processed", { refund: rp.state.refunds.get(dash.refundId), payment: rp.state.payments.get(paid.razorpay_payment_id) });
  await ctx.hook(evt());
  assert.equal(wallet(db), 0, "never below zero");
  const entry = db.store.get(`BillingInvoice/${invId}`).refunds[dash.refundId];
  assert.deepEqual([entry.debited_micros, entry.unrecovered_micros], [50000 * core.MICROS_PER_CENT, 30000 * core.MICROS_PER_CENT]);
  // Monotonic: a late "pending" after "succeeded" changes nothing.
  assert.equal((await svc.recordRefund({ invoiceId: invId, refundId: dash.refundId, amountMinor: 80000, status: "pending", source: "webhook" })).already, true);
  assert.equal(db.store.get(`BillingInvoice/${invId}`).refunds[dash.refundId].status, "succeeded");
  // It failed after all: only what was taken goes back.
  await svc.recordRefund({ invoiceId: invId, refundId: dash.refundId, status: "failed", source: "webhook" });
  assert.equal(wallet(db), 50000 * core.MICROS_PER_CENT);
  assert.equal((await svc.recordRefund({ invoiceId: invId, refundId: dash.refundId, status: "succeeded", source: "webhook" })).already, true, "failed is final");
  // Admin refund: the hold takes the money in the same transaction as the check, so it cannot be spent meanwhile.
  const out = await svc.refundSubscription(invId, { amountCents: 30000 });
  assert.equal(out.refunded_cents, 30000);
  assert.equal(wallet(db), 20000 * core.MICROS_PER_CENT);
  await ctx.hook(rp.event("refund.processed", { refund: rp.state.refunds.get(out.refund_id), payment: rp.state.payments.get(paid.razorpay_payment_id) }));
  assert.equal(wallet(db), 20000 * core.MICROS_PER_CENT, "the webhook for the admin refund moves nothing more");
  assert.deepEqual(db.store.get(`BillingInvoice/${invId}`).refund_holds, {});
  // The provider refuses: the hold goes back.
  const realRefund = provider.refund;
  provider.refund = async () => { throw Object.assign(new Error("Razorpay is down"), { retryable: true }); };
  await assert.rejects(svc.refundSubscription(invId, { amountCents: 10000 }), /down/);
  provider.refund = realRefund;
  assert.equal(wallet(db), 20000 * core.MICROS_PER_CENT);
});

test("refunds: a webhook that overtakes the admin call consumes the open hold instead of debiting again", async () => {
  const ctx = setupRp();
  const { svc, rp, provider, db } = ctx;
  await svc.ensureAccount("agency_A");
  const { checkout, invoice_id: invId } = await svc.startTopUp("agency_A", { amountMinor: 100000 });
  const paid = rp.payCheckout(checkout.order_id, { method: "upi" });
  await svc.completeTopUp("agency_A", paid);
  const realRefund = provider.refund.bind(provider);
  provider.refund = async (args) => {
    const r = await realRefund(args);
    await ctx.hook(rp.event("refund.processed", { refund: rp.state.refunds.get(r.refundId), payment: rp.state.payments.get(paid.razorpay_payment_id) }));
    return r;
  };
  await svc.refundSubscription(invId, { amountCents: 40000 });
  provider.refund = realRefund;
  assert.equal(wallet(db), 60000 * core.MICROS_PER_CENT, "debited once");
  assert.equal(db.store.get(`BillingInvoice/${invId}`).refunded_cents, 40000);
});

test("default payment method: only the flag changes, so a token revoked meanwhile stays revoked", async () => {
  const ctx = setupRp();
  const { svc, db } = ctx;
  const first = await addMandate(ctx);
  const second = await addMandate(ctx);
  const [pmA, pmB] = [first.paymentMethod.id, second.paymentMethod.id];
  const gate = pauseAfterRead(db, "BillingPaymentMethod", { skip: 1 }); // getPaymentMethod, then the listing
  const p = svc.setDefaultPaymentMethod("agency_A", pmA);
  await gate.reached;
  gate.restore();
  const tokenB = db.store.get(`BillingPaymentMethod/${pmB}`).provider_id;
  await svc.processProviderEvent({ type: "payment_method.revoked", provider: "razorpay", tokenId: tokenB, tokenStatus: "cancelled" });
  gate.release();
  await p;
  const b = db.store.get(`BillingPaymentMethod/${pmB}`);
  assert.deepEqual([b.status, b.is_default], ["inactive", false], "the stale listing did not bring it back");
  assert.equal(db.store.get(`BillingPaymentMethod/${pmA}`).is_default, true);
  await assert.rejects(svc.setDefaultPaymentMethod("agency_A", pmB), /cancelled or revoked/);
});
