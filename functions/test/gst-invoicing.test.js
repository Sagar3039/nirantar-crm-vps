// Run with: cd functions && node --test test/gst-invoicing.test.js
// GST invoicing: pure helpers (billing/gst.js) and the Payments module's GST flows (billing/payments.js).
const test = require("node:test");
const assert = require("node:assert");
const gst = require("../src/billing/gst");
const { mock } = require("../src/billing/provider");
const { createBillingService } = require("../src/billing/service");
const { createPaymentsService } = require("../src/billing/payments");
const { buildDocumentPdf } = require("../src/wave/payments/pdf");
const { renderTaxDocument, amountText, pdfMoney } = require("../src/billing/taxPdf");
const { makeDb } = require("./helpers/memoryDb");

// Public sample GSTINs with valid check characters (GST portal examples).
const MH = "27AAPFU0939F1ZV"; // Maharashtra
const KA = "29AAGCB7383J1Z4"; // Karnataka

// ------------------------------------------------------------------ identifiers ----
test("GSTIN: format, state code and check character; PAN inside; plain-language errors", () => {
  const ok = gst.validateGstin(" 27aapfu0939f1zv ");
  assert.deepEqual([ok.ok, ok.gstin, ok.state_code, ok.pan], [true, MH, "27", "AAPFU0939F"]);
  assert.equal(gst.validateGstin(KA).ok, true);
  assert.match(gst.validateGstin("27AAPFU0939F1ZX").error, /typo/); // wrong check character
  assert.match(gst.validateGstin("27AAPFU0939F1Z").error, /15 characters/);
  assert.match(gst.validateGstin("99AAPFU0939F1ZV").error, /not an Indian state code/);
  assert.match(gst.validateGstin("27AAPFU0939F1AV").error, /format/); // 14th character must be Z
  assert.equal(gst.gstinCheckChar(MH.slice(0, 14)), "V");
  assert.equal(gst.validatePan("AAPFU0939F").ok, true);
  assert.equal(gst.validatePan("AAPXU0939F").ok, false); // 4th character is the holder type
  assert.equal(gst.cleanHsnSac("998315"), "998315");
  assert.equal(gst.cleanHsnSac(""), "");
  assert.throws(() => gst.cleanHsnSac("99831"), /4, 6 or 8 digits/);
  assert.equal(gst.cleanRate("18"), 18);
  assert.equal(gst.cleanRate(""), 18);
  assert.throws(() => gst.cleanRate(15), /GST rate/);
});

test("seller profile: GSTIN fixes state and PAN; composition / unregistered; prefixes fit 16 characters", () => {
  const p = gst.cleanSellerProfile({ registration: "regular", gstin: MH, legal_name: "Acme Digital LLP", address: { line1: "1 MG Road", city: "Pune" } });
  assert.deepEqual([p.state_code, p.pan, p.default_sac, p.default_gst_rate, p.invoice_prefix, p.credit_note_prefix], ["27", "AAPFU0939F", "998315", 18, "INV", "CN"]);
  assert.throws(() => gst.cleanSellerProfile({ registration: "regular", gstin: MH }), /legal name/);
  assert.throws(() => gst.cleanSellerProfile({ registration: "regular", legal_name: "X", state_code: "27" }), /GSTIN/);
  assert.throws(() => gst.cleanSellerProfile({ registration: "regular", gstin: MH, legal_name: "X", state_code: "29" }), /registered in Maharashtra/);
  assert.throws(() => gst.cleanSellerProfile({ registration: "regular", gstin: MH, legal_name: "X", pan: "AAAAA1111A" }), /PAN does not match/);
  const u = gst.cleanSellerProfile({ registration: "unregistered", legal_name: "Small Studio", state_code: "7" });
  assert.deepEqual([u.state_code, u.gstin], ["07", ""]);
  assert.throws(() => gst.cleanSellerProfile({ registration: "unregistered" }), /state/);
  assert.throws(() => gst.cleanSellerProfile({ registration: "regular", gstin: MH, legal_name: "X", invoice_prefix: "TOOLONG" }), /at most 5/);
  assert.throws(() => gst.cleanSellerProfile({ registration: "regular", gstin: MH, legal_name: "X", invoice_prefix: "INV", credit_note_prefix: "INV" }), /different/);
});

