/**
 * Merge-tag rendering for every outbound Email / SMS (workflows, campaigns, one-off email, memberships).
 *
 * Mirrors src/lib/templateRender.js on the client so a template previews in the browser the way it is sent.
 * Supported tags (GoHighLevel dot notation plus shorthand):
 *
 *   {{contact.first_name}} {{first_name}} ...      standard contact fields
 *   {{contact.<field_key>}}                        contact custom field by its key (CustomField.unique_key)
 *   {{custom_fields.<id>}} {{contact.custom_fields.<id>}}   contact custom field by id
 *   {{custom_values.<key>}}                        sub-account Custom Values (Settings -> Custom Values)
 *   {{location.name|email|phone|website|address|city|state|postal_code|country|full_address}}
 *   {{user.name|first_name|last_name|email|phone}} the contact's assigned user (else the sender)
 *   {{trigger_link.<key>}}                         personalised tracked Trigger Link URL
 *   {{opportunity.name|value|currency|stage|pipeline|status|owner|source|lost_reason|close_date|id}}
 *                                                  the workflow's opportunity (context.opportunity, workflows only)
 *   {{right_now.date|time|year}}                   in the sub-account's time zone
 *   {{appointment.title|start_time|start_date|only_start_time|end_time|day_of_week|calendar_name|location|meeting_link|status|timezone|id}}
 *                                                  the workflow's appointment, times in the sub-account's time zone
 *   {{trigger.<path>}}                             a value of the workflow's trigger data, e.g. {{trigger.answers.budget}}
 *                                                  (form answers) or {{trigger.body.order_id}} (inbound webhook)
 *   {{ai.output}}                                  the text the workflow's last AI step wrote
 *
 * A tag that cannot be resolved renders as an empty string - never as "{{...}}" in a sent message. Tags that a
 * later step fills in (PASSTHROUGH_TAGS, e.g. {{unsubscribe_link}} which tracking.instrumentEmail replaces) are kept.
 *
 * renderTemplate() is synchronous and pure. loadMergeContext() / loadAccountMergeData() fetch what a template
 * needs (sub-account, custom values, custom field keys, trigger links, assigned user) from Firestore.
 */

const { directFunctionUrl } = require("./functionUrl");

/** Personalised, tracked URL of a Trigger Link for one contact (served by the trackLink function). */
function triggerLinkUrl(linkKey, contactId) {
  return `${directFunctionUrl("trackLink")}/${encodeURIComponent(linkKey)}${contactId ? `?c=${encodeURIComponent(contactId)}` : ""}`;
}

