/**
 * The Conversations contact panel (GHL "Contact Details"): what it shows and how one field is saved. Pure (no React, no
 * network): tests/conversation-contact-panel.test.js loads it in Node.
 *
 *  - FIELD_SECTIONS: the built-in sections, "Contact" then "Business and address" (GHL's "General info"), in GHL's order. Keys are the contact
 *    record's own fields; labels are keys under conversations:panel.fields.*.
 *  - folderSections(): every custom-field folder of the sub-account with its Contact fields (empty folders included),
 *    then the fields with no folder, the same folders and order as Settings > Custom Fields.
 *  - fieldPatch(): the record patch for one edited field (company / business_name and the other old aliases kept in step).
 *  - fieldError(): the contact page's validation (src/utils/validation.js validateContactForm) for one field, as a code
 *    the panel translates (required | email | phone | url).
 *  - dndPatch(): only the DND channels that changed, as dotted dnd_settings.* keys, so an opt-out the server recorded on
 *    another channel (STOP, unsubscribe) is never reverted by a toggle here.
 *  - RAIL_VIEWS / viewFromParam(): the right rail's views and the ?view= value of the URL.
 *  - panelPrefs: the open tab, view and width, remembered per user on this device.
 */
import { validateContactForm } from "../../utils/validation.js";

export const PANEL_TABS = Object.freeze(["fields", "dnd", "actions"]);

export const SOURCE_OPTIONS = Object.freeze(["website", "referral", "social_media", "cold_outreach", "paid_ads", "event", "other"]);
export const TYPE_OPTIONS = Object.freeze(["lead", "prospect", "customer", "churned", "unqualified"]);
export const PHONE_TYPES = Object.freeze(["mobile", "home", "work", "other"]);

/**
 * Built-in fields. type: text | email | phone | date | url | select | country | timezone.
 * `search`: English words the field search also matches (the label on screen is matched too).
 */
export const FIELD_SECTIONS = Object.freeze([
  {
    id: "contact",
    fields: [
      { key: "first_name", type: "text", required: true, autoComplete: "given-name", search: "first name" },
      { key: "last_name", type: "text", autoComplete: "family-name", search: "last name" },
      { key: "email", type: "email", autoComplete: "email", search: "email" },
      { key: "phone", type: "phone", search: "phone" },
      { key: "date_of_birth", type: "date", search: "date of birth birthday dob" },
      { key: "source", type: "select", options: SOURCE_OPTIONS, search: "contact source" },
      { key: "status", type: "select", options: TYPE_OPTIONS, search: "contact type" },
    ],
  },
  {
    id: "general",
    fields: [
      { key: "company", type: "text", autoComplete: "organization", search: "business name company" },
      { key: "job_title", type: "text", autoComplete: "organization-title", search: "job title role" },
      { key: "address", type: "text", autoComplete: "street-address", search: "street address" },
      { key: "city", type: "text", autoComplete: "address-level2", search: "city" },
      { key: "country", type: "country", search: "country" },
      { key: "state", type: "text", autoComplete: "address-level1", search: "state" },
      { key: "postal_code", type: "text", autoComplete: "postal-code", search: "postal code zip" },
      { key: "website", type: "url", autoComplete: "url", search: "website" },
      { key: "timezone", type: "timezone", search: "time zone timezone" },
      { key: "linkedin", type: "url", search: "linkedin" },
    ],
  },
]);

export const BUILT_IN_KEYS = Object.freeze(FIELD_SECTIONS.flatMap((s) => s.fields.map((f) => f.key)));

/** The value of a built-in field on a contact record, reading the old aliases too. */
export function fieldValue(contact, key) {
  const c = contact || {};
  switch (key) {
    case "company": return c.company || c.business_name || "";
    case "address": return c.address || c.street_address || "";
    case "source": return c.source || c.contact_source || "";
    case "status": return c.status || c.contact_type || "";
    default: return c[key] ?? "";
  }
}

