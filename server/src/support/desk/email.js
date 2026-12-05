/**
 * Email-to-case (Phase 3.2): mail to the support inbox (inbox.js) becomes a case, a reply threads onto its case.
 * Called by src/email/inbound.js for SES receiving and SendGrid Inbound Parse, with the e-mail as inbound.js parses it:
 *   { recipients, fromEmail, subject, text, html, messageId, inReplyTo, references, autoReply, senderVerified, files }
 *
 * Threading: the signed plus address of the case's Reply-To, else a Message-ID we stored (In-Reply-To / References),
 * else "[Case #N]" in the subject when the sender is the case's requester. A new case only for a sender whose agency's
 * plan includes cases (entitlement); everything else is dropped with an outcome (no auto-reply: no mail loops).
 * -> { outcome: case_created | case_reply | duplicate | auto_reply | not_entitled | unknown_sender | empty, caseId? }
 */
import { createRequire } from "node:module";
import { caseNumberInSubject, matchSupportRecipient } from "./inbox.js";

const require = createRequire(import.meta.url);
const H = require("../../liveChat/vendor/helpers.cjs");
const LM = require("../vendor/model.cjs");
const SM = require("../vendor/suggestionModel.cjs");

const CUSTOMER = (uid, name) => ({ type: "customer", uid: uid || null, name: name || null });
const ids = (v) => String(v || "").match(/<[^<>\s]{1,400}>/g) || [];

async function userByEmail(pool, email) {
  if (!email) return null;
  const { rows } = await pool.query("SELECT id FROM users WHERE email = $1 AND COALESCE(status, 'active') = 'active' ORDER BY id LIMIT 1", [email]);
  return rows[0]?.id || null;
}

async function findThread(pool, desk, match, email) {
  if (match?.caseId) {
    const c = await desk.findCase(match.caseId);
    if (c) return c;
  }
  const refs = [...ids(email.inReplyTo), ...ids(email.references)].slice(-20);
  if (refs.length) {
    const { rows } = await pool.query("SELECT case_id FROM support_case_emails WHERE message_id = ANY($1) ORDER BY created_at DESC LIMIT 1", [refs]);
    if (rows[0]) return desk.findCase(rows[0].case_id);
  }
  const n = caseNumberInSubject(email.subject);
  if (n && email.fromEmail) {
    const { rows } = await pool.query("SELECT * FROM support_cases WHERE number = $1 AND requester_email = $2", [n, email.fromEmail]);
    if (rows[0]) return rows[0];
  }
  return null;
}

export async function receiveSupportEmail(pool, { desk, inbox, getUserDoc }, email) {
  const match = matchSupportRecipient(inbox, email.recipients);
  if (!match) return { outcome: "not_support" };
  const from = LM.cleanEmail(email.fromEmail);
  if (!from || from.toLowerCase().split("@")[1] === inbox.domain) return { outcome: "unknown_sender" }; // never our own mail (loops)
  const messageId = String(email.messageId || "").slice(0, 500) || null;
  if (messageId) {
    const known = await pool.query("SELECT 1 FROM support_case_emails WHERE message_id = $1", [messageId]);
    if (known.rows[0]) return { outcome: "duplicate" };
  }
  if (email.autoReply) return { outcome: "auto_reply" };
  const body = H.stripQuotedReply(String(email.text || H.htmlToPlain(email.html || "")).slice(0, 50000)).trim().slice(0, LM.LIMITS.messageMax);
  const files = (email.files || []).filter((f) => !f.inline).length;
  const text = body || (files ? `(${files} attachment${files === 1 ? "" : "s"} - attachments are not kept on cases yet)` : "");
  if (!text) return { outcome: "empty" };
  const uid = await userByEmail(pool, from);
  const profile = uid ? await getUserDoc(pool, uid) : null;
  const name = (profile && SM.profileName(profile)) || from.split("@")[0];

  const existing = await findThread(pool, desk, match, email);
  if (existing) {
    try {
      await desk.assertCanReply(existing.id);
    } catch {
      // closed beyond the reopen window: a new case below (when the sender may open one)
      return newCase();
    }
    await desk.appendCustomerMessage(existing.id, { text, uid: existing.requester_uid || null, name });
    if (messageId) await pool.query("INSERT INTO support_case_emails (message_id, case_id, direction) VALUES ($1, $2, 'in') ON CONFLICT DO NOTHING", [messageId, existing.id]);
    await desk.onCustomerMessage(existing.id, CUSTOMER(existing.requester_uid, name), { skipLegacy: true, channel: "email" });
    return { outcome: "case_reply", caseId: existing.id };
  }
  return newCase();

  async function newCase() {
    if (!uid) return { outcome: "unknown_sender" };
    const ent = await desk.entitlementForProfile(profile, uid, null);
    if (!ent.capabilities.open_case) return { outcome: "not_entitled" };
    const subject = String(email.subject || "").replace(/^\s*((re|fwd?|aw):\s*)+/i, "").trim().slice(0, LM.LIMITS.subjectMax) || "(no subject)";
    const agencyId = profile?.agency_id || null;
    const agency = agencyId ? (await pool.query("SELECT name FROM agencies WHERE id = $1", [agencyId])).rows[0] : null;
    const requestId = await desk.createRequestDoc({
      subject, message: text, requester: { uid, name, email: from, role: profile?.role || "" }, agencyId, agencyName: agency?.name || "",
    });
    const c = await desk.openCase(requestId, { channel: "email", actor: CUSTOMER(uid, name), profile, verified: email.senderVerified !== false });
    if (messageId) await pool.query("INSERT INTO support_case_emails (message_id, case_id, direction) VALUES ($1, $2, 'in') ON CONFLICT DO NOTHING", [messageId, c.id]);
    return { outcome: "case_created", caseId: c.id };
  }
}
