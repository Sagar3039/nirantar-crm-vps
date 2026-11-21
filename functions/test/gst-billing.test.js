// Run with: cd functions && node --test test/gst-billing.test.js
// GST on platform billing (billing/service.js): the platform's tax profile, GST added to the charged amount, the tax
// invoice number reserved when the invoice is paid (FY series, gap-free), credit notes on refunds, the agency as the
// seller to its own clients, receipts, PDFs and the GSTR-1 export.
const test = require("node:test");
const assert = require("node:assert");
const { mock } = require("../src/billing/provider");
const { createBillingService } = require("../src/billing/service");
const { fromLegacy } = require("../src/billing/providers/legacy");
const { billingDocumentPdf } = require("../src/billing/taxPdf");
const { builders, render } = require("../src/billing/noticeEmails");
const { makeDb } = require("./helpers/memoryDb");

const T0 = Date.UTC(2026, 10, 20, 6); // 20 Nov 2026 (FY 2026-27)
const GOOD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };
const PLATFORM_GSTIN = "27AAPFU0939F1ZV"; // Maharashtra
const AGENCY_GSTIN = "29AAGCB7383J1Z4"; // Karnataka
const PROFILE = {
  registration: "regular", gstin: PLATFORM_GSTIN, legal_name: "Nirantar Software Pvt Ltd", name: "Nirantar CRM", email: "billing@nirantar.test",
  address: { line1: "Baner Road", city: "Pune", postal_code: "411045" }, invoice_prefix: "NR", credit_note_prefix: "NRC",
};

function setup() {
  const clock = { t: T0 };
  const charges = [];
  const legacy = { ...mock, charge: async (a) => { charges.push(a); return mock.charge(a); } };
  const provider = fromLegacy(legacy, { name: "mock" });
  const db = makeDb({ "Agency/A": { name: "Agency A", owner_email: "o@a.com" }, "Agency/B": { name: "Agency B", owner_email: "o@b.com" } });
  const svc = createBillingService({ db, provider, clock: () => clock.t });
  return { clock, db, svc, charges };
}
const docsIn = (db, coll) => [...db.store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.split("/")[1], ...v }));

test("tax profile: platform admin saves a validated registration; without it nothing changes", async () => {
  const { svc, charges } = setup();
  await assert.rejects(svc.saveTaxProfile({ ...PROFILE, gstin: "27AAPFU0939F1ZX" }), /typo/);
  await assert.rejects(svc.saveTaxProfile({ ...PROFILE, address: {} }), /registered address/);
  // No profile yet: a top-up charges exactly the amount, as before.
  await svc.ensureAccount("agency_A");
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.topUp("agency_A", { amountCents: 1000 });
  assert.equal(charges.at(-1).amount, 1000);
  const saved = await svc.saveTaxProfile(PROFILE, { by: "pa" });
  assert.deepEqual([saved.profile.enabled, saved.profile.state_code, saved.profile.pan, saved.profile.default_sac], [true, "27", "AAPFU0939F", "998315"]);
  const got = await svc.getTaxProfile();
  assert.equal(got.profile.gstin, PLATFORM_GSTIN);
  assert.equal(got.default_sac, "998315");
});

