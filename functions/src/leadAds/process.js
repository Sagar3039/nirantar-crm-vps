/**
 * One Facebook / Instagram lead -> the CRM. Used by the webhook (metaWebhook leadgen changes), the import of past leads
 * and leadAdsSweep (retries). Exactly-once per leadgen id:
 *
 *   1. claim LeadAdsLead/{leadgenId} in a transaction. Saved / skipped leads are duplicates; a lead another worker is
 *      processing right now is left alone (its lease runs LEASE_MS, then the sweep takes it over).
 *   2. read the lead from Graph (webhook / retry; the import already has it) with the Page token.
 *   3. the form's settings (LeadAdsForm, created with default mapping and the form name as tag on the first lead).
 *   4. the contact: the one this lead already made (a retry), else the sub-account's contact with the same email or
 *      phone, else a new one. Identity fields (email / phone) are never overwritten; other mapped fields are.
 *   5. an Activity on the contact with every answer (Activity/leadads_{leadgenId}, so a retry rewrites the same one).
 *   6. optional: an opportunity in the form's pipeline / stage (Deal/leadads_{leadgenId}; skipped when the contact
 *      already has an open one in that pipeline).
 *   7. the "Facebook lead form submitted" workflow trigger (automation/emit.js; the run id is derived from the leadgen
 *      id, so a retry never enrolls twice). Imports only when asked to.
 *   8. mark the lead saved. Any failure marks it "error" with a retry time for the sweep (none for token / permission
 *      problems: those wait for a reconnect and the Retry button).
 */
const { db } = require("../lib/admin");
const F = require("./fields");
const M = require("./meta");
const S = require("./store");
const { lastActivityPatch } = require("../lib/lastActivity");

const LEASE_MS = 5 * 60 * 1000;
const RETRY_DELAYS_MS = [2, 10, 30, 120, 360].map((m) => m * 60 * 1000);
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
const PLATFORM_LABEL = { facebook: "Facebook", instagram: "Instagram" };
const TRIGGER_TYPE = "facebook_lead_form_submitted";

const iso = (ms) => new Date(ms).toISOString();
const clip = (v, max = 300) => (v === undefined || v === null ? "" : String(v)).trim().slice(0, max);
const idOrNull = (v) => (S.safeId(v) ? String(v) : null);

class LeadError extends Error {
  constructor(message, { retryable = false, code = null } = {}) {
    super(message);
    this.name = "LeadError";
    this.retryable = retryable;
    this.leadCode = code;
  }
}

// ---- claim ---------------------------------------------------------------------------------------

/**
 * Claims the lead for this worker. Returns { claimed: true, doc } or { claimed: false, reason: "duplicate" |
 * "in_progress" }. `base` holds what we already know (tenant, page, form / ad ids from the webhook).
 */
async function claimLead(leadgenId, base, nowMs) {
  const ref = db.collection(S.LEADS).doc(leadgenId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists ? snap.data() : null;
    if (cur && (cur.status === "saved" || cur.status === "skipped")) return { claimed: false, reason: "duplicate" };
    if (cur && cur.status === "processing" && Number(cur.claimed_ms) > nowMs - LEASE_MS) return { claimed: false, reason: "in_progress" };
    const now = iso(nowMs);
    const doc = {
      ...base,
      leadgen_id: leadgenId,
      status: "processing",
      attempts: (Number(cur?.attempts) || 0) + 1,
      claimed_ms: nowMs,
      next_retry_ms: nowMs + LEASE_MS, // if this worker dies, the sweep takes the lead over after the lease
      source: cur?.source || base.source || "webhook",
      received_at: cur?.received_at || now,
      updated_at: now,
    };
    // (merge: a lead made by an import keeps its run_workflows choice when the sweep retries it.) A live lead that
    // failed earlier and is now picked up by an import still starts its workflows.
    if (cur && cur.source && cur.source !== "import") delete doc.run_workflows;
    tx.set(ref, doc, { merge: true });
    return { claimed: true, doc: { ...(cur || {}), ...doc } };
  });
}

async function markLead(leadgenId, patch) {
  await db.collection(S.LEADS).doc(leadgenId).set({ ...patch, updated_at: new Date().toISOString() }, { merge: true });
}

