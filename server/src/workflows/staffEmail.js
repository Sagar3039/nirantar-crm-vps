/**
 * The email copy of a bell entry (staff_notifications row): heading, line and an "Open in Inasuitcase" button on the
 * layout every other notification email uses, for the email dispatcher (staff_notifications.email_status = 'pending').
 * Links: the bell's "/account/..." path on the app's address (APP_ORIGIN, else the product's own: brand.cjs appUrl).
 */
import { createRequire } from "node:module";
import { BRAND } from "../lib/brand.js";

const require = createRequire(import.meta.url);
const { renderEmail, subjectLine } = require("../calendars/vendor/emailLayout.cjs");
const { appOrigin } = require("../apps/fb/appUrls.cjs");

/** staff_notifications row -> { subject, text, html } */
export function staffEmail(n, env = process.env) {
  const origin = appOrigin({ APP_ORIGIN: env.APP_ORIGIN }) || BRAND.appUrl;
  const link = String(n.link || "");
  const url = /^https?:\/\//i.test(link) ? link : /^\/(?![/\\])/.test(link) ? `${origin}${link}` : `${origin}/dashboard`;
  const title = n.title || "Notification";
  const settings = `${origin}${n.sub_account_id ? `/account/${n.sub_account_id}` : ""}/notifications#preferences`;
  return {
    subject: subjectLine(title),
    ...renderEmail({
      title,
      intro: String(n.body || "").split(/\n{2,}/),
      button: { label: `Open in ${BRAND.name}`, url },
      footer: ["You get this email because of your notification settings.", { label: "Change your email notifications", url: settings }],
      brand: { name: n.sub_account_name || BRAND.name },
    }),
  };
}
