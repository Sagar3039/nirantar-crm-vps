/**
 * AI campaigns: starting, controlling and the worker's tick. The tables (999zzz_ai_campaign_core.sql) hold the state,
 * so a restart carries on from it:
 *
 *   step 0 (opening) is one ordinary bulk SMS job, made at Start from the audience; step k (follow-up k) is one job
 *   too, given its recipients as contacts become due. A recipient row's id is md5(job|contact), so the same person can
 *   never be in a step twice, and the bulk runner claims each row before it is sent (at most once, also after a crash).
 *
 *   runAiCampaigns() every few seconds, per live campaign: read back what the jobs did -> pause it when something is
 *   wrong (agent off, job paused for an empty wallet, ...) -> write the AI texts that are due soon -> queue follow-ups
 *   -> end silent contacts -> counts -> completed when nobody is left.
 */
import { withTx } from "../db/tx.js";
import { automatedSendsOff } from "../workflows/services.js";
import { aiApiKey, checkAiPlan, loadAgent, writeAgentText } from "../aiAgents/index.js";
import { payerFor, usagePolicy } from "../billing/metering.js";
import { curOf, usageBase } from "../billing/accounts.js";
import { core, whoPaysRules } from "../billing/core.js";
import { smsCategory, smsUnits, twilioAccountOf } from "../billing/hooks.js";
import { getCredFor } from "../conversations/repo.js";
import { createBulkJob, cancelBulkJob } from "../conversations/bulk.js";
import { readSelection } from "../conversations/bulkAudience.js";
import { specFilters, resolveFilters } from "../repo/contactQuery.js";
import { tagKey } from "../lib/tags.js";
import { pauseCampaign } from "./gate.js";
import { reserveAi, releaseAi, aiResult } from "./inbound.js";
import { GEN_ATTEMPTS, jobIdOf, jobIdsOf, stepCount, stepMessage, stepMode } from "./model.js";

const SYSTEM = { type: "system", id: "ai_campaigns", name: "AI campaign", source: "bulk" };
const FOLLOWUP_BATCH = 500;
const WRITE_AT_ONCE = 5;
const WRITE_AHEAD = "10 minutes";
const TICK_WRITING_MS = 20000;
const LIVE = "('pending', 'active', 'engaged')";

/** An audience -> the bulk send's selection (worked out in SQL, the Contacts list's own filter engine). */
export async function audienceSelection(db, accountId, audience) {
  const a = audience || {};
  if (a.kind === "ids") return readSelection({ contactIds: a.contact_ids }, { db, accountId });
  if (a.kind === "spec") return readSelection({ spec: a.spec }, { db, accountId });
  if (a.kind === "list") return readSelection({ spec: { listId: a.list_id } }, { db, accountId });
  const s = specFilters({});
  s.filters.tags = a.tags.map(tagKey);
  return { kind: "filters", filters: await resolveFilters(db, accountId, s.filters, {}) };
}

/* ---- money -------------------------------------------------------------------------------------------------------- */

/** What one unit costs this sub-account: { billed, micros } (billed false: the customer's own Twilio). */
async function priceOf(pool, payer, category, units, account) {
  const { billed } = whoPaysRules.whoPays(category, { account, policy: await usagePolicy(pool) });
  if (!billed) return { billed: false, micros: 0 };
  const base = (await usageBase(pool, curOf(payer.agency), category, units)) || 0;
  return { billed: base > 0, micros: payer.rebill ? core.withMarkup(base, payer.markupPercent) : base };
}

/** The campaign's cost before it starts, from the texts as written (an AI text counts as two segments). */
export async function estimateCost(pool, cx, { accountId, eligible, params, aiCap }) {
  const payer = await payerFor(pool, accountId);
  const cred = await getCredFor(pool, cx.box, accountId).catch(() => null);
  const account = twilioAccountOf(cred);
  const segments = (k) => (stepMode(params, k) === "ai" ? 2 : Math.max(1, smsUnits({ body: stepMessage(params, k) })));
  let texts = 0;
  let aiTexts = 0;
  let smsMicros = 0;
  let smsBilled = false;
  for (let k = 0; k < stepCount(params); k++) {
    texts += eligible * segments(k);
    if (stepMode(params, k) === "ai") aiTexts += eligible;
    if (!payer) continue;
    const p = await priceOf(pool, payer, smsCategory({}), segments(k), account);
    smsBilled ||= p.billed;
    smsMicros += p.micros * eligible;
  }
  const ai = payer ? await priceOf(pool, payer, "ai_agent", 1, "platform") : { micros: 0 };
  return {
    currency: payer ? curOf(payer.agency) : "usd", segments: texts, sms_billed: smsBilled, sms_micros: smsMicros,
    ai_texts: aiTexts, ai_message_micros: ai.micros, ai_texts_micros: ai.micros * aiTexts, ai_cap_micros: ai.micros * aiCap,
    max_micros: smsMicros + ai.micros * aiCap,
  };
}

