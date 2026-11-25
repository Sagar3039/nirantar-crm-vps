// Billing e-mails + bell notifications (B12, src/billing/notices.js): each fires once per event, to the right people,
// in the invoice / wallet currency, white-labelled for sub-accounts, and degrades to bell-only without a sender.
// Run with: cd functions && node --test test/billing-notices.test.js
const test = require("node:test");
const assert = require("node:assert");
const core = require("../src/billing/core");
const { createBillingNotices } = require("../src/billing/notices");
const { formatMoney } = require("../src/billing/noticeEmails");
const { createBillingService } = require("../src/billing/service");
const { fromLegacy } = require("../src/billing/providers/legacy");
const { mock } = require("../src/billing/provider");
const { makeDb } = require("./helpers/memoryDb");

const T0 = Date.UTC(2026, 10, 20, 6, 0); // 20 Nov 2026, 11:30 IST
const DAY = core.DAY;
const MICROS = core.MICROS_PER_CENT;
const PLATFORM = { api_key: "SG.platform", from_email: "billing@platform.test", sender_name: "Nirantar CRM" };

function seed(extra = {}) {
  return {
    "Agency/A": { name: "Acme Agency" },
    "Users/own1": { status: "active", role: "agency_owner", agency_id: "A", email: "Owner1@Acme.test" },
    "Users/own2": { status: "active", role: "agency_owner", agency_id: "A", email: "owner2@acme.test", notifications: { low_balance: false } },
    "Users/adm1": { status: "active", role: "sub_account_admin", agency_id: "A", assigned_subaccounts: ["s1"], email: "admin@client.test" },
    "Users/staff1": { status: "active", role: "staff", agency_id: "A", assigned_subaccounts: ["s1"], email: "staff@client.test" },
    "Users/pa": { status: "active", role: "platform_admin", email: "pa@platform.test" },
    "SubAccount/s1": { name: "Client One", agency_id: "A" },
    "BillingAccount/agency_A": {
      scope: "agency", owner_id: "A", agency_id: "A", currency: "inr", status: "active", plan_kind: "platform", plan_id: "unlimited", interval: "monthly",
      billing_details: { email: "billing@acme.test" }, default_payment_method_id: "razorpay_tok1",
      wallet: { balance_micros: 0, auto_recharge: { enabled: false, threshold_cents: 1000, amount_cents: 2500 }, block_on_empty: true },
    },
    "BillingAccount/sub_s1": {
      scope: "subaccount", owner_id: "s1", agency_id: "A", currency: "inr", status: "active", plan_kind: "saas", plan_name: "Growth", interval: "monthly",
      billing_details: { email: "accounts@client.test" },
      wallet: { balance_micros: 0, auto_recharge: { enabled: false, threshold_cents: 50000, amount_cents: 100000 }, block_on_empty: true },
    },
    "BillingPaymentMethod/razorpay_tok1": { account_key: "agency_A", provider: "razorpay", method: "card", brand: "visa", last4: "1111", label: "VISA •••• 1111" },
    ...extra,
  };
}

function setup({ platform = PLATFORM, tenant = null, failSend = null, extra = {} } = {}) {
  const clock = { t: T0 };
  const db = makeDb(seed(extra));
  const sent = [];
  const logs = [];
  const logger = { info: (...a) => logs.push(["info", a.join(" ")]), warn: (...a) => logs.push(["warn", a.join(" ")]), error: (...a) => logs.push(["error", a.join(" ")]), log: () => {} };
  const notices = createBillingNotices({
    db,
    clock: () => clock.t,
    send: async (m) => {
      if (failSend) throw failSend(m);
      sent.push(m);
      return { success: true };
    },
    platformSettings: async () => platform,
    agencyAccountReady: async (key) => Boolean(tenant && tenant.sub_account_id === key),
    appOrigin: () => "https://app.example.test",
    platformBrand: () => "Nirantar CRM",
    logger,
  });
  return { clock, db, sent, logs, notices };
}

const bells = (db, type) => [...db.store.entries()].filter(([k, v]) => k.startsWith("Notification/") && (!type || v.type === type)).map(([, v]) => v);
const noticeDocs = (db) => [...db.store.entries()].filter(([k]) => k.startsWith("BillingNotice/")).map(([k, v]) => ({ id: k.slice(14), ...v }));
const to = (sent) => sent.map((m) => m.to).sort();

