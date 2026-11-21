/**
 * Facebook & Instagram Lead Ads: the `leadAds` callable (one function, an `action` per request) and leadAdsSweep.
 *
 *   platform admin      appSettings      { configured, lead_ads_enabled, webhook_url, permissions }
 *                       saveAppSettings  { enabled } - turn Lead Ads on for every sub-account (after the Meta app has
 *                                        the lead permissions and the Page webhook's leadgen field)
 *   anyone in the       status           Pages and their lead status, saved forms, the latest leads, failed count
 *   sub-account         forms            { pageId? } the Pages' lead forms, live from Facebook, with saved settings
 *                       form             { pageId, formId } one form's questions and its settings
 *   sub-account admin   saveForm         { pageId, formId, enabled, mapping, tags, pipeline_id, stage_id }
 *                       enablePage       { pageId } subscribe a Page connected before Lead Ads were on
 *                       import           { pageId, formId, days, runWorkflows, continue } past leads (<= 90 days)
 *                       retry            try failed leads again now
 *
 *   leadAdsSweep (every 10 minutes): retries, unfinished leads and imports (importer.sweep).
 * Tokens never leave the server: responses carry names, ids and status only.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { db } = require("../lib/admin");
const { requirePlatformAdmin, requireSubAccountAdmin, requireAccountAccess } = require("../lib/guard");
const config = require("../conversations/meta/config");
const metaStore = require("../conversations/meta/store");
const F = require("./fields");
const M = require("./meta");
const S = require("./store");
const importer = require("./importer");
const { processLead } = require("./process");

const RECENT_LEADS = 25;
const CALL_BUDGET_MS = 45000;
const str = (v, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// ---- shared checks ---------------------------------------------------------------------------------

async function loadEnabledConfig() {
  const cfg = await config.loadAppConfig();
  if (!config.isConfigured(cfg)) throw new HttpsError("failed-precondition", "Facebook isn't set up on this platform yet. Ask the platform admin to set up the Meta app.");
  if (!M.leadAdsEnabled(cfg)) throw new HttpsError("failed-precondition", "Facebook Lead Ads aren't turned on for this platform yet. Ask the platform admin to turn them on in Platform Settings.");
  return cfg;
}

async function connectionIn(accountId, pageId) {
  const id = str(pageId, 100);
  const conn = S.safeId(id) ? await metaStore.loadConnectionByPage(id) : null;
  if (!conn || conn.sub_account_id !== accountId) throw new HttpsError("not-found", "That Facebook Page isn't connected to this sub-account.");
  return conn;
}

function formIdArg(v) {
  const id = str(v, 100);
  if (!S.safeId(id)) throw new HttpsError("invalid-argument", "Choose a lead form.");
  return id;
}

/** The Page's lead status as people should read it. */
function pageLeadStatus(conn) {
  if (conn.status === "needs_reconnect") return { state: "needs_reconnect", message: "Facebook access for this Page expired. Click Reconnect." };
  if (conn.leads_permission === false) return { state: "no_permission", message: "Lead access wasn't allowed when this Page was connected. Click Reconnect and allow every permission." };
  if (conn.can_advertise === false) return { state: "no_permission", message: "Whoever connected this Page can't advertise on it, so Facebook won't share its leads. Reconnect as a Page admin or advertiser." };
  if (conn.leads_subscribed !== true) return { state: "not_subscribed", message: conn.leads_error || "Leads aren't turned on for this Page yet." };
  if (conn.leads_error) return { state: "error", message: conn.leads_error };
  return { state: "receiving", message: null };
}

function publicPage(conn) {
  const s = pageLeadStatus(conn);
  return {
    page_id: conn.page_id || conn.id,
    page_name: conn.page_name || "Facebook Page",
    ig_username: conn.ig_username || null,
    lead_state: s.state,
    lead_message: s.message,
    last_lead_at: conn.leads_last_at || null,
  };
}

// ---- platform settings -----------------------------------------------------------------------------

function appSettingsView(cfg) {
  return {
    configured: config.isConfigured(cfg),
    lead_ads_enabled: M.leadAdsEnabled(cfg),
    webhook_url: config.webhookUrl(),
    permissions: [...M.LEAD_SCOPES],
    updated_at: cfg?.lead_ads_updated_at || null,
  };
}

async function saveAppSettings(input, uid) {
  const cfg = await config.loadAppConfig({ fresh: true });
  const enabled = input?.enabled === true;
  if (enabled && !config.isConfigured(cfg)) throw new HttpsError("failed-precondition", "Set up the Meta app above first.");
  await config.writeAppConfig({ lead_ads_enabled: enabled, lead_ads_updated_at: new Date().toISOString(), lead_ads_updated_by: uid || null });
  return appSettingsView(await config.loadAppConfig({ fresh: true }));
}

