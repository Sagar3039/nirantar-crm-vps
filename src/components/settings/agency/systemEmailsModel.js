/**
 * Settings > System Emails: what each template may contain. The server enforces this when it sends
 * (functions/src/agency/systemEmails.js, KIND_PLACEHOLDERS); this copy only tells the person editing.
 */
export const TEMPLATE_PLACEHOLDERS = {
  invite: ["agency_name", "invitee_name", "sub_account_name", "role", "link", "support_email", "login_details"],
  password_reset: ["agency_name", "invitee_name", "link", "support_email"],
  notification: ["agency_name", "invitee_name", "sub_account_name", "role", "support_email"],
};

const ALL_PLACEHOLDERS = TEMPLATE_PLACEHOLDERS.invite;
const LINK_VARS = ["link", "login_details"];
const used = (text) => [...String(text || "").matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi)].map((m) => m[1].toLowerCase());
const OWN_LINK_TAG = /^<a\b[^<>]*\bhref\s*=\s*(["'])\s*\{\{\s*link\s*\}\}\s*\1[^<>]*>$/i;

/**
 * Plain-language notes on what the server will leave out of this template. Empty when there is nothing to say.
 * Emails that carry a one-time set / reset-password link are sent as cleaned-up HTML: the link is only honoured as a
 * link address or as text, and active markup is removed.
 */
export function templateWarnings(kind, { subject = "", html = "" } = {}) {
  const allowed = TEMPLATE_PLACEHOLDERS[kind] || [];
  const notes = [];
  const unavailable = [...new Set([...used(subject), ...used(html)])].filter((k) => ALL_PLACEHOLDERS.includes(k) && !allowed.includes(k));
  if (unavailable.length) notes.push(`${unavailable.map((k) => `{{${k}}}`).join(", ")} ${unavailable.length > 1 ? "are" : "is"} not available in this template and will be left blank.`);
  if (!allowed.includes("link")) return notes;

  if (used(subject).some((k) => LINK_VARS.includes(k))) notes.push("The subject cannot contain {{link}} or {{login_details}}. They are left out of it.");
  const tagsWithLink = String(html).match(/<[^<>]*\{\{\s*(?:link|login_details)\s*\}\}[^<>]*>/gi) || [];
  if (tagsWithLink.some((tag) => !OWN_LINK_TAG.test(tag) || used(tag).filter((k) => LINK_VARS.includes(k)).length > 1)) {
    notes.push("{{link}} only works as a link address, like <a href=\"{{link}}\">, or as plain text. Inside an image address or another URL it is left out, and the link is added at the end of the email instead.");
  }
  if (/<!--|<\s*(script|style|form|textarea|input|button|select|iframe|object|svg)\b/i.test(html)) {
    notes.push("Style blocks, scripts, forms and comments are removed from emails that carry a one-time link. Use inline styles (style=\"...\") instead.");
  }
  return notes;
}
