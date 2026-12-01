/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/lib/emailLayout.js on 2026-11-29.
 * Pure logic shared with the Firebase calendars, so both compute slots / tokens / messages identically.
 * Update by copying the file again; do not edit the logic here. */
/**
 * The one layout every notification and transactional email uses. Pure: no Firestore, no network.
 *
 *   renderEmail({ title, preheader, intro, blocks, button: { label, url, showUrl }, footer, brand: { name, logoUrl, color } })
 *     -> { html, text }
 *
 *   title      the heading
 *   preheader  what the inbox list shows after the subject (default: the first line of the intro)
 *   intro      a paragraph, or a list of paragraphs
 *   blocks     a list of: "a paragraph" or
 *                { type: "text", text, muted?, links? }             links: https:// addresses in the text become links
 *                { type: "rows", rows: [[label, value]] }            label / value pairs; a value that is a link is a link
 *                { type: "amounts", rows: [{ label, amount, note?, strong?, tone? }] }   an invoice's lines
 *                { type: "note", text, label? }                      a quoted block, line breaks kept
 *                { type: "list", items: [{ title, text?, url? }], more? }
 *                { type: "code", text }                              a one-time code in large type
 *                { type: "link", label, url }
 *   button     the one action (showUrl also prints the address, for links that must survive a broken button)
 *   after      a paragraph, or a list of paragraphs, under the button
 *   footer    small print under the card: a line, or a list of lines; a line may be { label, url }
 *   brand      whose email it is. Never the platform's name on a white-labelled email: pass the agency / workspace.
 *
 * Everything is plain text and is escaped here: callers never pass HTML. Links are http(s), mailto or tel; anything else
 * is left out. The plain-text part is built from the same values, so the two can't drift apart.
 *
 *   renderSpec(spec, { brand, origin }) -> { subject, html, text }
 *
 * The same layout from the sign-in emails' spec: { subject, heading, greeting, intro, body: { text }, rows, code, paras,
 * cta: { label, url } | { label, path }, after, footer }. A `path` is joined to `origin`. The code is never the preview line
 * or part of the subject (mail providers keep both in their event logs).
 */
const { BRAND } = require("../../lib/brand.cjs"); // VPS: product name
const DEFAULT_COLOR = "#4f46e5";
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const escapeHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** Text without control characters (tabs and line breaks stay). */
const clean = (v) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
const oneLine = (v) => clean(v).replace(/\s+/g, " ");
const listOf = (v) => (Array.isArray(v) ? v : [v]).map(clean).filter(Boolean);
const html = (v) => escapeHtml(clean(v)).replace(/\n/g, "<br>");

/** A subject line: one line, at most 200 characters. */
const subjectLine = (v) => oneLine(v).slice(0, 200);

/** An address that may be a link in an email, or "". */
function safeUrl(value) {
  const s = String(value ?? "").trim();
  return /^(https?:\/\/[^\s"'<>\\]+|mailto:[^\s"'<>\\]+|tel:[+\d()\s.-]+)$/i.test(s) ? s : "";
}

const imageUrl = (value) => (/^https:\/\/[^\s"'<>\\]+$/i.test(String(value ?? "").trim()) ? String(value).trim() : "");

/** A name a stranger typed, safe to show to other people: one line, no web addresses, at most `max` characters. */
function plainName(value, max = 80) {
  return oneLine(value)
    .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/gi, "")
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|in|co|info|biz|xyz|top|ru|cn|site|online|shop|link|club|app|dev|me)\b\S*/gi, "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** The brand color when white text on it can be read (WCAG 3:1 for the large button text), else the default. */
function buttonColor(value) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(value || "").trim());
  if (!m) return DEFAULT_COLOR;
  const channel = (i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
  return 1.05 / (luminance + 0.05) >= 3 ? `#${m[1].toLowerCase()}` : DEFAULT_COLOR;
}

/** Whose email it is, from a sub-account (and its agency): { name, logoUrl, color }. */
function brandOf(subAccount, agency = null) {
  const wl = agency?.company_settings?.white_label || {};
  return {
    name: oneLine(subAccount?.name || subAccount?.friendly_business_name || subAccount?.business_name || agency?.name || ""),
    logoUrl: imageUrl(subAccount?.logo_url || subAccount?.logo),
    color: wl.primary_color || "",
  };
}

/** The agency's brand, for emails about the agency's own service: { name, logoUrl, color }. */
function agencyBrand(agency) {
  const wl = agency?.company_settings?.white_label || {};
  return { name: oneLine(agency?.name), logoUrl: imageUrl(agency?.logo_url || wl.logo_url), color: wl.primary_color || "" };
}

/** The platform's own brand, for emails that come from the platform itself. */
const platformBrand = () => ({ name: String(process.env.BILLING_MERCHANT_NAME || "").trim() || BRAND.name }); // VPS: product name

const P = "margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151;";
const linkTag = (url, label) => `<a href="${escapeHtml(url)}" style="color:#4338ca;word-break:break-word;">${html(label)}</a>`;
const valueHtml = (v) => (safeUrl(v) ? linkTag(safeUrl(v), v) : html(v));
const filled = (rows) => (rows || []).filter((r) => Array.isArray(r) && clean(r[1]) !== "");

const HTTPS_IN_TEXT = /(https:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]])/g;
/** Text with its https:// addresses as links; everything else escaped, line breaks kept, spaces around links kept. */
const linkedHtml = (v) => clean(v).split(HTTPS_IN_TEXT)
  .map((part, i) => (i % 2 && safeUrl(part) ? linkTag(part, part) : escapeHtml(part).replace(/\n/g, "<br>")))
  .join("");

