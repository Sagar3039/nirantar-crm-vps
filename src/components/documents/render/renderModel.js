/**
 * Documents renderer: pure helpers shared by DocumentView, SignaturePad, exportPdf and the public signing page
 * (src/pages/public/SignDocument.jsx). No React, DOM or Firebase imports, so node tests can use every function here.
 *
 *   sanitizeHtml / safeUrl            allowlist sanitizer for rich-text blocks (no scripts, handlers, javascript: URLs)
 *   readValue / normalizeSignature    the shapes a field value can arrive in (local, server image URL, field_values entry)
 *   requiredProgress / validateValues what the signer still has to do, and whether what they typed is acceptable
 *   buildSignPayload                  body of POST /sign for the current signer
 *   planPdfPages / chunkPages         where the PDF pages start and end (page breaks, no cuts through lines)
 *   certificateModel / certificateHtml "Certificate of completion" page
 *   documentsApiBase / signingState   the public documentsPublic endpoint and what the signing page should show
 */
import { fieldsForRole, pricingTotals } from "../documentModel.js";
import { tr } from "../editor/docText.js";

/* ------------------------------------------------------------------------------------------------ html */

const ALLOWED_TAGS = new Set([
  "p", "br", "strong", "b", "em", "i", "u", "s", "strike", "del", "ins", "sub", "sup", "span", "div", "small", "mark",
  "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "code", "a", "img", "hr",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "colgroup", "col",
]);
const VOID_TAGS = new Set(["br", "hr", "img", "col"]);
/** Dropped together with everything inside them. */
const DROP_WITH_CONTENT = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "noscript", "noembed", "noframes",
  "template", "textarea", "select", "option", "title", "head", "svg", "math", "xmp", "plaintext", "audio", "video", "canvas",
]);
const GLOBAL_ATTRS = new Set(["class", "style", "title", "dir"]);
const TAG_ATTRS = {
  a: new Set(["href", "target", "rel"]),
  img: new Set(["src", "alt", "width", "height"]),
  td: new Set(["colspan", "rowspan"]),
  th: new Set(["colspan", "rowspan", "scope"]),
  ol: new Set(["start"]),
  li: new Set(["data-list"]),
  col: new Set(["span"]),
};
const STYLE_PROPS = new Set([
  "color", "background-color", "text-align", "font-weight", "font-style", "text-decoration", "text-decoration-line",
  "font-size", "line-height", "padding-left", "margin-left",
]);

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", colon: ":", tab: "\t", newline: "\n",
  lpar: "(", rpar: ")", sol: "/", bsol: "\\", period: ".", comma: ",", semi: ";", equals: "=", excl: "!",
};

/** Decodes numeric and the common named character references (enough to see through "&#106;avascript:"). */
export function decodeEntities(input) {
  return String(input ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, ref) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
      try { return String.fromCodePoint(code); } catch { return ""; }
    }
    const named = NAMED_ENTITIES[ref.toLowerCase()];
    return named !== undefined ? named : m;
  });
}

