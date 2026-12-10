/**
 * AI campaigns. Starting needs the same rights as a bulk text (bulk.js senderGuard); the
 * audience, the texts and the sender are checked by the bulk send's own checks. Nothing is sent before POST /start.
 *
 *   GET    /accounts/:a/ai-campaigns                    the list, newest first (?after=<id>)
 *   POST   /accounts/:a/ai-campaigns                    a draft
 *   PATCH  /accounts/:a/ai-campaigns/:id                change a draft
 *   DELETE /accounts/:a/ai-campaigns/:id                delete a draft
 *   GET    /accounts/:a/ai-campaigns/:id                one, with its settings and AI cost so far
 *   GET    /accounts/:a/ai-campaigns/:id/contacts       ?state&after  its contacts, 100 a page
 *   POST   /accounts/:a/ai-campaigns/estimate           who would get it, what is missing, what it costs (nothing saved)
 *   POST   /accounts/:a/ai-campaigns/preview            the opening message for up to 3 of the contacts
 *   POST   /accounts/:a/ai-campaigns/:id/start          { consent: true }
 *   POST   /accounts/:a/ai-campaigns/:id/control        { op: pause | resume | cancel, ai_cap? }
 */
import { randomUUID } from "node:crypto";
import { withTx } from "../db/tx.js";
import { newId } from "../lib/ids.js";
import { hit } from "../lib/rateLimit.js";
import { getSubAccountDoc } from "../repo/tenancy.js";
import { automatedSendsOff } from "../workflows/services.js";
import { bulkTools, SKIP_LABELS } from "../conversations/bulk.js";
import { audienceCounts, MAX_BULK_RECIPIENTS, sampleEligible, SelectionError } from "../conversations/bulkAudience.js";
import { renderMessage } from "../conversations/send.js";
import { schedule } from "../email/sending.js";
import { audienceSelection, aiSpend, controlCampaign, estimateCost, readyAgent, refreshStats, startCampaign, writeCampaignText } from "./engine.js";
import { CampaignError, CONTACT_STATES, campaignDoc, cleanCampaign, contactStateDoc, MAX_AI_CAP, stepCount, stepMessage, stepMode } from "./model.js";

const PREVIEWS = 3;

