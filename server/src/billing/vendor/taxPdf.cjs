/**
 * Dependency-free PDF writer (PDF 1.4, standard Helvetica fonts, 612 x 792 pt) and the GST document layout shared by
 * the Payments module (wave/payments/pdf.js) and platform billing (billing/service.js invoice_pdf / credit_note_pdf).
 *
 * The standard fonts only carry WinAnsi text, so "₹" is printed as "Rs." (an accepted way to write rupees on an
 * invoice) and anything else outside ASCII becomes "?". Long tables continue on extra pages.
 *
 * GST layout (renderTaxDocument): title (Tax Invoice / Bill of Supply / Credit Note), supplier name, address, state,
 * GSTIN and PAN, document number and date, buyer with GSTIN / state / country, place of supply, reverse charge, a line
 * table with HSN/SAC, quantity, unit price, taxable value, rate and tax, the totals with CGST + SGST or IGST, the
 * amount in words, a tax summary per HSN/SAC and rate, the notes the law asks for (LUT, composition) and the
 * "for <supplier> / authorised signatory" block.
 */
const { BRAND } = require("../../lib/brand.cjs"); // VPS: product name
const gst = require("./gst.cjs");

const W = 612;
const H = 792;

const ascii = (s) => String(s ?? "").replace(/₹/g, "Rs.").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/•/g, "*").replace(/×/g, "x").replace(/[^\x20-\x7E]/g, "?");
const pdfStr = (s) => `(${ascii(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")})`;
// Helvetica average glyph width ~0.5em; good enough for right-aligning numbers (digits are 0.556em).
const approxWidth = (s, size) => ascii(s).length * size * 0.53;

/** Plain amount with grouping (Indian for INR): 12345600 -> "1,23,456.00". */
function amountText(minor, currency = "inr") {
  const n = Math.round(Number(minor) || 0);
  const neg = n < 0;
  const abs = Math.abs(n);
  const whole = String(Math.floor(abs / 100));
  const frac = String(abs % 100).padStart(2, "0");
  let grouped;
  if (String(currency).toLowerCase() === "inr" && whole.length > 3) {
    const last3 = whole.slice(-3);
    grouped = `${whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}`;
  } else grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${grouped}.${frac}`;
}
const SYMBOL = { inr: "Rs. ", usd: "$", eur: "EUR ", gbp: "GBP ", aud: "A$", cad: "C$", sgd: "S$", aed: "AED " };
/** Amount with its currency, in WinAnsi-safe text: "Rs. 1,23,456.00", "$97.00". */
function pdfMoney(minor, currency = "usd") {
  const cur = String(currency || "usd").toLowerCase();
  const n = Math.round(Number(minor) || 0);
  const sym = SYMBOL[cur] ?? `${cur.toUpperCase()} `;
  return `${n < 0 ? "-" : ""}${sym}${amountText(Math.abs(n), cur)}`;
}

function wrap(text, max) {
  const words = ascii(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if ((cur ? `${cur} ${w}` : w).length > max) { if (cur) lines.push(cur); cur = w.slice(0, max); } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** A page canvas: text / right-aligned text / rules, with automatic continuation pages. */
function canvas({ margin = 40, header = "" } = {}) {
  const pages = [];
  let ops = [];
  const c = {
    y: H - margin, margin,
    text(x, yy, s, { size = 10, bold = false, gray = false } = {}) {
      ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${gray ? "0.42 0.44 0.47 rg" : "0.07 0.07 0.08 rg"} ${x.toFixed(2)} ${yy.toFixed(2)} Td ${pdfStr(s)} Tj ET`);
    },
    right(xr, yy, s, opts = {}) { c.text(xr - approxWidth(s, opts.size || 10), yy, s, opts); },
    rule(yy, x1 = margin, x2 = W - margin) { ops.push(`0.85 0.86 0.88 RG 0.6 w ${x1} ${yy.toFixed(2)} m ${x2} ${yy.toFixed(2)} l S`); },
    band(yy, h, x1 = margin, x2 = W - margin) { ops.push(`0.95 0.96 0.97 rg ${x1} ${(yy - h).toFixed(2)} ${x2 - x1} ${h} re f`); },
    newPage() { pages.push(ops.join("\n")); ops = []; c.y = H - margin; },
    ensure(need) {
      if (c.y - need < margin + 30) {
        c.newPage();
        if (header) { c.text(margin, c.y, `${header} (continued)`, { size: 8.5, gray: true }); c.y -= 20; }
      }
    },
    finish() { pages.push(ops.join("\n")); return pages; },
  };
  return c;
}