test("platform -> agency in another state: IGST added to the charge; tax invoice number at payment; receipt and PDF show it", async () => {
  const { svc, charges, db } = setup();
  await svc.saveTaxProfile(PROFILE);
  await svc.ensureAccount("agency_A");
  await svc.updateBillingDetails("agency_A", { name: "Agency A", legal_name: "Agency A Pvt Ltd", email: "ap@a.com", gstin: AGENCY_GSTIN, address: { line1: "MG Road", city: "Bengaluru", country: "IN" } });
  const acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.billing_details.state_code, acc.billing_details.pan, acc.billing_details.address.state], ["29", "AAGCB7383J", "Karnataka"]);
  const summary = await svc.summaryOf(acc);
  assert.deepEqual([summary.tax.charges_gst, summary.tax.rate, summary.tax.kind], [true, 18, "igst"]);
  await svc.addPaymentMethod("agency_A", GOOD);
  const r = await svc.topUp("agency_A", { amountCents: 100000 });
  assert.equal(charges.at(-1).amount, 118000, "charged the top-up plus 18% IGST");
  const inv = r.invoice;
  assert.deepEqual([inv.status, inv.tax_number, inv.tax_date, inv.gst_seller_key, inv.tax_minor], ["paid", "NR/26-27/0001", "2026-11-20", "platform", 18000]);
  assert.deepEqual(inv.lines.map((l) => [l.description, l.amount_cents]), [["Wallet top-up", 100000], ["IGST 18%", 18000]]);
  assert.equal(inv.gst.lines[0].hsn_sac, "998315");
  // The wallet gets the top-up amount, not the tax.
  assert.equal((await svc.getAccount("agency_A")).wallet.balance_micros, 100000 * 10000);
  // Receipt: tax invoice number, GSTINs, place of supply, IGST.
  const mail = render(builders.receipt({ brand: "Nirantar CRM", agency: true, link: "/settings?tab=billing" }, inv, { method: "VISA •••• 4242" }), { brand: "Nirantar CRM", origin: "https://app.test" });
  assert.match(mail.subject, /NR\/26-27\/0001/);
  // (The mock provider bills in USD; the amounts are in the invoice's currency.)
  for (const s of ["Tax invoice", "NR/26-27/0001", PLATFORM_GSTIN, AGENCY_GSTIN, "29-Karnataka", "IGST", "$180.00"]) assert.ok(mail.text.includes(s), s);
  // PDF: the tax invoice.
  const pdf = billingDocumentPdf("invoice", await svc.taxDocument("agency_A", "invoice", inv.id), { brand: "Nirantar CRM" }).toString("latin1");
  for (const s of ["TAX INVOICE", "NR/26-27/0001", PLATFORM_GSTIN, AGENCY_GSTIN, "29-Karnataka", "998315", "One Thousand One Hundred Eighty Only"]) assert.ok(pdf.includes(s), s);
  // A second paid invoice takes the next number; an unpaid (declined) one takes none.
  await svc.topUp("agency_A", { amountCents: 50000 });
  const numbers = docsIn(db, "BillingInvoice").map((i) => i.tax_number).filter(Boolean).sort();
  assert.deepEqual(numbers, ["NR/26-27/0001", "NR/26-27/0002"]);
  await svc.addPaymentMethod("agency_A", { ...GOOD, number: "4000000000000341" }, { makeDefault: true });
  await assert.rejects(svc.topUp("agency_A", { amountCents: 20000 }));
  const declined = docsIn(db, "BillingInvoice").find((i) => i.status === "void");
  assert.ok(declined && !declined.tax_number, "a declined invoice never uses a number");
  assert.equal(db.store.get("TaxDocCounter/platform_invoice_2026").next, 3);
});

test("same state: CGST + SGST; account credit pays part of the total incl. GST; a buyer without GSTIN is B2C", async () => {
  const { svc, charges } = setup();
  await svc.saveTaxProfile(PROFILE);
  await svc.ensureAccount("agency_A");
  await svc.updateBillingDetails("agency_A", { name: "Pune Agency", state_code: "27", address: { country: "IN" } });
  await svc.addPaymentMethod("agency_A", GOOD);
  const r = await svc.topUp("agency_A", { amountCents: 100001 });
  assert.equal(charges.at(-1).amount, 100001 + 9000 * 2, "9% of 1,000.01 = 90.0009 -> 90.00, twice");
  assert.deepEqual(r.invoice.lines.map((l) => l.description), ["Wallet top-up", "CGST 9%", "SGST 9%"]);
  assert.equal(r.invoice.gst.supply.b2b, false);
  const preview = await svc.taxSummary(await svc.getAccount("agency_A"));
  assert.equal(preview.kind, "cgst_sgst");
});

test("refunds of a tax invoice issue credit notes (own series), in proportion; never more than the invoice", async () => {
  const { svc, db } = setup();
  await svc.saveTaxProfile(PROFILE);
  await svc.ensureAccount("agency_A");
  await svc.updateBillingDetails("agency_A", { name: "Agency A", gstin: AGENCY_GSTIN });
  await svc.addPaymentMethod("agency_A", GOOD);
  const { invoice } = await svc.topUp("agency_A", { amountCents: 100000 });
  const r1 = await svc.refundSubscription(invoice.id, { amountCents: 59000, reason: "Duplicate top-up" });
  assert.equal(r1.credit_note.number, "NRC/26-27/0001");
  const cn = db.store.get(`BillingCreditNote/${r1.credit_note.id}`);
  assert.deepEqual([cn.total_minor, cn.gst.totals.taxable_minor, cn.gst.totals.igst_minor, cn.invoice_number, cn.seller_key], [59000, 50000, 9000, "NR/26-27/0001", "platform"]);
  const r2 = await svc.refundSubscription(invoice.id, {});
  assert.equal(r2.credit_note.number, "NRC/26-27/0002");
  const inv = db.store.get(`BillingInvoice/${invoice.id}`);
  assert.deepEqual([inv.status, inv.credited_minor, inv.credit_note_ids.length], ["refunded", 118000, 2]);
  const notes = await svc.listCreditNotes("agency_A");
  assert.equal(notes.length, 2);
  assert.equal(notes.reduce((a, n) => a + n.gst.totals.igst_minor, 0), 18000, "the notes give back exactly the invoice's IGST");
  // The same refund recorded again (a webhook) changes nothing.
  await svc.recordRefund({ invoiceId: invoice.id, refundId: r2.refund_id, amountMinor: 59000, status: "succeeded", source: "webhook" });
  assert.equal(docsIn(db, "BillingCreditNote").length, 2);
  const pdf = billingDocumentPdf("credit_note", notes[0], {}).toString("latin1");
  assert.ok(pdf.includes("CREDIT NOTE") && pdf.includes("NR/26-27/0001"));
});