export function aiCampaignRoutes(api, { pool, HttpError, guard, cx, config = {}, env = process.env }) {
  const { need, senderGuard, contentFor, scheduleOf } = bulkTools({ pool, HttpError, guard, cx, config });
  const base = "/accounts/:accountId/ai-campaigns";
  const viewer = (req) => guard(req, req.params.accountId, { module: "contacts", action: "view" });

  const clean = (body) => {
    try {
      return cleanCampaign(body);
    } catch (err) {
      if (err instanceof CampaignError) throw new HttpError(400, "invalid-argument", err.message);
      throw err;
    }
  };
  const selectionOf = async (ctx, audience) => {
    try {
      return await audienceSelection(pool, ctx.accountId, audience);
    } catch (err) {
      if (err instanceof SelectionError) throw new HttpError(400, "invalid-argument", err.message);
      throw err;
    }
  };
  const load = async (ctx, id) => {
    const { rows: [c] } = await pool.query("SELECT * FROM ai_campaigns WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, String(id)]);
    need(c, 404, "not-found", "Campaign not found.");
    return c;
  };

  /** Every step's message as a bulk SMS content (MMS, DLT template, From number checks): a 4xx names what is missing. */
  async function contentsOf(ctx, params) {
    const out = [];
    for (let k = 0; k < stepCount(params); k++) {
      const ai = stepMode(params, k) === "ai";
      if (ai && cx.smsProvider) {
        // India DLT: every text must match an approved template, which a freely written one can't promise
        need(!(await cx.smsProvider.checkSms(ctx.accountId, "x", { draft: true })), 412, "failed-precondition", "This sub-account sends SMS through MSG91 (DLT): write the messages yourself so they match an approved template.");
      }
      const content = await contentFor(ctx, "sms", { message: ai ? "" : stepMessage(params, k), from_number: params.from_number, opt_out_footer: params.opt_out_footer }, ai ? { forTest: "setup" } : {});
      out.push(content);
    }
    return out;
  }

  /** The opening's schedule and the follow-ups' (send now), both kept inside the sending hours. */
  function schedulesOf(ctx, params, contents) {
    const within = (sched, content) => {
      const dlt = content.dlt?.category === "promotional" ? { ...schedule.DLT_WINDOW } : null;
      // dlt_window is the schedule's "only between these hours" limit, whatever the mode (bulkSchedule.cjs windowsOf)
      const limit = dlt || (params.send_window ? { ...params.send_window, tz: sched.tz } : null);
      return limit ? { ...sched, dlt_window: limit } : sched;
    };
    const promo = contents.find((c) => c.dlt?.category === "promotional") || {};
    return { sched: within(scheduleOf(ctx, { schedule: params.schedule }), contents[0]), followupSchedule: within(scheduleOf(ctx, { schedule: { mode: "now" } }), promo) };
  }

  api.get(base, async (req) => {
    const ctx = await viewer(req);
    const after = req.query?.after ? String(req.query.after).slice(0, 100) : null;
    const { rows } = await pool.query(
      `SELECT * FROM ai_campaigns WHERE sub_account_id = $1 ${after ? "AND (created_at, id) < (SELECT created_at, id FROM ai_campaigns WHERE sub_account_id = $1 AND id = $2)" : ""} ORDER BY created_at DESC, id DESC LIMIT 51`,
      after ? [ctx.accountId, after] : [ctx.accountId],
    );
    return { campaigns: rows.slice(0, 50).map((r) => campaignDoc(r)), next: rows.length > 50 ? rows[49].id : null };
  });

  api.post(base, { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    const ctx = await senderGuard(req, "sms");
    const d = clean(req.body);
    const by = { uid: ctx.uid, name: ctx.profile?.display_name || ctx.profile?.full_name || ctx.profile?.name || null };
    const { rows } = await withTx(pool, ctx.actor, (db) => db.query(
      "INSERT INTO ai_campaigns (id, sub_account_id, agency_id, name, agent_id, channel, params, ai_cap, created_by, created_by_uid) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *",
      [newId(), ctx.accountId, ctx.subAccount?.agency_id || null, d.name, d.agent_id, d.channel, d.params, d.ai_cap, by, ctx.uid],
    ));
    return reply.code(201).send({ campaign: campaignDoc(rows[0], { detail: true }) });
  });

  api.patch(`${base}/:id`, { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const ctx = await senderGuard(req, "sms");
    await load(ctx, req.params.id);
    const d = clean(req.body);
    const { rows } = await pool.query(
      "UPDATE ai_campaigns SET name = $3, agent_id = $4, channel = $5, params = $6, ai_cap = $7, updated_at = now() WHERE sub_account_id = $1 AND id = $2 AND status = 'draft' RETURNING *",
      [ctx.accountId, req.params.id, d.name, d.agent_id, d.channel, d.params, d.ai_cap],
    );
    need(rows[0], 409, "failed-precondition", "Only a draft can be changed.");
    return { campaign: campaignDoc(rows[0], { detail: true }) };
  });

  api.delete(`${base}/:id`, async (req) => {
    const ctx = await senderGuard(req, "sms");
    await load(ctx, req.params.id);
    const { rowCount } = await pool.query("DELETE FROM ai_campaigns WHERE sub_account_id = $1 AND id = $2 AND status = 'draft'", [ctx.accountId, req.params.id]);
    need(rowCount, 409, "failed-precondition", "Only a draft can be deleted. Cancel a running campaign instead.");
    return { success: true };
  });

  api.post(`${base}/estimate`, { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const ctx = await senderGuard(req, "sms");
    const d = clean({ name: "-", ...req.body });
    const counted = await audienceCounts(pool, ctx.accountId, await selectionOf(ctx, d.params.audience), "sms", { onlyAssignedUid: ctx.onlyAssignedUid });
    let problem = null;
    try {
      await readyAgent(pool, config, { accountId: ctx.accountId, agentId: d.agent_id, HttpError });
      await contentsOf(ctx, d.params);
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      problem = err.message;
    }
    return { ...counted, skipped: counted.total - counted.eligible, max: MAX_BULK_RECIPIENTS, labels: SKIP_LABELS, problem, cost: await estimateCost(pool, cx, { accountId: ctx.accountId, eligible: counted.eligible, params: d.params, aiCap: d.ai_cap }) };
  });

  api.post(`${base}/preview`, { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const ctx = await senderGuard(req, "sms");
    const d = clean({ name: "-", ...req.body });
    const agent = await readyAgent(pool, config, { accountId: ctx.accountId, agentId: d.agent_id, HttpError });
    const contacts = await sampleContacts(ctx, await selectionOf(ctx, d.params.audience));
    need(contacts.length, 400, "invalid-argument", "No contacts match this list.");
    const ai = stepMode(d.params, 0) === "ai";
    if (ai) {
      const limit = await hit(pool, "ai_agent_test", ctx.accountId, 10);
      need(limit.ok, 429, "resource-exhausted", "Too many requests. Please wait a minute and try again.");
    }
    const sub = await getSubAccountDoc(pool, ctx.accountId).catch(() => null);
    const sender = { name: ctx.profile?.display_name || ctx.profile?.full_name || ctx.profile?.name || "", email: ctx.token?.email || "" };
    const campaign = { sub_account_id: ctx.accountId, params: d.params };
    const messages = await Promise.all(contacts.map(async (contact) => {
      const name = contact.name || contact.phone || "";
      if (!ai) return { contact_id: contact.id, name, text: await renderMessage(cx, ctx.accountId, stepMessage(d.params, 0), { contact, subAccount: sub ? { id: ctx.accountId, ...sub } : null, sender }) };
      try {
        return { contact_id: contact.id, name, text: await writeCampaignText(pool, config, { campaign, agent, step: 0, contact, ref: `campaign_preview:${randomUUID()}`, meta: {} }) };
      } catch (err) {
        return { contact_id: contact.id, name, error: String(err?.message || "The AI could not write this message.").slice(0, 300) };
      }
    }));
    return { messages };
  });

  /** The first few contacts of an audience who can be texted. */
  async function sampleContacts(ctx, selection) {
    const ids = await sampleEligible(pool, ctx.accountId, selection, "sms", { onlyAssignedUid: ctx.onlyAssignedUid, limit: PREVIEWS });
    const { rows } = await pool.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL", [ctx.accountId, ids]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((i) => byId.get(i)).filter(Boolean).map((c) => ({ ...(c.extra || {}), ...c, company: c.company_name, name: `${c.first_name || ""} ${c.last_name || ""}`.trim() }));
  }

  api.get(`${base}/:id`, async (req) => {
    const ctx = await viewer(req);
    const c = await load(ctx, req.params.id);
    if (["scheduled", "running", "paused"].includes(c.status)) c.stats = await refreshStats(pool, c.id);
    return { campaign: { ...campaignDoc(c, { detail: true }), ai_spend_micros: await aiSpend(pool, c.id) } };
  });

  api.get(`${base}/:id/contacts`, async (req) => {
    const ctx = await viewer(req);
    const c = await load(ctx, req.params.id);
    const state = req.query?.state ? String(req.query.state) : "";
    need(!state || CONTACT_STATES.includes(state), 400, "invalid-argument", "Unknown contact state.");
    const values = [ctx.accountId, c.id];
    const where = [];
    if (state) where.push(`AND cc.state = $${values.push(state)}`);
    if (req.query?.after) where.push(`AND cc.contact_id > $${values.push(String(req.query.after).slice(0, 200))}`);
    if (ctx.onlyAssignedUid) where.push(`AND EXISTS (SELECT 1 FROM contacts ct WHERE ct.sub_account_id = $1 AND ct.id = cc.contact_id AND ct.assigned_to = $${values.push(ctx.onlyAssignedUid)})`);
    const { rows } = await pool.query(`SELECT cc.* FROM ai_campaign_contacts cc WHERE cc.sub_account_id = $1 AND cc.campaign_id = $2 ${where.join(" ")} ORDER BY cc.contact_id LIMIT 101`, values);
    return { contacts: rows.slice(0, 100).map((r) => ({ ...contactStateDoc(r), reason_text: SKIP_LABELS[r.reason] || null })), next: rows.length > 100 ? rows[99].contact_id : null };
  });

  api.post(`${base}/:id/start`, async (req) => {
    const ctx = await senderGuard(req, "sms");
    const c = await load(ctx, req.params.id);
    need(!automatedSendsOff(env), 412, "failed-precondition", "Bulk messages are turned off in this environment (AUTOMATED_SENDS=off, staging) - nothing was sent.");
    need(req.body?.consent === true, 412, "failed-precondition", "Confirm that everyone in this list has consented to hear from you before sending.");
    need(c.status === "draft", 409, "failed-precondition", "This campaign was already started.");
    await readyAgent(pool, config, { accountId: ctx.accountId, agentId: c.agent_id, HttpError });
    const contents = await contentsOf(ctx, c.params);
    const { sched, followupSchedule } = schedulesOf(ctx, c.params, contents);
    try {
      return { campaign: campaignDoc(await startCampaign(pool, { ctx, campaign: c, contents, sched, followupSchedule, HttpError }), { detail: true }) };
    } catch (err) {
      if (err instanceof SelectionError) throw new HttpError(400, "invalid-argument", err.message);
      throw err;
    }
  });

  api.post(`${base}/:id/control`, async (req) => {
    const ctx = await senderGuard(req, "sms");
    const cap = req.body?.ai_cap;
    need(cap === undefined || cap === null || (Number.isInteger(cap) && cap >= 1 && cap <= MAX_AI_CAP), 400, "invalid-argument", "Most AI messages must be a whole number.");
    const c = await controlCampaign(pool, { ctx, id: req.params.id, op: String(req.body?.op || ""), aiCap: cap ?? null, HttpError });
    return { campaign: campaignDoc(c, { detail: true }) };
  });
}