function invoice(extra = {}) {
  return {
    account_key: "agency_A", agency_id: "A", type: "subscription", description: "Unlimited subscription", currency: "inr",
    total_minor: 1234550, total_cents: 1234550, number: "INV-202611-AB12CD", provider: "razorpay", status: "pending",
    attempt_key: "rn_x_a1", attempt_count: 1, attempt_status: "pending", attempt_mode: "auto", on_failed: "dunning",
    created_at: new Date(T0 - DAY).toISOString(), period_start: Date.UTC(2026, 10, 20), period_end: Date.UTC(2026, 11, 20),
    ...extra,
  };
}

// ------------------------------------------------------------------ formatting ----
test("money is printed in the invoice currency: INR with Indian digit grouping, USD, others with their code", () => {
  assert.strictEqual(formatMoney(123456750, "inr"), "₹12,34,567.50");
  assert.strictEqual(formatMoney(1234550, "INR"), "₹12,345.50");
  assert.strictEqual(formatMoney(29700, "usd"), "$297.00");
  assert.strictEqual(formatMoney(-1250, "usd"), "-$12.50");
  assert.match(formatMoney(5000, "eur"), /50\.00/);
});

// --------------------------------------------------------------------- receipt ----
test("receipt: once per paid invoice, to the agency owners and the billing contact, in INR, through the platform sender", async () => {
  const { db, sent, notices } = setup();
  const before = invoice();
  const after = invoice({ status: "paid", attempt_status: "succeeded", paid_at: new Date(T0).toISOString(), provider_charge_id: "pay_1" });
  await notices.onInvoiceWritten("rn_x", before, after);
  assert.deepStrictEqual(to(sent), ["billing@acme.test", "owner1@acme.test", "owner2@acme.test"]);
  for (const m of sent) {
    assert.match(m.subject, /^Payment receipt: ₹12,345\.50 \(INV-202611-AB12CD\)$/);
    assert.strictEqual(m.platformSender, true);
    assert.strictEqual(m.disableTracking, true);
    assert.strictEqual(m.senderName, undefined, "platform -> agency e-mails use the platform's own sender name");
    assert.match(m.text, /Invoice: INV-202611-AB12CD/);
    assert.match(m.text, /Amount paid: ₹12,345\.50/);
    assert.match(m.text, /Date: 20 Nov 2026/);
    assert.match(m.text, /Payment method: VISA •••• 1111/, "the default method charged off-session");
    assert.match(m.html, /https:\/\/app\.example\.test\/settings\?tab=billing/);
  }
  const b = bells(db, "payment_received");
  assert.deepStrictEqual(b.map((n) => n.user_id).sort(), ["own1", "own2"]);
  assert.strictEqual(b[0].title, "Payment received: ₹12,345.50");
  assert.strictEqual(b[0].link, "/settings?tab=billing");

  // The trigger is delivered again, and the invoice is written again later (a refund): nothing new.
  await notices.onInvoiceWritten("rn_x", before, after);
  await notices.onInvoiceWritten("rn_x", after, { ...after, status: "refunded" });
  assert.strictEqual(sent.length, 3);
  assert.strictEqual(bells(db, "payment_received").length, 2);
  const rec = noticeDocs(db).find((n) => n.id === "receipt_rn_x");
  assert.strictEqual(rec.status, "done");
  assert.deepStrictEqual([rec.email.via, rec.email.sent, rec.bell_count], ["platform", 3, 2]);
  assert.ok(!JSON.stringify(noticeDocs(db)).includes("@"), "notice records hold no e-mail address");
});

test("receipt: nothing for a zero invoice; a simulated (mock) payment says so", async () => {
  const { sent, notices } = setup();
  await notices.onInvoiceWritten("z", invoice({ total_minor: 0, total_cents: 0 }), invoice({ total_minor: 0, total_cents: 0, status: "paid", paid_at: new Date(T0).toISOString() }));
  assert.strictEqual(sent.length, 0);
  await notices.onInvoiceWritten("m", invoice({ provider: "mock" }), invoice({ provider: "mock", status: "paid", paid_at: new Date(T0).toISOString() }));
  assert.ok(sent.length > 0 && sent.every((m) => /no money was charged/.test(m.text)));
});