export function escapeHtml(input) {
  return String(input ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SAFE_IMAGE_DATA = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;

/**
 * A URL that is safe to put in href/src, or "" when it is not.
 * Links: http, https, mailto, tel, relative and #anchors. Images: http, https, relative, data:image (raster only, no SVG).
 */
export function safeUrl(raw, { image = false } = {}) {
  const value = decodeEntities(raw).trim();
  if (!value) return "";
  // Browsers drop control characters and whitespace inside a scheme ("java\tscript:"), so look at it that way too.
  const probe = value.replace(/[\u0000- \u007f-\u009f]+/g, "").toLowerCase();
  const scheme = probe.match(/^([a-z][a-z0-9+.-]*):/);
  if (!scheme) return probe.startsWith("\\") ? "" : value;
  const s = scheme[1];
  if (s === "http" || s === "https") return value;
  if (!image && (s === "mailto" || s === "tel")) return value;
  if (image && s === "data" && SAFE_IMAGE_DATA.test(value)) return value.replace(/\s+/g, "");
  if (image && s === "blob") return value;
  return "";
}

function sanitizeStyle(style) {
  const out = [];
  for (const decl of String(style).split(";")) {
    const idx = decl.indexOf(":");
    if (idx < 0) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (!STYLE_PROPS.has(prop) || !val) continue;
    if (!/^[#(),.%\w\s-]+$/.test(val) || /url|expression|javascript|var\s*\(|@import/i.test(val)) continue;
    out.push(`${prop}: ${val}`);
  }
  return out.join("; ");
}

function cleanAttr(tag, name, rawValue) {
  const value = decodeEntities(rawValue ?? "");
  switch (name) {
    case "href": return safeUrl(value) || null;
    case "src": return safeUrl(value, { image: true }) || null;
    case "class": {
      // Only the editor's own classes (ql-align-center, ql-indent-1, ...): app classes could restyle the page.
      const tokens = value.split(/\s+/).filter((t) => /^ql-[a-z0-9-]+$/i.test(t));
      return tokens.length ? tokens.join(" ") : null;
    }
    case "style": return sanitizeStyle(value) || null;
    case "target": return value === "_blank" ? "_blank" : null;
    case "rel": return null; // set by us for target=_blank
    case "dir": return /^(ltr|rtl|auto)$/i.test(value) ? value.toLowerCase() : null;
    case "width":
    case "height": return /^\d{1,4}%?$/.test(value.trim()) ? value.trim() : null;
    case "colspan":
    case "rowspan":
    case "span":
    case "start": {
      const n = parseInt(value, 10);
      return Number.isFinite(n) && n >= 0 && n <= 1000 ? String(n) : null;
    }
    case "scope": return /^(row|col|rowgroup|colgroup)$/i.test(value) ? value.toLowerCase() : null;
    case "data-list": return /^[a-z]+$/i.test(value) ? value : null;
    default: return value; // alt, title
  }
}

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y;
const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/**
 * Allowlist HTML sanitizer for rich-text blocks. Anything it does not recognise as an allowed tag is escaped as
 * text, scripts / styles / frames are removed with their content, attributes are filtered per tag, URLs are
 * checked, and the output is always balanced (an unclosed tag can't swallow the rest of the page).
 */
export function sanitizeHtml(input) {
  const html = String(input ?? "");
  let out = "";
  const stack = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { out += html.slice(i).replace(/>/g, "&gt;"); break; }
    if (lt > i) out += html.slice(i, lt).replace(/>/g, "&gt;");
    i = lt;
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[i + 1] === "!" || html[i + 1] === "?") {
      const end = html.indexOf(">", i);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    TAG_RE.lastIndex = i;
    const m = TAG_RE.exec(html);
    if (!m) { out += "&lt;"; i += 1; continue; }
    i = TAG_RE.lastIndex;
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) {
      // Browsers ignore "/>" on <script/> & co (the content still runs), so only foreign svg/math can self-close.
      if (!closing && !(m[4] && (tag === "svg" || tag === "math"))) {
        const close = new RegExp(`</${tag}\\s*>`, "ig");
        close.lastIndex = i;
        const found = close.exec(html);
        i = found ? close.lastIndex : html.length;
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) continue;
    if (closing) {
      const at = stack.lastIndexOf(tag);
      if (at < 0) continue;
      while (stack.length > at) out += `</${stack.pop()}>`;
      continue;
    }
    const allowed = TAG_ATTRS[tag];
    const attrs = [];
    let blank = false;
    ATTR_RE.lastIndex = 0;
    let a;
    const seen = new Set();
    while ((a = ATTR_RE.exec(m[3] || ""))) {
      const name = a[1].toLowerCase();
      if (seen.has(name) || !(GLOBAL_ATTRS.has(name) || allowed?.has(name))) continue;
      seen.add(name);
      const value = cleanAttr(tag, name, a[2] ?? a[3] ?? a[4] ?? "");
      if (value === null) continue;
      if (name === "target") blank = true;
      attrs.push(` ${name}="${escapeHtml(value)}"`);
    }
    if (tag === "a" && blank) attrs.push(' rel="noopener noreferrer"');
    out += `<${tag}${attrs.join("")}>`;
    if (!VOID_TAGS.has(tag)) stack.push(tag);
  }
  while (stack.length) out += `</${stack.pop()}>`;
  return out;
}

/* ------------------------------------------------------------------------------------------------ values */

const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * A field value as { value, recipientId, at }. Accepts the plain value the signer typed and the server's
 * field_values entry ({ value, recipient_id, at }).
 */
export function readValue(raw) {
  if (isPlainObject(raw) && Object.prototype.hasOwnProperty.call(raw, "value") && !("type" in raw)) {
    return { value: raw.value, recipientId: raw.recipient_id || null, at: raw.at || null };
  }
  return { value: raw, recipientId: null, at: null };
}

/** A signature/initials value ready to show: { kind: "image", src } | { kind: "text", text, font } | null. */
export function normalizeSignature(raw) {
  const v = readValue(raw).value;
  if (!v) return null;
  if (typeof v === "string") {
    const src = safeUrl(v, { image: true });
    return src ? { kind: "image", src } : null;
  }
  if (!isPlainObject(v)) return null;
  const data = v.data || v.url || v.image_url || v.src;
  if (data) {
    const src = safeUrl(data, { image: true });
    if (src) return { kind: "image", src, text: v.text || "", font: v.font || "" };
  }
  const text = String(v.text || "").trim();
  return text ? { kind: "text", text: text.slice(0, 120), font: v.font || "" } : null;
}

const SIGNATURE_KINDS = new Set(["signature", "initials"]);
/** Fields filled in for the signer (they never type into them). */
export const AUTO_FIELD_KINDS = new Set(["date_signed"]);

export function isFieldFilled(field, raw) {
  const value = readValue(raw).value;
  if (SIGNATURE_KINDS.has(field?.kind)) return !!normalizeSignature(value);
  if (field?.kind === "checkbox") return value === true || value === "true";
  return String(value ?? "").trim() !== "";
}

/** Required fields for one role that the signer fills: { total, done, remaining: fieldId[], nextFieldId }. */
export function requiredProgress(blocks, roleId, values = {}) {
  const fields = roleId ? fieldsForRole(blocks, roleId).filter((f) => f.required && !AUTO_FIELD_KINDS.has(f.kind)) : [];
  const remaining = fields.filter((f) => !isFieldFilled(f, values?.[f.id])).map((f) => f.id);
  return { total: fields.length, done: fields.length - remaining.length, remaining, nextFieldId: remaining[0] || null };
}

/** The next unfinished required field after `afterId` (wraps around), or null when everything is done. */
export function nextFieldAfter(blocks, roleId, values, afterId) {
  const { remaining } = requiredProgress(blocks, roleId, values);
  if (!remaining.length) return null;
  const order = fieldsForRole(blocks, roleId).map((f) => f.id);
  const from = afterId ? order.indexOf(afterId) : -1;
  return remaining.find((id) => order.indexOf(id) > from) || remaining[0];
}

export const MAX_TEXT_LENGTH = 500; // same limit as the server (functions/src/documents/model.js validateSubmission)
export const MAX_SIGNATURE_BYTES = 150 * 1024;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(value) {
  const m = ISO_DATE.exec(String(value || ""));
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]);
}

/** Size in bytes of the payload of a base64 data URL (what the server will store). */
export function dataUrlBytes(dataUrl) {
  const s = String(dataUrl || "");
  const comma = s.indexOf(",");
  if (comma < 0) return s.length;
  const b64 = s.slice(comma + 1).replace(/\s+/g, "");
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}

/** "" when the value is acceptable for the field, otherwise a short message for the signer. */
export function validateFieldValue(field, raw) {
  const value = readValue(raw).value;
  const filled = isFieldFilled(field, value);
  if (!filled) {
    if (!field?.required) return "";
    if (field.kind === "checkbox") return tr("documents:render.model.v.tick", {}, "Tick this box to continue.");
    if (SIGNATURE_KINDS.has(field.kind)) return field.kind === "initials" ? tr("documents:render.model.v.initials", {}, "Add your initials.") : tr("documents:render.model.v.signature", {}, "Add your signature.");
    return tr("documents:render.model.v.required", {}, "This field is required.");
  }
  switch (field.kind) {
    case "text":
      return String(value).length > MAX_TEXT_LENGTH ? tr("documents:render.model.v.tooLong", { n: MAX_TEXT_LENGTH }, "Keep this under {{n}} characters.") : "";
    case "date":
    case "date_signed":
      return isIsoDate(value) ? "" : tr("documents:render.model.v.date", {}, "Enter a valid date.");
    case "checkbox":
      return "";
    case "signature":
    case "initials": {
      if (isPlainObject(value) && value.type === "draw") {
        if (!/^data:image\/png;base64,/i.test(String(value.data || ""))) return tr("documents:render.model.v.redraw", {}, "Draw your signature again.");
        if (dataUrlBytes(value.data) > MAX_SIGNATURE_BYTES) return tr("documents:render.model.v.tooLarge", {}, "That drawing is too large. Clear it and try again.");
      }
      if (isPlainObject(value) && value.type === "type" && String(value.text || "").trim().length > 100) return tr("documents:render.model.v.typedLong", {}, "Keep the typed name under 100 characters.");
      return "";
    }
    default:
      return "";
  }
}

/** { fieldId: message } for every field with a problem. */
export function validateValues(fields, values = {}) {
  const errors = {};
  for (const f of fields || []) {
    const msg = validateFieldValue(f, values?.[f.id]);
    if (msg) errors[f.id] = msg;
  }
  return errors;
}

/** Signature as sent to the server: { type, data? , text?, font? } (nothing else). */
function signaturePayload(value) {
  if (!isPlainObject(value)) return null;
  const out = { type: value.type === "type" ? "type" : "draw" };
  if (value.data) out.data = String(value.data);
  if (value.type === "type") {
    out.text = String(value.text || "").trim().slice(0, 100);
    if (value.font) out.font = String(value.font);
  }
  return out.data || out.text ? out : null;
}

/**
 * Body of POST /sign (without t / consent) for the signer's role. Signature and initials go once in `signature` /
 * `initials` (the server applies them to every field of that kind for this recipient); everything else in `values`,
 * including optional pricing-item choices (keys from pricingKey()).
 */
export function buildSignPayload(blocks, roleId, values = {}) {
  const payload = { values: {} };
  for (const f of fieldsForRole(blocks, roleId)) {
    const v = readValue(values?.[f.id]).value;
    if (SIGNATURE_KINDS.has(f.kind)) {
      const key = f.kind === "initials" ? "initials" : "signature";
      if (!payload[key]) {
        const sig = signaturePayload(v);
        if (sig) payload[key] = sig;
      }
      continue;
    }
    if (v === undefined || v === null || v === "") continue;
    payload.values[f.id] = f.kind === "checkbox" ? v === true || v === "true" : typeof v === "string" ? v.slice(0, MAX_TEXT_LENGTH) : v;
  }
  for (const [k, v] of Object.entries(values || {})) {
    if (k.startsWith("pricing:") && typeof v === "boolean") payload.values[k] = v;
  }
  return payload;
}

/* ------------------------------------------------------------------------------------------------ pricing */

/** Value key of an optional pricing item the signer can switch on or off. */
export function pricingKey(blockId, itemId) {
  return `pricing:${blockId}:${itemId}`;
}

/** The pricing block with each optional item's `selected` taken from the signer's choice when there is one. */
export function effectivePricing(block, values = {}) {
  const items = (block?.items || []).map((item) => {
    if (!item.optional) return item;
    const choice = readValue(values?.[pricingKey(block.id, item.id)]).value;
    return { ...item, selected: typeof choice === "boolean" ? choice : !!item.selected };
  });
  return { ...block, items, totals: pricingTotals({ ...block, items }) };
}

export function formatMoney(amount, currency = "USD") {
  const n = Number(amount) || 0;
  const code = String(currency || "USD").toUpperCase();
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: code, currencyDisplay: "narrowSymbol" }).format(n);
  } catch {
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency: code }).format(n);
    } catch {
      return `${code} ${n.toFixed(2)}`;
    }
  }
}