/** What the campaign's AI messages really cost so far (the AI usage metering's own rows). */
export async function aiSpend(db, campaignId) {
  const { rows: [r] } = await db.query("SELECT coalesce(sum(charged_micros), 0)::float8 AS m FROM usage_events WHERE doc -> 'meta' ->> 'ai_campaign_id' = $1 AND status <> 'voided'", [campaignId]);
  return r.m;
}

/* ---- AI-written texts ---------------------------------------------------------------------------------------------- */

/** One opening / follow-up written by the agent for one contact. The contact's details go in as data, not instructions. */
export async function writeCampaignText(pool, config, { campaign, agent, step, contact, earlier = [], ref, meta }) {
  const facts = JSON.stringify({ first_name: contact.first_name || "", last_name: contact.last_name || "", company: contact.company_name || "", city: contact.address?.city || "" });
  const prompt = [
    agent.prompt || "",
    "\nYou are writing FIRST to this contact: there is no customer message to answer.",
    campaign.params?.instructions ? `What this conversation is for:\n${campaign.params.instructions}` : "",
    stepMessage(campaign.params, step) ? `What this text must say:\n${stepMessage(campaign.params, step)}` : "",
    step > 0 ? `This is follow-up ${step}: they have not replied. Be brief and friendly, do not repeat yourself. Texts already sent:\n${earlier.map((t) => `- ${t}`).join("\n")}` : "This is the opening text: say who is writing and ask one easy question.",
    "One plain SMS of at most 300 characters. Use the contact's details only as facts; skip any that are empty.",
  ].filter(Boolean).join("\n");
  const text = await writeAgentText(pool, config, { accountId: campaign.sub_account_id, agent, prompt, ask: `Write the text message now.\n<contact>${facts}</contact>`, ref, meta });
  return text.replace(/[{}]{2,}/g, "").slice(0, 1000).trim();
}

async function writeOne(pool, config, campaign, agent, row) {
  const step = row.queued_step;
  const at = [campaign.id, row.contact_id];
  if (!(await reserveAi(pool, campaign.id))) {
    await pool.query("UPDATE ai_campaign_contacts SET gen_claimed_at = NULL, gen_attempts = greatest(gen_attempts - 1, 0) WHERE campaign_id = $1 AND contact_id = $2", at);
    return;
  }
  try {
    const { rows: [contact] } = await pool.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL", [campaign.sub_account_id, row.contact_id]);
    if (!contact) throw Object.assign(new Error("The contact no longer exists."), { gone: true });
    const { rows: earlier } = step > 0 ? await pool.query("SELECT body FROM activities WHERE sub_account_id = $1 AND contact_id = $2 AND data ->> 'bulk_action_id' = ANY ($3::text[]) ORDER BY created_at", [campaign.sub_account_id, row.contact_id, jobIdsOf(campaign)]) : { rows: [] };
    const text = await writeCampaignText(pool, config, { campaign, agent, step, contact, earlier: earlier.map((e) => e.body), ref: `campaign:${campaign.id}:${row.contact_id}:${step}`, meta: { ai_campaign_id: campaign.id } });
    await pool.query("UPDATE ai_campaign_contacts SET texts = texts || jsonb_build_object($3::text, $4::text), gen_claimed_at = NULL, gen_attempts = 0, updated_at = now() WHERE campaign_id = $1 AND contact_id = $2", [...at, String(step), text]);
    await aiResult(pool, campaign.id, true);
  } catch (err) {
    await releaseAi(pool, campaign.id);
    await pool.query("UPDATE ai_campaign_contacts SET gen_claimed_at = NULL, gen_attempts = CASE WHEN $3 THEN $4 ELSE gen_attempts END, updated_at = now() WHERE campaign_id = $1 AND contact_id = $2", [...at, Boolean(err.gone), GEN_ATTEMPTS]);
    if (err?.code === "resource-exhausted") await pauseCampaign(pool, campaign.id, "wallet");
    else if (!err.gone) await aiResult(pool, campaign.id, false);
  }
}

