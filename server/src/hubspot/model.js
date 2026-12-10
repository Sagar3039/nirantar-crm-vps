/**
 * What HubSpot's objects become here: the default field mapping, the check of the mapping a person chose, and one
 * HubSpot contact / company / deal as an import row of the CSV importers (src/jobs/handlers.js importContacts and
 * importCompanies, src/jobs/opportunityHandlers.js importRows). Pure: no database, no HTTP.
 */
import { InputError } from "../lib/contactModel.js";
import { isValidEmail } from "../email/service.js";
import { importEmailKey, uniqueTags } from "../lib/importModel.js";
import { normalizePhoneWithDefault, subAccountDialCode } from "../lib/phoneDefault.js";
import { coerceCustomFieldValue, customFieldObject } from "./vendor/customFieldValues.js";

export const OBJECTS = ["companies", "contacts", "deals"]; // the order they are imported in: links point backwards
/** HubSpot object -> the object of our custom fields that fit it. */
const CF_OBJECT = { contacts: "Contact", companies: "Business", deals: "Opportunity" };
const MAX_MAPPED = 80; // HubSpot reads 100 properties a page; the opt-out ones are added

/** Our standard fields a HubSpot property can go to (the CSV import's, without Contact ID and Contact Owner). */
export const FIELDS = Object.freeze({
  contacts: ["first_name", "last_name", "full_name", "email", "phone", "additional_emails", "additional_phones", "company", "job_title", "status", "source", "tags",
    "address", "city", "state", "postal_code", "country", "website", "timezone", "date_of_birth", "linkedin", "created_date"],
  companies: ["name", "website", "phone", "email", "industry", "address", "city", "state", "postal_code", "country", "description"],
  deals: ["title", "value", "currency", "close_date", "source"],
});

export const DEFAULT_MAPPING = Object.freeze({
  contacts: {
    firstname: "first_name", lastname: "last_name", email: "email", phone: "phone", mobilephone: "additional_phones", hs_additional_emails: "additional_emails", company: "company",
    jobtitle: "job_title", lifecyclestage: "status", address: "address", city: "city", state: "state", zip: "postal_code", country: "country", website: "website",
    date_of_birth: "date_of_birth", hs_timezone: "timezone", hs_linkedin_url: "linkedin", createdate: "created_date",
  },
  companies: { name: "name", website: "website", phone: "phone", industry: "industry", address: "address", city: "city", state: "state", zip: "postal_code", country: "country", description: "description" },
  deals: { dealname: "title", amount: "value", deal_currency_code: "currency", closedate: "close_date" },
});

/** Always read for contacts: HubSpot's "do not email" marks. Every hs_email_optout_<subscription> is added. */
const OPT_OUT = ["hs_email_optout", "hs_email_bad_address", "hs_email_hard_bounce_reason_enum", "hs_email_quarantined"];
export const isOptOutProperty = (name) => OPT_OUT.includes(name) || /^hs_email_optout_\w+$/.test(name);

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const text = (v) => (v === null || v === undefined ? "" : String(v).trim());
const yes = (v) => v === true || text(v).toLowerCase() === "true";

/** A property as the mapping step shows it. */
export const propertyView = (p) => ({ name: p.name, label: text(p.label).slice(0, 120) || p.name, type: text(p.type), ...(p.fieldType === "checkbox" && p.type === "enumeration" ? { multi: true } : {}), ...(p.options?.length ? { options: p.options.map((o) => text(o.label || o.value)).filter(Boolean).slice(0, 100) } : {}) });

/**
 * The mapping a person chose for one object ({ property: target }), checked against HubSpot's properties and the
 * sub-account's own custom fields. Targets: one of FIELDS, or "cf:<custom field id>". "" = do not import.
 * -> [{ prop, to, type, labels?, cf? }]
 */