/* ------------------------------------------------------------------------------------------------ dates */

/** Date from a Firestore Timestamp ({seconds} / {_seconds} / toDate()), millis, ISO string or "YYYY-MM-DD". */
export function toDate(v) {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v?.toDate === "function") { try { return toDate(v.toDate()); } catch { return null; } }
  if (isPlainObject(v)) {
    const s = v.seconds ?? v._seconds;
    return typeof s === "number" ? new Date(s * 1000) : null;
  }
  if (typeof v === "number") return new Date(v);
  const str = String(v);
  const m = ISO_DATE.exec(str);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Today in the signer's own timezone as YYYY-MM-DD. */
export function todayIso(now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export function formatDate(v) {
  const d = toDate(v);
  return d ? d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";
}

export function formatDateTime(v) {
  const d = toDate(v);
  if (!d) return "";
  try {
    return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  } catch {
    return d.toISOString();
  }
}

/* ------------------------------------------------------------------------------------------------ signatures */

/** Script-looking font stacks (system fonts only, no downloads). The id is what the server stores as `font`. */
export const SIGNATURE_FONTS = [
  { id: "flowing", get label() { return tr("documents:render.model.font.flowing", {}, "Flowing"); }, stack: '"Segoe Script", "Snell Roundhand", "Apple Chancery", "Brush Script MT", cursive' },
  { id: "brush", get label() { return tr("documents:render.model.font.brush", {}, "Brush"); }, stack: '"Brush Script MT", "Brush Script Std", "Lucida Handwriting", "URW Chancery L", cursive' },
  { id: "casual", get label() { return tr("documents:render.model.font.casual", {}, "Casual"); }, stack: '"Segoe Print", "Bradley Hand", "Noteworthy", "Comic Sans MS", cursive' },
];

export function fontStack(id) {
  return (SIGNATURE_FONTS.find((f) => f.id === id) || SIGNATURE_FONTS[0]).stack;
}

export function initialsOf(name) {
  return String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase())
    .slice(0, 3)
    .join("");
}

