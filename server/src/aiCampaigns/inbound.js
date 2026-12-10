/**
 * Replies to an AI campaign. The campaign's own agent answers through the existing agent engine (aiAgents/index.js
 * hands it the agent to use); this file only decides whether it may, and keeps the contact's state:
 *
 *   campaignForInbound(pool, activity)   which campaign (if any) an inbound message belongs to, and may its agent answer?
 *   campaignReply(pool, camp, ...)       the agent's answer, inside the campaign's limits
 *   aiCampaignEventHandler()             outbox handler: reply, STOP, a person taking over, goal reached
 *   reserveAi / releaseAi                the campaign's AI cap (one model call = one AI message), atomic
 */
import { parseOptKeyword } from "../conversations/model.js";
import { tagKey } from "../lib/tags.js";
import { pauseCampaign } from "./gate.js";
import { AI_FAILURE_LIMIT, jobIdOf } from "./model.js";

const MESSAGES = new Set(["sms", "mms", "whatsapp", "email"]);

/** Takes one of the campaign's AI messages; false when the cap is reached (the campaign pauses). */
export async function reserveAi(pool, id) {
  const { rowCount } = await pool.query("UPDATE ai_campaigns SET ai_messages = ai_messages + 1 WHERE id = $1 AND status IN ('scheduled', 'running') AND ai_messages < ai_cap", [id]);
  if (rowCount) return true;
  const { rows: [c] } = await pool.query("SELECT ai_messages >= ai_cap AS full FROM ai_campaigns WHERE id = $1", [id]);
  if (c?.full) await pauseCampaign(pool, id, "ai_cap");
  return false;
}
export const releaseAi = (pool, id) => pool.query("UPDATE ai_campaigns SET ai_messages = greatest(ai_messages - 1, 0) WHERE id = $1", [id]);

/** A model call worked / failed; AI_FAILURE_LIMIT failures in a row pause the campaign. */
export async function aiResult(pool, id, ok) {
  const { rows: [c] } = await pool.query("UPDATE ai_campaigns SET ai_failures = CASE WHEN $2 THEN 0 ELSE ai_failures + 1 END WHERE id = $1 RETURNING ai_failures", [id, ok]);
  if (c?.ai_failures >= AI_FAILURE_LIMIT) await pauseCampaign(pool, id, "ai_failures");
}

/** -> null (not a campaign contact) | { stop: reason } (the agent stays silent) | the campaign and the contact's row */
export async function campaignForInbound(pool, activity) {
  if (!activity?.contact_id) return null;
  const { rows: [r] } = await pool.query(
    `SELECT c.id, c.sub_account_id, c.agent_id, c.status, c.params, cc.contact_id, cc.state, cc.messages, cc.texts
       FROM ai_campaign_contacts cc JOIN ai_campaigns c ON c.id = cc.campaign_id
      WHERE cc.sub_account_id = $1 AND cc.contact_id = $2 AND c.status IN ('running', 'paused') AND cc.state NOT IN ('pending', 'skipped', 'failed', 'cancelled')
      ORDER BY (cc.state IN ('active', 'engaged')) DESC, c.started_at DESC LIMIT 1`,
    [activity.sub_account_id, activity.contact_id],
  );
  if (!r) return null;
  if (["goal", "handed_off", "stopped"].includes(r.state)) return { stop: r.state };
  return r.status === "paused" ? { stop: "paused" } : r;
}

async function endContact(db, campaignId, contactId, state, reason = null) {
  await db.query(
    "UPDATE ai_campaign_contacts SET state = $3, reason = $4, next_at = NULL, ended_at = now(), updated_at = now() WHERE campaign_id = $1 AND contact_id = $2",
    [campaignId, contactId, state, reason],
  );
}

/** What the agent must know: the engine's history starts at the customer's first message, so it is told what it wrote. */
export function campaignPrompt(agent, campaign, opening) {
  return [
    agent.prompt || "",
    opening ? `\nYou started this conversation. Your first text to this contact was:\n"${opening}"` : "",
    campaign.params?.instructions ? `\nWhat this conversation is for:\n${campaign.params.instructions}` : "",
  ].filter(Boolean).join("\n");
}

/**
 * The agent's answer to an inbound message of a campaign contact. handle(agent) is the existing engine's
 * handleInboundActivity. -> outcome | null (the campaign's agent does not answer on this channel: the usual agent does)
 */
