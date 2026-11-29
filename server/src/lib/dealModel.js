/**
 * Pipelines and deals: the server mirror of src/lib/pipelineOps.js (and functions/src/lib/dealModel.js). Pure.
 *   normalizeStages / validateStages / findStage / dealWriteFields   same rules as the browser and Cloud Functions
 *   parseDealInput(body)          request body -> a patch of known deal fields (+ extra), checked
 *   dealDoc(row) / pipelineDoc(row)   rows -> the Firestore-shaped documents the board already reads
 *   defaultPipelineDocs(accountId)    the three pipelines every sub-account starts with (functions/src/lib/pipelines.js)
 */
import { randomBytes } from "node:crypto";
import { InputError } from "./contactModel.js";
import { cleanTags } from "./tags.js";

export const DEAL_STATUSES = ["open", "won", "lost", "abandoned"];
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

export const newStageId = () => `stg_${Date.now().toString(36)}${randomBytes(4).toString("hex").slice(0, 6)}`;

export function defaultStageProbability(index, count) {
  if (count <= 1) return 50;
  return Math.round(10 + (80 * index) / (count - 1));
}

export function normalizeStages(stages = [], { freshIds = false } = {}) {
  const list = Array.isArray(stages) ? stages.filter(Boolean) : [];
  const seen = new Set();
  return list.map((s, i) => {
    const raw = typeof s === "string" ? { name: s } : s;
    let id = !freshIds && raw.id ? String(raw.id).slice(0, 128) : newStageId();
    if (seen.has(id)) id = newStageId();
    seen.add(id);
    const p = Number(raw.probability);
    const rot = Number(raw.rot_days);
    return {
      ...raw,
      id,
      name: String(raw.name || `Stage ${i + 1}`).trim().slice(0, 120),
      order: i,
      color: raw.color || null,
      probability: raw.probability !== null && raw.probability !== undefined && raw.probability !== "" && Number.isFinite(p) ? Math.min(100, Math.max(0, Math.round(p))) : defaultStageProbability(i, list.length),
      rot_days: Number.isFinite(rot) && rot > 0 ? Math.round(rot) : null,
      show_in_funnel: raw.show_in_funnel !== false,
      show_in_pie: raw.show_in_pie !== false,
    };
  });
}

export function validateStages(stages = []) {
  if (!stages.length) return "A pipeline needs at least one stage.";
  if (stages.length > 50) return "A pipeline can have at most 50 stages.";
  const names = new Set();
  for (const s of stages) {
    const n = String(s?.name || "").trim().toLowerCase();
    if (!n) return "Every stage needs a name.";
    if (names.has(n)) return `Two stages are called "${String(s.name).trim()}". Stage names must be different.`;
    names.add(n);
  }
  return null;
}

export function findStage(deal, stages = []) {
  if (!deal || !stages.length) return null;
  if (deal.stage_id) {
    const byId = stages.find((s) => s.id === deal.stage_id);
    if (byId) return byId;
  }
  const name = String(deal.stage || "").trim().toLowerCase();
  return name ? stages.find((s) => String(s.name || "").trim().toLowerCase() === name) || null : null;
}

/** pipelineOps.dealWriteFields with Date `now`: what every deal write must carry. Returns the patch to write. */
export function dealWriteFields(prev, patch, pipeline, { now = new Date().toISOString(), currency } = {}) {
  const out = { ...patch, updated_at: now };
  const stages = pipeline?.stages || [];
  const before = prev || {};
  if (pipeline?.id && !("pipeline_id" in out) && !before.pipeline_id) out.pipeline_id = pipeline.id;
  if ("value" in out) out.value = Number(out.value) || 0;
  if (currency && !before.currency && !out.currency) out.currency = currency;
  const movesPipeline = "pipeline_id" in patch && patch.pipeline_id !== before.pipeline_id;
  if ("stage_id" in out || "stage" in out || movesPipeline || !prev) {
    const probe = { stage_id: out.stage_id ?? ("stage" in out ? null : before.stage_id), stage: out.stage ?? before.stage };
    const stage = findStage(probe, stages) || (!prev || movesPipeline ? stages[0] : null);
    if (stage) {
      out.stage_id = stage.id;
      out.stage = stage.name;
    }
    if (!prev || movesPipeline || (out.stage_id && out.stage_id !== before.stage_id)) out.last_stage_change = now;
  }
  if ("status" in out) {
    const status = String(out.status || "open").toLowerCase();
    out.status = DEAL_STATUSES.includes(status) ? status : "open";
    if (!prev || out.status !== before.status) {
      out.last_status_change = now;
      out.won_at = out.status === "won" ? now : null;
      out.lost_at = out.status === "lost" || out.status === "abandoned" ? now : null;
    }
    if (out.status !== "lost") {
      out.lost_reason = null;
      out.lost_note = null;
    }
  } else if (!prev) {
    out.status = "open";
    out.last_status_change = now;
  }
  if (!prev) out.created_at = out.created_at || now;
  return out;
}