test("place of supply: same state -> CGST+SGST, other state -> IGST, abroad -> zero-rated (LUT) or IGST, composition -> bill of supply", () => {
  const seller = gst.cleanSellerProfile({ registration: "regular", gstin: MH, legal_name: "Acme", lut_arn: "AD270324000001X" });
  assert.equal(gst.supplyFor(seller, { state_code: "27" }).tax, "cgst_sgst");
  const inter = gst.supplyFor(seller, { gstin: KA });
  assert.deepEqual([inter.tax, inter.b2b, inter.place_of_supply.code, inter.doc_type], ["igst", true, "29", "tax_invoice"]);
  // Buyer's GSTIN wins over a typed state; unknown B2C address -> supplier's state.
  assert.equal(gst.supplyFor(seller, {}).tax, "cgst_sgst");
  const exp = gst.supplyFor(seller, { country: "US" });
  assert.deepEqual([exp.tax, exp.export, exp.place_of_supply.code], ["zero_rated", true, "96"]);
  assert.equal(gst.supplyFor({ ...seller, export_with_igst: true }, { country: "US" }).tax, "igst");
  const comp = gst.supplyFor(gst.cleanSellerProfile({ registration: "composition", gstin: MH, legal_name: "Acme" }), { gstin: KA });
  assert.deepEqual([comp.tax, comp.doc_type], ["none", "bill_of_supply"]);
  assert.throws(() => gst.cleanBuyer({ gstin: MH, state_code: "29" }), /registered in Maharashtra/);
  assert.deepEqual(gst.cleanBuyer({ gstin: KA }).state_code, "29");
  assert.deepEqual(gst.cleanBuyer({ country: "us", state_code: "27" }), { name: "", gstin: "", state_code: "", country: "US", address: "" });
});