/** Writes the texts that are due within ten minutes, a few at a time, until none is left or the time is up. */
async function writeTexts(pool, config, campaign, agent) {
  const steps = Array.from({ length: stepCount(campaign.params) }, (_, k) => k).filter((k) => stepMode(campaign.params, k) === "ai");
  if (!steps.length) return;
  const until = Date.now() + TICK_WRITING_MS;
  while (Date.now() < until) {
    const { rows } = await pool.query(
      `UPDATE ai_campaign_contacts SET gen_claimed_at = now(), gen_attempts = gen_attempts + 1
        WHERE campaign_id = $1 AND contact_id IN (
          SELECT cc.contact_id FROM ai_campaign_contacts cc
            JOIN ai_campaigns c ON c.id = cc.campaign_id AND c.status IN ('scheduled', 'running')
            JOIN campaign_recipients r ON r.campaign_id = 'job_' || cc.campaign_id || '_s' || cc.queued_step AND r.contact_id = cc.contact_id AND r.status = 'pending'
            LEFT JOIN job_items i ON i.job_id = r.campaign_id AND i.data ->> 'rid' = r.id
           WHERE cc.campaign_id = $1 AND cc.state IN ('pending', 'active') AND cc.step < cc.queued_step AND cc.queued_step = ANY ($2::int[]) AND NOT (cc.texts ? cc.queued_step::text)
             AND cc.gen_attempts < $3 AND (cc.gen_claimed_at IS NULL OR cc.gen_claimed_at < now() - interval '5 minutes') AND coalesce(r.send_after, now()) <= now() + interval '${WRITE_AHEAD}'
           ORDER BY i.seq, r.id LIMIT ${WRITE_AT_ONCE} FOR UPDATE OF cc SKIP LOCKED)
        RETURNING contact_id, queued_step`,
      [campaign.id, steps, GEN_ATTEMPTS],
    );
    if (!rows.length) return;
    await Promise.all(rows.map((r) => writeOne(pool, config, campaign, agent, r)));
  }
}

/* ---- the tick ------------------------------------------------------------------------------------------------------ */

/** What the bulk jobs did since the last tick, onto the contacts' state. */
async function readBack(pool, c) {
  const since = c.synced_at ? new Date(new Date(c.synced_at).getTime() - 2 * 60000) : new Date(0);
  for (let k = 0; k < stepCount(c.params); k++) {
    const gap = c.params.followups?.[k]?.after_hours ?? null;
    await pool.query(
      `UPDATE ai_campaign_contacts cc SET
          step = $3::int,
          state = CASE WHEN cc.state NOT IN ('pending', 'active') THEN cc.state
                       WHEN r.status = 'sent' OR r.interrupted THEN 'active'
                       WHEN $3::int = 0 THEN r.status
                       WHEN r.error ~ '^(opted_out|dnd)_' THEN 'stopped'
                       ELSE cc.state END,
          reason = CASE WHEN cc.state IN ('pending', 'active') AND r.status <> 'sent' AND NOT r.interrupted THEN r.error ELSE cc.reason END,
          messages = cc.messages + CASE WHEN r.status = 'sent' OR r.interrupted THEN 1 ELSE 0 END,
          sent_at = CASE WHEN r.status = 'sent' OR r.interrupted THEN coalesce(cc.sent_at, r.sent_at, r.claimed_at) ELSE cc.sent_at END,
          last_at = CASE WHEN r.status = 'sent' OR r.interrupted THEN greatest(cc.last_at, r.sent_at, r.claimed_at) ELSE cc.last_at END,
          next_at = CASE WHEN cc.state IN ('pending', 'active') AND $4::int IS NOT NULL THEN coalesce(r.sent_at, r.claimed_at, now()) + make_interval(hours => $4::int) END,
          ended_at = CASE WHEN $3::int = 0 AND cc.state = 'pending' AND r.status <> 'sent' AND NOT r.interrupted THEN now() ELSE cc.ended_at END,
          updated_at = now()
        FROM campaign_recipients r
       WHERE cc.campaign_id = $1 AND cc.step < $3::int AND r.campaign_id = $2 AND r.contact_id = cc.contact_id
         AND r.status IN ('sent', 'failed', 'skipped', 'cancelled') AND r.updated_at >= $5`,
      [c.id, jobIdOf(c.id, k), k, gap, since],
    );
  }
}