/** The patch that saves one built-in field (aliases kept in step, like the contact page and the old panel). */
export function fieldPatch(key, value) {
  const patch = { [key]: value };
  if (key === "company") patch.business_name = value;
  if (key === "address") patch.street_address = value;
  if (key === "source") patch.contact_source = value;
  if (key === "status") patch.contact_type = value;
  if (key === "additional_emails" && Array.isArray(value)) patch.secondary_email = value[0] || "";
  if (key === "additional_phones" && Array.isArray(value)) patch.secondary_phone = value[0] || "";
  return patch;
}

const URL_RE = /^(https?:\/\/)?[^\s/$.?#][^\s]*\.[^\s]{2,}$/i;

/**
 * The validation error of one field, or "" (the contact page's rules: a first name is required, an email / phone must
 * look like one; additional emails and phones the same; a URL must look like one).
 */
export function fieldError(key, value, contact = {}) {
  const str = typeof value === "string" ? value.trim() : value;
  if (key === "website" || key === "linkedin") return !str || URL_RE.test(str) ? "" : "url";
  if (key === "additional_emails" || key === "additional_phones") {
    const { errors } = validateContactForm({ first_name: "x", [key]: Array.isArray(value) ? value : [] });
    const prefix = key === "additional_emails" ? "additional_email_" : "additional_phone_";
    const hit = Object.keys(errors).find((k) => k.startsWith(prefix));
    return hit ? (key === "additional_emails" ? "email" : "phone") : "";
  }
  if (!["first_name", "email", "phone"].includes(key)) return "";
  const form = { first_name: key === "first_name" ? str : (contact.first_name || "x"), [key]: str };
  const { errors } = validateContactForm(form);
  if (!errors[key]) return "";
  return key === "first_name" ? "required" : key;
}

/** Two stored values are the same (arrays and objects by content). */
export function sameValue(a, b) {
  const norm = (v) => (v === undefined || v === null ? "" : v);
  const x = norm(a);
  const y = norm(b);
  if (typeof x === "object" || typeof y === "object") return JSON.stringify(x) === JSON.stringify(y);
  return String(x) === String(y);
}

/* ----------------------------------------------------------------------------------------------- custom fields -- */

const fieldNameOf = (cf) => String(cf?.field_name || cf?.name || cf?.label || "");
const isContactField = (cf) => !cf?.object_type || cf.object_type === "Contact";
const isContactFolder = (f) => (!f?.object_type || f.object_type === "Contact") && String(f?.folder_type || "") !== "workflow";
const orderOf = (x) => (Number.isFinite(Number(x?.position)) ? Number(x.position) : Number.isFinite(Number(x?.order)) ? Number(x.order) : Infinity);
const byOrderThenName = (name) => (a, b) => orderOf(a) - orderOf(b) || name(a).localeCompare(name(b));

/**
 * The custom-field folders of the sub-account, each with its Contact fields: [{ id, name, fields }]. Every folder is
 * listed, empty ones too (GHL shows them); a field whose folder is not in the list gets that folder anyway; fields with
 * no folder come last as { id: "", name: "" } (the panel titles it "Other fields").
 */
const BUILT_IN_NAMES = new Set([
  "first_name", "last_name", "email", "phone", "date_of_birth", "contact_source", "source", "contact_type", "status", "business_name", "company",
  "job_title", "address", "street_address", "city", "state", "country", "postal_code", "website", "time_zone", "timezone",
]);
/** A custom field named like a built-in one: the panel shows the built-in, so an empty copy is left out. */
export const repeatsBuiltIn = (cf) => BUILT_IN_NAMES.has(fieldNameOf(cf).trim().toLowerCase().replace(/\s+/g, "_"));

/** contact: given, empty custom fields that repeat a built-in field are hidden (and a folder with only those). */
export function folderSections(fields = [], folders = [], contact = null) {
  const hidden = (cf) => {
    if (!contact || !repeatsBuiltIn(cf)) return false;
    const v = customValueOf(contact, cf);
    return v === "" || v === null || (Array.isArray(v) && !v.length);
  };
  const hiddenFolders = new Set((fields || []).filter((f) => isContactField(f) && hidden(f)).map((f) => String(f.folder || "").trim().toLowerCase()));
  const contactFields = (fields || []).filter((f) => isContactField(f) && !hidden(f)).sort(byOrderThenName(fieldNameOf));
  const sections = new Map();
  for (const f of [...(folders || [])].filter(isContactFolder).sort(byOrderThenName((x) => String(x?.name || "")))) {
    const name = String(f.name || "").trim();
    if (!name || sections.has(name.toLowerCase())) continue;
    sections.set(name.toLowerCase(), { id: f.id || name, name, fields: [] });
  }
  const loose = [];
  for (const cf of contactFields) {
    const folder = String(cf.folder || "").trim();
    if (!folder) { loose.push(cf); continue; }
    const key = folder.toLowerCase();
    if (!sections.has(key)) sections.set(key, { id: folder, name: folder, fields: [] });
    sections.get(key).fields.push(cf);
  }
  const out = [...sections.entries()].filter(([key, s]) => s.fields.length || !hiddenFolders.has(key)).map(([, s]) => s);
  if (loose.length) out.push({ id: "", name: "", fields: loose });
  return out;
}

/** A custom field's saved value on the contact (custom_fields keyed by field id, older records by name). */
export function customValueOf(contact, cf) {
  const map = contact?.custom_fields || {};
  return map[cf.id] ?? map[fieldNameOf(cf)] ?? "";
}

const SAFE_PATH_KEY = /^[A-Za-z0-9_-]+$/;

/** The patch that saves one custom field: a dotted key when the id allows it, else the whole merged map. */
export function customFieldPatch(contact, cf, value) {
  const id = String(cf.id || fieldNameOf(cf));
  if (SAFE_PATH_KEY.test(id)) return { [`custom_fields.${id}`]: value };
  return { custom_fields: { ...(contact?.custom_fields || {}), [id]: value } };
}

/* ---------------------------------------------------------------------------------------------------- search -- */

/** Does a field match the search text? Its label on screen, its English words or (for custom fields) its folder. */
export function matchesSearch(query, ...texts) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  return texts.some((t) => String(t || "").toLowerCase().includes(q));
}

