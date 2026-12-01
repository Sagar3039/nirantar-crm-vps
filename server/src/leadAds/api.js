/**
 * The `leadAds` callable on the VPS (POST /v1/callables/leadAds, the Firebase payloads): the port of
 * functions/src/leadAds/api.js + the import half of importer.js, on the tables lead ingestion already uses
 * (302_public_intake.sql: lead_ads_pages = MetaConnection, lead_ads_forms = LeadAdsForm, lead_ads_leads = LeadAdsLead).
 * The question -> field rules (functions/src/leadAds/fields.js) are vendored unchanged (./vendor/fields.cjs); the Graph
 * calls are the vendored leadAds/meta.js (src/meta/vendor/leadAdsMeta.cjs); app config = PlatformSecret/meta of the
 * vendored Meta module. Saving a form here is what ingestion (./process.js processLead) reads for the next lead.
 *
 *   platform admin      appSettings      { configured, lead_ads_enabled, webhook_url, permissions }
 *                       saveAppSettings  { enabled }
 *   anyone in the       status           Pages and their lead status, saved forms, the latest leads, failed count
 *   sub-account         forms            { pageId? } the Pages' lead forms, live from Facebook, with saved settings
 *                       form             { pageId, formId } one form's questions and its settings
 *   sub-account admin   saveForm         { pageId, formId, enabled, mapping, tags, pipeline_id, stage_id }
 *                       enablePage       { pageId }
 *                       import           { pageId, formId, days, runWorkflows, continue } past leads (<= 90 days)
 *                       retry            try failed leads again now
 *   sweepImports(pool)  worker: continues imports nobody is waiting for (importer.sweep's import half).
 * Tokens never leave the server: responses carry names, ids and status only.
 */
import { createRequire } from "node:module";
import { withTx } from "../db/tx.js";
import { configureMeta } from "../meta/index.js";
import { callableRequest, httpError } from "../meta/http.js";
import { ownCustomFieldIds } from "../repo/intake.js";
import * as deals from "../repo/deals.js";
import { createGraph, leadAdsConfig, processLead } from "./process.js";

const require = createRequire(import.meta.url);
const F = require("./vendor/fields.cjs");
const M = require("../meta/vendor/leadAdsMeta.cjs");
const config = require("../meta/vendor/meta/config.cjs");
const metaStore = require("../meta/vendor/meta/store.cjs");
const guardFb = require("../apps/fb/guard.cjs");
const { HttpsError } = require("../apps/fb/https.cjs");

