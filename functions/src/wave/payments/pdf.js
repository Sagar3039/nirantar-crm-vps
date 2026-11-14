/**
 * Dependency-free invoice / estimate PDF (PDF 1.4, standard Helvetica fonts, A4/Letter-neutral 612x792 pt).
 * Text is WinAnsi-safe ASCII (anything else becomes "?"); long item lists continue on extra pages.
 */
const W = 612;
const H = 792;
const M = 50;

const ascii = (s) => String(s ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/•/g, "*").replace(/[^\x20-\x7E]/g, "?");
const pdfStr = (s) => `(${ascii(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")})`;
const money = (cents) => {
  const n = (Number(cents) || 0) / 100;
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
};
// Helvetica average glyph width ~0.5em; good enough for right-aligning numbers (digits are 0.556em).
const approxWidth = (s, size) => ascii(s).length * size * 0.53;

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

function buildDocumentPdf({ type = "invoice", doc, business = {}, footer = "" }) {
  const pages = [];
  let ops = [];
  let y = H - M;
  const text = (x, yy, s, { size = 10, bold = false, gray = false } = {}) => {
    ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${gray ? "0.42 0.44 0.47 rg" : "0.07 0.07 0.08 rg"} ${x.toFixed(2)} ${yy.toFixed(2)} Td ${pdfStr(s)} Tj ET`);
  };
  const right = (xr, yy, s, opts = {}) => text(xr - approxWidth(s, opts.size || 10), yy, s, opts);
  const rule = (yy, x1 = M, x2 = W - M) => ops.push(`0.85 0.86 0.88 RG 0.6 w ${x1} ${yy.toFixed(2)} m ${x2} ${yy.toFixed(2)} l S`);
  const newPage = () => { pages.push(ops.join("\n")); ops = []; y = H - M; };
  const ensure = (need) => { if (y - need < M + 40) { newPage(); text(M, y, `${doc.number || ""} (continued)`, { size: 9, gray: true }); y -= 24; } };

  const label = type === "estimate" ? "ESTIMATE" : "INVOICE";
  text(M, y, business.name || "Business", { size: 16, bold: true });
  right(W - M, y, label, { size: 16, bold: true });
  y -= 18;
  for (const l of [business.address, business.email, business.phone].filter(Boolean)) { text(M, y, l, { size: 9, gray: true }); y -= 12; }
  let ry = H - M - 18;
  const meta = [
    ["Number", doc.number || ""],
    [type === "estimate" ? "Date" : "Issued", String(doc.issue_date || doc.sent_at || doc.created_at || "").slice(0, 10)],
    type === "estimate" ? ["Valid until", doc.expires_on || "-"] : ["Due", doc.due_date || "On receipt"],
    ["Status", String(doc.status || "").replace(/_/g, " ").toUpperCase()],
  ];
  for (const [k, v] of meta) { right(W - M - 110, ry, k, { size: 9, gray: true }); right(W - M, ry, v, { size: 9 }); ry -= 12; }
  y = Math.min(y, ry) - 18;

  text(M, y, "BILL TO", { size: 8, bold: true, gray: true }); y -= 13;
  for (const l of [doc.customer_name, doc.customer_email, doc.customer_phone].filter(Boolean)) { text(M, y, l, { size: 10 }); y -= 13; }
  y -= 8;
  if (doc.title) { text(M, y, doc.title, { size: 12, bold: true }); y -= 20; }

  const cQty = 360; const cUnit = 460; const cAmt = W - M;
  text(M, y, "Item", { size: 9, bold: true, gray: true }); right(cQty, y, "Qty", { size: 9, bold: true, gray: true });
  right(cUnit, y, "Unit price", { size: 9, bold: true, gray: true }); right(cAmt, y, "Amount", { size: 9, bold: true, gray: true });
  y -= 6; rule(y); y -= 14;
  for (const it of doc.items || []) {
    const lines = wrap(it.name, 52);
    ensure(14 * lines.length + 4);
    text(M, y, lines[0] || "", { size: 10 });
    right(cQty, y, String(it.qty), { size: 10 }); right(cUnit, y, money(it.unit_cents), { size: 10 }); right(cAmt, y, money(it.qty * it.unit_cents), { size: 10 });
    for (const extra of lines.slice(1)) { y -= 12; text(M, y, extra, { size: 10 }); }
    y -= 8; rule(y); y -= 14;
  }
  ensure(90);
  const totals = [["Subtotal", money(doc.subtotal_cents)]];
  if (doc.discount_cents) totals.push([doc.coupon_code ? `Discount (${doc.coupon_code})` : "Discount", `-${money(doc.discount_cents)}`]);
  if (doc.tax_cents) totals.push([doc.tax_name ? `${doc.tax_name} (${doc.tax_percent}%)` : "Tax", money(doc.tax_cents)]);
  for (const [k, v] of totals) { right(cUnit, y, k, { size: 10, gray: true }); right(cAmt, y, v, { size: 10 }); y -= 14; }
  rule(y + 6, 380);
  y -= 6;
  right(cUnit, y, "Total", { size: 12, bold: true }); right(cAmt, y, money(doc.total_cents), { size: 12, bold: true });
  y -= 26;
  if (doc.status === "paid" && doc.paid_at) { text(M, y, `Paid ${String(doc.paid_at).slice(0, 10)}${doc.paid_via ? ` via ${doc.paid_via}` : ""}. Thank you!`, { size: 10, bold: true }); y -= 18; }
  for (const block of [doc.notes, footer].filter(Boolean)) {
    for (const l of String(block).split(/\n/).flatMap((p) => wrap(p, 95))) { ensure(14); text(M, y, l, { size: 9, gray: true }); y -= 12; }
    y -= 6;
  }
  pages.push(ops.join("\n"));

  // ---- assemble objects ----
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
  const infoId = add(`<< /Title ${pdfStr(`${label} ${doc.number || ""}`)} /Producer (Nirantar CRM) >>`);

  let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets = [];
  objects.forEach((body, i) => { offsets.push(Buffer.byteLength(out, "latin1")); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

module.exports = { buildDocumentPdf };
