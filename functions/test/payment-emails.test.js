// Run with: cd functions && node --test test/payment-emails.test.js
// Emails of the Payments module: invoice layout, customer receipts (billing/receipts.js), estimate answers for the team.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stub = (rel, exports_) => {
  const abs = require.resolve(path.join(__dirname, rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
};
const shared = { db: makeDb() };
stub("../src/lib/admin.js", { admin: {}, get db() { return shared.db; } });
const { createReceipts } = require("../src/billing/receipts");
const { documentEmail, createPaymentsService } = require("../src/billing/payments");
const { estimateAnswered } = require("../src/lib/notifyEvents");

function setup(settings = null) {
  const db = makeDb({
    "SubAccount/s1": { name: "Client One", agency_id: "A", timezone: "Asia/Kolkata", logo_url: "https://cdn.test/l.png", email: "hello@one.test" },
    "PayInvoice/inv1": { account_id: "s1", number: "INV-1001", public_token: "abc123def456abc123def456" },
    "PayTransaction/t1": {
      account_id: "s1", source: "invoice", source_id: "inv1", description: "INV-1001 - <b>Website</b>", customer_name: "Pat", customer_email: "Pat@X.test",
      amount_cents: 1180000, currency: "inr", status: "succeeded", method: "Stripe Checkout", mode: "stripe", livemode: true, created_at: "2026-11-26T20:00:00.000Z",
    },
    ...(settings ? { "PaySettings/s1": settings } : {}),
  });
  shared.db = db;
  const sent = [];
  const state = { fail: null };
  const receipts = createReceipts({ db, appUrl: () => "https://app.test", send: async (m) => { if (state.fail) throw state.fail; sent.push(m); } });
  const run = (before = null, id = "t1", patch = {}) => receipts.onTransactionWritten(id, before, { ...db.store.get(`PayTransaction/${id}`), ...patch });
  return { db, sent, state, run };
}

test("receipt: once per payment, from the workspace, in its time zone, with the invoice link", async () => {
  const h = setup({ business: { name: "One Plumbing", email: "billing@one.test", phone: "+91 98" } });
  assert.equal(await h.run(), "sent");
  assert.equal(await h.run(), "already", "a redelivered trigger sends nothing");
  assert.equal(await h.run({ status: "succeeded" }), "not_paid", "a later write of a paid payment is not a payment");
  assert.equal(h.sent.length, 1);
  const [m] = h.sent;
  assert.deepEqual([m.to, m.subAccountId, m.senderName, m.replyTo, m.category, m.disableTracking], ["pat@x.test", "s1", "One Plumbing", "billing@one.test", "receipt", true]);
  assert.equal(m.subject, "Receipt from One Plumbing: ₹11,800.00");
  for (const s of ["Amount: ₹11,800.00", "Invoice: INV-1001", "Date: 27 Nov 2026, 1:30 am", "https://app.test/pay/invoice/abc123def456abc123def456"]) assert.ok(m.text.includes(s), `${s} in ${m.text}`);
  assert.ok(m.html.includes("&lt;b&gt;Website&lt;/b&gt;") && !m.html.includes("<b>Website"));
  assert.ok(m.html.includes("https://cdn.test/l.png") && !/test payment/i.test(m.text) && !/Nirantar/i.test(m.html));
  assert.equal(h.db.store.get("PayTransaction/t1").receipt.status, "sent");
});

test("receipt: not for payments typed in by the team, failed ones, people without an address, another workspace's invoice, or when it is off", async () => {
  const h = setup();
  for (const patch of [{ source: "manual" }, { mode: "manual" }, { status: "failed" }, { customer_email: "" }, { amount_cents: 0 }]) await h.run(null, "t1", patch);
  assert.equal(h.sent.length, 0);
  const off = setup({ receipts: { enabled: false } });
  assert.equal(await off.run(), "off");
  const other = setup();
  other.db.store.set("PayInvoice/inv1", { ...other.db.store.get("PayInvoice/inv1"), account_id: "s2" });
  await other.run();
  assert.ok(!other.sent[0].text.includes("/pay/invoice/"), "never a link to another workspace's invoice");
  const t = setup();
  await t.run(null, "t1", { mode: "test" });
  assert.match(t.sent[0].text, /This was a test payment: no money was charged/);
});

test("receipt: a failed email leaves the payment alone and is recorded", async () => {
  const h = setup();
  h.state.fail = new Error("The email service is down for pat@x.test");
  assert.equal(await h.run(), "failed");
  const tx = h.db.store.get("PayTransaction/t1");
  assert.deepEqual([tx.status, tx.receipt.status], ["succeeded", "failed"]);
});

test("invoice email: a partly paid invoice says what is still owed; values are escaped", () => {
  const doc = {
    number: "INV-7", customer_name: "<i>Pat</i>", currency: "inr", items: [{ name: "<script>x</script>", qty: 2, unit_cents: 50000 }], subtotal_cents: 100000, total_cents: 118000,
    tax_cents: 18000, tax_name: "GST", amount_paid_cents: 18000, credited_open_cents: 10000, due_date: "2026-12-01", notes: "Line 1\nLine 2",
  };
  const m = documentEmail({ kind: "invoice", business: { name: "One", phone: "" }, doc, url: "https://app.test/pay/invoice/t" });
  for (const s of ["One sent you an invoice for ₹900.00. Due 1 Dec 2026.", "GST: ₹180.00", "Total: ₹1,180.00", "Credited: -₹100.00", "Paid: -₹180.00", "Balance due: ₹900.00", "Line 1\nLine 2", "Pay Invoice: https://app.test/pay/invoice/t"]) assert.ok(m.text.includes(s), `${s} in ${m.text}`);
  assert.ok(!/<script>x|<i>Pat/.test(m.html));
});

test("an answered estimate reaches the team's bell and email once; the customer's answer never waits on it", async () => {
  shared.db = makeDb({
    "SubAccount/s1": { name: "Client One", agency_id: "A" },
    "Users/adm": { email: "adm@team.test", status: "active", assigned_subaccounts: ["s1"], role: "sub_account_admin", agency_id: "A" },
    "Users/rep": { email: "rep@team.test", status: "active", assigned_subaccounts: ["s1"], role: "staff" },
    "Contact/c1": { sub_account_id: "s1", assigned_to: "rep" },
  });
  const est = { id: "e1", account_id: "s1", number: "EST-1", total_cents: 500000, currency: "inr", customer_name: "Pat", contact_id: "c1", status: "sent" };
  for (let i = 0; i < 2; i++) await estimateAnswered("e1", est, { accepted: true, name: "Pat Lee", at: "2026-11-26T10:00:00.000Z" });
  const rows = (coll) => shared.db.ids(coll).map((id) => shared.db.store.get(`${coll}/${id}`));
  assert.deepEqual(rows("Notification").map((n) => [n.user_id, n.type, n.title]).sort(), [["adm", "estimate_answered", "Estimate EST-1 accepted: ₹5,000.00"], ["rep", "estimate_answered", "Estimate EST-1 accepted: ₹5,000.00"]]);
  assert.deepEqual(rows("NotificationEmail").map((n) => n.user_id).sort(), ["adm", "rep"]);
  await estimateAnswered("e1", est, { accepted: false, reason: "Too high", at: "2026-11-26T11:00:00.000Z" });
  assert.ok(rows("NotificationEmail").some((n) => n.title.includes("declined") && n.text.includes("Too high")));

  // The public page calls it after the answer is saved, with the estimate as it is.
  const db = makeDb({ "PayEstimate/e1": { ...est, public_token: "aaaabbbbccccddddeeeeffff" } });
  const calls = [];
  const pay = createPaymentsService({ db, provider: {}, billing: null, notify: null, appUrl: () => "https://app.test", estimateAnswered: async (...a) => { calls.push([a[0], db.store.get("PayEstimate/e1").status, a[2].accepted]); } });
  await pay.estimateRespond("aaaabbbbccccddddeeeeffff", { accept: true, name: "Pat Lee" });
  assert.deepEqual(calls, [["e1", "accepted", true]]);
});