const MERGE_TAGS = Object.freeze([
  { tag: "contact.name", label: "Contact Full Name" },
  { tag: "contact.first_name", label: "Contact First Name" },
  { tag: "contact.last_name", label: "Contact Last Name" },
  { tag: "contact.email", label: "Contact Email" },
  { tag: "contact.phone", label: "Contact Phone" },
  { tag: "contact.company_name", label: "Contact Company Name" },
  { tag: "contact.address", label: "Contact Address" },
  { tag: "contact.city", label: "Contact City" },
  { tag: "contact.state", label: "Contact State" },
  { tag: "contact.postal_code", label: "Contact Postal Code" },

  { tag: "first_name", label: "First Name" },
  { tag: "last_name", label: "Last Name" },
  { tag: "full_name", label: "Full Name" },
  { tag: "name", label: "Name" },
  { tag: "email", label: "Email" },
  { tag: "phone", label: "Phone" },
  { tag: "company", label: "Company" },
  { tag: "company_name", label: "Company Name" },
  { tag: "job_title", label: "Job Title" },

  { tag: "user.name", label: "User Name" },
  { tag: "user.first_name", label: "User First Name" },
  { tag: "user.last_name", label: "User Last Name" },
  { tag: "user.email", label: "User Email" },
  { tag: "user.phone", label: "User Phone" },

  { tag: "location.name", label: "Location Name" },
  { tag: "location.email", label: "Location Email" },
  { tag: "location.phone", label: "Location Phone" },
  { tag: "location.address", label: "Location Address" },
  { tag: "location.full_address", label: "Location Full Address" },
  { tag: "location.website", label: "Location Website" },

  { tag: "opportunity.name", label: "Opportunity Name" },
  { tag: "opportunity.value", label: "Opportunity Value" },
  { tag: "opportunity.stage", label: "Opportunity Stage" },
  { tag: "opportunity.pipeline", label: "Opportunity Pipeline" },
  { tag: "opportunity.status", label: "Opportunity Status" },
  { tag: "opportunity.owner", label: "Opportunity Owner" },
  { tag: "opportunity.source", label: "Opportunity Source" },
  { tag: "opportunity.lost_reason", label: "Opportunity Lost Reason" },

  { tag: "right_now.date", label: "Current Date" },
  { tag: "right_now.time", label: "Current Time" },
  { tag: "right_now.year", label: "Current Year" },

  { tag: "appointment.title", label: "Appointment Title" },
  { tag: "appointment.start_time", label: "Appointment Date & Time" },
  { tag: "appointment.start_date", label: "Appointment Date" },
  { tag: "appointment.only_start_time", label: "Appointment Time" },
  { tag: "appointment.calendar_name", label: "Appointment Calendar" },
  { tag: "appointment.location", label: "Appointment Location" },
  { tag: "appointment.meeting_link", label: "Appointment Meeting Link" },
  { tag: "appointment.status", label: "Appointment Status" },
  { tag: "ai.output", label: "AI Step Output" },
]);

// "-" is allowed so custom field ids / keys like "abc-123" match.
const TAG_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

/** Filled in by a later step (tracking.instrumentEmail, reputation review link), so they are left as they are. */
const PASSTHROUGH_TAGS = new Set(["unsubscribe_link", "review_link"]);

/** Keys of the contact the standard switch below already handles (anything else under contact.* may be a custom field). */
const STANDARD_CONTACT_KEYS = new Set([
  "name", "full_name", "first_name", "last_name", "email", "phone", "company", "company_name", "job_title",
  "address", "city", "state", "postal_code", "country", "id",
]);

// ("timezone" is deliberately not here: Contact docs have a timezone field of their own.)
const CONTEXT_KEYS = ["contact", "user", "location", "subAccount", "customValues", "custom_values", "customFieldKeys", "triggerLinks", "extra", "opportunity", "appointment", "trigger", "ai"];

/** "Favorite Color" -> "favorite_color" (same slug the Custom Fields / Custom Values settings pages show). */
function slugKey(v) {
  return String(v || "").trim().toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
}

/** Strip "{{" / "}}" and an optional prefix from a stored key ("{{contact.fav_color}}" -> "fav_color"). */
function keyFromTag(v, prefix) {
  const inner = String(v || "").trim().replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "").toLowerCase();
  return inner.startsWith(`${prefix}.`) ? slugKey(inner.slice(prefix.length + 1)) : slugKey(inner);
}

function isContext(v) {
  return Boolean(v && typeof v === "object" && CONTEXT_KEYS.some((k) => v[k] !== undefined));
}

function toText(v) {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.filter((x) => x !== undefined && x !== null && typeof x !== "object").map(String).join(", ");
  if (typeof v === "object") return "";
  return String(v);
}

function validTimeZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

