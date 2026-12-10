/** Sub-account payments on a real PostgreSQL: documents, numbering / GST, offline payments, sweeps, workflow events, providers. */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { addInterval, computeTotals, reminderDue, couponProblem, monthlyValue } from "../src/payments/model.js";
import { createProviders, createManualProvider, normalizeRazorpayEvent } from "../src/payments/providers.js";
import { assignedTransactionsSql, createPaymentsService } from "../src/payments/service.js";
import { paymentsSweep, localDay } from "../src/payments/sweeps.js";
import { handleRazorpayWebhook } from "../src/payments/routes.js";
import { eventsFromOutbox } from "../src/workflows/sources.js";

Object.assign(USERS, {
  payNoRecord: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { payments: { record_payments: false } } },
  payOff: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { payments: { enabled: false } } },
});

const RZP_ENV = { PAYMENTS_RAZORPAY_ENABLED: "true", RAZORPAY_KEY_ID: "rzp_test_notreal", RAZORPAY_KEY_SECRET: "test_key_secret_not_real", RAZORPAY_WEBHOOK_SECRET: "whsec_test_not_real" };
const sent = [];
const notify = { email: async (m) => { sent.push({ ch: "email", ...m }); }, sms: async (m) => { sent.push({ ch: "sms", ...m }); } };

let db;
let app;
const filesDir = fs.mkdtempSync(path.join(os.tmpdir(), "pay-files-"));
const config = { logger: false, streamSecret: "s", corsOrigins: [], paymentsNotify: notify, billingMailer: null, publicBaseUrl: "https://crm.example.test", publicApiUrl: "https://crm.example.test/api", files: { dir: filesDir }, emailTransport: null };

before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
  fs.rmSync(filesDir, { recursive: true, force: true });
});

const hub = (body, uid = "agencyOwner") => app.inject({ method: "POST", url: "/v1/callables/paymentsHub", headers: auth(uid), payload: { accountId: "S1", ...body } });
const ok = async (body, uid) => {
  const r = await hub(body, uid);
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
};
const pub = (body) => app.inject({ method: "POST", url: "/v1/public/payments", payload: body });
const outbox = async (id) => (await db.pool.query("SELECT * FROM outbox WHERE entity_id = $1 ORDER BY id", [id])).rows;
const item = (name, unit_cents, qty = 1) => ({ name, unit_cents, qty });

describe("pure helpers", () => {
  test("calendar-correct intervals, totals, reminders, coupons, MRR", () => {
    const jan31 = Date.UTC(2026, 0, 31);
    assert.equal(new Date(addInterval(jan31, "month")).toISOString().slice(0, 10), "2026-02-28");
    assert.equal(new Date(addInterval(jan31, "month", 2)).toISOString().slice(0, 10), "2026-03-31");
    assert.equal(new Date(addInterval(Date.UTC(2028, 1, 29), "year")).toISOString().slice(0, 10), "2029-02-28");
    assert.deepEqual(computeTotals([item("a", 1000, 3)], { discountPercent: 10, coupon: { type: "amount", value: 200 }, taxPercent: 18 }),
      { subtotal_cents: 3000, discount_cents: 500, coupon_discount_cents: 200, tax_cents: 450, total_cents: 2950 });
    const now = Date.UTC(2026, 10, 20);
    assert.deepEqual(reminderDue({ due_date: "2026-11-10", reminders_sent: [] }, [-3, 1, 7, 14], now), { offset: 7, skipped: [1, -3] });
    assert.equal(reminderDue({ due_date: "2026-11-10", reminders_sent: [7, 1, -3] }, [-3, 1, 7, 14], now), null);
    assert.equal(couponProblem({ is_active: true, max_uses: 1, uses: 1 }, now), "This coupon has reached its usage limit.");
    assert.equal(monthlyValue(120000, "year"), 10000);
    assert.equal(localDay(Date.UTC(2026, 10, 29, 20, 0), "Asia/Kolkata"), "2026-11-30");
  });

  test("Razorpay webhook body -> normalized events (payment.captured, refund.processed, UPI dummy failure ignored)", () => {
    const e = normalizeRazorpayEvent({ event: "payment.captured", payload: { payment: { entity: { id: "pay_1", order_id: "order_1", amount: 5000, currency: "INR", notes: { reference: "pinv_X" } } } } });
    assert.deepEqual([e[0].type, e[0].paymentId, e[0].orderId, e[0].amountMinor, e[0].currency, e[0].reference], ["payment.succeeded", "pay_1", "order_1", 5000, "inr", "pinv_X"]);
    assert.equal(normalizeRazorpayEvent({ event: "refund.processed", payload: { refund: { entity: { id: "rfnd_1", payment_id: "pay_1", amount: 100, currency: "INR" } } } })[0].type, "refund.succeeded");
    assert.deepEqual(normalizeRazorpayEvent({ event: "payment.failed", payload: { payment: { entity: { id: "p", error_reason: "upi_dummy_payment" } } } }), []);
    assert.deepEqual(normalizeRazorpayEvent({ event: "payment.authorized", payload: {} }), []);
  });
});

