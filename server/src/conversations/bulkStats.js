/**
 * Bulk SMS / WhatsApp delivery and reply counters (functions/src/smsWebhooks.js recordBulkDelivery / recordBulkReply):
 * the recipient row counts once (delivery_status / replied), then jobs.stats and the drip batch go up by one.
 * Callers: the Twilio status webhook, the MSG91 delivery report, the Meta WhatsApp webhook (src/apps/fb/smsWebhooks.cjs),
 * inbound texts (saveInboundSms). All take a db (a pool or a transaction client) and never throw on missing rows.
 */
export const REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const bump = (field) => `jsonb_set(coalesce(stats, '{}'::jsonb), '{${field}}', to_jsonb(coalesce((stats->>'${field}')::int, 0) + 1))`;

async function bumpParent(db, recipient, field) {
  await db.query(`UPDATE jobs SET stats = ${bump(field)}, updated_at = now() WHERE id = $1`, [recipient.campaign_id]);
  if (Number(recipient.batch) > 0) {
    await db.query(`UPDATE bulk_action_batches SET ${field} = ${field} + 1, updated_at = now() WHERE id = $1`, [`${recipient.campaign_id}_b${recipient.batch}`]);
  }
}

/**
 * `activity`: the message as a document or a row (data.bulk_recipient_id / bulk_recipient_id). status: delivered |
 * undelivered | failed (anything else is ignored). -> true when counted now.
 */
export async function recordBulkDelivery(db, activity, status, errorCode = null) {
  const recipientId = activity?.bulk_recipient_id || activity?.data?.bulk_recipient_id || null;
  if (!recipientId) return false;
  const final = status === "delivered" ? "delivered" : status === "undelivered" || status === "failed" ? "undelivered" : null;
  if (!final) return false;
  const { rows } = await db.query(
    `UPDATE campaign_recipients SET delivery_status = $2, delivered = $3, delivered_at = CASE WHEN $3 THEN now() ELSE delivered_at END,
            delivery_error_code = $4, updated_at = now()
      WHERE id = $1 AND parent_collection = 'BulkAction' AND delivery_status IS NULL
      RETURNING campaign_id, batch`,
    [recipientId, final, final === "delivered", errorCode ? String(errorCode).slice(0, 40) : null],
  );
  if (!rows[0]) return false;
  await bumpParent(db, rows[0], final);
  return true;
}

/** The newest bulk text this contact got on this channel within 7 days, not replied yet -> replied (once). */
export async function recordBulkReply(db, { accountId, contactId, channel, now = Date.now() }) {
  if (!accountId || !contactId) return false;
  const ch = channel === "whatsapp" ? "whatsapp" : "sms";
  const { rows } = await db.query(
    `UPDATE campaign_recipients r SET replied = true, replied_at = to_timestamp($4 / 1000.0), updated_at = now()
      WHERE r.id = (SELECT id FROM campaign_recipients
                     WHERE sub_account_id = $1 AND contact_id = $2 AND channel = $3 AND parent_collection = 'BulkAction'
                       AND status = 'sent' AND NOT replied AND sent_at >= to_timestamp($5 / 1000.0)
                     ORDER BY sent_at DESC LIMIT 1 FOR UPDATE SKIP LOCKED)
        AND NOT r.replied
      RETURNING campaign_id, batch`,
    [accountId, contactId, ch, now, now - REPLY_WINDOW_MS],
  );
  if (!rows[0]) return false;
  await bumpParent(db, rows[0], "replied");
  return true;
}