// ---- status ----------------------------------------------------------------------------------------

async function status(accountId, canManage) {
  const cfg = await config.loadAppConfig();
  const conns = await metaStore.listConnectionsForAccount(accountId);
  const forms = await S.listFormsForAccount(accountId);
  let recent = [];
  try {
    const snap = await db.collection(S.LEADS).where("sub_account_id", "==", accountId).orderBy("received_at", "desc").limit(RECENT_LEADS).get();
    recent = snap.docs.map((d) => S.publicLead({ id: d.id, ...d.data() }));
  } catch (err) {
    console.warn("[leadAds] recent leads not loaded:", err?.message || err);
  }
  let failed = 0;
  try {
    failed = (await db.collection(S.LEADS).where("sub_account_id", "==", accountId).where("status", "==", "error").limit(500).get()).size;
  } catch {
    failed = 0;
  }
  const pages = conns.map(publicPage);
  const lastLead = [...pages.map((p) => p.last_lead_at), ...forms.map((f) => f.last_lead_at)].filter(Boolean).sort().pop() || null;
  return {
    appConfigured: config.isConfigured(cfg),
    leadAdsEnabled: config.isConfigured(cfg) && M.leadAdsEnabled(cfg),
    canManage,
    pages,
    forms: forms.map(S.publicForm).sort((a, b) => a.form_name.localeCompare(b.form_name)),
    recent,
    failed_count: failed,
    last_lead_at: lastLead,
  };
}

// ---- forms -----------------------------------------------------------------------------------------

async function pageForms(cfg, conn, saved) {
  const pageId = conn.page_id || conn.id;
  try {
    const list = await M.listForms({ cfg, token: conn.page_token, pageId });
    return {
      page_id: pageId,
      page_name: conn.page_name || "Facebook Page",
      error: null,
      forms: list.filter((f) => String(f.status || "").toUpperCase() !== "DELETED").map((f) => {
        const s = saved.get(S.formDocId(pageId, String(f.id)));
        return {
          form_id: String(f.id),
          form_name: str(f.name, 200) || `Lead form ${f.id}`,
          status: str(f.status, 30),
          leads_count: Number.isFinite(Number(f.leads_count)) ? Number(f.leads_count) : null,
          created_time: f.created_time || null,
          question_count: Array.isArray(f.questions) ? f.questions.length : null,
          settings: s && s.sub_account_id === conn.sub_account_id ? S.publicForm(s) : null,
        };
      }),
    };
  } catch (err) {
    return { page_id: pageId, page_name: conn.page_name || "Facebook Page", error: M.leadErrorMessage(err), forms: [] };
  }
}

async function forms(accountId, pageId) {
  const cfg = await loadEnabledConfig();
  const conns = pageId ? [await connectionIn(accountId, pageId)] : await metaStore.listConnectionsForAccount(accountId);
  const saved = new Map((await S.listFormsForAccount(accountId)).map((f) => [f.id, f]));
  const pages = [];
  for (const conn of conns.slice(0, 20)) pages.push(await pageForms(cfg, conn, saved));
  return { pages };
}

/** The settings a form starts with (what a lead would get today if nobody changed anything). */
function defaultSettings(pageId, formId, name, questions) {
  return {
    page_id: pageId, form_id: formId, form_name: name, form_status: "", enabled: true, configured: false, mapping: {},
    tags: [String(name || "").slice(0, 60)].filter(Boolean), pipeline_id: "", stage_id: "", questions, last_lead_at: null, import: null,
  };
}

/** Live form questions (or the saved copy when Facebook doesn't answer), with each question's current target. */
async function formDetail(accountId, pageId, formId) {
  const cfg = await loadEnabledConfig();
  const conn = await connectionIn(accountId, pageId);
  const stored = await S.loadForm(conn.page_id || conn.id, formId);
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
  const settings = mine ? S.publicForm({ ...mine, questions }) : defaultSettings(conn.page_id || conn.id, formId, name, questions);
  return {
    page: publicPage(conn),
    form: { form_id: formId, form_name: name, status: str(live?.status, 30) || mine?.form_status || "", questions },
    settings,
    targets: Object.fromEntries(questions.map((q) => [q.key, F.targetFor(q.key, settings.mapping, q)])),
    warning,
  };
}