// ---- form settings -------------------------------------------------------------------------------

/**
 * The form's settings in this sub-account, created on its first lead (name + questions from Graph when Meta answers;
 * a lead is never held up by that).
 */
async function formSettings({ conn, cfg, formId, nowMs }) {
  const pageId = conn.page_id || conn.id;
  const existing = await S.loadForm(pageId, formId);
  if (existing && existing.sub_account_id === conn.sub_account_id && Array.isArray(existing.questions) && existing.questions.length) return existing;

  let info = null;
  try {
    info = await M.fetchForm({ cfg, token: conn.page_token, formId });
  } catch (err) {
    console.warn(`[leadAds] form ${formId} details not loaded (code ${err?.code ?? "?"}); using defaults.`);
  }
  if (existing && existing.sub_account_id === conn.sub_account_id) {
    if (!info) return existing;
    const patch = { questions: F.normalizeQuestions(info.questions), form_name: clip(info.name, 200) || existing.form_name, form_status: clip(info.status, 30), updated_at: iso(nowMs) };
    // A doc an import started before any lead arrived has no settings yet: give it the defaults.
    if (!Array.isArray(existing.tags)) Object.assign(patch, { tags: [(patch.form_name || `Lead form ${formId}`).slice(0, 60)], mapping: existing.mapping || {}, enabled: existing.enabled !== false });
    await db.collection(S.FORMS).doc(S.formDocId(pageId, formId)).set(patch, { merge: true });
    return { ...existing, ...patch };
  }
  const name = clip(info?.name, 200) || `Lead form ${formId}`;
  const doc = {
    sub_account_id: conn.sub_account_id,
    agency_id: conn.agency_id || null,
    page_id: pageId,
    page_name: conn.page_name || "",
    form_id: formId,
    form_name: name,
    form_status: clip(info?.status, 30),
    questions: F.normalizeQuestions(info?.questions),
    mapping: {},
    tags: [name.slice(0, 60)],
    pipeline_id: "",
    stage_id: "",
    enabled: true,
    configured: false,
    last_lead_at: null,
    created_at: iso(nowMs),
    updated_at: iso(nowMs),
  };
  // A Page moved to another sub-account starts over: the old settings (pipeline, custom fields) belong to the old one.
  await db.collection(S.FORMS).doc(S.formDocId(pageId, formId)).set(doc);
  return { id: S.formDocId(pageId, formId), ...doc };
}

/** The custom field ids of `ids` that belong to this sub-account. */
async function validCustomFieldIds(accountId, ids) {
  const out = new Set();
  for (const id of ids || []) {
    if (!S.safeId(id)) continue;
    const snap = await db.collection("CustomField").doc(id).get();
    const cf = snap.exists ? snap.data() : null;
    if (cf && (!cf.sub_account_id || cf.sub_account_id === accountId)) out.add(id);
  }
  return out;
}

// ---- contact -------------------------------------------------------------------------------------

async function loadContactIn(contactId, accountId) {
  if (!S.safeId(contactId)) return null;
  const snap = await db.collection("Contact").doc(String(contactId)).get();
  return snap.exists && snap.data()?.sub_account_id === accountId ? { id: snap.id, ...snap.data() } : null;
}

/**
 * How a phone number may be stored on contacts ("+919876543210", "+91 9876543210", "9876543210", ...): the same
 * spellings the inbound SMS webhook looks for, plus the answer exactly as the lead typed it.
 */
function phoneCandidates(phone, raw = "") {
  const { getPhoneSearchCandidates } = require("../lib/guard");
  return [...new Set([...getPhoneSearchCandidates(phone), ...getPhoneSearchCandidates(raw)])].slice(0, 30);
}