/** Stops the jobs of a paused campaign (its texts are already held back by the gate). */
const pauseJobs = (db, c) => db.query(
  `UPDATE jobs SET status = 'paused', params = params || jsonb_build_object('paused_from', status, 'paused_reason', 'ai_campaign'), updated_at = now()
    WHERE id = ANY ($1::text[]) AND status IN ('queued', 'scheduled', 'in_progress')`,
  [jobIdsOf(c)],
);

/** Gives the contacts who are due their next follow-up: recipients of that step's bulk job. */
async function queueFollowups(pool, c) {
  for (let k = 1; k < stepCount(c.params); k++) {
    const { rows: [due] } = await pool.query("SELECT 1 FROM ai_campaign_contacts WHERE campaign_id = $1 AND state = 'active' AND step = $2::int - 1 AND queued_step = $2::int - 1 AND next_at <= now() LIMIT 1", [c.id, k]);
    if (!due) continue;
    await withTx(pool, SYSTEM, async (tx) => {
      const { rows: [live] } = await tx.query("SELECT status FROM ai_campaigns WHERE id = $1 FOR UPDATE", [c.id]);
      if (live?.status !== "running") return;
      await tx.query("UPDATE ai_campaign_contacts SET state = 'stopped', reason = 'max_messages', next_at = NULL, ended_at = now(), updated_at = now() WHERE campaign_id = $1 AND state = 'active' AND step = $2::int - 1 AND messages >= $3", [c.id, k, c.params.max_messages || 10]);
      const id = jobIdOf(c.id, k);
      await tx.query(
        `INSERT INTO jobs (id, sub_account_id, agency_id, type, title, status, params, total, stats, created_by, created_by_uid)
         SELECT $2, sub_account_id, agency_id, type, left($3::text, 200), 'queued',
                params || jsonb_build_object('mode', 'now', 'schedule_raw', $4::jsonb, 'schedule', 'Send all at once', 'content', $5::jsonb, 'action_name', $3::text,
                  'skip_reasons', '{}'::jsonb, 'batch_progress', '{"current": 0, "total": 1, "size": null}'::jsonb, 'ai_campaign', jsonb_build_object('id', $6::text, 'step', $7::int)),
                0, '{}', created_by, created_by_uid
           FROM jobs WHERE id = $1 ON CONFLICT (id) DO NOTHING`,
        [jobIdOf(c.id, 0), id, `${c.name} · ${k}`, JSON.stringify(c.params.followup_schedule), JSON.stringify(c.params.contents[k]), c.id, k],
      );
      const { rows: [job] } = await tx.query("SELECT id, status, cursor FROM jobs WHERE id = $1 FOR UPDATE SKIP LOCKED", [id]);
      if (!job || ["paused", "cancelled"].includes(job.status)) return; // busy: next tick
      const { rows: [{ n }] } = await tx.query(
        `WITH due AS (
           SELECT cc.contact_id, cc.contact_name, ct.phone FROM ai_campaign_contacts cc LEFT JOIN contacts ct ON ct.sub_account_id = cc.sub_account_id AND ct.id = cc.contact_id
            WHERE cc.campaign_id = $1 AND cc.state = 'active' AND cc.step = $3::int - 1 AND cc.queued_step = $3::int - 1 AND cc.next_at <= now()
            ORDER BY cc.next_at LIMIT ${FOLLOWUP_BATCH}),
         upd AS (UPDATE ai_campaign_contacts cc SET queued_step = $3::int, next_at = NULL, gen_attempts = 0, gen_claimed_at = NULL, updated_at = now() FROM due WHERE cc.campaign_id = $1 AND cc.contact_id = due.contact_id),
         ins AS (
           INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, contact_id, channel, phone, contact_name, status, send_after)
           SELECT 'r' || substr(md5($2::text || '|' || contact_id), 1, 24), $2, 'BulkAction', $4, contact_id, 'sms', phone, contact_name, 'pending', now() FROM due
           ON CONFLICT (id) DO NOTHING RETURNING id),
         items AS (
           INSERT INTO job_items (job_id, seq, data)
           SELECT $2, greatest((SELECT coalesce(max(seq), -1) FROM job_items WHERE job_id = $2), $5::int) + (row_number() OVER ())::int, jsonb_build_object('rid', id) FROM ins RETURNING 1)
         SELECT count(*)::int AS n FROM items`,
        [c.id, id, k, c.sub_account_id, Number(job.cursor)],
      );
      await tx.query(
        `UPDATE jobs SET total = total + $2, stats = stats || jsonb_build_object('total', total + $2, 'eligible', total + $2), run_after = least(run_after, now()), completed_at = NULL,
                status = CASE WHEN status IN ('completed', 'completed_with_errors', 'failed') THEN 'queued' ELSE status END, updated_at = now() WHERE id = $1`,
        [id, n],
      );
      await tx.query("SELECT pg_notify('crm_jobs', $1)", [id]);
    });
  }
}