/* ---- input ---------------------------------------------------------------------------------------------------- */

const text = (v, field, max = 500) => {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") v = String(v);
  if (typeof v !== "string") throw new InputError(`${field} must be text.`);
  const s = v.trim();
  if (s.length > max) throw new InputError(`${field} is too long (at most ${max} characters).`);
  return s === "" ? null : s;
};
const textList = (v, field, max = 100) => {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) throw new InputError(`${field} must be a list.`);
  return [...new Set(v.map((x) => text(x, field, 200)).filter(Boolean))].slice(0, max);
};
const object = (v, field) => {
  if (v === null || v === undefined) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new InputError(`${field} must be an object.`);
  if (Buffer.byteLength(JSON.stringify(v)) > 64 * 1024) throw new InputError(`${field} is too large.`);
  return v;
};
const num = (v, field) => {
  if (v === null || v === undefined || v === "") return 0;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new InputError(`${field} must be a number.`);
  if (Math.abs(n) >= 1e15) throw new InputError(`${field} is too large.`);
  return n;
};
const prob = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new InputError("probability must be between 0 and 100.");
  return n;
};
const ts = (v, field) => {
  if (v === null || v === undefined || v === "") return null;
  if (Number.isNaN(Date.parse(v))) throw new InputError(`${field} must be a date.`);
  return new Date(v).toISOString();
};

/** Request field -> [column, parse]. */
const DEAL_FIELDS = {
  title: ["title", (v, f) => text(v, f, 300) || ""],
  name: ["title", (v, f) => text(v, f, 300) || ""],
  value: ["value", num],
  currency: ["currency", (v, f) => text(v, f, 8)],
  pipeline_id: ["pipeline_id", (v, f) => text(v, f, 128)],
  stage_id: ["stage_id", (v, f) => text(v, f, 128)],
  stage: ["stage", (v, f) => text(v, f, 120)],
  status: ["status", (v) => String(v || "open").toLowerCase()],
  probability: ["probability", prob],
  close_date: ["close_date", (v, f) => { const s = text(v, f, 40); if (s && Number.isNaN(Date.parse(s))) throw new InputError("close_date must be a date."); return s; }],
  owner_id: ["owner_id", (v, f) => text(v, f, 128)],
  owner_name: ["owner_name", (v, f) => text(v, f, 200)],
  follower_ids: ["follower_ids", (v, f) => textList(v, f)],
  follower_names: ["follower_names", (v, f) => textList(v, f)],
  lost_reason: ["lost_reason", (v, f) => text(v, f, 300)],
  lost_note: ["lost_note", (v, f) => text(v, f, 2000)],
  source: ["source", (v, f) => text(v, f, 200)],
  tags: ["tags", (v) => cleanTags(v)],
  contact_id: ["contact_id", (v, f) => text(v, f, 128)],
  contact_name: ["contact_name", (v, f) => text(v, f, 300)],
  contact_email: ["contact_email", (v, f) => text(v, f, 320)],
  contact_phone: ["contact_phone", (v, f) => text(v, f, 40)],
  contact_company: ["contact_company", (v, f) => text(v, f, 300)],
  company_id: ["company_id", (v, f) => text(v, f, 128)],
  custom_fields: ["custom_fields", object],
  // server-kept on purpose, but the import and the Firebase loader may set them on create
  last_stage_change: ["last_stage_change", ts],
  last_status_change: ["last_status_change", ts],
  won_at: ["won_at", ts],
  lost_at: ["lost_at", ts],
};
/** Fields the dealUpdateOk rule never lets a browser change (firestore.rules) plus tenant / server keys. */
export const DEAL_SERVER_KEYS = new Set([
  "id", "sub_account_id", "agency_id", "created_by", "created_at", "created_date", "updated_at", "updated_by", "version",
  "migrated_from", "created_by_automation_id", "automation_meta", "skip_automation", "import_batch_id", "created_via",
  "created_bulk_action_id", "tag_keys", "search_text", "extra", "contact_deleted", "_legacy",
]);
const SERVER_TIMES = new Set(["last_stage_change", "last_status_change", "won_at", "lost_at"]);

