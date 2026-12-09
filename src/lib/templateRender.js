/**
 * Shared Merge Tags and Renderer for Email & SMS Templates.
 * Client-side mirror of functions/src/lib/templateRender.js (same tags, same semantics):
 *   contact (standard + custom fields by id or key), {{custom_values.*}}, {{location.*}}, {{user.*}},
 *   {{trigger_link.*}}, {{right_now.*}}, and the workflow-only {{opportunity.*}}, {{appointment.*}}, {{trigger.*}}, {{ai.output}}.
 * Unknown tags render empty, like the server. Known tags whose data this browser does not have (custom values,
 * trigger links, the sub-account's address, ...) are KEPT, so the server fills them in when the message is sent.
 */
import { lt } from "./libText.js";

/** "contact.first_name" / "trigger.answers.<question key>" -> "contact_first_name" / "trigger_answers" (a dictionary key). */
export const tagKey = (tag) => String(tag || "").replace(/<[^>]*>/g, "").replace(/\./g, "_").replace(/[^a-z0-9_]/gi, "").replace(/^_+|_+$/g, "");

export const MERGE_TAGS = [
  // Contact tags (GoHighLevel format)
  { tag: "contact.name", en: "Contact Full Name" },
  { tag: "contact.first_name", en: "Contact First Name" },
  { tag: "contact.last_name", en: "Contact Last Name" },
  { tag: "contact.email", en: "Contact Email" },
  { tag: "contact.phone", en: "Contact Phone" },
  { tag: "contact.company_name", en: "Contact Company Name" },
  { tag: "contact.address", en: "Contact Address" },
  { tag: "contact.city", en: "Contact City" },
  { tag: "contact.state", en: "Contact State" },
  { tag: "contact.postal_code", en: "Contact Postal Code" },

  // Shorthand tags
  { tag: "first_name", en: "First Name" },
  { tag: "last_name", en: "Last Name" },
  { tag: "full_name", en: "Full Name" },
  { tag: "name", en: "Name" },
  { tag: "email", en: "Email" },
  { tag: "phone", en: "Phone" },
  { tag: "company", en: "Company" },
  { tag: "company_name", en: "Company Name" },
  { tag: "job_title", en: "Job Title" },

  // User / Agent tags (the contact's assigned user)
  { tag: "user.name", en: "User Name" },
  { tag: "user.first_name", en: "User First Name" },
  { tag: "user.last_name", en: "User Last Name" },
  { tag: "user.email", en: "User Email" },
  { tag: "user.phone", en: "User Phone" },

  // Location / Business tags
  { tag: "location.name", en: "Location Name" },
  { tag: "location.email", en: "Location Email" },
  { tag: "location.phone", en: "Location Phone" },
  { tag: "location.address", en: "Location Address" },
  { tag: "location.full_address", en: "Location Full Address" },
  { tag: "location.website", en: "Location Website" },

  // Date & Time tags
  { tag: "right_now.date", en: "Current Date" },
  { tag: "right_now.time", en: "Current Time" },
  { tag: "right_now.year", en: "Current Year" },
  { tag: "right_now.day_of_week", en: "Current Day of Week" },
  { tag: "right_now.month_name", en: "Current Month" },
  { tag: "right_now.day", en: "Current Day" },

  // The contact's business (Conversations › Business)
  { tag: "company.name", en: "Company Name" },
  { tag: "company.phone", en: "Company Phone" },
  { tag: "company.email", en: "Company Email" },
  { tag: "company.website", en: "Company Website" },
  { tag: "company.address", en: "Company Address" },
  { tag: "company.city", en: "Company City" },
  { tag: "company.state", en: "Company State" },
  { tag: "company.postal_code", en: "Company Postal Code" },
  { tag: "company.country", en: "Company Country" },
  { tag: "company.industry", en: "Company Industry" },

  // Filled by the server when a person replies in Conversations: the contact's last message to you
  { tag: "message.body", en: "Message Body" },
  { tag: "message.subject", en: "Message Subject" },
  { tag: "message.channel", en: "Message Channel" },

  // The client portal of this sub-account
  { tag: "client_portal.link", en: "Client Portal Link" },
  { tag: "client_portal.email", en: "Client Portal Login Email" },
  // Workflows started by an opportunity (or that created/updated one) fill these in on the server.
  { tag: "opportunity.name", en: "Opportunity Name" },
  { tag: "opportunity.value", en: "Opportunity Value" },
  { tag: "opportunity.stage", en: "Opportunity Stage" },
  { tag: "opportunity.pipeline", en: "Opportunity Pipeline" },
  { tag: "opportunity.status", en: "Opportunity Status" },
  { tag: "opportunity.owner", en: "Opportunity Owner" },
  { tag: "opportunity.source", en: "Opportunity Source" },
  { tag: "opportunity.lost_reason", en: "Opportunity Lost Reason" },
  // Workflows only: the appointment that started the workflow (else the contact's next one), in the account's time zone.
  { tag: "appointment.title", en: "Appointment Title" },
  { tag: "appointment.start_time", en: "Appointment Date & Time" },
  { tag: "appointment.start_date", en: "Appointment Date" },
  { tag: "appointment.only_start_time", en: "Appointment Time" },
  { tag: "appointment.calendar_name", en: "Appointment Calendar" },
  { tag: "appointment.location", en: "Appointment Location" },
  { tag: "appointment.meeting_link", en: "Appointment Meeting Link" },
  { tag: "appointment.status", en: "Appointment Status" },
  // Workflows only: the text the last AI step wrote.
  { tag: "ai.output", en: "AI Step Output" },
];