async function accountCustomFieldIds(accountId, ids) {
  const out = new Set();
  for (const id of ids) {
    if (!S.safeId(id)) continue;
    const snap = await db.collection("CustomField").doc(id).get();
    const cf = snap.exists ? snap.data() : null;
    if (cf && (!cf.sub_account_id || cf.sub_account_id === accountId)) out.add(id);
  }
  return out;
}

async function saveForm(caller, input) {
  const accountId = caller.accountId;
  const cfg = await loadEnabledConfig();
  const conn = await connectionIn(accountId, input?.pageId);
  const pageId = conn.page_id || conn.id;
  const formId = formIdArg(input?.formId);

  // The form must belong to this Page (and we want its current questions to validate the mapping against).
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
  const customFieldIds = await accountCustomFieldIds(accountId, wanted);
  const missing = wanted.filter((id) => !customFieldIds.has(id));
  if (missing.length) throw new HttpsError("invalid-argument", "One of the custom fields you picked no longer exists. Pick it again.");
  const mapping = F.cleanMapping(input?.mapping, { questions, customFieldIds });

  const tags = F.mergeTags(Array.isArray(input?.tags) ? input.tags.slice(0, 20) : []);
  let pipelineId = str(input?.pipeline_id, 128);
  let stageId = str(input?.stage_id, 128);
  if (pipelineId) {
    const p = S.safeId(pipelineId) ? await db.collection("Pipeline").doc(pipelineId).get() : null;
    const pipeline = p && p.exists && p.data()?.sub_account_id === accountId ? p.data() : null;
    if (!pipeline) throw new HttpsError("invalid-argument", "That pipeline wasn't found in this sub-account.");
    const stages = Array.isArray(pipeline.stages) ? pipeline.stages : [];
    if (stageId && !stages.some((s) => s && s.id === stageId)) throw new HttpsError("invalid-argument", "That stage isn't in the chosen pipeline.");
    if (!stages.length) throw new HttpsError("invalid-argument", "That pipeline has no stages yet. Add one under Opportunities first.");
  } else {
    pipelineId = "";
    stageId = "";
  }

  const ref = db.collection(S.FORMS).doc(S.formDocId(pageId, formId));
  const now = new Date().toISOString();
  const cur = await ref.get();
  const keep = cur.exists && cur.data()?.sub_account_id === accountId ? cur.data() : null;
  const doc = {
    sub_account_id: accountId,
    agency_id: conn.agency_id || caller.subAccount?.agency_id || null,
    page_id: pageId,
    page_name: conn.page_name || "",
    form_id: formId,
    form_name: str(form.name, 200) || `Lead form ${formId}`,
    form_status: str(form.status, 30),
    questions,
    mapping,
    tags,
    pipeline_id: pipelineId,
    stage_id: stageId,
    enabled: input?.enabled !== false,
    configured: true,
    created_at: keep?.created_at || now,
    updated_at: now,
    updated_by: caller.uid,
    ...(keep ? {} : { last_lead_at: null, import: null, import_next_ms: null }),
  };
  // update() replaces `mapping` as a whole (set+merge would keep questions mapped earlier and now cleared).
  if (keep) await ref.update(doc);
  else await ref.set(doc);
  return { settings: S.publicForm({ ...(keep || {}), ...doc }) };
}

// ---- Page subscription -----------------------------------------------------------------------------

async function enablePage(accountId, pageId) {
  const cfg = await loadEnabledConfig();
  const conn = await connectionIn(accountId, pageId);
  const id = conn.page_id || conn.id;
  let result;
  try {
    result = await M.subscribePage({ cfg, pageId: id, token: conn.page_token, leads: true });
  } catch (err) {
    const message = M.leadErrorMessage(err);
    await db.collection("MetaConnection").doc(id).update({ leads_subscribed: false, leads_error: message, ...(err?.code === 190 ? { status: "needs_reconnect", last_error: message } : {}) }).catch(() => {});
    throw new HttpsError("failed-precondition", message);
  }
  await db.collection("MetaConnection").doc(id).update({ leads_subscribed: result.leadsSubscribed, leads_error: result.leadsError, updated_at: new Date().toISOString() });
  if (!result.leadsSubscribed) throw new HttpsError("failed-precondition", result.leadsError || "Facebook didn't turn on leads for this Page. Click Reconnect and allow every permission.");
  return { page: publicPage({ ...conn, leads_subscribed: true, leads_error: null }) };
}

// ---- import / retry --------------------------------------------------------------------------------

