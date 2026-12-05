/**
 * Contact / company rows <-> the document shape the React app already uses (Firestore field names: `company`,
 * `created_date`, address fields at the top level, custom_fields map, ...), plus input checks.
 * Pure: no database.
 */
import { cleanTags } from "./tags.js";
import { normalizeTimeZone } from "./contactLocation.js";

const MAX_TEXT = 500;
const MAX_JSON_BYTES = 64 * 1024;

export class InputError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
    this.code = "invalid-argument";
  }
}

const text = (v, field, max = MAX_TEXT) => {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") v = String(v);
  if (typeof v !== "string") throw new InputError(`${field} must be text.`);
  const s = v.trim();
  if (s.length > max) throw new InputError(`${field} is too long (at most ${max} characters).`);
  return s === "" ? null : s;
};
const textList = (v, field) => {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) throw new InputError(`${field} must be a list.`);
  return [...new Set(v.map((x) => text(x, field)).filter(Boolean))].slice(0, 50);
};
const object = (v, field) => {
  if (v === null || v === undefined) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new InputError(`${field} must be an object.`);
  if (Buffer.byteLength(JSON.stringify(v)) > MAX_JSON_BYTES) throw new InputError(`${field} is too large.`);
  return v;
};
const bool = (v) => v === true || v === "true";

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

/* ---- contacts ------------------------------------------------------------------------------------------------- */

export const ADDRESS_KEYS = ["address1", "address", "city", "state", "country", "postal_code", "zip", "timezone"];

/** Document field -> [column, parse]. */
const CONTACT_FIELDS = {
  first_name: ["first_name", text],
  last_name: ["last_name", text],
  email: ["email", (v, f) => text(v, f, 320)],
  phone: ["phone", (v, f) => text(v, f, 40)],
  additional_emails: ["additional_emails", textList],
  additional_phones: ["additional_phones", textList],
  company: ["company_name", text],
  company_name: ["company_name", text],
  company_id: ["company_id", (v, f) => text(v, f, 128)],
  job_title: ["job_title", text],
  status: ["status", (v, f) => text(v, f, 60)],
  source: ["source", (v, f) => text(v, f, 120)],
  tags: ["tags", (v) => cleanTags(v)],
  assigned_to: ["assigned_to", (v, f) => text(v, f, 128)],
  dnd: ["dnd", bool],
  dnd_settings: ["dnd_settings", object],
  custom_fields: ["custom_fields", object],
  import_lists: ["import_lists", textList],
  created_source: ["created_source", (v, f) => text(v, f, 60)],
};

/** Never taken from a request (server-kept, tenant scope, or derived). */
export const CONTACT_SERVER_KEYS = new Set([
  "id", "sub_account_id", "agency_id", "last_activity_at", "last_activity_type", "created_at", "created_date", "updated_at",
  "created_by", "updated_by", "updated_by_source", "updated_by_at", "updated_by_ref", "updated_by_name", "deleted_at",
  "deleted_by", "deleted_via", "delete_action_id", "version", "tag_keys", "email_key", "phone_tail", "search_text", "extra", "address",
]);
/** Map fields a patch may change one key of ("custom_fields.<id>": value), like a Firestore dotted update. */
const MERGE_MAPS = new Set(["custom_fields", "dnd_settings"]);

/**
 * Splits a request body into { columns, address, extra, merges }.
 *   columns  known fields (parsed)
 *   address  address fields (merged into the address column)
 *   extra    any other field (merged into extra; null removes it)
 *   merges   { custom_fields: { id: value }, dnd_settings: {...} } from dotted keys
 */