test("receipt from the real engine: a wallet top-up paid with a saved card (field names match what service.js writes)", async () => {
  const { db, sent, notices } = setup();
  db.store.delete("BillingAccount/agency_A"); // the engine creates its own
  db.store.delete("BillingPaymentMethod/razorpay_tok1");
  const svc = createBillingService({ db, provider: fromLegacy(mock, { name: "mock" }), clock: () => T0 });
  await svc.addPaymentMethod("agency_A", { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "T" });
  const r = await svc.topUp("agency_A", { amountCents: 2500 });
  assert.ok(r.ok);
  const inv = (await svc.listInvoices("agency_A")).find((i) => i.type === "wallet_topup");
  await notices.onInvoiceWritten(inv.id, { ...inv, status: "pending", attempt_status: "pending" }, inv);
  assert.ok(sent.length >= 2);
  assert.match(sent[0].subject, /Payment receipt: \$25\.00/);
  assert.match(sent[0].text, /Payment method: VISA •••• 4242/);
  assert.match(sent[0].text, /For: Wallet top-up/);
  assert.match(sent[0].text, /test mode/);
});

test("white-label: a SaaS client's receipt goes to its admins under the agency's name, never the platform's", async () => {
  const { db, sent, notices } = setup();
  const inv = invoice({ account_key: "sub_s1", type: "saas", description: "Growth subscription", total_minor: 499900, total_cents: 499900, number: "INV-1" });
  await notices.onInvoiceWritten("sc_1", inv, { ...inv, status: "paid", paid_at: new Date(T0).toISOString() });
  assert.deepStrictEqual(to(sent), ["accounts@client.test", "admin@client.test"], "the sub-account's admins + its billing contact, not staff or the agency");
  for (const m of sent) {
    assert.strictEqual(m.senderName, "Acme Agency");
    assert.strictEqual(m.platformSender, true, "the agency has no sender of its own: platform sender, agency name");
    assert.match(m.text, /^Acme Agency/);
    assert.match(m.text, /Acme Agency has received your payment/);
    assert.match(m.text, /Account: Client One/);
    assert.match(m.text, /₹4,999\.00/);
    assert.ok(!/Nirantar/i.test(m.text + m.html + m.subject), "no platform brand in a client's e-mail");
    assert.match(m.html, /\/account\/s1\/settings-account\?tab=billing/);
  }
  assert.deepStrictEqual(bells(db, "payment_received").map((n) => n.user_id), ["adm1"]);
});

test("white-label: with the agency's own e-mail sender, client e-mails go through it", async () => {
  const tenant = { sub_account_id: "agency_default:A", api_key: "SG.agency", from_email: "billing@acme-agency.test" };
  const { sent, notices } = setup({ tenant });
  const inv = invoice({ account_key: "sub_s1", type: "saas" });
  await notices.onInvoiceWritten("sc_2", inv, { ...inv, status: "paid", paid_at: new Date(T0).toISOString() });
  assert.ok(sent.length === 2);
  for (const m of sent) {
    assert.strictEqual(m.subAccountId, "agency_default:A");
    assert.strictEqual(m.platformSender, undefined);
    assert.strictEqual(m.senderName, "Acme Agency");
  }
  // An agency's own e-mail is never sent through another agency's (or a tenant's) sender.
  sent.length = 0;
  await notices.onInvoiceWritten("rn_y", invoice(), invoice({ status: "paid", paid_at: new Date(T0).toISOString() }));
  assert.ok(sent.length && sent.every((m) => m.platformSender === true && !m.subAccountId));
});

test("white-label: when the agency's own account refuses the e-mail it still goes out, from the platform under the agency's name and logo", async () => {
  const { db, sent } = setup({
    extra: { "Agency/A": { name: "Acme Agency", logo_url: "https://cdn.test/acme.png", company_settings: { white_label: { primary_color: "#123456" } } } },
  });
  let refused = 0;
  const inner = createBillingNotices({
    db, clock: () => T0, platformSettings: async () => PLATFORM, agencyAccountReady: async () => true, appOrigin: () => "https://app.example.test", platformBrand: () => "Nirantar CRM",
    logger: { info() {}, warn() {}, error() {} },
    send: async (m) => {
      if (m.subAccountId) { refused++; throw new Error("This account is locked."); }
      sent.push(m);
    },
  });
  const inv = invoice({ account_key: "sub_s1", type: "saas" });
  const out = await inner.onInvoiceWritten("sc_f", inv, { ...inv, status: "paid", paid_at: new Date(T0).toISOString() });
  assert.deepStrictEqual([out[0].status, refused, sent.length], ["done", 2, 2]);
  for (const m of sent) {
    assert.deepStrictEqual([m.platformSender, m.senderName, m.category, m.disableTracking], [true, "Acme Agency", "billing", true]);
    assert.ok(m.html.includes("https://cdn.test/acme.png") && m.html.includes("#123456") && !/Nirantar/i.test(m.html + m.text));
  }
});

