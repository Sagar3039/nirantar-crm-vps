/**
 * Meta lead ads ingestion on the VPS: the port of functions/src/leadAds/webhook.js, process.js and the retry half of
 * importer.sweep.
 *
 *   createGraph({ version, appSecret, fetchImpl })   Graph API client (appsecret_proof on every call, 8 s timeout)
 *   verifySignature(raw, header, appSecret)           X-Hub-Signature-256 check (HMAC-SHA256 of the raw body)
 *   parseLeadgenPayload(payload)                      entry[].changes[] with field "leadgen" (100 entries, 200 leads)
 *   ingestLeadgen(pool, payload, { config, graph, stopAt })   record every lead first (LeadAdsLead = dedupe key),
 *                                                     then process as many as fit before stopAt; the rest wait for the sweep
 *   processLead(pool, leadgenId, { config, graph })   exactly once per leadgen id: claim (5 min lease) -> Graph lead ->
 *                                                     form settings -> contact (repo/contacts.js, outbox contact.*) ->
 *                                                     optional opportunity (repo/deals.js, outbox deal.*) -> activity ->
 *                                                     lead "saved" (outbox lead_ad.saved = workflow trigger
 *                                                     facebook_lead_form_submitted)
 *   sweepLeads(pool, { config, graph, budgetMs })     leads due for a retry (2, 10, 30, 120, 360 min; 6 attempts)
 *
 * config: { enabled (LEAD_ADS_ENABLED), appSecret (META_APP_SECRET), verifyToken (META_VERIFY_TOKEN),
 *           graphVersion (META_GRAPH_VERSION, default v21.0), credentialsKey / credentialsKeyOld (CREDENTIALS_KEY[_OLD]) }.
 * Page tokens come from lead_ads_pages.page_token_enc (loaded from the MetaConnection export, sealed with CREDENTIALS_KEY).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { withTx } from "../db/tx.js";
import { currencyFor, parseDealInput } from "../lib/dealModel.js";
import { isId } from "../lib/ids.js";
import * as deals from "../repo/deals.js";
import { contactName, findIntakeContact, openPageToken, ownCustomFieldIds, saveIntakeContact } from "../repo/intake.js";
import { createSecretBox } from "../lib/secretBox.js";
import { customIdsIn, leadContactPatch, mergeLeadTags, normalizeQuestions, parseFieldData, platformOf } from "./fields.js";

export const LEASE_MS = 5 * 60 * 1000;
export const BACKOFF_MIN = [2, 10, 30, 120, 360];
export const MAX_ATTEMPTS = 6;
const LEAD_FIELDS = "id,created_time,field_data,form_id,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,platform,is_organic";
const LEAD_FIELDS_BASIC = "id,created_time,field_data,form_id,ad_id,platform,is_organic";
const RETRYABLE_CODES = new Set([1, 2, 4, 17, 32, 613]);

export class GraphError extends Error {
  constructor(message, { code = null, status = 0, retryable = false } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

export function leadAdsConfig(env = process.env) {
  return {
    enabled: ["1", "true", "yes", "on"].includes(String(env.LEAD_ADS_ENABLED || "").toLowerCase()),
    appSecret: env.META_APP_SECRET || "",
    verifyToken: env.META_VERIFY_TOKEN || "",
    graphVersion: env.META_GRAPH_VERSION || "v21.0",
    credentialsKey: env.CREDENTIALS_KEY || "",
    credentialsKeyOld: env.CREDENTIALS_KEY_OLD || "",
  };
}

const boxes = new WeakMap();
/** The secret box of a lead ads config (cached per config object). */
export function pageTokenBox(config) {
  if (!config) return createSecretBox("");
  if (!boxes.has(config)) boxes.set(config, createSecretBox(config.credentialsKey || "", { oldKeys: [config.credentialsKeyOld].filter(Boolean) }));
  return boxes.get(config);
}
export const isConfigured = (c) => Boolean(c?.appSecret && c?.verifyToken);

