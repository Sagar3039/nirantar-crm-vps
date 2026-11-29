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

// Same tables as src/lib/localeDefaults.js (currencyForAccount); keep the two in step.
const EURO = ["DE", "FR", "IT", "ES", "NL", "IE", "BE", "AT", "PT", "FI", "GR", "LU"];
const CURRENCY_BY_COUNTRY = {
  IN: "INR", US: "USD", CA: "CAD", GB: "GBP", AU: "AUD", NZ: "NZD", AE: "AED", SA: "SAR", SG: "SGD", ZA: "ZAR",
  JP: "JPY", NP: "NPR", BD: "BDT", LK: "LKR", PK: "PKR", MY: "MYR", PH: "PHP", ID: "IDR",
  ...Object.fromEntries(EURO.map((c) => [c, "EUR"])),
};
const COUNTRY_CODE_BY_NAME = {
  india: "IN", "united states": "US", usa: "US", "united states of america": "US", canada: "CA",
  "united kingdom": "GB", uk: "GB", australia: "AU", "new zealand": "NZ", "united arab emirates": "AE", uae: "AE",
  "saudi arabia": "SA", singapore: "SG", "south africa": "ZA", japan: "JP", nepal: "NP", bangladesh: "BD",
  "sri lanka": "LK", pakistan: "PK", malaysia: "MY", philippines: "PH", indonesia: "ID", germany: "DE", france: "FR",
  italy: "IT", spain: "ES", netherlands: "NL", ireland: "IE", belgium: "BE", austria: "AT", portugal: "PT",
  finland: "FI", greece: "GR", luxembourg: "LU",
};
const COUNTRY_BY_ZONE = {
  "Asia/Kolkata": "IN", "Asia/Calcutta": "IN", "Europe/London": "GB", "Asia/Dubai": "AE", "Asia/Singapore": "SG",
  "Asia/Riyadh": "SA", "Asia/Kathmandu": "NP", "Asia/Dhaka": "BD", "Asia/Colombo": "LK", "Asia/Karachi": "PK",
  "Pacific/Auckland": "NZ", "Africa/Johannesburg": "ZA", "America/Toronto": "CA", "America/Vancouver": "CA",
};

function currencyForCountry(country) {
  const raw = String(country || "").trim();
  if (!raw) return null;
  const code = raw.length === 2 ? raw.toUpperCase() : COUNTRY_CODE_BY_NAME[raw.toLowerCase()];
  return (code && CURRENCY_BY_COUNTRY[code]) || null;
}

function countryForZone(tz) {
  const z = String(tz || "").trim();
  if (COUNTRY_BY_ZONE[z]) return COUNTRY_BY_ZONE[z];
  if (/^America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Detroit)$/.test(z) || z === "Pacific/Honolulu") return "US";
  if (z.startsWith("Australia/")) return "AU";
  return null;
}

/**
 * The sub-account's currency (ISO 4217): its saved business currency, else its country's, else its time zone's
 * country's, else INR (the product's home market). Same rule as the browser (src/lib/localeDefaults.js
 * currencyForAccount, which uses the viewer's location where the server has the account's time zone). It used to fall
 * back to USD, so opportunities created by workflows, the public API or lead ads in an Indian account were stamped USD
 * and showed "$" on the board next to "₹" totals.
 */
function currencyFor(subAccount) {
  const c = String(subAccount?.business_currency || subAccount?.currency || "").trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(c)) return c;
  return currencyForCountry(subAccount?.country || subAccount?.business?.country)
    || currencyForCountry(countryForZone(subAccount?.timezone || subAccount?.time_zone))
    || "INR";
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

module.exports = { DEAL_STATUSES, newStageId, defaultStageProbability, normalizeStages, findStage, currencyFor, currencyForCountry, dealWriteFields };