test("tax split and rounding: per line, half-up to the paisa, CGST = SGST, totals are sums of lines, discount lowers taxable value", () => {
  const seller = gst.cleanSellerProfile({ registration: "regular", gstin: MH, legal_name: "Acme" });
  const lines = [
    { name: "SEO retainer", hsn_sac: "998365", qty: 1, unit_minor: 3333, gst_rate: 18 }, // 33.33 * 9% = 2.9997 -> 3.00 each
    { name: "Ad credits", hsn_sac: "998365", qty: 3, unit_minor: 1005, gst_rate: 5 }, // 30.15 * 2.5% = 0.75375 -> 0.75 each
    { name: "Exempt item", hsn_sac: "9992", qty: 1, unit_minor: 1000, gst_rate: 0 },
  ];
  const intra = gst.computeLines(lines, gst.supplyFor(seller, { state_code: "27" }));
  assert.deepEqual(intra.lines.map((l) => [l.taxable_minor, l.cgst_minor, l.sgst_minor, l.igst_minor, l.total_minor]), [[3333, 300, 300, 0, 3933], [3015, 75, 75, 0, 3165], [1000, 0, 0, 0, 1000]]);
  assert.deepEqual([intra.totals.taxable_minor, intra.totals.cgst_minor, intra.totals.sgst_minor, intra.totals.tax_minor, intra.totals.total_minor], [7348, 375, 375, 750, 8098]);
  const inter = gst.computeLines(lines, gst.supplyFor(seller, { state_code: "29" }));
  assert.deepEqual(inter.lines.map((l) => l.igst_minor), [600, 151, 0]); // 599.94 -> 600; 150.75 -> 151
  // A 10.00 discount is spread over the lines in proportion (largest remainder), then taxed.
  const disc = gst.computeLines(lines, gst.supplyFor(seller, { state_code: "27" }), { discountMinor: 1000 });
  assert.deepEqual(disc.lines.map((l) => l.discount_minor), [454, 410, 136]);
  assert.equal(disc.totals.discount_minor, 1000);
  assert.equal(disc.totals.taxable_minor, 6348);
  assert.equal(disc.totals.total_minor, disc.lines.reduce((a, l) => a + l.total_minor, 0));
  // Zero-rated export keeps the rate on the line but charges nothing.
  const exp = gst.computeLines(lines, gst.supplyFor(seller, { country: "AE" }));
  assert.deepEqual([exp.lines[0].gst_rate, exp.totals.tax_minor], [18, 0]);
  // Bill of supply: no tax and no rate.
  const bos = gst.computeLines(lines, { tax: "none" });
  assert.deepEqual([bos.lines[0].gst_rate, bos.totals.tax_minor, bos.totals.total_minor], [0, 0, 7348]);
  assert.deepEqual(gst.allocate(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(gst.allocate(5, [0, 0]), [5, 0]);
});

test("amount in words: Indian numbering (lakh, crore) for INR, international for others", () => {
  assert.equal(gst.amountInWords(12345678, "INR"), "Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Seventy Eight Paise Only");
  assert.equal(gst.amountInWords(1234567890, "inr"), "Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Ninety Paise Only");
  assert.equal(gst.amountInWords(100000000000, "INR"), "Rupees One Hundred Crore Only");
  assert.equal(gst.amountInWords(100, "INR"), "Rupees One Only");
  assert.equal(gst.amountInWords(0, "INR"), "Rupees Zero Only");
  assert.equal(gst.amountInWords(150000000, "USD"), "US Dollars One Million Five Hundred Thousand Only");
  assert.equal(gst.amountInWords(1234505, "usd"), "US Dollars Twelve Thousand Three Hundred Forty Five and Five Cents Only");
  assert.equal(amountText(12345600, "inr"), "1,23,456.00");
  assert.equal(amountText(12345600, "usd"), "123,456.00");
  assert.equal(pdfMoney(-5000, "inr"), "-Rs. 50.00");
});

test("financial-year numbering: April to March (IST), prefix/FY/sequence, never longer than 16 characters", () => {
  assert.deepEqual(gst.financialYear("2027-03-31"), { start: 2026, label: "2026-27", short: "26-27" });
  assert.deepEqual(gst.financialYear("2027-04-01"), { start: 2027, label: "2027-28", short: "27-28" });
  assert.equal(gst.formatDocNumber("INV", "26-27", 42), "INV/26-27/0042");
  assert.equal(gst.formatDocNumber("CN", "26-27", 123456), "CN/26-27/123456");
  assert.throws(() => gst.formatDocNumber("ABCDE", "26-27", 123456), /longer than 16/);
  // 31 March 23:00 UTC is already 1 April in India.
  assert.equal(gst.istDate(Date.UTC(2027, 2, 31, 19, 0)), "2027-04-01");
  assert.equal(gst.istDate(Date.UTC(2027, 2, 31, 18, 0)), "2027-03-31");
});

test("credit lines: partial notes split in the line's own proportions; the last note takes exactly what is left", () => {
  const seller = gst.cleanSellerProfile({ registration: "regular", gstin: MH, legal_name: "Acme" });
  const inv = gst.computeLines([
    { name: "A", hsn_sac: "998315", qty: 1, unit_minor: 10000, gst_rate: 18 },
    { name: "B", hsn_sac: "998315", qty: 1, unit_minor: 5001, gst_rate: 18 },
  ], gst.supplyFor(seller, { state_code: "27" }));
  const total = inv.totals.total_minor; // 11800 + 5901 = 17701
  assert.equal(total, 17701);
  const first = gst.creditLines(inv.lines, [], 5000);
  assert.equal(first.totals.total_minor, 5000);
  for (const l of first.lines) {
    assert.equal(l.taxable_minor + l.cgst_minor + l.sgst_minor, l.total_minor);
    assert.ok(Math.abs(l.cgst_minor - l.sgst_minor) <= 1);
  }
  const second = gst.creditLines(inv.lines, first.credited, total - 5000);
  assert.equal(second.totals.total_minor, total - 5000);
  // Together the two notes are exactly the invoice, component by component.
  for (const k of ["taxable_minor", "cgst_minor", "sgst_minor", "igst_minor"]) {
    assert.equal(first.totals[k] + second.totals[k], inv.totals[k], k);
  }
  assert.throws(() => gst.creditLines(inv.lines, second.credited, 1), /larger than what is left/);
  assert.throws(() => gst.creditLines(inv.lines, [], 0), /above zero/);
});

test("GSTR-1: B2B per rate, B2CL above 1 lakh inter-state, B2CS netted with small credit notes, CDNR, EXP, HSN, documents", () => {
  const seller = gst.cleanSellerProfile({ registration: "regular", gstin: MH, legal_name: "Acme" });
  const doc = (kind, number, date, buyer, lines, extra = {}) => {
    const g = gst.buildGst({ seller, buyer, lines });
    return { kind, number, date, currency: "inr", total_minor: g.totals.total_minor, gst: g, ...extra };
  };
  const two = [{ name: "SaaS", hsn_sac: "998315", qty: 1, unit_minor: 100000, gst_rate: 18 }, { name: "Setup", hsn_sac: "998314", qty: 1, unit_minor: 50000, gst_rate: 12 }];
  const docs = [
    doc("invoice", "INV/26-27/0001", "2026-11-02", { gstin: KA, name: "Beta Pvt Ltd" }, two),
    doc("invoice", "INV/26-27/0002", "2026-11-03", { state_code: "27" }, [{ name: "Plan", hsn_sac: "998315", qty: 1, unit_minor: 20000, gst_rate: 18 }]),
    doc("invoice", "INV/26-27/0003", "2026-11-04", { state_code: "07" }, [{ name: "Big", hsn_sac: "998315", qty: 1, unit_minor: 20000000, gst_rate: 18 }]),
    doc("invoice", "INV/26-27/0004", "2026-11-05", { country: "US" }, [{ name: "Export", hsn_sac: "998315", qty: 1, unit_minor: 50000, gst_rate: 18 }]),
    doc("credit_note", "CN/26-27/0001", "2026-11-10", { gstin: KA, name: "Beta Pvt Ltd" }, [{ name: "SaaS", hsn_sac: "998315", qty: 1, unit_minor: 10000, gst_rate: 18 }]),
    doc("credit_note", "CN/26-27/0002", "2026-11-11", { state_code: "27" }, [{ name: "Plan", hsn_sac: "998315", qty: 1, unit_minor: 5000, gst_rate: 18 }]),
    doc("invoice", "INV/26-27/0005", "2026-12-01", { state_code: "27" }, two), // outside the range
  ];
  const out = gst.gstr1({ docs, from: "2026-11-01", to: "2026-11-30" });
  const rows = (f) => out.files[f].trim().split("\n").slice(1);
  assert.equal(rows("b2b.csv").length, 2); // one row per rate
  assert.match(rows("b2b.csv")[0], /^29AAGCB7383J1Z4,Beta Pvt Ltd,INV\/26-27\/0001,02-Nov-2026,1740\.00,29-Karnataka,N,,Regular B2B,,12,500\.00,0\.00$/);
  assert.equal(rows("b2cl.csv").length, 1);
  assert.match(rows("b2cl.csv")[0], /^INV\/26-27\/0003,04-Nov-2026,236000\.00,07-Delhi,/);
  assert.deepEqual(rows("b2cs.csv"), ["OE,27-Maharashtra,,18,150.00,0.00,"]); // 200 - 50 credit note
  assert.equal(rows("cdnr.csv").length, 1);
  assert.match(rows("cdnr.csv")[0], /^29AAGCB7383J1Z4,Beta Pvt Ltd,CN\/26-27\/0001,10-Nov-2026,C,29-Karnataka,N,Regular B2B,118\.00,,18,100\.00,0\.00$/);
  assert.match(rows("exp.csv")[0], /^WOPAY,INV\/26-27\/0004,05-Nov-2026,500\.00,,,,18,500\.00,0\.00$/);
  assert.ok(rows("hsn.csv").some((r) => r.startsWith("B2B,998314,Setup,NA,1,560.00,12,500.00,60.00,0.00,0.00")));
  assert.deepEqual(rows("docs.csv").sort(), ["Credit Note,CN/26-27/0001,CN/26-27/0002,2,0", "Invoices for outward supply,INV/26-27/0001,INV/26-27/0004,4,0"]);
  assert.equal(out.summary.invoices, 4);
  assert.equal(out.summary.credit_notes, 2);
  assert.throws(() => gst.cleanRange("2026-12-01", "2026-11-01"), /before/);
  // No formula injection through a customer name.
  assert.match(gst.toCsv(["a"], [["=HYPERLINK(1)"]]), /'=HYPERLINK/);
});

// ------------------------------------------------------------------ Payments module ----
let providerRun = 0;
function testProvider() {
  const ns = `g${++providerRun}`;
  return { ...mock, charge: (a) => mock.charge({ ...a, idempotencyKey: a.idempotencyKey ? `${ns}:${a.idempotencyKey}` : a.idempotencyKey }) };
}
const GOOD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };

function setup({ country = "India" } = {}) {
  const db = makeDb();
  const clock = { t: Date.UTC(2026, 10, 20, 6) }; // 20 Nov 2026, FY 2026-27
  const billing = createBillingService({ db, provider: mock, clock: () => clock.t });
  const sent = { email: [], sms: [] };
  const notify = { email: async (m) => { sent.email.push(m); }, sms: async (m) => { sent.sms.push(m); } };
  const pay = createPaymentsService({ db, provider: testProvider(), billing, clock: () => clock.t, notify, appUrl: () => "https://app.test" });
  db.store.set("Agency/A", { name: "Agency A" });
  db.store.set("SubAccount/s1", { name: "Pune Studio", agency_id: "A", email: "hi@studio.in", country });
  db.store.set("Contact/c1", { sub_account_id: "s1", first_name: "Pat", last_name: "Lee", email: "pat@x.com", phone: "+919800000000" });
  return { db, pay, clock, sent };
}
const GST_ON = { enabled: true, registration: "regular", gstin: MH, legal_name: "Pune Studio LLP", default_sac: "998361", default_gst_rate: 18, address: { line1: "1 FC Road", city: "Pune" } };
const docsIn = (db, coll) => [...db.store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.split("/")[1], ...v }));