export function createGraph({ version = "v21.0", appSecret, fetchImpl = fetch, timeoutMs = 8000, base = "https://graph.facebook.com" }) {
  async function get(path, token, query = {}) {
    const u = new URL(`${base}/${version}/${path}`);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    u.searchParams.set("appsecret_proof", createHmac("sha256", appSecret).update(token).digest("hex"));
    let res;
    try {
      res = await fetchImpl(u.toString(), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new GraphError(`Graph request failed: ${err.message}`, { retryable: true });
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body?.error) {
      const code = Number(body?.error?.code) || null;
      throw new GraphError(body?.error?.message || `Graph HTTP ${res.status}`, { code, status: res.status, retryable: res.status >= 500 || RETRYABLE_CODES.has(code) });
    }
    return body;
  }
  return {
    get,
    async getLead(id, token) {
      try {
        return await get(id, token, { fields: LEAD_FIELDS });
      } catch (err) {
        if ([100, 10, 200].includes(err.code)) return get(id, token, { fields: LEAD_FIELDS_BASIC });
        throw err;
      }
    },
    getForm: (formId, token) => get(formId, token, { fields: "id,name,status,locale,questions" }),
  };
}

export function verifySignature(raw, header, appSecret) {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(String(header || ""));
  if (!m || !appSecret) return false;
  const want = createHmac("sha256", appSecret).update(raw).digest();
  const got = Buffer.from(m[1], "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

export function parseLeadgenPayload(payload) {
  const out = [];
  for (const entry of Array.isArray(payload?.entry) ? payload.entry.slice(0, 100) : []) {
    for (const ch of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (ch?.field !== "leadgen" || !ch.value) continue;
      const v = ch.value;
      const lead = { leadgen_id: String(v.leadgen_id || ""), page_id: String(v.page_id || entry.id || ""), form_id: v.form_id ? String(v.form_id) : null, ad_id: v.ad_id ? String(v.ad_id) : null, adgroup_id: v.adgroup_id ? String(v.adgroup_id) : null, created_time: v.created_time || null };
      if (isId(lead.leadgen_id) && isId(lead.page_id)) out.push(lead);
      if (out.length >= 200) return out;
    }
  }
  return out;
}

const actorFor = (leadgenId) => ({ type: "lead_ads", id: leadgenId, name: "Facebook Lead Ad", source: "lead_ads" });
const ts = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  const d = Number.isFinite(n) && String(v).match(/^\d+$/) ? new Date(n * 1000) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** -> [{ leadgen_id, outcome }] */
export async function ingestLeadgen(pool, payload, { config, graph, stopAt = Date.now() + 15000 } = {}) {
  const leads = parseLeadgenPayload(payload);
  const out = [];
  for (const l of leads) {
    if (!config?.enabled) { out.push({ leadgen_id: l.leadgen_id, outcome: "lead_ads_off" }); continue; }
    const { rows: pages } = await pool.query("SELECT * FROM lead_ads_pages WHERE page_id = $1", [l.page_id]);
    const page = pages[0];
    if (!page) { out.push({ leadgen_id: l.leadgen_id, outcome: "lead_no_connection" }); continue; }
    await pool.query(
      `INSERT INTO lead_ads_leads (leadgen_id, sub_account_id, agency_id, page_id, page_name, form_id, ad_id, adset_id, lead_created_at, status, source, next_retry_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'received', 'webhook', now() + interval '60 seconds') ON CONFLICT (leadgen_id) DO NOTHING`,
      [l.leadgen_id, page.sub_account_id, page.agency_id, page.page_id, page.page_name, l.form_id, l.ad_id, l.adgroup_id, ts(l.created_time)],
    );
    if (Date.now() > stopAt) { out.push({ leadgen_id: l.leadgen_id, outcome: "lead_queued" }); continue; }
    out.push({ leadgen_id: l.leadgen_id, outcome: await processLead(pool, l.leadgen_id, { config, graph }) });
  }
  return out;
}

async function claim(pool, leadgenId) {
  return withTx(pool, actorFor(leadgenId), async (db) => {
    const { rows } = await db.query("SELECT * FROM lead_ads_leads WHERE leadgen_id = $1 FOR UPDATE", [leadgenId]);
    const lead = rows[0];
    if (!lead) return { outcome: "lead_invalid" };
    if (lead.status === "saved" || lead.status === "skipped") return { outcome: "lead_duplicate" };
    if (lead.status === "processing" && lead.claimed_at && Date.now() - lead.claimed_at.getTime() < LEASE_MS) return { outcome: "lead_in_progress" };
    const { rows: c } = await db.query(
      "UPDATE lead_ads_leads SET status = 'processing', attempts = attempts + 1, claimed_at = now(), next_retry_at = now() + interval '5 minutes', updated_at = now() WHERE leadgen_id = $1 RETURNING *",
      [leadgenId],
    );
    return { lead: c[0] };
  });
}

async function failLead(pool, lead, err) {
  const attempts = lead.attempts;
  const retry = err?.retryable !== false && attempts < MAX_ATTEMPTS;
  const mins = BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)];
  await pool.query(
    `UPDATE lead_ads_leads SET status = 'error', error = $2, error_code = $3, claimed_at = NULL, updated_at = now(),
            next_retry_at = CASE WHEN $4 THEN now() + make_interval(mins => $5) END WHERE leadgen_id = $1`,
    [lead.leadgen_id, String(err?.message || err).slice(0, 500), err?.code ? String(err.code) : null, retry, mins],
  );
  if (err?.code === 190 && lead.page_id) await pool.query("UPDATE lead_ads_pages SET leads_error = $2, updated_at = now() WHERE page_id = $1", [lead.page_id, "The Page token expired or was revoked. Reconnect the Page."]);
  return "lead_error";
}

/** Exactly once per leadgen id. -> outcome */
export async function processLead(pool, leadgenId, { config, graph }) {
  const c = await claim(pool, leadgenId);
  if (!c.lead) return c.outcome;
  const lead = c.lead;
  try {
    const { rows: pages } = await pool.query("SELECT * FROM lead_ads_pages WHERE page_id = $1", [lead.page_id]);
    const page = pages[0];
    const pageToken = page ? openPageToken(pageTokenBox(config), page) : null;
    if (!page || page.sub_account_id !== lead.sub_account_id || !pageToken) {
      return failLead(pool, lead, Object.assign(new Error("The Page is no longer connected to this sub-account."), { retryable: false }));
    }
    const data = await graph.getLead(lead.leadgen_id, pageToken);
    const formId = String(data.form_id || lead.form_id || "");
    if (!isId(formId)) return failLead(pool, lead, Object.assign(new Error("The lead has no form."), { retryable: false }));
    const formKey = `${page.page_id}_${formId}`;
    let { rows: forms } = await pool.query("SELECT * FROM lead_ads_forms WHERE id = $1", [formKey]);
    let form = forms[0];
    if (!form) {
      let info = {};
      try { info = await graph.getForm(formId, pageToken); } catch { info = {}; }
      const name = String(info.name || "Lead form").slice(0, 200);
      ({ rows: forms } = await pool.query(
        `INSERT INTO lead_ads_forms (id, sub_account_id, agency_id, page_id, page_name, form_id, form_name, form_status, questions, tags, enabled, configured)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true, false) ON CONFLICT (id) DO UPDATE SET updated_at = now() RETURNING *`,
        [formKey, page.sub_account_id, page.agency_id, page.page_id, page.page_name, formId, name, info.status || null, JSON.stringify(normalizeQuestions(info.questions)), [name.slice(0, 60)]],
      ));
      form = forms[0];
    }
    if (form.enabled === false) {
      await pool.query("UPDATE lead_ads_leads SET status = 'skipped', next_retry_at = NULL, claimed_at = NULL, form_id = $2, form_name = $3, processed_at = now(), updated_at = now() WHERE leadgen_id = $1", [lead.leadgen_id, formId, form.form_name]);
      return "lead_skipped";
    }
    const cfIds = await ownCustomFieldIds(pool, lead.sub_account_id, customIdsIn(form.mapping));
    const patch = leadContactPatch(parseFieldData(data.field_data), { mapping: form.mapping || {}, questions: form.questions || [], customFieldIds: cfIds });
    const platform = platformOf(data);
    const label = platform === "instagram" ? "Instagram" : "Facebook";
    const now = new Date().toISOString();
    const meta = {
      ad_id: data.ad_id || lead.ad_id || null, ad_name: data.ad_name || null, adset_id: data.adset_id || lead.adset_id || null, adset_name: data.adset_name || null,
      campaign_id: data.campaign_id || null, campaign_name: data.campaign_name || null, is_organic: data.is_organic === true,
    };
    const attribution = { source: "facebook_lead_ads", platform, page_id: page.page_id, page_name: page.page_name, form_id: formId, form_name: form.form_name, leadgen_id: lead.leadgen_id, ...meta, captured_at: now };

    const result = await withTx(pool, actorFor(lead.leadgen_id), async (db) => {
      const existing = await findIntakeContact(db, lead.sub_account_id, { contactId: lead.contact_id, email: patch.email, phone: patch.phone || patch.phoneRaw });
      const saved = await saveIntakeContact(db, {
        accountId: lead.sub_account_id, agencyId: lead.agency_id, source: "lead_ads", existing, email: patch.email, phone: patch.phone, fields: patch.fields, custom: patch.custom,
        tags: mergeLeadTags(form.tags || [], patch.tags), attribution, firstNameFallback: `${label} lead`,
        createDefaults: { source: `${label} Lead Ad`, created_source: "facebook_lead_ads" },
      });
      const contact = saved.row;
      let dealId = null;
      if (form.pipeline_id) {
        const pipeline = await deals.getPipeline(db, lead.sub_account_id, form.pipeline_id);
        const id = `leadads_${lead.leadgen_id}`;
        const { rows: dup } = await db.query(
          "SELECT id FROM deals WHERE sub_account_id = $1 AND (id = $2 OR (contact_id = $3 AND pipeline_id = $4 AND status = 'open')) LIMIT 1",
          [lead.sub_account_id, id, contact.id, form.pipeline_id],
        );
        if (pipeline && !dup.length) {
          const input = parseDealInput({ title: `${contactName(contact) || `${label} lead`} - ${form.form_name || "Lead form"}`.slice(0, 300), value: 0, pipeline_id: pipeline.id, ...(form.stage_id ? { stage_id: form.stage_id } : {}), source: `${label} Lead Ad`, contact_id: contact.id, contact_name: contactName(contact), contact_email: contact.email, contact_phone: contact.phone, contact_company: contact.company_name, lead_form_id: formId, leadgen_id: lead.leadgen_id });
          const { rows: sub } = await db.query("SELECT * FROM sub_accounts WHERE id = $1", [lead.sub_account_id]);
          const row = await deals.insertDeal(db, { accountId: lead.sub_account_id, agencyId: lead.agency_id, pipeline, input, currency: currencyFor(sub[0]), meta: { id, createdVia: "facebook_lead_ads" } });
          dealId = row?.id || null;
        } else if (dup.length) dealId = dup[0].id === id ? id : null;
      }
      const title = `${patch.isTest ? "Test lead" : `${label} lead`}: ${form.form_name || "Lead form"}`;
      const description = [...patch.labelled.map((r) => `${r.label}: ${r.value}`), `Source: ${label} Lead Ad${meta.campaign_name ? ` (${meta.campaign_name})` : ""}`].join("\n").slice(0, 4000);
      await db.query(
        `INSERT INTO contact_activities (id, sub_account_id, contact_id, type, body, data, created_at) VALUES ($1, $2, $3, 'lead_ad', $4, $5, coalesce($6::timestamptz, now()))
         ON CONFLICT (id) DO NOTHING`,
        [`leadads_${lead.leadgen_id}`, lead.sub_account_id, contact.id, description, JSON.stringify({ title, direction: "inbound", lead_source: "facebook_lead_ads", platform, page_id: page.page_id, form_id: formId, leadgen_id: lead.leadgen_id, ad_id: meta.ad_id, campaign_id: meta.campaign_id, deal_id: dealId, is_test: patch.isTest }), ts(data.created_time)],
      );
      await db.query(
        `UPDATE lead_ads_leads SET status = 'saved', claimed_at = NULL, next_retry_at = NULL, error = NULL, error_code = NULL, processed_at = now(), updated_at = now(),
                form_id = $2, form_name = $3, contact_id = $4, contact_name = $5, contact_created = $6, opportunity_id = $7, platform = $8, is_test = $9, is_organic = $10,
                ad_id = $11, ad_name = $12, adset_id = $13, adset_name = $14, campaign_id = $15, campaign_name = $16, lead_created_at = coalesce(lead_created_at, $17::timestamptz), answers = $18
          WHERE leadgen_id = $1`,
        [lead.leadgen_id, formId, form.form_name, contact.id, contactName(contact), saved.created, dealId, platform, patch.isTest, meta.is_organic, meta.ad_id, meta.ad_name, meta.adset_id, meta.adset_name, meta.campaign_id, meta.campaign_name, ts(data.created_time), JSON.stringify(patch.labelled.slice(0, 50))],
      );
      await db.query("UPDATE lead_ads_forms SET last_lead_at = now() WHERE id = $1", [formKey]);
      if (lead.source !== "import") await db.query("UPDATE lead_ads_pages SET leads_last_at = now() WHERE page_id = $1", [page.page_id]);
      return saved.created ? "lead_saved_new_contact" : "lead_saved";
    });
    return result;
  } catch (err) {
    return failLead(pool, lead, err);
  }
}

/** Leads due for a (re)try: webhook leads not processed in time, errors with backoff, expired leases. */
export async function sweepLeads(pool, { config, graph, budgetMs = 240000, batch = 50 } = {}) {
  if (!config?.enabled || !isConfigured(config)) return { processed: 0, skipped: "lead ads off" };
  const stop = Date.now() + budgetMs;
  const { rows } = await pool.query("SELECT leadgen_id FROM lead_ads_leads WHERE next_retry_at <= now() ORDER BY next_retry_at LIMIT $1", [batch]);
  const outcomes = {};
  for (const r of rows) {
    if (Date.now() > stop) break;
    const o = await processLead(pool, r.leadgen_id, { config, graph });
    outcomes[o] = (outcomes[o] || 0) + 1;
  }
  return { processed: rows.length, outcomes };
}