/**
 * Body -> { patch, merges } where patch uses document field names the deal writer understands (title, value, ...)
 * and merges holds dotted "custom_fields.<id>" changes. Unknown plain keys go to patch.extra.
 * allowTimes: the import / loader may carry the dates; the browser may not.
 */
/**
 * The board's Undo puts a deal back exactly as it was: `restore_times` { last_stage_change, last_status_change, won_at,
 * lost_at } (ISO or null; not in the future) replace the times the write would stamp. Firebase let the browser write
 * them directly (PipelineBoard EXACT_ON_UNDO). -> the fields, or null when none were given.
 */
export function restoreTimesOf(raw, now = Date.now()) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new InputError("restore_times must be an object.");
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!SERVER_TIMES.has(k)) throw new InputError(`${k} cannot be restored.`);
    if (v === null || v === "") { out[k] = null; continue; }
    const t = Date.parse(String(v));
    if (!Number.isFinite(t) || t > now + 60000) throw new InputError(`${k} must be a past date.`);
    out[k] = new Date(t).toISOString();
  }
  return Object.keys(out).length ? out : null;
}

export function parseDealInput(body, { allowTimes = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("The opportunity must be an object.");
  const patch = {};
  const extra = {};
  const merges = {};
  for (const [key, value] of Object.entries(body)) {
    const dot = key.indexOf(".");
    if (dot > 0) {
      if (key.slice(0, dot) !== "custom_fields" || !key.slice(dot + 1)) throw new InputError(`${key} cannot be changed this way.`);
      merges[key.slice(dot + 1)] = value === undefined ? null : value;
      continue;
    }
    if (DEAL_SERVER_KEYS.has(key)) continue;
    if (SERVER_TIMES.has(key) && !allowTimes) continue;
    const def = DEAL_FIELDS[key];
    if (def) patch[def[0]] = def[1](value, key);
    else if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) extra[key] = value === undefined ? null : value;
    else throw new InputError(`${key} is not a valid field name.`);
  }
  if ("status" in patch && !DEAL_STATUSES.includes(patch.status)) throw new InputError(`status must be one of: ${DEAL_STATUSES.join(", ")}.`);
  object(extra, "Other fields");
  object(merges, "custom fields");
  return { patch, extra, merges };
}

/* ---- output --------------------------------------------------------------------------------------------------- */

export function dealDoc(row) {
  if (!row) return null;
  return {
    ...(row.extra || {}),
    id: row.id,
    sub_account_id: row.sub_account_id,
    agency_id: row.agency_id,
    title: row.title,
    value: row.value === null || row.value === undefined ? 0 : Number(row.value),
    currency: row.currency,
    pipeline_id: row.pipeline_id,
    stage_id: row.stage_id,
    stage: row.stage,
    status: row.status,
    probability: row.probability === null || row.probability === undefined ? null : Number(row.probability),
    close_date: row.close_date,
    owner_id: row.owner_id,
    owner_name: row.owner_name,
    follower_ids: row.follower_ids || [],
    follower_names: row.follower_names || [],
    lost_reason: row.lost_reason,
    lost_note: row.lost_note,
    source: row.source,
    tags: row.tags || [],
    contact_id: row.contact_id,
    contact_name: row.contact_name,
    contact_email: row.contact_email,
    contact_phone: row.contact_phone,
    contact_company: row.contact_company,
    ...(row.contact_deleted ? { contact_deleted: true } : {}),
    company_id: row.company_id,
    custom_fields: row.custom_fields || {},
    created_by: row.created_by,
    ...(row.created_via ? { created_via: row.created_via } : {}),
    ...(row.import_batch_id ? { import_batch_id: row.import_batch_id } : {}),
    ...(row.skip_automation ? { skip_automation: true } : {}),
    ...(row.created_bulk_action_id ? { created_bulk_action_id: row.created_bulk_action_id } : {}),
    created_at: iso(row.created_at),
    created_date: iso(row.created_at),
    updated_at: iso(row.updated_at),
    last_stage_change: iso(row.last_stage_change),
    last_status_change: iso(row.last_status_change),
    won_at: iso(row.won_at),
    lost_at: iso(row.lost_at),
    version: row.version,
  };
}

