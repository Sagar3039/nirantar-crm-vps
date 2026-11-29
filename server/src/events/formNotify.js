/**
 * Staff notification email of a form / survey submission (functions/src/sites/api.js "staff notification"): the
 * public submit route stores the submission with notification = "pending" when the form lists notify_emails; this
 * outbox handler (form_submission.created) sends one email per address through the same email service the workflow
 * steps use (Amazon SES, src/workflows/ses.js: WORKFLOW_EMAIL_FROM + AWS keys from /etc/nirantar/*api.env), with
 * Reply-To = the visitor's email, and records what really happened: "sent", or "failed" with the reason.
 * A failure never fails the event (the visitor's submission is saved either way); it is not retried, like Firebase.
 */
import { automatedSendsOff, workflowServices } from "../workflows/services.js";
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

export function formNotifyHandler({ email = null, appUrl = process.env.PUBLIC_BASE_URL || "", log = () => {} } = {}) {
  return {
    name: "form_notify",
    topics: ["form_submission.created"],
    async handle(ev, tx) {
      const s = ev.after || {};
      if (s.notification !== "pending") return;
      const { rows: [form] } = await tx.query("SELECT name, settings, data FROM forms WHERE id = $1 AND sub_account_id = $2", [s.form_id, ev.sub_account_id]);
      const to = form ? F.notifyEmails({ settings: form.settings }) : [];
      let status = "sent";
      let reason = null;
      const service = email || workflowServices().email;
      if (!email && automatedSendsOff()) { status = "failed"; reason = "Notification emails are turned off in this environment (staging)."; }
      else if (!to.length) { status = "failed"; reason = "The form has no notification addresses any more."; }
      else {
        let contactName = "";
        if (s.contact_id) {
          const { rows: [c] } = await tx.query("SELECT first_name, last_name, email FROM contacts WHERE sub_account_id = $1 AND id = $2", [ev.sub_account_id, s.contact_id]);
          contactName = c ? [c.first_name, c.last_name].filter(Boolean).join(" ").trim() || c.email || "" : "";
        }
        const base = String(appUrl || "").replace(/\/+$/, "");
        const url = base ? `${base}/account/${encodeURIComponent(ev.sub_account_id)}/${s.contact_id ? `contacts/${encodeURIComponent(s.contact_id)}` : "sites?tab=forms"}` : "";
        const msg = notificationEmail({ formName: s.form_name || form?.name, rows: Array.isArray(s.answers_labelled) ? s.answers_labelled : [], contactName, pageUrl: s.page?.url || "", url });
        const replyTo = F.EMAIL_RE.test(String(s.email || "")) ? String(s.email).toLowerCase() : null;
        const results = await Promise.allSettled(to.map((address) => service.send({
          accountId: ev.sub_account_id, to: address, ...msg, replyTo, tags: { category: "form" }, idempotencyKey: `form:${s.id}:${address}`,
        })));
        const failed = results.filter((r) => r.status === "rejected");
        if (failed.length) log(`form ${s.form_id}: ${failed.length} of ${to.length} notification(s) not sent: ${failed[0].reason?.message}`);
        if (failed.length === to.length) { status = "failed"; reason = String(failed[0].reason?.message || "Email not sent.").slice(0, 500); }
      }
      await tx.query("UPDATE form_submissions SET notification = $2, notification_error = $3, notification_at = now() WHERE id = $1", [s.id, status, reason]);
    },
  };
}
