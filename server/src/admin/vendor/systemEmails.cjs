/**
 * Agency-branded system emails (Settings -> System Emails).
 *
 * Templates live on the Agency doc:
 *   system_emails = { invite: { enabled, subject, html }, password_reset: {...}, notification: {...} }
 * Placeholders: {{agency_name}} {{invitee_name}} {{support_email}} in every template; the invite also has
 * {{sub_account_name}} {{role}} {{link}} {{login_details}}, the password reset {{link}}, the notification
 * {{sub_account_name}} {{role}} (KIND_PLACEHOLDERS). {{login_details}} is the sign-in block the server builds itself
 * (email + one-time set-password link); every other value is HTML-escaped.
 *
 * The agency owner writes the template, and the email can carry a one-time set / reset-password link for another
 * person's login. With `credential: true` (the default) the template is therefore not trusted with that link:
 *   - its markup is rewritten by lib/safeEmailHtml (allow-listed tags and attributes, no script / style / form /
 *     comment), so nothing in it can wrap, read or forward what the server puts in;
 *   - {{link}} is honoured as the whole href of an <a> or as visible text (then as a link of its own, on its own line),
 *     {{login_details}} as text; anywhere else (an image URL, a redirect through another site, the subject) they are
 *     left out;
 *   - the server always appends its own "Direct link" copy, and a template that places neither gets the sign-in block.
 * `credential: false` is for a notice whose link is only the public login page: the template is used as written.
 */
const { escapeHtml } = require("./emailSafety.cjs") /* VPS: was ../lib/emailSafety */;
const { sanitizeEmailHtml, escapeText } = require("./safeEmailHtml.cjs") /* VPS: was ../lib/safeEmailHtml */;

const KINDS = ["invite", "password_reset", "notification"];
const PLACEHOLDERS = ["agency_name", "invitee_name", "sub_account_name", "role", "link", "support_email", "login_details"];
const KIND_PLACEHOLDERS = {
  invite: PLACEHOLDERS,
  password_reset: ["agency_name", "invitee_name", "support_email", "link"],
  notification: ["agency_name", "invitee_name", "support_email", "sub_account_name", "role"],
};
const CREDENTIAL_VARS = new Set(["link", "login_details"]);
const RAW_HTML_VARS = new Set(["login_details"]);
const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/gi;
const CREDENTIAL_PLACEHOLDER = /\{\{\s*(link|login_details)\s*\}\}/i;
const ONLY_LINK = /^\s*\{\{\s*link\s*\}\}\s*$/i;