/** Assembles page content streams into a PDF file (Buffer). */
function assemble(pages, title) {
  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const catalogId = add(null);
  const pagesId = add(null);
  const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const pageIds = [];
  for (const content of pages) {
    const len = Buffer.byteLength(content, "latin1");
    const cid = add(`<< /Length ${len} >>\nstream\n${content}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${cid} 0 R >>`));
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  const infoId = add(`<< /Title ${pdfStr(title)} /Producer ${pdfStr(BRAND.name)} >>`);
  let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets = [];
  objects.forEach((body, i) => { offsets.push(Buffer.byteLength(out, "latin1")); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const fmtDate = (ymd) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ""));
  return m ? `${m[3]}-${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1]}-${m[1]}` : "";
};

/**
 * One GST document as a PDF.
 * spec: {
 *   kind: "invoice" | "credit_note" | "estimate", number, date (YYYY-MM-DD), currency, gst (stored GST block),
 *   meta: [[label, value]] (extra rows under number/date: due date, period, status...),
 *   seller: { name, address_lines[], email, phone }   (name/legal name, GSTIN, PAN, state come from gst.seller),
 *   buyer: { name, lines[] (address, email) },
 *   reference: { number, date } (credit notes: the invoice they adjust),
 *   discount_minor, extra_totals: [[label, minor]] (amount paid, balance due), notes: [text], footer, draft (bool),
 *   title (overrides the title, e.g. "Proforma Invoice" for an unpaid platform invoice)
 * }
 */