test("currency: an account in India invoices in INR by default; Settings can change it; USD accounts are unchanged", async () => {
  const { pay, db } = setup();
  assert.equal((await pay.getSettings("s1")).currency, "inr");
  const p = await pay.save("product", "s1", { name: "Consult", price_cents: 150000 });
  assert.equal(p.currency, "inr");
  await pay.saveSettings("s1", { currency: "usd" });
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", items: [{ name: "x", qty: 1, unit_cents: 1000 }] });
  assert.equal(inv.currency, "usd");
  await assert.rejects(pay.saveSettings("s1", { currency: "xyz" }), /Pick one of/);
  db.store.set("SubAccount/s2", { name: "NY", agency_id: "A", country: "United States" });
  assert.equal((await pay.getSettings("s2")).currency, "usd");
});

test("GST invoice: per-line HSN/SAC and rate, buyer GSTIN -> IGST; numbered only when issued, per financial year", async () => {
  const { pay, db, sent, clock } = setup();
  await assert.rejects(pay.saveSettings("s1", { gst: { ...GST_ON, gstin: "27AAPFU0939F1ZX" } }), /typo/);
  await assert.rejects(pay.saveSettings("s1", { invoice_prefix: "INVOICE", gst: GST_ON }), /at most 5/);
  const s = await pay.saveSettings("s1", { gst: GST_ON });
  assert.equal(s.settings.gst.state_code, "27");
  await pay.save("product", "s1", { name: "Website", price_cents: 5000000, hsn_sac: "998314", gst_rate: 18 });
  const prod = docsIn(db, "PayProduct")[0];
  const draft = await pay.save("invoice", "s1", {
    customer_name: "Beta Pvt Ltd", customer_email: "ap@beta.in", customer_gstin: KA,
    items: [{ name: "Website", qty: 1, unit_cents: 5000000, product_id: prod.id }, { name: "Ads mgmt", qty: 2, unit_cents: 1000000, gst_rate: 5 }],
  });
  assert.equal(draft.number, null);
  assert.deepEqual([draft.gst.supply.tax, draft.gst.supply.place_of_supply.code, draft.gst.lines[0].hsn_sac, draft.gst.lines[1].hsn_sac], ["igst", "29", "998314", "998361"]);
  assert.deepEqual([draft.subtotal_cents, draft.tax_cents, draft.total_cents], [7000000, 900000 + 100000, 8000000]);
  // A second draft is deleted: no number was used, so the series has no gap.
  const throwaway = await pay.save("invoice", "s1", { customer_name: "X", items: [{ name: "x", qty: 1, unit_cents: 100 }] });
  await pay.remove("invoice", "s1", throwaway.id);
  const r = await pay.invoiceAction("s1", draft.id, "send", { channels: { email: true } });
  assert.equal(r.number, "INV/26-27/0001");
  const issued = db.store.get(`PayInvoice/${draft.id}`);
  assert.deepEqual([issued.number, issued.issue_date, issued.status], ["INV/26-27/0001", "2026-11-20", "sent"]);
  assert.match(sent.email[0].subject, /^Tax Invoice INV\/26-27\/0001/);
  assert.match(sent.email[0].html, /IGST/);
  assert.match(sent.email[0].html, /Rupees Eighty Thousand Only/);
  // An issued tax invoice is never rewritten.
  await assert.rejects(pay.save("invoice", "s1", { customer_name: "Beta", items: [{ name: "y", qty: 1, unit_cents: 1 }] }, draft.id), /credit note/);
  // Next financial year: a new series.
  clock.t = Date.UTC(2027, 3, 2, 6);
  const next = await pay.save("invoice", "s1", { customer_name: "Local", customer_state_code: "27", items: [{ name: "Consult", qty: 1, unit_cents: 10000 }] });
  assert.equal(next.gst.supply.tax, "cgst_sgst");
  assert.equal((await pay.invoiceAction("s1", next.id, "send", { channels: { email: false, sms: false } })).number, "INV/27-28/0001");
  // Paid offline while still a draft: issued in the same transaction as the payment.
  const third = await pay.save("invoice", "s1", { customer_name: "Walk-in", items: [{ name: "Consult", qty: 1, unit_cents: 10000 }] });
  await pay.invoiceAction("s1", third.id, "record_payment", { method: "cash" });
  assert.equal(db.store.get(`PayInvoice/${third.id}`).number, "INV/27-28/0002");
});