const BLOCKS = {
  text: {
    html: (b) => `<p style="${b.muted ? P.replace("15px", "13px").replace("#374151", "#6b7280") : P}">${b.links ? linkedHtml(b.text) : html(b.text)}</p>`,
    text: (b) => clean(b.text),
    empty: (b) => !clean(b.text),
  },
  rows: {
    html: (b) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;border-collapse:collapse;font-size:14px;line-height:1.5;">${filled(b.rows)
      .map(([k, v]) => `<tr><td style="padding:6px 14px 6px 0;color:#6b7280;vertical-align:top;white-space:nowrap;">${html(k)}</td><td style="padding:6px 0;color:#111827;vertical-align:top;word-break:break-word;">${valueHtml(v)}</td></tr>`)
      .join("")}</table>`,
    text: (b) => filled(b.rows).map(([k, v]) => `${oneLine(k)}: ${clean(v)}`).join("\n"),
    empty: (b) => !filled(b.rows).length,
  },
  amounts: {
    html: (b) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;border-collapse:collapse;font-size:14px;line-height:1.5;">${b.rows
      .map((r) => {
        const cell = `padding:7px 0;${r.strong ? "border-top:1px solid #e5e7eb;font-weight:600;" : ""}color:${r.tone === "good" ? "#047857" : r.strong ? "#111827" : "#374151"};vertical-align:top;`;
        return `<tr><td style="${cell}">${html(r.label)}${r.note ? ` <span style="color:#6b7280;font-size:12px;font-weight:400;">${html(r.note)}</span>` : ""}</td><td style="${cell}text-align:right;white-space:nowrap;padding-left:14px;">${html(r.amount)}</td></tr>`;
      })
      .join("")}</table>`,
    text: (b) => b.rows.map((r) => `${oneLine(r.label)}${r.note ? ` (${oneLine(r.note)})` : ""}: ${oneLine(r.amount)}`).join("\n"),
    empty: (b) => !(b.rows || []).length,
  },
  note: {
    html: (b) => `<div style="margin:0 0 16px;padding:12px 14px;border-left:3px solid #d1d5db;background:#f9fafb;color:#374151;font-size:14px;line-height:1.6;">${b.label ? `<div style="margin:0 0 4px;font-size:12px;color:#6b7280;">${html(b.label)}</div>` : ""}${html(b.text)}</div>`,
    text: (b) => `${b.label ? `${oneLine(b.label)}:\n` : ""}${clean(b.text)}`,
    empty: (b) => !clean(b.text),
  },
  list: {
    html: (b) => `${b.items
      .map((i) => `<div style="margin:0 0 12px;padding:0 0 12px;border-bottom:1px solid #f3f4f6;font-size:14px;line-height:1.5;"><div style="color:#111827;font-weight:600;">${safeUrl(i.url) ? linkTag(safeUrl(i.url), i.title) : html(i.title)}</div>${clean(i.text) ? `<div style="color:#6b7280;">${html(i.text)}</div>` : ""}</div>`)
      .join("")}${clean(b.more) ? `<p style="${P.replace("15px", "14px")}">${html(b.more)}</p>` : ""}`,
    text: (b) => [
      ...b.items.map((i) => [`- ${oneLine(i.title)}`, clean(i.text) ? `  ${oneLine(i.text)}` : "", safeUrl(i.url) ? `  ${safeUrl(i.url)}` : ""].filter(Boolean).join("\n")),
      clean(b.more),
    ].filter(Boolean).join("\n"),
    empty: (b) => !(b.items || []).length,
  },
  code: {
    html: (b) => `<p style="margin:4px 0 20px;padding:14px 0;border-radius:8px;background:#f3f4f6;text-align:center;font-size:28px;letter-spacing:6px;font-weight:700;color:#111827;font-family:Menlo,Consolas,monospace;">${html(b.text)}</p>`,
    text: (b) => oneLine(b.text),
    empty: (b) => !clean(b.text),
  },
  link: {
    html: (b) => `<p style="${P}">${linkTag(safeUrl(b.url), b.label || b.url)}</p>`,
    text: (b) => `${oneLine(b.label)}: ${safeUrl(b.url)}`,
    empty: (b) => !safeUrl(b.url),
  },
};

