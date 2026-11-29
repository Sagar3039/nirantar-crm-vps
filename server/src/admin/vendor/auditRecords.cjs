/**
 * Record audit entries: what a write to one of the main collections means, as audit entries (pure; the triggers in
 * functions/src/wave/audit.js add the actor and the tenant and write them).
 *
 *   COLLECTIONS[name].build(id, before, after) -> [{ action, documentName, changes, summary, links?, metadata?, dedupe? }]
 *
 * One write can mean several entries (a contact edit that also adds a tag: "Tag Added" + "Contact Updated"), or none
 * (only bookkeeping changed: counters, timestamps, sync state - model.IGNORED_KEYS). `dedupe: true` marks "edited"
 * entries that repeat while someone works (a workflow saved every few seconds): the trigger keeps one entry per record,
 * person and DEDUPE_WINDOW_MS.
 */
const { diffFields, same, sanitizeValue } = require("./auditModel.cjs");

const DEDUPE_WINDOW_MS = 10 * 60 * 1000;

const str = (v) => (v === undefined || v === null ? "" : String(v).trim());
const firstOf = (...vals) => vals.map(str).find(Boolean) || "";
const isSoftDeleted = (d) => Boolean(d && (d.deleted_at || d.deleted === true || d.is_deleted === true));

/** created / deleted / soft-deleted (deleted_at set) / restored, or null for a plain update. */
function lifecycle(before, after) {
  if (!before && after) return "created";
  if (before && !after) return "deleted";
  if (!isSoftDeleted(before) && isSoftDeleted(after)) return "deleted";
  if (isSoftDeleted(before) && !isSoftDeleted(after)) return "restored";
  return null;
}

const SOFT_DELETE_KEYS = ["deleted_at", "deleted", "is_deleted", "deleted_by"];
const withoutKeys = (changes, keys) => changes.filter((c) => !keys.some((k) => c.field === k || c.field.startsWith(`${k}.`)));
const pick = (changes, keys) => changes.filter((c) => keys.some((k) => c.field === k || c.field.startsWith(`${k}.`)));

// -------------------------------------------------------------------------------------------------- contacts --

const contactName = (c = {}) => firstOf(
  [c.first_name, c.last_name].filter(Boolean).join(" "), c.full_name, c.name, c.email, c.phone, c.company_name,
) || "Unnamed contact";

// opportunity_value / opportunity_stage / pipeline: copies of the contact's deals the Deal trigger keeps in step
// (automation/opportunityJobs.syncDealToContact) - the deal change itself is logged on the opportunity.
const CONTACT_IGNORE = new Set(["full_name_lower", "merged_contact_ids", "unread", "unread_count", "conversation_id", "lead_score_breakdown", "opportunity_value", "opportunity_stage", "pipeline"]);
const OWNER_KEYS = ["assigned_to", "assigned_user", "owner_id"];
const DND_KEYS = ["dnd", "dnd_settings"];

const normTag = (t) => str(t).toLowerCase();
function tagDelta(before, after) {
  const b = Array.isArray(before) ? before.map(str).filter(Boolean) : [];
  const a = Array.isArray(after) ? after.map(str).filter(Boolean) : [];
  const bs = new Set(b.map(normTag));
  const as = new Set(a.map(normTag));
  return { added: a.filter((t) => !bs.has(normTag(t))), removed: b.filter((t) => !as.has(normTag(t))) };
}

