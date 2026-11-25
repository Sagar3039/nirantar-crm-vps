/**
 * The one layout of the emails this platform writes itself: sign-in codes and links, invites, security notices,
 * billing notices. Plain text in, { subject, html, text } out. Everything a caller passes is escaped here, except
 * `body.html`, which must already be safe HTML.
 *
 *   spec.subject
 *   spec.heading, spec.greeting, spec.intro       plain lines at the top
 *   spec.body      { html, text }                 a ready-made block (the caller escaped it)
 *   spec.rows      [[label, value], ...]          details table; empty values are left out
 *   spec.code      "123456"                       shown large; never in the subject or the preview line (mail
 *                                                 providers keep both in their event logs)
 *   spec.paras     [line, ...]
 *   spec.cta       { label, url } or { label, path } + options.origin: button, with the plain link under it
 *   spec.after     [line, ...]                    below the button
 *   spec.footer    small print
 *
 * Inline styles carry the light look everywhere; the <style> block only restyles for dark-mode clients, so a client
 * that drops it (Gmail) still shows a readable email.
 */
const { escapeHtml } = require("./emailSafety");

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const DARK = [
  [".em-page", "background:#0b0c0d!important"],
  [".em-card", "background:#141516!important;border-color:#2a2d33!important"],
  [".em-ink", "color:#f3f4f6!important"],
  [".em-text", "color:#d1d5db!important"],
  [".em-mute", "color:#9ca3af!important"],
  [".em-link", "color:#7aa2ff!important"],
  [".em-code", "background:#1f2226!important;border-color:#2a2d33!important;color:#f3f4f6!important"],
];
const STYLE = `<style>:root{color-scheme:light dark;supported-color-schemes:light dark}@media (prefers-color-scheme:dark){${DARK.map(([s, r]) => `${s}{${r}}`).join("")}}${DARK.map(([s, r]) => `[data-ogsc] ${s}{${r}}`).join("")}</style>`;

const line = (text, cls, style) => `<p class="${cls}" style="margin:0 0 14px;${style}">${escapeHtml(text)}</p>`;
const bodyLine = (text) => line(text, "em-text", "font-size:15px;line-height:1.6;color:#374151");

/** The button's address: an absolute URL, or a path on the app's own origin. Only http(s) ever becomes a link. */
function ctaUrl(cta, origin) {
  const url = cta?.url || (cta?.path ? `${String(origin || "").replace(/\/+$/, "")}${cta.path}` : "");
  return /^https?:\/\//i.test(url) ? url : null;
}

function renderEmail(spec, { brand, origin } = {}) {
  const url = ctaUrl(spec.cta, origin);
  const rows = (spec.rows || []).filter((r) => r && r[1] !== undefined && r[1] !== null && r[1] !== "");
  const subject = String(spec.subject).replace(/[\r\n]+/g, " ").slice(0, 200);
  const href = url ? escapeHtml(url) : "";
  const html = [
    "<!doctype html>",
    `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escapeHtml(subject)}</title>${STYLE}</head>`,
    '<body class="em-page" style="margin:0;padding:0;background:#f3f4f6">',
    spec.intro ? `<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(spec.intro)}</div>` : "",
    '<table role="presentation" class="em-page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f4f6"><tr><td align="center" style="padding:28px 14px">',
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;font-family:${FONT}">`,
    `<tr><td class="em-ink" style="padding:0 4px 14px;font-size:16px;font-weight:700;color:#111827">${escapeHtml(brand)}</td></tr>`,
    '<tr><td class="em-card" style="background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;padding:28px 24px 14px">',
    spec.heading ? `<h1 class="em-ink" style="margin:0 0 14px;font-size:20px;line-height:1.3;color:#111827">${escapeHtml(spec.heading)}</h1>` : "",
    spec.greeting ? bodyLine(spec.greeting) : "",
    spec.intro ? bodyLine(spec.intro) : "",
    spec.body?.html ? `<div class="em-text" style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151">${spec.body.html}</div>` : "",
    rows.length
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;font-size:14px">${rows.map(([k, v]) => `<tr><td class="em-mute" style="padding:6px 12px 6px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${escapeHtml(k)}</td><td class="em-ink" style="padding:6px 0;color:#111827;word-break:break-word">${escapeHtml(v)}</td></tr>`).join("")}</table>`
      : "",
    spec.code
      ? `<p class="em-code" style="margin:6px 0 18px;padding:14px 12px;border:1px solid #e5e7eb;border-radius:10px;background:#f9fafb;text-align:center;font-family:Consolas,Menlo,monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:#111827">${escapeHtml(spec.code)}</p>`
      : "",
    ...(spec.paras || []).map(bodyLine),
    url
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 18px"><tr><td bgcolor="#2563eb" style="background:#2563eb;border-radius:8px"><a href="${href}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none">${escapeHtml(spec.cta.label)}</a></td></tr></table>`
        + `<p class="em-mute" style="margin:0 0 14px;font-size:12px;line-height:1.5;color:#6b7280">If the button doesn't work, open this link:<br><a class="em-link" href="${href}" style="color:#2563eb;word-break:break-all">${href}</a></p>`
      : "",
    ...(spec.after || []).map(bodyLine),
    "</td></tr>",
    spec.footer ? `<tr><td class="em-mute" style="padding:16px 4px 0;font-size:12px;line-height:1.5;color:#6b7280">${escapeHtml(spec.footer)}</td></tr>` : "",
    "</table></td></tr></table></body></html>",
  ].join("");
  const text = [
    brand,
    "",
    ...(spec.heading ? [spec.heading, ""] : []),
    ...(spec.greeting ? [spec.greeting, ""] : []),
    ...(spec.intro ? [spec.intro, ""] : []),
    ...(spec.body?.text ? [spec.body.text, ""] : []),
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(rows.length ? [""] : []),
    ...(spec.code ? [spec.code, ""] : []),
    ...(spec.paras || []).flatMap((p) => [p, ""]),
    ...(url ? [`${spec.cta.label}: ${url}`, ""] : []),
    ...(spec.after || []).flatMap((p) => [p, ""]),
    ...(spec.footer ? [spec.footer] : []),
  ].join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { subject, html, text };
}

module.exports = { renderEmail };