function renderEmail({ title = "", preheader = "", intro = "", blocks = [], button = null, after = [], footer = "", brand = {} } = {}) {
  const heading = oneLine(title);
  const paragraphs = listOf(intro);
  const below = listOf(after);
  const parts = (blocks || [])
    .filter(Boolean)
    .map((b) => (typeof b === "string" ? { type: "text", text: b } : b))
    .filter((b) => BLOCKS[b.type] && !BLOCKS[b.type].empty(b));
  const url = safeUrl(button?.url);
  const label = oneLine(button?.label) || "Open";
  const small = (Array.isArray(footer) ? footer : [footer])
    .map((l) => (l && typeof l === "object" ? { label: oneLine(l.label), url: safeUrl(l.url) } : { label: clean(l) }))
    .filter((l) => l.label);
  const name = oneLine(brand?.name);
  const logo = imageUrl(brand?.logoUrl);
  const color = buttonColor(brand?.color);
  const preview = oneLine(preheader || paragraphs[0] || heading).slice(0, 140);

  const head = logo
    ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(name)}" style="display:block;max-height:44px;max-width:200px;border:0;">`
    : name ? `<span style="font-size:15px;font-weight:600;color:#111827;">${html(name)}</span>` : "";
  const buttonHtml = url
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 8px;"><tr><td style="border-radius:8px;background:${color};"><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 22px;border-radius:8px;background:${color};color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">${html(label)}</a></td></tr></table>${button.showUrl
      ? `<p style="margin:8px 0 0;font-size:12px;line-height:1.5;color:#6b7280;">If the button doesn't work, copy this link into your browser:<br><a href="${escapeHtml(url)}" style="color:#6b7280;word-break:break-all;">${html(url)}</a></p>`
      : ""}`
    : "";
  const out = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${html(heading)}</title></head><body style="margin:0;padding:0;background:#f3f4f6;-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${html(preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;font-family:${FONT};">
${head ? `<tr><td style="padding:0 4px 14px;">${head}</td></tr>\n` : ""}<tr><td dir="auto" style="background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;padding:26px 24px;">
${heading ? `<h1 style="margin:0 0 14px;font-size:20px;line-height:1.35;color:#111827;">${html(heading)}</h1>\n` : ""}${paragraphs.map((p) => `<p style="${P}">${html(p)}</p>`).join("\n")}
${parts.map((b) => BLOCKS[b.type].html(b)).join("\n")}
${buttonHtml}
${below.map((p) => `<p style="${P}">${html(p)}</p>`).join("\n")}
</td></tr>
${small.length ? `<tr><td style="padding:14px 4px 0;font-size:12px;line-height:1.5;color:#6b7280;">${small.map((l) => (l.url ? `<a href="${escapeHtml(l.url)}" style="color:#6b7280;">${html(l.label)}</a>` : html(l.label))).join("<br>")}</td></tr>` : ""}
</table></td></tr></table></body></html>`;

  const text = [
    name,
    heading,
    ...paragraphs,
    ...parts.map((b) => BLOCKS[b.type].text(b)),
    url ? `${label}: ${url}` : "",
    ...below,
    small.map((l) => (l.url ? `${l.label}: ${l.url}` : l.label)).join("\n"),
  ].filter(Boolean).join("\n\n");

  return { html: out, text };
}

/** The sign-in emails' spec on this layout (see the top of the file). */
function renderSpec(spec = {}, { brand, origin } = {}) {
  const cta = spec.cta || null;
  const url = cta ? cta.url || (cta.path ? `${String(origin || "").replace(/\/+$/, "")}${cta.path}` : "") : "";
  const { html: out, text } = renderEmail({
    title: spec.heading,
    preheader: spec.intro || spec.paras?.[0] || spec.heading || "",
    intro: [spec.greeting, spec.intro].filter(Boolean),
    blocks: [
      spec.body?.text ? { type: "text", text: spec.body.text, links: true } : null,
      { type: "rows", rows: (spec.rows || []).filter((r) => Array.isArray(r) && r[1] !== undefined && r[1] !== null) },
      spec.code ? { type: "code", text: spec.code } : null,
      ...(spec.paras || []),
    ],
    button: url ? { label: cta.label, url, showUrl: true } : null,
    after: spec.after || [],
    footer: spec.footer || "",
    brand: brand && typeof brand === "object" ? brand : { name: brand || "" },
  });
  return { subject: subjectLine(spec.subject), html: out, text };
}

module.exports = { renderEmail, renderSpec, brandOf, agencyBrand, platformBrand, subjectLine, plainName, safeUrl, escapeHtml, buttonColor, DEFAULT_COLOR };