/** Bounding box of drawn strokes ({ points: [{x, y}] }[]), padded; null when nothing was drawn. */
export function strokeBounds(strokes, pad = 0) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of strokes || []) {
    for (const p of s.points || []) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX - pad, y: minY - pad, width: maxX - minX + pad * 2, height: maxY - minY + pad * 2 };
}

/** Scale that fits width x height inside maxWidth x maxHeight without enlarging past `maxScale`. */
export function fitScale(width, height, maxWidth, maxHeight, maxScale = 2) {
  if (!(width > 0) || !(height > 0)) return 1;
  return Math.min(maxScale, maxWidth / width, maxHeight / height);
}

/* ------------------------------------------------------------------------------------------------ pdf */

const PAGE_FORMATS = {
  a4: { widthMm: 210, heightMm: 297, sheetWidthPx: 794 },
  letter: { widthMm: 215.9, heightMm: 279.4, sheetWidthPx: 816 },
};

/** Page geometry: the sheet is rendered sheetWidthPx wide and mapped onto the full page width. */
export function pdfGeometry(format = "a4", marginYmm = 14) {
  const f = PAGE_FORMATS[format] || PAGE_FORMATS.a4;
  const mmPerPx = f.widthMm / f.sheetWidthPx;
  return {
    format: PAGE_FORMATS[format] ? format : "a4",
    pageWidthMm: f.widthMm,
    pageHeightMm: f.heightMm,
    marginYmm,
    sheetWidthPx: f.sheetWidthPx,
    mmPerPx,
    contentHeightPx: Math.floor((f.heightMm - marginYmm * 2) / mmPerPx),
  };
}