async function runImport(caller, input) {
  const accountId = caller.accountId;
  const cfg = await loadEnabledConfig();
  const conn = await connectionIn(accountId, input?.pageId);
  const formId = formIdArg(input?.formId);
  const deadline = Date.now() + CALL_BUDGET_MS;
  if (input?.continue !== true) {
    try {
      await importer.startImport({ conn, formId, days: input?.days, runWorkflows: input?.runWorkflows === true, uid: caller.uid });
    } catch (err) {
      if (err?.code !== "already-running") throw err;
    }
  } else {
    const f = await S.loadForm(conn.page_id || conn.id, formId);
    if (!f || f.sub_account_id !== accountId || !f.import) throw new HttpsError("not-found", "There's no import to continue for this form. Start one first.");
  }
  const state = await importer.continueImport({ conn, cfg, formId, deadline });
  return { import: state ? S.publicImport(state) : null };
}

async function retryFailed(caller) {
  const accountId = caller.accountId;
  const cfg = await loadEnabledConfig();
  const snap = await db.collection(S.LEADS).where("sub_account_id", "==", accountId).where("status", "==", "error").limit(200).get();
  const deadline = Date.now() + CALL_BUDGET_MS;
  const conns = new Map();
  const out = { retried: 0, saved: 0, failed: 0, remaining: 0 };
  for (const doc of snap.docs) {
    const lead = doc.data();
    if (Date.now() > deadline) {
      await doc.ref.set({ next_retry_ms: Date.now(), attempts: 0 }, { merge: true });
      out.remaining += 1;
      continue;
    }
    if (!conns.has(lead.page_id)) conns.set(lead.page_id, await metaStore.loadConnectionByPage(lead.page_id));
    const conn = conns.get(lead.page_id);
    if (!conn || conn.sub_account_id !== accountId) {
      out.failed += 1;
      continue;
    }
    await doc.ref.set({ attempts: 0 }, { merge: true });
    out.retried += 1;
    const outcome = await processLead({ conn, cfg, leadgenId: doc.id, hint: { form_id: lead.form_id, ad_id: lead.ad_id, adgroup_id: lead.adset_id }, source: lead.source || "webhook" });
    if (outcome === "lead_saved" || outcome === "lead_saved_new_contact" || outcome === "lead_duplicate" || outcome === "lead_skipped") out.saved += 1;
    else out.failed += 1;
  }
  return out;
}

// ---- the callable ----------------------------------------------------------------------------------

async function handle(request) {
  const data = request.data || {};
  const action = String(data.action || "");
  switch (action) {
    case "appSettings":
      await requirePlatformAdmin(request);
      return appSettingsView(await config.loadAppConfig({ fresh: true }));
    case "saveAppSettings": {
      const caller = await requirePlatformAdmin(request);
      return saveAppSettings(data, caller.uid);
    }
    case "status": {
      const accountId = await requireAccountAccess(request, data.accountId);
      let canManage = false;
      try {
        await requireSubAccountAdmin(request, accountId);
        canManage = true;
      } catch {
        canManage = false;
      }
      return status(accountId, canManage);
    }
    case "forms": {
      const accountId = await requireAccountAccess(request, data.accountId);
      return forms(accountId, data.pageId ? str(data.pageId, 100) : null);
    }
    case "form": {
      const accountId = await requireAccountAccess(request, data.accountId);
      return formDetail(accountId, data.pageId, formIdArg(data.formId));
    }
    case "saveForm":
      return saveForm(await requireSubAccountAdmin(request, data.accountId), data);
    case "enablePage": {
      const caller = await requireSubAccountAdmin(request, data.accountId);
      return enablePage(caller.accountId, data.pageId);
    }
    case "import":
      return runImport(await requireSubAccountAdmin(request, data.accountId), data);
    case "retry":
      return retryFailed(await requireSubAccountAdmin(request, data.accountId));
    default:
      throw new HttpsError("invalid-argument", `Unknown Lead Ads action "${action}".`);
  }
}

const leadAds = onCall({ timeoutSeconds: 120 }, handle);

const leadAdsSweep = onSchedule({ schedule: "every 10 minutes", timeZone: "Asia/Kolkata", timeoutSeconds: 300, maxInstances: 1, retryCount: 0 }, async () => {
  const out = await importer.sweep({ budgetMs: 240000 });
  const n = Object.values(out.leads || {}).reduce((a, b) => a + b, 0);
  if (n || out.imports) console.log(`[leadAds] sweep: ${n} lead(s) ${JSON.stringify(out.leads)}, ${out.imports} import(s).`);
});

module.exports = { handle, pageLeadStatus, publicPage, status, saveForm, enablePage, retryFailed, leadAds, leadAdsSweep };
