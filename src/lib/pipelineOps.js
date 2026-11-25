/**
 * Shared rules for opportunities (Deal) and pipelines, used by every screen that reads or writes them so the board,
 * the modal, imports, bulk actions, reports and the server (functions/src/lib/dealModel.js mirrors this) agree.
 *
 * Data contract
 *   Pipeline   { name, is_default, sub_account_id, agency_id, lost_reasons: [] (empty = use SubAccount.lost_reasons),
 *                stages: [{ id, name, order, color, probability 0-100, rot_days (number | null),
 *                           show_in_funnel (default true), show_in_pie (default true) }] }
 *   Deal       { title, value (number), currency, pipeline_id, stage (name copy), stage_id, status, probability
 *                (number | null: null = the stage's probability), close_date, owner_id, owner_name, follower_ids,
 *                follower_names, lost_reason, lost_note, source, tags, contact_id, contact_name, contact_email,
 *                contact_phone, contact_company, custom_fields {}, created_by, created_at, updated_at,
 *                last_stage_change, last_status_change, won_at, lost_at }   (all dates are ISO strings)
 *   SubAccount { business_currency, lost_reasons, opportunity_settings: { allow_duplicate_opportunities } }
 *   OpportunityView { sub_account_id, agency_id, owner_uid, name, shared, filters, sort, created_at }  (saved filters)
 */
import { collection, query, where, limit, onSnapshot, getDocs, writeBatch, doc, getCountFromServer } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { currencyForAccount } from "@/lib/localeDefaults";

export const DEAL_STATUSES = ["open", "won", "lost", "abandoned"];