/** Unknown placeholders stay as typed; a known one this template may not use (`allowed`) renders empty. */
function renderTemplate(template, vars, { html = true, allowed = PLACEHOLDERS } = {}) {
  return String(template || "").replace(PLACEHOLDER, (match, key) => {
    const k = key.toLowerCase();
    if (!PLACEHOLDERS.includes(k)) return match;
    const v = allowed.includes(k) ? vars[k] ?? "" : "";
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

/** The template as written, placeholders filled in (a notice without a credential). */
function renderPlain(tpl, vars, allowed, fallback) {
  const loginDetails = allowed.includes("login_details") ? vars.login_details : "";
  let html = renderTemplate(tpl.html, vars, { html: true, allowed });
  const mentionsLogin = CREDENTIAL_PLACEHOLDER.test(tpl.html);
  if (!mentionsLogin && loginDetails) html += `<div style="margin-top:16px">${loginDetails}</div>`;
  const subject = renderTemplate(tpl.subject, vars, { html: false, allowed });
  let text = htmlToText(html);
  if (fallback?.text && !mentionsLogin && !loginDetails) text = `${text}\n\n${fallback.text}`;
  return { subject, html, text };
}

/** The template around a one-time link (see the file comment). */
function renderWithCredential(tpl, vars, allowed) {
  const link = allowed.includes("link") && /^https?:\/\//i.test(String(vars.link || "")) ? String(vars.link) : "";
  const loginDetails = allowed.includes("login_details") ? String(vars.login_details || "") : "";
  const plainVars = allowed.filter((k) => !CREDENTIAL_VARS.has(k));
  // The template put the sign-in somewhere ({{login_details}}, or {{link}} as an href or as text). Only decides whether
  // the sign-in block is appended; the server's own copy of the link below is added either way.
  let placed = false;
  let html = sanitizeEmailHtml(tpl.html, {
    text: (raw, { inLink }) => escapeText(raw).replace(PLACEHOLDER, (match, key) => {
      const k = key.toLowerCase();
      if (!PLACEHOLDERS.includes(k)) return match;
      if (k === "login_details") {
        if (!loginDetails) return "";
        placed = true;
        return `${inLink ? "</a>" : ""}${loginDetails}`; // never inside the template's own link
      }
      if (k === "link") {
        if (!link) return "";
        placed = true;
        // Its own link on its own line: written as bare text right after "https://other.site/?u=", mail clients would
        // auto-link the two as one URL and send the code to that site. Never inside the template's own link either.
        return `${inLink ? "</a>" : ""}<br><a href="${escapeHtml(link)}">${escapeHtml(link)}</a><br>`;
      }
      return escapeHtml(plainVars.includes(k) ? vars[k] ?? "" : "");
    }),
    attr: (tag, name, raw) => {
      if (!CREDENTIAL_PLACEHOLDER.test(raw)) return renderTemplate(raw, vars, { allowed: plainVars });
      if (!(link && tag === "a" && name === "href" && ONLY_LINK.test(raw))) return null;
      placed = true;
      return escapeHtml(link);
    },
  });
  if (!placed && loginDetails) html += `\n<div style="margin-top:16px">${loginDetails}</div>`;
  // The server's own copy of the link is always added: the template's may be hidden (display:none) or sit where real
  // HTML parsing differs from ours (a </a> inside a table cell), and the person must always get a link they can use.
  if (link) html += `\n<p style="margin-top:16px">Direct link:<br><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`;
  const subject = renderTemplate(tpl.subject, vars, { html: false, allowed: plainVars });
  let text = htmlToText(html);
  // Plain text has no link boundaries: keep every copy of the link on a line of its own.
  if (link) text = text.split(link).join(`\n${link}\n`).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { subject, html, text };
}

/**
 * Pure: returns { subject, html, text, custom } - the agency's template when enabled, otherwise the fallback
 * ({ subject, html, text }) unchanged. `credential: false` only when nothing in `vars` is a one-time credential.
 */
function renderSystemEmail(agency, kind, vars, fallback, { credential = true } = {}) {
  const tpl = customTemplate(agency, kind);
  if (!tpl) return { ...fallback, custom: false };
  const allowed = KIND_PLACEHOLDERS[kind] || [];
  const fullVars = {
    agency_name: agency?.name || "",
    support_email: agency?.company_settings?.white_label?.support_email || agency?.email || "",
    ...vars,
  };
  const out = credential ? renderWithCredential(tpl, fullVars, allowed) : renderPlain(tpl, fullVars, allowed, fallback);
  let subject = out.subject.replace(/[\r\n]+/g, " ");
  if (credential) subject = subject.replace(/ {2,}/g, " "); // gaps where a link placeholder was left out
  subject = subject.trim();
  return { subject: subject || fallback.subject, html: out.html, text: out.text, custom: true };
}

/** Loads the agency doc and renders. Never throws: falls back to the default email on any error. */
async function buildSystemEmail(db, agencyId, kind, vars, fallback, options) {
  if (!agencyId || !KINDS.includes(kind)) return { ...fallback, custom: false };
  try {
    const snap = await db.collection("Agency").doc(agencyId).get();
    if (!snap.exists) return { ...fallback, custom: false };
    return renderSystemEmail(snap.data(), kind, vars, fallback, options);
  } catch (err) {
    console.warn("buildSystemEmail failed, using default:", err?.message || err);
    return { ...fallback, custom: false };
  }
}

module.exports = { renderSystemEmail, buildSystemEmail, renderTemplate, htmlToText, KINDS, PLACEHOLDERS, KIND_PLACEHOLDERS };
