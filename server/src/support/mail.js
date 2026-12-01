/**
 * The e-mails of customer support and the suggestions board on the VPS, sent through the one VPS send path
 * (src/email/service.js, Amazon SES, the platform sender EMAIL_FROM: no-reply@frannest.com):
 *
 *   supportMailer({ email, env })       the `mailer` of vendor/service.cjs (functions/src/support/api.js mailSupport):
 *                                       a new request to the support address (platform_config.support_contact.email,
 *                                       Reply-To the requester) and the "We got your request" copy to the requester
 *                                       (Reply-To the support address). Same template (lib/emailLayout renderEmail,
 *                                       platform brand), same subjects and texts.
 *   notificationSender({ email })       the `send` of notifyEmail.cjs createNotificationMailer (the minute job of
 *                                       functions/src/lib/notifyEmail.js): answers and status changes to the requester
 *                                       (support_reply / support_status) and changes to the followers of a suggestion
 *                                       (suggestion_update / suggestion_answer), with the people's e-mail switches,
 *                                       digest window and retries of the Firebase version.
 * Firebase sent nothing when the platform had no sender (platformEmailSettings()); here: when SES is not set up
 * (email service null) nothing is sent and nothing fails.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { renderEmail, platformBrand, subjectLine } = require("../calendars/vendor/emailLayout.cjs");
const { appOrigin } = require("../apps/fb/appUrls.cjs");

const appUrl = (env, path) => `${appOrigin(env)}${path}`;

/** -> mailer(message) for createSupportService, or null without an e-mail service (as Firebase without a sender). */
export function supportMailer({ email, env = process.env } = {}) {
  if (!email) return null;
  return async function mailSupport({ to, subject, title, intro, blocks, button, replyTo }) {
    const brand = platformBrand();
    await email.send({
      accountId: null, to, subject: subjectLine(subject), category: "support", fromName: brand.name || undefined, ...(replyTo ? { replyTo } : {}),
      ...renderEmail({ title, intro, blocks, brand, button: { label: button.label, url: appUrl(env, button.path) } }),
    });
  };
}

/**
 * notifyEmail's message { to, subject, html, text, category, platformSender | subAccountId, senderName } -> the VPS
 * send. Platform e-mails go out without a workspace (the platform sender, never metered); one about a workspace is
 * sent for it (its suppression list, its verified sender name) as Firebase did.
 */
export function notificationSender({ email }) {
  return async function send(message) {
    if (!email) {
      const err = new Error("E-mail is not set up on this server.");
      err.code = "failed-precondition"; // notifyEmail: "not_allowed", skipped (not retried)
      throw err;
    }
    const accountId = message.platformSender ? null : message.subAccountId || null;
    await email.send({
      accountId, to: message.to, subject: message.subject, html: message.html, text: message.text, category: "notification", skipSuppression: !accountId,
      fromName: message.senderName || (accountId ? undefined : platformBrand().name || undefined),
    });
  };
}
