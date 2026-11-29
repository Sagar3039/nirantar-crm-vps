/**
 * Outbox handlers of the memberships module (worker process; registration line in worker.js):
 *
 *   membership_welcome   member_access.created / .updated whose welcome_email.status is "pending" (a new grant asked
 *                        for its welcome e-mail): composes it (email.js) and sends it through the email service
 *                        (SES; idempotency key = grant + queue time), then records { status: sent | failed, at, ... }.
 *                        AUTOMATED_SENDS=off (staging) -> "failed" with the reason, nothing sent.
 *   membership_payments  the billing module's payment events (602_payments.sql triggers): outbox "payment.*" rows of
 *                        pay_transactions and "subscription.*" rows of pay_subscriptions (the PayTransaction /
 *                        PaySubscription document in `doc`: source, source_id, mode, customer_email, customer_name,
 *                        disputed_at / dispute_status, first_transaction_id). A succeeded payment-link
 *                        payment grants the offers on that link; refunded / disputed / cancelled revokes what it paid for.
 *                        The billing module may instead call repo.handlePaymentWrite / onSubscriptionWrite in its own
 *                        transaction; both paths are idempotent.
 * Plus the site-conversion handler for form submissions made on a site page (form_submission.created with
 * page.site_id / page.page_id): one conversion per submission (Firebase: per browser session).
 */
import { automatedSendsOff, workflowServices } from "../workflows/services.js";
import { recordSiteEvent } from "../sites/repo.js";
import { sitesConfig } from "../sites/config.js";
import { composeMemberEmail, memberEmailContext } from "./email.js";
import { handlePaymentWrite, onSubscriptionWrite } from "./repo.js";

export function membershipWelcomeHandler({ email = null, origin = sitesConfig().origin, log = () => {}, env = process.env } = {}) {
  return {
    name: "membership_welcome",
    topics: ["member_access.created", "member_access.updated"],
    async handle(ev, tx) {
      if (ev.after?.welcome_email?.status !== "pending") return;
      const { rows: [g] } = await tx.query("SELECT * FROM member_access WHERE id = $1 FOR UPDATE", [ev.entity_id]);
      if (!g || g.welcome_email?.status !== "pending" || g.status !== "active") return; // sent by an earlier event, or revoked meanwhile
      const at = new Date().toISOString();
      let result;
      const service = email || workflowServices({}, env).email;
      if (!email && automatedSendsOff(env)) result = { status: "failed", error: "Welcome emails are turned off in this environment (AUTOMATED_SENDS=off, staging).", at };
      else {
        try {
          const info = await memberEmailContext(tx, { accountId: g.sub_account_id, memberId: g.member_id, origin });
          if (!info) throw new Error("The member no longer exists.");
          const { rows: [offer] } = await tx.query("SELECT * FROM offers WHERE id = $1 AND sub_account_id = $2", [g.offer_id, g.sub_account_id]);
          const msg = composeMemberEmail({ kind: "welcome", offer: offer || { name: g.offer_name }, ctx: info.ctx });
          await service.send({
            accountId: g.sub_account_id, to: info.member.email, ...msg, fromName: info.ctx.accountName || undefined, tags: { category: "membership" },
            idempotencyKey: `member_welcome:${g.id}:${g.welcome_email.queued_at || ""}`,
          });
          result = { status: "sent", at, link: "portal", delivery: "platform_email" };
        } catch (err) {
          log(`welcome email for grant ${g.id} not sent: ${err?.message}`);
          result = { status: "failed", error: String(err?.message || "Email failed").slice(0, 300), at };
        }
      }
      await tx.query("UPDATE member_access SET welcome_email = $2 WHERE id = $1", [g.id, JSON.stringify(result)]);
    },
  };
}

/** A pay_transactions / pay_subscriptions row (602_payments.sql: columns + the PayTransaction document in `doc`) -> the document. */
export const payDoc = (row) => (row ? { ...(row.doc || {}), id: row.id, status: row.status, account_id: row.doc?.account_id || row.sub_account_id, sub_account_id: row.sub_account_id } : null);

export function membershipPaymentHandler({ log = () => {} } = {}) {
  return {
    name: "membership_payments",
    topics: ["payment.created", "payment.updated", "subscription.created", "subscription.updated"],
    async handle(ev, tx) {
      const before = payDoc(ev.before);
      const after = payDoc(ev.after);
      if (ev.entity_type === "subscription") {
        await onSubscriptionWrite(tx, ev.entity_id, before, after);
        return;
      }
      const out = await handlePaymentWrite(tx, before, after, ev.entity_id, { subscriptionId: after?.subscription_id || null });
      if (out.failures.length) log(`payment ${ev.entity_id}: ${out.failures.length} offer(s) not granted: ${out.failures[0].reason}`);
    },
  };
}

export const siteConversionHandler = {
  name: "site_conversion",
  topics: ["form_submission.created"],
  async handle(ev, tx) {
    const p = ev.after?.page || {};
    if (!p.site_id || !p.page_id) return;
    await recordSiteEvent(tx, { accountId: ev.sub_account_id, siteId: p.site_id, pageId: p.page_id, sessionId: `sub_${ev.entity_id}`.slice(0, 128), event: "conversion" });
  },
};

export function membershipEventHandlers(opts = {}) {
  return [membershipWelcomeHandler(opts), membershipPaymentHandler(opts), siteConversionHandler];
}