/* ------------------------------------------------------------------------------------------------------- DND -- */

/**
 * The channels of the DND tab, GHL's order. `inbound` is "Inbound Calls and SMS". GHL's GBP (Google Business
 * Profile) toggle is left out: this app has no GBP messaging channel, so nothing would honour it.
 */
export const DND_CHANNELS = Object.freeze(["email", "sms", "calls", "whatsapp", "facebook", "instagram", "live_chat"]);
export const DND_INBOUND = "inbound";
const ALL_DND = [...DND_CHANNELS, DND_INBOUND];

/** The contact's DND state, every key a boolean (dnd_settings is what sending enforces; `dnd` is an old copy). */
export function dndState(contact) {
  const src = { ...(contact?.dnd || {}), ...(contact?.dnd_settings || {}) };
  const out = { all: Boolean(src.all) };
  for (const k of ALL_DND) out[k] = Boolean(src[k]);
  return out;
}

/** The next DND state after one toggle: "all" sets every channel; turning one channel off clears "all". */
export function toggleDnd(state, key, on) {
  if (key === "all") return Object.fromEntries(["all", ...DND_CHANNELS].map((k) => [k, Boolean(on)]).concat([[DND_INBOUND, Boolean(state?.[DND_INBOUND])]]));
  const base = { ...state };
  // "all" on with channels not stored one by one (older records): every channel counts as on before this change
  if (base.all && key !== DND_INBOUND) for (const k of DND_CHANNELS) base[k] = true;
  const next = { ...base, [key]: Boolean(on) };
  if (key === DND_INBOUND) return next;
  if (!on) next.all = false;
  else if (DND_CHANNELS.every((k) => next[k])) next.all = true;
  return next;
}