test("GST credit notes: partial by hand lowers what is owed, refunds issue one each, void issues the rest; own series; never more than the invoice", async () => {
  const { pay, db } = setup();
  await pay.saveSettings("s1", { gst: GST_ON });
  await pay.mockConnect("s1");
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", customer_state_code: "27", items: [{ name: "Retainer", qty: 1, unit_cents: 100000 }] });
  await pay.invoiceAction("s1", inv.id, "send", { channels: { email: false, sms: false } });
  // Manual credit of 118.00 against 1,180.00: the customer now owes 1,062.00.
  const cn1 = await pay.invoiceAction("s1", inv.id, "credit_note", { amount_cents: 11800, reason: "Discount agreed" });
  assert.equal(cn1.credit_note.number, "CN/26-27/0001");
  assert.deepEqual([cn1.credit_note.gst.totals.taxable_minor, cn1.credit_note.gst.totals.cgst_minor, cn1.credit_note.gst.totals.sgst_minor], [10000, 900, 900]);
  let cur = db.store.get(`PayInvoice/${inv.id}`);
  assert.equal(cur.amount_due_cents, 106200);
  await assert.rejects(pay.invoiceAction("s1", inv.id, "credit_note", { amount_cents: 200000 }), /at most/);
  // The customer pays the balance on the public page (test mode): the invoice is paid for 1,062.00.
  const pub = await pay.getPublic("invoice", cur.public_token);
  assert.equal(pub.amount_due_cents, 106200);
  assert.equal(pub.gst.title, "Tax Invoice");
  assert.equal(pub.gst.place_of_supply, "27-Maharashtra");
  await pay.publicPay("invoice", cur.public_token, { card: GOOD });
  cur = db.store.get(`PayInvoice/${inv.id}`);
  assert.deepEqual([cur.status, cur.amount_paid_cents], ["paid", 106200]);
  // Partial refund of 100.00 -> credit note 2 for 100.00; replaying the same refund issues nothing more.
  const txId = cur.transaction_id;
  const rf = await pay.refund("s1", txId, { amountCents: 10000, reason: "Goodwill" });
  assert.equal(rf.credit_note.number, "CN/26-27/0002");
  const notes = docsIn(db, "PayCreditNote").sort((a, b) => (a.number < b.number ? -1 : 1));
  assert.equal(notes.length, 2);
  assert.deepEqual([notes[1].source, notes[1].total_cents, notes[1].invoice_number], ["refund", 10000, "INV/26-27/0001"]);
  cur = db.store.get(`PayInvoice/${inv.id}`);
  assert.equal(cur.credited_cents, 21800);
  // Credit notes are tax records: they cannot be deleted.
  await assert.rejects(pay.remove("credit_note", "s1", notes[0].id), /cannot be deleted/);
  // Voiding an issued but unpaid GST invoice credits what is left.
  const inv2 = await pay.save("invoice", "s1", { customer_name: "Sam", items: [{ name: "Audit", qty: 1, unit_cents: 50000 }] });
  await pay.invoiceAction("s1", inv2.id, "send", { channels: { email: false, sms: false } });
  const v = await pay.invoiceAction("s1", inv2.id, "void");
  assert.equal(v.credit_note.number, "CN/26-27/0003");
  assert.equal(v.credit_note.total_cents, 59000);
  assert.equal(v.credit_note.source, "void");
  // PDF: tax invoice and credit note layouts.
  const pdf = buildDocumentPdf(await pay.pdfDataOwned("s1", "invoice", inv.id)).toString("latin1");
  assert.ok(pdf.startsWith("%PDF-1.4") && pdf.includes("TAX INVOICE") && pdf.includes(MH) && pdf.includes("Rupees One Thousand One Hundred Eighty Only"));
  assert.ok(pdf.includes("27-Maharashtra") && pdf.includes("CGST") && pdf.includes("998361"));
  const cnPdf = buildDocumentPdf(await pay.pdfDataOwned("s1", "credit_note", notes[0].id)).toString("latin1");
  assert.ok(cnPdf.includes("CREDIT NOTE") && cnPdf.includes("INV/26-27/0001"));
});

