/**
 * Server-only Firestore collections for Facebook & Instagram Lead Ads (firestore.rules: no browser access; the browser
 * goes through the leadAds callable):
 *
 *   LeadAdsForm/{pageId}_{formId}   one lead form of a connected Page, and how its leads are saved
 *     { sub_account_id, agency_id, page_id, page_name, form_id, form_name, form_status, questions: [{ key, label, type,
 *       options }], mapping: { [question key]: target } (see fields.js), tags: [..], pipeline_id, stage_id,
 *       enabled (false = leads from this form are not saved), configured (an admin saved it), last_lead_at,
 *       import: { status: "running" | "done" | "error", since_ms, after, imported, already, skipped, failed,
 *                 run_workflows, started_at, started_by, finished_at, error, lease_until_ms },
 *       import_next_ms (number while an import still has work: leadAdsSweep continues it), created_at, updated_at,
 *       updated_by }
 *
 *   LeadAdsLead/{leadgenId}         one lead Meta told us about: the idempotency key and the lead log
 *     { sub_account_id, agency_id, page_id, page_name, form_id, form_name, leadgen_id, platform, ad_id, ad_name,
 *       adset_id, adset_name, campaign_id, campaign_name, is_organic, is_test, lead_created_at,
 *       source: "webhook" | "import" | "retry", run_workflows,
 *       status: "received" | "processing" | "saved" | "skipped" | "error", attempts, claimed_ms, error, error_code,
 *       next_retry_ms (number while the lead still needs work: leadAdsSweep picks it up), contact_id, contact_name,
 *       contact_created, opportunity_id, received_at, processed_at, updated_at }
 *     No answers are stored here: they are on the contact and its activity.
 *
 * MetaConnection/{pageId} (conversations/meta/store.js) also carries the Page's lead status: leads_permission,
 * leads_subscribed, leads_error, can_advertise, leads_last_at.
 */
const { db } = require("../lib/admin");

const FORMS = "LeadAdsForm";
const LEADS = "LeadAdsLead";

const safeId = (v) => /^[A-Za-z0-9_-]{1,128}$/.test(String(v || ""));
const formDocId = (pageId, formId) => `${pageId}_${formId}`;

async function loadForm(pageId, formId) {
  if (!safeId(pageId) || !safeId(formId)) return null;
  const snap = await db.collection(FORMS).doc(formDocId(pageId, formId)).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

async function listFormsForAccount(accountId) {
  const snap = await db.collection(FORMS).where("sub_account_id", "==", accountId).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** What a browser may see about a form's settings. */
function publicForm(f) {
  return {
    page_id: f.page_id || "",
    form_id: f.form_id || "",
    form_name: f.form_name || "",
    form_status: f.form_status || "",
    enabled: f.enabled !== false,
    configured: Boolean(f.configured),
    mapping: f.mapping && typeof f.mapping === "object" ? f.mapping : {},
    tags: Array.isArray(f.tags) ? f.tags : [],
    pipeline_id: f.pipeline_id || "",
    stage_id: f.stage_id || "",
    questions: Array.isArray(f.questions) ? f.questions : [],
    last_lead_at: f.last_lead_at || null,
    import: f.import ? publicImport(f.import) : null,
  };
}

function publicImport(i) {
  return {
    status: i.status || "",
    days: i.days || null,
    imported: Number(i.imported) || 0,
    already: Number(i.already) || 0,
    skipped: Number(i.skipped) || 0,
    failed: Number(i.failed) || 0,
    run_workflows: Boolean(i.run_workflows),
    started_at: i.started_at || null,
    finished_at: i.finished_at || null,
    error: i.error || null,
  };
}

/** What a browser may see about one lead. */
function publicLead(l) {
  return {
    leadgen_id: l.leadgen_id || l.id,
    page_id: l.page_id || "",
    page_name: l.page_name || "",
    form_id: l.form_id || "",
    form_name: l.form_name || "",
    platform: l.platform || "facebook",
    status: l.status || "received",
    error: l.status === "error" || l.status === "skipped" ? l.error || null : null,
    contact_id: l.contact_id || null,
    contact_name: l.contact_name || "",
    contact_created: Boolean(l.contact_created),
    opportunity_id: l.opportunity_id || null,
    is_test: Boolean(l.is_test),
    source: l.source || "webhook",
    campaign_name: l.campaign_name || "",
    ad_name: l.ad_name || "",
    received_at: l.received_at || null,
    processed_at: l.processed_at || null,
  };
}

module.exports = { FORMS, LEADS, safeId, formDocId, loadForm, listFormsForAccount, publicForm, publicImport, publicLead };