function contactEntries(id, before, after) {
  const doc = after || before || {};
  const documentName = contactName(doc);
  const life = lifecycle(before, after);
  if (life === "created" && after.restored_at) {
    // Written back from the Recycle Bin (recycleBin/model.js restoredContact): the same contact, not a new one.
    return [{ action: "contact.restored", documentName, changes: [], summary: `Restored contact ${documentName} from the Recycle Bin` }];
  }
  if (life === "created") {
    const imported = str(after.created_source) === "import" || Boolean(after.import_batch_id) || str(after.created_via) === "import";
    return [{
      action: imported ? "contact.imported" : "contact.created", documentName,
      changes: diffFields(null, after, { ignore: CONTACT_IGNORE }),
      summary: `${imported ? "Imported" : "Created"} contact ${documentName}`,
      metadata: { source: after.source || after.created_via || after.created_source || null },
    }];
  }
  if (life === "deleted") {
    return [{ action: "contact.deleted", documentName, changes: [], summary: `Deleted contact ${documentName}` }];
  }
  let changes = diffFields(before, after, { ignore: CONTACT_IGNORE });
  if (!changes.length) return [];
  // The display name follows first / last name: one row is enough.
  if (changes.some((c) => c.field === "first_name" || c.field === "last_name")) changes = withoutKeys(changes, ["full_name", "name"]);
  const out = [];
  const tagRows = pick(changes, ["tags"]);
  if (tagRows.length) {
    const { added, removed } = tagDelta(before.tags, after.tags);
    const row = { field: "tags", label: "Tags", before: sanitizeValue(before.tags || []), after: sanitizeValue(after.tags || []) };
    if (added.length) out.push({ action: "contact.tag_added", documentName, changes: [row], summary: `Tag${added.length > 1 ? "s" : ""} added: ${added.join(", ")}`, metadata: { tags: added } });
    if (removed.length) out.push({ action: "contact.tag_removed", documentName, changes: [row], summary: `Tag${removed.length > 1 ? "s" : ""} removed: ${removed.join(", ")}`, metadata: { tags: removed } });
    if (!added.length && !removed.length) out.push({ action: "contact.updated", documentName, changes: [row], summary: "Tags reordered" });
  }
  const dndRows = pick(changes, DND_KEYS);
  if (dndRows.length) {
    const on = dndRows.some((r) => r.after === true || (r.after && r.after.status === "active"));
    out.push({ action: "contact.dnd_changed", documentName, changes: dndRows, summary: `Do Not Disturb ${on ? "turned on" : "changed"}${dndRows.length === 1 ? ` (${dndRows[0].label})` : ""}` });
  }
  const ownerRows = pick(changes, OWNER_KEYS);
  if (ownerRows.length) out.push({ action: "contact.owner_changed", documentName, changes: ownerRows, summary: ownerRows[0].after ? "Contact owner changed" : "Contact owner removed" });
  const rest = withoutKeys(changes, ["tags", ...DND_KEYS, ...OWNER_KEYS]);
  if (rest.length) out.push({ action: "contact.updated", documentName, changes: rest, summary: `Updated ${rest.slice(0, 4).map((c) => c.label).join(", ")}${rest.length > 4 ? ` and ${rest.length - 4} more` : ""}` });
  return out;
}

// ------------------------------------------------------------------------------------------------- opportunities --

const dealName = (d = {}) => firstOf(d.title, d.name, d.opportunity_name, d.contact_name) || "Untitled opportunity";
// contact_* copies and contact_deleted are kept in step from the contact by the server (opportunityJobs.syncContactToDeals).
const DEAL_IGNORE = new Set(["stage_entered_at", "stage_changed_at", "status_changed_at", "days_in_stage", "won_at", "lost_at", "closed_at", "position", "sort_order", "order", "rank", "board_order", "contact_name", "contact_email", "contact_phone", "contact_company", "contact_deleted"]);
const STAGE_KEYS = ["stage_id", "pipeline_stage_id", "stage", "stage_name", "pipeline_id"];
const VALUE_KEYS = ["value", "monetary_value", "amount", "currency"];
const DEAL_OWNER_KEYS = ["owner_id", "assigned_to"];

