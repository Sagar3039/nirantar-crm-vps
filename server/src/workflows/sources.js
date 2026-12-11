/**
 * Where workflow events come from: outbox rows (002_outbox.sql triggers, one per record write) -> the engine's
 * detect*Events() on the record as its Firestore document, exactly what the Firestore triggers fed the Firebase engine.
 *
 *   entity_type        Firestore collection     detector                          written by
 *   contact            Contact                  detectContactEvents               contacts (this repo)
 *   activity           Activity                 detectActivityEvents              (legacy topic; migration 102 folded contact_activities into activities)
 *   message            Activity                 detectActivityEvents              `activities` (messages, calls, notes, tasks: one table, outbox message.*)
 *   deal               Deal                     detectDealEvents                  opportunities module (deal.created / updated / deleted; the derived
 *                                                                                  deal.stage_changed / status_changed / assigned rows are skipped: the
 *                                                                                  detector diffs before / after itself)
 *   lead_ad            LeadAdsLead              (lead_ad.saved)                   lead ads (302_public_intake.sql): facebook_lead_form_submitted
 *   appointment        Appointment              detectAppointmentEvents           calendars module
 *   form_submission    FormSubmission           detectFormSubmissionEvents        sites / forms module
 *   campaign_recipient CampaignRecipient        detectCampaignRecipientEvents     email / campaigns module (opens, clicks, bounces)
 *   payment            PayTransaction           detectPaymentEvents               payments module
 *   invoice            PayInvoice               detectInvoiceEvents               payments module
 *   subscription       PaySubscription          detectSubscriptionEvents          payments module
 *   link_click         TriggerLinkClick         detectLinkClickEvents             trigger links
 *   workflow_event     (any engine event)       payload as given                  crm_workflow_event() (201_workflows.sql), webhooks, birthdays
 *
 * A module whose rows are not Firestore-shaped registers its mapper: registerSource("deal", { toDoc: (row) => doc }).
 * The default mapper spreads `data` / `extra` / `doc` jsonb columns and renames created_at -> created_date.
 * Records by id (Deal, Pipeline, Appointment) come from one registry (registerRecordLoader); contact-relative lookups
 * (latest deal, next appointment) from registerRecordProvider. Without them the engine works from the event record only.
 */
import { contactDoc } from "../lib/contactModel.js";
import { dealDoc, pipelineDoc } from "../lib/dealModel.js";
import { activityDoc as activityRowDoc } from "../conversations/model.js";
import { engine } from "./engine.js";

const iso = (v) => (v instanceof Date ? v.toISOString() : v);

/** Generic row -> document: jsonb bags first, columns over them, ISO times. */
export function genericDoc(row) {
  if (!row) return null;
  const out = {};
  for (const bag of ["data", "extra", "doc"]) if (row[bag] && typeof row[bag] === "object" && !Array.isArray(row[bag])) Object.assign(out, row[bag]);
  for (const [k, v] of Object.entries(row)) {
    if (k === "data" || k === "extra" || k === "doc") continue;
    out[k] = iso(v);
  }
  if (out.created_at && !out.created_date) out.created_date = out.created_at;
  return out;
}

/** contact_activities row -> Activity document (type, description, direction ... live in data). */
export function activityDoc(row) {
  if (!row) return null;
  const data = row.data && typeof row.data === "object" ? row.data : {};
  return {
    ...data,
    id: row.id,
    sub_account_id: row.sub_account_id,
    contact_id: row.contact_id,
    type: row.type,
    description: data.description ?? row.body ?? "",
    created_date: iso(row.created_at),
    created_by: row.created_by,
  };
}

/**
 * An `activities` row (messages, calls, notes, tasks) -> the Activity document detectActivityEvents reads: the same
 * mapping the API uses (conversations/model.js activityDoc: data first, non-null columns over it, body = description).
 */
export function messageDoc(row) {
  if (!row) return null;
  const d = activityRowDoc({ ...row, created_at: row.created_at, updated_at: row.updated_at });
  return { ...d, description: d.description ?? row.body ?? d.text ?? "", body: row.body ?? d.body };
}