/**
 * Workflow trigger data ({{trigger.<path>}}): values of the event that started the workflow. Shown as examples in the
 * workflow builder's tag picker (the path depends on the form / webhook).
 */
export const TRIGGER_DATA_TAGS = [
  { tag: "trigger.answers.<question key>", en: "Form answer (Form submitted trigger)" },
  { tag: "trigger.body.<key>", en: "Posted value (Inbound webhook trigger)" },
  { tag: "trigger.tag", en: "Tag that was added (Tag added trigger)" },
  { tag: "trigger.channel", en: "Reply channel (Customer replied trigger)" },
];
// `en` is the English name (mergeFieldCatalog.js shortens it); `label` is the name in the person's language.
for (const [list, section] of [[MERGE_TAGS, "tags"], [TRIGGER_DATA_TAGS, "trigger_tags"]]) {
  for (const t of list) Object.defineProperty(t, "label", { enumerable: true, get: () => lt(`templateRender.${section}.${tagKey(t.tag)}`, {}, t.en) });
}

// "-" is allowed so custom field ids / keys like "abc-123" match (same as the server).
// An optional fallback after "|" ({{contact.first_name|there}}) is used when the value is empty (group 2).
export const TAG_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]+)\s*(?:\|([^{}|\r\n]{0,200}))?\}\}/g;

/** Filled in by a later step on the server (unsubscribe link, review link): always left as they are. */
export const PASSTHROUGH_TAGS = new Set(["unsubscribe_link", "review_link"]);

const STANDARD_CONTACT_KEYS = new Set([
  "name", "full_name", "first_name", "last_name", "email", "phone", "company", "company_name", "job_title",
  "address", "city", "state", "postal_code", "country", "id",
]);
const CONTEXT_KEYS = ["contact", "user", "location", "subAccount", "customValues", "custom_values", "customFieldKeys", "extra", "opportunity", "appointment", "trigger", "ai"];

/** Marker: a known tag whose data this browser does not have - kept for the server. */
const KEEP = Symbol("keep");

export function slugKey(v) {
  return String(v || "").trim().toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
}