function dealEntries(id, before, after) {
  const doc = after || before || {};
  const documentName = dealName(doc);
  const links = doc.contact_id ? { contact_id: doc.contact_id } : undefined;
  const life = lifecycle(before, after);
  if (life === "created") {
    return [{ action: "opportunity.created", documentName, links, changes: diffFields(null, after, { ignore: DEAL_IGNORE }), summary: `Created opportunity ${documentName}` }];
  }
  if (life === "deleted") return [{ action: "opportunity.deleted", documentName, links, changes: [], summary: `Deleted opportunity ${documentName}` }];
  const changes = withoutKeys(diffFields(before, after, { ignore: DEAL_IGNORE }), SOFT_DELETE_KEYS);
  if (!changes.length) return [];
  const out = [];
  const stage = pick(changes, STAGE_KEYS);
  if (stage.length) {
    const from = firstOf(before.stage_name, before.stage, before.stage_id);
    const to = firstOf(after.stage_name, after.stage, after.stage_id);
    out.push({ action: "opportunity.stage_changed", documentName, links, changes: stage, summary: from || to ? `Stage: ${from || "none"} -> ${to || "none"}` : "Stage changed" });
  }
  const status = pick(changes, ["status", "lost_reason"]);
  if (status.length) out.push({ action: "opportunity.status_changed", documentName, links, changes: status, summary: `Status: ${str(before.status) || "none"} -> ${str(after.status) || "none"}` });
  const value = pick(changes, VALUE_KEYS);
  if (value.length) out.push({ action: "opportunity.value_changed", documentName, links, changes: value, summary: `Value: ${str(before.value ?? before.monetary_value) || "0"} -> ${str(after.value ?? after.monetary_value) || "0"}` });
  const owner = pick(changes, DEAL_OWNER_KEYS);
  if (owner.length) out.push({ action: "opportunity.owner_changed", documentName, links, changes: owner, summary: owner[0].after ? "Owner changed" : "Owner removed" });
  const rest = withoutKeys(changes, [...STAGE_KEYS, "status", "lost_reason", ...VALUE_KEYS, ...DEAL_OWNER_KEYS]);
  if (rest.length) out.push({ action: "opportunity.updated", documentName, links, changes: rest, summary: `Updated ${rest.slice(0, 4).map((c) => c.label).join(", ")}` });
  return out;
}

// -------------------------------------------------------------------------------------------------- appointments --

const appointmentName = (a = {}) => firstOf(a.title, a.contact_name ? `Appointment with ${a.contact_name}` : "", a.calendar_name) || "Appointment";
const APPT_IGNORE = new Set(["previous_start_time", "rescheduled_at", "cancelled_at", "cancelled_by", "manage_token_hash", "manage_nonce", "confirmation_sent", "sync_display", "busy_block"]);

function appointmentEntries(id, before, after) {
  const doc = after || before || {};
  const documentName = appointmentName(doc);
  const links = doc.contact_id ? { contact_id: doc.contact_id } : undefined;
  const life = lifecycle(before, after);
  if (life === "created") return [{ action: "appointment.created", documentName, links, changes: diffFields(null, after, { ignore: APPT_IGNORE }), summary: `Booked ${documentName}` }];
  if (life === "deleted") return [{ action: "appointment.deleted", documentName, links, changes: [], summary: `Deleted ${documentName}` }];
  const changes = withoutKeys(diffFields(before, after, { ignore: APPT_IGNORE }), SOFT_DELETE_KEYS);
  if (!changes.length) return [];
  const out = [];
  const status = pick(changes, ["status", "appointment_status", "cancel_reason"]);
  if (status.length) {
    const cancelled = str(after.status).toLowerCase() === "cancelled" || str(after.appointment_status).toLowerCase() === "cancelled";
    out.push({ action: cancelled ? "appointment.cancelled" : "appointment.status_changed", documentName, links, changes: status, summary: cancelled ? `Cancelled ${documentName}` : `Status: ${str(before.status) || "none"} -> ${str(after.status) || "none"}` });
  }
  const time = pick(changes, ["start_time", "end_time"]);
  if (time.length) out.push({ action: "appointment.rescheduled", documentName, links, changes: time, summary: `Rescheduled ${documentName}` });
  const rest = withoutKeys(changes, ["status", "appointment_status", "cancel_reason", "start_time", "end_time"]);
  if (rest.length) out.push({ action: "appointment.updated", documentName, links, changes: rest, summary: `Updated ${rest.slice(0, 4).map((c) => c.label).join(", ")}` });
  return out;
}

// ----------------------------------------------------------------------------------------------------- workflows --

