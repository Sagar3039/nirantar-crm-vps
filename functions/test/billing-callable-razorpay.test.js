// The `billing` callable with BILLING_PROVIDER=razorpay: the exact action contract the UI codes against
// (payment_method_setup_*, top_up_*, invoice_pay_*, summary.provider, catalog) and who may call it.
// Razorpay is the stateful fake in helpers/fakeRazorpay.js, installed as global fetch. No network.
// Run with: cd functions && node --test test/billing-callable-razorpay.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");
const { fakeRazorpay } = require("./helpers/fakeRazorpay");

const rp = fakeRazorpay({ keyId: "rzp_test_Callable1", keySecret: "callable_secret", now: () => Date.now() });
globalThis.fetch = rp.fetch;
Object.assign(process.env, { BILLING_PROVIDER: "razorpay", RAZORPAY_KEY_ID: rp.keyId, RAZORPAY_KEY_SECRET: rp.keySecret });
delete process.env.GCLOUD_PROJECT;

const db = makeDb();
const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };
stubMod("src/lib/admin", { admin: { auth: () => ({}), storage: () => ({ bucket: () => ({}) }) }, db });
stubMod("src/lib/rateLimit", { enforceRateLimit: async () => {} });

const { billing } = require("../src/billing/api");

const call = (uid, data) => billing.run({ auth: { uid, token: {} }, data });
const put = (k, v) => db.store.set(k, JSON.parse(JSON.stringify(v)));
const PRICES = { INR: { solo: { month: 600000, year: 6000000 }, team: { month: 1200000, year: 12000000 }, agency: { month: 1400000, year: 14000000 }, enterprise: { month: 1400000, year: 14000000 }, starter: { month: 800000, year: 8000000 }, unlimited: { month: 1200000, year: 12000000 }, agency_pro: { month: 1400000, year: 14000000 }, addons: { workflow_premium: 50000, conversation_ai: 300000 }, pause: 150000, wallet: { topup_min: 50000, topup_max: 1500000 } } };

test.before(() => {
  put("Agency/A", { name: "Agency A", owner_email: "o@a.com" });
  put("Agency/B", { name: "Agency B", owner_email: "o@b.com" });
  put("SubAccount/S1", { name: "One", agency_id: "A" });
  put("Users/pa", { role: "platform_admin", status: "active" });
  put("Users/ownerA", { role: "agency_owner", status: "active", agency_id: "A" });
  put("Users/ownerB", { role: "agency_owner", status: "active", agency_id: "B" });
  put("Users/subAdmin", { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["S1"] });
  put("Users/staffA", { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["S1"] });
  put("BillingConfig/prices", PRICES);
});

test("catalog and summary describe the provider; the sandbox is refused when payments are real", async () => {
  const cat = await call("ownerA", { action: "catalog" });
  assert.equal(cat.payment_mode, "razorpay");
  assert.equal(cat.currency, "INR", "plan / add-on prices below are INR paise");
  assert.deepEqual(cat.test_cards, []);
  assert.deepEqual(cat.provider, { name: "razorpay", keyId: "rzp_test_Callable1", currency: "INR", live: false, mode: "test", configured: true, warning: null });
  assert.deepEqual(cat.prices.plans.starter, { monthly: 800000, yearly: 8000000 });
  assert.equal(cat.prices.complete, true);
  const starter = cat.plans.find((p) => p.id === "starter");
  assert.deepEqual([starter.price_monthly, starter.price_yearly, starter.name], [800000, 8000000, "Starter"]);
  assert.equal(cat.addons.find((a) => a.id === "conversation_ai").price_monthly, 300000);
  assert.equal(cat.rate_card.sms_outbound.micros, null, "no INR usage rate set: not shown as a USD number");
  const sum = await call("ownerA", { action: "summary" });
  assert.deepEqual(sum.provider, { name: "razorpay", keyId: "rzp_test_Callable1", currency: "INR", live: false, mode: "test", configured: true, warning: null }, "top level");
  assert.deepEqual(sum.account.provider, sum.provider);
  assert.equal(sum.account.currency, "INR");
  assert.equal(sum.account.price_cents, 1200000, "INR price of the account's plan");
  assert.deepEqual(await call("ownerA", { action: "card_setup" }), { mode: "razorpay" });
  await assert.rejects(call("pa", { action: "sandbox", agencyId: "A", op: "grant_credit", amountCents: 1000 }), (e) => e.code === "failed-precondition" && /test mode/.test(e.message));
  await assert.rejects(call("ownerA", { action: "add_card", card: { number: "4242424242424242", exp_month: 12, exp_year: 2099, cvc: "123" } }), (e) => e.code === "failed-precondition");
});

