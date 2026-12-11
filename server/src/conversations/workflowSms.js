/**
 * The conversations module's `sms` service for workflow steps (src/workflows/services.js contract):
 *   send({ accountId, contactId, to, from, message, mediaUrls, attachments (the same files, shown in the conversation),
 *          channel: "sms" | "whatsapp", idempotencyKey, workflow, internal })
 *     -> { id: MessageSid, to, from, status, provider: "twilio", recorded: true, activityId }
 *
 * Same path as a person's send (deliverSms): only numbers assigned to the sub-account or its default; a step's `from`
 * that is not one of them falls back to the default (the Firebase workflow rule); without one, the contact's
 * conversation number while it is still assigned; WhatsApp uses the configured WhatsApp sender. The message is written
 * to `activities` (outbound, data.automated = true, the workflow named), so it shows in Conversations and the status
 * webhook updates it; the step therefore does not write its own entry (`recorded: true`). Internal notifications
 * (`internal: true`, a text to a team member) are sent the same way and leave no conversation entry.
 *
 * Idempotent per key (message_send_keys, migration 102): the key is written BEFORE Twilio is called and closed with
 * the result after, so a step repeated after a crash returns the earlier result instead of texting again. A key left
 * "sending" (the process died during the Twilio call) is not sent blindly: the step fails with the Firebase
 * "interrupted" wording and a manual Retry (new key) sends it. A definite failure frees the key.
 */
import { withTx } from "../db/tx.js";
import { newId } from "../lib/ids.js";
import { getContact } from "../repo/contacts.js";
import { deliverSms, SendError } from "./send.js";
import * as repo from "./repo.js";

const contactName = (c) => (c ? `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || null : null);

function stepError(err) {
  const status = Number(err?.statusCode || 0);
  const twilioStatus = Number(err?.details?.status || 0);
  const e = new Error(String(err?.message || "SMS not sent.").replace(/\s+$/, ""));
  if (status === 429 || twilioStatus === 429 || twilioStatus >= 500) e.retryable = true;
  else e.isStepFailure = true;
  return e;
}

export function createWorkflowSmsService(cx) {
  return {
    idempotent: true,
    provider: "twilio",
    async send({ accountId, contactId = null, to, from = null, message, mediaUrls = [], attachments = [], channel = "sms", idempotencyKey = null, workflow = null, internal = false }) {
      const key = idempotencyKey ? String(idempotencyKey).slice(0, 300) : null;
      if (key) {
        const ins = await cx.pool.query(
          "INSERT INTO message_send_keys (key, sub_account_id) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING RETURNING key", [key, accountId]);
        if (!ins.rowCount) {
          const { rows: [k] } = await cx.pool.query("SELECT status, result FROM message_send_keys WHERE key = $1", [key]);
          if (k?.status === "sent" && k.result) return { ...k.result, recorded: true, repeated: true };
          const e = new Error("Run was interrupted while this message was being sent. It was not sent again automatically to avoid a duplicate - use Retry to send it.");
          e.isStepFailure = true;
          throw e;
        }
      }
      const free = () => (key ? cx.pool.query("DELETE FROM message_send_keys WHERE key = $1 AND status = 'sending'", [key]).catch(() => {}) : null);

      let contact = null;
      if (contactId && !internal) {
        const row = await getContact(cx.pool, accountId, String(contactId));
        if (row) contact = { ...(row.extra || {}), ...row, name: contactName(row) };
      }
      const isWa = channel === "whatsapp";
      const rawTo = String(to || "").trim();
      const target = isWa && !rawTo.startsWith("whatsapp:") ? `whatsapp:${rawTo}` : rawTo;
      let sent;
      try {
        sent = await deliverSms(cx, accountId, { to: target, from: isWa ? null : from || null, message, mediaUrls, fallbackFrom: true, contact, originKey: key });
      } catch (err) {
        await free();
        throw err instanceof SendError || err?.statusCode || err?.name === "InputError" ? stepError(err) : err;
      }
      const shownTo = sent.formattedTo.replace("whatsapp:", "");
      const provider = sent.provider || "twilio";
      const result = { id: sent.sid, to: sent.formattedTo, from: sent.formattedFrom, status: sent.queued ? "queued" : "sent", twilio_status: sent.status || null, provider };
      const label = workflow?.name ? `Automation: ${workflow.name}` : "Automation";
      await withTx(cx.pool, { type: "workflow", id: workflow?.id || null, run_id: workflow?.run_id || null, source: "workflow" }, async (db) => {
        let activityId = null;
        if (!internal) {
          const { rows: [sub] } = await db.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [accountId]);
          const row = await repo.insertActivity(db, {
            id: newId(), sub_account_id: accountId, agency_id: sub?.agency_id || null, contact_id: contact?.id || null,
            type: isWa ? "whatsapp" : "sms", direction: "outbound", status: sent.queued ? "queued" : "sent",
            title: `${isWa ? "WhatsApp" : "SMS"} Sent to ${shownTo}`, body: String(message || ""),
            from_number: sent.formattedFrom, to_number: sent.formattedTo, provider_sid: sent.sid, sender_id: null,
            data: {
              contact_name: contact?.name || shownTo, owner_email: "", owner_name: label, sender_name: label, sender_email: "",
              provider, sent_via: "vps", automated: true, from_source: sent.fromSource,
              ...(attachments.length ? { attachments } : {}),
              ...(provider === "msg91" ? { dlt_template_id: sent.dlt?.template_id || null, ...(sent.queued ? { queued_until: sent.send_after } : {}) } : {}),
              ...(workflow?.id ? { automation_id: workflow.id, automation_name: workflow.name || "", automation_run_id: workflow.run_id || null } : {}),
            },
          });
          activityId = row.id;
        }
        result.activityId = activityId;
        if (key) await db.query("UPDATE message_send_keys SET status = 'sent', activity_id = $2, result = $3, updated_at = now() WHERE key = $1", [key, activityId, JSON.stringify(result)]);
      });
      return { ...result, recorded: !internal };
    },
  };
}