const STRUCTURE_KEYS = new Set(["steps", "triggers", "actions", "notes", "blocks", "fields", "stages", "elements", "questions"]);
const countOf = (v, noun) => (Array.isArray(v) ? `${v.length} ${noun}${v.length === 1 ? "" : "s"}` : v ? "set" : "none");

/** Big structures (steps, blocks, form fields) as a short "5 steps" instead of their JSON. */
function summarizeStructures(changes, before, after) {
  return changes.map((c) => {
    const top = c.field.split(".")[0];
    if (top === "draft") return { ...c, before: before?.draft ? "Unpublished changes" : null, after: after?.draft ? "Unpublished changes" : null };
    if (!STRUCTURE_KEYS.has(top) || c.field !== top) return c;
    const noun = top.endsWith("s") ? top.slice(0, -1) : top;
    return { ...c, before: countOf(before?.[top], noun), after: countOf(after?.[top], noun) };
  });
}

const WORKFLOW_IGNORE = new Set(["trigger_types", "published_at", "published_by", "published_version", "owner_uid", "owner_email", "owner_changed_at", "owner_changed_by", "enrolled", "completed", "active_runs", "folder_order"]);
const isLive = (w) => str(w?.status).toLowerCase() === "active" || str(w?.status).toLowerCase() === "published";

function workflowEntries(id, before, after) {
  const doc = after || before || {};
  const documentName = firstOf(doc.name, doc.title) || "Untitled workflow";
  const links = { workflow_id: id };
  const life = lifecycle(before, after);
  if (life === "created") return [{ action: "workflow.created", documentName, links, changes: summarizeStructures(diffFields(null, after, { ignore: WORKFLOW_IGNORE }), null, after), summary: `Created workflow ${documentName}` }];
  if (life === "deleted") return [{ action: "workflow.deleted", documentName, links, changes: [], summary: `Deleted workflow ${documentName}` }];
  const changes = summarizeStructures(withoutKeys(diffFields(before, after, { ignore: WORKFLOW_IGNORE }), SOFT_DELETE_KEYS), before, after);
  if (!changes.length) return [];
  const out = [];
  if (!isLive(before) && isLive(after)) out.push({ action: "workflow.published", documentName, links, changes: pick(changes, ["status"]), summary: `Published workflow ${documentName}` });
  else if (isLive(before) && !isLive(after)) out.push({ action: "workflow.unpublished", documentName, links, changes: pick(changes, ["status"]), summary: `Unpublished workflow ${documentName}` });
  const rest = withoutKeys(changes, ["status"]);
  if (rest.length) out.push({ action: "workflow.edited", documentName, links, changes: rest, summary: `Edited ${rest.slice(0, 4).map((c) => c.label).join(", ")}`, dedupe: true });
  return out;
}

// ----------------------------------------------------------------------------------------------------- campaigns --

const CAMPAIGN_IGNORE = new Set(["progress", "dispatch_cursor", "dispatch_lease", "dispatched_at", "sent_at", "completed_at", "ab_winner_at", "recipients_total", "html_cache"]);
const CAMPAIGN_SENDING = new Set(["sending", "sent", "completed", "dispatched", "processing"]);