function toText(v) {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.filter((x) => x !== undefined && x !== null && typeof x !== "object").map(String).join(", ");
  if (typeof v === "object") return "";
  return String(v);
}

function normalize(context) {
  const isCtx = context && typeof context === "object" && CONTEXT_KEYS.some((k) => context[k] !== undefined);
  if (!isCtx) return { contact: context || {}, user: null, location: null, customValues: null, customFieldKeys: null, extra: {}, opportunity: null, appointment: null, trigger: null, ai: null };
  const extra = {};
  for (const [k, v] of Object.entries(context.extra || {})) extra[String(k).toLowerCase()] = v;
  return {
    contact: context.contact || null,
    user: context.user || null,
    location: context.location || context.subAccount || null,
    customValues: context.customValues || context.custom_values || null,
    customFieldKeys: context.customFieldKeys || null,
    extra,
    opportunity: context.opportunity && typeof context.opportunity === "object" ? context.opportunity : null,
    appointment: context.appointment && typeof context.appointment === "object" ? context.appointment : null,
    trigger: context.trigger && typeof context.trigger === "object" ? context.trigger : null,
    ai: context.ai && typeof context.ai === "object" ? context.ai : null,
  };
}

/** {{trigger.<path>}} in a preview that has the trigger data (exact key, else case-insensitive; numeric parts index arrays). */
function triggerPath(trigger, path) {
  let cur = trigger;
  for (const part of String(path || "").split(".").filter(Boolean)) {
    if (cur === null || cur === undefined || typeof cur !== "object") return "";
    if (Array.isArray(cur)) { cur = /^\d+$/.test(part) ? cur[Number(part)] : undefined; continue; }
    if (Object.prototype.hasOwnProperty.call(cur, part)) { cur = cur[part]; continue; }
    const hit = Object.keys(cur).find((k) => k.toLowerCase() === part.toLowerCase());
    cur = hit === undefined ? undefined : cur[hit];
  }
  return toText(cur);
}

/** The value when this browser has it, else KEEP (the server resolves it, or renders it empty). */
const have = (v) => (v === undefined || v === null || v === "" ? KEEP : toText(v));

function customFieldValue(contact, id) {
  const cf = contact?.custom_fields || contact?.customFields;
  if (!cf) return KEEP;
  if (cf[id] !== undefined) return toText(cf[id]);
  const hit = Object.keys(cf).find((k) => k.toLowerCase() === String(id).toLowerCase());
  return hit !== undefined ? toText(cf[hit]) : KEEP;
}