describe("providers", () => {
  test("manual records only; Razorpay stays off without the switch and all three secrets", async () => {
    const m = createManualProvider();
    await assert.rejects(m.createCheckout({}), (e) => e.providerCode === "provider_unavailable");
    assert.deepEqual(await m.refund({ amountMinor: 5 }), { refundId: null, status: "succeeded", amountMinor: 5, manual: true });
    assert.equal(createProviders({}).razorpay.configured, false);
    assert.match(createProviders({ ...RZP_ENV, PAYMENTS_RAZORPAY_ENABLED: "" }).razorpay.problem, /switched off/);
    assert.match(createProviders({ ...RZP_ENV, RAZORPAY_WEBHOOK_SECRET: "" }).razorpay.problem, /WEBHOOK_SECRET/);
    assert.equal(createProviders({ PAYMENTS_RAZORPAY_ENABLED: "true" }).forSettings({ provider: "razorpay" }).name, "manual");
    assert.equal(createProviders(RZP_ENV).forSettings({ provider: "razorpay" }).name, "razorpay");
  });

  test("Razorpay signatures: webhook HMAC of the raw body and Checkout HMAC(order_id|payment_id) match independently computed vectors", () => {
    const rzp = createProviders(RZP_ENV).razorpay;
    const body = '{"entity":"event","account_id":"acc_test","event":"payment.captured","contains":["payment"],"payload":{"payment":{"entity":{"id":"pay_TEST0001","entity":"payment","amount":118000,"currency":"INR","status":"captured","order_id":"order_TEST0001","method":"upi","notes":{"reference":"pinv_INVOICEID"}}}},"created_at":1764400000}';
    const vector = "956574d40d79774c4d0b733b2e64f55cb21ac64028535107ca2e84866311cbe9"; // Python hmac.new(secret, body, sha256)
    const v = rzp.verifyWebhook(Buffer.from(body), { "X-Razorpay-Signature": vector, "x-razorpay-event-id": "evt_1" });
    assert.equal(v.eventId, "evt_1");
    assert.equal(v.event.payload.payment.entity.id, "pay_TEST0001");
    assert.throws(() => rzp.verifyWebhook(Buffer.from(body.replace("118000", "118001")), { "x-razorpay-signature": vector }), /Invalid webhook signature/);
    assert.throws(() => rzp.verifyWebhook(Buffer.from(body), { "x-razorpay-signature": "00".repeat(32) }), /Invalid webhook signature/);
    assert.throws(() => rzp.verifyWebhook(Buffer.from(body), {}), /Invalid webhook signature/);
    assert.equal(rzp.verifyPaymentSignature("order_IluGWxBm9U8zJ8", "pay_IluGWxBm9U8zJ8", "7c7fe7c123d9b6724cf7f80d877f285d06eaa0dc45a87c1fbf75b25a0ee98e04"), true);
    assert.equal(rzp.verifyPaymentSignature("order_IluGWxBm9U8zJ8", "pay_other", "7c7fe7c123d9b6724cf7f80d877f285d06eaa0dc45a87c1fbf75b25a0ee98e04"), false);
  });
});

