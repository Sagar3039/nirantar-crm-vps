/**
 * Email content: plain text <-> HTML and merge tags, ports of functions/src/marketing.js (toEmailHtml,
 * plainTextEmailHtml, htmlToText, renderHtml, renderPlain, TEST_CONTACT) on the vendored renderer
 * (src/workflows/vendor/templateRender.cjs, the same one workflows use), and the merge context of one recipient
 * read from PostgreSQL (contact, assigned user / sender, sub-account).
 */
import { loadAccountMergeData } from "../lib/mergeData.js";
import { render } from "../workflows/engine.js";
import { contactDoc } from "../lib/contactModel.js";
import { loadSubAccount, resolveAssignedUser } from "../workflows/context.js";

export const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const HTML_TAG = /<\/?(?:p|div|br|a|b|i|u|strong|em|ul|ol|li|table|thead|tbody|tr|td|th|span|h[1-6]|img|html|body|head|style|font|center|hr|blockquote)\b[^>]*>/i;

/** Text written as plain text: always escaped, line breaks kept, links clickable. */
export function plainTextEmailHtml(content) {
  const withLinks = escHtml(String(content || "")).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1">$1</a>');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${withLinks}</div>`;
}

/** Anything that already looks like HTML is left alone; plain text becomes HTML (plainTextEmailHtml). */
export function toEmailHtml(content) {
  const text = String(content || "");
  return HTML_TAG.test(text) ? text : plainTextEmailHtml(text);
}

/** Rough text alternative for an HTML email. */
export function htmlToText(html) {
  return String(html || "")
    .replace(/<(style|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h[1-6]|tr|div)>/gi, "\n")
    .replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Merge tags in HTML are escaped, so a contact named "<b>x" cannot inject markup. */
export const renderHtml = (content, ctx) => render.renderTemplate(content || "", ctx, { escape: escHtml });
export const renderPlain = (content, ctx) => render.renderTemplate(content || "", ctx);
export const renderSubject = (s, ctx) => renderPlain(s, ctx).replace(/[\r\n]+/g, " ").trim();
export const previewHtml = (text, ctx) => `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escHtml(renderPlain(text, ctx))}</div>`;

export const TEST_CONTACT = (email) => ({ id: "", first_name: "Alex", last_name: "Sample", full_name: "Alex Sample", email, phone: "+15551234567", company: "Sample Co", job_title: "Manager" });

/**
 * Merge context of one recipient: {{contact.*}}, {{user.*}} (the contact's assigned user, else `fallbackUser`),
 * {{location.*}} (the sub-account), custom values / custom fields / trigger links (src/lib/mergeData.js).
 * `cache` = { sub, users, merge } shared by a whole send.
 */
export async function mergeContext(db, accountId, contact, { texts = [], fallbackUser = null, user = null, cache = {} } = {}) {
  if (!cache.sub) cache.sub = loadSubAccount(db, accountId).catch(() => null);
  if (!cache.users) cache.users = new Map();
  const need = render.mergeNeeds(texts);
  let u = user;
  if (!u && need.user && contact?.assigned_to) u = await resolveAssignedUser(db, contact.assigned_to, accountId, cache.users).catch(() => null);
  const sub = await cache.sub;
  if (!cache.merge) cache.merge = new Map();
  const acc = await loadAccountMergeData(db, accountId, texts, cache.merge).catch(() => ({ customValues: {}, customFieldKeys: null, triggerLinks: null }));
  return {
    contact: contact || {},
    user: u || fallbackUser || {},
    location: sub ? { ...sub } : { id: accountId },
    customValues: acc.customValues,
    customFieldKeys: acc.customFieldKeys,
    triggerLinks: acc.triggerLinks,
    extra: {},
    opportunity: {},
    trigger: {},
    ai: { output: "" },
  };
}

/** Contacts of a sub-account by id, as documents (deleted ones are left out). */
export async function contactsByIds(db, accountId, ids) {
  if (!ids.length) return new Map();
  const { rows } = await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL", [accountId, ids]);
  return new Map(rows.map((r) => [r.id, contactDoc(r)]));
}

export const displayName = (p) => String(p?.display_name || p?.full_name || p?.name || [p?.first_name, p?.last_name].filter(Boolean).join(" ") || "").trim();
