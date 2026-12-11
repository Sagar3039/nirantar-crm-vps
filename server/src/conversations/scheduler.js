/**
 * Scheduled-send runner on the worker (port of functions/src/conversations/scheduled.js sendScheduledMessages, which
 * runs every minute). Claims due rows (scheduled -> sending, FOR UPDATE SKIP LOCKED: two workers never send one
 * twice) and sends each through the SAME path as a live send (send.performSmsSend: DND, sender numbers, attachments,
 * the outbound message with scheduled_message_id). The author's access is checked again at send time.
 * An email goes through the composer's email send (records/conversationEmail.js createConversationEmailSender).
 *
 *   createScheduledRunner({ cx, sendEmail, log }) -> { runOnce(), start({ everyMs }), stop() }
 */
import { lastActivityHandler } from "../events/handlers.js";
import { automatedSendsOff } from "../workflows/services.js";
import { checkAccountAccess, checkActiveUser } from "../auth/permissions.js";
import * as tenancy from "../repo/tenancy.js";
import { sendRefusal } from "./access.js";
import * as repo from "./repo.js";
import { performSmsSend } from "./send.js";

const MAX_RATE_LIMITED = 60;
const STUCK_MINUTES = 15;

export function createScheduledRunner({ cx, sendEmail = null, log = () => {}, env = process.env }) {
  let timer = null;
  let stopped = false;
  let running = null;

  async function sendOne(msg) {
    const [profile, sub] = await Promise.all([tenancy.getUserDoc(cx.pool, msg.created_by), tenancy.getSubAccountDoc(cx.pool, msg.sub_account_id)]);
    const uid = msg.created_by;
    const ok = profile && checkActiveUser({ uid }, profile).ok && checkAccountAccess({ uid, profile, accountId: msg.sub_account_id, subAccount: sub }).ok
      && !sendRefusal(profile, uid, msg.sub_account_id, msg.channel, sub);
    if (!ok) throw Object.assign(new Error("The person who scheduled this message is inactive or can no longer message this sub-account."), { code: "permission-denied" });
    if (msg.channel === "email") {
      if (!sendEmail) throw Object.assign(new Error("E-mail sending isn't set up on the server yet."), { code: "unavailable" });
      const sent = await sendEmail({
        uid, profile, token: { uid, email: profile.email || msg.created_by_email || "" }, accountId: msg.sub_account_id, subAccount: sub,
        actor: { type: "user", id: uid, name: msg.created_by_name || null, source: "scheduled" },
      }, {
        senderName: msg.created_by_name, ...(msg.data?.email_options || {}), to: msg.to_address, subject: msg.subject, text: msg.body, contactId: msg.contact_id,
        attachments: msg.attachments || [], idempotencyKey: `scheduled:${msg.id}`,
      }, { scheduledMessageId: msg.id });
      return sent.activityId || null;
    }
    const res = await performSmsSend(cx, msg.sub_account_id, { uid, profile, token: { email: profile.email || msg.created_by_email || "" } }, {
      contactId: msg.contact_id, attachments: msg.attachments || [], senderName: msg.created_by_name, scheduledMessageId: msg.id,
      to: msg.channel === "whatsapp" ? `whatsapp:${String(msg.to_address).replace(/^whatsapp:/, "")}` : msg.to_address,
      from: msg.channel === "sms" ? msg.from_number || undefined : undefined, message: msg.body,
    }, { subAccount: sub });
    return res.activityId || null;
  }

  async function runOnce({ now = new Date() } = {}) {
    const out = { sent: 0, failed: 0, retried: 0 };
    // Staging (AUTOMATED_SENDS=off): scheduled messages stay scheduled and are never sent from here.
    if (automatedSendsOff(env)) return { ...out, off: true };
    // A row left "sending" by a worker that died: it may or may not have gone out, so it fails (never sent twice).
    await cx.pool.query(
      `UPDATE scheduled_messages SET status = 'failed', error = 'The send was interrupted; check the conversation before sending it again.', failed_at = now(), updated_at = now()
        WHERE status = 'sending' AND claimed_at < now() - make_interval(mins => $1)`,
      [STUCK_MINUTES],
    );
    const due = await repo.claimDueScheduled(cx.pool, { now });
    for (const msg of due) {
      try {
        const activityId = await sendOne(msg);
        await cx.pool.query("UPDATE scheduled_messages SET status = 'sent', sent_at = now(), activity_id = $2, error = NULL, updated_at = now() WHERE id = $1", [msg.id, activityId]);
        out.sent++;
      } catch (err) {
        const later = err?.retryable === true || (err?.code === "resource-exhausted" && /^too many /i.test(String(err.message)));
        if (later && msg.rate_limited < MAX_RATE_LIMITED) {
          await cx.pool.query("UPDATE scheduled_messages SET status = 'scheduled', claimed_at = NULL, rate_limited = rate_limited + 1, updated_at = now() WHERE id = $1", [msg.id]);
          out.retried++;
          continue;
        }
        await cx.pool.query("UPDATE scheduled_messages SET status = 'failed', error = $2, failed_at = now(), updated_at = now() WHERE id = $1", [msg.id, String(err?.message || "Failed to send").slice(0, 500)]);
        out.failed++;
      }
    }
    return out;
  }

  return {
    runOnce,
    start({ everyMs = 20000 } = {}) {
      const tick = async () => {
        if (stopped) return;
        running = runOnce().then((r) => { if (r.sent || r.failed || r.retried) log(`scheduled messages: ${JSON.stringify(r)}`); }).catch((e) => log(`scheduled messages failed: ${e.message}`));
        await running;
        running = null;
        if (!stopped) timer = setTimeout(tick, everyMs);
      };
      tick();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      if (running) await running;
    },
  };
}

/** Kept for callers of the old name: last activity is one handler for every Activity row (events/handlers.js). */
export const messageLastActivityHandler = lastActivityHandler;

/** Hourly: SmsInboundSeen markers past their 120 days, webhook receipts older than 2 days. */
export async function conversationsHousekeeping(pool) {
  const seen = await pool.query("DELETE FROM sms_inbound_seen WHERE expires_at < now()");
  const receipts = await pool.query("DELETE FROM webhook_receipts WHERE created_at < now() - interval '2 days'");
  return { seenMarkers: seen.rowCount, webhookReceipts: receipts.rowCount };
}
