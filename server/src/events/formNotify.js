/**
 * Staff notification email of a form / survey submission (functions/src/sites/api.js "staff notification").
 *
 * One owner: the email dispatcher in the worker (src/email/dispatcher.js step 8 -> sendFormNotifications below).
 *   - the public submit route stores the submission with notification = "pending" when the form lists notify_emails
 *   - the outbox handler here (form_submission.created) only wakes the dispatcher (NOTIFY crm_email); it sends nothing
 *   - the dispatcher claims pending rows (pending -> sending, COMMITTED before any send), sends one email per address
 *     through the one email service (src/email/service.js: suppression list, quota, pacing) with the idempotency key
 *     form:<submission>:<address>, and records what really happened: "sent", or "failed" with the reason
 *   - a row left in "sending" by a worker that died is claimed again after the stale time; the keys make every address
 *     go at most once (a sent one answers "duplicate", one cut off mid-send is not resent and fails "interrupted")
 *   - throttling / quota: back to "pending" for a later tick. Anything else is not retried, like Firebase.
 * A failure never fails the visitor's submission. Reply-To = the visitor's email.
 */
import { automatedSendsOff } from "../workflows/services.js";
import * as F from "../lib/formModel.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const oneLine = (s) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();

/** -> { subject, text, html } (everything in it was typed by a visitor: escaped). */
export function notificationEmail({ formName, rows, contactName = "", pageUrl = "", url = "" }) {
  const name = oneLine(formName) || "Form";
  const subject = oneLine(`New submission: ${name}${contactName ? ` from ${contactName}` : ""}`).slice(0, 200);
  const lines = rows.map((r) => `${oneLine(r.label)}: ${F.formatValue(r.value)}`);
  const text = [`A new submission arrived on "${name}".`, "", ...lines, ...(pageUrl ? ["", `Page: ${pageUrl}`] : []), ...(url ? ["", `View Submission: ${url}`] : [])].join("\n");
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
<h2 style="font-size:18px">New submission: ${esc(name)}</h2><p>A new submission arrived on "${esc(name)}".</p>
<table style="border-collapse:collapse">${rows.map((r) => `<tr><td style="padding:4px 12px 4px 0;color:#555;vertical-align:top">${esc(r.label)}</td><td style="padding:4px 0">${esc(F.formatValue(r.value))}</td></tr>`).join("")}</table>
${pageUrl ? `<p style="color:#777">Page: ${esc(pageUrl)}</p>` : ""}${url ? `<p><a href="${esc(url)}">View Submission</a></p>` : ""}</div>`;
  return { subject, text, html };
}

const STALE_MS = 10 * 60 * 1000;
const GIVE_UP_MS = 24 * 3600 * 1000;

/** The message of one submission row (form_submissions) -> { to: [addresses], msg, replyTo }. */
async function buildNotification(pool, s, appUrl) {
  const { rows: [form] } = await pool.query("SELECT name, settings FROM forms WHERE id = $1 AND sub_account_id = $2", [s.form_id, s.sub_account_id]);
  const to = form ? F.notifyEmails({ settings: form.settings }) : [];
  let contactName = "";
  if (s.contact_id) {
    const { rows: [c] } = await pool.query("SELECT first_name, last_name, email FROM contacts WHERE sub_account_id = $1 AND id = $2", [s.sub_account_id, s.contact_id]);
    contactName = c ? [c.first_name, c.last_name].filter(Boolean).join(" ").trim() || c.email || "" : "";
  }
  const base = String(appUrl || "").replace(/\/+$/, "");
  const url = base ? `${base}/account/${encodeURIComponent(s.sub_account_id)}/${s.contact_id ? `contacts/${encodeURIComponent(s.contact_id)}` : "sites?tab=forms"}` : "";
  const msg = notificationEmail({ formName: s.form_name || form?.name, rows: Array.isArray(s.answers_labelled) ? s.answers_labelled : [], contactName, pageUrl: s.page?.url || "", url });
  const replyTo = F.EMAIL_RE.test(String(s.email || "")) ? String(s.email).toLowerCase() : null;
  return { to, msg, replyTo };
}

/**
 * Dispatcher step: claims up to `limit` pending submissions and sends their notifications. -> number of rows handled.
 * `email` is the email service (null = SES not set up: the rows fail with that reason, like Firebase without a sender).
 */
export async function sendFormNotifications({ pool, email, appUrl = process.env.APP_ORIGIN || process.env.PUBLIC_BASE_URL || "", env = process.env, limit = 10, staleMs = STALE_MS, log = () => {} }) {
  const { rows } = await pool.query(
    `UPDATE form_submissions f SET notification = 'sending', notification_at = now() FROM (
       SELECT id FROM form_submissions
        WHERE notification = 'pending' OR (notification = 'sending' AND notification_at < now() - make_interval(secs => $2::double precision / 1000))
        ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED) x
      WHERE f.id = x.id RETURNING f.*`,
    [limit, staleMs],
  );
  const done = async (id, status, reason = null) => pool.query("UPDATE form_submissions SET notification = $2, notification_error = $3, notification_at = now() WHERE id = $1", [id, status, reason ? String(reason).slice(0, 500) : null]);
  let n = 0;
  for (const s of rows) {
    n++;
    try {
      if (automatedSendsOff(env)) { await done(s.id, "failed", "Notification emails are turned off in this environment (staging)."); continue; }
      if (!email) { await done(s.id, "failed", "Email sending is not set up on the VPS (Amazon SES)."); continue; }
      const { to, msg, replyTo } = await buildNotification(pool, s, appUrl);
      if (!to.length) { await done(s.id, "failed", "The form has no notification addresses any more."); continue; }
      const results = await Promise.allSettled(to.map((address) => email.send({
        accountId: s.sub_account_id, to: address, ...msg, replyTo, category: "form", tags: { category: "form" }, idempotencyKey: `form:${s.id}:${String(address).toLowerCase()}`,
      })));
      const failed = results.filter((r) => r.status === "rejected").map((r) => r.reason);
      const later = failed.filter((e) => e?.retryable);
      const tooOld = Date.now() - new Date(s.created_at).getTime() > GIVE_UP_MS;
      if (later.length && !tooOld) {
        // throttled / quota: the addresses that went out answer "duplicate" next time
        await pool.query("UPDATE form_submissions SET notification = 'pending', notification_error = $2 WHERE id = $1", [s.id, String(later[0].message || "").slice(0, 500)]);
        break;
      }
      if (failed.length) log(`form ${s.form_id}: ${failed.length} of ${to.length} notification(s) not sent: ${failed[0]?.message}`);
      if (failed.length === to.length) await done(s.id, "failed", failed[0]?.message || "Email not sent.");
      else await done(s.id, "sent");
    } catch (err) {
      log(`form notification ${s.id}: ${err.message}`);
      await done(s.id, "failed", err.message).catch(() => {});
    }
  }
  return n;
}

/** Outbox handler (form_submission.created): wakes the email dispatcher; it never sends. */
export function formNotifyHandler() {
  return {
    name: "form_notify",
    topics: ["form_submission.created"],
    async handle(ev, tx) {
      if ((ev.after || {}).notification !== "pending") return;
      await tx.query("SELECT pg_notify('crm_email', $1)", [`form:${ev.entity_id || ev.after?.id || ""}`]);
    },
  };
}