/** lead_ads_leads row (lead_ad.saved) -> the facebook_lead_form_submitted event of functions/src/leadAds/process.js. */
function detectLeadAdEvents(leadId, _before, after) {
  if (!after || !after.sub_account_id || !after.contact_id || after.status !== "saved" || after.run_workflows === false) return [];
  const answers = {};
  for (const a of Array.isArray(after.answers) ? after.answers.slice(0, 50) : []) if (a && a.key) answers[a.key] = a.value;
  return [{
    subAccountId: after.sub_account_id, contactId: after.contact_id, collection: "LeadAdsLead", recordId: leadId,
    type: "facebook_lead_form_submitted",
    payload: {
      page_id: after.page_id || "", page_name: after.page_name || "", form_id: after.form_id || "", form_name: after.form_name || "", leadgen_id: leadId,
      platform: after.platform || "", ad_id: after.ad_id || "", ad_name: after.ad_name || "", adset_id: after.adset_id || "", adset_name: after.adset_name || "",
      campaign_id: after.campaign_id || "", campaign_name: after.campaign_name || "", is_organic: after.is_organic ?? null, is_test: Boolean(after.is_test),
      source: after.source === "import" ? "import" : "webhook", answers,
    },
  }];
}

const SOURCES = {
  contact: { collection: "Contact", detect: (id, b, a) => engine.detectContactEvents(id, b, a), toDoc: contactDoc },
  activity: { collection: "Activity", detect: (id, b, a) => engine.detectActivityEvents(id, b, a), toDoc: activityDoc },
  message: { collection: "Activity", detect: (id, b, a) => engine.detectActivityEvents(id, b, a), toDoc: messageDoc },
  deal: { collection: "Deal", detect: (id, b, a) => engine.detectDealEvents(id, b, a), toDoc: (row) => (row ? dealDoc(row) : null) },
  appointment: { collection: "Appointment", detect: (id, b, a) => engine.detectAppointmentEvents(id, b, a), toDoc: genericDoc },
  form_submission: { collection: "FormSubmission", detect: (id, b, a) => engine.detectFormSubmissionEvents(id, b, a), toDoc: genericDoc },
  campaign_recipient: { collection: "CampaignRecipient", detect: (id, b, a) => engine.detectCampaignRecipientEvents(id, b, a), toDoc: genericDoc },
  payment: { collection: "PayTransaction", detect: (id, b, a) => engine.detectPaymentEvents(id, b, a), toDoc: genericDoc },
  invoice: { collection: "PayInvoice", detect: (id, b, a) => engine.detectInvoiceEvents(id, b, a), toDoc: genericDoc },
  subscription: { collection: "PaySubscription", detect: (id, b, a) => engine.detectSubscriptionEvents(id, b, a), toDoc: genericDoc },
  link_click: { collection: "TriggerLinkClick", detect: (id, b, a) => engine.detectLinkClickEvents(id, b, a), toDoc: genericDoc },
  lead_ad: { collection: "LeadAdsLead", detect: detectLeadAdEvents, toDoc: genericDoc },
};

/** Outbox topics that repeat another row of the same write (deal.stage_changed next to deal.updated): not new events. */
const DERIVED_TOPICS = new Set(["deal.stage_changed", "deal.status_changed", "deal.assigned"]);

export function registerSource(entityType, def) {
  SOURCES[entityType] = { ...(SOURCES[entityType] || {}), ...def };
}

/** Outbox topics the workflow handler listens to. */
export const sourceTopics = () => [...Object.keys(SOURCES).map((k) => `${k}.*`), "workflow.event"];

/**
 * A workflow-made write names its workflow in the outbox actor ({ type: "workflow", id, run_id, hops }); the engine
 * reads that as `automation_meta` on the record (engine.recordWriteSource / dealWriteSource), so the writing workflow
 * is not re-triggered and chains stop at MAX_AUTOMATION_HOPS.
 */
function stampFromActor(ev) {
  const a = ev.actor || {};
  if (a.type !== "workflow" || !a.id) return null;
  return { last_run_id: a.run_id || `run_${ev.id}`, write_id: `ob_${ev.id}`, automation_id: a.id, hops: Number(a.hops) || 0, updated_at: iso(ev.created_at) || new Date().toISOString(), ...(a.test ? { test: true } : {}) };
}

/**
 * Engine events of one outbox row (each with `record`, like triggers.writtenHandler), or [].
 * Contact deletes / purges are not triggers (detectContactEvents ignores them).
 */