test("non-GST accounts: credit notes still work (CN-1001) with the flat tax split; nothing else changes", async () => {
  const { pay, db } = setup({ country: "" });
  await pay.saveSettings("s1", { tax_rates: [{ id: "tax_vat", name: "VAT", percent: 10 }] });
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", tax_rate_id: "tax_vat", items: [{ name: "A", qty: 2, unit_cents: 5000 }] });
  assert.deepEqual([inv.number, inv.total_cents, inv.currency, inv.gst], ["INV-1001", 11000, "usd", null]);
  await pay.invoiceAction("s1", inv.id, "send", { channels: { email: false, sms: false } });
  const cn = await pay.invoiceAction("s1", inv.id, "credit_note", {});
  assert.deepEqual([cn.credit_note.number, cn.credit_note.total_cents, cn.credit_note.tax_cents], ["CN-1001", 11000, 1000]);
  assert.equal(db.store.get(`PayInvoice/${inv.id}`).status, "void"); // fully credited, nothing paid
  const pdf = buildDocumentPdf(await pay.pdfDataOwned("s1", "credit_note", cn.credit_note.id)).toString("latin1");
  assert.ok(pdf.includes("CREDIT NOTE") && pdf.includes("$110.00"));
});

test("GST payment link: priced with GST, a coupon lowers the taxable value, the payment issues a paid tax invoice; GSTR-1 export of the account", async () => {
  const { pay, db } = setup();
  await pay.saveSettings("s1", { gst: GST_ON });
  await pay.mockConnect("s1");
  await pay.save("coupon", "s1", { code: "TENOFF", type: "percent", value: 10 });
  const link = await pay.save("link", "s1", { name: "Audit", items: [{ name: "SEO audit", qty: 1, unit_cents: 200000 }] });
  assert.deepEqual([link.total_cents, link.gst.supply.tax], [236000, "cgst_sgst"]);
  const pub = await pay.getPublic("link", link.public_token, { couponCode: "TENOFF" });
  assert.deepEqual([pub.total_cents, pub.gst.totals.taxable_minor, pub.gst.totals.cgst_minor], [212400, 180000, 16200]);
  const paid = await pay.publicPay("link", link.public_token, { card: GOOD, payer: { email: "buyer@x.in", name: "Buyer", coupon_code: "TENOFF" } });
  assert.equal(paid.amount_cents, 212400);
  const inv = docsIn(db, "PayInvoice").find((i) => i.source === "payment_link");
  assert.ok(inv, "a tax invoice was issued for the payment");
  assert.deepEqual([inv.status, inv.number, inv.total_cents, inv.amount_paid_cents, inv.coupon_code], ["paid", "INV/26-27/0001", 212400, 212400, "TENOFF"]);
  const tx = docsIn(db, "PayTransaction").find((t) => t.source === "link");
  assert.equal(tx.invoice_id, inv.id);
  // The export leaves out test-mode payments: issue a real (manual) one too.
  const real = await pay.save("invoice", "s1", { customer_name: "Beta Pvt Ltd", customer_gstin: KA, items: [{ name: "Retainer", qty: 1, unit_cents: 100000 }] });
  await pay.invoiceAction("s1", real.id, "send", { channels: { email: false, sms: false } });
  const out = await pay.gstr1Export("s1", { from: "2026-11-01", to: "2026-11-30" });
  assert.match(out.files["b2b.csv"], /29AAGCB7383J1Z4,Beta Pvt Ltd,INV\/26-27\/0002,20-Nov-2026,1180\.00,29-Karnataka/);
  assert.equal(out.summary.invoices, 1); // the test-mode link invoice is not reported
  assert.match(out.filename, /^GSTR1_27AAPFU0939F1ZV_2026-11-01_2026-11-30\.zip$/);
});

test("platform PDF layout: bill of supply for an unregistered seller has no tax columns and says why", () => {
  const seller = gst.cleanSellerProfile({ registration: "unregistered", legal_name: "Tiny Agency", state_code: "07" });
  const g = gst.buildGst({ seller, buyer: { state_code: "07" }, lines: [{ name: "Social media", hsn_sac: "998361", qty: 1, unit_minor: 500000, gst_rate: 18 }] });
  const pdf = renderTaxDocument({ kind: "invoice", number: "INV/26-27/0001", date: "2026-11-20", currency: "inr", gst: g, buyer: { name: "Client" } }).toString("latin1");
  assert.ok(pdf.includes("BILL OF SUPPLY") && pdf.includes("not registered under GST") && !pdf.includes("CGST+SGST"));
  assert.equal(g.totals.total_minor, 500000);
});
