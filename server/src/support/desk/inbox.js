/**
 * The support inbox address (email-to-case), pure. No imports: src/email/inbound.js reads it on every received e-mail.
 *
 *   SUPPORT_INBOX_ADDRESS   e.g. support@reply.inasuitcase.com: on the inbound domain (SES_INBOUND_DOMAIN), so SES /
 *                           SendGrid Inbound Parse deliver it to this server. Empty: support@<inbound domain>.
 *   Replies thread by:      support+<caseId>.<sig>@<domain> (the Reply-To of every case e-mail), else In-Reply-To /
 *                           References of a mail we know, else "[Case #123]" in the subject from the same sender.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

const lower = (v) => String(v || "").trim().toLowerCase();

export function supportInbox(env = process.env, { domain = "", secret = "" } = {}) {
  const d = lower(domain || env.SES_INBOUND_DOMAIN || env.INBOUND_EMAIL_DOMAIN).replace(/^@/, "");
  const raw = lower(env.SUPPORT_INBOX_ADDRESS);
  const address = raw || (d ? `support@${d}` : "");
  const [local, host] = address.split("@");
  return { address, local: local || "", domain: host || "", secret: String(secret || env.SUPPORT_DESK_SECRET || env.INBOUND_EMAIL_WEBHOOK_KEY || "") };
}

// Without a secret there are no plus addresses and no survey links (they could be made up).
const sig = (secret, caseId) => (secret ? createHmac("sha256", secret).update(`case:${caseId}`).digest("hex").slice(0, 10) : null);

/** The Reply-To of a case's e-mails: support+<caseId>.<sig>@domain; null when no inbox is set up. */
export function caseReplyAddress(inbox, caseId) {
  if (!inbox?.address || !inbox.secret || !/^[A-Za-z0-9_-]{1,64}$/.test(String(caseId || ""))) return null;
  return `${inbox.local}+${caseId}.${sig(inbox.secret, caseId)}@${inbox.domain}`;
}

/**
 * Which recipients are the support inbox. -> null (not for support) | { caseId: string | null }
 * A plus address with a wrong signature is treated as the plain inbox (a new case, or threaded by headers).
 */
export function matchSupportRecipient(inbox, recipients) {
  if (!inbox?.address) return null;
  let hitInbox = false;
  for (const r of recipients || []) {
    const [local, host] = lower(r).split("@");
    if (host !== inbox.domain || !local) continue;
    if (local === inbox.local) { hitInbox = true; continue; }
    const m = /^([^+]+)\+([A-Za-z0-9_-]{1,64})\.([0-9a-f]{10})$/i.exec(String(r).trim().split("@")[0]);
    if (m && m[1].toLowerCase() === inbox.local) {
      hitInbox = true;
      if (inbox.secret && m[3].toLowerCase() === sig(inbox.secret, m[2])) return { caseId: m[2] };
    }
  }
  return hitInbox ? { caseId: null } : null;
}

/** "[Case #123]" in a subject -> 123. */
export function caseNumberInSubject(subject) {
  const m = /\[Case #(\d{1,12})\]/i.exec(String(subject || ""));
  return m ? Number(m[1]) : null;
}

/** Signed token of a case's satisfaction survey link (no sign-in needed). */
export const csatToken = (secret, caseId) => (secret ? `${caseId}.${createHmac("sha256", secret).update(`csat:${caseId}`).digest("hex").slice(0, 24)}` : null);
export function readCsatToken(secret, token) {
  const m = /^([A-Za-z0-9_-]{1,128})\.([0-9a-f]{24})$/.exec(String(token || ""));
  if (!m || !secret) return null;
  const want = Buffer.from(csatToken(secret, m[1]));
  const got = Buffer.from(String(token));
  return want.length === got.length && timingSafeEqual(want, got) ? m[1] : null;
}