export function pipelineDoc(row) {
  if (!row) return null;
  return {
    ...(row.extra || {}),
    id: row.id,
    sub_account_id: row.sub_account_id,
    agency_id: row.agency_id,
    name: row.name,
    is_default: row.is_default,
    stages: row.stages || [],
    lost_reasons: row.lost_reasons || [],
    ...(row.created_via ? { created_via: row.created_via } : {}),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    version: row.version,
  };
}

/* ---- defaults ------------------------------------------------------------------------------------------------- */

const DEFAULT_PIPELINES = [
  { key: "cold", name: "Cold Opportunities", is_default: true, stages: [
    { id: "cold_new_lead", name: "New Lead", color: "#3b82f6", probability: 10, rot_days: 7 },
    { id: "cold_contacted", name: "Contacted", color: "#6366f1", probability: 25, rot_days: 14 },
    { id: "cold_proposal", name: "Proposal Sent", color: "#f59e0b", probability: 60, rot_days: 14 },
    { id: "cold_closed", name: "Closed", color: "#10b981", probability: 90, rot_days: null },
  ] },
  { key: "warm", name: "Warm Opportunities", is_default: false, stages: [
    { id: "warm_lead_in", name: "Lead In", color: "#3b82f6", probability: 10, rot_days: 7 },
    { id: "warm_contacted", name: "Contacted", color: "#6366f1", probability: 25, rot_days: 14 },
    { id: "warm_followup", name: "Follow Up", color: "#8b5cf6", probability: 40, rot_days: 14 },
    { id: "warm_proposal", name: "Proposal Sent", color: "#f59e0b", probability: 60, rot_days: 21 },
    { id: "warm_closed", name: "Closed", color: "#10b981", probability: 90, rot_days: null },
  ] },
  { key: "hot", name: "Hot Opportunities", is_default: false, stages: [
    { id: "hot_lead_in", name: "Lead In", color: "#3b82f6", probability: 10, rot_days: 3 },
    { id: "hot_contacted", name: "Contacted", color: "#6366f1", probability: 25, rot_days: 5 },
    { id: "hot_meeting", name: "Meeting Scheduled", color: "#8b5cf6", probability: 40, rot_days: 7 },
    { id: "hot_proposal", name: "Proposal Sent", color: "#f59e0b", probability: 60, rot_days: 10 },
    { id: "hot_negotiation", name: "Negotiation", color: "#ec4899", probability: 80, rot_days: 10 },
    { id: "hot_closed_won", name: "Closed Won", color: "#10b981", probability: 95, rot_days: null },
  ] },
];

export function defaultPipelineDocs(accountId) {
  return DEFAULT_PIPELINES.map((p) => ({ id: `${accountId}_${p.key}`, name: p.name, is_default: p.is_default, stages: normalizeStages(p.stages), created_via: "default" }));
}

/** The sub-account's currency (SubAccount.business_currency, else its country's, else USD). */
const COUNTRY_CURRENCY = { IN: "INR", US: "USD", GB: "GBP", AE: "AED", AU: "AUD", CA: "CAD", SG: "SGD", NZ: "NZD", ZA: "ZAR", EU: "EUR", DE: "EUR", FR: "EUR", NP: "NPR", BD: "BDT", LK: "LKR", PK: "PKR" };
export function currencyFor(sub) {
  const c = sub?.business_currency || sub?.data?.business_currency || sub?.currency;
  if (c) return String(c).toUpperCase();
  const country = String(sub?.country || "").trim().toUpperCase();
  if (COUNTRY_CURRENCY[country]) return COUNTRY_CURRENCY[country];
  if (/india/i.test(sub?.country || "")) return "INR";
  return "USD";
}
