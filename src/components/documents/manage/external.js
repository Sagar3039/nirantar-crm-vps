/**
 * The one place the management screens reach into the other Documents builders' modules, so a renamed file is a
 * one-line fix here. Everything is lazy: the editor (rich text) and the renderer / PDF code (jspdf, html2canvas) only
 * download when a screen actually needs them.
 *
 *   DocumentEditor   src/components/documents/editor/DocumentEditor(.jsx)   default export
 *                    props { value: { name, kind, blocks, roles }, onChange, readOnly, accountId, currency, products?, mediaPicker? }
 *                    (products / mediaPicker are not passed: the editor loads products and opens Media Storage itself)
 *   DocumentView     src/components/documents/render/DocumentView(.jsx)     default (or named DocumentView) export
 *                    used here with props { doc, values } (mode "preview")
 *   exportDocumentPdf(doc, { values, events })  src/components/documents/render/exportPdf(.js)  downloads a PDF
 */
import { lazy } from "react";

export const DocumentEditor = lazy(() => import("../editor/DocumentEditor").then((m) => ({ default: m.default || m.DocumentEditor })));

export const DocumentView = lazy(() => import("../render/DocumentView").then((m) => ({ default: m.default || m.DocumentView })));

export const loadPdfExporter = () => import("../render/exportPdf").then((m) => {
  const fn = m.exportDocumentPdf || m.default;
  if (typeof fn !== "function") throw new Error("PDF export isn't available yet.");
  return fn;
});
