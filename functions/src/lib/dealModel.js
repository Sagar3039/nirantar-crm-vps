/**
 * Server copy of the opportunity rules in src/lib/pipelineOps.js (keep the two in step). Every server writer of
 * `Deal` (workflow actions, public API, imports, snapshots) uses dealWriteFields so a deal always carries stage_id
 * with its stage name, last_stage_change / last_status_change, won_at / lost_at, a numeric value and a currency.
 * See pipelineOps.js for the full data contract.
 */
const crypto = require("node:crypto");

const DEAL_STATUSES = ["open", "won", "lost", "abandoned"];

const newStageId = () => `stg_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;

function defaultStageProbability(index, count) {
  if (count <= 1) return 50;
  return Math.round(10 + (80 * index) / (count - 1));
}

function normalizeStages(stages = [], { freshIds = false } = {}) {
  const list = Array.isArray(stages) ? stages.filter(Boolean) : [];
  const seen = new Set();
  return list.map((s, i) => {
    const raw = typeof s === "string" ? { name: s } : s;
    let id = !freshIds && raw.id ? String(raw.id) : newStageId();
    if (seen.has(id)) id = newStageId();
    seen.add(id);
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

/** The stage of `deal` ({ stage_id, stage }) in `stages`: by id first, then by name (case-insensitive). */
function findStage(deal, stages = []) {
  if (!deal || !Array.isArray(stages) || !stages.length) return null;
  const list = stages.map((s) => (typeof s === "string" ? { id: s, name: s } : s));
  if (deal.stage_id) {
    const byId = list.find((s) => s.id === deal.stage_id);
    if (byId) return byId;
  }
  const name = String(deal.stage || "").trim().toLowerCase();
  return name ? list.find((s) => String(s.name || "").trim().toLowerCase() === name) || null : null;
}

/** Saved currency, else the country's, else INR (lib/accountCurrency.js; it used to fall back to USD). */
function currencyFor(subAccount) {
  return require("./accountCurrency").accountCurrency(subAccount);
}

/**
 * The fields a deal write must carry. `prev` is the deal before the change (null on create), `pipeline` the deal's
 * pipeline after the change ({ id, stages }). Returns the patch to write (does not write).
 */
function dealWriteFields(prev, patch, pipeline, { now = new Date().toISOString(), currency } = {}) {
  const out = { ...patch, updated_at: now };
  const stages = Array.isArray(pipeline?.stages) ? pipeline.stages : [];
  const before = prev || {};

  if (pipeline?.id && !("pipeline_id" in out) && !before.pipeline_id) out.pipeline_id = pipeline.id;
  if ("value" in out) out.value = Number(out.value) || 0;
  if (currency && !before.currency && !out.currency) out.currency = currency;

  const movesPipeline = "pipeline_id" in patch && patch.pipeline_id !== before.pipeline_id;
  if ("stage_id" in out || "stage" in out || movesPipeline || !prev) {
    const probe = { stage_id: out.stage_id ?? ("stage" in out ? null : before.stage_id), stage: out.stage ?? before.stage };
    const stage = findStage(probe, stages) || (!prev || movesPipeline ? findStage({ stage_id: stages[0]?.id }, stages) : null);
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

module.exports = { DEAL_STATUSES, newStageId, defaultStageProbability, normalizeStages, findStage, currencyFor, dealWriteFields };