/**
 * Splits a rendered sheet `totalHeight` px tall into pages of at most `pageHeight` px: [{ start, end }].
 * hardBreaks (page-break blocks) always end a page; otherwise a page ends at the lowest safe break (bottom of a
 * line, paragraph, row, block) that still fills at least `minFill` of the page, and only cuts mid-content when a
 * single piece is taller than that. Never produces empty pages.
 */
export function planPdfPages({ totalHeight, pageHeight, breaks = [], hardBreaks = [], minFill = 0.4 }) {
  const H = Math.max(0, Number(totalHeight) || 0);
  if (H < 1) return [];
  const P = Number(pageHeight) > 0 ? Number(pageHeight) : H;
  const norm = (list) => Array.from(new Set((list || []).map((y) => Math.round(Number(y) * 10) / 10)))
    .filter((y) => Number.isFinite(y) && y > 0 && y < H)
    .sort((a, b) => a - b);
  const hard = norm(hardBreaks);
  const soft = norm(breaks);
  const pages = [];
  let start = 0;
  while (start < H - 0.5 && pages.length < 1000) {
    const limit = start + P;
    const hb = hard.find((y) => y > start + 0.5 && y <= limit + 0.5);
    let end;
    if (hb !== undefined) end = hb;
    else if (limit >= H) end = H;
    else {
      let best = -1;
      for (const y of soft) {
        if (y > limit) break;
        if (y > start + P * minFill) best = y;
      }
      end = best > 0 ? best : limit;
    }
    pages.push({ start, end });
    start = end;
  }
  return pages;
}