function campaignEntries(id, before, after) {
  const doc = after || before || {};
  const documentName = firstOf(doc.name, doc.title, doc.subject) || "Untitled campaign";
  const life = lifecycle(before, after);
  if (life === "created") return [{ action: "campaign.created", documentName, changes: summarizeStructures(diffFields(null, after, { ignore: CAMPAIGN_IGNORE }), null, after), summary: `Created campaign ${documentName}` }];
  if (life === "deleted") return [{ action: "campaign.deleted", documentName, changes: [], summary: `Deleted campaign ${documentName}` }];
  const changes = summarizeStructures(withoutKeys(diffFields(before, after, { ignore: CAMPAIGN_IGNORE }), SOFT_DELETE_KEYS), before, after);
  if (!changes.length) return [];
  const bs = str(before.status).toLowerCase();
  const as = str(after.status).toLowerCase();
  const out = [];
  if (bs !== as) {
    const statusRows = pick(changes, ["status"]);
    if (as === "scheduled") out.push({ action: "campaign.scheduled", documentName, changes: [...statusRows, ...pick(changes, ["scheduled_at", "send_at", "schedule"])], summary: `Scheduled campaign ${documentName}` });
    else if (CAMPAIGN_SENDING.has(as) && !CAMPAIGN_SENDING.has(bs)) out.push({ action: "campaign.sent", documentName, changes: statusRows, summary: `Sent campaign ${documentName}` });
    else if (as === "paused") out.push({ action: "campaign.paused", documentName, changes: statusRows, summary: `Paused campaign ${documentName}` });
    else if (!CAMPAIGN_SENDING.has(as) || !CAMPAIGN_SENDING.has(bs)) out.push({ action: "campaign.updated", documentName, changes: statusRows, summary: `Status: ${bs || "none"} -> ${as || "none"}` });
  }
  const rest = withoutKeys(changes, ["status", "scheduled_at", "send_at", "schedule"]);
  if (rest.length) out.push({ action: "campaign.updated", documentName, changes: rest, summary: `Edited ${rest.slice(0, 4).map((c) => c.label).join(", ")}`, dedupe: true });
  return out;
}

// --------------------------------------------------------------------------------------------------------- forms --

const isPublished = (f) => ["published", "active", "live"].includes(str(f?.status).toLowerCase()) || f?.published === true;

function formEntries(id, before, after) {
  const doc = after || before || {};
  const documentName = firstOf(doc.name, doc.title) || "Untitled form";
  const life = lifecycle(before, after);
  if (life === "created") return [{ action: "form.created", documentName, changes: summarizeStructures(diffFields(null, after), null, after), summary: `Created ${documentName}` }];
  if (life === "deleted") return [{ action: "form.deleted", documentName, changes: [], summary: `Deleted ${documentName}` }];
  const changes = summarizeStructures(withoutKeys(diffFields(before, after), SOFT_DELETE_KEYS), before, after);
  if (!changes.length) return [];
  const out = [];
  if (!isPublished(before) && isPublished(after)) out.push({ action: "form.published", documentName, changes: pick(changes, ["status", "published"]), summary: `Published ${documentName}` });
  else if (isPublished(before) && !isPublished(after)) out.push({ action: "form.unpublished", documentName, changes: pick(changes, ["status", "published"]), summary: `Unpublished ${documentName}` });
  const rest = withoutKeys(changes, ["status", "published"]);
  if (rest.length) out.push({ action: "form.updated", documentName, changes: rest, summary: `Edited ${rest.slice(0, 4).map((c) => c.label).join(", ")}`, dedupe: true });
  return out;
}

// ------------------------------------------------------------------------------------------------------ invoices --

const INVOICE_IGNORE = new Set([
  "checkout_session_id", "checkout_session_expires_at", "public_token", "pdf_path", "pdf_url", "pdf_generated_at", "payment_attempts",
  "needs_review", "review_reason", "automation_key", "automation_run_id", "reminders_sent", "stripe_payment_intent", "provider_order_id",
  "send_lock_until", "pay_lock_until", "renew_lock_until", "last_delivery", "recurring_next_at", "recurring_cycles",
]);
const MONEY_KEYS = ["amount_paid_cents", "amount_due_cents", "total_cents", "amount_refunded_cents", "refunded_cents", "status", "paid_via"];

function invoiceName(i = {}) {
  const n = firstOf(i.number, i.invoice_number);
  const who = firstOf(i.contact_name, i.customer_name, i.customer?.name, i.contact?.name);
  return `${n ? `Invoice ${n}` : firstOf(i.title, i.name) || "Invoice"}${who ? ` - ${who}` : ""}`;
}