/** Contacts nobody heard from for a while end; a campaign with nobody left is completed. */
async function endSilent(pool, c) {
  await pool.query(
    `UPDATE ai_campaign_contacts SET state = CASE WHEN state = 'engaged' THEN 'finished' ELSE 'no_reply' END, next_at = NULL, ended_at = now(), updated_at = now()
      WHERE campaign_id = $1 AND (state = 'engaged' OR state = 'active' AND (step >= $2 OR EXISTS (SELECT 1 FROM jobs j WHERE j.id = 'job_' || campaign_id || '_s' || (step + 1) AND j.status = 'cancelled'))) AND last_at < now() - make_interval(hours => $3::int)`,
    [c.id, stepCount(c.params) - 1, c.params.idle_hours || 72],
  );
}

const STAT_COUNTS = `count(*)::int AS total, count(*) FILTER (WHERE sent_at IS NOT NULL)::int AS sent, count(*) FILTER (WHERE replied_at IS NOT NULL)::int AS replied,
  count(*) FILTER (WHERE state IN ${LIVE})::int AS live, ${["pending", "active", "engaged", "goal", "handed_off", "stopped", "no_reply", "finished", "skipped", "failed", "cancelled"].map((s) => `count(*) FILTER (WHERE state = '${s}')::int AS ${s}`).join(", ")}`;

export async function refreshStats(db, campaignId) {
  const { rows: [stats] } = await db.query(`SELECT ${STAT_COUNTS} FROM ai_campaign_contacts WHERE campaign_id = $1`, [campaignId]);
  await db.query("UPDATE ai_campaigns SET stats = $2 WHERE id = $1", [campaignId, stats]);
  return stats;
}

/** Why this campaign must stop, from its jobs and its agent; null when all is well. */
async function problemOf(pool, c, agent) {
  if (!agent || agent.status !== "active" || !(agent.channels || []).includes("sms")) return "agent_off";
  const { rows } = await pool.query("SELECT id, status, params ->> 'paused_reason' AS why FROM jobs WHERE id = ANY ($1::text[]) AND status IN ('paused', 'failed')", [jobIdsOf(c)]);
  for (const j of rows) {
    if (j.status === "paused" && j.why !== "ai_campaign") return ["wallet", "account"].includes(j.why) ? j.why : "user";
    if (j.status === "failed" && (await pool.query("SELECT 1 FROM campaign_recipients WHERE campaign_id = $1 AND status = 'pending' LIMIT 1", [j.id])).rowCount) return "job_failed";
  }
  return null;
}

async function tickOne(pool, config, c) {
  const { rows: [{ now }] } = await pool.query("SELECT now() AS now");
  await readBack(pool, c);
  if (c.status !== "paused") {
    const agent = await loadAgent(pool, c.sub_account_id, c.agent_id);
    const problem = await problemOf(pool, c, agent);
    if (problem) await pauseCampaign(pool, c.id, problem);
    else {
      await writeTexts(pool, config, c, agent);
      await queueFollowups(pool, c);
    }
    await endSilent(pool, c);
  }
  const { rows: [after] } = await pool.query("UPDATE ai_campaigns SET synced_at = $2 WHERE id = $1 RETURNING status", [c.id, now]);
  if (after?.status === "paused") await pauseJobs(pool, c);
  const stats = await refreshStats(pool, c.id);
  if (!stats.live) await pool.query("UPDATE ai_campaigns SET status = 'completed', pause_reason = NULL, completed_at = now(), updated_at = now() WHERE id = $1 AND status IN ('scheduled', 'running', 'paused')", [c.id]);
}