const RECENT_LEADS = 25;
const CALL_BUDGET_MS = 45000;
const MAX_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const IMPORT_LEASE_GRACE_MS = 60 * 1000;
const SWEEP_IMPORTS = 3;
const str = (v, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const safeId = (v) => /^[A-Za-z0-9_-]{1,128}$/.test(String(v || ""));
const formDocId = (pageId, formId) => `${pageId}_${formId}`;
const iso = (v) => (v instanceof Date ? v.toISOString() : v || null);

/* ---- store (functions/src/leadAds/store.js on the PostgreSQL tables) ---------------------------------------------- */

/** lead_ads_forms row -> the LeadAdsForm document shape. */
export function formDoc(r) {
  if (!r) return null;
  return {
    id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id, page_id: r.page_id, page_name: r.page_name || "", form_id: r.form_id, form_name: r.form_name || "",
    form_status: r.form_status || "", questions: r.questions || [], mapping: r.mapping || {}, tags: r.tags || [], pipeline_id: r.pipeline_id || "", stage_id: r.stage_id || "",
    enabled: r.enabled !== false, configured: Boolean(r.configured), last_lead_at: iso(r.last_lead_at), import: r.import || null,
    created_at: iso(r.created_at), updated_at: iso(r.updated_at),
  };
}

export function publicImport(i) {
  return {
    status: i.status || "", days: i.days || null, imported: Number(i.imported) || 0, already: Number(i.already) || 0, skipped: Number(i.skipped) || 0, failed: Number(i.failed) || 0,
    run_workflows: Boolean(i.run_workflows), started_at: i.started_at || null, finished_at: i.finished_at || null, error: i.error || null,
  };
}

export function publicForm(f) {
  return {
    page_id: f.page_id || "", form_id: f.form_id || "", form_name: f.form_name || "", form_status: f.form_status || "", enabled: f.enabled !== false, configured: Boolean(f.configured),
    mapping: f.mapping && typeof f.mapping === "object" ? f.mapping : {}, tags: Array.isArray(f.tags) ? f.tags : [], pipeline_id: f.pipeline_id || "", stage_id: f.stage_id || "",
    questions: Array.isArray(f.questions) ? f.questions : [], last_lead_at: f.last_lead_at || null, import: f.import ? publicImport(f.import) : null,
  };
}

/** lead_ads_leads row -> what a browser may see about one lead. */
export function publicLead(l) {
  return {
    leadgen_id: l.leadgen_id, page_id: l.page_id || "", page_name: l.page_name || "", form_id: l.form_id || "", form_name: l.form_name || "", platform: l.platform || "facebook",
    status: l.status || "received", error: l.status === "error" || l.status === "skipped" ? l.error || null : null, contact_id: l.contact_id || null, contact_name: l.contact_name || "",
    contact_created: Boolean(l.contact_created), opportunity_id: l.opportunity_id || null, is_test: Boolean(l.is_test), source: l.source || "webhook", campaign_name: l.campaign_name || "",
    ad_name: l.ad_name || "", received_at: iso(l.received_at), processed_at: iso(l.processed_at),
  };
}

async function loadForm(db, pageId, formId) {
  if (!safeId(pageId) || !safeId(formId)) return null;
  const { rows } = await db.query("SELECT * FROM lead_ads_forms WHERE id = $1", [formDocId(pageId, formId)]);
  return formDoc(rows[0]);
}
async function listFormsForAccount(db, accountId) {
  const { rows } = await db.query("SELECT * FROM lead_ads_forms WHERE sub_account_id = $1 ORDER BY id", [accountId]);
  return rows.map(formDoc);
}

/* ---- shared checks ---------------------------------------------------------------------------------------------- */

async function loadEnabledConfig() {
  const cfg = await config.loadAppConfig();
  if (!config.isConfigured(cfg)) throw new HttpsError("failed-precondition", "Facebook isn't set up on this platform yet. Ask the platform admin to set up the Meta app.");
  if (!M.leadAdsEnabled(cfg)) throw new HttpsError("failed-precondition", "Facebook Lead Ads aren't turned on for this platform yet. Ask the platform admin to turn them on in Platform Settings.");
  return cfg;
}

async function connectionIn(accountId, pageId) {
  const id = str(pageId, 100);
  const conn = safeId(id) ? await metaStore.loadConnectionByPage(id) : null;
  if (!conn || conn.sub_account_id !== accountId) throw new HttpsError("not-found", "That Facebook Page isn't connected to this sub-account.");
  return conn;
}

function formIdArg(v) {
  const id = str(v, 100);
  if (!safeId(id)) throw new HttpsError("invalid-argument", "Choose a lead form.");
  return id;
}

export function pageLeadStatus(conn) {
  if (conn.status === "needs_reconnect") return { state: "needs_reconnect", message: "Facebook access for this Page expired. Click Reconnect." };
  if (conn.leads_permission === false) return { state: "no_permission", message: "Lead access wasn't allowed when this Page was connected. Click Reconnect and allow every permission." };
  if (conn.can_advertise === false) return { state: "no_permission", message: "Whoever connected this Page can't advertise on it, so Facebook won't share its leads. Reconnect as a Page admin or advertiser." };
  if (conn.leads_subscribed !== true) return { state: "not_subscribed", message: conn.leads_error || "Leads aren't turned on for this Page yet." };
  if (conn.leads_error) return { state: "error", message: conn.leads_error };
  return { state: "receiving", message: null };
}

function publicPage(conn) {
  const s = pageLeadStatus(conn);
  return { page_id: conn.page_id || conn.id, page_name: conn.page_name || "Facebook Page", ig_username: conn.ig_username || null, lead_state: s.state, lead_message: s.message, last_lead_at: conn.leads_last_at || null };
}

/** Lead-ingestion config + Graph client for processLead (as the shared Meta webhook builds them, src/meta/index.js). */
function leadRuntime(apiConfig, cfg, env = process.env) {
  const base = apiConfig.leadAds || leadAdsConfig(env);
  const lc = {
    ...base, enabled: Boolean(base.enabled || cfg?.lead_ads_enabled), appSecret: cfg?.app_secret || base.appSecret, graphVersion: cfg?.graph_version || base.graphVersion,
    credentialsKey: base.credentialsKey || apiConfig.credentialsKey || env.CREDENTIALS_KEY || "", credentialsKeyOld: base.credentialsKeyOld || apiConfig.credentialsKeyOld || env.CREDENTIALS_KEY_OLD || "",
  };
  const graph = apiConfig.leadAdsGraph || createGraph({ version: lc.graphVersion, appSecret: lc.appSecret, ...(apiConfig.metaFetch ? { fetchImpl: apiConfig.metaFetch } : {}) });
  return { config: lc, graph };
}

/* ---- platform settings ------------------------------------------------------------------------------------------ */

function appSettingsView(cfg) {
  return { configured: config.isConfigured(cfg), lead_ads_enabled: M.leadAdsEnabled(cfg), webhook_url: config.webhookUrl(), permissions: [...M.LEAD_SCOPES], updated_at: cfg?.lead_ads_updated_at || null };
}

async function saveAppSettings(input, uid) {
  const cfg = await config.loadAppConfig({ fresh: true });
  const enabled = input?.enabled === true;
  if (enabled && !config.isConfigured(cfg)) throw new HttpsError("failed-precondition", "Set up the Meta app above first.");
  await config.writeAppConfig({ lead_ads_enabled: enabled, lead_ads_updated_at: new Date().toISOString(), lead_ads_updated_by: uid || null });
  return appSettingsView(await config.loadAppConfig({ fresh: true }));
}

/* ---- status / forms --------------------------------------------------------------------------------------------- */

async function status(pool, accountId, canManage) {
  const cfg = await config.loadAppConfig();
  const conns = await metaStore.listConnectionsForAccount(accountId);
  const forms = await listFormsForAccount(pool, accountId);
  const { rows: recent } = await pool.query("SELECT * FROM lead_ads_leads WHERE sub_account_id = $1 ORDER BY received_at DESC LIMIT $2", [accountId, RECENT_LEADS]);
  const { rows: failed } = await pool.query("SELECT count(*)::int AS n FROM (SELECT 1 FROM lead_ads_leads WHERE sub_account_id = $1 AND status = 'error' LIMIT 500) x", [accountId]);
  const pages = conns.map(publicPage);
  const lastLead = [...pages.map((p) => p.last_lead_at), ...forms.map((f) => f.last_lead_at)].filter(Boolean).sort().pop() || null;
  return {
    appConfigured: config.isConfigured(cfg), leadAdsEnabled: config.isConfigured(cfg) && M.leadAdsEnabled(cfg), canManage, pages,
    forms: forms.map(publicForm).sort((a, b) => a.form_name.localeCompare(b.form_name)), recent: recent.map(publicLead), failed_count: failed[0]?.n || 0, last_lead_at: lastLead,
  };
}

async function pageForms(cfg, conn, saved) {
  const pageId = conn.page_id || conn.id;
  try {
    const list = await M.listForms({ cfg, token: conn.page_token, pageId });
    return {
      page_id: pageId, page_name: conn.page_name || "Facebook Page", error: null,
      forms: list.filter((f) => String(f.status || "").toUpperCase() !== "DELETED").map((f) => {
        const s = saved.get(formDocId(pageId, String(f.id)));
        return {
          form_id: String(f.id), form_name: str(f.name, 200) || `Lead form ${f.id}`, status: str(f.status, 30), leads_count: Number.isFinite(Number(f.leads_count)) ? Number(f.leads_count) : null,
          created_time: f.created_time || null, question_count: Array.isArray(f.questions) ? f.questions.length : null, settings: s && s.sub_account_id === conn.sub_account_id ? publicForm(s) : null,
        };
      }),
    };
  } catch (err) {
    return { page_id: pageId, page_name: conn.page_name || "Facebook Page", error: M.leadErrorMessage(err), forms: [] };
  }
}

async function forms(pool, accountId, pageId) {
  const cfg = await loadEnabledConfig();
  const conns = pageId ? [await connectionIn(accountId, pageId)] : await metaStore.listConnectionsForAccount(accountId);
  const saved = new Map((await listFormsForAccount(pool, accountId)).map((f) => [f.id, f]));
  const pages = [];
  for (const conn of conns.slice(0, 20)) pages.push(await pageForms(cfg, conn, saved));
  return { pages };
}

function defaultSettings(pageId, formId, name, questions) {
  return {
    page_id: pageId, form_id: formId, form_name: name, form_status: "", enabled: true, configured: false, mapping: {},
    tags: [String(name || "").slice(0, 60)].filter(Boolean), pipeline_id: "", stage_id: "", questions, last_lead_at: null, import: null,
  };
}

async function formDetail(pool, accountId, pageId, formId) {
  const cfg = await loadEnabledConfig();
  const conn = await connectionIn(accountId, pageId);
  const stored = await loadForm(pool, conn.page_id || conn.id, formId);
  const mine = stored && stored.sub_account_id === accountId ? stored : null;
  let live = null;
  let warning = null;
  try {
    live = await M.fetchForm({ cfg, token: conn.page_token, formId });
  } catch (err) {
    if (!mine) throw new HttpsError("failed-precondition", M.leadErrorMessage(err));
    warning = `Showing the questions saved earlier: ${M.leadErrorMessage(err)}`;
  }
  const questions = live ? F.normalizeQuestions(live.questions) : mine.questions || [];
  const name = str(live?.name, 200) || mine?.form_name || `Lead form ${formId}`;
  const settings = mine ? publicForm({ ...mine, questions }) : defaultSettings(conn.page_id || conn.id, formId, name, questions);
  return {
    page: publicPage(conn),
    form: { form_id: formId, form_name: name, status: str(live?.status, 30) || mine?.form_status || "", questions },
    settings,
    targets: Object.fromEntries(questions.map((q) => [q.key, F.targetFor(q.key, settings.mapping, q)])),
    warning,
  };
}

/* ---- saveForm: the form -> field mapping ingestion reads ------------------------------------------------------------ */

async function saveForm(pool, caller, input) {
  const accountId = caller.accountId;
  const cfg = await loadEnabledConfig();
  const conn = await connectionIn(accountId, input?.pageId);
  const pageId = conn.page_id || conn.id;
  const formId = formIdArg(input?.formId);

  let list;
  try {
    list = await M.listForms({ cfg, token: conn.page_token, pageId });
  } catch (err) {
    throw new HttpsError("failed-precondition", M.leadErrorMessage(err));
  }
  const form = list.find((f) => String(f.id) === formId);
  if (!form) throw new HttpsError("not-found", "That lead form isn't on this Facebook Page.");
  const questions = F.normalizeQuestions(form.questions);

  const wanted = F.customIdsIn(input?.mapping && typeof input.mapping === "object" ? Object.fromEntries(Object.entries(input.mapping).map(([k, v]) => [k, typeof v === "string" ? v.trim() : ""])) : {});
  const customFieldIds = await ownCustomFieldIds(pool, accountId, wanted.filter(safeId));
  if (wanted.some((id) => !customFieldIds.has(id))) throw new HttpsError("invalid-argument", "One of the custom fields you picked no longer exists. Pick it again.");
  const mapping = F.cleanMapping(input?.mapping, { questions, customFieldIds });

  const tags = F.mergeTags(Array.isArray(input?.tags) ? input.tags.slice(0, 20) : []);
  let pipelineId = str(input?.pipeline_id, 128);
  let stageId = str(input?.stage_id, 128);
  if (pipelineId) {
    const pipeline = safeId(pipelineId) ? await deals.getPipeline(pool, accountId, pipelineId) : null;
    if (!pipeline) throw new HttpsError("invalid-argument", "That pipeline wasn't found in this sub-account.");
    const stages = Array.isArray(pipeline.stages) ? pipeline.stages : [];
    if (stageId && !stages.some((s) => s && s.id === stageId)) throw new HttpsError("invalid-argument", "That stage isn't in the chosen pipeline.");
    if (!stages.length) throw new HttpsError("invalid-argument", "That pipeline has no stages yet. Add one under Opportunities first.");
  } else {
    pipelineId = "";
    stageId = "";
  }

  const id = formDocId(pageId, formId);
  const actor = { type: "user", id: caller.uid, name: caller.profile?.full_name || caller.token?.email || null, source: "web" };
  const row = await withTx(pool, actor, async (db) => {
    const { rows: cur } = await db.query("SELECT * FROM lead_ads_forms WHERE id = $1 FOR UPDATE", [id]);
    const keep = cur[0] && cur[0].sub_account_id === accountId ? cur[0] : null;
    const values = [
      id, accountId, conn.agency_id || caller.subAccount?.agency_id || null, pageId, conn.page_name || "", formId, str(form.name, 200) || `Lead form ${formId}`, str(form.status, 30),
      JSON.stringify(questions), JSON.stringify(mapping), tags, pipelineId || null, stageId || null, input?.enabled !== false,
    ];
    // The whole mapping is replaced (questions mapped earlier and now cleared must go); a form of another sub-account
    // (Page moved) starts over: no last lead, no import.
    const { rows } = await db.query(
      `INSERT INTO lead_ads_forms (id, sub_account_id, agency_id, page_id, page_name, form_id, form_name, form_status, questions, mapping, tags, pipeline_id, stage_id, enabled, configured, last_lead_at, import, import_next_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, true, NULL, NULL, NULL)
       ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, page_id = EXCLUDED.page_id, page_name = EXCLUDED.page_name,
         form_id = EXCLUDED.form_id, form_name = EXCLUDED.form_name, form_status = EXCLUDED.form_status, questions = EXCLUDED.questions, mapping = EXCLUDED.mapping,
         tags = EXCLUDED.tags, pipeline_id = EXCLUDED.pipeline_id, stage_id = EXCLUDED.stage_id, enabled = EXCLUDED.enabled, configured = true,
         last_lead_at = CASE WHEN $15 THEN lead_ads_forms.last_lead_at END, import = CASE WHEN $15 THEN lead_ads_forms.import END,
         import_next_at = CASE WHEN $15 THEN lead_ads_forms.import_next_at END, updated_at = now()
       RETURNING *`,
      [...values, Boolean(keep)],
    );
    return rows[0];
  });
  return { settings: publicForm(formDoc(row)) };
}

/* ---- Page subscription ------------------------------------------------------------------------------------------ */

async function enablePage(pool, accountId, pageId) {
  const cfg = await loadEnabledConfig();
  const conn = await connectionIn(accountId, pageId);
  const id = conn.page_id || conn.id;
  let result;
  try {
    result = await M.subscribePage({ cfg, pageId: id, token: conn.page_token, leads: true });
  } catch (err) {
    const message = M.leadErrorMessage(err);
    await pool.query(
      `UPDATE lead_ads_pages SET leads_subscribed = false, leads_error = $2, status = CASE WHEN $3 THEN 'needs_reconnect' ELSE status END,
              data = CASE WHEN $3 THEN data || jsonb_build_object('last_error', $2::text) ELSE data END, updated_at = now() WHERE page_id = $1`,
      [id, message, err?.code === 190],
    ).catch(() => {});
    throw new HttpsError("failed-precondition", message);
  }
  await pool.query("UPDATE lead_ads_pages SET leads_subscribed = $2, leads_error = $3, updated_at = now() WHERE page_id = $1", [id, result.leadsSubscribed, result.leadsError]);
  if (!result.leadsSubscribed) throw new HttpsError("failed-precondition", result.leadsError || "Facebook didn't turn on leads for this Page. Click Reconnect and allow every permission.");
  return { page: publicPage({ ...conn, leads_subscribed: true, leads_error: null }) };
}

/* ---- import (functions/src/leadAds/importer.js) ----------------------------------------------------------------- */

function countOutcome(state, outcome) {
  if (outcome === "lead_saved" || outcome === "lead_saved_new_contact") state.imported += 1;
  else if (outcome === "lead_duplicate" || outcome === "lead_in_progress") state.already += 1;
  else if (outcome === "lead_skipped") state.skipped += 1;
  else state.failed += 1;
}

export async function startImport(pool, { conn, formId, days, runWorkflows, uid, nowMs = Date.now() }) {
  const pageId = conn.page_id || conn.id;
  const d = Math.max(1, Math.min(MAX_DAYS, Math.floor(Number(days) || MAX_DAYS)));
  const state = {
    status: "running", days: d, since_ms: nowMs - d * DAY_MS, after: null, imported: 0, already: 0, skipped: 0, failed: 0, run_workflows: Boolean(runWorkflows),
    started_at: new Date(nowMs).toISOString(), started_by: uid || null, finished_at: null, error: null, lease_until_ms: 0,
  };
  await withTx(pool, { type: "user", id: uid || "system", source: "web" }, async (db) => {
    const id = formDocId(pageId, formId);
    const { rows } = await db.query("SELECT * FROM lead_ads_forms WHERE id = $1 FOR UPDATE", [id]);
    const cur = rows[0];
    if (cur?.import?.status === "running" && Number(cur.import.lease_until_ms) > nowMs) throw Object.assign(new Error("An import of this form is already running."), { code: "already-running" });
    if (cur && cur.sub_account_id === conn.sub_account_id) {
      await db.query("UPDATE lead_ads_forms SET import = $2, import_next_at = to_timestamp($3 / 1000.0), updated_at = now() WHERE id = $1", [id, JSON.stringify(state), nowMs]);
    } else {
      await db.query(
        `INSERT INTO lead_ads_forms (id, sub_account_id, agency_id, page_id, page_name, form_id, import, import_next_at) VALUES ($1, $2, $3, $4, $5, $6, $7, to_timestamp($8 / 1000.0))
         ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, page_name = EXCLUDED.page_name, import = EXCLUDED.import,
           import_next_at = EXCLUDED.import_next_at, updated_at = now()`,
        [id, conn.sub_account_id, conn.agency_id || null, pageId, conn.page_name || "", formId, JSON.stringify(state), nowMs],
      );
    }
  });
  return state;
}

async function leaseImport(pool, id, nowMs, leaseMs) {
  return withTx(pool, { type: "system", source: "lead_ads" }, async (db) => {
    const { rows } = await db.query("SELECT import FROM lead_ads_forms WHERE id = $1 FOR UPDATE", [id]);
    const imp = rows[0]?.import;
    if (!imp || imp.status !== "running" || Number(imp.lease_until_ms) > nowMs) return null;
    const next = { ...imp, lease_until_ms: nowMs + leaseMs };
    await db.query("UPDATE lead_ads_forms SET import = $2 WHERE id = $1", [id, JSON.stringify(next)]);
    return next;
  });
}

/** Works on a running import until `deadline` (newest leads first, each through processLead). -> the import state */
export async function continueImport(pool, { conn, cfg, formId, deadline, lead, nowMs = Date.now() }) {
  const pageId = conn.page_id || conn.id;
  const id = formDocId(pageId, formId);
  const state = await leaseImport(pool, id, nowMs, Math.max(0, deadline - nowMs) + IMPORT_LEASE_GRACE_MS);
  if (!state) return (await loadForm(pool, pageId, formId))?.import || null;
  state.error = null;
  const save = async ({ final = false, nextMs } = {}) => {
    const now = Date.now();
    const done = state.status !== "running";
    const next = nextMs !== undefined ? nextMs : done ? null : now + 60 * 1000;
    await pool.query("UPDATE lead_ads_forms SET import = $2, import_next_at = CASE WHEN $3::float8 IS NULL THEN NULL ELSE to_timestamp($3::float8 / 1000.0) END, updated_at = now() WHERE id = $1",
      [id, JSON.stringify({ ...state, lease_until_ms: final ? 0 : state.lease_until_ms }), next]);
  };
  const run = async (l) => {
    await pool.query(
      `INSERT INTO lead_ads_leads (leadgen_id, sub_account_id, agency_id, page_id, page_name, form_id, ad_id, adset_id, lead_created_at, status, source, run_workflows)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'received', 'import', $10) ON CONFLICT (leadgen_id) DO NOTHING`,
      [String(l.id), conn.sub_account_id, conn.agency_id || null, pageId, conn.page_name || null, formId, l.ad_id || null, l.adset_id || null, leadTime(l.created_time), state.run_workflows],
    );
    return processLead(pool, String(l.id), lead);
  };
  try {
    let done = false;
    while (!done && Date.now() < deadline) {
      const page = await M.listFormLeads({ cfg, token: conn.page_token, formId, sinceSec: Math.floor(state.since_ms / 1000), after: state.after });
      for (const l of page.leads) {
        const created = Date.parse(String(l.created_time || "").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
        if (Number.isFinite(created) && created < state.since_ms) { done = true; break; }
        if (Date.now() >= deadline) break;
        countOutcome(state, await run(l));
      }
      if (Date.now() >= deadline && !done) break;
      if (!page.after) done = true;
      else state.after = page.after;
      await save();
    }
    if (done) {
      state.status = "done";
      state.finished_at = new Date().toISOString();
    }
    await save({ final: true });
    return { ...state, lease_until_ms: 0 };
  } catch (err) {
    const retryable = M.isRetryable(err);
    state.error = M.leadErrorMessage(err);
    if (!retryable) {
      state.status = "error";
      state.finished_at = new Date().toISOString();
    }
    await save(retryable ? { final: true, nextMs: Date.now() + 10 * 60 * 1000 } : { final: true }).catch(() => {});
    return state;
  }
}

const leadTime = (v) => {
  if (!v) return null;
  const t = Date.parse(String(v).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

async function runImport(pool, apiConfig, caller, input) {
  const accountId = caller.accountId;
  const cfg = await loadEnabledConfig();
  const conn = await connectionIn(accountId, input?.pageId);
  const formId = formIdArg(input?.formId);
  const deadline = Date.now() + CALL_BUDGET_MS;
  if (input?.continue !== true) {
    try {
      await startImport(pool, { conn, formId, days: input?.days, runWorkflows: input?.runWorkflows === true, uid: caller.uid });
    } catch (err) {
      if (err?.code !== "already-running") throw err;
    }
  } else {
    const f = await loadForm(pool, conn.page_id || conn.id, formId);
    if (!f || f.sub_account_id !== accountId || !f.import) throw new HttpsError("not-found", "There's no import to continue for this form. Start one first.");
  }
  const state = await continueImport(pool, { conn, cfg, formId, deadline, lead: leadRuntime(apiConfig, cfg) });
  return { import: state ? publicImport(state) : null };
}

/** Imports nobody is waiting for (the browser closed): the import half of the Firebase leadAdsSweep. */
export async function sweepImports(pool, apiConfig = {}, { budgetMs = 240000 } = {}) {
  configureMeta(pool, apiConfig);
  const deadline = Date.now() + budgetMs;
  let cfg = null;
  try { cfg = await config.loadAppConfig({ fresh: true }); } catch { cfg = null; }
  if (!config.isConfigured(cfg) || !M.leadAdsEnabled(cfg)) return { imports: 0, skipped: "lead_ads_off" };
  const { rows } = await pool.query("SELECT * FROM lead_ads_forms WHERE import_next_at <= now() ORDER BY import_next_at LIMIT $1", [SWEEP_IMPORTS]);
  let n = 0;
  for (const r of rows) {
    if (Date.now() > deadline - 30000) break;
    const conn = await metaStore.loadConnectionByPage(r.page_id).catch(() => null);
    if (!conn || conn.sub_account_id !== r.sub_account_id) {
      await pool.query("UPDATE lead_ads_forms SET import = coalesce(import, '{}'::jsonb) || $2::jsonb, import_next_at = NULL WHERE id = $1",
        [r.id, JSON.stringify({ status: "error", error: "This Facebook Page is no longer connected.", finished_at: new Date().toISOString(), lease_until_ms: 0 })]);
      continue;
    }
    await continueImport(pool, { conn, cfg, formId: r.form_id, deadline: Math.min(deadline, Date.now() + 120000), lead: leadRuntime(apiConfig, cfg) });
    n += 1;
  }
  return { imports: n };
}

export function startLeadAdsImportSweep(pool, { config: apiConfig = {}, everyMs = 10 * 60 * 1000, log = () => {} } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await sweepImports(pool, apiConfig);
      if (r.imports) log(`[lead-ads] continued ${r.imports} import(s)`);
    } catch (err) {
      log(`[lead-ads] import sweep failed: ${err.message}`);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer), tick };
}

/* ---- retry ------------------------------------------------------------------------------------------------------ */

async function retryFailed(pool, apiConfig, caller) {
  const accountId = caller.accountId;
  const cfg = await loadEnabledConfig();
  const lead = leadRuntime(apiConfig, cfg);
  const { rows } = await pool.query("SELECT * FROM lead_ads_leads WHERE sub_account_id = $1 AND status = 'error' ORDER BY received_at LIMIT 200", [accountId]);
  const deadline = Date.now() + CALL_BUDGET_MS;
  const out = { retried: 0, saved: 0, failed: 0, remaining: 0 };
  for (const l of rows) {
    if (Date.now() > deadline) {
      await pool.query("UPDATE lead_ads_leads SET next_retry_at = now(), attempts = 0 WHERE leadgen_id = $1", [l.leadgen_id]);
      out.remaining += 1;
      continue;
    }
    const conn = await metaStore.loadConnectionByPage(l.page_id).catch(() => null);
    if (!conn || conn.sub_account_id !== accountId) { out.failed += 1; continue; }
    await pool.query("UPDATE lead_ads_leads SET attempts = 0 WHERE leadgen_id = $1", [l.leadgen_id]);
    out.retried += 1;
    const outcome = await processLead(pool, l.leadgen_id, lead);
    if (["lead_saved", "lead_saved_new_contact", "lead_duplicate", "lead_skipped"].includes(outcome)) out.saved += 1;
    else out.failed += 1;
  }
  return out;
}

/* ---- the callable ----------------------------------------------------------------------------------------------- */

async function handle(pool, apiConfig, request) {
  const data = request.data || {};
  const action = String(data.action || "");
  switch (action) {
    case "appSettings":
      await guardFb.requirePlatformAdmin(request);
      return appSettingsView(await config.loadAppConfig({ fresh: true }));
    case "saveAppSettings": {
      const caller = await guardFb.requirePlatformAdmin(request);
      return saveAppSettings(data, caller.uid);
    }
    case "status": {
      const accountId = await guardFb.requireAccountAccess(request, data.accountId);
      let canManage = false;
      try {
        await guardFb.requireSubAccountAdmin(request, accountId);
        canManage = true;
      } catch {
        canManage = false;
      }
      return status(pool, accountId, canManage);
    }
    case "forms": {
      const accountId = await guardFb.requireAccountAccess(request, data.accountId);
      return forms(pool, accountId, data.pageId ? str(data.pageId, 100) : null);
    }
    case "form": {
      const accountId = await guardFb.requireAccountAccess(request, data.accountId);
      return formDetail(pool, accountId, data.pageId, formIdArg(data.formId));
    }
    case "saveForm":
      return saveForm(pool, await guardFb.requireSubAccountAdmin(request, data.accountId), data);
    case "enablePage": {
      const caller = await guardFb.requireSubAccountAdmin(request, data.accountId);
      return enablePage(pool, caller.accountId, data.pageId);
    }
    case "import":
      return runImport(pool, apiConfig, await guardFb.requireSubAccountAdmin(request, data.accountId), data);
    case "retry":
      return retryFailed(pool, apiConfig, await guardFb.requireSubAccountAdmin(request, data.accountId));
    default:
      // permission first: a stranger learns nothing from the action name
      if (data.accountId !== undefined) await guardFb.requireAccountAccess(request, data.accountId);
      else await guardFb.requireActiveUser(request);
      throw new HttpsError("invalid-argument", `Unknown Lead Ads action "${action}".`);
  }
}

/** POST /v1/callables/leadAds */
export function leadAdsApiRoutes(api, { pool, guard, HttpError, config: apiConfig = {} }) {
  api.post("/callables/leadAds", async (req) => {
    configureMeta(pool, apiConfig);
    try {
      return await handle(pool, apiConfig, callableRequest(req, { pool, guard }));
    } catch (err) {
      throw httpError(HttpError, err);
    }
  });
}