export function checkMapping(object, mapping, properties, customFields) {
  const known = new Map(properties.map((p) => [p.name, p]));
  const fields = new Map(customFields.filter((cf) => customFieldObject(cf) === CF_OBJECT[object]).map((cf) => [cf.id, cf]));
  const used = new Set();
  const out = [];
  for (const [prop, target] of Object.entries(isObj(mapping) ? mapping : {})) {
    if (!target) continue;
    const p = known.get(prop);
    const to = String(target);
    const cf = to.startsWith("cf:") ? fields.get(to.slice(3)) : null;
    if (!p || (!cf && !FIELDS[object].includes(to))) throw new InputError("A field in the mapping no longer exists. Reload the page.");
    if (used.has(to)) throw new InputError("Two HubSpot properties are mapped to the same field.");
    used.add(to);
    const labels = Array.isArray(p.options) && p.options.length && p.options.length <= 500 ? Object.fromEntries(p.options.map((o) => [String(o.value), text(o.label) || String(o.value)])) : null;
    out.push({ prop, to, type: text(p.type), ...(labels ? { labels } : {}), ...(cf ? { cf: { id: cf.id, field_name: cf.field_name || cf.name, field_type: cf.field_type || cf.type, options: cf.options } } : {}) });
  }
  if (out.length > MAX_MAPPED) throw new InputError("Too many HubSpot properties are mapped. Map at most 80.");
  const has = (...keys) => keys.some((k) => used.has(k));
  if (object === "contacts" && !has("email", "phone", "first_name", "last_name", "full_name")) throw new InputError("Map at least a name, an email or a phone number for contacts.");
  if (object === "companies" && !has("name")) throw new InputError("Map the company name.");
  if (object === "deals" && !has("title")) throw new InputError("Map the opportunity name.");
  return out;
}

/** The properties a page of `object` asks HubSpot for. */
export function pageProperties(object, config) {
  const props = config.fields[object].map((f) => f.prop);
  if (object === "contacts") props.push(...OPT_OUT, ...(config.opt_out || []));
  if (object === "companies") props.push("domain");
  if (object === "deals") props.push("pipeline", "dealstage");
  return [...new Set(props)].slice(0, 100);
}

export const pageAssociations = (object, config) => (object === "contacts" ? (config.links ? ["companies"] : []) : object === "deals" ? ["contacts"] : []);

/** One object of a HubSpot page as a job item: only what the import reads. */
export function toItem(object, raw) {
  const ids = (name) => {
    const list = Array.isArray(raw.associations?.[name]?.results) ? raw.associations[name].results : [];
    // "contact_to_company" is the primary company; "..._unlabeled" rows repeat it and the others.
    return [...new Set([...list.filter((a) => !/_unlabeled$/.test(String(a.type))), ...list].map((a) => String(a.id)))].slice(0, 20);
  };
  const props = {};
  for (const [k, v] of Object.entries(isObj(raw.properties) ? raw.properties : {})) if (v !== null && v !== undefined && v !== "") props[k] = typeof v === "string" ? v.slice(0, 20000) : v;
  return { object, id: String(raw.id), props, ...(object === "contacts" ? { companies: ids("companies") } : {}), ...(object === "deals" ? { contacts: ids("contacts") } : {}) };
}

const isoOf = (v) => (/^\d{11,14}$/.test(text(v)) ? new Date(Number(v)).toISOString() : text(v));
/** A property's value as a person reads it: option labels for choices, ISO dates. */
function valueOf(f, raw) {
  if (f.type === "date" || f.type === "datetime") return isoOf(raw);
  if (f.labels) return text(raw).split(";").map((v) => f.labels[v.trim()] ?? v.trim()).filter(Boolean).join(";");
  return text(raw);
}

