/**
 * Contacts from the outside world (forms, surveys, site forms, lead ads, the public API) and the definitions they need.
 *
 *   upsertFormDoc / upsertCustomFieldDoc / upsertLeadAdsPageDoc / upsertLeadAdsFormDoc / upsertLeadAdsLeadDoc
 *        Firestore document -> row, for the export loader (Form, CustomField, MetaConnection, LeadAdsForm, LeadAdsLead).
 *   findIntakeContact(db, accountId, { email, phone, contactId })
 *        same sub-account, live contacts, by the duplicate rule (lib/contactMatch.js): the lead's own contact id
 *        (a retried lead), else email (case-insensitive), else the phone's last 10 digits. matchedBy(row) tells which.
 *   saveIntakeContact(db, {...})
 *        create or update through repo/contacts.js, so the outbox trigger fires contact.created / contact.updated.
 *        Matched by EMAIL (or the lead's own id): non-empty mapped fields overwrite, a different phone replaces the
 *        contact's phone (the old one is kept in additional_phones), custom fields set, tags merged (existing spelling
 *        kept), attribution: the first touch only when it has none, the latest always (last_attribution, lib/attribution.cjs).
 *        status / source / assigned_to are never changed.
 *        Matched by PHONE only: the contact stays exactly as it is (nothing written; { matchedBy: "phone" }).
 *        New contact: status "lead", the given source / created_source.
 */
import { contactDoc, parseContactInput } from "../lib/contactModel.js";
import { mergeTags } from "../lib/formModel.js";
import { normalizePhoneWithDefault, hasOwnCountryCode } from "../lib/phoneDefault.js";
import { insertContact, updateContact, subAccountDialCodeFor } from "./contacts.js";
import attributionLib from "../lib/attribution.cjs";

const { attributionPatch } = attributionLib;
import { applyEmailMatchPhone, findMatchingContact } from "./contactMatch.js";

/** How findIntakeContact found a row: "id" | "email" | "phone" (a symbol: never part of the row's data). */
const MATCHED_BY = Symbol("matchedBy");
export const matchedBy = (row) => (row && row[MATCHED_BY]) || null;
const tagged = (row, by) => {
  if (row) row[MATCHED_BY] = by;
  return row;
};

const iso = (v) => (v ? new Date(v).toISOString() : null);
const tsOr = (v) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : new Date().toISOString());

