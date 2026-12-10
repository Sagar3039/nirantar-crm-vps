/**
 * Invoice / estimate / credit note PDF of the Payments module (dependency-free, see billing/taxPdf.js).
 *   - GST documents (doc.gst): the tax-invoice layout (billing/taxPdf.js renderTaxDocument): Tax Invoice / Bill of
 *     Supply / Credit Note with GSTINs, place of supply, HSN/SAC, CGST + SGST or IGST and the amount in words.
 *   - Other documents: the simple layout, in the document's own currency.
 * Text is WinAnsi-safe ASCII ("₹" prints as "Rs."); long item lists continue on extra pages.
 */
const { pdfMoney, wrap, canvas, assemble, renderTaxDocument } = require("./taxPdf.cjs");

const W = 612;
const M = 50;

/** Address text ("12 MG Road, Pune, 411001") -> printable lines. */
const addressLines = (s) => String(s || "").split(/\n/).map((x) => x.trim()).filter(Boolean);

function gstDocumentPdf({ type, doc, business = {}, footer = "" }) {
  const cur = doc.currency || "inr";
  const isNote = type === "credit_note";
  const meta = [];
  if (type === "invoice") {
    meta.push(["Due date", doc.due_date || "On receipt"]);
    meta.push(["Status", String(doc.status || "").replace(/_/g, " ").toUpperCase()]);
  } else if (type === "estimate") meta.push(["Valid until", doc.expires_on || "-"]);
  else meta.push(["Reason", String(doc.reason || "").slice(0, 40)]);
  const extra = [];
  if (type === "invoice" && Number(doc.amount_paid_cents) > 0) {
    extra.push(["Amount paid", Number(doc.amount_paid_cents)]);
    extra.push(["Balance due", Math.max((Number(doc.total_cents) || 0) - (Number(doc.credited_open_cents) || 0) - (Number(doc.amount_paid_cents) || 0), 0)]);
  }
  if (type === "invoice" && Number(doc.credited_cents) > 0) extra.push(["Credited by credit notes", Number(doc.credited_cents)]);
  return renderTaxDocument({
    kind: type, number: doc.number || null, date: isNote ? doc.date : doc.issue_date || String(doc.sent_at || doc.created_at || "").slice(0, 10),
    currency: cur, gst: doc.gst, meta, draft: type === "invoice" && !doc.number,
    seller: { name: business.name, address_lines: addressLines(business.address), email: business.email, phone: business.phone },
    buyer: { name: doc.customer_name, lines: [...addressLines(doc.customer_address), doc.customer_email].filter(Boolean) },
    reference: isNote ? { number: doc.invoice_number, date: doc.invoice_date } : null,
    extra_totals: extra,
    notes: [isNote ? `Reason: ${doc.reason || "Credit note"}` : "", type === "invoice" && doc.status === "paid" && doc.paid_at ? `Paid ${String(doc.paid_at).slice(0, 10)}${doc.paid_via ? ` via ${doc.paid_via}` : ""}. Thank you!` : "", doc.notes || ""],
    footer,
  });
}