export function eventsFromOutbox(ev) {
  if (ev.topic === "workflow.event") {
    const a = ev.after || {};
    if (!a.type) return [];
    // Loop guard, as for record writes: workflows that set each other off (grant / revoke access ...) stop here.
    if (ev.actor?.type === "workflow" && Number(ev.actor.hops) >= engine.MAX_AUTOMATION_HOPS) return [];
    return [{
      subAccountId: ev.sub_account_id, contactId: a.contact_id || null, contactEmail: a.contact_email || null, collection: a.record?.collection || "Contact",
      recordId: a.record?.id || null, type: a.type, payload: a.payload || {}, record: a.record || null, hops: Number(ev.actor?.hops) || 0,
      sourceAutomationId: ev.actor?.type === "workflow" ? ev.actor.id : null,
    }];
  }
  const src = SOURCES[ev.entity_type];
  if (!src || DERIVED_TOPICS.has(ev.topic)) return [];
  const action = ev.topic.split(".")[1];
  if (action === "purged" || action === "deleted") {
    if (ev.entity_type !== "deal") return []; // only deals have a "deleted" trigger (opportunity_deleted)
  }
  const before = ev.before ? src.toDoc(ev.before) : null;
  let after = ev.after && action !== "purged" && action !== "deleted" ? src.toDoc(ev.after) : null;
  if (action === "deleted" && ev.entity_type === "deal") after = null;
  const stamp = stampFromActor(ev);
  if (stamp && after) {
    after = { ...after, automation_meta: stamp };
    if (before) delete before.automation_meta;
  } else if (stamp && !after && before) {
    before.automation_meta = { ...stamp, deleting: true };
  }
  const record = after ? { id: ev.entity_id, ...after } : before ? { id: ev.entity_id, ...before } : null;
  if (record && !record.automation_id && stamp && ev.entity_type === "activity") record.automation_id = stamp.automation_id;
  let events;
  try {
    events = src.detect(ev.entity_id, before, after) || [];
  } catch {
    return [];
  }
  // A contact a workflow created: the detector only knows writes to existing contacts (recordWriteSource), so the same
  // rule is applied here - not for the workflow that made it, and nothing at the end of a chain (or in a test run).
  if (stamp && !before && ev.entity_type === "contact") {
    if (stamp.hops >= engine.MAX_AUTOMATION_HOPS) return [];
    events = events.map((e) => ({ ...e, sourceAutomationId: stamp.automation_id, hops: stamp.hops }));
  }
  return events.map((e) => ({ ...e, record }));
}

/* ---- record loaders and providers (other modules) ----------------------------------------------------------- */

/**
 * Per-collection record loaders: (db, accountId, id) -> the Firestore-shaped document | null (missing). A collection
 * without a loader answers undefined ("not on PostgreSQL yet"). One registry for every module:
 *   Deal, Pipeline   here (301_opportunities.sql; lib/dealModel.js is shared with the opportunities routes)
 *   Appointment      calendars module (src/calendars/index.js)
 */
const recordLoaders = {};
export function registerRecordLoader(collection, fn) {
  recordLoaders[collection] = fn;
}
export const hasRecordLoader = (collection) => typeof recordLoaders[collection] === "function";

registerRecordLoader("Deal", async (db, accountId, id) => {
  const { rows } = await db.query("SELECT * FROM deals WHERE sub_account_id = $1 AND id = $2", [accountId, id]);
  return rows[0] ? dealDoc(rows[0]) : null;
});
registerRecordLoader("Pipeline", async (db, accountId, id) => {
  const { rows } = await db.query("SELECT * FROM pipelines WHERE sub_account_id = $1 AND id = $2", [accountId, id]);
  return rows[0] ? pipelineDoc(rows[0]) : null;
});

/** Contact-relative lookups (not by id): the latest deal of a contact, the next appointment (calendars). */
const providers = {
  latestDealOf: async (db, accountId, contactId) => {
    if (!contactId) return null;
    const { rows } = await db.query("SELECT * FROM deals WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY updated_at DESC, id DESC LIMIT 1", [accountId, contactId]);
    return rows[0] ? dealDoc(rows[0]) : null;
  },
  nextAppointmentOf: async () => null,
};

export function registerRecordProvider(name, fn) {
  if (!(name in providers)) throw new Error(`Unknown workflow record provider ${name} (records by id: registerRecordLoader)`);
  providers[name] = fn;
}

const loadById = (db, a, coll, id) => (coll && id ? (recordLoaders[coll] ? recordLoaders[coll](db, a, String(id)) : Promise.resolve(undefined)) : Promise.resolve(undefined));

export const sources = {
  latestDealOf: (db, a, c) => providers.latestDealOf(db, a, c),
  nextAppointmentOf: (db, a, c) => providers.nextAppointmentOf(db, a, c),
  loadPipeline: async (db, a, id) => (id ? ((await loadById(db, a, "Pipeline", id)) ?? null) : null),
  /** -> doc | null (missing) | undefined (this collection is not on PostgreSQL yet) */
  loadRecord: (db, a, coll, id) => loadById(db, a, coll, id),
};