function renderTaxDocument(spec) {
  const g = spec.gst;
  const cur = String(spec.currency || "inr").toLowerCase();
  const kind = spec.kind || "invoice";
  const title = spec.title || (spec.draft ? `${gst.docTitle(g, kind)} (draft)` : gst.docTitle(g, kind));
  const c = canvas({ header: `${title} ${spec.number || ""}` });
  const M = c.margin;
  const R = W - M;
  const seller = g?.seller || {};
  const taxed = g?.supply?.tax && g.supply.tax !== "none";

  // ---- header: supplier (left), title + number/date (right)
  let ly = c.y;
  c.text(M, ly, seller.trade_name || spec.seller?.name || seller.legal_name || "Supplier", { size: 14, bold: true });
  ly -= 15;
  const sellerLines = [
    seller.trade_name && seller.legal_name && seller.trade_name !== seller.legal_name ? seller.legal_name : "",
    ...(spec.seller?.address_lines || []),
    seller.state_code ? `State: ${gst.stateName(seller.state_code)} (${seller.state_code})` : "",
    seller.gstin ? `GSTIN: ${seller.gstin}` : seller.registration === "unregistered" ? "Not registered under GST" : "",
    seller.pan ? `PAN: ${seller.pan}` : "",
    [spec.seller?.email, spec.seller?.phone].filter(Boolean).join("  |  "),
  ].filter(Boolean);
  for (const l of sellerLines) for (const w of wrap(l, 62)) { c.text(M, ly, w, { size: 8.5, gray: true }); ly -= 11; }

  let ry = c.y;
  c.right(R, ry, title.toUpperCase(), { size: 15, bold: true });
  ry -= 13;
  if (kind !== "estimate") { c.right(R, ry, kind === "credit_note" ? "Original" : "Original for recipient", { size: 7.5, gray: true }); ry -= 14; }
  const meta = [
    [kind === "credit_note" ? "Credit note no." : kind === "estimate" ? "Estimate no." : "Invoice no.", spec.number || "Draft (numbered when issued)"],
    ["Date", fmtDate(spec.date) || "-"],
    ...(spec.meta || []),
  ];
  for (const [k, v] of meta) { c.right(R - 120, ry, k, { size: 8.5, gray: true }); c.right(R, ry, String(v ?? ""), { size: 8.5 }); ry -= 11; }
  c.y = Math.min(ly, ry) - 8;
  c.rule(c.y);
  c.y -= 14;

  // ---- buyer (left) and supply details (right)
  const top = c.y;
  c.text(M, c.y, kind === "credit_note" ? "ISSUED TO" : "BILL TO", { size: 7.5, bold: true, gray: true });
  c.y -= 12;
  c.text(M, c.y, spec.buyer?.name || g?.buyer?.name || "-", { size: 10, bold: true });
  c.y -= 12;
  const buyerLines = [
    ...(spec.buyer?.lines || []),
    g?.buyer?.gstin ? `GSTIN: ${g.buyer.gstin}` : g?.supply?.export ? "" : "Unregistered (no GSTIN)",
    g?.buyer?.country && g.buyer.country !== "IN" ? `Country: ${g.buyer.country}` : g?.buyer?.state_code ? `State: ${gst.stateName(g.buyer.state_code)} (${g.buyer.state_code})` : "",
  ].filter(Boolean);
  for (const l of buyerLines) for (const w of wrap(l, 56)) { c.text(M, c.y, w, { size: 8.5, gray: true }); c.y -= 11; }
  let sy = top;
  const pos = g?.supply?.export ? `Outside India (${g.supply.country})` : gst.posLabel(g?.supply?.place_of_supply?.code) || "-";
  const supplyRows = [
    ["Place of supply", pos],
    ["Reverse charge", g?.supply?.reverse_charge ? "Yes" : "No"],
    ...(spec.reference?.number ? [["Against invoice", spec.reference.number], ["Invoice date", fmtDate(spec.reference.date)]] : []),
    ["Currency", cur.toUpperCase()],
  ];
  for (const [k, v] of supplyRows) { c.text(340, sy, k, { size: 8.5, gray: true }); c.right(R, sy, String(v || "-"), { size: 8.5 }); sy -= 11; }
  c.y = Math.min(c.y, sy) - 10;

  // ---- line table
  const cols = taxed
    ? { desc: M + 16, hsn: 214, qty: 290, unit: 352, taxable: 420, rate: 452, tax: 510, amount: R }
    : { desc: M + 16, hsn: 270, qty: 360, unit: 440, amount: R };
  const head = (yy) => {
    c.band(yy + 9, 15);
    c.text(M + 2, yy, "#", { size: 7.5, bold: true, gray: true });
    c.text(cols.desc, yy, "Description", { size: 7.5, bold: true, gray: true });
    c.text(cols.hsn, yy, "HSN/SAC", { size: 7.5, bold: true, gray: true });
    c.right(cols.qty, yy, "Qty", { size: 7.5, bold: true, gray: true });
    c.right(cols.unit, yy, "Unit price", { size: 7.5, bold: true, gray: true });
    if (taxed) {
      c.right(cols.taxable, yy, "Taxable", { size: 7.5, bold: true, gray: true });
      c.right(cols.rate, yy, "GST %", { size: 7.5, bold: true, gray: true });
      c.right(cols.tax, yy, g.supply.tax === "cgst_sgst" ? "CGST+SGST" : "IGST", { size: 7.5, bold: true, gray: true });
    }
    c.right(cols.amount, yy, "Amount", { size: 7.5, bold: true, gray: true });
  };
  head(c.y);
  c.y -= 16;
  const descWidth = taxed ? 30 : 44;
  (g?.lines || []).forEach((l, i) => {
    const lines = wrap(l.name || "", descWidth);
    c.ensure(12 * Math.max(lines.length, 1) + 6);
    c.text(M + 2, c.y, String(i + 1), { size: 8.5 });
    c.text(cols.desc, c.y, lines[0] || "", { size: 8.5 });
    c.text(cols.hsn, c.y, l.hsn_sac || "-", { size: 8.5 });
    c.right(cols.qty, c.y, String(l.qty ?? ""), { size: 8.5 });
    c.right(cols.unit, c.y, l.unit_minor !== undefined ? amountText(l.unit_minor, cur) : "", { size: 8.5 });
    if (taxed) {
      c.right(cols.taxable, c.y, amountText(l.taxable_minor, cur), { size: 8.5 });
      c.right(cols.rate, c.y, `${l.gst_rate}%`, { size: 8.5 });
      c.right(cols.tax, c.y, amountText(l.tax_minor, cur), { size: 8.5 });
      c.right(cols.amount, c.y, amountText(l.total_minor, cur), { size: 8.5 });
    } else c.right(cols.amount, c.y, amountText(l.taxable_minor, cur), { size: 8.5 });
    for (const extra of lines.slice(1)) { c.y -= 10; c.text(cols.desc, c.y, extra, { size: 8.5 }); }
    c.y -= 6;
    c.rule(c.y);
    c.y -= 11;
  });

  // ---- totals
  const t = g?.totals || {};
  const rows = [];
  if (t.discount_minor) rows.push(["Gross value", t.gross_minor], ["Discount", -t.discount_minor]);
  rows.push([taxed ? "Taxable value" : "Value", t.taxable_minor]);
  if (taxed && g.supply.tax === "cgst_sgst") rows.push(["CGST", t.cgst_minor], ["SGST", t.sgst_minor]);
  if (taxed && g.supply.tax === "igst") rows.push(["IGST", t.igst_minor]);
  if (taxed && g.supply.tax === "zero_rated") rows.push(["IGST (zero-rated)", 0]);
  c.ensure(14 * (rows.length + 3 + (spec.extra_totals || []).length) + 40);
  for (const [k, v] of rows) { c.right(470, c.y, k, { size: 9, gray: true }); c.right(R, c.y, pdfMoney(v, cur), { size: 9 }); c.y -= 13; }
  c.rule(c.y + 6, 360);
  c.y -= 5;
  c.right(470, c.y, kind === "credit_note" ? "Credit total" : "Total", { size: 11, bold: true });
  c.right(R, c.y, pdfMoney(t.total_minor, cur), { size: 11, bold: true });
  c.y -= 15;
  for (const [k, v] of spec.extra_totals || []) { c.right(470, c.y, k, { size: 9, gray: true }); c.right(R, c.y, pdfMoney(v, cur), { size: 9 }); c.y -= 13; }
  c.y -= 2;
  for (const w of wrap(`Amount in words: ${gst.amountInWords(t.total_minor, cur.toUpperCase())}`, 100)) { c.ensure(12); c.text(M, c.y, w, { size: 8.5, bold: true }); c.y -= 11; }
  c.y -= 8;

  // ---- tax summary per HSN/SAC and rate
  if (taxed) {
    const sum = gst.rateSummary(g.lines || []);
    c.ensure(16 * (sum.length + 2));
    const sx = { hsn: M + 2, rate: 160, taxable: 260, cgst: 340, sgst: 420, igst: 495, tax: R };
    c.band(c.y + 9, 15);
    c.text(sx.hsn, c.y, "HSN/SAC", { size: 7.5, bold: true, gray: true });
    c.right(sx.rate, c.y, "Rate", { size: 7.5, bold: true, gray: true });
    c.right(sx.taxable, c.y, "Taxable value", { size: 7.5, bold: true, gray: true });
    c.right(sx.cgst, c.y, "CGST", { size: 7.5, bold: true, gray: true });
    c.right(sx.sgst, c.y, "SGST", { size: 7.5, bold: true, gray: true });
    c.right(sx.igst, c.y, "IGST", { size: 7.5, bold: true, gray: true });
    c.right(sx.tax, c.y, "Total tax", { size: 7.5, bold: true, gray: true });
    c.y -= 14;
    for (const r of sum) {
      c.text(sx.hsn, c.y, r.hsn_sac || "-", { size: 8 });
      c.right(sx.rate, c.y, `${r.gst_rate}%`, { size: 8 });
      c.right(sx.taxable, c.y, amountText(r.taxable_minor, cur), { size: 8 });
      c.right(sx.cgst, c.y, amountText(r.cgst_minor, cur), { size: 8 });
      c.right(sx.sgst, c.y, amountText(r.sgst_minor, cur), { size: 8 });
      c.right(sx.igst, c.y, amountText(r.igst_minor, cur), { size: 8 });
      c.right(sx.tax, c.y, amountText(r.tax_minor, cur), { size: 8 });
      c.y -= 12;
    }
    c.y -= 8;
  }

  // ---- notes
  const notes = [...gst.docNotes(g), ...(spec.notes || []).filter(Boolean)];
  for (const block of [...notes, spec.footer].filter(Boolean)) {
    for (const l of String(block).split(/\n/).flatMap((p) => wrap(p, 110))) { c.ensure(12); c.text(M, c.y, l, { size: 8, gray: true }); c.y -= 10; }
    c.y -= 3;
  }

  // ---- signature block
  c.ensure(50);
  c.y -= 10;
  c.right(R, c.y, `For ${seller.legal_name || seller.trade_name || spec.seller?.name || "the supplier"}`, { size: 8.5, bold: true });
  c.y -= 26;
  c.right(R, c.y, "Authorised signatory", { size: 8, gray: true });
  c.text(M, c.y, "This is a computer-generated document.", { size: 7.5, gray: true });

  return assemble(c.finish(), `${title} ${spec.number || ""}`.trim());
}