function fullAddress(loc) {
  const cityLine = [loc.city, [loc.state, loc.postal_code].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [loc.address, cityLine, loc.country].filter(Boolean).join(", ");
}

/** {{company.<field>}}: the contact's business (server/src/workflows/vendor/templateRender.cjs companyValue). */
function companyValue(c, field) {
  switch (field) {
    case "name": return toText(c.company || c.company_name || c.business_name);
    case "phone": return toText(c.business_phone);
    case "email": return toText(c.business_email);
    case "website": return toText(c.website);
    case "address": return toText(c.address);
    case "city": return toText(c.city);
    case "state": return toText(c.state);
    case "postal_code": return toText(c.postal_code);
    case "country": return toText(c.country);
    case "industry": return toText(c.industry);
    default: return null;
  }
}

/** A string, KEEP (known tag, data only on the server) or null (unknown tag). */
function resolve(context, tag) {
  const raw = String(tag || "").trim();
  const key = raw.toLowerCase();
  const { contact, user, location, customValues, customFieldKeys, extra, opportunity, appointment, trigger, ai } = normalize(context);
  const c = contact || {};

  if (Object.prototype.hasOwnProperty.call(extra, key)) return toText(extra[key]);
  // Workflow-only data: filled in on the server when the workflow sends (kept in previews that don't have it).
  if (key.startsWith("appointment.")) {
    if (!appointment) return KEEP;
    const sub = key.slice("appointment.".length);
    if (sub === "title") return have(appointment.title);
    if (sub === "status") return have(String(appointment.status || "").replace(/_/g, " "));
    if (sub === "calendar_name" || sub === "calendar") return have(appointment.calendar_name || appointment.calendar_title);
    if (sub === "location") return have(appointment.meeting_url || appointment.location);
    if (sub === "meeting_link") return have(appointment.meeting_url || appointment.meeting_link);
    return KEEP; // dates / times: formatted on the server in the sub-account's time zone
  }
  if (key.startsWith("trigger.")) return trigger ? triggerPath(trigger, raw.slice("trigger.".length)) : KEEP;
  if (key === "ai.output") return ai && ai.output ? toText(ai.output) : KEEP;
  // Same names as the server (functions/src/lib/templateRender.js). Without an opportunity here the server fills it in.
  if (key.startsWith("opportunity.")) {
    if (!opportunity) return KEEP;
    const o = opportunity;
    switch (key.slice("opportunity.".length)) {
      case "id": return have(o.id);
      case "name": case "title": case "opportunity_name": return have(o.title || o.name);
      case "value": case "monetary_value": case "lead_value": return o.value === undefined || o.value === null || o.value === "" ? KEEP : toText(Number(o.value) || 0);
      case "currency": return have(o.currency);
      case "stage": case "stage_name": case "pipeline_stage": return have(o.stage);
      case "pipeline": case "pipeline_name": return have(o.pipeline_name);
      case "status": return have(o.status);
      case "owner": case "owner_name": case "assigned_to": return have(o.owner_name);
      case "source": return have(o.source);
      case "lost_reason": return have(o.lost_reason);
      case "close_date": return have(o.close_date);
      default: return KEEP;
    }
  }
  // The personalised, tracked URL is built by the server when the message is sent.
  if (key.startsWith("trigger_link.")) return KEEP;
  // The contact's business (Conversations › Business keeps it on the contact); same fields as the server.
  if (key.startsWith("company.")) return contact ? companyValue(c, key.slice("company.".length)) : KEEP;
  // The message being answered and the client portal link: the server fills them in when it sends.
  if (key.startsWith("message.") || key.startsWith("client_portal.")) return KEEP;
  if (key.startsWith("custom_values.")) {
    if (!customValues) return KEEP;
    const v = customValues[slugKey(key.slice("custom_values.".length))];
    return v === undefined ? "" : toText(v);
  }
  const cfMatch = /^(?:contact\.)?custom_fields\.(.+)$/i.exec(raw);
  if (cfMatch) return contact ? customFieldValue(contact, cfMatch[1]) : KEEP;

  const fullName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || c.full_name || "";
  const firstName = c.first_name || (c.name ? String(c.name).trim().split(/\s+/)[0] : "") || "";
  const lastName = c.last_name || (c.name ? String(c.name).trim().split(/\s+/).slice(1).join(" ") : "") || "";
  const contactVal = (v) => (contact ? toText(v) : KEEP);

  const u = user || {};
  const userFull = u.display_name || u.displayName || u.full_name || u.name || `${u.first_name || ""} ${u.last_name || ""}`.trim() || "";
  const loc = location || {};

  switch (key) {
    case "contact.id": return contactVal(c.id);
    case "contact.name": case "contact.full_name": case "name": case "full_name": return contactVal(fullName);
    case "contact.first_name": case "first_name": return contactVal(firstName);
    case "contact.last_name": case "last_name": return contactVal(lastName);
    case "contact.email": case "email": return contactVal(c.email);
    case "contact.phone": case "phone": return contactVal(c.phone);
    case "contact.company_name": case "contact.company": case "company": case "company_name": return contactVal(c.company || c.company_name);
    case "contact.job_title": case "job_title": return contactVal(c.job_title);
    case "contact.address": case "address": return contactVal(c.address);
    case "contact.city": case "city": return contactVal(c.city);
    case "contact.state": case "state": return contactVal(c.state);
    case "contact.postal_code": case "postal_code": return contactVal(c.postal_code);
    case "contact.country": case "country": return contactVal(c.country);

    case "user.name": case "user.full_name": return have(userFull || (u.email ? String(u.email).split("@")[0] : ""));
    case "user.first_name": return have(u.first_name || userFull.split(" ")[0]);
    case "user.last_name": return have(u.last_name || userFull.split(" ").slice(1).join(" "));
    case "user.email": return have(u.email);
    case "user.phone": return have(u.phone || u.phone_number);

    case "location.id": return have(loc.id);
    case "location.name": return have(loc.name || loc.friendly_business_name || loc.business_name);
    case "location.email": return have(loc.email);
    case "location.phone": return have(loc.phone);
    case "location.address": return have(loc.address);
    case "location.city": return have(loc.city);
    case "location.state": return have(loc.state);
    case "location.postal_code": return have(loc.postal_code);
    case "location.country": return have(loc.country);
    case "location.full_address": return have(fullAddress(loc));
    case "location.website": return have(loc.website);

    case "right_now.date": case "date": return new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    case "right_now.time": case "time": return new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    case "right_now.year": case "year": return String(new Date().getFullYear());
    case "right_now.day_of_week": return new Date().toLocaleDateString("en-US", { weekday: "long" });
    case "right_now.month_name": return new Date().toLocaleDateString("en-US", { month: "long" });
    case "right_now.day": return String(new Date().getDate());

    default: {
      if (key.startsWith("user.") || key.startsWith("location.") || key.startsWith("right_now.")) return null;
      const cleanKey = key.replace(/^contact\./, "");
      const rawClean = raw.replace(/^contact\./i, "");
      if (!STANDARD_CONTACT_KEYS.has(cleanKey) && customFieldKeys) {
        const id = customFieldKeys[slugKey(cleanKey)];
        if (id) return contact ? customFieldValue(contact, id) : KEEP;
      }
      if (c[cleanKey] !== undefined && c[cleanKey] !== null) return toText(c[cleanKey]);
      if (c[rawClean] !== undefined && c[rawClean] !== null) return toText(c[rawClean]);
      const cfs = c.custom_fields || {};
      if (cfs[cleanKey] !== undefined || cfs[rawClean] !== undefined) return toText(cfs[rawClean] ?? cfs[cleanKey]);
      // {{contact.<field_key>}} may be a custom field this browser has no key list for: the server resolves it.
      if (key.startsWith("contact.") && !customFieldKeys) return KEEP;
      return null;
    }
  }
}

/** Value of one tag: a string, or null when it is unknown or only the server can resolve it. */
export function mergeValue(context, tag) {
  if (!tag) return "";
  const v = resolve(context, tag);
  return v === KEEP ? null : v;
}

/**
 * Replace merge tags. Unknown tags render empty (as on the server); known tags without data here are kept for
 * the server. Options: escape(value) for HTML; keepUnknown to leave unknown tags visible (previews).
 */
// keepUnknown defaults to true in the browser: an unrecognised tag stays visible in previews and the server renders it
// empty when the message is actually sent.
export function renderTemplate(text, context, { escape = null, keepUnknown = true } = {}) {
  if (text === undefined || text === null || text === "") return "";
  return String(text).replace(TAG_PATTERN, (match, rawKey, fallback) => {
    if (PASSTHROUGH_TAGS.has(String(rawKey).toLowerCase())) return match;
    const value = resolve(context, rawKey);
    if (value === KEEP) return match;
    if (value === null && keepUnknown) return match;
    // {{key|fallback}}: the fallback when the value is empty or unknown; empty otherwise (never the raw tag)
    const out = value === null || value === "" ? (fallback === undefined ? "" : fallback.trim()) : value;
    return escape ? escape(out) : out;
  });
}
