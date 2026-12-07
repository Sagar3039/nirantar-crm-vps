/**
 * Client-side PDF of a document: DocumentView in "final" mode rendered off-screen, captured with html2canvas and cut
 * into pages (page-break blocks always start a new page; otherwise pages end between lines, rows and blocks), then a
 * "Certificate of completion" page. jspdf and html2canvas are only downloaded when someone exports.
 *
 *   await exportDocumentPdf(doc, { values, events, recipients })            -> downloads "<document name>.pdf"
 *   const blob = await exportDocumentPdf(doc, { ..., download: false })     -> just the Blob
 *
 * Images (and signature images) on other hosts need CORS (GET from the app origin) or they are left out.
 */
import { BRAND } from "../../../lib/brand.js";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import DocumentView from "./DocumentView";
import { certificateHtml, certificateModel, chunkPages, pdfFileName, pdfGeometry, planPdfPages } from "./renderModel";
import { tr } from "../editor/docText";

const SCALE = 2;
const BREAK_SELECTOR = "[data-doc-block], [data-pdf-row], [data-field-id], p, li, tr, h1, h2, h3, h4, h5, h6, blockquote, pre, hr, table, dl, dl > div";
const LINE_SPLIT_TAGS = /^(P|LI|BLOCKQUOTE|PRE|TD|DIV)$/;

/** Heights and safe cut positions (px from the top of `el`). */
function measure(el, pageHeight) {
  const box = el.getBoundingClientRect();
  const top = box.top;
  const breaks = [];
  const hardBreaks = [];
  el.querySelectorAll("[data-page-break]").forEach((n) => hardBreaks.push(n.getBoundingClientRect().top - top));
  el.querySelectorAll(BREAK_SELECTOR).forEach((n) => {
    const r = n.getBoundingClientRect();
    breaks.push(r.top - top, r.bottom - top);
    // A long paragraph can also be cut between two of its lines.
    if (r.height > pageHeight * 0.25 && LINE_SPLIT_TAGS.test(n.tagName)) {
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const line of range.getClientRects()) breaks.push(line.bottom - top);
      range.detach?.();
    }
  });
  return { totalHeight: Math.ceil(box.height), breaks, hardBreaks };
}

async function settle(root) {
  const images = Array.from(root.querySelectorAll("img"));
  await Promise.all(images.map((img) => (img.complete ? null : new Promise((resolve) => {
    const done = () => resolve();
    img.addEventListener("load", done, { once: true });
    img.addEventListener("error", done, { once: true });
    setTimeout(done, 10000);
  }))));
  try { await document.fonts?.ready; } catch { /* fonts API missing */ }
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

/** Adds the pages of one rendered section (document body or certificate) to the PDF. Returns the pages added. */
async function addSection(pdf, html2canvas, el, geo, isFirst) {
  const { totalHeight, breaks, hardBreaks } = measure(el, geo.contentHeightPx);
  const pages = planPdfPages({ totalHeight, pageHeight: geo.contentHeightPx, breaks, hardBreaks });
  let added = 0;
  for (const chunk of chunkPages(pages, { width: geo.sheetWidthPx, scale: SCALE })) {
    const from = pages[chunk[0]].start;
    const to = pages[chunk[chunk.length - 1]].end;
    const canvas = await html2canvas(el, {
      y: from,
      height: Math.ceil(to - from),
      scale: SCALE,
      useCORS: true,
      backgroundColor: "#ffffff",
      logging: false,
      imageTimeout: 15000,
    });
    const k = canvas.height / Math.max(1, to - from);
    for (const idx of chunk) {
      const p = pages[idx];
      const sy = Math.max(0, Math.round((p.start - from) * k));
      const sh = Math.max(1, Math.min(canvas.height - sy, Math.round((p.end - p.start) * k)));
      const slice = document.createElement("canvas");
      slice.width = canvas.width;
      slice.height = sh;
      const ctx = slice.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, slice.width, slice.height);
      ctx.drawImage(canvas, 0, sy, canvas.width, sh, 0, 0, canvas.width, sh);
      if (!(isFirst && added === 0)) pdf.addPage(geo.format, "portrait");
      pdf.addImage(slice.toDataURL("image/jpeg", 0.92), "JPEG", 0, geo.marginYmm, geo.pageWidthMm, (sh / k) * geo.mmPerPx, undefined, "FAST");
      slice.width = 0;
      added += 1;
    }
    canvas.width = 0;
  }
  return added;
}

/**
 * Builds the PDF of `doc` ({ id?, name, blocks, roles, recipients?, final_hash?, ... }).
 * options: values {fieldId: value}, events (DocumentEvent[]), recipients, currency, format "a4" | "letter",
 * download (default true). Resolves with the PDF Blob.
 */
export async function exportDocumentPdf(doc, { values = {}, events = [], recipients, currency, format = "a4", download = true } = {}) {
  const [{ jsPDF }, h2c] = await Promise.all([import("jspdf"), import("html2canvas")]);
  const html2canvas = h2c.default || h2c;
  const geo = pdfGeometry(format);
  const people = recipients || doc?.recipients || [];
  const fullDoc = { ...doc, recipients: people };

  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  Object.assign(host.style, {
    position: "absolute", left: "-10000px", top: "0", width: `${geo.sheetWidthPx}px`, background: "#ffffff", pointerEvents: "none",
  });
  const docHost = document.createElement("div");
  const certHost = document.createElement("div");
  certHost.style.marginTop = "0";
  host.append(docHost, certHost);
  document.body.appendChild(host);
  const root = createRoot(docHost);

  try {
    flushSync(() => {
      root.render(createElement(DocumentView, { doc: fullDoc, mode: "final", values, currency, forPrint: true }));
    });
    certHost.innerHTML = certificateHtml(certificateModel(fullDoc, { events, recipients: people }), { width: geo.sheetWidthPx });
    await settle(host);

    const pdf = new jsPDF({ unit: "mm", format: geo.format, orientation: "portrait", compress: true });
    pdf.setProperties({ title: String(doc?.name || tr("documents:render.model.fileName", {}, "Document")), subject: tr("documents:render.signedDoc", {}, "Signed document"), creator: BRAND.name });
    const sheet = docHost.firstElementChild;
    const added = sheet ? await addSection(pdf, html2canvas, sheet, geo, true) : 0;
    const cert = certHost.firstElementChild;
    if (cert) await addSection(pdf, html2canvas, cert, geo, added === 0);

    const total = pdf.getNumberOfPages();
    const id = String(doc?.id || "").replace(/[^\x20-\x7e]/g, "");
    for (let i = 1; i <= total; i += 1) {
      pdf.setPage(i);
      pdf.setFontSize(8);
      pdf.setTextColor(140);
      if (id) pdf.text(`Document ID ${id}`, 12, geo.pageHeightMm - 6);
      pdf.text(`Page ${i} of ${total}`, geo.pageWidthMm - 12, geo.pageHeightMm - 6, { align: "right" });
    }

    if (download) pdf.save(pdfFileName(doc?.name));
    return pdf.output("blob");
  } finally {
    root.unmount();
    host.remove();
  }
}

export default exportDocumentPdf;