/** HubSpot's "america_slash_new_york" -> "America/New_York", or null when that is no time zone. */
export function timeZoneOf(v) {
  const zone = text(v).replace(/_slash_/g, "/").replace(/(^|[/_-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

const STATUS = { subscriber: "lead", lead: "lead", marketingqualifiedlead: "prospect", salesqualifiedlead: "prospect", opportunity: "prospect", prospect: "prospect", customer: "customer", evangelist: "customer", churned: "churned", unqualified: "unqualified" };

/** The mapped values of one object: { fields, custom_fields, warnings }. */
function mapped(fieldsOf, props) {
  const fields = {};
  const custom = {};
  const warnings = [];
  for (const f of fieldsOf) {
    const raw = props[f.prop];
    if (text(raw) === "") continue;
    if (f.to === "status") {
      const s = STATUS[text(raw).toLowerCase()];
      if (s) fields.status = s;
      continue;
    }
    if (f.to === "timezone") {
      const zone = timeZoneOf(raw);
      if (zone) fields.timezone = zone;
      continue;
    }
    const v = valueOf(f, raw);
    if (!f.cf) {
      fields[f.to] = f.labels ? v.split(";").join(", ") : v;
      continue;
    }
    const r = coerceCustomFieldValue(f.cf, v);
    if (r.error) warnings.push(String(r.error).slice(0, 300));
    else if (!r.empty) custom[f.cf.id] = r.value;
  }
  return { fields, custom, warnings };
}

/** Is this HubSpot contact opted out of email there? -> "unsubscribe" | "hard_bounce" | null */
export function emailOptOut(props) {
  if (Object.entries(props).some(([k, v]) => /^hs_email_optout(_\w+)?$/.test(k) && yes(v))) return "unsubscribe";
  if (text(props.hs_email_hard_bounce_reason_enum) || yes(props.hs_email_quarantined) || yes(props.hs_email_bad_address)) return "hard_bounce";
  return null;
}

/** -> { row } for importContacts, or { problem } (why it can't be imported). */
export function contactRow(item, config, { line, location = null }) {
  const { fields, custom, warnings } = mapped(config.fields.contacts, item.props);
  const row = { ...fields, _row: line, _warnings: warnings };
  if (row.full_name) {
    const [first, ...rest] = row.full_name.split(/\s+/);
    if (!row.first_name && !row.last_name) Object.assign(row, { first_name: first, ...(rest.length ? { last_name: rest.join(" ") } : {}) });
    delete row.full_name;
  }
  if (Object.keys(custom).length) row.custom_fields = custom;
  if (row.email) {
    row.email = importEmailKey(row.email);
    if (!isValidEmail(row.email)) {
      warnings.push(`Invalid email address "${row.email.slice(0, 80)}"`);
      delete row.email;
    }
  }
  if (row.phone) row.phone = normalizePhoneWithDefault(row.phone, location?.dialCode || subAccountDialCode(location, "1")) || row.phone.slice(0, 40);
  if (row.date_of_birth) row.date_of_birth = row.date_of_birth.slice(0, 10);
  if (row.created_date && Number.isNaN(Date.parse(row.created_date))) delete row.created_date;
  const tags = uniqueTags([...(config.tags || []), ...text(row.tags).split(/[;,]/)]);
  if (tags.length) row.tags = tags;
  else delete row.tags;
  if (config.list_key) row.import_lists = [config.list_key];
  const optOut = emailOptOut(item.props);
  if (optOut) row["dnd_settings.email"] = true;
  const label = [row.first_name, row.last_name].filter(Boolean).join(" ") || row.email || row.phone || "";
  if (!label) return { problem: { row: line, label: text(fields.company), reason: "Empty row: no name, email or phone", outcome: "failed" } };
  return { row, optOut };
}

export function companyRow(item, config, { line }) {
  const { fields, custom } = mapped(config.fields.companies, item.props);
  if (!fields.website && item.props.domain) fields.website = text(item.props.domain);
  if (!fields.name) return { problem: { row: line, label: text(item.props.domain), reason: "Empty row: no company name", outcome: "failed" } };
  return { row: { ...fields, ...(Object.keys(custom).length ? { custom_fields: custom } : {}), _row: line } };
}

/** won / lost / open of a HubSpot deal stage. */
export function stageStatus(stage) {
  const closed = yes(stage?.metadata?.isClosed);
  const p = Number(stage?.metadata?.probability);
  if (p === 1) return "won";
  return closed || (stage?.metadata?.probability !== undefined && p === 0) ? "lost" : "open";
}

/** -> { row: { _row, title, patch } } for the opportunity import, or { problem } */
export function dealRow(item, config, { line }) {
  const { fields, custom, warnings } = mapped(config.fields.deals, item.props);
  const label = fields.title || "";
  const stage = config.stages[`${item.props.pipeline || ""}:${item.props.dealstage || ""}`];
  if (!stage) return { problem: { row: line, label, reason: "Its HubSpot stage is not mapped to a stage", outcome: "skipped" } };
  const value = Number(fields.value);
  const patch = {
    title: label || "HubSpot deal", pipeline_id: config.pipeline_id, stage_id: stage.stage_id, status: stage.status,
    ...(fields.value && Number.isFinite(value) ? { value } : {}), ...(/^[A-Za-z]{3}$/.test(fields.currency || "") ? { currency: fields.currency.toUpperCase() } : {}),
    ...(fields.close_date && !Number.isNaN(Date.parse(fields.close_date)) ? { close_date: fields.close_date.slice(0, 10) } : {}),
    source: fields.source || "HubSpot", ...(config.tags?.length ? { tags: config.tags } : {}), ...(Object.keys(custom).length ? { custom_fields: custom } : {}),
  };
  return { row: { _row: line, title: patch.title, patch, warnings } };
}
