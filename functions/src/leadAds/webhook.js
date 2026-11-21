/**
 * `leadgen` changes on Page webhooks. Meta sends them to the same callback as Messenger (metaWebhook, object "page",
 * already signature-checked there), as entry[].changes[] = { field: "leadgen", value: { leadgen_id, page_id, form_id,
 * ad_id, adgroup_id, created_time } }. Leads from Meta's Lead Ads Testing Tool arrive exactly like real ones.
 *
 * Every lead is first recorded as "received" (LeadAdsLead/{leadgenId}) so nothing is lost when the request runs out of
 * time: leadAdsSweep finishes what is left. Then it is processed (process.js), exactly once per leadgen id.
 */
const metaStore = require("../conversations/meta/store");
const { db } = require("../lib/admin");
const M = require("./meta");
const S = require("./store");
const { processLead } = require("./process");

const MAX_LEADS = 200;
const QUEUE_DELAY_MS = 60 * 1000;

/** The leadgen changes of a webhook body: [{ entryId, value }]. */
function leadgenChanges(payload) {
  const out = [];
  if (payload?.object !== "page") return out;
  for (const entry of Array.isArray(payload.entry) ? payload.entry.slice(0, 100) : []) {
    for (const ch of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (ch?.field === "leadgen" && ch.value && typeof ch.value === "object") out.push({ entryId: entry?.id ? String(entry.id) : "", value: ch.value });
    }
  }
  return out.slice(0, MAX_LEADS);
}

/** First sight of a lead: recorded so the sweep can finish it. Already known (a redelivery): nothing to do here. */
async function recordReceived(conn, leadgenId, value, nowMs) {
  const ref = db.collection(S.LEADS).doc(leadgenId);
  try {
    await ref.create({
      sub_account_id: conn.sub_account_id,
      agency_id: conn.agency_id || null,
      page_id: conn.page_id || conn.id,
      page_name: conn.page_name || "",
      leadgen_id: leadgenId,
      ...(S.safeId(value.form_id) ? { form_id: String(value.form_id) } : {}),
      ...(S.safeId(value.ad_id) ? { ad_id: String(value.ad_id) } : {}),
      ...(S.safeId(value.adgroup_id) ? { adset_id: String(value.adgroup_id) } : {}),
      status: "received",
      source: "webhook",
      attempts: 0,
      next_retry_ms: nowMs + QUEUE_DELAY_MS,
      received_at: new Date(nowMs).toISOString(),
      updated_at: new Date(nowMs).toISOString(),
    });
  } catch (err) {
    const exists = err?.code === 6 || err?.code === "already-exists" || /already exists/i.test(String(err?.message || ""));
    if (!exists) throw err;
  }
}

/**
 * Processes the leadgen changes of a verified webhook body. Returns counts by outcome (merged into metaWebhook's).
 * Never throws. `stopAt`: epoch ms after which leads are only recorded (the sweep processes them).
 */
async function processLeadgen(payload, cfg, { stopAt = Date.now() + 15000, process: run = processLead } = {}) {
  const outcomes = {};
  const add = (k) => { outcomes[k] = (outcomes[k] || 0) + 1; };
  const changes = leadgenChanges(payload);
  if (!changes.length) return outcomes;
  if (!M.leadAdsEnabled(cfg)) {
    for (let i = 0; i < changes.length; i++) add("lead_ads_off");
    return outcomes;
  }
  const conns = new Map();
  for (const { entryId, value } of changes) {
    try {
      const leadgenId = String(value.leadgen_id || "");
      const pageId = String(value.page_id || entryId || "");
      if (!S.safeId(leadgenId) || !S.safeId(pageId)) {
        add("lead_invalid");
        continue;
      }
      if (!conns.has(pageId)) conns.set(pageId, await metaStore.loadConnectionByPage(pageId));
      const conn = conns.get(pageId);
      if (!conn || !conn.sub_account_id) {
        add("lead_no_connection");
        continue;
      }
      const nowMs = Date.now();
      await recordReceived(conn, leadgenId, value, nowMs);
      if (nowMs > stopAt) {
        add("lead_queued");
        continue;
      }
      add(await run({ conn, cfg, leadgenId, hint: value, source: "webhook" }));
    } catch (err) {
      console.error("[leadAds] leadgen change failed:", err?.code || "", String(err?.message || err).slice(0, 200));
      add("lead_error");
    }
  }
  return outcomes;
}

module.exports = { leadgenChanges, recordReceived, processLeadgen };