/**
 * Groups consecutive pages so each html2canvas capture stays under the browser's canvas limits
 * (iOS Safari: ~16.7M pixels; most browsers: 32767 px per side). Returns arrays of page indexes.
 */
export function chunkPages(pages, { width, scale = 2, maxArea = 16_000_000, maxSide = 16_000 } = {}) {
  const chunks = [];
  let current = [];
  let height = 0;
  const w = (Number(width) || 1) * scale;
  pages.forEach((p, idx) => {
    const h = (p.end - p.start) * scale;
    if (current.length && ((height + h) * w > maxArea || height + h > maxSide)) {
      chunks.push(current);
      current = [];
      height = 0;
    }
    current.push(idx);
    height += h;
  });
  if (current.length) chunks.push(current);
  return chunks;
}

/** Safe download name from the document name. */
export function pdfFileName(name) {
  const base = String(name || "")
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 120)
    .trim();
  return `${base || tr("documents:render.model.fileName", {}, "Document")}.pdf`;
}

/** "ja***@example.com" (first character, stars, last character when long enough, then the domain). */
export function maskEmail(email) {
  const s = String(email || "").trim();
  const at = s.lastIndexOf("@");
  if (at < 1) return s ? "***" : "";
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  const shown = local.length > 3 ? `${local[0]}***${local[local.length - 1]}` : `${local[0]}***`;
  return `${shown}@${domain}`;
}

const EVENT_TEXT = {
  created: () => tr("documents:render.model.ev.created", {}, "Document created"),
  sent: () => tr("documents:render.model.ev.sent", {}, "Sent"),
  viewed: () => tr("documents:render.model.ev.viewed", {}, "Viewed"),
  signed: () => tr("documents:render.model.ev.signed", {}, "Signed"),
  declined: () => tr("documents:render.model.ev.declined", {}, "Declined"),
  completed: () => tr("documents:render.model.ev.completed", {}, "Completed by all parties"),
  voided: () => tr("documents:render.model.ev.voided", {}, "Voided"),
  expired: () => tr("documents:render.model.ev.expired", {}, "Expired"),
  reminder: () => tr("documents:render.model.ev.reminder", {}, "Reminder sent"),
  resent: () => tr("documents:render.model.ev.resent", {}, "Sent again"),
  downloaded: () => tr("documents:render.model.ev.downloaded", {}, "Downloaded"),
  paid: () => tr("documents:render.model.ev.paid", {}, "Payment received"),
};