function buildDocumentPdf({ type = "invoice", doc, business = {}, footer = "" }) {
  if (doc.gst?.supply) return gstDocumentPdf({ type, doc, business, footer });
  const cur = doc.currency || "usd";
  const money = (cents) => pdfMoney(cents, cur);
  const isNote = type === "credit_note";
  // A credit note against a non-GST invoice: its lines carry the taxable value and the flat tax.
  const items = isNote ? (doc.lines || []).map((l) => ({ name: l.name, qty: l.qty || 1, amount: l.taxable_minor })) : (doc.items || []).map((i) => ({ name: i.name, qty: i.qty, unit: i.unit_cents, amount: i.qty * i.unit_cents }));
  const c = canvas({ margin: M, header: doc.number || "" });
  const label = type === "estimate" ? "ESTIMATE" : isNote ? "CREDIT NOTE" : "INVOICE";
  c.text(M, c.y, business.name || "Business", { size: 16, bold: true });
  c.right(W - M, c.y, label, { size: 16, bold: true });
  c.y -= 18;
  for (const l of [business.address, business.email, business.phone].filter(Boolean)) { c.text(M, c.y, l, { size: 9, gray: true }); c.y -= 12; }
  let ry = 792 - M - 18;
  const meta = [
    ["Number", doc.number || ""],
    [type === "estimate" || isNote ? "Date" : "Issued", String(isNote ? doc.date : doc.issue_date || doc.sent_at || doc.created_at || "").slice(0, 10)],
    type === "estimate" ? ["Valid until", doc.expires_on || "-"] : isNote ? ["Against", doc.invoice_number || "-"] : ["Due", doc.due_date || "On receipt"],
    ["Status", String(doc.status || "").replace(/_/g, " ").toUpperCase()],
  ];
  for (const [k, v] of meta) { c.right(W - M - 110, ry, k, { size: 9, gray: true }); c.right(W - M, ry, v, { size: 9 }); ry -= 12; }
  c.y = Math.min(c.y, ry) - 18;

  c.text(M, c.y, "BILL TO", { size: 8, bold: true, gray: true }); c.y -= 13;
  for (const l of [doc.customer_name, ...addressLines(doc.customer_address), doc.customer_email, doc.customer_phone].filter(Boolean)) { c.text(M, c.y, l, { size: 10 }); c.y -= 13; }
  c.y -= 8;
  if (doc.title) { c.text(M, c.y, doc.title, { size: 12, bold: true }); c.y -= 20; }

  const cQty = 360; const cUnit = 460; const cAmt = W - M;
  c.text(M, c.y, "Item", { size: 9, bold: true, gray: true }); c.right(cQty, c.y, "Qty", { size: 9, bold: true, gray: true });
  if (!isNote) c.right(cUnit, c.y, "Unit price", { size: 9, bold: true, gray: true });
  c.right(cAmt, c.y, "Amount", { size: 9, bold: true, gray: true });
  c.y -= 6; c.rule(c.y, M); c.y -= 14;
  for (const it of items) {
    const lines = wrap(it.name, 52);
    c.ensure(14 * lines.length + 4);
    c.text(M, c.y, lines[0] || "", { size: 10 });
    c.right(cQty, c.y, String(it.qty), { size: 10 });
    if (!isNote) c.right(cUnit, c.y, money(it.unit), { size: 10 });
    c.right(cAmt, c.y, money(it.amount), { size: 10 });
    for (const extra of lines.slice(1)) { c.y -= 12; c.text(M, c.y, extra, { size: 10 }); }
    c.y -= 8; c.rule(c.y, M); c.y -= 14;
  }
  c.ensure(90);
  const totals = [["Subtotal", money(doc.subtotal_cents)]];
  if (doc.discount_cents) totals.push([doc.coupon_code ? `Discount (${doc.coupon_code})` : "Discount", `-${money(doc.discount_cents)}`]);
  if (doc.tax_cents) totals.push([doc.tax_name ? `${doc.tax_name}${doc.tax_percent ? ` (${doc.tax_percent}%)` : ""}` : "Tax", money(doc.tax_cents)]);
  for (const [k, v] of totals) { c.right(cUnit, c.y, k, { size: 10, gray: true }); c.right(cAmt, c.y, v, { size: 10 }); c.y -= 14; }
  c.rule(c.y + 6, 380);
  c.y -= 6;
  c.right(cUnit, c.y, isNote ? "Credit total" : "Total", { size: 12, bold: true }); c.right(cAmt, c.y, money(doc.total_cents), { size: 12, bold: true });
  c.y -= 26;
  if (doc.status === "paid" && doc.paid_at) { c.text(M, c.y, `Paid ${String(doc.paid_at).slice(0, 10)}${doc.paid_via ? ` via ${doc.paid_via}` : ""}. Thank you!`, { size: 10, bold: true }); c.y -= 18; }
  for (const block of [isNote ? `Reason: ${doc.reason || "Credit note"}` : "", doc.notes, footer].filter(Boolean)) {
    for (const l of String(block).split(/\n/).flatMap((p) => wrap(p, 95))) { c.ensure(14); c.text(M, c.y, l, { size: 9, gray: true }); c.y -= 12; }
    c.y -= 6;
  }
  return assemble(c.finish(), `${label} ${doc.number || ""}`);
}

module.exports = { buildDocumentPdf };
