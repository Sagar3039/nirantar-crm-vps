/**
 * Agency-branded system emails (Settings -> System Emails).
 *
 * Templates live on the Agency doc:
 *   system_emails = { invite: { enabled, subject, html }, password_reset: {...}, notification: {...} }
 * Placeholders: {{agency_name}} {{invitee_name}} {{sub_account_name}} {{role}} {{link}} {{support_email}}
 * plus {{login_details}} (the sign-in block: email + one-time password link or temporary password).
 * Every value is HTML-escaped except {{login_details}}, which the server builds itself.
 *
 * If the agency template forgets both {{link}} and {{login_details}}, the login details are appended so a
 * new user is never left without a way to sign in.
 */
const { escapeHtml } = require("../lib/emailSafety");

const KINDS = ["invite", "password_reset", "notification"];
const PLACEHOLDERS = ["agency_name", "invitee_name", "sub_account_name", "role", "link", "support_email", "login_details"];
const RAW_HTML_VARS = new Set(["login_details"]);

function renderTemplate(template, vars, { html = true } = {}) {
  return String(template || "").replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (match, key) => {
    const k = key.toLowerCase();
    if (!PLACEHOLDERS.includes(k)) return match;
    const v = vars[k] ?? "";
    if (!html) return String(v);
    return RAW_HTML_VARS.has(k) ? String(v) : escapeHtml(v);
  });
}

function htmlToText(htmlStr) {
  return String(htmlStr || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Is a usable custom template configured for this kind? */
function customTemplate(agency, kind) {
  const t = agency?.system_emails?.[kind];
  if (!t || t.enabled !== true) return null;
  if (!String(t.subject || "").trim() || !String(t.html || "").trim()) return null;
  return { subject: String(t.subject).slice(0, 300), html: String(t.html).slice(0, 100000) };
}

/**
 * Pure: returns { subject, html, text, custom } - the agency's template when enabled, otherwise the fallback
 * ({ subject, html, text }) unchanged.
 */
function renderSystemEmail(agency, kind, vars, fallback) {
  const tpl = customTemplate(agency, kind);
  if (!tpl) return { ...fallback, custom: false };
  const fullVars = {
    agency_name: agency?.name || "",
    support_email: agency?.company_settings?.white_label?.support_email || agency?.email || "",
    ...vars,
  };
  let html = renderTemplate(tpl.html, fullVars, { html: true });
  const mentionsLogin = /\{\{\s*(link|login_details)\s*\}\}/i.test(tpl.html);
  if (!mentionsLogin && fullVars.login_details) html += `<div style="margin-top:16px">${fullVars.login_details}</div>`;
  const subject = renderTemplate(tpl.subject, fullVars, { html: false }).replace(/[\r\n]+/g, " ").trim();
  let text = htmlToText(html);
  if (fallback?.text && !mentionsLogin && !fullVars.login_details) text = `${text}\n\n${fallback.text}`;
  return { subject: subject || fallback.subject, html, text, custom: true };
}

/** Loads the agency doc and renders. Never throws: falls back to the default email on any error. */
async function buildSystemEmail(db, agencyId, kind, vars, fallback) {
  if (!agencyId || !KINDS.includes(kind)) return { ...fallback, custom: false };
  try {
    const snap = await db.collection("Agency").doc(agencyId).get();
    if (!snap.exists) return { ...fallback, custom: false };
    return renderSystemEmail(snap.data(), kind, vars, fallback);
  } catch (err) {
    console.warn("buildSystemEmail failed, using default:", err?.message || err);
    return { ...fallback, custom: false };
  }
}

module.exports = { renderSystemEmail, buildSystemEmail, renderTemplate, htmlToText, KINDS, PLACEHOLDERS };