/** Plain data for the "Certificate of completion" page. */
export function certificateModel(doc, { events = [], recipients } = {}) {
  const people = recipients || doc?.recipients || [];
  const roles = doc?.roles || [];
  const byId = new Map(people.map((r) => [r.id, r]));
  const list = (Array.isArray(events) ? events : []).slice().sort((a, b) => (toDate(a?.at)?.getTime() || 0) - (toDate(b?.at)?.getTime() || 0));
  const signedEvent = (rid) => list.filter((e) => e?.type === "signed" && e.recipient_id === rid).pop();
  const completedAt = doc?.completed_at || list.filter((e) => e?.type === "completed").pop()?.at;
  return {
    title: tr("documents:render.model.cert.title", {}, "Certificate of completion"),
    document: {
      name: String(doc?.name || tr("documents:render.model.cert.untitled", {}, "Untitled document")),
      id: String(doc?.id || ""),
      hash: String(doc?.final_hash || ""),
      status: String(doc?.status || ""),
      sentAt: formatDateTime(doc?.sent_at),
      completedAt: formatDateTime(completedAt),
    },
    signers: people.map((r) => {
      const ev = signedEvent(r.id);
      return {
        name: String(r.name || tr("documents:render.model.cert.signer", {}, "Signer")),
        email: maskEmail(r.email),
        role: roles.find((x) => x.id === r.role_id)?.label || "",
        status: String(r.status || ""),
        signedAt: formatDateTime(r.signed_at || ev?.at),
        ip: String(r.ip || r.signed_ip || ev?.ip || ""),
      };
    }),
    events: list.map((e) => {
      const who = e?.recipient_id ? byId.get(e.recipient_id)?.name : "";
      const base = EVENT_TEXT[e?.type]?.() || String(e?.type || tr("documents:render.model.cert.event", {}, "Event"));
      return {
        at: formatDateTime(e?.at),
        label: who ? `${base} (${who})` : base,
        ip: String(e?.ip || ""),
      };
    }),
  };
}

/** The certificate as a self-contained, escaped HTML string (inline styles, for the PDF capture). */
export function certificateHtml(model, { width = 794 } = {}) {
  const e = escapeHtml;
  const cell = "padding:6px 8px;border-bottom:1px solid #e5e7eb;vertical-align:top;text-align:left;";
  const head = `${cell}font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;font-weight:600;`;
  const row = (label, value) => value
    ? `<tr data-pdf-row><th style="${cell}width:150px;color:#6b7280;font-weight:500;">${e(label)}</th><td style="${cell}word-break:break-all;">${e(value)}</td></tr>`
    : "";
  const signers = model.signers.map((s) => `<tr data-pdf-row>
      <td style="${cell}"><div style="font-weight:600;color:#111827;">${e(s.name)}</div><div style="color:#6b7280;">${e(s.email)}</div>${s.role ? `<div style="color:#6b7280;">${e(s.role)}</div>` : ""}</td>
      <td style="${cell}">${e(s.signedAt || (s.status === "declined" ? tr("documents:render.model.ev.declined", {}, "Declined") : tr("documents:render.model.cert.notSigned", {}, "Not signed")))}</td>
      <td style="${cell}">${e(s.ip || "-")}</td></tr>`).join("");
  const events = model.events.map((ev) => `<tr data-pdf-row>
      <td style="${cell}white-space:nowrap;">${e(ev.at)}</td><td style="${cell}">${e(ev.label)}</td><td style="${cell}">${e(ev.ip || "-")}</td></tr>`).join("");
  return `<div data-certificate style="width:${Number(width) || 794}px;box-sizing:border-box;padding:0 56px;background:#fff;color:#1f2937;font:13px/1.5 ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;">
  <h1 data-pdf-row style="margin:0 0 4px;font-size:22px;font-weight:700;color:#111827;">${e(model.title)}</h1>
  <p data-pdf-row style="margin:0 0 20px;color:#6b7280;">${e(tr("documents:render.model.cert.intro", {}, "Electronic signature record for this document."))}</p>
  <table style="width:100%;border-collapse:collapse;margin-bottom:24px;">
    ${row(tr("documents:render.model.cert.document", {}, "Document"), model.document.name)}${row(tr("documents:render.model.cert.documentId", {}, "Document ID"), model.document.id)}${row(tr("documents:render.model.cert.sent", {}, "Sent"), model.document.sentAt)}${row(tr("documents:render.model.cert.completed", {}, "Completed"), model.document.completedAt)}${row(tr("documents:render.model.cert.hash", {}, "Fingerprint (SHA-256)"), model.document.hash)}
  </table>
  <h2 data-pdf-row style="margin:0 0 8px;font-size:15px;font-weight:600;color:#111827;">${e(tr("documents:render.model.cert.signers", {}, "Signers"))}</h2>
  <table style="width:100%;border-collapse:collapse;margin-bottom:24px;">
    <tr data-pdf-row><th style="${head}">${e(tr("documents:render.model.cert.signer", {}, "Signer"))}</th><th style="${head}">${e(tr("documents:render.model.cert.signed", {}, "Signed"))}</th><th style="${head}">${e(tr("documents:render.model.cert.ip", {}, "IP address"))}</th></tr>
    ${signers || `<tr data-pdf-row><td style="${cell}" colspan="3">${e(tr("documents:render.model.cert.noSigners", {}, "No signers."))}</td></tr>`}
  </table>
  ${events ? `<h2 data-pdf-row style="margin:0 0 8px;font-size:15px;font-weight:600;color:#111827;">${e(tr("documents:render.model.cert.history", {}, "History"))}</h2>
  <table style="width:100%;border-collapse:collapse;">
    <tr data-pdf-row><th style="${head}">${e(tr("documents:render.model.cert.when", {}, "When"))}</th><th style="${head}">${e(tr("documents:render.model.cert.what", {}, "What"))}</th><th style="${head}">${e(tr("documents:render.model.cert.ip", {}, "IP address"))}</th></tr>
    ${events}
  </table>` : ""}
</div>`;
}