export function parseContactInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("The contact must be an object.");
  const columns = {};
  const address = {};
  const extra = {};
  const merges = {};
  for (const [key, value] of Object.entries(body)) {
    const dot = key.indexOf(".");
    if (dot > 0) {
      const parent = key.slice(0, dot);
      const child = key.slice(dot + 1);
      if (!MERGE_MAPS.has(parent) || !child) throw new InputError(`${key} cannot be changed this way.`);
      (merges[parent] ||= {})[child] = value === undefined ? null : value;
      continue;
    }
    if (CONTACT_SERVER_KEYS.has(key)) continue; // silently ignored, like the app sending a whole document back
    if (CONTACT_FIELDS[key]) {
      const [col, parse] = CONTACT_FIELDS[key];
      columns[col] = parse(value, key);
    } else if (ADDRESS_KEYS.includes(key)) {
      address[key] = text(value, key);
      // New data keeps a time zone by its IANA name ("GMT-5 US/Eastern (EST)" -> "America/New_York").
      if (key === "timezone" && address[key]) address[key] = normalizeTimeZone(address[key]) || address[key];
    } else if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) {
      extra[key] = value === undefined ? null : value;
    } else {
      throw new InputError(`${key} is not a valid field name.`);
    }
  }
  for (const m of Object.values(merges)) object(m, "custom fields");
  object(extra, "Other fields");
  return { columns, address, extra, merges };
}

/** A contact row as the app's document shape. */
export function contactDoc(row) {
  if (!row) return null;
  const doc = {
    ...(row.extra || {}),
    ...(row.address || {}),
    id: row.id,
    sub_account_id: row.sub_account_id,
    agency_id: row.agency_id,
    first_name: row.first_name,
    last_name: row.last_name,
    email: row.email,
    phone: row.phone,
    additional_emails: row.additional_emails || [],
    additional_phones: row.additional_phones || [],
    company: row.company_name,
    company_id: row.company_id,
    job_title: row.job_title,
    status: row.status,
    source: row.source,
    tags: row.tags || [],
    assigned_to: row.assigned_to,
    dnd: row.dnd,
    dnd_settings: row.dnd_settings || {},
    custom_fields: row.custom_fields || {},
    import_lists: row.import_lists || [],
    created_source: row.created_source,
    last_activity_at: iso(row.last_activity_at),
    last_activity_type: row.last_activity_type,
    created_date: iso(row.created_at),
    updated_at: iso(row.updated_at),
    created_by: row.created_by,
    updated_by: row.updated_by,
    ...(row.updated_by_source ? { updated_by_source: row.updated_by_source } : {}),
    version: row.version,
  };
  if (row.deleted_at) {
    doc.deleted_at = iso(row.deleted_at);
    doc.deleted_by = row.deleted_by;
    doc.deleted_via = row.deleted_via;
    doc.delete_action_id = row.delete_action_id || null;
  }
  return doc;
}

/* ---- companies ------------------------------------------------------------------------------------------------ */

const COMPANY_FIELDS = {
  name: ["name", (v, f) => text(v, f, 300) || ""],
  website: ["website", text],
  phone: ["phone", (v, f) => text(v, f, 40)],
  email: ["email", (v, f) => text(v, f, 320)],
  industry: ["industry", (v, f) => text(v, f, 120)],
  custom_fields: ["custom_fields", object],
};
const COMPANY_SERVER_KEYS = new Set(["id", "sub_account_id", "agency_id", "created_at", "created_date", "updated_at", "created_by", "updated_by", "deleted_at", "deleted_by", "version", "name_key", "extra", "address", "contact_count"]);

export function parseCompanyInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("The company must be an object.");
  const columns = {};
  const address = {};
  const extra = {};
  for (const [key, value] of Object.entries(body)) {
    if (COMPANY_SERVER_KEYS.has(key)) continue;
    if (COMPANY_FIELDS[key]) {
      const [col, parse] = COMPANY_FIELDS[key];
      columns[col] = parse(value, key);
    } else if (ADDRESS_KEYS.includes(key)) {
      address[key] = text(value, key);
    } else if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) {
      extra[key] = value === undefined ? null : value;
    } else {
      throw new InputError(`${key} is not a valid field name.`);
    }
  }
  object(extra, "Other fields");
  return { columns, address, extra };
}

export function companyDoc(row) {
  if (!row) return null;
  const doc = {
    ...(row.extra || {}),
    ...(row.address || {}),
    id: row.id,
    sub_account_id: row.sub_account_id,
    agency_id: row.agency_id,
    name: row.name,
    website: row.website,
    phone: row.phone,
    email: row.email,
    industry: row.industry,
    custom_fields: row.custom_fields || {},
    created_date: iso(row.created_at),
    updated_at: iso(row.updated_at),
    created_by: row.created_by,
    version: row.version,
  };
  if (row.contact_count !== undefined) doc.contact_count = Number(row.contact_count);
  return doc;
}