export async function campaignReply(pool, camp, activity, { agent, handle, needsHandoff }) {
  if (!agent || agent.deleted_at || agent.status !== "active") {
    await pauseCampaign(pool, camp.id, "agent_off");
    return "campaign_agent_off";
  }
  if (!(agent.channels || []).includes(activity.type)) return null;
  if (camp.messages >= (camp.params?.max_messages || 10)) {
    await endContact(pool, camp.id, camp.contact_id, "stopped", "max_messages");
    return "campaign_max_messages";
  }
  if (!(await reserveAi(pool, camp.id))) return "campaign_ai_cap";
  const { rows: [first] } = await pool.query("SELECT body FROM activities WHERE sub_account_id = $1 AND contact_id = $2 AND data ->> 'bulk_action_id' = $3 LIMIT 1", [camp.sub_account_id, camp.contact_id, jobIdOf(camp.id, 0)]);
  let outcome;
  try {
    outcome = await handle({ ...agent, mode: "auto", prompt: campaignPrompt(agent, camp, first?.body) });
  } catch (err) {
    await releaseAi(pool, camp.id);
    await aiResult(pool, camp.id, false);
    throw err;
  }
  if (outcome === "sent") await pool.query("UPDATE ai_campaign_contacts SET messages = messages + 1, last_at = now(), updated_at = now() WHERE campaign_id = $1 AND contact_id = $2", [camp.id, camp.contact_id]);
  if (outcome === "sent" || outcome === "suggested") await aiResult(pool, camp.id, true);
  else {
    await releaseAi(pool, camp.id);
    if (outcome === "wallet_empty") await pauseCampaign(pool, camp.id, "wallet");
    else if (["model_error", "billing_refused"].includes(outcome)) await aiResult(pool, camp.id, false);
  }
  // asked for a person (a handoff keyword): the agent drafted at most a suggestion and leaves this contact to the team
  if (outcome === "suggested" && needsHandoff(agent, activity.body)) await endContact(pool, camp.id, camp.contact_id, "handed_off", "keyword");
  return outcome;
}

/** Keeps the contacts' state from what happens in the CRM. */
export function aiCampaignEventHandler() {
  return {
    name: "ai_campaigns",
    topics: ["message.created", "appointment.created", "contact.updated"],
    async handle(ev, tx) {
      const a = ev.after || {};
      const isContact = ev.topic === "contact.updated";
      if (isContact && !(ev.changed || []).includes("tags")) return;
      const contactId = isContact ? ev.entity_id : a.contact_id;
      if (!contactId) return;
      const { rows: [cc] } = await tx.query(
        `SELECT cc.campaign_id, cc.state, c.params, c.status FROM ai_campaign_contacts cc JOIN ai_campaigns c ON c.id = cc.campaign_id
          WHERE cc.sub_account_id = $1 AND cc.contact_id = $2 AND c.status IN ('scheduled', 'running', 'paused')
            AND (cc.state IN ('pending', 'active', 'engaged') OR cc.state IN ('no_reply', 'finished') AND NOT EXISTS (
                   SELECT 1 FROM ai_campaign_contacts o WHERE o.sub_account_id = $1 AND o.contact_id = $2 AND o.state IN ('pending', 'active', 'engaged')))
          ORDER BY (cc.state IN ('pending', 'active', 'engaged')) DESC, c.started_at DESC LIMIT 1 FOR UPDATE OF cc`,
        [ev.sub_account_id, contactId],
      );
      if (!cc) return;
      const end = (state, reason) => endContact(tx, cc.campaign_id, contactId, state, reason);
      const goal = cc.params?.goal || {};
      if (ev.topic === "appointment.created") {
        if (goal.type === "appointment") await end("goal", "appointment");
        return;
      }
      if (isContact) {
        const has = (c) => (c.tags || []).some((t) => tagKey(t) === tagKey(goal.tag));
        if (goal.type === "tag" && has(a) && !has(ev.before || {})) await end("goal", "tag");
        return;
      }
      const d = a.data || {};
      if (!MESSAGES.has(a.type) || d.recovered) return;
      if (a.direction === "outbound") {
        // a message a person wrote (automation, bulk sends and the agent itself are marked): they take over
        if (!d.automated && !d.ai_generated) await end("handed_off", "manual_reply");
        return;
      }
      if (a.direction !== "inbound" || d.automated) return;
      if (d.opt_keyword === "stop" || parseOptKeyword(a.body) === "stop") return end("stopped", "opted_out");
      if (d.opt_keyword) return;
      if (cc.state === "pending") {
        // wrote in before the opening went out: they are already talking, so no cold opening (unless it just left)
        const { rowCount } = await tx.query("SELECT 1 FROM campaign_recipients WHERE campaign_id = $1 AND contact_id = $2 AND status IN ('sending', 'sent')", [jobIdOf(cc.campaign_id, 0), contactId]);
        if (!rowCount) return end("skipped", "already_talking");
      }
      await tx.query(
        "UPDATE ai_campaign_contacts SET state = 'engaged', reason = NULL, next_at = NULL, ended_at = NULL, replied_at = coalesce(replied_at, now()), last_at = now(), updated_at = now() WHERE campaign_id = $1 AND contact_id = $2",
        [cc.campaign_id, contactId],
      );
    },
  };
}
