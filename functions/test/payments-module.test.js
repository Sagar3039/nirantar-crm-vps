// Run with: cd functions && node --test test/payments-module.test.js
const test = require("node:test");
const assert = require("node:assert");
const core = require("../src/billing/core");
const { mock } = require("../src/billing/provider");
const { createBillingService } = require("../src/billing/service");
const { createPaymentsService, addInterval, nthPeriod, computeTotals, reminderDue, couponProblem, monthlyValue } = require("../src/billing/payments");
const { createStripeGateway } = require("../src/billing/stripe");
const { buildDocumentPdf } = require("../src/wave/payments/pdf");

function makeDb() {
  const store = new Map();
  let n = 0;
  const ref = (coll, id) => {
    const key = `${coll}/${id}`;
    return {
      id,
      get: async () => ({ id, exists: store.has(key), data: () => JSON.parse(JSON.stringify(store.get(key))) }),
      set: async (d, opts) => { const next = JSON.parse(JSON.stringify(d)); store.set(key, opts?.merge && store.has(key) ? { ...store.get(key), ...next } : next); },
      update: async (d) => { if (!store.has(key)) throw new Error("not found"); store.set(key, { ...store.get(key), ...JSON.parse(JSON.stringify(d)) }); },
      create: async (d) => { if (store.has(key)) throw new Error("exists"); store.set(key, JSON.parse(JSON.stringify(d))); },
      delete: async () => { store.delete(key); },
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
    runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, d, o) => r.set(d, o), update: (r, d) => r.update(d), create: (r, d) => r.create(d) }),
  };
}

const GOOD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };
const FAILS_LATER = { ...GOOD, number: "4000 0000 0000 0341" };