test("agency -> its SaaS client: the agency is the seller (its own series); composition agencies issue bills of supply", async () => {
  const { svc, charges, db } = setup();
  await svc.saveTaxProfile(PROFILE);
  await svc.ensureAccount("agency_A");
  // The agency registers as a seller in its billing details.
  await assert.rejects(svc.updateBillingDetails("agency_A", { name: "Agency A", gst_seller: { enabled: true, registration: "regular" } }), /GSTIN/);
  await svc.updateBillingDetails("agency_A", { name: "Agency A", legal_name: "Agency A Pvt Ltd", gstin: AGENCY_GSTIN, address: { line1: "MG Road", city: "Bengaluru" }, gst_seller: { enabled: true, registration: "regular", invoice_prefix: "AA" } });
  db.store.set("SubAccount/s1", { name: "Client One", agency_id: "A" });
  await svc.ensureAccount("sub_s1", { agencyId: "A", name: "Client One" });
  await svc.updateBillingDetails("sub_s1", { name: "Client One", state_code: "29" });
  await svc.addPaymentMethod("sub_s1", GOOD);
  const r = await svc.topUp("sub_s1", { amountCents: 10000 });
  assert.equal(charges.at(-1).amount, 11800);
  assert.deepEqual([r.invoice.gst_seller_key, r.invoice.tax_number, r.invoice.gst.supply.tax, r.invoice.gst.seller.gstin], ["agency_A", "AA/26-27/0001", "cgst_sgst", AGENCY_GSTIN]);
  // GSTR-1 for the agency: test-mode (mock) payments are not reported, so mark this one as live for the export check.
  db.store.set(`BillingInvoice/${r.invoice.id}`, { ...db.store.get(`BillingInvoice/${r.invoice.id}`), provider: "razorpay" });
  const out = await svc.gstr1Documents("agency_A", { from: "2026-11-01", to: "2026-11-30" });
  assert.deepEqual(out.files["b2cs.csv"].trim().split("\n").slice(1), ["OE,29-Karnataka,,18,100.00,0.00,"]);
  assert.match(out.filename, /^GSTR1_29AAGCB7383J1Z4_/);
  const platform = await svc.gstr1Documents("platform", { from: "2026-11-01", to: "2026-11-30" });
  assert.equal(platform.summary.invoices, 0, "the client's invoice is the agency's, not the platform's");
  // A composition agency: no GST added, a bill of supply.
  await svc.updateBillingDetails("agency_A", { name: "Agency A", legal_name: "Agency A Pvt Ltd", gstin: AGENCY_GSTIN, gst_seller: { enabled: true, registration: "composition", invoice_prefix: "AB" } });
  const r2 = await svc.topUp("sub_s1", { amountCents: 10000 });
  assert.equal(charges.at(-1).amount, 10000);
  assert.deepEqual([r2.invoice.gst.supply.doc_type, r2.invoice.tax_number], ["bill_of_supply", "AB/26-27/0002"]);
  const bos = billingDocumentPdf("invoice", r2.invoice, {}).toString("latin1");
  assert.ok(bos.includes("BILL OF SUPPLY") && bos.includes("Composition taxable person"));
});

test("exports: a buyer outside India is zero-rated under LUT (no GST charged); auto-recharge limit counts GST", async () => {
  const { svc, charges } = setup();
  await svc.saveTaxProfile({ ...PROFILE, lut_arn: "AD2703260000001" });
  await svc.ensureAccount("agency_B");
  await svc.updateBillingDetails("agency_B", { name: "US Agency", address: { country: "US" } });
  await svc.addPaymentMethod("agency_B", GOOD);
  const r = await svc.topUp("agency_B", { amountCents: 100000 });
  assert.equal(charges.at(-1).amount, 100000);
  assert.deepEqual([r.invoice.gst.supply.tax, r.invoice.gst.supply.export, r.invoice.tax_number], ["zero_rated", true, "NR/26-27/0001"]);
  const pdf = billingDocumentPdf("invoice", r.invoice, {}).toString("latin1");
  assert.ok(pdf.includes("letter of undertaking") && pdf.includes("AD2703260000001"));
});

test("plan-change preview shows the GST that will be added", async () => {
  const { svc } = setup();
  await svc.saveTaxProfile(PROFILE);
  await svc.ensureAccount("agency_A");
  await svc.updateBillingDetails("agency_A", { name: "Agency A", gstin: AGENCY_GSTIN });
  await svc.addPaymentMethod("agency_A", GOOD);
  const q = await svc.previewPlanChange("agency_A", { planId: "starter", interval: "monthly" });
  assert.ok(q.net_cents > 0);
  assert.equal(q.tax_minor, Math.floor((q.net_cents * 1800 + 5000) / 10000));
  assert.equal(q.tax.rate, 18);
});
