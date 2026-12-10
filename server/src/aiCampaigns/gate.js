/**
 * The check every text of an AI campaign passes right before it is sent (conversations/bulk.js runChunk): the campaign
 * must still run and this contact must still be waiting for this very step. It also hands over the AI-written text.
 *   -> { skip: reason } never send | { deferMs } come back later | { text } send (text null: the job's own message)
 * It never touches the job row: the runner holds that row locked while the chunk runs.
 */
import { SEND_FAILURE_LIMIT, GEN_ATTEMPTS, stepMode } from "./model.js";

const PAUSED_WAIT_MS = 60000;
const WRITING_WAIT_MS = 4000;

export async function pauseCampaign(db, id, reason) {
  const { rowCount } = await db.query(
    "UPDATE ai_campaigns SET status = 'paused', pause_reason = $2, updated_at = now() WHERE id = $1 AND status IN ('scheduled', 'running')",
    [id, reason],
  );
  return rowCount > 0;
}

export async function campaignGate(pool, job, row) {
  const { id, step } = job.params.ai_campaign;
  const { rows: [c] } = await pool.query(
    `SELECT c.status, c.params, c.resumed_at, cc.state, cc.gen_attempts, cc.texts ->> $4::text AS text
       FROM ai_campaigns c LEFT JOIN ai_campaign_contacts cc ON cc.campaign_id = c.id AND cc.contact_id = $2
      WHERE c.id = $1 AND c.sub_account_id = $3`,
    [id, row.contact_id, job.sub_account_id, String(step)],
  );
  if (c?.status === "paused") return { deferMs: PAUSED_WAIT_MS };
  if (!c?.state || !["scheduled", "running"].includes(c.status)) return { skip: "campaign_ended" };
  if (c.state !== (step === 0 ? "pending" : "active")) return { skip: c.state === "engaged" ? "replied" : c.state === "skipped" ? "already_talking" : "campaign_ended" };

  // the last few sends all failed: stop and let a person look (counted from the last Start / Resume)
  const { rows: last } = await pool.query(
    "SELECT status FROM campaign_recipients WHERE campaign_id = $1 AND status IN ('sent', 'failed') AND claimed_at > coalesce($2::timestamptz, '-infinity') ORDER BY claimed_at DESC LIMIT $3",
    [job.id, c.resumed_at, SEND_FAILURE_LIMIT],
  );
  if (last.length >= SEND_FAILURE_LIMIT && last.every((r) => r.status === "failed")) {
    await pauseCampaign(pool, id, "send_failures");
    return { deferMs: PAUSED_WAIT_MS };
  }
  if (c.status === "scheduled") await pool.query("UPDATE ai_campaigns SET status = 'running', updated_at = now() WHERE id = $1 AND status = 'scheduled'", [id]);
  if (stepMode(c.params, step) !== "ai" || c.text) return { text: c.text || null };
  return c.gen_attempts >= GEN_ATTEMPTS ? { skip: "ai_failed" } : { deferMs: WRITING_WAIT_MS };
}