/* ------------------------------------------------------------------------------------------------ public api */

const viteEnv = () => (typeof import.meta !== "undefined" && import.meta.env) || {};

/**
 * Base URL of the public signing endpoint: the VPS API (server/src/documents, /v1/public/documents; Firebase-zero,
 * there is no documentsPublic function any more). VITE_DOCUMENTS_API_BASE overrides it; otherwise VITE_CRM_API_URL
 * ("/api" in production, the app's own host).
 */
export function documentsApiBase(env = viteEnv(), _hostname = "") {
  if (env.VITE_DOCUMENTS_API_BASE) return String(env.VITE_DOCUMENTS_API_BASE).replace(/\/+$/, "");
  return `${String(env.VITE_CRM_API_URL || "/api").replace(/\/+$/, "")}/v1/public/documents`;
}

/** Which screen a failed request leads to: "invalid" | "expired" | "voided" | "declined" | "network" | "error". */
export function errorState(err) {
  const code = String(err?.code || err?.reason || "").toLowerCase();
  if (["expired", "voided", "declined"].includes(code)) return code;
  if (code === "invalid" || code === "not_found") return "invalid";
  const status = Number(err?.status) || 0;
  if (!status) return "network";
  if (status === 410) return "expired";
  if ([400, 401, 403, 404].includes(status)) return "invalid";
  return "error";
}

/**
 * What the signing page shows for a GET /doc response:
 * "sign" | "waiting" | "signed" | "completed" | "declined" (someone declined) | "declined_by_me" | "voided" | "expired" | "unavailable".
 */
export function signingState(res, now = Date.now()) {
  const doc = res?.document || {};
  const me = res?.me || {};
  const reason = String(res?.reason || "").toLowerCase();
  const status = String(doc.status || "").toLowerCase();
  if (status === "voided" || reason === "voided") return "voided";
  if (status === "completed" || reason === "completed") return "completed";
  if (me.status === "declined") return "declined_by_me";
  if (status === "declined" || reason === "declined") return "declined";
  const expires = toDate(doc.expires_at);
  if (status === "expired" || reason === "expired" || (expires && expires.getTime() < now)) return "expired";
  if (me.status === "signed" || reason === "signed" || reason === "already_signed") return "signed";
  if (res?.canSign) return "sign";
  if (/wait|sequen|order|turn/.test(reason)) return "waiting";
  return reason ? "unavailable" : "waiting";
}

/** Other signers who have not signed yet (names), for "waiting for ..." copy. */
export function pendingSigners(res) {
  const myId = res?.me?.recipient_id;
  return (res?.recipients || [])
    .filter((r) => r.id !== myId && r.status !== "signed" && r.status !== "declined")
    .map((r) => r.name)
    .filter(Boolean);
}
