/**
 * Conversations reads the pages made straight from Firestore, on the VPS:
 *
 *   GET /accounts/:a/conversations/stats   { sent, received, last7 }  (Analytics; was getCountFromServer on Activity)
 *     sent / received: customer messages (inbox types without internal notes) by direction; last7: every inbox
 *     message (notes too) of the last 7 days, like the Firestore page.
 *   GET /accounts/:a/message-extras        { recipient, origin }      (Message info: was CampaignRecipient / BulkAction /
 *     ?recipient_id | campaign_id + contact_id, bulk_action_id          Campaign document reads, src/lib/messageInfo.js)
 *     recipient: the e-mail's campaign_recipients row as the CampaignRecipient document; origin: { kind: bulk | campaign,
 *     id, name } of what sent it.
 */
import { isId } from "../lib/ids.js";

const INBOX = ["sms", "whatsapp", "email", "call", "note", "live_chat", "facebook", "instagram"];
const CUSTOMER = INBOX.filter((t) => t !== "note");
const HIDDEN = new Set(["unsub_token", "claimed_at", "claimed_by", "links", "extra"]);
const iso = (v) => (v instanceof Date ? v.toISOString() : v);

/** campaign_recipients row -> the CampaignRecipient document fields (bulk: true for a bulk action's recipient). */
export function recipientDocOf(r) {
  if (!r) return null;
  const out = { ...(r.extra || {}) };
  for (const [k, v] of Object.entries(r)) if (!HIDDEN.has(k)) out[k] = iso(v);
  out.bulk = r.parent_collection === "BulkAction" || out.bulk === true;
  return out;
}

export function conversationStatsRoutes(api, { pool, guard }) {
  const VIEW = { module: "conversations", action: "view" };

  api.get("/accounts/:accountId/conversations/stats", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE type = ANY ($2::text[]))::int AS total,
              count(*) FILTER (WHERE type = ANY ($2::text[]) AND direction = 'inbound')::int AS received,
              count(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS last7
         FROM activities WHERE sub_account_id = $1 AND type = ANY ($3::text[])`,
      [ctx.accountId, CUSTOMER, INBOX],
    );
    const r = rows[0];
    return { sent: r.total - r.received, received: r.received, last7: r.last7 };
  });

  api.get("/accounts/:accountId/message-extras", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const q = req.query || {};
    const id = (v) => (v && isId(String(v)) ? String(v) : null);
    let recipient = null;
    if (id(q.recipient_id)) {
      recipient = (await pool.query("SELECT * FROM campaign_recipients WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, id(q.recipient_id)])).rows[0] || null;
    } else if (id(q.campaign_id) && id(q.contact_id)) {
      recipient = (await pool.query("SELECT * FROM campaign_recipients WHERE sub_account_id = $1 AND campaign_id = $2 AND contact_id = $3 ORDER BY created_at DESC LIMIT 1",
        [ctx.accountId, id(q.campaign_id), id(q.contact_id)])).rows[0] || null;
    }
    const rec = recipientDocOf(recipient);
    const job = async (jid) => (jid ? (await pool.query("SELECT id, title FROM jobs WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, jid])).rows[0] || null : null);
    let origin = null;
    const bulkId = id(q.bulk_action_id) || (id(q.campaign_id) && rec?.bulk ? id(q.campaign_id) : null);
    if (bulkId) {
      const a = await job(bulkId);
      origin = { kind: "bulk", id: bulkId, name: a?.title || "" };
    } else if (id(q.campaign_id)) {
      const a = await job(id(q.campaign_id));
      if (a) origin = { kind: "bulk", id: a.id, name: a.title || "" };
      else {
        const c = (await pool.query("SELECT name FROM campaigns WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, id(q.campaign_id)])).rows[0];
        origin = { kind: "campaign", id: id(q.campaign_id), name: c?.name || "" };
      }
    }
    return { recipient: rec, origin };
  });
}