test("the notification e-mails never repeat a billing notice", async () => {
  const { db, notices } = setup();
  const after = invoice({ status: "paid", paid_at: new Date(T0).toISOString() });
  await notices.onInvoiceWritten("rn_once", invoice(), after);
  assert.strictEqual(bells(db, "payment_received").length, 2);
  assert.strictEqual([...db.store.keys()].filter((k) => k.startsWith("NotificationEmail/")).length, 0);
});

test("plan changed: one e-mail with the new plan and price; not for a first plan, a lock or a wallet write", async () => {
  const { sent, notices } = setup();
  const acc = seed()["BillingAccount/agency_A"];
  const before = { ...acc, plan_id: "starter", interval: "monthly" };
  const after = { ...acc, plan_id: "unlimited", interval: "yearly", current_period_end: T0 + 365 * DAY };
  for (let i = 0; i < 2; i++) await notices.onAccountWritten("agency_A", before, after);
  assert.strictEqual(sent.length, 3, "two owners and the billing contact, once each");
  assert.match(sent[0].subject, /^Your plan is now .+ \(yearly\)$/);
  assert.match(sent[0].text, /Next payment: 20 Nov 2027/);
  for (const [b, a] of [[{ ...before, plan_id: null }, after], [{ ...before, status: "none" }, after], [before, { ...after, status: "past_due" }], [after, { ...after, wallet: { ...after.wallet, balance_micros: 5 } }]]) {
    await notices.onAccountWritten("agency_A", b, a);
  }
  assert.strictEqual(sent.filter((m) => /Your plan is now/.test(m.subject)).length, 3);
});

// ------------------------------------------------------------ no sender / failures ----
test("no platform sender (production today): the bell is still written, the e-mail is skipped with one log line, nothing throws", async () => {
  const { db, sent, logs, notices } = setup({ platform: null });
  const after = invoice({ status: "paid", paid_at: new Date(T0).toISOString() });
  const out = await notices.onInvoiceWritten("rn_n", invoice(), after);
  assert.strictEqual(out[0].status, "done");
  assert.strictEqual(sent.length, 0);
  assert.strictEqual(bells(db, "payment_received").length, 2);
  const lines = logs.filter(([, l]) => /e-mail skipped/.test(l));
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0][1], /receipt e-mail skipped for agency_A: no platform e-mail sender/);
  assert.strictEqual(noticeDocs(db).find((n) => n.id === "receipt_rn_n").email.skipped, "no_sender");
  // ...and it stays done: a redelivery doesn't log or write again.
  await notices.onInvoiceWritten("rn_n", invoice(), after);
  assert.strictEqual(logs.filter(([, l]) => /e-mail skipped/.test(l)).length, 1);
});

test("a send that fails is logged without the address, never thrown, and can be retried by a redelivery", async () => {
  const { db, logs, notices } = setup({ failSend: (m) => new Error(`Invalid recipient email address: ${m.to}`) });
  const after = invoice({ status: "paid", paid_at: new Date(T0).toISOString() });
  const out = await notices.onInvoiceWritten("rn_f", invoice(), after);
  assert.strictEqual(out[0].status, "failed");
  const warn = logs.filter(([lvl]) => lvl === "warn").map(([, l]) => l).join("\n");
  assert.match(warn, /<email>/);
  assert.ok(!/@acme\.test/.test(warn), "no address in the logs");
  assert.strictEqual(noticeDocs(db).find((n) => n.id === "receipt_rn_f").status, "failed");
});