/** One pass over the live campaigns. -> how many */
export async function runAiCampaigns(pool, config = {}, { log = () => {}, env = process.env } = {}) {
  if (automatedSendsOff(env)) return 0;
  const { rows } = await pool.query("SELECT * FROM ai_campaigns WHERE status IN ('scheduled', 'running', 'paused') ORDER BY synced_at NULLS FIRST LIMIT 200");
  for (const c of rows) await tickOne(pool, config, c).catch((err) => log(`[ai-campaigns] ${c.id}: ${err.message}`));
  return rows.length;
}

export function startAiCampaignWorker(pool, { config = {}, log = () => {}, intervalMs = 5000 } = {}) {
  let busy = false;
  const t = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await runAiCampaigns(pool, config, { log }); } catch (err) { log(`[ai-campaigns] ${err.message}`); } finally { busy = false; }
  }, intervalMs);
  t.unref?.();
  return { stop() { clearInterval(t); } };
}

/* ---- start and control --------------------------------------------------------------------------------------------- */

/** The agent of a campaign, ready to answer; throws the HTTP refusal otherwise. */
export async function readyAgent(pool, config, { accountId, agentId, HttpError }) {
  const agent = await loadAgent(pool, accountId, agentId);
  if (!agent) throw new HttpError(404, "not-found", "Agent not found.");
  if (agent.status !== "active") throw new HttpError(412, "failed-precondition", `The agent "${agent.name}" is paused. Turn it on first: it answers the replies.`);
  if (!(agent.channels || []).includes("sms")) throw new HttpError(412, "failed-precondition", `The agent "${agent.name}" does not answer SMS. Add SMS to its channels first.`);
  try {
    await aiApiKey(pool, config); // also points the AI module at this pool
    await checkAiPlan(accountId);
  } catch (err) {
    throw new HttpError(403, "permission-denied", err.message);
  }
  if (!(await aiApiKey(pool, config))) throw new HttpError(412, "failed-precondition", "Add your Anthropic API key (ANTHROPIC_API_KEY) to use AI agents.");
  return agent;
}

/**
 * Start (a person pressed it): the opening's bulk job with every recipient, and a row per contact - one transaction.
 * `contents` (one per step) and `sched` are already checked by the route.
 */
export async function startCampaign(pool, { ctx, campaign, contents, sched, followupSchedule, HttpError }) {
  return withTx(pool, ctx.actor, async (db) => {
    const { rows: [c] } = await db.query("SELECT * FROM ai_campaigns WHERE sub_account_id = $1 AND id = $2 FOR UPDATE", [ctx.accountId, campaign.id]);
    if (c?.status !== "draft") throw new HttpError(409, "failed-precondition", "This campaign was already started.");
    const selection = await audienceSelection(db, ctx.accountId, c.params.audience);
    const id = jobIdOf(c.id, 0);
    const job = await createBulkJob(db, { ctx, channel: "sms", name: c.name, content: contents[0], sched, selection, selectionDoc: { kind: "ai_campaign" }, HttpError, id, extraParams: { ai_campaign: { id: c.id, step: 0 } } });
    // a contact is in one live campaign at a time
    await db.query(
      `UPDATE campaign_recipients r SET status = 'skipped', error = 'in_other_campaign', updated_at = now() WHERE r.campaign_id = $1 AND r.status = 'pending'
          AND EXISTS (SELECT 1 FROM ai_campaign_contacts o WHERE o.sub_account_id = $2 AND o.contact_id = r.contact_id AND o.state IN ${LIVE})`,
      [id, ctx.accountId],
    );
    const { rowCount } = await db.query(
      `INSERT INTO ai_campaign_contacts (campaign_id, contact_id, sub_account_id, contact_name, state, reason, step, ended_at)
       SELECT $1, contact_id, sub_account_id, coalesce(contact_name, ''), status, error, CASE WHEN status = 'pending' THEN -1 ELSE 0 END, CASE WHEN status = 'pending' THEN NULL ELSE now() END
         FROM campaign_recipients WHERE campaign_id = $2 ON CONFLICT DO NOTHING`,
      [c.id, id],
    );
    const stats = await refreshStats(db, c.id);
    if (!stats.live) throw new HttpError(412, "failed-precondition", "Every contact of this list is already in another AI campaign or can't be texted.");
    const { rows } = await db.query(
      `UPDATE ai_campaigns SET status = $2, audience_size = $3, params = params || jsonb_build_object('contents', $4::jsonb, 'followup_schedule', $5::jsonb), started_at = now(), resumed_at = now(), updated_at = now()
        WHERE id = $1 RETURNING *`,
      [c.id, job.row.status === "scheduled" ? "scheduled" : "running", rowCount, JSON.stringify(contents), JSON.stringify(followupSchedule)],
    );
    return rows[0];
  });
}

