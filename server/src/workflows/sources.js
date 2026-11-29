/**
 * Where workflow events come from: outbox rows (002_outbox.sql triggers, one per record write) -> the engine's
 * detect*Events() on the record as its Firestore document, exactly what the Firestore triggers fed the Firebase engine.
 *
 *   entity_type        Firestore collection     detector                          written by
 *   contact            Contact                  detectContactEvents               contacts (this repo)
 *   activity           Activity                 detectActivityEvents              contact_activities (notes, tasks, ...)
 *   message            Activity (inbound msgs)  detectActivityEvents              conversations module (its table + outbox trigger)
 *   deal               Deal                     detectDealEvents                  opportunities module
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
 * Record loaders (deals, appointments, pipelines) are optional providers the same modules register; without them the
 * engine works from the event record only (registerRecordProvider).
 */
import { contactDoc } from "../lib/contactModel.js";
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

/** Inbound / outbound messages of the conversations module -> the Activity shape detectActivityEvents reads. */
export function messageDoc(row) {
  const d = genericDoc(row);
  if (!d) return null;
  return { ...d, type: d.type || d.channel, description: d.description ?? d.body ?? d.text ?? "", direction: d.direction };
}

const SOURCES = {
  contact: { collection: "Contact", detect: (id, b, a) => engine.detectContactEvents(id, b, a), toDoc: contactDoc },
  activity: { collection: "Activity", detect: (id, b, a) => engine.detectActivityEvents(id, b, a), toDoc: activityDoc },
  message: { collection: "Activity", detect: (id, b, a) => engine.detectActivityEvents(id, b, a), toDoc: messageDoc },
  deal: { collection: "Deal", detect: (id, b, a) => engine.detectDealEvents(id, b, a), toDoc: genericDoc },
  appointment: { collection: "Appointment", detect: (id, b, a) => engine.detectAppointmentEvents(id, b, a), toDoc: genericDoc },
  form_submission: { collection: "FormSubmission", detect: (id, b, a) => engine.detectFormSubmissionEvents(id, b, a), toDoc: genericDoc },
  campaign_recipient: { collection: "CampaignRecipient", detect: (id, b, a) => engine.detectCampaignRecipientEvents(id, b, a), toDoc: genericDoc },
  payment: { collection: "PayTransaction", detect: (id, b, a) => engine.detectPaymentEvents(id, b, a), toDoc: genericDoc },
  invoice: { collection: "PayInvoice", detect: (id, b, a) => engine.detectInvoiceEvents(id, b, a), toDoc: genericDoc },
  subscription: { collection: "PaySubscription", detect: (id, b, a) => engine.detectSubscriptionEvents(id, b, a), toDoc: genericDoc },
  link_click: { collection: "TriggerLinkClick", detect: (id, b, a) => engine.detectLinkClickEvents(id, b, a), toDoc: genericDoc },
};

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
    return [{
      subAccountId: ev.sub_account_id, contactId: a.contact_id || null, contactEmail: a.contact_email || null, collection: a.record?.collection || "Contact",
      recordId: a.record?.id || null, type: a.type, payload: a.payload || {}, record: a.record || null, hops: Number(ev.actor?.hops) || 0,
      sourceAutomationId: ev.actor?.type === "workflow" ? ev.actor.id : null,
    }];
  }
  const src = SOURCES[ev.entity_type];
  if (!src) return [];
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
  return events.map((e) => ({ ...e, record }));
}

/* ---- optional record providers (other modules) ------------------------------------------------------------------ */

const providers = {
  latestDealOf: async () => null,
  nextAppointmentOf: async () => null,
  loadPipeline: async () => null,
  /** (db, accountId, collection, id) -> doc | null (missing) | undefined (this collection is not on PostgreSQL yet) */
  loadRecord: async () => undefined,
};

/** Per-collection record loaders (calendars: "Appointment"); they answer before the generic loadRecord provider. */
const recordLoaders = {};
export function registerRecordLoader(collection, fn) {
  recordLoaders[collection] = fn;
}

export function registerRecordProvider(name, fn) {
  if (!(name in providers)) throw new Error(`Unknown workflow record provider ${name}`);
  providers[name] = fn;
}

export const sources = {
  latestDealOf: (db, a, c) => providers.latestDealOf(db, a, c),
  nextAppointmentOf: (db, a, c) => providers.nextAppointmentOf(db, a, c),
  loadPipeline: (db, a, id) => (id ? providers.loadPipeline(db, a, String(id)) : null),
  loadRecord: (db, a, coll, id) => (coll && id ? (recordLoaders[coll] ? recordLoaders[coll](db, a, String(id)) : providers.loadRecord(db, a, coll, id)) : undefined),
};