function invoiceEntries(id, before, after) {
  const doc = after || before || {};
  const type = str(doc.type || doc.kind).toLowerCase();
  if (type && type !== "invoice") return []; // estimates / templates share the collection in some flows
  const documentName = invoiceName(doc);
  const links = doc.contact_id ? { contact_id: doc.contact_id } : undefined;
  const life = lifecycle(before, after);
  if (life === "created") return [{ action: "invoice.created", documentName, links, changes: diffFields(null, after, { ignore: INVOICE_IGNORE }), summary: `Created ${documentName}`, metadata: { status: after.status || null } }];
  if (life === "deleted") return [{ action: "invoice.deleted", documentName, links, changes: [], summary: `Deleted ${documentName}` }];
  const changes = withoutKeys(diffFields(before, after, { ignore: INVOICE_IGNORE }), SOFT_DELETE_KEYS);
  if (!changes.length) return [];
  const bs = str(before.status).toLowerCase();
  const as = str(after.status).toLowerCase();
  const money = pick(changes, MONEY_KEYS);
  if (bs !== as) {
    const map = { sent: "invoice.sent", paid: "invoice.paid", partially_paid: "invoice.partially_paid", void: "invoice.voided", voided: "invoice.voided", refunded: "invoice.refunded", partially_refunded: "invoice.refunded" };
    const action = map[as];
    if (action) return [{ action, documentName, links, changes: money, summary: `${documentName}: ${bs || "draft"} -> ${as}` }];
  }
  if (pick(changes, ["amount_refunded_cents", "refunded_cents"]).length) return [{ action: "invoice.refunded", documentName, links, changes: money, summary: `Refund on ${documentName}` }];
  return [{ action: "invoice.updated", documentName, links, changes, summary: `Updated ${changes.slice(0, 4).map((c) => c.label).join(", ")}`, dedupe: true }];
}

// ----------------------------------------------------------------------------------------------------- documents --

const DOCUMENT_IGNORE = new Set(["field_values", "token_hashes", "final_hash", "signing_origin", "payment_pending", "view_count", "viewed_at", "events", "audit_trail", "pdf_path", "pdf_url", "certificate_path"]);

function documentEntries(id, before, after) {
  const doc = after || before || {};
  const documentName = firstOf(doc.title, doc.name, doc.file_name) || "Untitled document";
  const links = doc.contact_id ? { contact_id: doc.contact_id } : undefined;
  const life = lifecycle(before, after);
  if (life === "created") return [{ action: "document.created", documentName, links, changes: summarizeStructures(diffFields(null, after, { ignore: DOCUMENT_IGNORE }), null, after), summary: `Created ${documentName}` }];
  if (life === "deleted") return [{ action: "document.deleted", documentName, links, changes: [], summary: `Deleted ${documentName}` }];
  const changes = summarizeStructures(withoutKeys(diffFields(before, after, { ignore: DOCUMENT_IGNORE }), SOFT_DELETE_KEYS), before, after);
  if (!changes.length) return [];
  const bs = str(before.status).toLowerCase();
  const as = str(after.status).toLowerCase();
  if (bs !== as) {
    const map = { sent: "document.sent", completed: "document.completed", signed: "document.completed", voided: "document.voided", void: "document.voided" };
    if (map[as]) return [{ action: map[as], documentName, links, changes: pick(changes, ["status", "sent_at", "completed_at", "voided_at", "void_reason"]), summary: `${documentName}: ${bs || "draft"} -> ${as}` }];
  }
  return [{ action: "document.updated", documentName, links, changes, summary: `Edited ${changes.slice(0, 4).map((c) => c.label).join(", ")}`, dedupe: true }];
}

// ------------------------------------------------------------------------------------------ settings-like records --

/** created / updated / deleted for records whose every change is worth a row (custom fields, tags, calendars ...). */
function simpleEntries({ prefix, noun, verbs = {}, ignore = null, nameOf = null, hideValue = null }) {
  const verb = { created: "created", updated: "updated", deleted: "deleted", ...verbs };
  return (id, before, after) => {
    const doc = after || before || {};
    const documentName = (nameOf ? nameOf(doc) : firstOf(doc.name, doc.label, doc.title, doc.file_name, doc.key, doc.field_key)) || `Untitled ${noun.toLowerCase()}`;
    const hide = (rows) => (hideValue && hideValue(doc) ? rows.map((r) => (r.field === "value" ? { ...r, before: r.before === null ? null : "[hidden]", after: r.after === null ? null : "[hidden]" } : r)) : rows);
    const life = lifecycle(before, after);
    if (life === "created") return [{ action: `${prefix}.${verb.created}`, documentName, changes: hide(summarizeStructures(diffFields(null, after, { ignore }), null, after)), summary: `${noun} "${documentName}" ${verb.created === "uploaded" ? "uploaded" : "created"}` }];
    if (life === "deleted") return [{ action: `${prefix}.${verb.deleted}`, documentName, changes: [], summary: `${noun} "${documentName}" deleted` }];
    const changes = hide(summarizeStructures(withoutKeys(diffFields(before, after, { ignore }), SOFT_DELETE_KEYS), before, after));
    if (!changes.length) return [];
    return [{ action: `${prefix}.${verb.updated}`, documentName, changes, summary: `${noun} "${documentName}": ${changes.slice(0, 4).map((c) => c.label).join(", ")} changed` }];
  };
}