/** The sub-account's contact with this email (lower-case, then as typed) or phone (any stored spelling). */
async function findContact(accountId, email, phone, phoneRaw = "", emailRaw = "") {
  for (const candidate of new Set([email, emailRaw].filter(Boolean))) {
    const q = await db.collection("Contact").where("sub_account_id", "==", accountId).where("email", "==", candidate).limit(1).get();
    if (!q.empty) return { id: q.docs[0].id, ...q.docs[0].data() };
  }
  if (phone) {
    const list = phoneCandidates(phone, phoneRaw);
    if (list.length) {
      const q = await db.collection("Contact").where("sub_account_id", "==", accountId).where("phone", "in", list).limit(1).get();
      if (!q.empty) return { id: q.docs[0].id, ...q.docs[0].data() };
    }
  }
  return null;
}

const nameOf = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(" ").trim() || c?.name || c?.email || c?.phone || "";

/**
 * Creates or updates the contact. Returns { contact, created }. `checkpoint(contactId)` is called right after a new
 * contact is written, so a retry of this lead finds it even when the lead has no email or phone.
 */
async function upsertContact({ accountId, agencyId, patch, tags, attribution, platform, priorContactId, isImport, runWorkflows, nowMs, checkpoint, leadAt = null }) {
  const now = iso(nowMs);
  // The contact's last activity: when the lead came in. An imported past lead never moves a newer one back.
  const activityAt = isImport && leadAt ? leadAt : now;
  let existing = priorContactId ? await loadContactIn(priorContactId, accountId) : null;
  if (!existing) existing = await findContact(accountId, patch.email, patch.phone, patch.phoneRaw, patch.emailRaw);

  if (existing) {
    const activity = lastActivityPatch(existing, activityAt, "lead_ad");
    const upd = { updated_date: now, ...(activity.last_activity_at ? { last_activity: activityAt, ...activity } : {}), tags: F.addTags(existing.tags, tags) };
    for (const [k, v] of Object.entries(patch.fields)) if (v) upd[k] = v;
    if (patch.email && !existing.email) upd.email = patch.email;
    if (patch.phone && !existing.phone) upd.phone = patch.phone;
    for (const [id, v] of Object.entries(patch.custom)) upd[`custom_fields.${id}`] = v;
    if (!existing.attribution) upd.attribution = attribution;
    await db.collection("Contact").doc(existing.id).update(upd);
    return { contact: { ...existing, ...upd }, created: false };
  }

  const label = PLATFORM_LABEL[platform] || "Facebook";
  const doc = {
    first_name: patch.fields.first_name || (patch.email ? patch.email.split("@")[0] : `${label} lead`),
    last_name: patch.fields.last_name || "",
    ...patch.fields,
    email: patch.email || "",
    phone: patch.phone || "",
    custom_fields: patch.custom,
    tags: F.mergeTags(tags),
    status: "lead",
    source: `${label} Lead Ad`,
    // Imported past leads are announced and run like a CSV import: no bell entry per contact, and no "contact
    // created" workflows unless the person importing asked for workflows.
    created_source: isImport ? "import" : "facebook_lead_ads",
    ...(isImport ? { import_source: "facebook_lead_ads" } : {}),
    ...(isImport && !runWorkflows ? { skip_automation: true } : {}),
    attribution,
    sub_account_id: accountId,
    ...(agencyId ? { agency_id: agencyId } : {}),
    created_date: now,
    updated_date: now,
    last_activity: activityAt,
    ...lastActivityPatch(null, activityAt, "lead_ad"),
  };
  const ref = db.collection("Contact").doc();
  await ref.set(doc);
  await checkpoint(ref.id);
  return { contact: { id: ref.id, ...doc }, created: true };
}

// ---- opportunity ---------------------------------------------------------------------------------

/**
 * An opportunity for the lead in the form's pipeline (none configured: null). Returns { id, created } or
 * { note } when it was not created.
 */