test("payment_method_setup_start -> { checkout }; payment_method_setup_complete -> { paymentMethod }", async () => {
  await assert.rejects(call("staffA", { action: "payment_method_setup_start" }), (e) => e.code === "permission-denied");
  const { checkout } = await call("ownerA", { action: "payment_method_setup_start", method: "upi" });
  assert.deepEqual(Object.keys(checkout).sort(), ["amount", "currency", "customer_id", "description", "key", "name", "notes", "order_id", "prefill", "recurring"]);
  assert.equal(checkout.recurring, "1");
  const paid = rp.payCheckout(checkout.order_id, { method: "upi" });
  await assert.rejects(call("ownerB", { action: "payment_method_setup_complete", ...paid }), (e) => e.code === "invalid-argument", "another agency cannot complete it");
  const { paymentMethod } = await call("ownerA", { action: "payment_method_setup_complete", ...paid, extra: "ignored" });
  assert.deepEqual([paymentMethod.provider, paymentMethod.type, paymentMethod.status, paymentMethod.is_default, paymentMethod.max_amount], ["razorpay", "upi", "active", true, 1500000]);
  assert.match(paymentMethod.label, /^UPI /);
  assert.equal(paymentMethod.vpa, "ga***@okhdfcbank");
  assert.match(paymentMethod.expire_at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(paymentMethod.contact, undefined);

  // No data: a card authorisation (pass method: "upi" | "emandate" for the others).
  const card = await call("ownerA", { action: "payment_method_setup_start" });
  assert.equal(rp.calls.filter((c) => c.method === "POST" && c.path === "/orders").at(-1).body.method, "card");
  const cardPm = (await call("ownerA", { action: "payment_method_setup_complete", ...rp.payCheckout(card.checkout.order_id) })).paymentMethod;
  assert.deepEqual([cardPm.type, cardPm.brand, cardPm.network, cardPm.last4, cardPm.exp_month, cardPm.exp_year, cardPm.is_default], ["card", "visa", "visa", "1111", 12, 2030, true]);
  let { payment_methods: pms, account } = await call("ownerA", { action: "overview" });
  assert.equal(account.default_payment_method_id, cardPm.id, "the newly saved method is the default");
  assert.deepEqual(pms.map((p) => [p.type, p.is_default]).sort(), [["card", true], ["upi", false]]);
  assert.ok(pms.every((p) => p.email === undefined && p.contact === undefined && p.customer_id === undefined));

  // set_default_card / remove_card work on Razorpay methods; removing cancels the token at Razorpay.
  await call("ownerA", { action: "set_default_card", paymentMethodId: paymentMethod.id });
  ({ account } = await call("ownerA", { action: "overview" }));
  assert.equal(account.default_payment_method_id, paymentMethod.id);
  await call("ownerA", { action: "remove_card", paymentMethodId: cardPm.id });
  const tokenId = cardPm.id.replace("razorpay_", "");
  assert.ok(rp.calls.some((c) => c.method === "DELETE" && c.path.endsWith(`/tokens/${tokenId}`)));
  ({ payment_methods: pms } = await call("ownerA", { action: "overview" }));
  assert.deepEqual(pms.map((p) => p.id), [paymentMethod.id]);

  // start_trial with a saved method and no card.
  const trial = await call("ownerA", { action: "start_trial", planId: "starter", interval: "monthly", paymentMethodId: paymentMethod.id });
  assert.deepEqual([trial.account.status, trial.account.plan_id], ["trialing", "starter"]);
  await assert.rejects(call("ownerB", { action: "start_trial", planId: "starter", paymentMethodId: paymentMethod.id }), /not found/);
});

test("top_up_start takes only amount_minor (validated); top_up_complete -> { status, wallet }", async () => {
  await assert.rejects(call("ownerA", { action: "top_up_start", amount_minor: 10 }), (e) => e.code === "invalid-argument" && /₹500/.test(e.message));
  const { checkout, invoice_id: invoiceId } = await call("ownerA", { action: "top_up_start", amount_minor: 75000, amount: 1, amountCents: 1, currency: "USD" });
  assert.deepEqual([checkout.amount, checkout.currency], [75000, "INR"], "other client amounts are ignored");
  const paid = rp.payCheckout(checkout.order_id);
  const out = await call("ownerA", { action: "top_up_complete", ...paid });
  assert.equal(out.status, "succeeded");
  assert.equal(out.wallet.balance_micros, 75000 * 10000);
  assert.equal(out.invoice_id, invoiceId);
  // A sub-account wallet can be topped up only when it pays for its own usage (rebilling).
  await assert.rejects(call("subAdmin", { action: "top_up_start", scope: "subaccount", accountId: "S1", amount_minor: 75000 }), (e) => e.code === "failed-precondition" && /agency wallet/.test(e.message));
  const ag = db.store.get("BillingAccount/agency_A");
  // Rebilling is re-checked against the plan on every use (audit 02-D13): Starter has none, so the switch alone is not enough.
  put("BillingAccount/agency_A", { ...ag, rebilling: { enabled: true, markup_percent: 0 } });
  await assert.rejects(call("subAdmin", { action: "top_up_start", scope: "subaccount", accountId: "S1", amount_minor: 75000 }), /agency wallet/);
  // The legacy top_up action follows the same rule (it returns a Checkout under Razorpay).
  await assert.rejects(call("subAdmin", { action: "top_up", scope: "subaccount", accountId: "S1", amountCents: 75000 }), (e) => e.code === "failed-precondition" && /agency wallet/.test(e.message));
  put("BillingAccount/agency_A", { ...ag, plan_id: "unlimited", rebilling: { enabled: true, markup_percent: 0 } });
  const sub = await call("subAdmin", { action: "top_up_start", scope: "subaccount", accountId: "S1", amount_minor: 75000 });
  assert.equal(sub.checkout.amount, 75000);
  await assert.rejects(call("staffA", { action: "top_up_start", scope: "subaccount", accountId: "S1", amount_minor: 75000 }), (e) => e.code === "permission-denied");
  put("BillingAccount/agency_A", { ...db.store.get("BillingAccount/agency_A"), plan_id: ag.plan_id });
});

test("invoice_pay_start -> { checkout } for the account's own payable invoice; invoice_pay_complete -> { status, invoice }", async () => {
  const sub = await call("ownerA", { action: "subscribe", planId: "unlimited", interval: "monthly" });
  assert.equal(sub.status, "requires_action");
  assert.equal(sub.requires_action, true);
  assert.equal(sub.invoice.total_cents, 1200000);
  assert.match(sub.invoice.number, /^INV-/);
  const invoiceId = sub.invoice.id;
  await assert.rejects(call("ownerB", { action: "invoice_pay_start", invoice_id: invoiceId }), (e) => e.code === "invalid-argument");
  const { checkout } = await call("ownerA", { action: "invoice_pay_start", invoice_id: invoiceId, amount_minor: 1 });
  assert.equal(checkout.amount, 1200000, "the amount comes from the invoice");
  assert.equal(checkout.order_id, sub.checkout.order_id);
  const paid = rp.payCheckout(checkout.order_id);
  const out = await call("ownerA", { action: "invoice_pay_complete", ...paid });
  assert.deepEqual([out.status, out.invoice.status, out.invoice.id], ["succeeded", "paid", invoiceId]);
  const { account } = await call("ownerA", { action: "summary" });
  assert.deepEqual([account.status, account.plan_id], ["active", "unlimited"]);
  await assert.rejects(call("ownerA", { action: "invoice_pay_start", invoice_id: invoiceId }), /already paid/);
});

test("wallet_options: only the wallet's issuer lifts the spend block; transactions are paged and CSV-exported, without the agency's cost for the sub-account", async () => {
  const cat = await call("ownerA", { action: "catalog" });
  assert.deepEqual([cat.usage_billing.sms_outbound, cat.usage_billing.ai_agent, cat.usage_billing.email], ["own_provider", "wallet", "wallet_when_platform_email"]);
  const sub = { scope: "subaccount", accountId: "S1" };
  await assert.rejects(call("subAdmin", { action: "wallet_options", ...sub, options: { block_on_empty: false } }), (e) => e.code === "permission-denied" && /agency/.test(e.message));
  await assert.rejects(call("ownerA", { action: "wallet_options", options: { block_on_empty: false } }), (e) => e.code === "permission-denied" && /platform/.test(e.message));
  assert.equal((await call("ownerA", { action: "wallet_options", ...sub, options: { block_on_empty: false } })).wallet.block_on_empty, false, "the agency extends credit to its client");
  assert.equal((await call("pa", { action: "wallet_options", agencyId: "A", options: { block_on_empty: false } })).wallet.block_on_empty, false, "the platform extends credit to the agency");
  await call("pa", { action: "wallet_options", agencyId: "A", options: { block_on_empty: true } });
  await call("ownerA", { action: "wallet_options", ...sub, options: { block_on_empty: true } });

  for (let i = 0; i < 5; i++) {
    put(`WalletTransaction/x${i}`, { account_key: "sub_S1", type: "usage", description: `Usage ${i}`, amount_micros: -100, base_micros: 80, rebilled: true, balance_after_micros: -100 * (i + 1), created_at: new Date(Date.UTC(2026, 10, 2, 0, i)).toISOString() });
  }
  const p1 = await call("subAdmin", { action: "transactions", ...sub, limit: 3 });
  assert.equal(p1.transactions.length, 3);
  assert.equal(p1.transactions[0].description, "Usage 4", "newest first");
  assert.ok(p1.transactions.every((t) => !("base_micros" in t) && !("rebilled" in t)), "the sub-account never sees the agency's cost");
  const p2 = await call("subAdmin", { action: "transactions", ...sub, limit: 3, cursor: p1.next_cursor });
  assert.deepEqual([p2.transactions.length >= 2, p2.transactions.some((t) => p1.transactions.some((x) => x.id === t.id))], [true, false]);
  assert.equal((await call("ownerA", { action: "transactions", ...sub, limit: 1 })).transactions[0].base_micros, 80, "the agency sees it");
  const csv = await call("subAdmin", { action: "transactions_csv", ...sub });
  assert.ok(csv.rows >= 5);
  assert.ok(!csv.csv.split("\n")[0].includes("base_cost"));
  await assert.rejects(call("staffA", { action: "transactions_csv", ...sub }), (e) => e.code === "permission-denied");
});