// --------------------------------------------------------------- payment failed ----
test("payment failed: one e-mail per failed automatic attempt, with the dunning timeline and the billing link", async () => {
  const since = T0;
  const { db, sent, notices } = setup({
    extra: { "BillingAccount/agency_A": { ...seed()["BillingAccount/agency_A"], status: "past_due", attempt_count: 1, past_due_since: since, next_retry_at: since + 3 * DAY, last_failure: { code: "card_declined" } } },
  });
  const pend = invoice();
  const failed = invoice({ status: "open", attempt_status: "failed", failure_code: "card_declined", failure_message: "Your bank declined this payment." });
  await notices.onInvoiceWritten("rn_d", pend, failed);
  assert.strictEqual(sent.length, 3);
  const m = sent[0];
  assert.match(m.subject, /^Payment failed: ₹12,345\.50 for Unlimited subscription$/);
  assert.match(m.text, /Reason: Your bank declined this payment\./);
  assert.match(m.text, /We'll try the payment again on 23 Nov 2026\./);
  assert.match(m.text, /full access until 11 Dec 2026/, "21-day grace from the first failure");
  assert.match(m.text, /Automatic retries stop on 20 Dec 2026\..*deleted 90 days later/);
  assert.match(m.html, /settings\?tab=billing/);
  // First failure: lib/notifyEvents.js already rings the owners' bell, so no second entry here.
  assert.strictEqual(bells(db, "payment_failed").length, 0);

  // Duplicate delivery: nothing. The next automatic retry fails: a new e-mail, and a bell this time.
  await notices.onInvoiceWritten("rn_d", pend, failed);
  assert.strictEqual(sent.length, 3);
  db.store.set("BillingAccount/agency_A", { ...db.store.get("BillingAccount/agency_A"), attempt_count: 2, next_retry_at: since + 7 * DAY });
  await notices.onInvoiceWritten("rn_d", { ...failed, status: "pending", attempt_key: "rn_x_a2", attempt_status: "pending" }, { ...failed, attempt_key: "rn_x_a2" });
  assert.strictEqual(sent.length, 6);
  assert.match(sent[3].text, /again on 27 Nov 2026/);
  assert.deepStrictEqual(bells(db, "payment_failed").map((n) => n.user_id).sort(), ["own1", "own2"]);

  // A manual attempt (the customer pressed Retry and saw the error) is not e-mailed.
  await notices.onInvoiceWritten("rn_d", { ...failed, attempt_key: "rn_x_a3", attempt_status: "pending", attempt_mode: "manual" }, { ...failed, attempt_key: "rn_x_a3", attempt_mode: "manual" });
  assert.strictEqual(sent.length, 6);
});

test("payment failed after retries ran out: the account is locked and the deletion date is given", async () => {
  const term = T0;
  const { sent, notices } = setup({ extra: { "BillingAccount/agency_A": { ...seed()["BillingAccount/agency_A"], status: "unpaid", attempt_count: 6, past_due_since: T0 - 30 * DAY, terminated_at: term } } });
  await notices.onInvoiceWritten("rn_u", invoice({ attempt_key: "k6" }), invoice({ attempt_key: "k6", status: "open", attempt_status: "failed" }));
  assert.match(sent[0].text, /retries have ended, so the account is now locked/);
  assert.match(sent[0].text, /deleted permanently on 18 Feb 2027/);
});

test("auto-recharge failure: e-mailed with the next try; the failure that switches it off leaves that to its own notice", async () => {
  const { db, sent, notices } = setup({
    extra: { "BillingAccount/agency_A": { ...seed()["BillingAccount/agency_A"], wallet: { balance_micros: 300 * MICROS, auto_recharge: { enabled: true, threshold_cents: 1000, amount_cents: 50000 } }, auto_recharge_state: { failures: 1, next_attempt_at: T0 + 60 * 60 * 1000 } } },
  });
  const ar = invoice({ type: "wallet_topup", description: "Wallet auto-recharge", on_failed: "auto_recharge", total_minor: 50000, total_cents: 50000, attempt_key: "ar_1_a1" });
  await notices.onInvoiceWritten("ar_1", ar, { ...ar, status: "void", attempt_status: "failed", failure_message: "Insufficient funds" });
  assert.strictEqual(sent.length, 3);
  assert.match(sent[0].subject, /^Wallet auto-recharge of ₹500\.00 failed$/);
  assert.match(sent[0].text, /Wallet balance: ₹3\.00/);
  assert.match(sent[0].text, /try again on 20 Nov 2026/);

  db.store.set("BillingAccount/agency_A", { ...db.store.get("BillingAccount/agency_A"), wallet: { balance_micros: 0, auto_recharge: { enabled: false, threshold_cents: 1000, amount_cents: 50000 } }, auto_recharge_state: { failures: 4, last_error: "Insufficient funds" } });
  const ar4 = { ...ar, attempt_key: "ar_4_a1" };
  await notices.onInvoiceWritten("ar_4", ar4, { ...ar4, status: "void", attempt_status: "failed" });
  assert.strictEqual(sent.length, 3, "no 'failed' e-mail for the 4th failure");
  await notices.onEventCreated("ev_dis", { type: "wallet.auto_recharge_disabled", account_key: "agency_A", agency_id: "A", data: { failures: 4 } });
  await notices.onEventCreated("ev_dis", { type: "wallet.auto_recharge_disabled", account_key: "agency_A", agency_id: "A", data: { failures: 4 } });
  assert.strictEqual(sent.length, 6);
  assert.strictEqual(sent[3].subject, "Wallet auto-recharge has been turned off");
  assert.match(sent[3].text, /failed 4 times in a row/);
  assert.match(sent[3].text, /Last error: Insufficient funds/);
  assert.strictEqual(bells(db, "payment_auto_recharge_disabled").length, 2);
});

// --------------------------------------------------------------- action required ----
test("action required (INR 15,000 rule): e-mailed once per automatic attempt, with a pay link; Pay now in the app is not", async () => {
  const { db, sent, notices } = setup();
  const big = invoice({ total_minor: 2000000, total_cents: 2000000, description: "Agency Pro subscription" });
  const ra = { ...big, status: "requires_action", attempt_status: "requires_action", failure_code: "authentication_required", failure_message: "Automatic payments above INR 15,000 need your approval (RBI rule).", checkout: { order_id: "order_1" } };
  await notices.onInvoiceWritten("rn_big", big, ra);
  assert.strictEqual(sent.length, 3);
  assert.strictEqual(sent[0].subject, "Approve your payment of ₹20,000.00");
  assert.match(sent[0].text, /above ₹15,000/);
  assert.match(sent[0].text, /Pay now: https:\/\/app\.example\.test\/settings\?tab=billing/);
  assert.strictEqual(bells(db, "payment_action_required").length, 2);
  await notices.onInvoiceWritten("rn_big", big, ra);
  // The customer opens Pay now: the checkout is reopened (checkout_count goes up) - they are already paying.
  await notices.onInvoiceWritten("rn_big", { ...ra, status: "open", attempt_status: "failed" }, { ...ra, checkout_count: 1 });
  assert.strictEqual(sent.length, 3);
});

// ---------------------------------------------------------------- trial ending ----
test("trial ending: 7, 3 and 1 day(s) before, once each, with the price that will be charged", async () => {
  const trial = (end, extra = {}) => ({ scope: "agency", status: "trialing", plan_kind: "platform", plan_id: "unlimited", interval: "monthly", currency: "usd", trial_end: end, default_payment_method_id: "pm1", ...extra });
  const { db, sent, notices, clock } = setup({
    extra: {
      "Agency/B": { name: "Beta" }, "Agency/C": { name: "Gamma" }, "Agency/D": { name: "Delta" }, "Agency/E": { name: "Eps" },
      "Users/ob": { status: "active", role: "agency_owner", agency_id: "B", email: "b@b.test" },
      "Users/oc": { status: "active", role: "agency_owner", agency_id: "C", email: "c@c.test" },
      "Users/od": { status: "active", role: "agency_owner", agency_id: "D", email: "d@d.test" },
      "Users/oe": { status: "active", role: "agency_owner", agency_id: "E", email: "e@e.test" },
      "BillingAccount/agency_B": trial(T0 + 7 * DAY - 60000, { owner_id: "B" }),
      "BillingAccount/agency_C": trial(T0 + 3 * DAY - 60000, { owner_id: "C", currency: "inr", plan_id: "starter" }),
      "BillingAccount/agency_D": trial(T0 + DAY - 60000, { owner_id: "D", default_payment_method_id: null }),
      "BillingAccount/agency_E": trial(T0 + 10 * DAY, { owner_id: "E" }),
      "BillingConfig/prices": { INR: { starter: { month: 800000, year: 8000000 } } },
    },
  });
  const r = await notices.tick(T0);
  assert.strictEqual(r.trial_reminders, 3);
  const by = Object.fromEntries(sent.map((m) => [m.to, m]));
  assert.strictEqual(by["b@b.test"].subject, "Your free trial ends in 7 days");
  assert.match(by["b@b.test"].text, /charged \$297\.00/);
  assert.strictEqual(by["c@c.test"].subject, "Your free trial ends in 3 days");
  assert.match(by["c@c.test"].text, /charged ₹8,000\.00/);
  assert.strictEqual(by["d@d.test"].subject, "Your free trial ends tomorrow");
  assert.match(by["d@d.test"].text, /Add a payment method before then/);
  assert.ok(!by["e@e.test"], "10 days out: nothing yet");
  assert.strictEqual(bells(db, "subscription_trial_ending").length, 3);

  await notices.tick(T0 + 60 * 60 * 1000);
  assert.strictEqual(sent.length, 3, "the same day again: nothing");
  clock.t = T0 + 4 * DAY;
  await notices.tick(T0 + 4 * DAY);
  assert.deepStrictEqual(sent.slice(3).map((m) => [m.to, m.subject]), [["b@b.test", "Your free trial ends in 3 days"], ["e@e.test", "Your free trial ends in 6 days"]], "a day the job missed: the 7-day reminder still goes, once");
});

// ------------------------------------------------------- canceled / suspended ----
test("subscription canceled and suspended: one e-mail each, with when the data goes", async () => {
  const { sent, notices } = setup();
  const acc = seed()["BillingAccount/agency_A"];
  const canceled = { ...acc, status: "canceled", canceled_at: T0, terminated_at: T0 };
  await notices.onAccountWritten("agency_A", acc, canceled);
  await notices.onAccountWritten("agency_A", acc, canceled);
  assert.strictEqual(sent.length, 3);
  assert.strictEqual(sent[0].subject, "Your subscription has been canceled");
  assert.match(sent[0].text, /Data kept until: 18 Feb 2027/);

  const susp = { ...acc, status: "suspended", suspended_at: T0, suspension_reason: "chargeback_fraudulent" };
  await notices.onAccountWritten("agency_A", acc, susp);
  assert.strictEqual(sent.length, 6);
  assert.strictEqual(sent[3].subject, "Your account has been suspended");
  assert.match(sent[3].text, /payment was disputed/);

  // A plain wallet movement or a status that is not news: nothing.
  await notices.onAccountWritten("agency_A", acc, { ...acc, status: "past_due" });
  assert.strictEqual(sent.length, 6);
});

// --------------------------------------------------------- deletion reminders ----
test("deletion reminders from lifecycle.js rows: scheduled, then a final reminder, each once", async () => {
  const { db, sent, notices } = setup();
  const delAt = new Date(T0 + 30 * DAY).toISOString();
  const row = { type: "agency.deletion_reminder", account_key: "agency_A", agency_id: "A", data: { days_left: 30, deletion_at: delAt } };
  await notices.onEventCreated("ev1", row);
  await notices.onEventCreated("ev1", row);
  assert.strictEqual(sent.length, 3);
  assert.strictEqual(sent[0].subject, "Your account will be deleted on 20 Dec 2026");
  assert.match(sent[0].text, /\(30 days from now\)/);
  await notices.onEventCreated("ev2", { ...row, data: { days_left: 5, deletion_at: delAt } });
  assert.strictEqual(sent.length, 6);
  assert.strictEqual(sent[3].subject, "Final reminder: your account will be deleted on 20 Dec 2026");
  assert.strictEqual(bells(db, "account_deletion").length, 4);
  // Other event types are not notices.
  await notices.onEventCreated("ev3", { type: "invoice.paid", account_key: "agency_A", data: {} });
  assert.strictEqual(sent.length, 6);
});

// ---------------------------------------------------------------- low balance ----
test("low balance: once per crossing, to people who did not opt out, with a cooldown; empty is its own level", async () => {
  const { db, sent, notices, clock } = setup();
  const acc = seed()["BillingAccount/agency_A"];
  const at = (minor) => ({ ...acc, wallet: { ...acc.wallet, balance_micros: minor * MICROS } });
  await notices.onAccountWritten("agency_A", at(2000), at(500)); // ₹20 -> ₹5, alert level ₹10
  assert.deepStrictEqual(to(sent), ["owner1@acme.test"], "own2 switched low-balance alerts off; the billing contact gets only essential notices");
  assert.strictEqual(sent[0].subject, "Your wallet balance is low (₹5.00)");
  assert.match(sent[0].text, /below your alert level of ₹10\.00/);
  assert.match(sent[0].text, /turn them off/);
  assert.deepStrictEqual(bells(db, "payment_wallet_low").map((n) => n.user_id), ["own1"]);

  await notices.onAccountWritten("agency_A", at(500), at(300)); // still low: nothing
  assert.strictEqual(sent.length, 1);
  await notices.onAccountWritten("agency_A", at(300), at(-20)); // empty: its own alert
  assert.strictEqual(sent.length, 2);
  assert.strictEqual(sent[1].subject, "Your wallet is empty: sending is paused");
  assert.match(sent[1].text, /Balance: -₹0\.20/);

  await notices.onAccountWritten("agency_A", at(-20), at(5000)); // topped up: re-armed
  await notices.onAccountWritten("agency_A", at(5000), at(800)); // low again within 24 h: cooldown
  assert.strictEqual(sent.length, 2);
  await notices.onAccountWritten("agency_A", at(800), at(5000));
  clock.t = T0 + DAY + 1000;
  await notices.onAccountWritten("agency_A", at(5000), at(800));
  assert.strictEqual(sent.length, 3);

  // Re-delivery of the same trigger: the state already holds the level, nothing new.
  await notices.onAccountWritten("agency_A", at(5000), at(800));
  assert.strictEqual(sent.length, 3);
  assert.ok(!JSON.stringify(noticeDocs(db)).includes("@"));
});

test("low balance: auto-recharge on means only 'empty' alerts; a new account at 0 is not a crossing", async () => {
  const { sent, notices } = setup();
  const acc = seed()["BillingAccount/agency_A"];
  const ar = (minor) => ({ ...acc, wallet: { ...acc.wallet, balance_micros: minor * MICROS, auto_recharge: { enabled: true, threshold_cents: 1000, amount_cents: 2500 } } });
  await notices.onAccountWritten("agency_A", ar(2000), ar(500));
  assert.strictEqual(sent.length, 0);
  await notices.onAccountWritten("agency_A", null, ar(0));
  assert.strictEqual(sent.length, 0);
  await notices.onAccountWritten("agency_A", ar(500), ar(0));
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].text, /Auto-recharge is on but could not keep up/);

  // A top-up that still leaves the wallet under the alert level is not an alert (the balance went up).
  const off = (minor) => ({ ...acc, wallet: { ...acc.wallet, balance_micros: minor * MICROS } });
  const fresh = setup();
  await fresh.notices.onAccountWritten("agency_A", off(-100), off(500));
  assert.strictEqual(fresh.sent.length, 0);
  await fresh.notices.onAccountWritten("agency_A", off(500), off(400)); // ...but spending from there is
  assert.strictEqual(fresh.sent.length, 1);
  assert.strictEqual(fresh.sent[0].subject, "Your wallet balance is low (₹4.00)");
  await fresh.notices.onAccountWritten("agency_A", off(400), off(300)); // once
  assert.strictEqual(fresh.sent.length, 1);
});