export function newStageId() {
  return `stg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** Default win probability for a stage by its position: spread from 10% to 90%. */
export function defaultStageProbability(index, count) {
  if (count <= 1) return 50;
  return Math.round(10 + (80 * index) / (count - 1));
}

/**
 * Stages with every field filled in: unique ids, trimmed unique names, order by position, probability, rot_days,
 * chart flags. `freshIds` gives every stage a new id (duplicating a pipeline, building one from a template).
 */
export function normalizeStages(stages = [], { freshIds = false } = {}) {
  const list = Array.isArray(stages) ? stages.filter(Boolean) : [];
  const seenIds = new Set();
  return list.map((s, i) => {
    const raw = typeof s === "string" ? { name: s } : s;
    let id = !freshIds && raw.id ? String(raw.id) : newStageId();
    if (seenIds.has(id)) id = newStageId();
    seenIds.add(id);
    const p = Number(raw.probability);
    const rot = Number(raw.rot_days);
    return {
      ...raw,
      id,
      name: String(raw.name || `Stage ${i + 1}`).trim(),
      order: i,
      color: raw.color || null,
      probability: Number.isFinite(p) ? Math.min(100, Math.max(0, Math.round(p))) : defaultStageProbability(i, list.length),
      rot_days: Number.isFinite(rot) && rot > 0 ? Math.round(rot) : null,
      show_in_funnel: raw.show_in_funnel !== false,
      show_in_pie: raw.show_in_pie !== false,
    };
  });
}

/** Problems with a stage list before saving (empty or duplicate names). Returns an error message or null. */
export function validateStages(stages = []) {
  if (!stages.length) return "A pipeline needs at least one stage.";
  const names = new Set();
  for (const s of stages) {
    const n = String(s?.name || "").trim().toLowerCase();
    if (!n) return "Every stage needs a name.";
    if (names.has(n)) return `Two stages are called "${s.name.trim()}". Stage names must be different.`;
    names.add(n);
  }
  return null;
}

/** The stage a deal is in: by stage_id first, then by name (older deals), else null. */
export function findStage(deal, stages = []) {
  if (!deal || !stages.length) return null;
  if (deal.stage_id) {
    const byId = stages.find((s) => s.id === deal.stage_id);
    if (byId) return byId;
  }
  const name = String(deal.stage || "").trim().toLowerCase();
  return name ? stages.find((s) => String(s.name || "").trim().toLowerCase() === name) || null : null;
}

/** Win probability (0-100): won 100, lost/abandoned 0, else the deal's own value, else its stage's. */
export function dealProbability(deal, stages = []) {
  const status = String(deal?.status || "open").toLowerCase();
  if (status === "won") return 100;
  if (status === "lost" || status === "abandoned") return 0;
  if (typeof deal?.probability === "number" && Number.isFinite(deal.probability)) return deal.probability;
  const stage = findStage(deal, stages);
  if (stage && typeof stage.probability === "number") return stage.probability;
  const i = stage ? stages.indexOf(stage) : 0;
  return defaultStageProbability(Math.max(0, i), stages.length || 1);
}

const DAY = 24 * 60 * 60 * 1000;

/** Whole days since the deal entered its current stage (falls back to created_at). */
export function daysInStage(deal, now = Date.now()) {
  const since = Date.parse(deal?.last_stage_change || deal?.created_at || deal?.created_date || "");
  return Number.isFinite(since) ? Math.max(0, Math.floor((now - since) / DAY)) : 0;
}

/** True when an open deal has sat in its stage longer than the stage's rot_days. */
export function isDealStale(deal, stages = [], now = Date.now()) {
  if (String(deal?.status || "open").toLowerCase() !== "open") return false;
  const stage = findStage(deal, stages);
  return Boolean(stage?.rot_days) && daysInStage(deal, now) > stage.rot_days;
}

/** The sub-account's currency code (ISO 4217), "USD" when unset. */
/**
 * The sub-account's currency: its saved business currency, else its country's (India -> INR), else the viewer's.
 * It used to fall back to USD, so Indian accounts saw "Value (USD)" and "$" totals.
 */
export function currencyFor(subAccount) {
  return currencyForAccount(subAccount);
}

export function formatMoney(amount, currency = "USD", { compact = false } = {}) {
  const n = Number(amount) || 0;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currencyDisplay: "narrowSymbol",
      currency,
      maximumFractionDigits: compact || Number.isInteger(n) ? 0 : 2,
      notation: compact && Math.abs(n) >= 10000 ? "compact" : "standard",
    }).format(n);
  } catch {
    return `${currency} ${n.toLocaleString()}`;
  }
}

/**
 * Fills in what every deal write must carry, given the deal before the change (`prev`, null on create), the change,
 * and the deal's pipeline: stage_id and stage name kept together, last_stage_change when the stage or pipeline
 * changes, last_status_change + won_at / lost_at when the status changes, lost fields cleared when it is no longer
 * lost, value as a number, updated_at. Returns the patch to write.
 */
export function dealWriteFields(prev, patch, pipeline, { now = new Date().toISOString(), currency } = {}) {
  const out = { ...patch, updated_at: now };
  const stages = pipeline?.stages || [];
  const before = prev || {};

  if (pipeline?.id && !("pipeline_id" in out) && !before.pipeline_id) out.pipeline_id = pipeline.id;
  if ("value" in out) out.value = Number(out.value) || 0;
  if (currency && !before.currency && !out.currency) out.currency = currency;

  // Stage: resolve from stage_id or name against the deal's pipeline; default to the first stage on create.
  const movesPipeline = "pipeline_id" in patch && patch.pipeline_id !== before.pipeline_id;
  if ("stage_id" in out || "stage" in out || movesPipeline || !prev) {
    const probe = { stage_id: out.stage_id ?? (("stage" in out) ? null : before.stage_id), stage: out.stage ?? before.stage };
    const stage = findStage(probe, stages) || (!prev || movesPipeline ? stages[0] : null);
    if (stage) {
      out.stage_id = stage.id;
      out.stage = stage.name;
    }
    if (!prev || movesPipeline || (out.stage_id && out.stage_id !== before.stage_id)) out.last_stage_change = now;
  }

  // Status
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

/**
 * Live deals for a sub-account (optionally one pipeline). Staff limited to "only assigned data" can only read deals
 * they own or follow (firestore.rules), so their view is two queries merged. Returns an unsubscribe function.
 */
export function subscribeDeals({ accountId, pipelineId = null, uid = null, restricted = false, onChange, onError }) {
  const base = [where("sub_account_id", "==", accountId)];
  if (pipelineId) base.push(where("pipeline_id", "==", pipelineId));
  const queries = restricted && uid
    ? [query(collection(db, "Deal"), ...base, where("owner_id", "==", uid)), query(collection(db, "Deal"), ...base, where("follower_ids", "array-contains", uid))]
    : [query(collection(db, "Deal"), ...base)];
  const parts = queries.map(() => new Map());
  const emit = () => {
    const merged = new Map();
    for (const part of parts) for (const [id, d] of part) merged.set(id, d);
    onChange([...merged.values()]);
  };
  const unsubs = queries.map((q, i) =>
    onSnapshot(
      q,
      (snap) => {
        parts[i] = new Map(snap.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
        emit();
      },
      (err) => onError?.(err)
    )
  );
  return () => unsubs.forEach((u) => u());
}

/**
 * True when this user may only see opportunities they own or follow in this sub-account ("only assigned data" in
 * My Staff). Platform admins, agency owners and the sub-account's admins are never limited. Mirrors firestore.rules.
 */
export function isRestrictedUser(user, accountId) {
  if (!user || user.restrict_assigned_data !== true) return false;
  // Same as roleFor() + seesOnlyAssigned() in firestore.rules: the per-sub-account role wins over the global one.
  const role = user.subaccount_access?.[accountId]?.role || user.role;
  return !["platform_admin", "agency_owner", "sub_account_admin", "sub_account_owner"].includes(role);
}

/**
 * One-time read of a sub-account's deals that works for restricted users too (owner + follower queries merged).
 * `conds` are extra equality filters, e.g. [["contact_id", id]] or [["pipeline_id", id]]. `max`: read at most this many.
 */
export async function fetchDeals({ accountId, uid = null, restricted = false, conds = [], max = null }) {
  const base = [where("sub_account_id", "==", accountId), ...conds.map(([f, v]) => where(f, "==", v)), ...(max ? [limit(max)] : [])];
  const queries = restricted && uid
    ? [query(collection(db, "Deal"), ...base, where("owner_id", "==", uid)), query(collection(db, "Deal"), ...base, where("follower_ids", "array-contains", uid))]
    : [query(collection(db, "Deal"), ...base)];
  const merged = new Map();
  for (const snap of await Promise.all(queries.map((q) => getDocs(q)))) {
    for (const d of snap.docs) merged.set(d.id, { id: d.id, ...d.data() });
  }
  return [...merged.values()];
}

async function dealsWhere(accountId, conds) {
  const snap = await getDocs(query(collection(db, "Deal"), where("sub_account_id", "==", accountId), ...conds));
  return snap.docs;
}

async function commitInChunks(updates) {
  for (let i = 0; i < updates.length; i += 400) {
    const batch = writeBatch(db);
    for (const [ref, data] of updates.slice(i, i + 400)) batch.update(ref, data);
    await batch.commit();
  }
}

/** How many deals sit in a pipeline (and optionally one stage). */
export async function countDeals(accountId, pipelineId, stage = null) {
  const conds = [where("sub_account_id", "==", accountId), where("pipeline_id", "==", pipelineId)];
  if (!stage) return (await getCountFromServer(query(collection(db, "Deal"), ...conds))).data().count;
  const docs = await dealsWhere(accountId, [where("pipeline_id", "==", pipelineId)]);
  return docs.filter((d) => findStage(d.data(), [stage]) === stage).length;
}

/** Moves every deal in `fromStage` (matched by id or name) of a pipeline to `toStage`. Returns how many moved. */
export async function moveStageDeals(accountId, pipelineId, fromStage, toStage) {
  const now = new Date().toISOString();
  const docs = await dealsWhere(accountId, [where("pipeline_id", "==", pipelineId)]);
  const updates = docs
    .filter((d) => findStage(d.data(), [fromStage]) === fromStage)
    .map((d) => [doc(db, "Deal", d.id), { stage_id: toStage.id, stage: toStage.name, last_stage_change: now, updated_at: now }]);
  await commitInChunks(updates);
  return updates.length;
}

/** Moves every deal of one pipeline into another pipeline's stage (before deleting the first). */
export async function movePipelineDeals(accountId, fromPipelineId, toPipeline, toStage) {
  const now = new Date().toISOString();
  const docs = await dealsWhere(accountId, [where("pipeline_id", "==", fromPipelineId)]);
  const updates = docs.map((d) => [doc(db, "Deal", d.id), { pipeline_id: toPipeline.id, stage_id: toStage.id, stage: toStage.name, last_stage_change: now, updated_at: now }]);
  await commitInChunks(updates);
  return updates.length;
}

/** After a stage is renamed, rewrites the stage name copied onto its deals so reports and filters stay right. */
export async function renameStageOnDeals(accountId, pipelineId, stage) {
  const docs = await dealsWhere(accountId, [where("pipeline_id", "==", pipelineId), where("stage_id", "==", stage.id)]);
  const updates = docs.filter((d) => d.data().stage !== stage.name).map((d) => [doc(db, "Deal", d.id), { stage: stage.name }]);
  await commitInChunks(updates);
  return updates.length;
}