describe("only assigned data", () => {
  const seen = [];
  const add = async (id, assigned) => db.pool.query("INSERT INTO contacts (id, sub_account_id, agency_id, first_name, assigned_to) VALUES ($1, 'S1', 'A1', $1, $2)", [id, assigned]);
  after(async () => {
    for (const t of ["invoices", "estimates", "transactions", "subscriptions", "products", "credit_notes", "number_series"]) await db.pool.query(`DELETE FROM pay_${t} WHERE sub_account_id = 'S1'`);
    await db.pool.query("DELETE FROM contacts WHERE id = ANY($1)", [seen]);
  });

  test("a restricted person sees and changes only the payments of contacts assigned to them", async () => {
    seen.push("c_mine", "c_theirs");
    await add("c_mine", "restricted");
    await add("c_theirs", "staff");
    const make = (type, contact_id) => ok({ action: "save", type, item: { customer_name: "X", contact_id, items: [item("Work", 10000)] } });
    const made = {};
    for (const type of ["invoice", "estimate"]) made[type] = { mine: await make(type, "c_mine"), theirs: await make(type, "c_theirs"), none: await make(type, null) };
    for (const who of ["mine", "theirs"]) {
      const id = made.invoice[who].id;
      await ok({ action: "invoice_action", id, op: "send", payload: { channels: {} } });
      await ok({ action: "invoice_action", id, op: "record_payment", payload: { method: "cash" } });
    }
    const product = await ok({ action: "save", type: "product", item: { name: "Plan", price_cents: 5000, interval: "month" } });
    const subs = {};
    for (const who of ["mine", "theirs"]) subs[who] = await ok({ action: "create_subscription", item: { product_id: product.id, customer_name: "X", contact_id: `c_${who}` } });
    // a payment that only its invoice ties to a contact
    await db.pool.query("UPDATE pay_transactions SET contact_id = NULL WHERE sub_account_id = 'S1'");

    const ids = async (type, uid) => (await ok({ action: "list", type }, uid)).items.map((x) => x.id);
    for (const type of ["invoice", "estimate", "transaction", "subscription"]) {
      const all = await ids(type, "agencyOwner");
      const mine = await ids(type, "restricted");
      assert.equal(mine.length, 1, type);
      assert.ok(all.length > 1 && all.includes(mine[0]), type);
    }
    assert.deepEqual(await ids("invoice", "restricted"), [made.invoice.mine.id]);
    assert.equal((await ids("product", "restricted")).length, 1, "the catalogue is everybody's");
    const stats = (await ok({ action: "status" }, "restricted")).stats;
    assert.deepEqual([stats.transactions, stats.active_subscriptions], [1, 1]);

    const refused = async (body) => { const r = await hub(body, "restricted"); assert.ok(r.statusCode >= 400 && r.statusCode < 500, `${JSON.stringify(body)} -> ${r.statusCode} ${r.body}`); };
    const theirs = made.invoice.theirs.id;
    const theirTx = (await ids("transaction", "agencyOwner")).find((x) => x !== undefined && !seen.includes(x));
    const myTx = (await ids("transaction", "restricted"))[0];
    const otherTx = (await ids("transaction", "agencyOwner")).find((x) => x !== myTx);
    assert.ok(theirTx && otherTx);
    for (const id of [theirs, made.invoice.none.id]) await refused({ action: "get", type: "invoice", id });
    await refused({ action: "get", type: "estimate", id: made.estimate.theirs.id });
    await refused({ action: "pdf", type: "invoice", id: theirs });
    await refused({ action: "preview", type: "invoice", id: theirs });
    await refused({ action: "invoice_action", id: theirs, op: "resend" });
    await refused({ action: "delete", type: "invoice", id: made.invoice.none.id });
    await refused({ action: "estimate_action", id: made.estimate.theirs.id, op: "convert" });
    await refused({ action: "refund", id: otherTx });
    await refused({ action: "cancel_subscription", id: subs.theirs.id });
    await refused({ action: "save", type: "invoice", id: made.invoice.none.id, item: { customer_name: "X", contact_id: "c_mine", items: [item("a", 100)] } });
    await refused({ action: "save", type: "invoice", id: made.invoice.mine.id, item: { customer_name: "X", contact_id: "c_theirs", items: [item("a", 100)] } });
    await refused({ action: "save", type: "invoice", item: { customer_name: "X", items: [item("a", 100)] } });
    await refused({ action: "manual_payment", item: { amount_cents: 100, contact_id: "c_theirs" } });
    await refused({ action: "create_subscription", item: { product_id: product.id, customer_name: "X", contact_id: "c_theirs" } });
    await refused({ action: "payment_link_for_contact", contactId: "c_theirs", amountCents: 1000 });

    await ok({ action: "get", type: "invoice", id: made.invoice.mine.id }, "restricted");
    await ok({ action: "pdf", type: "invoice", id: made.invoice.mine.id }, "restricted");
    await ok({ action: "save", type: "invoice", item: { customer_name: "X", contact_id: "c_mine", items: [item("a", 100)] } }, "restricted");
    await ok({ action: "manual_payment", item: { amount_cents: 100, contact_id: "c_mine" } }, "restricted");
    const pay = await ok({ action: "payment_link_for_contact", contactId: "c_mine", amountCents: 1000 }, "restricted");
    assert.match(pay.url, /\/pay\/invoice\//);
    // reassigned away: gone at once
    await db.pool.query("UPDATE contacts SET assigned_to = 'staff' WHERE id = 'c_mine'");
    assert.equal((await ids("invoice", "restricted")).length, 0);
    assert.equal((await ids("invoice", "staff")).length, 5, "staff without the limit still see all");
  });

  test("conversation activities and reports follow the same rule", async () => {
    const kinds = async (contact, uid) => {
      const r = await app.inject({ method: "GET", url: `/v1/accounts/S1/conversations/${contact}/activities`, headers: auth(uid) });
      assert.equal(r.statusCode, 200, r.body);
      return r.json().activities.filter((a) => ["invoice", "payment"].includes(a.kind)).length;
    };
    assert.ok(await kinds("c_theirs", "staff") > 0);
    assert.equal(await kinds("c_theirs", "restricted"), 0);
    assert.equal(await kinds("c_theirs", "payOff"), 0, "no Payments access: no amounts in the thread");
    await db.pool.query("UPDATE contacts SET assigned_to = 'restricted' WHERE id = 'c_mine'");
    assert.ok(await kinds("c_mine", "restricted") > 0);
    const { rows } = await db.pool.query(`SELECT id FROM pay_transactions WHERE sub_account_id = $1 AND ${assignedTransactionsSql(2)}`, ["S1", "restricted"]);
    const all = await db.pool.query("SELECT id FROM pay_transactions WHERE sub_account_id = 'S1'");
    assert.ok(rows.length > 0 && rows.length < all.rows.length);
  });
});

describe("documents and money", () => {
  let inv1;
  test("invoices and estimates are numbered per account; INR by default for an Indian sub-account", async () => {
    await db.pool.query("UPDATE sub_accounts SET country = 'IN' WHERE id = 'S1'");
    inv1 = await ok({ action: "save", type: "invoice", item: { customer_name: "Asha", customer_email: "asha@example.test", items: [item("Consulting", 100000, 2)], tax_percent: 18 } });
    const inv2 = await ok({ action: "save", type: "invoice", item: { customer_name: "Ravi", items: [item("Setup", 5000)] } });
    const est = await ok({ action: "save", type: "estimate", item: { customer_name: "Asha", items: [item("Plan", 30000)], expires_on: "2026-12-31" } });
    assert.deepEqual([inv1.number, inv2.number, est.number], ["INV-1001", "INV-1002", "EST-1001"]);
    assert.deepEqual([inv1.currency, inv1.status, inv1.total_cents, inv1.tax_cents], ["inr", "draft", 236000, 36000]);
    assert.match(inv1.public_token, /^[a-f0-9]{24}$/);
    const list = await ok({ action: "list", type: "invoice" });
    assert.equal(list.items.length, 2);
  });

  test("send: e-mail with the pay link, outbox invoice_sent; record_payment: paid + transaction, invoice_paid + payment_received", async () => {
    sent.length = 0;
    const r = await ok({ action: "invoice_action", id: inv1.id, op: "send", payload: { channels: { email: true } } });
    assert.equal(r.url, `https://crm.example.test/pay/invoice/${inv1.public_token}`);
    assert.equal(r.delivery.email.ok, true);
    assert.match(sent[0].subject, /Invoice INV-1001/);
    assert.equal(sent[0].attachments[0].filename, "INV-1001.pdf");
    assert.match(sent[0].attachments[0].content.subarray(0, 5).toString(), /%PDF-/);
    assert.equal((await ok({ action: "invoice_action", id: inv1.id, op: "send" })).already_sent, true);
    const ev = (await outbox(inv1.id)).flatMap(eventsFromOutbox).map((e) => e.type);
    assert.ok(ev.includes("invoice_sent"), JSON.stringify(ev));
    const part = await ok({ action: "invoice_action", id: inv1.id, op: "record_payment", payload: { method: "upi", amount_cents: 100000, reference: "UPI-1" } });
    assert.ok(part.transaction_id);
    let cur = (await ok({ action: "list", type: "invoice" })).items.find((x) => x.id === inv1.id);
    assert.deepEqual([cur.status, cur.amount_paid_cents, cur.amount_due_cents], ["partially_paid", 100000, 136000]);
    await ok({ action: "invoice_action", id: inv1.id, op: "record_payment", payload: { method: "cash" } });
    cur = (await ok({ action: "list", type: "invoice" })).items.find((x) => x.id === inv1.id);
    assert.deepEqual([cur.status, cur.amount_paid_cents, cur.paid_via], ["paid", 236000, "cash"]);
    const types = (await outbox(inv1.id)).flatMap(eventsFromOutbox).map((e) => e.type);
    assert.ok(types.includes("invoice_paid"));
    const txs = (await ok({ action: "list", type: "transaction" })).items;
    assert.equal(txs.length, 2);
    const payEvents = (await Promise.all(txs.map((t) => outbox(t.id)))).flat().flatMap(eventsFromOutbox).map((e) => e.type);
    assert.deepEqual(payEvents, ["payment_received", "payment_received"]);
    const st = (await ok({ action: "status" })).stats;
    assert.equal(st.gross_cents, 236000);
    // Paid invoices are not edited or deleted.
    const edit = await hub({ action: "save", type: "invoice", id: inv1.id, item: { customer_name: "X", items: [item("a", 1)] } });
    assert.equal(edit.statusCode, 400, edit.body);
  });

  test("refund of an offline payment: refunded / partially refunded + a credit note in its own series", async () => {
    const txs = (await ok({ action: "list", type: "transaction" })).items;
    const cashTx = txs.find((t) => t.method === "cash");
    const r = await ok({ action: "refund", id: cashTx.id, amountCents: 36000, reason: "goodwill" });
    assert.equal(r.status, "partially_refunded");
    assert.equal(r.credit_note.number, "CN-1001");
    const r2 = await ok({ action: "refund", id: cashTx.id });
    assert.equal(r2.status, "refunded");
    assert.equal((await hub({ action: "refund", id: cashTx.id })).statusCode, 400);
    const ev = (await outbox(cashTx.id)).flatMap(eventsFromOutbox).map((e) => e.type);
    assert.ok(ev.includes("payment_refunded"));
  });

  test("GST invoice: draft has no number, issued on send as <prefix>/<FY>/<seq>; void issues a credit note", async () => {
    await ok({ action: "settings_save", settings: { gst: { enabled: true, registration: "regular", gstin: "27AAPFU0939F1ZV", legal_name: "Sub One Pvt Ltd", state_code: "27", address: { line1: "1 FC Road", city: "Pune", postal_code: "411004" }, default_sac: "998314", default_gst_rate: 18 }, invoice_prefix: "SO" } });
    const g = await ok({ action: "save", type: "invoice", item: { customer_name: "Kiran", customer_gstin: "29AAACR5055K1Z3", items: [item("Design", 50000)] } });
    assert.equal(g.number, null);
    assert.equal(g.gst.totals.igst_minor, 9000);
    const s = await ok({ action: "invoice_action", id: g.id, op: "send", payload: { channels: { email: false } } });
    assert.match(s.number, /^SO\/\d\d-\d\d\/0001$/);
    const g2 = await ok({ action: "save", type: "invoice", item: { customer_name: "Kiran", items: [item("More", 1000)] } });
    await ok({ action: "invoice_action", id: g2.id, op: "send", payload: { channels: {} } });
    const v = await ok({ action: "invoice_action", id: g.id, op: "void" });
    assert.match(v.credit_note.number, /^CN\/\d\d-\d\d\/0001$/);
    assert.equal(v.credit_note.total_cents, 59000);
    assert.equal((await hub({ action: "save", type: "invoice", id: g2.id, item: { customer_name: "K", items: [item("x", 1)] } })).statusCode, 400);
    const pdf = await ok({ action: "pdf", type: "invoice", id: g2.id });
    assert.match(Buffer.from(pdf.base64, "base64").subarray(0, 5).toString(), /%PDF-/);
    assert.match(pdf.url, /\/api\/v1\/files\/accounts\/S1\/payments\/invoice\/.+\.pdf\?exp=\d+&sig=/);
    assert.ok(fs.existsSync(path.join(filesDir, "accounts", "S1", "payments", "invoice", `${g2.id}.pdf`)));
    await ok({ action: "settings_save", settings: { gst: { enabled: false }, invoice_prefix: "INV" } });
  });

  test("estimate: public accept, convert to invoice; public page data; coupons on links", async () => {
    const est = (await ok({ action: "list", type: "estimate" })).items[0];
    await ok({ action: "estimate_action", id: est.id, op: "send", payload: { channels: {} } });
    const page = await pub({ action: "get", type: "estimate", token: est.public_token });
    assert.equal(page.statusCode, 200, page.body);
    assert.equal(page.json().status, "sent");
    const acc = await pub({ action: "accept", type: "estimate", token: est.public_token, name: "Asha" });
    assert.equal(acc.json().status, "accepted");
    const conv = await ok({ action: "estimate_action", id: est.id, op: "convert" });
    assert.match(conv.number, /^INV-\d+$/);
    assert.equal((await hub({ action: "estimate_action", id: est.id, op: "convert" })).statusCode, 400);
    await ok({ action: "save", type: "coupon", item: { code: "TEN", type: "percent", value: 10 } });
    const link = await ok({ action: "save", type: "link", item: { name: "Course", items: [item("Course", 20000)] } });
    const lp = await pub({ action: "get", type: "link", token: link.public_token, coupon_code: "ten" });
    assert.equal(lp.json().total_cents, 18000);
    assert.equal(lp.json().online_checkout, false);
    assert.match(lp.json().pay_offline_note, /Pay .* directly/);
    assert.equal((await pub({ action: "get", type: "invoice", token: "0".repeat(24) })).statusCode, 400);
    assert.equal((await pub({ action: "checkout", type: "invoice", token: conv.invoice_id ? (await ok({ action: "list", type: "invoice" })).items.find((x) => x.id === conv.invoice_id).public_token : "" })).statusCode, 400);
  });

  test("editor: get and preview; the preview's totals are what a save stores, nothing is written, descriptions and terms are kept", async () => {
    await ok({ action: "save", type: "coupon", item: { code: "EDITOR", type: "percent", value: 12.5 } });
    const form = { customer_name: "Asha", customer_address: "1 Road", items: [{ ...item("Design", 3335, 3), description: "Three drafts" }, item("Print", 4999)], discount_percent: 7.5, tax_percent: 8.25, coupon_code: "editor", notes: "Thanks", terms: "Pay in 7 days" };
    const counts = async () => (await db.pool.query("SELECT (SELECT count(*)::int FROM pay_invoices) AS docs, (SELECT coalesce(sum(next), 0)::int FROM pay_number_series) AS numbers")).rows[0];
    const before = await counts();
    const p = await ok({ action: "preview", type: "invoice", item: form });
    assert.deepEqual(await counts(), before);
    assert.deepEqual(p.coupon, { code: "EDITOR", type: "percent", value: 12.5 });
    assert.deepEqual([p.view.number, p.view.status, p.view.customer_address, p.view.terms, p.view.items[0].description], [null, "draft", "1 Road", "Pay in 7 days", "Three drafts"]);
    const pdf = await ok({ action: "preview", type: "invoice", item: form, pdf: true });
    assert.match(Buffer.from(pdf.base64, "base64").subarray(0, 5).toString(), /%PDF-/);
    assert.equal(pdf.url, undefined); // not filed: it is not a document yet
    const inv = await ok({ action: "save", type: "invoice", item: form });
    for (const k of ["subtotal_cents", "discount_cents", "tax_cents", "total_cents"]) assert.equal(p.view[k], inv[k], k);
    assert.deepEqual((await ok({ action: "get", type: "invoice", id: inv.id })).item, inv);
    const pageData = (await pub({ action: "get", type: "invoice", token: inv.public_token })).json();
    const again = (await ok({ action: "preview", type: "invoice", id: inv.id, item: form })).view;
    assert.deepEqual(again, pageData); // the preview is the customer's page
    assert.deepEqual((await ok({ action: "preview", type: "invoice", id: inv.id })).view, pageData);
    // a form that does not know about terms (the other callers of save) keeps them
    const { terms: _t, ...older } = form;
    assert.equal((await ok({ action: "save", type: "invoice", id: inv.id, item: older })).terms, "Pay in 7 days");
    // a form still being filled in; a bad coupon is said; another account's document is not found
    assert.equal((await ok({ action: "preview", type: "estimate", item: { items: [{ name: "", qty: 1, unit_cents: 500 }] } })).view.total_cents, 500);
    assert.match((await hub({ action: "preview", type: "invoice", item: { ...form, coupon_code: "NOPE" } })).body, /does not exist/);
    for (const action of ["get", "preview"]) assert.equal((await hub({ accountId: "S2", action, type: "invoice", id: inv.id }, "otherOwner")).statusCode, 400);
    assert.equal((await hub({ action: "get", type: "transaction", id: inv.id })).statusCode, 400);
    assert.equal((await hub({ action: "preview", type: "invoice", item: form }, "payNoRecord")).statusCode, 403);
    assert.equal((await hub({ action: "get", type: "invoice", id: inv.id }, "payOff")).statusCode, 403);
    // an estimate's terms and descriptions go with it into the invoice
    const est = await ok({ action: "save", type: "estimate", item: { ...form, coupon_code: null } });
    const conv = await ok({ action: "estimate_action", id: est.id, op: "convert" });
    const made = (await ok({ action: "get", type: "invoice", id: conv.invoice_id })).item;
    assert.deepEqual([made.terms, made.items[0].description, made.total_cents], ["Pay in 7 days", "Three drafts", est.total_cents]);
  });

  test("permissions: viewers and staff without record_payments are refused; settings need an admin", async () => {
    assert.equal((await hub({ action: "list", type: "invoice" }, "viewer")).statusCode, 403);
    assert.equal((await hub({ action: "list", type: "invoice" }, "payNoRecord")).statusCode, 200);
    assert.equal((await hub({ action: "save", type: "product", item: { name: "P", price_cents: 1 } }, "payNoRecord")).statusCode, 403);
    assert.equal((await hub({ action: "list", type: "invoice" }, "payOff")).statusCode, 403);
    assert.equal((await hub({ action: "settings_save", settings: {} }, "staff")).statusCode, 403);
    assert.equal((await hub({ action: "list", type: "invoice" }, "outsider")).statusCode, 403);
  });
});

describe("daily sweep", () => {
  const svc = () => createPaymentsService({ pool: db.pool, providers: createProviders({}), notify, appUrl: "https://crm.example.test" });

  test("recurring schedule -> numbered child invoice, sent; next run date moves; runs once per period", async () => {
    sent.length = 0;
    const tpl = await ok({ action: "save", type: "invoice", item: { customer_name: "Meera", customer_email: "meera@example.test", items: [item("Retainer", 25000)], recurring: { interval: "month", start_date: "2026-11-01", due_in_days: 5 } } });
    assert.deepEqual([tpl.status, tpl.number], ["recurring", "RECURRING"]);
    const now = Date.UTC(2026, 10, 2);
    const out = await paymentsSweep(db.pool, svc(), { now });
    assert.equal(out.recurring, 1);
    const child = (await ok({ action: "list", type: "invoice" })).items.find((x) => x.parent_id === tpl.id);
    assert.equal(child.id, `${tpl.id}_c1`);
    assert.equal(child.status, "sent");
    assert.equal(child.due_date, "2026-11-06");
    assert.ok(sent.some((m) => m.to === "meera@example.test"));
    assert.equal((await paymentsSweep(db.pool, svc(), { now })).recurring, 0);
    const t2 = (await ok({ action: "list", type: "invoice" })).items.find((x) => x.id === tpl.id);
    assert.equal(t2.recurring_next_at, "2026-12-01T00:00:00.000Z");
  });

  test("reminders on the account's offsets, overdue workflow event once, estimate expiry", async () => {
    sent.length = 0;
    const inv = await ok({ action: "save", type: "invoice", item: { customer_name: "Dev", customer_email: "dev@example.test", items: [item("Work", 9900)], issue_date: "2026-11-01", due_date: "2026-11-10" } });
    await ok({ action: "invoice_action", id: inv.id, op: "send", payload: { channels: {} } });
    const now = Date.UTC(2026, 10, 18, 3); // 8 days overdue
    const r = await paymentsSweep(db.pool, svc(), { now });
    assert.ok(r.reminders >= 1);
    assert.ok(sent.some((m) => m.to === "dev@example.test" && /Overdue/.test(m.subject)));
    assert.ok(r.overdue_events >= 1);
    const ev = (await db.pool.query("SELECT * FROM outbox WHERE topic = 'workflow.event' AND after->>'type' = 'invoice_overdue' AND after->'record'->>'id' = $1", [inv.id])).rows;
    assert.equal(ev.length, 1);
    assert.equal(ev[0].after.payload.days_overdue, 8);
    assert.equal(eventsFromOutbox(ev[0])[0].type, "invoice_overdue");
    await paymentsSweep(db.pool, svc(), { now: now + 3600000 });
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM outbox WHERE topic = 'workflow.event' AND after->'record'->>'id' = $1", [inv.id])).rows[0].n, 1);
    const est = await ok({ action: "save", type: "estimate", item: { customer_name: "Old", items: [item("x", 100)], expires_on: "2026-11-05" } });
    await ok({ action: "estimate_action", id: est.id, op: "send", payload: { channels: {} } });
    assert.ok((await paymentsSweep(db.pool, svc(), { now })).expired_estimates >= 1);
  });

  test("manual subscription: created (subscription_created), renewed into an invoice each period, cancel at period end", async () => {
    const prod = await ok({ action: "save", type: "product", item: { name: "Gym", price_cents: 150000, interval: "month" } });
    const sub = await ok({ action: "create_subscription", item: { product_id: prod.id, customer_name: "Nisha", customer_email: "nisha@example.test" } });
    assert.equal(sub.status, "active");
    assert.ok((await outbox(sub.id)).flatMap(eventsFromOutbox).some((e) => e.type === "subscription_created"));
    const out = await paymentsSweep(db.pool, svc(), { now: Date.parse(sub.next_billing_at) + 1000 });
    assert.equal(out.renewals, 1);
    const inv = (await ok({ action: "list", type: "invoice" })).items.find((x) => x.subscription_id === sub.id);
    assert.deepEqual([inv.id, inv.status, inv.total_cents], [`${sub.id}_r1`, "sent", 150000]);
    await ok({ action: "cancel_subscription", id: sub.id });
    assert.ok((await outbox(sub.id)).flatMap(eventsFromOutbox).some((e) => e.type === "subscription_cancelled"));
  });
});

describe("Razorpay webhook (config-only connection)", () => {
  test("not configured -> 503; configured: bad signature 400, payment.captured settles the invoice once, redelivery is a duplicate", async () => {
    const off = await app.inject({ method: "POST", url: "/v1/hooks/payments/razorpay", headers: { "content-type": "application/json", "x-razorpay-signature": "00" }, payload: "{}" });
    assert.equal(off.statusCode, 503);

    const providers = createProviders(RZP_ENV, { client: { post: async () => ({}), get: async () => ({}) } });
    const svc = createPaymentsService({ pool: db.pool, providers, notify, appUrl: "https://crm.example.test" });
    const inv = await svc.save("invoice", "S1", { customer_name: "Online", items: [item("Thing", 118000)] });
    await svc.invoiceAction("S1", inv.id, "send", { channels: {} });
    await svc.tx(async (tx) => {
      const cur = await svc.getDocTx(tx, "invoice", inv.id);
      await svc.writeDoc(tx, "invoice", inv.id, { ...cur, provider_order_id: "order_TEST0001", provider_order_amount: 118000 });
    });
    const body = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_TEST0001", amount: 118000, currency: "INR", status: "captured", order_id: "order_TEST0001", method: "upi", notes: { reference: "pinv_unknown" } } } } });
    const sig = createHmac("sha256", RZP_ENV.RAZORPAY_WEBHOOK_SECRET).update(body).digest("hex");
    const bad = await handleRazorpayWebhook({ pool: db.pool, rawBody: Buffer.from(body), headers: { "x-razorpay-signature": "ab".repeat(32) }, provider: providers.razorpay, svc });
    assert.equal(bad.status, 400);
    const okr = await handleRazorpayWebhook({ pool: db.pool, rawBody: Buffer.from(body), headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_pay_1" }, provider: providers.razorpay, svc });
    assert.equal(okr.status, 200, JSON.stringify(okr.body));
    const paid = await svc.getOwned("invoice", "S1", inv.id);
    assert.deepEqual([paid.status, paid.amount_paid_cents, paid.paid_via], ["paid", 118000, "upi"]);
    const dup = await handleRazorpayWebhook({ pool: db.pool, rawBody: Buffer.from(body), headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": "evt_pay_1" }, provider: providers.razorpay, svc });
    assert.deepEqual([dup.status, dup.body.duplicate], [200, true]);
    // The same payment under another event id (order.paid) books nothing twice.
    const again = await svc.processProviderEvent({ type: "payment.succeeded", paymentId: "pay_TEST0001", orderId: "order_TEST0001", amountMinor: 118000, currency: "inr" });
    assert.equal(again.already, true);
    const tx = (await db.pool.query("SELECT doc FROM pay_transactions WHERE id = 'rzp_pay_TEST0001'")).rows[0].doc;
    assert.deepEqual([tx.mode, tx.provider_payment_id, tx.amount_cents], ["razorpay", "pay_TEST0001", 118000]);
  });
});