/** Printable address lines of a stored seller address ({ line1, line2, city, postal_code }). */
const addressLines = (a) => (a ? [a.line1, a.line2, [a.city, a.postal_code].filter(Boolean).join(" ")].filter(Boolean) : []);

/**
 * PDF of a platform-billing document (BillingInvoice / BillingCreditNote). GST documents use the tax layout: a paid
 * invoice is the tax invoice (its tax_number), an unpaid one is a proforma; other invoices get a plain invoice.
 * `brand`: the seller's name for non-GST invoices; `buyerName`: fallback when the invoice has no buyer name.
 */
function billingDocumentPdf(kind, doc, { brand = "", buyerName = "" } = {}) {
  const g = doc.gst;
  const cur = doc.currency || "usd";
  if (g?.supply) {
    const seller = { name: g.seller?.name || brand, address_lines: addressLines(g.seller?.address), email: g.seller?.email || "", phone: g.seller?.phone || "" };
    const buyer = { name: g.buyer?.name || buyerName, lines: [g.buyer?.address].filter(Boolean) };
    if (kind === "credit_note") {
      return renderTaxDocument({
        kind: "credit_note", number: doc.number, date: doc.date, currency: cur, gst: g, seller, buyer,
        reference: { number: doc.invoice_number, date: doc.invoice_date }, notes: [`Reason: ${doc.reason || "Refund"}`],
      });
    }
    const issued = Boolean(doc.tax_number);
    const meta = [["Reference", doc.number || doc.id]];
    if (doc.period_start && doc.period_end) meta.push(["Period", `${fmtDate(doc.period_start)} to ${fmtDate(doc.period_end)}`]);
    meta.push(["Status", String(doc.status || "").replace(/_/g, " ").toUpperCase()]);
    const extra = [];
    if (Number(doc.credit_used_minor) > 0) extra.push(["Paid from account credit", Number(doc.credit_used_minor)], ["Amount charged", Number(doc.total_minor ?? doc.total_cents) || 0]);
    if (Number(doc.credited_minor) > 0) extra.push(["Credited by credit notes", Number(doc.credited_minor)]);
    return renderTaxDocument({
      kind: "invoice", number: issued ? doc.tax_number : null, date: issued ? doc.tax_date : String(doc.created_at || "").slice(0, 10), currency: cur, gst: g,
      meta, seller, buyer, extra_totals: extra, title: issued ? null : "Proforma Invoice",
      notes: [issued ? `Paid ${fmtDate(String(doc.paid_at || "").slice(0, 10))}. Thank you!` : "Proforma invoice: the tax invoice is issued when this is paid."],
    });
  }
  // Not a GST invoice: the plain layout of the Payments module, from the invoice lines.
  const { buildDocumentPdf } = require("./pdf.cjs");
  const lines = (doc.lines || []).map((l) => ({ name: l.description, qty: 1, unit_cents: l.amount_cents }));
  const total = Number(doc.total_minor ?? doc.total_cents) || 0;
  return buildDocumentPdf({
    type: "invoice",
    doc: { number: doc.number || doc.id, issue_date: String(doc.created_at || "").slice(0, 10), due_date: null, status: doc.status, customer_name: buyerName, items: lines, subtotal_cents: total, total_cents: total, currency: cur, paid_at: doc.paid_at || null, title: doc.description || "" },
    business: { name: brand || "Invoice" },
  });
}

module.exports = { ascii, pdfStr, approxWidth, amountText, pdfMoney, wrap, canvas, assemble, renderTaxDocument, billingDocumentPdf, fmtDate };