/** Fake Stripe gateway: records calls, returns deterministic ids. */
function fakeGateway() {
  const calls = [];
  return {
    calls, configured: true, connectReady: true,
    connectUrl: ({ state, redirectUri }) => `https://connect.stripe.com/oauth/authorize?state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`,
    exchangeCode: async (code) => { calls.push(["exchange", code]); return { account_id: "acct_123", livemode: false, scope: "read_write" }; },
    retrieveAccount: async () => ({ charges_enabled: true, payouts_enabled: true, business_name: "Client One LLC" }),
    deauthorize: async (a) => { calls.push(["deauthorize", a]); return { ok: true }; },
    createCheckoutSession: async (acct, params) => { calls.push(["checkout", acct, params]); return { id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" }; },
    retrieveCheckoutSession: async () => null,
    createCoupon: async (acct, c) => { calls.push(["coupon", acct, c]); return { id: "co_1" }; },
    refund: async (acct, r) => { calls.push(["refund", acct, r]); return { ok: true, id: "re_1" }; },
    setCancelAtPeriodEnd: async (acct, id, flag) => { calls.push(["cancel_at_end", acct, id, flag]); return {}; },
    cancelSubscriptionNow: async (acct, id) => { calls.push(["cancel_now", acct, id]); return {}; },
  };
}

function setup({ stripe = null } = {}) {
  const db = makeDb();
  const clock = { t: Date.UTC(2026, 10, 1, 9) };
  const billing = createBillingService({ db, provider: mock, clock: () => clock.t });
  const sent = { email: [], sms: [] };
  const notify = { email: async (m) => { sent.email.push(m); }, sms: async (m) => { sent.sms.push(m); } };
  const pay = createPaymentsService({ db, provider: mock, billing, clock: () => clock.t, stripe, notify, appUrl: () => "https://app.test" });
  db.store.set("Agency/A", { name: "Agency A" });
  db.store.set("SubAccount/s1", { name: "Client One", agency_id: "A", email: "c@one.com" });
  db.store.set("Contact/c1", { sub_account_id: "s1", first_name: "Pat", last_name: "Lee", email: "pat@x.com", phone: "+15551234567" });
  db.store.set("Contact/c2", { sub_account_id: "other", first_name: "Eve" });
  return { db, billing, pay, clock, sent };
}

// ------------------------------------------------------------- pure helpers ----
test("interval math: month-end clamping, anchored periods, weeks/days/years with counts", () => {
  const jan31 = Date.UTC(2027, 0, 31);
  assert.equal(new Date(addInterval(jan31, "month", 1)).toISOString().slice(0, 10), "2027-02-28");
  assert.equal(new Date(nthPeriod(jan31, "month", 1, 2)).toISOString().slice(0, 10), "2027-03-31"); // no drift
  assert.equal(new Date(addInterval(Date.UTC(2028, 0, 31), "month", 1)).toISOString().slice(0, 10), "2028-02-29");
  assert.equal(new Date(addInterval(Date.UTC(2028, 1, 29), "year", 1)).toISOString().slice(0, 10), "2029-02-28");
  assert.equal(new Date(addInterval(jan31, "month", 3)).toISOString().slice(0, 10), "2027-04-30");
  assert.equal(addInterval(jan31, "week", 2) - jan31, 14 * core.DAY);
  assert.equal(addInterval(jan31, "day", 10) - jan31, 10 * core.DAY);
  assert.equal(new Date(addInterval(Date.UTC(2026, 11, 15), "month", 1)).toISOString().slice(0, 10), "2027-01-15");
  assert.equal(monthlyValue(12000, "year"), 1000);
  assert.equal(monthlyValue(1000, "month", 2), 500);
});

test("totals: manual discount, coupon (percent/amount) then tax; coupon validity", () => {
  const items = [{ qty: 2, unit_cents: 5000 }];
  assert.equal(computeTotals(items, { discountPercent: 10, taxPercent: 10 }).total_cents, 9900);
  const pct = computeTotals(items, { coupon: { type: "percent", value: 25 }, taxPercent: 8 });
  assert.deepEqual([pct.coupon_discount_cents, pct.tax_cents, pct.total_cents], [2500, 600, 8100]);
  assert.equal(computeTotals(items, { coupon: { type: "amount", value: 999999 } }).total_cents, 0);
  const now = Date.UTC(2026, 10, 1);
  assert.match(couponProblem({ is_active: true, expires_on: "2026-10-31" }, now), /expired/);
  assert.match(couponProblem({ is_active: true, max_uses: 2, uses: 2 }, now), /limit/);
  assert.equal(couponProblem({ is_active: true, max_uses: 0, uses: 99 }, now), null);
});

test("reminders: fires the latest due offset once, never before it is due", () => {
  const now = Date.UTC(2026, 10, 10);
  assert.equal(reminderDue({ due_date: "2026-11-20" }, [-3, 1, 7], now), null);
  assert.deepEqual(reminderDue({ due_date: "2026-11-13" }, [-3, 1, 7], now), { offset: -3, skipped: [] });
  assert.deepEqual(reminderDue({ due_date: "2026-11-01" }, [-3, 1, 7], now), { offset: 7, skipped: [1, -3] });
  assert.equal(reminderDue({ due_date: "2026-11-01", reminders_sent: [7] }, [-3, 1, 7], now)?.offset, 1);
});

test("PDF: valid header, xref and multi-page for long invoices", () => {
  const items = Array.from({ length: 60 }, (_, i) => ({ name: `Service line ${i} (with "quotes") \\ and émojis ✓`, qty: 1, unit_cents: 1000 }));
  const pdf = buildDocumentPdf({ type: "invoice", doc: { number: "INV-1001", items, subtotal_cents: 60000, total_cents: 60000, status: "sent", customer_name: "Pat" }, business: { name: "Client One" } }).toString("latin1");
  assert.ok(pdf.startsWith("%PDF-1.4"));
  assert.ok(pdf.trimEnd().endsWith("%%EOF"));
  const xref = Number(pdf.match(/startxref\n(\d+)/)[1]);
  assert.equal(pdf.slice(xref, xref + 4), "xref");
  assert.ok(/\/Count [2-9]/.test(pdf), "long invoice spans pages");
  assert.ok(!/[^\x00-\xFF]/.test(pdf));
});

// --------------------------------------------------------------- test mode ----
test("test mode refuses real-looking cards and only takes Stripe test numbers", async () => {
  const { pay, billing } = setup();
  await billing.connectStripe("sub_s1", {});
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", customer_email: "p@x.com", items: [{ name: "Work", qty: 1, unit_cents: 5000 }] });
  await pay.invoiceAction("s1", inv.id, "send", { channels: {} });
  await assert.rejects(pay.publicPay("invoice", inv.public_token, { card: { ...GOOD, number: "4539 1488 0343 6467" } }), /only accepts Stripe test cards/);
  const ok = await pay.publicPay("invoice", inv.public_token, { card: GOOD });
  assert.equal(ok.amount_cents, 5000);
  const pub = await pay.getPublic("invoice", inv.public_token);
  assert.equal(pub.status, "paid");
  assert.equal(pub.test_mode, true);
});

test("invoices: sequential numbers, tax rates, send by email + SMS with branded link, reminders, PDF data", async () => {
  const { pay, sent, clock } = setup();
  await pay.saveSettings("s1", { tax_rates: [{ name: "GST", percent: 18 }], business: { name: "Client One Plumbing", email: "billing@one.com" } });
  const { tax_rates: [gst] } = await pay.getSettings("s1");
  const a = await pay.save("invoice", "s1", { customer_name: "Pat", contact_id: "c1", items: [{ name: "Fix", qty: 1, unit_cents: 10000 }], tax_rate_id: gst.id, due_date: "2026-11-05" });
  const b = await pay.save("invoice", "s1", { customer_name: "Sam", items: [{ name: "Fix", qty: 1, unit_cents: 100 }] });
  assert.equal(a.number, "INV-1001");
  assert.equal(b.number, "INV-1002");
  assert.equal(a.total_cents, 11800);
  assert.equal(a.tax_name, "GST");

  const r = await pay.invoiceAction("s1", a.id, "send", { channels: { email: true, sms: true } });
  assert.equal(r.url, `https://app.test/pay/invoice/${a.public_token}`);
  assert.equal(r.delivery.email.ok, true);
  assert.equal(r.delivery.sms.ok, true);
  assert.equal(sent.email[0].to, "pat@x.com"); // taken from the linked contact
  assert.match(sent.email[0].subject, /INV-1001 from Client One Plumbing/);
  assert.ok(sent.email[0].html.includes(r.url));
  assert.ok(sent.sms[0].message.includes(r.url));

  clock.t = Date.UTC(2026, 10, 6, 9); // 1 day overdue
  const rem = await pay.sendReminders();
  assert.equal(rem.length, 1);
  assert.equal(rem[0].offset, 1);
  assert.match(sent.email.at(-1).subject, /Overdue/);
  assert.equal((await pay.sendReminders()).length, 0); // once per offset
  await pay.saveSettings("s1", { reminders: { enabled: false } });
  clock.t = Date.UTC(2026, 10, 20, 9);
  assert.equal((await pay.sendReminders()).length, 0);

  const pdf = await pay.pdfDataOwned("s1", "invoice", a.id);
  assert.equal(pdf.business.name, "Client One Plumbing");
  await assert.rejects(pay.pdfDataOwned("other", "invoice", a.id), /Not found/);
});

test("recurring invoices: template generates sent invoices on schedule and stops at end date", async () => {
  const { pay, clock, sent } = setup();
  const tpl = await pay.save("invoice", "s1", {
    customer_name: "Pat", customer_email: "pat@x.com", items: [{ name: "Retainer", qty: 1, unit_cents: 20000 }],
    recurring: { interval: "month", interval_count: 1, start_date: "2026-11-01", end_date: "2027-01-15", due_in_days: 7 },
  });
  assert.equal(tpl.status, "recurring");
  await assert.rejects(pay.publicPay("invoice", tpl.public_token, { card: GOOD }), /does not exist/);
  const first = await pay.generateRecurring();
  assert.equal(first.length, 1);
  const invoices = (await pay.list("invoice", "s1")).filter((i) => i.parent_id === tpl.id);
  assert.equal(invoices[0].status, "sent");
  assert.equal(invoices[0].due_date, "2026-11-08");
  assert.equal(sent.email.length, 1);
  assert.equal((await pay.generateRecurring()).length, 0); // not due again yet
  clock.t = Date.UTC(2026, 11, 1, 9);
  assert.equal((await pay.generateRecurring()).length, 1);
  clock.t = Date.UTC(2027, 0, 1, 9);
  assert.equal((await pay.generateRecurring()).length, 1);
  const t = (await pay.list("invoice", "s1")).find((i) => i.id === tpl.id);
  assert.equal(t.recurring_active, false); // next (Feb 1) is past the end date
  assert.equal(t.recurring_cycles, 3);
});

test("subscriptions (test mode): renew on the anchored date, dunning with retries, cancel at period end", async () => {
  const { pay, billing, clock, db } = setup();
  await billing.connectStripe("sub_s1", {});
  await pay.saveSettings("s1", { subscriptions: { retry_days: [1, 3], final_action: "cancel" } });
  clock.t = Date.UTC(2027, 0, 31, 9);
  const prod = await pay.save("product", "s1", { name: "Membership", price_cents: 2900, interval: "month", interval_count: 1 });
  const link = await pay.save("link", "s1", { name: "Join", items: [{ name: "Membership", qty: 1, unit_cents: 2900, product_id: prod.id }] });
  await pay.publicPay("link", link.public_token, { card: GOOD, payer: { email: "m@x.com", name: "Mo" } });
  await assert.rejects(pay.publicPay("link", link.public_token, { card: FAILS_LATER, payer: { email: "f@x.com", name: "Fay" } }), /declined/);
  await pay.publicPay("link", link.public_token, { card: GOOD, payer: { email: "f@x.com", name: "Fay" } });
  let subs = await pay.list("subscription", "s1");
  // Fay's saved test card starts failing (what 4000 0000 0000 0341 does in Stripe's test mode).
  const fayId = subs.find((s) => s.customer_email === "f@x.com").id;
  db.store.set(`PaySubscription/${fayId}`, { ...db.store.get(`PaySubscription/${fayId}`), mock_behavior: "fail_on_charge" });
  const mo = subs.find((s) => s.customer_email === "m@x.com");
  assert.equal(mo.next_billing_at.slice(0, 10), "2027-02-28");

  clock.t = Date.UTC(2027, 1, 28, 10);
  await pay.renewSubscriptions();
  subs = await pay.list("subscription", "s1");
  const mo2 = subs.find((s) => s.id === mo.id);
  assert.equal(mo2.status, "active");
  assert.equal(mo2.next_billing_at.slice(0, 10), "2027-03-31"); // anchored to the 31st, no drift
  assert.equal((await pay.list("transaction", "s1")).filter((t) => t.source === "subscription" && t.status === "succeeded").length, 1);

  const fay = subs.find((s) => s.id === fayId);
  assert.equal(fay.status, "past_due");
  assert.equal(fay.retry_count, 1);
  clock.t += 1 * core.DAY;
  await pay.renewSubscriptions();
  assert.equal((await pay.list("subscription", "s1")).find((s) => s.id === fayId).status, "past_due");
  clock.t += 3 * core.DAY;
  await pay.renewSubscriptions();
  assert.equal((await pay.list("subscription", "s1")).find((s) => s.id === fayId).status, "canceled");
  assert.equal((await pay.list("transaction", "s1")).filter((t) => t.source === "subscription" && t.status === "failed").length, 3);

  await pay.cancelSubscription("s1", mo.id, { atPeriodEnd: true });
  let cur = (await pay.list("subscription", "s1")).find((s) => s.id === mo.id);
  assert.equal(cur.status, "active");
  assert.equal(cur.cancel_at_period_end, true);
  await pay.resumeSubscription("s1", mo.id);
  await pay.cancelSubscription("s1", mo.id, { atPeriodEnd: true });
  clock.t = Date.UTC(2027, 2, 31, 10);
  const r = await pay.renewSubscriptions();
  assert.ok(r.some((x) => x.id === mo.id && x.result === "canceled_at_period_end"));
  cur = (await pay.list("subscription", "s1")).find((s) => s.id === mo.id);
  assert.equal(cur.status, "canceled");
});

test("coupons: unique codes, applied on payment links, max uses enforced, expiry", async () => {
  const { pay, billing } = setup();
  await billing.connectStripe("sub_s1", {});
  await pay.save("coupon", "s1", { code: "save20", type: "percent", value: 20, max_uses: 1 });
  await assert.rejects(pay.save("coupon", "s1", { code: "SAVE20", type: "amount", value: 500 }), /already exists/);
  await pay.save("coupon", "s1", { code: "OLD", type: "amount", value: 500, expires_on: "2026-01-01" });
  const link = await pay.save("link", "s1", { name: "Consult", items: [{ name: "Consult", qty: 1, unit_cents: 10000 }] });
  const preview = await pay.getPublic("link", link.public_token, { couponCode: "save20" });
  assert.equal(preview.total_cents, 8000);
  await assert.rejects(pay.getPublic("link", link.public_token, { couponCode: "OLD" }), /expired/);
  const r = await pay.publicPay("link", link.public_token, { card: GOOD, payer: { email: "a@x.com", coupon_code: "SAVE20" } });
  assert.equal(r.amount_cents, 8000);
  assert.equal((await pay.list("coupon", "s1")).find((c) => c.code === "SAVE20").uses, 1);
  await assert.rejects(pay.publicPay("link", link.public_token, { card: GOOD, payer: { email: "b@x.com", coupon_code: "SAVE20" } }), /usage limit/);
  // coupons on invoices
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", items: [{ name: "X", qty: 1, unit_cents: 10000 }], coupon_code: "OLD" }).catch((e) => e);
  assert.match(inv.message, /expired/);
});

test("estimates: send, public accept, convert to invoice; tenant isolation", async () => {
  const { pay, sent } = setup();
  const est = await pay.save("estimate", "s1", { customer_name: "Pat", customer_email: "pat@x.com", items: [{ name: "Kitchen", qty: 1, unit_cents: 500000 }], expires_on: "2026-12-01" });
  assert.equal(est.number, "EST-1001");
  await assert.rejects(pay.estimateRespond(est.public_token, { accept: true, name: "Pat" }), /not been sent/);
  const s = await pay.estimateAction("s1", est.id, "send");
  assert.equal(s.url, `https://app.test/pay/estimate/${est.public_token}`);
  assert.match(sent.email[0].subject, /Estimate EST-1001/);
  await assert.rejects(pay.estimateRespond(est.public_token, { accept: true, name: "" }), /full name/);
  await pay.estimateRespond(est.public_token, { accept: true, name: "Pat Lee" });
  assert.equal((await pay.getPublic("estimate", est.public_token)).status, "accepted");
  await assert.rejects(pay.estimateAction("other", est.id, "convert"), /Not found/);
  const conv = await pay.estimateAction("s1", est.id, "convert", { send: true });
  assert.equal(conv.number, "INV-1001");
  const inv = (await pay.list("invoice", "s1"))[0];
  assert.equal(inv.status, "sent");
  assert.equal(inv.total_cents, 500000);
  assert.equal(inv.estimate_id, est.id);
  await assert.rejects(pay.estimateAction("s1", est.id, "convert"), /already/);
});

test("text-to-pay contract: invoice for one-time amounts, link for recurring products, contact must belong to the account", async () => {
  const { pay } = setup();
  const r = await pay.createPaymentLinkForContact("s1", { contactId: "c1", amountCents: 4500, description: "Deposit" });
  assert.equal(r.type, "invoice");
  assert.equal(r.url, `https://app.test/pay/invoice/${r.token}`);
  assert.equal(r.amount_cents, 4500);
  const inv = (await pay.list("invoice", "s1")).find((i) => i.id === r.id);
  assert.equal(inv.status, "sent");
  assert.equal(inv.customer_name, "Pat Lee");
  await assert.rejects(pay.createPaymentLinkForContact("s1", { contactId: "c2", amountCents: 4500 }), /Contact not found/);
  await assert.rejects(pay.createPaymentLinkForContact("s1", { contactId: "c1", amountCents: 10 }), /at least/);
  const prod = await pay.save("product", "s1", { name: "Gym", price_cents: 3000, interval: "month" });
  const l = await pay.createPaymentLinkForContact("s1", { contactId: "c1", productId: prod.id });
  assert.equal(l.type, "link");
  assert.match(l.url, /\/pay\/link\//);
});

// ------------------------------------------------------------- Stripe mode ----
test("Stripe Connect OAuth: one-time state, connected account stored server-side and mirrored", async () => {
  const gw = fakeGateway();
  const { pay, db, clock } = setup({ stripe: gw });
  await assert.rejects(pay.mockConnect("s1"), /Use Connect with Stripe/);
  const { url } = await pay.stripeConnectUrl("s1", { uid: "u1", redirectUri: "https://fn.test/cb", returnTo: "https://app.test" });
  const state = new URL(url).searchParams.get("state");
  assert.equal((await pay.stripeConnectCallback({ code: "ac_x", state: "f".repeat(48) })).error, "invalid_state");
  const out = await pay.stripeConnectCallback({ code: "ac_123", state });
  assert.deepEqual([out.ok, out.accountId, out.returnTo], [true, "s1", "https://app.test"]);
  assert.equal((await pay.stripeConnectCallback({ code: "ac_123", state })).error, "invalid_state"); // single use
  const conn = await pay.connection("s1");
  assert.deepEqual([conn.mode, conn.connected, conn.account_id], ["stripe", true, "acct_123"]);
  assert.equal(db.store.get("SubAccount/s1").stripe_connect.account_id, "acct_123");
  // expired state
  const { url: url2 } = await pay.stripeConnectUrl("s1", { uid: "u1", redirectUri: "https://fn.test/cb" });
  clock.t += 16 * 60 * 1000;
  assert.equal((await pay.stripeConnectCallback({ code: "ac_1", state: new URL(url2).searchParams.get("state") })).error, "expired");
  await pay.stripeDisconnect("s1");
  assert.equal((await pay.connection("s1")).connected, false);
  assert.deepEqual(gw.calls.at(-1), ["deauthorize", "acct_123"]);
});

async function stripeConnected() {
  const gw = fakeGateway();
  const ctx = setup({ stripe: gw });
  const { url } = await ctx.pay.stripeConnectUrl("s1", { uid: "u1", redirectUri: "https://fn.test/cb" });
  await ctx.pay.stripeConnectCallback({ code: "ac_1", state: new URL(url).searchParams.get("state") });
  return { ...ctx, gw };
}

test("Stripe mode: Checkout Session on the connected account; no raw cards; webhook marks paid idempotently", async () => {
  const { pay, gw } = await stripeConnected();
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", customer_email: "pat@x.com", items: [{ name: "Work", qty: 1, unit_cents: 12000 }] });
  await pay.invoiceAction("s1", inv.id, "send", { channels: {} });
  await assert.rejects(pay.publicPay("invoice", inv.public_token, { card: GOOD }), /Stripe Checkout/);
  const pub = await pay.getPublic("invoice", inv.public_token);
  assert.deepEqual([pub.mode, pub.payments_ready, pub.test_cards.length], ["stripe", true, 0]);
  const co = await pay.createCheckout("invoice", inv.public_token, { origin: "https://custom.test" });
  assert.equal(co.url, "https://checkout.stripe.com/c/pay/cs_test_1");
  const [, acct, params] = gw.calls.find((c) => c[0] === "checkout");
  assert.equal(acct, "acct_123");
  assert.equal(params.mode, "payment");
  assert.equal(params.line_items[0].price_data.unit_amount, 12000);
  assert.ok(params.success_url.startsWith(`https://custom.test/pay/invoice/${inv.public_token}?checkout=success`));
  assert.equal(params.metadata.source_id, inv.id);

  const session = { id: "cs_test_1", payment_status: "paid", amount_total: 12000, payment_intent: "pi_1", customer_details: { email: "pat@x.com" }, metadata: params.metadata };
  // forged by another connected account -> ignored
  const forged = await pay.handleStripeEvent({ id: "evt_0", type: "checkout.session.completed", account: "acct_evil", data: { object: session } });
  assert.equal(forged.ignored, "account mismatch");
  const ev = { id: "evt_1", type: "checkout.session.completed", account: "acct_123", data: { object: session } };
  assert.equal((await pay.handleStripeEvent(ev)).ok, true);
  assert.equal((await pay.handleStripeEvent(ev)).duplicate, true);
  assert.equal((await pay.handleStripeEvent({ ...ev, id: "evt_2" })).duplicate, true); // same session, new event id
  const txs = await pay.list("transaction", "s1");
  assert.equal(txs.length, 1);
  assert.equal(txs[0].provider_payment_intent, "pi_1");
  assert.equal((await pay.list("invoice", "s1"))[0].status, "paid");

  // partial refund through Stripe
  const rf = await pay.refund("s1", txs[0].id, { amountCents: 2000 });
  assert.equal(rf.status, "partially_refunded");
  assert.deepEqual(gw.calls.find((c) => c[0] === "refund").slice(1), ["acct_123", { paymentIntent: "pi_1", chargeId: null, amount: 2000 }]);
  await assert.rejects(pay.refund("s1", txs[0].id, { amountCents: 20000 }), /up to/);
});

test("Stripe mode: recurring link -> subscription checkout with coupon; subscription webhooks drive renewals and cancellation", async () => {
  const { pay, gw } = await stripeConnected();
  const prod = await pay.save("product", "s1", { name: "Club", price_cents: 5000, interval: "week", interval_count: 2 });
  const link = await pay.save("link", "s1", { name: "Club", items: [{ name: "Club", qty: 1, unit_cents: 5000, product_id: prod.id }] });
  await pay.save("coupon", "s1", { code: "TEN", type: "amount", value: 1000 });
  await pay.createCheckout("link", link.public_token, { payer: { email: "m@x.com", name: "Mo", coupon_code: "TEN" } });
  const [, , params] = gw.calls.find((c) => c[0] === "checkout");
  assert.equal(params.mode, "subscription");
  assert.deepEqual(params.line_items[0].price_data.recurring, { interval: "week", interval_count: 2 });
  assert.deepEqual(params.discounts, [{ coupon: "co_1" }]);

  await pay.handleStripeEvent({ id: "evt_s1", type: "checkout.session.completed", account: "acct_123", data: { object: { id: "cs_2", payment_status: "paid", amount_total: 4000, subscription: "sub_9", customer: "cus_9", customer_details: { email: "m@x.com" }, metadata: params.metadata } } });
  let sub = (await pay.list("subscription", "s1"))[0];
  assert.deepEqual([sub.mode, sub.stripe_subscription_id, sub.status], ["stripe", "sub_9", "active"]);
  assert.equal((await pay.list("coupon", "s1"))[0].uses, 1);

  // Test-mode renewal job never touches Stripe subscriptions
  assert.equal((await pay.renewSubscriptions(Date.UTC(2030, 0, 1))).length, 0);

  await pay.handleStripeEvent({ id: "evt_s2", type: "invoice.payment_failed", account: "acct_123", data: { object: { id: "in_2", subscription: "sub_9", amount_due: 5000, attempt_count: 1 } } });
  sub = (await pay.list("subscription", "s1"))[0];
  assert.equal(sub.status, "past_due");
  await pay.handleStripeEvent({ id: "evt_s3", type: "invoice.paid", account: "acct_123", data: { object: { id: "in_2", subscription: "sub_9", amount_paid: 5000, billing_reason: "subscription_cycle", lines: { data: [{ period: { start: 1800000000, end: 1801209600 } }] } } } });
  sub = (await pay.list("subscription", "s1"))[0];
  assert.equal(sub.status, "active");
  assert.equal(sub.next_billing_at, new Date(1801209600 * 1000).toISOString());

  await pay.cancelSubscription("s1", sub.id, { atPeriodEnd: true });
  assert.deepEqual(gw.calls.find((c) => c[0] === "cancel_at_end").slice(1), ["acct_123", "sub_9", true]);
  await pay.handleStripeEvent({ id: "evt_s4", type: "customer.subscription.deleted", account: "acct_123", data: { object: { id: "sub_9", status: "canceled" } } });
  assert.equal((await pay.list("subscription", "s1"))[0].status, "canceled");
});

test("stripe gateway degrades gracefully without the SDK/secret", () => {
  const prev = process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_SECRET_KEY;
  const gw = createStripeGateway();
  assert.equal(gw.configured, false);
  assert.throws(() => gw.connectUrl({ state: "x", redirectUri: "y" }), /not configured/);
  if (prev) process.env.STRIPE_SECRET_KEY = prev;
});

test("Stripe mode: link payer becomes a contact; first subscription payment gets its ids and can be refunded", async () => {
  const { pay, gw, db } = await stripeConnected();
  const prod = await pay.save("product", "s1", { name: "Club", price_cents: 5000, interval: "month" });
  const link = await pay.save("link", "s1", { name: "Club", items: [{ name: "Club", qty: 1, unit_cents: 5000, product_id: prod.id }] });
  await pay.createCheckout("link", link.public_token, { payer: { email: "New@Payer.com", name: "Nia Payer" } });
  const [, , params] = gw.calls.find((c) => c[0] === "checkout");
  await pay.handleStripeEvent({ id: "evt_n1", type: "checkout.session.completed", account: "acct_123", data: { object: { id: "cs_n", payment_status: "paid", amount_total: 5000, subscription: "sub_n", customer: "cus_n", customer_details: { email: "new@payer.com", name: "Nia Payer" }, metadata: params.metadata } } });
  const contacts = [...db.store.entries()].filter(([k, v]) => k.startsWith("Contact/") && v.email === "new@payer.com");
  assert.equal(contacts.length, 1, "the payer was added as a contact");
  assert.equal(contacts[0][1].sub_account_id, "s1");
  let tx = (await pay.list("transaction", "s1"))[0];
  assert.equal(tx.contact_id, contacts[0][0].split("/")[1], "payment is linked to the contact, so workflows fire");
  await assert.rejects(pay.refund("s1", tx.id, {}), /hasn't confirmed/);
  // Stripe's first invoice for the subscription carries the payment intent.
  await pay.handleStripeEvent({ id: "evt_n2", type: "invoice.paid", account: "acct_123", data: { object: { id: "in_n1", subscription: "sub_n", billing_reason: "subscription_create", payment_intent: "pi_first", amount_paid: 5000 } } });
  tx = (await pay.list("transaction", "s1"))[0];
  assert.equal(tx.provider_payment_intent, "pi_first");
  assert.equal((await pay.refund("s1", tx.id, {})).status, "refunded");
});

test("Stripe webhook: a failed processing attempt is retried, not dropped as a duplicate", async () => {
  const { pay, db } = await stripeConnected();
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", customer_email: "pat@x.com", items: [{ name: "Work", qty: 1, unit_cents: 3000 }] });
  await pay.invoiceAction("s1", inv.id, "send", { channels: {} });
  const meta = { app: "nirantar", account_id: "s1", source_type: "invoice", source_id: inv.id };
  const ev = { id: "evt_r1", type: "checkout.session.completed", account: "acct_123", data: { object: { id: "cs_r", payment_status: "paid", amount_total: 3000, payment_intent: "pi_r", customer_details: { email: "pat@x.com" }, metadata: meta } } };
  const orig = db.collection;
  db.collection = (c) => { if (c === "PayInvoice") throw new Error("Firestore unavailable"); return orig(c); };
  await assert.rejects(pay.handleStripeEvent(ev), /unavailable/);
  db.collection = orig;
  assert.equal((await pay.handleStripeEvent(ev)).ok, true, "Stripe's retry is processed");
  assert.equal((await pay.list("invoice", "s1"))[0].status, "paid");
});

test("reminders and estimate expiry never overwrite a document that changed meanwhile; DND is respected", async () => {
  const { pay, db, clock, sent } = setup();
  const inv = await pay.save("invoice", "s1", { contact_id: "c1", customer_name: "Pat", items: [{ name: "Work", qty: 1, unit_cents: 5000 }], due_date: "2026-11-02" });
  await pay.invoiceAction("s1", inv.id, "send", { channels: {} });
  await pay.saveSettings("s1", { reminders: { enabled: true, offsets: [1], channels: { email: true, sms: true } } });
  // Paid between the reminder query and the reminder write: the reminder must not resurrect "sent".
  const key = `PayInvoice/${inv.id}`;
  const origGet = db.collection;
  let flipped = false;
  db.collection = (c) => {
    const col = origGet(c);
    if (c !== "PayInvoice") return col;
    return { ...col, where: (...a) => { const q = col.where(...a); return { ...q, limit: (n) => ({ get: async () => { const r = await q.limit(n).get(); if (!flipped) { flipped = true; db.store.set(key, { ...db.store.get(key), status: "paid" }); } return r; } }) }; } };
  };
  clock.t = Date.UTC(2026, 10, 4);
  const out = await pay.sendReminders(clock.t);
  db.collection = origGet;
  assert.equal(out.length, 0, "no reminder for an invoice that was just paid");
  assert.equal(db.store.get(key).status, "paid");
  // DND: email off for the contact -> the invoice email is skipped with a reason.
  db.store.set("Contact/c1", { ...db.store.get("Contact/c1"), dnd_settings: { email: true } });
  const inv2 = await pay.save("invoice", "s1", { contact_id: "c1", customer_name: "Pat", items: [{ name: "Work", qty: 1, unit_cents: 100 }] });
  const before = sent.email.length;
  const r = await pay.invoiceAction("s1", inv2.id, "send", { channels: { email: true, sms: false } });
  assert.match(r.delivery.email.error, /Do Not Disturb/);
  assert.equal(sent.email.length, before);
});

// -------------------------------------------------- due dates, send / pay races ----
test("invoices default the due date to issue date + payment terms (7 days when terms are invalid)", async () => {
  const { pay, db } = setup(); // clock: 2026-11-01
  const a = await pay.save("invoice", "s1", { customer_name: "Pat", items: [{ name: "Fix", qty: 1, unit_cents: 100 }] });
  assert.equal(a.issue_date, "2026-11-01");
  assert.equal(a.due_date, "2026-11-15"); // default terms: 14 days
  await pay.saveSettings("s1", { payment_terms_days: 30 });
  const b = await pay.save("invoice", "s1", { customer_name: "Pat", issue_date: "2026-12-01", items: [{ name: "Fix", qty: 1, unit_cents: 100 }] });
  assert.equal(b.due_date, "2026-12-31");
  const c = await pay.save("invoice", "s1", { customer_name: "Pat", due_date: "2026-11-20", items: [{ name: "Fix", qty: 1, unit_cents: 100 }] });
  assert.equal(c.due_date, "2026-11-20", "an explicit due date wins");
  db.store.set("PaySettings/s1", { ...db.store.get("PaySettings/s1"), payment_terms_days: "abc" });
  const d = await pay.save("invoice", "s1", { customer_name: "Pat", items: [{ name: "Fix", qty: 1, unit_cents: 100 }] });
  assert.equal(d.due_date, "2026-11-08");
  // editing keeps the original issue date
  const e = await pay.save("invoice", "s1", { customer_name: "Pat Lee", items: [{ name: "Fix", qty: 1, unit_cents: 100 }] }, b.id);
  assert.equal(e.issue_date, "2026-12-01");
  assert.equal(e.due_date, "2026-12-08");
});

test("send / resend: a double click or Send + Resend race delivers once; a sent invoice is not 'sent' again", async () => {
  const { pay, sent, db } = setup();
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", contact_id: "c1", items: [{ name: "Fix", qty: 1, unit_cents: 100 }] });
  const results = await Promise.allSettled([
    pay.invoiceAction("s1", inv.id, "send", { channels: { email: true } }),
    pay.invoiceAction("s1", inv.id, "send", { channels: { email: true } }),
    pay.invoiceAction("s1", inv.id, "resend", { channels: { email: true } }),
  ]);
  assert.equal(sent.email.length, 1, "one email for three clicks");
  assert.equal(results.filter((r) => r.status === "fulfilled" && !r.value.already_sent).length, 1);
  const stored = db.store.get(`PayInvoice/${inv.id}`) || [...db.store.entries()].find(([k]) => k.endsWith(`/${inv.id}`))[1];
  assert.equal(stored.status, "sent");
  assert.equal(stored.send_lock_until, null, "lock released");

  // later: "send" from a stale screen is a no-op, "resend" really sends again
  const again = await pay.invoiceAction("s1", inv.id, "send", { channels: { email: true } });
  assert.equal(again.already_sent, true);
  assert.equal(sent.email.length, 1);
  await pay.invoiceAction("s1", inv.id, "resend", { channels: { email: true } });
  assert.equal(sent.email.length, 2);
});

test("public pay: a paid invoice cannot be paid again; a double submit charges once", async () => {
  const { pay, billing, db } = setup();
  await billing.connectStripe("sub_s1", {});
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", customer_email: "p@x.com", items: [{ name: "Work", qty: 1, unit_cents: 5000 }] });
  await pay.invoiceAction("s1", inv.id, "send", { channels: {} });
  const txs = () => [...db.store.entries()].filter(([k, v]) => v.source === "invoice" && v.source_id === inv.id && v.status === "succeeded");

  const both = await Promise.allSettled([
    pay.publicPay("invoice", inv.public_token, { card: GOOD, payer: { idempotency_key: "page-1" } }),
    pay.publicPay("invoice", inv.public_token, { card: GOOD, payer: { idempotency_key: "page-1" } }),
  ]);
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(both.find((r) => r.status === "rejected").reason.message, /already being processed|already paid|is paid/);
  assert.equal(txs().length, 1, "one payment recorded");
  await assert.rejects(pay.publicPay("invoice", inv.public_token, { card: GOOD }), /This invoice is paid/);
  assert.equal(txs().length, 1);
  // same idempotency key retried after the lock: same charge, recorded once
  const link = await pay.save("link", "s1", { name: "Tip", items: [{ name: "Tip", qty: 1, unit_cents: 500 }] });
  await pay.publicPay("link", link.public_token, { card: GOOD, payer: { email: "a@x.com", idempotency_key: "k-1" } });
  await pay.publicPay("link", link.public_token, { card: GOOD, payer: { email: "a@x.com", idempotency_key: "k-1" } });
  assert.equal([...db.store.values()].filter((v) => v.source === "link" && v.source_id === link.id && v.status === "succeeded").length, 1);
});

test("Stripe mode: a second Pay click reuses the open Checkout Session for the invoice", async () => {
  const { pay, gw } = await stripeConnected();
  gw.retrieveCheckoutSession = async (acct, id) => ({ id, status: "open", url: `https://checkout.stripe.com/c/pay/${id}` });
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", customer_email: "pat@x.com", items: [{ name: "Work", qty: 1, unit_cents: 12000 }] });
  await pay.invoiceAction("s1", inv.id, "send", { channels: {} });
  const first = await pay.createCheckout("invoice", inv.public_token, {});
  const second = await pay.createCheckout("invoice", inv.public_token, {});
  assert.equal(second.session_id, first.session_id);
  assert.equal(second.reused, true);
  assert.equal(gw.calls.filter((c) => c[0] === "checkout").length, 1);
});

test("estimate send: a double click delivers once and releases the lock", async () => {
  const { pay, sent, db } = setup();
  const est = await pay.save("estimate", "s1", { customer_name: "Pat", contact_id: "c1", items: [{ name: "Fix", qty: 1, unit_cents: 100 }] });
  const both = await Promise.allSettled([
    pay.estimateAction("s1", est.id, "send", { channels: { email: true } }),
    pay.estimateAction("s1", est.id, "send", { channels: { email: true } }),
  ]);
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(sent.email.length, 1);
  const stored = [...db.store.entries()].find(([k]) => k.endsWith(`/${est.id}`))[1];
  assert.equal(stored.status, "sent");
  assert.equal(stored.send_lock_until, null);
  await pay.estimateAction("s1", est.id, "send", { channels: { email: true } }); // a later resend still works
  assert.equal(sent.email.length, 2);
});