export async function upsertFormDoc(db, id, doc) {
  const { sub_account_id, agency_id, name, kind, status, archived, steps, settings, submission_count, last_submission_at, created_at, updated_at, ...rest } = doc;
  await db.query(
    `INSERT INTO forms (id, sub_account_id, agency_id, name, kind, status, archived, steps, settings, submission_count, last_submission_at, data, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, name = EXCLUDED.name, kind = EXCLUDED.kind,
       status = EXCLUDED.status, archived = EXCLUDED.archived, steps = EXCLUDED.steps, settings = EXCLUDED.settings, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [id, sub_account_id, agency_id || null, name || null, kind || null, status || null, Boolean(archived), JSON.stringify(steps || []), JSON.stringify(settings || {}),
      Number(submission_count) || 0, iso(last_submission_at), JSON.stringify(rest), tsOr(created_at), tsOr(updated_at)],
  );
}

export async function upsertCustomFieldDoc(db, id, doc) {
  await db.query(
    `INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type, data) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, object_type = EXCLUDED.object_type, name = EXCLUDED.name, field_type = EXCLUDED.field_type, data = EXCLUDED.data, updated_at = now()`,
    [id, doc.sub_account_id || null, doc.object_type || null, doc.name || doc.label || null, doc.field_type || doc.type || null, JSON.stringify(doc)],
  );
}

/**
 * MetaConnection -> lead_ads_pages. The Page access token is sealed with CREDENTIALS_KEY (src/lib/secretBox.js, like
 * the Twilio secrets) into page_token_enc; it is never stored in clear. `box` = createSecretBox(<target's key>).
 * A token without a configured box is refused (the row is not written).
 */
export async function upsertLeadAdsPageDoc(db, pageId, doc, { box = null } = {}) {
  const { sub_account_id, agency_id, page_name, page_token, page_token_enc: _ignored, status, leads_permission, leads_subscribed, leads_error, leads_last_at, ...rest } = doc;
  let sealed = null;
  if (page_token) {
    if (!box?.configured) throw new Error("CREDENTIALS_KEY is not set: the Page token cannot be stored.");
    sealed = box.seal(String(page_token));
  }
  await db.query(
    `INSERT INTO lead_ads_pages (page_id, sub_account_id, agency_id, page_name, page_token_enc, status, leads_permission, leads_subscribed, leads_error, leads_last_at, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (page_id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, page_name = EXCLUDED.page_name, page_token_enc = EXCLUDED.page_token_enc,
       status = EXCLUDED.status, leads_permission = EXCLUDED.leads_permission, leads_subscribed = EXCLUDED.leads_subscribed, leads_error = EXCLUDED.leads_error, data = EXCLUDED.data, updated_at = now()`,
    [pageId, sub_account_id, agency_id || null, page_name || null, sealed, status || null, leads_permission ?? null, leads_subscribed ?? null, leads_error || null, iso(leads_last_at), JSON.stringify(rest)],
  );
}

/** The clear Page token of a lead_ads_pages row (null when none or when it cannot be opened with the key). */
export function openPageToken(box, row) {
  if (!row?.page_token_enc || !box?.configured) return null;
  try { return box.open(row.page_token_enc); } catch { return null; }
}

/**
 * LeadAdsForm/{pageId}_{formId} -> lead_ads_forms: the form -> field mapping, tags, pipeline / stage, on / off. A row
 * an admin saved on the VPS after the document's own updated_at is kept (re-running the import never undoes a VPS
 * save); a row ingestion created on its own (configured = false) always takes the document. An import in progress on
 * Firebase is not copied (it finishes there, or is started again on the VPS).
 */
export async function upsertLeadAdsFormDoc(db, id, doc) {
  await db.query(
    `INSERT INTO lead_ads_forms (id, sub_account_id, agency_id, page_id, page_name, form_id, form_name, form_status, questions, mapping, tags, pipeline_id, stage_id, enabled, configured, last_lead_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, coalesce($17::timestamptz, now()), coalesce($18::timestamptz, now()))
     ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, page_name = EXCLUDED.page_name, form_name = EXCLUDED.form_name,
       form_status = EXCLUDED.form_status, questions = EXCLUDED.questions, mapping = EXCLUDED.mapping, tags = EXCLUDED.tags, pipeline_id = EXCLUDED.pipeline_id, stage_id = EXCLUDED.stage_id,
       enabled = EXCLUDED.enabled, configured = EXCLUDED.configured, last_lead_at = greatest(lead_ads_forms.last_lead_at, EXCLUDED.last_lead_at), updated_at = EXCLUDED.updated_at
     WHERE NOT lead_ads_forms.configured OR lead_ads_forms.updated_at <= EXCLUDED.updated_at`,
    [id, doc.sub_account_id, doc.agency_id || null, doc.page_id, doc.page_name || null, doc.form_id, doc.form_name || null, doc.form_status || null, JSON.stringify(doc.questions || []),
      JSON.stringify(doc.mapping || {}), doc.tags || [], doc.pipeline_id || null, doc.stage_id || null, doc.enabled !== false, doc.configured === true, iso(doc.last_lead_at),
      iso(doc.created_at), iso(doc.updated_at)],
  );
}

const LEAD_STATUSES = new Set(["received", "processing", "saved", "skipped", "error"]);
const msIso = (v) => (typeof v === "number" && Number.isFinite(v) ? new Date(v).toISOString() : iso(v));

/**
 * LeadAdsLead/{leadgenId} -> lead_ads_leads: the lead log (the Lead Ads page's latest leads and failed count) and the
 * dedupe key, so a lead Firebase already saved is "already in the CRM" for a VPS import or a late webhook retry.
 * Nothing is queued: next_retry_at stays NULL (Firebase keeps retrying its own leads until the cutover; a failed
 * one can be retried on the VPS with "Retry failed leads"). A "processing" lead comes in as "error" for that reason.
 * An existing VPS row is never replaced by the export (ON CONFLICT DO NOTHING): the VPS row is the newer truth.
 */
export async function upsertLeadAdsLeadDoc(db, id, doc) {
  const status = LEAD_STATUSES.has(doc.status) ? (doc.status === "processing" ? "error" : doc.status) : "received";
  const error = doc.status === "processing" ? "Was still being processed on the old servers when it was copied. Retry it." : doc.error ? String(doc.error).slice(0, 500) : null;
  await db.query(
    `INSERT INTO lead_ads_leads (leadgen_id, sub_account_id, agency_id, page_id, page_name, form_id, form_name, ad_id, ad_name, adset_id, adset_name, campaign_id, campaign_name,
                                 platform, is_organic, is_test, lead_created_at, source, run_workflows, status, attempts, error, error_code, contact_id, contact_name, contact_created,
                                 opportunity_id, received_at, processed_at, updated_at, next_retry_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, coalesce($28::timestamptz, now()), $29, coalesce($30::timestamptz, now()), NULL)
     ON CONFLICT (leadgen_id) DO NOTHING`,
    [String(doc.leadgen_id || id), doc.sub_account_id, doc.agency_id || null, doc.page_id || null, doc.page_name || null, doc.form_id || null, doc.form_name || null, doc.ad_id || null,
      doc.ad_name || null, doc.adset_id || null, doc.adset_name || null, doc.campaign_id || null, doc.campaign_name || null, doc.platform || null,
      typeof doc.is_organic === "boolean" ? doc.is_organic : null, doc.is_test === true, iso(doc.lead_created_at), ["webhook", "import", "retry"].includes(doc.source) ? doc.source : "webhook",
      doc.run_workflows !== false, status, Number(doc.attempts) || 0, error, doc.error_code === undefined || doc.error_code === null ? null : String(doc.error_code).slice(0, 40),
      doc.contact_id || null, doc.contact_name || null, typeof doc.contact_created === "boolean" ? doc.contact_created : null, doc.opportunity_id || null,
      msIso(doc.received_at), msIso(doc.processed_at), msIso(doc.updated_at)],
  );
}

/** Ids among `ids` that are custom fields of this sub-account (or shared ones). */
export async function ownCustomFieldIds(db, accountId, ids) {
  if (!ids.length) return new Set();
  const { rows } = await db.query("SELECT id, field_type, data->'options' AS options FROM custom_field_defs WHERE id = ANY ($1::text[]) AND (sub_account_id IS NULL OR sub_account_id = '' OR sub_account_id = $2)", [ids, accountId]);
  // A Set of ids; `.types` tells formModel.contactPatch how to store each answer (a list for multi-select fields).
  const out = new Set(rows.map((r) => r.id));
  out.types = new Map(rows.map((r) => [r.id, { field_type: r.field_type || "", options: Array.isArray(r.options) ? r.options : [] }]));
  return out;
}

export async function findIntakeContact(db, accountId, { email, phone, contactId = null } = {}) {
  if (contactId) {
    const { rows } = await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE", [accountId, contactId]);
    if (rows[0]) return tagged(rows[0], "id");
  }
  const { contact, by } = await findMatchingContact(db, accountId, { email, phone }, { lock: true, useSettings: true });
  return tagged(contact, by);
}

/**
 * -> { row, created }
 * fields: standard contact fields (first_name, last_name, company, job_title, website, address, city, state,
 * postal_code, country, date_of_birth); custom: { customFieldId: value }; createDefaults: extra fields for a new
 * contact (source, created_source, ...); lastActivityType: "form" | "lead_ad" (last_activity is moved by the
 * activity row the caller writes; see events/handlers.js lastActivityHandler).
 */
export async function saveIntakeContact(db, { accountId, agencyId = null, actorUid = null, source = "form", existing = undefined, email = "", phone = "", fields = {}, custom = {}, tags = [], attribution = null, createDefaults = {}, firstNameFallback = "" }) {
  const cur = existing === undefined ? await findIntakeContact(db, accountId, { email, phone }) : existing;
  // A number without "+" takes the SUB-ACCOUNT's calling code (lib/phoneDefault.js), never a blanket +91.
  const rawPhone = phone ? String(phone).trim() : "";
  const normPhone = rawPhone
    ? normalizePhoneWithDefault(rawPhone, hasOwnCountryCode(rawPhone) ? "" : await subAccountDialCodeFor(db, accountId)) || rawPhone
    : "";
  if (cur && matchedBy(cur) === "phone") {
    // No email match, same phone: the existing contact stays as it is (duplicate rule, lib/contactMatch.js).
    return { row: cur, created: false, matchedBy: "phone" };
  }
  if (cur) {
    const body = {};
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined || v === null || v === "" || k === "email" || k === "phone") continue;
      body[k] = v;
    }
    if (email && !cur.email) body.email = email;
    if (matchedBy(cur) === "email") applyEmailMatchPhone(cur, body, normPhone);
    else if (normPhone && !cur.phone) body.phone = normPhone;
    for (const [id, v] of Object.entries(custom)) body[`custom_fields.${id}`] = v;
    if (tags.length) {
      const merged = mergeTags(cur.tags || [], tags);
      if (merged.length !== (cur.tags || []).length) body.tags = merged;
    }
    if (attribution) Object.assign(body, attributionPatch(cur.extra, attribution));
    const by = matchedBy(cur) || "id";
    if (!Object.keys(body).length) return { row: cur, created: false, matchedBy: by };
    const row = await updateContact(db, { accountId, id: cur.id, actorUid, source, input: parseContactInput(body) });
    return { row: row || cur, created: false, matchedBy: by };
  }
  const body = {
    first_name: fields.first_name || (email ? email.split("@")[0] : "") || firstNameFallback || null,
    last_name: fields.last_name || null,
    ...Object.fromEntries(Object.entries(fields).filter(([k, v]) => v !== "" && v !== null && v !== undefined && !["first_name", "last_name", "email", "phone"].includes(k))),
    email: email || null,
    phone: normPhone || null,
    tags,
    status: "lead",
    ...createDefaults,
    ...(attribution ? { attribution, last_attribution: attribution } : {}),
  };
  if (Object.keys(custom).length) body.custom_fields = custom;
  const row = await insertContact(db, { accountId, agencyId, actorUid, source, input: parseContactInput(body) });
  return { row, created: true, matchedBy: null };
}

export const contactName = (row) => [row?.first_name, row?.last_name].filter(Boolean).join(" ").trim() || row?.email || row?.phone || "";

export { contactDoc };