function normalize(context) {
  if (!isContext(context)) return { contact: context || {}, user: {}, location: {}, customValues: {}, customFieldKeys: null, triggerLinks: null, extra: {}, timezone: null, opportunity: {}, appointment: null, trigger: null, ai: null };
  const location = context.location || context.subAccount || {};
  const tz = [context.timezone, location.timezone].find(validTimeZone) || null;
  const extra = {};
  for (const [k, v] of Object.entries(context.extra || {})) extra[String(k).toLowerCase()] = v;
  return {
    contact: context.contact || {},
    user: context.user || {},
    location,
    customValues: context.customValues || context.custom_values || {},
    customFieldKeys: context.customFieldKeys || null,
    triggerLinks: context.triggerLinks || null,
    extra,
    timezone: tz,
    opportunity: context.opportunity && typeof context.opportunity === "object" ? context.opportunity : {},
    appointment: context.appointment && typeof context.appointment === "object" ? context.appointment : null,
    trigger: context.trigger && typeof context.trigger === "object" ? context.trigger : null,
    ai: context.ai && typeof context.ai === "object" ? context.ai : null,
  };
}

/**
 * {{appointment.*}}: the appointment doc (runner.js adds `calendar_name`); dates and times in `timeZone` (the
 * sub-account's), else the appointment's own zone, else UTC. Returns null for an unknown key.
 */