async function createOpportunity({ settings, accountId, agencyId, contact, leadgenId, platform, isImport, runWorkflows, nowMs }) {
  const pipelineId = settings.pipeline_id;
  if (!pipelineId || !S.safeId(pipelineId)) return null;
  const pSnap = await db.collection("Pipeline").doc(pipelineId).get();
  const pipeline = pSnap.exists && pSnap.data()?.sub_account_id === accountId ? { id: pSnap.id, ...pSnap.data() } : null;
  if (!pipeline) return { note: "The pipeline chosen for this form no longer exists, so no opportunity was created." };
  const stages = Array.isArray(pipeline.stages) ? pipeline.stages : [];
  if (!stages.length) return { note: "The pipeline chosen for this form has no stages, so no opportunity was created." };

  const ref = db.collection("Deal").doc(`leadads_${leadgenId}`);
  if ((await ref.get()).exists) return { id: ref.id, created: false };
  const deals = await db.collection("Deal").where("sub_account_id", "==", accountId).where("contact_id", "==", contact.id).get();
  const open = deals.docs.map((d) => ({ id: d.id, ...d.data() })).find((d) => d.pipeline_id === pipelineId && String(d.status || "open").toLowerCase() === "open");
  if (open) return { id: open.id, created: false, note: "The contact already has an open opportunity in this pipeline." };

  const dealModel = require("../lib/dealModel");
  const subSnap = await db.collection("SubAccount").doc(accountId).get();
  const currency = dealModel.currencyFor(subSnap.exists ? subSnap.data() : null);
  const label = PLATFORM_LABEL[platform] || "Facebook";
  const stage = dealModel.findStage({ stage_id: settings.stage_id || null }, stages) || stages[0];
  const now = iso(nowMs);
  const deal = {
    title: nameOf(contact) || `${label} lead`, value: 0, currency, pipeline_id: pipelineId, stage_id: stage.id ?? null, stage: stage.name,
    status: "open", probability: null, close_date: null, notes: "", tags: [], source: `${label} Lead Ad`, lost_reason: null,
    owner_id: null, owner_name: null, follower_ids: [], follower_names: [],
    contact_id: contact.id, contact_name: nameOf(contact), contact_email: contact.email || null, contact_phone: contact.phone || null,
    contact_company: contact.company || null, sub_account_id: accountId, agency_id: agencyId || null,
    created_via: "facebook_lead_ads", lead_form_id: settings.form_id || null, leadgen_id: leadgenId, created_date: now,
    ...(isImport && !runWorkflows ? { skip_automation: true } : {}),
  };
  const write = dealModel.dealWriteFields(null, deal, pipeline, { now, currency });
  for (const k of Object.keys(write)) if (write[k] === undefined) delete write[k];
  await ref.set(write);
  return { id: ref.id, created: true };
}

// ---- the lead ------------------------------------------------------------------------------------

/** Next retry time for a failed attempt (null = don't retry on its own). */
function retryAt(err, attempts, nowMs) {
  // Our own checks say; Facebook errors by kind; anything else (a Firestore hiccup) is tried again with backoff.
  const retryable = err instanceof LeadError ? err.retryable : err?.name === "GraphError" ? M.isRetryable(err) : true;
  if (!retryable || attempts >= MAX_ATTEMPTS) return null;
  return nowMs + RETRY_DELAYS_MS[Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1)];
}

function errorMessage(err) {
  if (err instanceof LeadError) return err.message;
  if (err?.name === "GraphError") return M.leadErrorMessage(err);
  return "Something went wrong saving this lead. It will be tried again.";
}

/**
 * Processes one lead. `lead` (the Graph lead object) when the caller has it (import), else it is fetched by
 * `leadgenId`. `hint` = the webhook change value ({ form_id, ad_id, adgroup_id, created_time }).
 * Returns an outcome: lead_saved | lead_saved_new_contact | lead_duplicate | lead_in_progress | lead_skipped |
 * lead_error. Never throws.
 */