test("low balance on a client wallet: the client's admins (white-label) and the agency owners' bell", async () => {
  const { db, sent, notices } = setup();
  const acc = seed()["BillingAccount/sub_s1"];
  const at = (minor) => ({ ...acc, wallet: { ...acc.wallet, balance_micros: minor * MICROS } });
  await notices.onAccountWritten("sub_s1", at(100000), at(20000)); // ₹1,000 -> ₹200, alert level ₹500
  assert.deepStrictEqual(to(sent), ["admin@client.test"]);
  assert.strictEqual(sent[0].senderName, "Acme Agency");
  assert.strictEqual(sent[0].subject, "Your wallet balance is low (₹200.00)");
  assert.ok(!/Nirantar/.test(sent[0].text + sent[0].html));
  const b = bells(db, "payment_wallet_low");
  assert.deepStrictEqual(b.map((n) => n.user_id).sort(), ["adm1", "own1"], "own2 opted out");
  assert.strictEqual(b.find((n) => n.user_id === "own1").link, "/reselling");
});

// ------------------------------------------------------------- reconciliation ----
test("reconciliation findings alert the platform admins once per report", async () => {
  const { db, sent, notices } = setup();
  const report = { date: "2026-11-20", provider: "razorpay", window: { days: 7 }, findings_total: 2, counts: { amount_mismatch: 1, refund_not_recorded: 1 }, resolved: 1, findings: [] };
  const r = await notices.notifyReconciliation(report);
  await notices.notifyReconciliation(report);
  assert.strictEqual(r.status, "done");
  assert.deepStrictEqual(to(sent), ["pa@platform.test"]);
  assert.strictEqual(sent[0].subject, "Billing reconciliation 2026-11-20: 2 findings");
  assert.match(sent[0].text, /BillingReconciliation\/2026-11-20/);
  assert.deepStrictEqual(bells(db, "payment_reconciliation").map((n) => n.user_id), ["pa"]);
});