const statusError = (HttpError, c, what) => new HttpError(409, "failed-precondition", `A ${c.status} campaign cannot be ${what}.`);

/** op: pause | resume | cancel. The campaign's own status changes (and commits) first: the gate stops the next text. */
export async function controlCampaign(pool, { ctx, id, op, aiCap = null, HttpError }) {
  const load = async (db, lock = "") => {
    const { rows: [c] } = await db.query(`SELECT * FROM ai_campaigns WHERE sub_account_id = $1 AND id = $2 ${lock}`, [ctx.accountId, id]);
    if (!c) throw new HttpError(404, "not-found", "Campaign not found.");
    return c;
  };
  const c = await load(pool);
  const live = ["scheduled", "running"].includes(c.status);
  if (op === "pause") {
    if (!live) throw statusError(HttpError, c, "paused");
    await pauseCampaign(pool, id, "user");
    await withTx(pool, ctx.actor, (db) => pauseJobs(db, c));
  } else if (op === "resume") {
    if (c.status !== "paused") throw new HttpError(409, "failed-precondition", "Only paused campaigns can be resumed.");
    const cap = aiCap ?? c.ai_cap;
    if (cap <= c.ai_messages) throw new HttpError(409, "failed-precondition", `This campaign has used its ${c.ai_cap} AI messages. Raise the limit to resume it.`);
    await withTx(pool, ctx.actor, async (db) => {
      const { rows: [{ started }] } = await db.query("SELECT EXISTS (SELECT 1 FROM ai_campaign_contacts WHERE campaign_id = $1 AND sent_at IS NOT NULL) AS started", [id]);
      const { rowCount } = await db.query("UPDATE ai_campaigns SET status = $2, pause_reason = NULL, ai_cap = $3, ai_failures = 0, resumed_at = now(), updated_at = now() WHERE id = $1 AND status = 'paused'", [id, started ? "running" : "scheduled", cap]);
      if (!rowCount) throw new HttpError(409, "failed-precondition", "Only paused campaigns can be resumed.");
      await db.query("UPDATE ai_campaign_contacts SET gen_attempts = 0, gen_claimed_at = NULL WHERE campaign_id = $1 AND gen_attempts > 0 AND state IN ('pending', 'active')", [id]);
      const { rows } = await db.query(
        `UPDATE jobs SET status = 'queued', attempts = 0, lease_owner = NULL, lease_until = NULL, params = params - 'paused_reason', last_error = NULL, completed_at = NULL, updated_at = now()
          WHERE id = ANY ($1::text[]) AND (status = 'paused' OR status = 'failed' AND EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.campaign_id = jobs.id AND r.status = 'pending')) RETURNING id`,
        [jobIdsOf(c)],
      );
      for (const j of rows) await db.query("SELECT pg_notify('crm_jobs', $1)", [j.id]);
    });
  } else if (op === "cancel") {
    if (!live && c.status !== "paused") throw statusError(HttpError, c, "cancelled");
    await pool.query("UPDATE ai_campaigns SET status = 'cancelled', pause_reason = NULL, completed_at = now(), updated_at = now() WHERE id = $1", [id]);
    await withTx(pool, ctx.actor, async (db) => {
      const { rows } = await db.query("SELECT * FROM jobs WHERE id = ANY ($1::text[]) AND status IN ('queued', 'scheduled', 'in_progress', 'paused') ORDER BY id FOR UPDATE", [jobIdsOf(c)]);
      for (const j of rows) await cancelBulkJob(db, j);
    });
    await readBack(pool, c);
    await pool.query(`UPDATE ai_campaign_contacts SET state = 'cancelled', next_at = NULL, ended_at = now(), updated_at = now() WHERE campaign_id = $1 AND state IN ${LIVE}`, [id]);
    await refreshStats(pool, id);
  } else throw new HttpError(400, "invalid-argument", "op must be pause, resume or cancel.");
  return load(pool);
}