async function processLead({ conn, cfg, leadgenId, lead = null, hint = {}, source = "webhook", runWorkflows, nowMs = Date.now(), emit = defaultEmit }) {
  const id = String(leadgenId || lead?.id || "");
  if (!S.safeId(id)) return "lead_invalid";
  const accountId = conn.sub_account_id;
  const pageId = conn.page_id || conn.id;
  const base = {
    sub_account_id: accountId,
    agency_id: conn.agency_id || null,
    page_id: pageId,
    page_name: conn.page_name || "",
    source,
    ...(idOrNull(hint.form_id || lead?.form_id) ? { form_id: String(hint.form_id || lead?.form_id) } : {}),
    ...(idOrNull(hint.ad_id) ? { ad_id: String(hint.ad_id) } : {}),
    ...(idOrNull(hint.adgroup_id) ? { adset_id: String(hint.adgroup_id) } : {}),
    ...(typeof runWorkflows === "boolean" ? { run_workflows: runWorkflows } : {}),
  };
  let claim;
  try {
    claim = await claimLead(id, base, nowMs);
  } catch (err) {
    console.error(`[leadAds] could not claim lead ${id}:`, err?.message || err);
    return "lead_error";
  }
  if (!claim.claimed) return claim.reason === "duplicate" ? "lead_duplicate" : "lead_in_progress";
  const attempts = claim.doc.attempts;
  const workflows = typeof claim.doc.run_workflows === "boolean" ? claim.doc.run_workflows : true;
  const isImport = claim.doc.source === "import";

  try {
    if (!conn.page_token) throw new LeadError("This Page has no Facebook access. Reconnect it in Settings → Integrations.");
    const data = lead || await M.fetchLead({ cfg, token: conn.page_token, leadgenId: id });
    if (!data || !Array.isArray(data.field_data)) throw new LeadError("Facebook returned this lead without any answers.", { retryable: true });
    const formId = idOrNull(data.form_id || hint.form_id);
    if (!formId) throw new LeadError("Facebook didn't say which form this lead came from.");

    const settings = await formSettings({ conn, cfg, formId, nowMs });
    const platform = F.platformOf(data);
    const attribution = {
      source: "facebook_lead_ads",
      platform,
      page_id: pageId,
      page_name: conn.page_name || "",
      form_id: formId,
      form_name: settings.form_name || "",
      leadgen_id: id,
      ad_id: idOrNull(data.ad_id || hint.ad_id),
      ad_name: clip(data.ad_name, 200) || null,
      adset_id: idOrNull(data.adset_id || hint.adgroup_id),
      adset_name: clip(data.adset_name, 200) || null,
      campaign_id: idOrNull(data.campaign_id),
      campaign_name: clip(data.campaign_name, 200) || null,
      is_organic: data.is_organic === true || data.is_organic === 1 || data.is_organic === "1",
      captured_at: iso(nowMs),
    };
    const leadMeta = {
      form_id: formId,
      form_name: settings.form_name || "",
      platform,
      ad_id: attribution.ad_id,
      ad_name: attribution.ad_name,
      adset_id: attribution.adset_id,
      adset_name: attribution.adset_name,
      campaign_id: attribution.campaign_id,
      campaign_name: attribution.campaign_name,
      is_organic: attribution.is_organic,
      lead_created_at: F.leadTimeIso(data.created_time || hint.created_time),
    };

    if (settings.enabled === false) {
      await markLead(id, { ...leadMeta, status: "skipped", error: "Leads from this form are turned off in Settings → Integrations.", next_retry_ms: null, processed_at: iso(nowMs) });
      return "lead_skipped";
    }

    const rows = F.parseFieldData(data.field_data);
    const customFieldIds = await validCustomFieldIds(accountId, F.customIdsIn(settings.mapping));
    const patch = F.contactPatch(rows, { mapping: settings.mapping || {}, questions: settings.questions || [], customFieldIds, normalizePhone: (p) => require("../lib/guard").normalizePhoneNumber(p) });
    leadMeta.is_test = patch.isTest;
    const tags = F.mergeTags(settings.tags, patch.tags);

    const { contact, created } = await upsertContact({
      accountId, agencyId: conn.agency_id || null, patch, tags, attribution, platform, priorContactId: claim.doc.contact_id,
      isImport, runWorkflows: workflows, nowMs, leadAt: leadMeta.lead_created_at || null,
      checkpoint: (contactId) => markLead(id, { contact_id: contactId, contact_created: true }),
    });
    const contactName = nameOf(contact);
    const label = PLATFORM_LABEL[platform];

    let opportunity = null;
    try {
      opportunity = await createOpportunity({ settings, accountId, agencyId: conn.agency_id || null, contact, leadgenId: id, platform, isImport, runWorkflows: workflows, nowMs });
    } catch (err) {
      console.warn(`[leadAds] opportunity for lead ${id} not created:`, err?.message || err);
      opportunity = { note: "The opportunity couldn't be created." };
    }

    const when = leadMeta.lead_created_at || iso(nowMs);
    const text = F.activityText(patch.labelled, { ...attribution, page_name: conn.page_name || "" });
    await db.collection("Activity").doc(`leadads_${id}`).set({
      type: "lead_ad",
      direction: "inbound",
      title: `${patch.isTest ? "Test lead" : `${label} lead`}: ${settings.form_name || "Lead form"}`,
      description: opportunity?.note ? `${text}\n${opportunity.note}`.slice(0, 4000) : text,
      contact_id: contact.id,
      contact_name: contactName,
      sub_account_id: accountId,
      agency_id: conn.agency_id || null,
      owner_email: "",
      status: "completed",
      lead_source: "facebook_lead_ads",
      platform,
      page_id: pageId,
      form_id: formId,
      leadgen_id: id,
      ...(attribution.ad_id ? { ad_id: attribution.ad_id } : {}),
      ...(attribution.campaign_id ? { campaign_id: attribution.campaign_id } : {}),
      ...(opportunity?.id ? { deal_id: opportunity.id } : {}),
      is_test: patch.isTest,
      created_date: when,
      updated_date: iso(nowMs),
    });

    if (workflows) {
      await emit([{
        subAccountId: accountId,
        contactId: contact.id,
        collection: S.LEADS,
        recordId: id,
        type: TRIGGER_TYPE,
        payload: {
          page_id: pageId, page_name: conn.page_name || "", form_id: formId, form_name: settings.form_name || "", leadgen_id: id,
          platform, ad_id: attribution.ad_id || "", ad_name: attribution.ad_name || "", adset_id: attribution.adset_id || "",
          adset_name: attribution.adset_name || "", campaign_id: attribution.campaign_id || "", campaign_name: attribution.campaign_name || "",
          is_organic: attribution.is_organic, is_test: patch.isTest, source: isImport ? "import" : "webhook",
          answers: Object.fromEntries(Object.entries(patch.answers).slice(0, 50)),
        },
      }], `facebook_lead_${id}`);
    }

    await markLead(id, {
      ...leadMeta,
      status: "saved",
      error: null,
      error_code: null,
      next_retry_ms: null,
      contact_id: contact.id,
      contact_name: contactName.slice(0, 200),
      contact_created: Boolean(created || claim.doc.contact_created),
      opportunity_id: opportunity?.created ? opportunity.id : opportunity?.id || null,
      processed_at: iso(nowMs),
    });
    const at = iso(nowMs);
    await db.collection(S.FORMS).doc(S.formDocId(pageId, formId)).set({ last_lead_at: at }, { merge: true }).catch(() => {});
    // update(), not set(): a Page disconnected meanwhile must not come back as an empty MetaConnection doc
    if (!isImport) await db.collection("MetaConnection").doc(pageId).update({ leads_last_at: at }).catch(() => {});
    return created ? "lead_saved_new_contact" : "lead_saved";
  } catch (err) {
    const next = retryAt(err, attempts, nowMs);
    const message = errorMessage(err);
    console.warn(`[leadAds] lead ${id} not saved (attempt ${attempts}, code ${err?.code ?? err?.leadCode ?? "-"}): ${String(err?.message || err).slice(0, 200)}`);
    await markLead(id, { status: "error", error: message, error_code: err?.code ?? null, next_retry_ms: next, processed_at: iso(nowMs) }).catch(() => {});
    if (err?.code === 190) {
      await require("../lib/connectionLost").pageLost(pageId);
      await db.collection("MetaConnection").doc(pageId).update({ leads_error: M.leadErrorMessage(err) }).catch(() => {});
    }
    return "lead_error";
  }
}

function defaultEmit(events, eventId) {
  return require("../automation/emit").emitEvents(events, eventId);
}

module.exports = {
  LEASE_MS,
  RETRY_DELAYS_MS,
  MAX_ATTEMPTS,
  TRIGGER_TYPE,
  LeadError,
  claimLead,
  formSettings,
  findContact,
  upsertContact,
  createOpportunity,
  retryAt,
  processLead,
};
