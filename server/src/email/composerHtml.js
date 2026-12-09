/**
 * HTML a person writes in the Conversations email composer (rich-text toolbar: bold, italic, underline, lists,
 * alignment, font size, colour, links, images). Never trusted: it is rewritten by the same allow-list tokenizer as the
 * credential emails (src/admin/vendor/safeEmailHtml.cjs: only listed tags / attributes, http(s) / mailto / tel links,
 * script / style / iframe / svg dropped with their content), and inline styles keep only plain text formatting
 * properties with values that cannot load anything (no url(), expression(), @import, javascript:).
 */
import { createRequire } from "node:module";
import { htmlToText } from "./render.js";

const require = createRequire(import.meta.url);
const { sanitizeEmailHtml } = require("../admin/vendor/safeEmailHtml.cjs");

export const MAX_COMPOSER_HTML = 500000;

const STYLE_PROPS = new Set([
  "color", "background-color", "font-size", "font-weight", "font-style", "font-family", "text-decoration",
  "text-align", "line-height", "margin", "margin-left", "margin-right", "margin-top", "margin-bottom",
  "padding", "padding-left", "padding-right", "padding-top", "padding-bottom", "width", "max-width", "height",
  "border", "border-radius", "display", "vertical-align", "list-style-type",
]);
const UNSAFE_VALUE = /url\s*\(|expression\s*\(|javascript:|vbscript:|@import|behavior\s*:|-moz-binding|[\<>{}]/i;

/** Character references decoded (a mail client decodes them before reading the CSS: "&#117;rl(" is "url("). */
function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&amp;/gi, "&");
}

/** Only listed properties with harmless values; everything else is dropped. "" when nothing is left. */
export function cleanStyle(style) {
  const out = [];
  const css = decodeEntities(style || "").replace(/\/\*[\s\S]*?\*\//g, "");
  if (/&[a-z#]/i.test(css)) return ""; // still encoded after one pass: not something a toolbar writes
  for (const decl of css.split(";")) {
    const at = decl.indexOf(":");
    if (at < 1) continue;
    const prop = decl.slice(0, at).trim().toLowerCase();
    const value = decl.slice(at + 1).trim().replace(/\s*!important\s*$/i, "");
    if (!STYLE_PROPS.has(prop) || !value || value.length > 200 || UNSAFE_VALUE.test(value)) continue;
    out.push(`${prop}: ${value}`);
  }
  return out.join("; ");
}

/** The composer's HTML, safe to mail. */
export function cleanComposerHtml(html) {
  return sanitizeEmailHtml(String(html || "").slice(0, MAX_COMPOSER_HTML), {
    attr: (tag, name, value) => {
      if (name === "style") return cleanStyle(value) || null;
      if (name === "class" || name === "id") return null; // no hooks for a mail client's own CSS
      if (tag === "a" && name === "target") return "_blank";
      return value;
    },
  });
}

/** The plain-text alternative of the composer's HTML (what text-only mail clients and the inbox preview show). */
export const composerPlainText = (html) => htmlToText(html);
