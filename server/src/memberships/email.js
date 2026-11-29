/**
 * Member welcome / login e-mails (functions/src/growth/memberships.js sendMemberEmail, VPS version): the offer's own
 * subject / text (or the defaults) with the safe merge tags only, then a fixed block with the portal address. No
 * sign-in link is ever minted here (no Firebase credential, DECISIONS.md #9): the member opens the portal and asks
 * Firebase Auth for a link there. Sent through the email service the workflow steps use (Amazon SES, ses.js).
 */
import * as M from "./model.js";

export const DEFAULT_WELCOME_SUBJECT = "Your access to {{membership.offer_name}}";
export const DEFAULT_WELCOME_BODY = ["{{membership.greeting}}", "", "You now have access to {{membership.offer_name}} from {{location.name}}."].join("\n");
export const LOGIN_SUBJECT = "Sign in to your courses";
export const LOGIN_BODY = ["{{membership.greeting}}", "", "Here is how to open your courses from {{location.name}}."].join("\n");

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/** Escaped text with only https:// addresses turned into links (the tenant's text is never HTML). */
const linkify = (s) => esc(s).replace(/https:\/\/[^\s<>"']+/g, (u) => `<a href="${u}">${u}</a>`);

export const portalUrlFor = (origin, accountId) => `${String(origin || "").replace(/\/+$/, "")}/portal/${encodeURIComponent(accountId)}`;

/**
 * -> { subject, text, html }. kind "welcome" (offer subject / body or the defaults) | "login".
 * ctx: { firstName, lastName, email, offerName, accountName, accountPhone, accountEmail, portalUrl }
 */
export function composeMemberEmail({ kind = "welcome", offer = null, ctx }) {
  const welcome = kind === "welcome";
  const subjectTpl = (welcome && String(offer?.welcome_subject || "").trim()) || (welcome ? DEFAULT_WELCOME_SUBJECT : LOGIN_SUBJECT);
  const bodyTpl = (welcome && String(offer?.welcome_body || "").trim()) || (welcome ? DEFAULT_WELCOME_BODY : LOGIN_BODY);
  const first = M.plainText(ctx.firstName, 60);
  const last = M.plainText(ctx.lastName, 60);
  const values = {
    "contact.first_name": first, "contact.last_name": last, "contact.name": `${first} ${last}`.trim(), "contact.full_name": `${first} ${last}`.trim(), "contact.email": ctx.email || "",
    "location.name": M.plainText(ctx.accountName, 80) || "us", "location.phone": M.plainText(ctx.accountPhone, 40), "location.email": M.plainText(ctx.accountEmail, 120),
    "membership.offer_name": M.plainText(offer?.name || ctx.offerName, 120) || "your membership", "membership.greeting": first ? `Hi ${first},` : "Hi there,",
  };
  const subject = M.plainText(M.renderSafe(subjectTpl, values), 200) || "Your membership access";
  const body = M.renderSafe(bodyTpl, values).trim();
  const block = `Sign in at ${ctx.portalUrl} with this email address (${ctx.email}) to open your courses.`;
  const text = `${body}\n\n${block}\n`;
  const paras = body.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${linkify(p).replace(/\n/g, "<br>")}</p>`).join("");
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#111;max-width:560px">${paras}
<p style="margin:0 0 14px">${esc(block)}</p>
<p style="margin:18px 0"><a href="${esc(ctx.portalUrl)}" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px">Go to your courses</a></p>
<p style="color:#777;font-size:12px">${esc(M.plainText(ctx.accountName, 80) || "Member Portal")}</p></div>`;
  return { subject, text, html };
}

/** Everything composeMemberEmail needs about the member, the sub-account and the offer, read in `db`. */
export async function memberEmailContext(db, { accountId, memberId, origin, trustedNames = true }) {
  const { rows: [m] } = await db.query("SELECT id, email, name, contact_id, source FROM members WHERE id = $1 AND sub_account_id = $2", [memberId, accountId]);
  if (!m) return null;
  const { rows: [sub] } = await db.query("SELECT name, email, phone, data FROM sub_accounts WHERE id = $1", [accountId]);
  let first = "";
  let last = "";
  if (trustedNames && m.source !== "free" && m.contact_id) {
    const { rows: [c] } = await db.query("SELECT first_name, last_name FROM contacts WHERE sub_account_id = $1 AND id = $2", [accountId, m.contact_id]);
    first = c?.first_name || "";
    last = c?.last_name || "";
  }
  return {
    member: m,
    ctx: {
      firstName: first, lastName: last, email: m.email,
      accountName: sub?.data?.business_name || sub?.name || "", accountPhone: sub?.phone || sub?.data?.business_phone || "", accountEmail: sub?.email || "",
      portalUrl: portalUrlFor(origin, accountId),
    },
  };
}