/** Only what changed, as dnd_settings.<channel> keys. */
export function dndPatch(prev, next) {
  const patch = {};
  for (const k of ["all", ...ALL_DND]) {
    if (Boolean(prev?.[k]) !== Boolean(next?.[k])) patch[`dnd_settings.${k}`] = Boolean(next[k]);
  }
  return patch;
}

/** A dotted patch applied to a record (for the optimistic copy the panel shows while it saves). */
export function applyPatch(record, patch) {
  const out = { ...(record || {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    const [head, ...rest] = k.split(".");
    if (!rest.length) { out[k] = v; continue; }
    out[head] = { ...(out[head] && typeof out[head] === "object" ? out[head] : {}), [rest.join(".")]: v };
  }
  return out;
}

/* -------------------------------------------------------------------------------------------------- the rail -- */

/** The right rail, GHL's order. `contact` is this panel; the others are the Performance agent's railPanels/*. */
export const RAIL_VIEWS = Object.freeze([
  { id: "contact", file: null },
  { id: "associations", file: "AssociationsPanel" },
  { id: "opportunities", file: "OpportunitiesPanel" },
  { id: "tasks", file: "TasksPanel" },
  { id: "notes", file: "NotesPanel" },
  { id: "appointments", file: "AppointmentsPanel" },
  { id: "documents", file: "DocumentsPanel" },
  { id: "payments", file: "PaymentsPanel" },
  { id: "agent-logs", file: "AgentLogsPanel" },
]);
export const RAIL_IDS = Object.freeze(RAIL_VIEWS.map((v) => v.id));

/** ?view= -> a rail view id ("contact" when missing or unknown). Old tab names of the panel are understood. */
export function viewFromParam(value) {
  const v = String(value || "").trim().toLowerCase();
  if (RAIL_IDS.includes(v)) return v;
  if (v === "business" || v === "company") return "associations";
  return "contact";
}

/* ------------------------------------------------------------------------------------------------ preferences -- */

export const PREFS_PREFIX = "nirantar:conv-panel:";
export const prefsKey = (uid) => `${PREFS_PREFIX}${uid || "anon"}`;

/** The remembered { tab, size } of one user (bad or missing values fall back to the defaults). */
export function readPanelPrefs(storage, uid) {
  let raw = null;
  try { raw = JSON.parse(storage?.getItem?.(prefsKey(uid)) || "null"); } catch { raw = null; }
  const tab = PANEL_TABS.includes(raw?.tab) ? raw.tab : "fields";
  const size = Number(raw?.size);
  return { tab, size: Number.isFinite(size) && size >= 15 && size <= 45 ? size : null };
}

export function writePanelPrefs(storage, uid, patch) {
  try {
    const next = { ...readPanelPrefs(storage, uid), ...patch };
    storage?.setItem?.(prefsKey(uid), JSON.stringify(next));
    return next;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------------------------------------------- footer -- */

/**
 * Who created the contact (the contact page's rule): { kind: "import", file } for an import (a CSV, a batch, an
 * import tag, or no creator recorded), else { kind: "user", name } or { kind: "ui" }.
 */
export function createdSource(contact) {
  const c = contact || {};
  const manual = c.created_source === "manual";
  const imported = !manual && (
    c.created_source === "import" || c.created_by_name === "CSV import" || Boolean(c.import_file) || c.source === "import" ||
    Boolean(c.import_session_id || c.batch_import_id) ||
    (Array.isArray(c.tags) && c.tags.some((x) => typeof x === "string" && (x.toLowerCase().startsWith("import_") || ["csv import", "imported"].includes(x.toLowerCase())))) ||
    (!c.created_by_id && !c.created_by_name && !c.created_by_email)
  );
  if (imported) return { kind: "import", file: c.import_file || "" };
  const name = c.created_by_name || c.created_by_email || "";
  return name ? { kind: "user", name } : { kind: "ui" };
}