function appointmentValue(appt, key, timeZone) {
  const tz = [timeZone, appt.timezone].find(validTimeZone) || "UTC";
  const at = (iso, opts) => {
    const d = new Date(iso || "");
    if (Number.isNaN(d.getTime())) return "";
    try { return d.toLocaleString("en-US", { timeZone: tz, ...opts }); } catch { return ""; }
  };
  const DATE = { weekday: "short", month: "short", day: "numeric", year: "numeric" };
  const TIME = { hour: "numeric", minute: "2-digit" };
  switch (key) {
    case "id": return toText(appt.id);
    case "title": case "name": return toText(appt.title);
    case "start_time": case "start_date_time": case "date_time": return at(appt.start_time, { ...DATE, ...TIME, timeZoneName: "short" });
    case "start_date": case "only_start_date": case "date": return at(appt.start_time, DATE);
    case "only_start_time": case "time": return at(appt.start_time, TIME);
    case "end_time": return at(appt.end_time, { ...DATE, ...TIME, timeZoneName: "short" });
    case "only_end_time": return at(appt.end_time, TIME);
    case "day_of_week": return at(appt.start_time, { weekday: "long" });
    case "month_name": return at(appt.start_time, { month: "long" });
    case "timezone": return tz;
    case "calendar": case "calendar_name": return toText(appt.calendar_name || appt.calendar_title);
    case "location": case "meeting_location": return toText(appt.meeting_url || appt.location);
    case "meeting_link": case "meeting_url": case "join_link": return toText(appt.meeting_url || appt.meeting_link || (/^https?:\/\//i.test(String(appt.location || "")) ? appt.location : ""));
    case "status": return toText(appt.status || "scheduled").replace(/_/g, " ");
    case "notes": case "description": return toText(appt.description);
    default: return null;
  }
}

/**
 * {{trigger.<path>}}: a value of the trigger data (form answers, webhook body, ...). Each path part is matched exactly,
 * else case-insensitively; numeric parts index arrays. Objects render empty. Unknown paths render empty (not null),
 * because a form question that was left blank is simply missing.
 */
function triggerValue(trigger, rawPath) {
  let cur = trigger;
  for (const part of String(rawPath || "").split(".").filter(Boolean)) {
    if (cur === null || cur === undefined || typeof cur !== "object") return "";
    if (Array.isArray(cur)) { cur = /^\d+$/.test(part) ? cur[Number(part)] : undefined; continue; }
    if (Object.prototype.hasOwnProperty.call(cur, part)) { cur = cur[part]; continue; }
    const hit = Object.keys(cur).find((k) => k.toLowerCase() === part.toLowerCase());
    cur = hit === undefined ? undefined : cur[hit];
  }
  return toText(cur);
}

/**
 * {{opportunity.*}}. The opportunity is a Deal doc; runner.js adds `pipeline_name`. Returns null for an unknown key.
 * The value is the plain number ("1500"), so it also works as Math & formatter input.
 */
function opportunityValue(opp, key) {
  switch (key) {
    case "id": return toText(opp.id);
    case "name": case "title": case "opportunity_name": return toText(opp.title || opp.name);
    case "value": case "monetary_value": case "lead_value":
      return opp.value === undefined || opp.value === null || opp.value === "" ? "" : toText(Number(opp.value) || 0);
    case "currency": return toText(opp.currency);
    case "stage": case "stage_name": case "pipeline_stage": return toText(opp.stage);
    case "pipeline": case "pipeline_name": return toText(opp.pipeline_name);
    case "status": return toText(opp.status || (opp.id ? "open" : ""));
    case "owner": case "owner_name": case "assigned_to": return toText(opp.owner_name);
    case "source": return toText(opp.source);
    case "lost_reason": return toText(opp.lost_reason);
    case "close_date": return toText(opp.close_date);
    default: {
      const cf = /^custom_fields\.(.+)$/.exec(key);
      if (cf) return customFieldValue(opp, cf[1]);
      return null;
    }
  }
}

function customFieldValue(contact, id) {
  const cf = contact?.custom_fields || contact?.customFields || {};
  if (cf[id] !== undefined) return toText(cf[id]);
  const lower = String(id).toLowerCase();
  const hit = Object.keys(cf).find((k) => k.toLowerCase() === lower);
  return hit !== undefined ? toText(cf[hit]) : "";
}

function fullAddress(loc) {
  const cityLine = [loc.city, [loc.state, loc.postal_code].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [loc.address, cityLine, loc.country].filter(Boolean).join(", ");
}

/**
 * Value of one tag, or null when the tag is unknown. `context` is either a contact doc or
 * { contact, user, location, customValues, customFieldKeys, triggerLinks, extra, timezone }.
 */
function mergeValue(context, rawTag) {
  if (!rawTag) return "";
  const raw = String(rawTag).trim();
  const key = raw.toLowerCase();
  const { contact, user, location, customValues, customFieldKeys, triggerLinks, extra, timezone, opportunity, appointment, trigger, ai } = normalize(context);

  if (Object.prototype.hasOwnProperty.call(extra, key)) return toText(extra[key]);

  if (key.startsWith("opportunity.")) return opportunityValue(opportunity, key.slice("opportunity.".length));
  if (key.startsWith("appointment.")) return appointment ? appointmentValue(appointment, key.slice("appointment.".length), timezone) : "";
  if (key.startsWith("trigger.")) return trigger ? triggerValue(trigger, raw.slice("trigger.".length)) : "";
  if (key === "ai.output") return toText(ai?.output);

  // {{trigger_link.<key>}} -> tracked URL for this contact (empty when the link does not exist in this sub-account)
  if (key.startsWith("trigger_link.")) {
    const linkKey = key.slice("trigger_link.".length);
    if (!linkKey) return "";
    if (triggerLinks && !(triggerLinks.has ? triggerLinks.has(linkKey) : triggerLinks[linkKey])) return "";
    return triggerLinkUrl(linkKey, contact.id);
  }

  // {{custom_values.<key>}}
  if (key.startsWith("custom_values.")) {
    const k = slugKey(key.slice("custom_values.".length));
    return customValues[k] !== undefined ? toText(customValues[k]) : "";
  }

  // {{custom_fields.<id>}} / {{contact.custom_fields.<id>}} (ids are case sensitive)
  const cfMatch = /^(?:contact\.)?custom_fields\.(.+)$/i.exec(raw);
  if (cfMatch) return customFieldValue(contact, cfMatch[1]);

  const fullName =
    `${contact.first_name || ""} ${contact.last_name || ""}`.trim() ||
    contact.name ||
    contact.full_name ||
    "";
  const firstName = contact.first_name || (contact.name ? String(contact.name).trim().split(/\s+/)[0] : "") || "";
  const lastName = contact.last_name || (contact.name ? String(contact.name).trim().split(/\s+/).slice(1).join(" ") : "") || "";

  const userFull =
    user.display_name || user.displayName || user.full_name || user.name ||
    `${user.first_name || ""} ${user.last_name || ""}`.trim() || "";

  const now = new Date();
  const tzOpt = timezone ? { timeZone: timezone } : {};

  switch (key) {
    case "contact.id":
      return toText(contact.id);
    case "contact.name":
    case "contact.full_name":
    case "name":
    case "full_name":
      return fullName;
    case "contact.first_name":
    case "first_name":
      return firstName;
    case "contact.last_name":
    case "last_name":
      return lastName;
    case "contact.email":
    case "email":
      return toText(contact.email);
    case "contact.phone":
    case "phone":
      return toText(contact.phone);
    case "contact.company_name":
    case "contact.company":
    case "company":
    case "company_name":
      return toText(contact.company || contact.company_name);
    case "contact.job_title":
    case "job_title":
      return toText(contact.job_title);
    case "contact.address":
    case "address":
      return toText(contact.address);
    case "contact.city":
    case "city":
      return toText(contact.city);
    case "contact.state":
    case "state":
      return toText(contact.state);
    case "contact.postal_code":
    case "postal_code":
      return toText(contact.postal_code);
    case "contact.country":
    case "country":
      return toText(contact.country);

    case "user.name":
    case "user.full_name":
      return userFull || (user.email ? String(user.email).split("@")[0] : "");
    case "user.first_name":
      return toText(user.first_name) || userFull.split(" ")[0] || "";
    case "user.last_name":
      return toText(user.last_name) || userFull.split(" ").slice(1).join(" ");
    case "user.email":
      return toText(user.email);
    case "user.phone":
      return toText(user.phone || user.phone_number);

    case "location.id":
      return toText(location.id);
    case "location.name":
      return toText(location.name || location.friendly_business_name || location.business_name);
    case "location.email":
      return toText(location.email);
    case "location.phone":
      return toText(location.phone);
    case "location.address":
      return toText(location.address);
    case "location.city":
      return toText(location.city);
    case "location.state":
      return toText(location.state);
    case "location.postal_code":
      return toText(location.postal_code);
    case "location.country":
      return toText(location.country);
    case "location.full_address":
      return fullAddress(location);
    case "location.website":
      return toText(location.website);

    case "right_now.date":
    case "date":
      return now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", ...tzOpt });
    case "right_now.time":
    case "time":
      return now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...tzOpt });
    case "right_now.year":
    case "year":
      return now.toLocaleDateString("en-US", { year: "numeric", ...tzOpt });

    default: {
      if (key.startsWith("user.") || key.startsWith("location.") || key.startsWith("right_now.")) return null;
      const cleanKey = key.replace(/^contact\./, "");
      // contact custom field by key: {{contact.favorite_color}}
      if (!STANDARD_CONTACT_KEYS.has(cleanKey) && customFieldKeys) {
        const id = customFieldKeys[slugKey(cleanKey)];
        if (id) return customFieldValue(contact, id);
      }
      if (contact[cleanKey] !== undefined && contact[cleanKey] !== null) return toText(contact[cleanKey]);
      const rawClean = raw.replace(/^contact\./i, "");
      if (contact[rawClean] !== undefined && contact[rawClean] !== null) return toText(contact[rawClean]);
      // custom fields saved under their key instead of their id (imports, public API)
      const cf = contact.custom_fields || {};
      if (cf[cleanKey] !== undefined || cf[rawClean] !== undefined) return toText(cf[rawClean] ?? cf[cleanKey]);
      return null;
    }
  }
}

/**
 * Replace every merge tag in `text`. Unknown tags become "" (except PASSTHROUGH_TAGS).
 * Options: escape(value) -> string, applied to every substituted value (HTML emails);
 *          keepUnknown: leave unknown tags as they are (previews only).
 */
function renderTemplate(text, context, { escape = null, keepUnknown = false } = {}) {
  if (text === undefined || text === null || text === "") return "";
  return String(text).replace(TAG_PATTERN, (match, rawKey) => {
    if (PASSTHROUGH_TAGS.has(String(rawKey).toLowerCase())) return match;
    const value = mergeValue(context, rawKey);
    if (value === null) return keepUnknown ? match : "";
    return escape ? escape(value) : value;
  });
}

/** Which data sources the given texts reference (null / undefined texts = everything). */
function mergeNeeds(texts) {
  if (texts === undefined || texts === null) return { location: true, customValues: true, customFields: true, triggerLinks: true, user: true };
  const list = Array.isArray(texts) ? texts : [texts];
  const need = { location: false, customValues: false, customFields: false, triggerLinks: false, user: false };
  for (const t of list) {
    const s = String(t ?? "");
    if (!s.includes("{{")) continue;
    for (const m of s.matchAll(TAG_PATTERN)) {
      const k = m[1].toLowerCase();
      if (k.startsWith("location.") || k.startsWith("right_now.") || ["date", "time", "year"].includes(k)) need.location = true;
      else if (k.startsWith("custom_values.")) need.customValues = true;
      else if (k.startsWith("trigger_link.")) need.triggerLinks = true;
      else if (k.startsWith("user.")) need.user = true;
      else if (k.startsWith("contact.") && !k.startsWith("contact.custom_fields.") && !STANDARD_CONTACT_KEYS.has(k.slice(8))) need.customFields = true;
    }
  }
  return need;
}

async function queryBySubAccount(db, coll, subAccountId) {
  try {
    const snap = await db.collection(coll).where("sub_account_id", "==", subAccountId).get();
    return (snap.docs || []).map((d) => ({ id: d.id, ...(d.data() || {}) }));
  } catch (err) {
    console.warn(`[templateRender] could not load ${coll} for ${subAccountId}:`, err?.message);
    return [];
  }
}

/**
 * Sub-account level merge data. Pass the same `cache` object for many recipients (a campaign) or many
 * steps (a workflow run): each source is fetched at most once, and only when a template needs it.
 */
async function loadAccountMergeData(subAccountId, { subAccount = null, texts = null, cache = null, db = null } = {}) {
  const out = cache || {};
  if (!subAccountId) return out;
  const database = db || require("./admin").db;
  const need = mergeNeeds(texts);
  out.subAccountId = subAccountId;
  if (subAccount && !out.location) out.location = { id: subAccountId, ...subAccount };
  if (need.location && !out.location) {
    try {
      const snap = await database.collection("SubAccount").doc(subAccountId).get();
      out.location = snap.exists ? { id: subAccountId, ...snap.data() } : { id: subAccountId };
    } catch (err) {
      console.warn("[templateRender] could not load the sub-account:", err?.message);
      out.location = { id: subAccountId };
    }
  }
  if (need.customValues && !out.customValues) {
    const map = {};
    for (const v of await queryBySubAccount(database, "CustomValue", subAccountId)) {
      const value = v.value ?? "";
      if (v.unique_key) map[keyFromTag(v.unique_key, "custom_values")] = value;
      if (v.key) map[slugKey(v.key)] = map[slugKey(v.key)] ?? value;
      if (v.name) map[slugKey(v.name)] = map[slugKey(v.name)] ?? value;
    }
    out.customValues = map;
  }
  if (need.customFields && !out.customFieldKeys) {
    const map = {};
    for (const f of await queryBySubAccount(database, "CustomField", subAccountId)) {
      if (f.object_type && String(f.object_type).toLowerCase() !== "contact") continue;
      if (f.unique_key) map[keyFromTag(f.unique_key, "contact")] = f.id;
      if (f.field_key) map[keyFromTag(f.field_key, "contact")] = map[keyFromTag(f.field_key, "contact")] || f.id;
      const nm = f.field_name || f.name;
      if (nm) map[slugKey(nm)] = map[slugKey(nm)] || f.id;
    }
    out.customFieldKeys = map;
  }
  if (need.triggerLinks && !out.triggerLinks) {
    out.triggerLinks = new Set((await queryBySubAccount(database, "TriggerLink", subAccountId)).map((l) => String(l.key || "").toLowerCase()).filter(Boolean));
  }
  return out;
}

/**
 * The contact's assigned user ({{user.*}}). Contact.assigned_to holds a uid, an email or (Contacts page) the
 * member's display name. Only active users who belong to the sub-account are returned.
 */
async function resolveAssignedUser(contact, subAccountId, { cache = null, db = null } = {}) {
  const value = String(contact?.assigned_to || "").trim();
  if (!value || !subAccountId) return null;
  if (cache && cache.has(value)) return cache.get(value);
  const database = db || require("./admin").db;
  let user = null;
  try {
    if (value.includes("@")) {
      const snap = await database.collection("Users").where("email", "==", value.toLowerCase()).get();
      const d = (snap.docs || [])[0];
      if (d) user = { id: d.id, ...d.data() };
    } else {
      const snap = await database.collection("Users").doc(value).get();
      if (snap.exists) user = { id: snap.id, ...snap.data() };
      if (!user) {
        const team = await database.collection("Users").where("assigned_subaccounts", "array-contains", subAccountId).get();
        const want = value.toLowerCase();
        const d = (team.docs || []).find((x) => {
          const u = x.data() || {};
          return [u.full_name, u.name, u.display_name].some((n) => String(n || "").trim().toLowerCase() === want);
        });
        if (d) user = { id: d.id, ...d.data() };
      }
    }
  } catch (err) {
    console.warn("[templateRender] could not resolve the assigned user:", err?.message);
  }
  if (user && (user.status || "active") !== "active") user = null;
  if (cache) cache.set(value, user);
  return user;
}

/**
 * Everything renderTemplate needs for one recipient.
 *   subAccountId / subAccount  the sending sub-account ({{location.*}}, custom values, ...)
 *   contact                    the recipient
 *   user                       force {{user.*}} (otherwise: the contact's assigned user, else fallbackUser)
 *   fallbackUser               e.g. the person sending the email
 *   texts                      the subject / body being rendered (only what they reference is loaded)
 *   account                    a shared cache from loadAccountMergeData (campaigns / workflow runs)
 *   userCache                  Map shared across recipients for assigned-user lookups
 *   extra                      additional tags, e.g. { "membership.login_link": url }
 *   opportunity                the workflow's opportunity (Deal doc + pipeline_name) for {{opportunity.*}}
 *   appointment / trigger / ai the workflow's appointment, trigger data and AI output ({{appointment.*}}, {{trigger.*}}, {{ai.output}})
 */
async function loadMergeContext({ subAccountId = null, subAccount = null, contact = null, user = undefined, fallbackUser = null, texts = null, account = null, userCache = null, extra = null, opportunity = null, appointment = null, trigger = null, ai = null, db = null } = {}) {
  const acc = subAccountId ? await loadAccountMergeData(subAccountId, { subAccount, texts, cache: account, db }) : (account || {});
  let u = user;
  if (u === undefined) {
    const need = mergeNeeds(texts);
    u = need.user && contact ? await resolveAssignedUser(contact, subAccountId, { cache: userCache, db }) : null;
    if (!u) u = fallbackUser || null;
  }
  return {
    contact: contact || {},
    user: u || {},
    location: acc.location || (subAccount ? { id: subAccountId, ...subAccount } : {}),
    customValues: acc.customValues || {},
    customFieldKeys: acc.customFieldKeys || null,
    triggerLinks: acc.triggerLinks || null,
    extra: extra || {},
    opportunity: opportunity || {},
    ...(appointment ? { appointment } : {}),
    ...(trigger ? { trigger } : {}),
    ...(ai ? { ai } : {}),
  };
}

module.exports = {
  triggerLinkUrl, MERGE_TAGS, TAG_PATTERN, PASSTHROUGH_TAGS, renderTemplate, mergeValue, mergeNeeds, slugKey, appointmentValue, triggerValue,
  loadAccountMergeData, resolveAssignedUser, loadMergeContext,
};