/** Pipelines keep their stages as a list of maps: show the stage names instead of the JSON. */
function pipelineEntries(id, before, after) {
  const names = (p) => (Array.isArray(p?.stages) ? p.stages.map((s) => (s && typeof s === "object" ? str(s.name || s.title || s.id) : str(s))).filter(Boolean) : []);
  const base = simpleEntries({ prefix: "pipeline", noun: "Pipeline" })(id, before, after);
  return base.map((e) => ({
    ...e,
    changes: e.changes.map((c) => (c.field === "stages" ? { ...c, before: before ? names(before) : null, after: after ? names(after) : null } : c)),
  }));
}

const SECRETISH = /(secret|password|token|api[_ ]?key|private)/i;

/**
 * Audited collections: Firestore collection -> { module, tenantField, build }. The trigger for each is in
 * functions/src/wave/audit.js (one Cloud Function per collection).
 */
const COLLECTIONS = {
  Contact: { module: "contacts", build: contactEntries },
  Deal: { module: "opportunities", build: dealEntries },
  Appointment: { module: "appointments", build: appointmentEntries },
  // browserStamps: false - firestore.rules cannot afford the stamp check on workflows (1,000-expression limit), so a
  // web / mobile stamp on one is never trusted; the auth context names the editor.
  Automation: { module: "workflows", build: workflowEntries, browserStamps: false },
  Campaign: { module: "campaigns", build: campaignEntries },
  Form: { module: "forms", build: formEntries },
  PayInvoice: { module: "payments", build: invoiceEntries, tenantField: "account_id" },
  Document: { module: "documents", build: documentEntries },
  CustomField: { module: "custom_fields", build: simpleEntries({ prefix: "custom_field", noun: "Custom field" }) },
  CustomValue: { module: "custom_values", build: simpleEntries({ prefix: "custom_value", noun: "Custom value", hideValue: (d) => SECRETISH.test(`${d.name || ""} ${d.key || ""}`) }) },
  Pipeline: { module: "pipelines", build: pipelineEntries },
  BookingCalendar: { module: "calendars", build: simpleEntries({ prefix: "calendar", noun: "Calendar", ignore: new Set(["slug_lower", "availability_cache"]) }) },
  Tag: { module: "tags", build: simpleEntries({ prefix: "tag", noun: "Tag", ignore: new Set(["usage", "contacts"]) }) },
  MediaFile: { module: "media", build: simpleEntries({ prefix: "media", noun: "File", verbs: { created: "uploaded" }, ignore: new Set(["thumbnail_url", "download_url", "url", "storage_path", "path", "width", "height"]), nameOf: (d) => firstOf(d.name, d.file_name, d.original_name, d.title) }) },
};

/** The tenant (sub-account) of a record. */
function tenantOf(collection, doc) {
  const cfg = COLLECTIONS[collection];
  const field = cfg?.tenantField || "sub_account_id";
  return str(doc?.[field] || doc?.sub_account_id || doc?.account_id) || null;
}

module.exports = {
  COLLECTIONS, DEDUPE_WINDOW_MS, tenantOf, lifecycle, tagDelta, contactName, dealName,
  contactEntries, dealEntries, appointmentEntries, workflowEntries, campaignEntries, formEntries, invoiceEntries,
  documentEntries, pipelineEntries, simpleEntries, same,
};
