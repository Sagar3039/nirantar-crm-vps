/**
 * Client-side CRM helpers (pure, no Firebase): opportunity normalisation, lost reasons and
 * duplicate-contact detection. Tested in tests/crm-model.test.js.
 */

export const DEAL_STATUSES = ["open", "won", "lost", "abandoned"];

export const DEFAULT_LOST_REASONS = [
  "Price too high",
  "Chose a competitor",
  "No budget",
  "No response",
  "Not a fit",
  "Timing / not ready",
  "Other",
];

/** Lost reasons configured on the pipeline, else on the sub-account, else the default list. */
export function lostReasonsFor(pipeline, subAccount) {
  const clean = (list) => (Array.isArray(list) ? list.map((s) => String(s || "").trim()).filter(Boolean) : []);
  const fromPipeline = clean(pipeline?.lost_reasons);
  if (fromPipeline.length) return fromPipeline;
  const fromAccount = clean(subAccount?.lost_reasons);
  if (fromAccount.length) return fromAccount;
  return DEFAULT_LOST_REASONS;
}

/** The list a pipeline without its own reasons uses: the sub-account's list, else the default list. */
export function accountLostReasons(subAccount) {
  return lostReasonsFor(null, subAccount);
}

/** Text (one reason per line) or a list -> trimmed reasons without blanks or case-insensitive repeats, at most 30. */
export function parseLostReasons(input) {
  const raw = Array.isArray(input) ? input : String(input || "").split(/\r?\n/);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const r = String(item || "").trim().slice(0, 80);
    if (!r || seen.has(r.toLowerCase())) continue;
    seen.add(r.toLowerCase());
    out.push(r);
  }
  return out.slice(0, 30);
}

/**
 * What to store as Pipeline.lost_reasons. [] means "use the account's list", so later edits in
 * Settings > Opportunities & Pipelines still reach this pipeline. Returned when the pipeline inherits
 * (custom = false), when the custom list is empty, or when it is the same as the account's list.
 */
export function pipelineLostReasonsToSave({ custom = false, reasons = [] } = {}, subAccount = null) {
  if (!custom) return [];
  const list = parseLostReasons(reasons);
  const inherited = accountLostReasons(subAccount);
  const same = list.length === inherited.length && list.every((r, i) => r.toLowerCase() === String(inherited[i]).toLowerCase());
  return same ? [] : list;
}

/**
 * A legacy `Opportunity` doc shown in Deal shape (read-only until it is edited or migrated).
 * Mirrors functions/src/wave/crmModel.js legacyOpportunityToDeal.
 */
export function normalizeLegacyOpportunity(opp, pipelines = []) {
  const o = opp || {};
  const byId = pipelines.find((p) => p.id && p.id === o.pipeline_id);
  const byName = !byId && o.pipeline_name
    ? pipelines.find((p) => String(p.name || "").trim().toLowerCase() === String(o.pipeline_name).trim().toLowerCase())
    : null;
  const pipeline = byId || byName || pipelines.find((p) => p.is_default) || pipelines[0] || null;
  const firstStage = (pipeline?.stages || []).map((s) => (typeof s === "string" ? s : s?.name)).find(Boolean) || "";
  const rawValue = o.value !== undefined && o.value !== null && o.value !== "" ? o.value : o.monetary_value;
  const value = Number(rawValue);
  const status = DEAL_STATUSES.includes(String(o.status || "").toLowerCase()) ? String(o.status).toLowerCase() : "open";
  return {
    ...o,
    title: o.title || o.name || "Untitled opportunity",
    stage: o.stage || o.stage_name || firstStage,
    pipeline_id: pipeline?.id || o.pipeline_id || "",
    value: Number.isFinite(value) ? value : 0,
    status,
    _legacy: true,
  };
}

/**
 * Deal docs plus legacy Opportunity docs that have no Deal twin (the old code wrote mirrors with
 * the same id, and also unrelated copies with new ids; only docs without a Deal of the same id show).
 */
export function combineDeals(deals = [], legacy = [], pipelines = []) {
  const ids = new Set(deals.map((d) => d.id));
  const extra = legacy.filter((o) => !ids.has(o.id)).map((o) => normalizeLegacyOpportunity(o, pipelines));
  return [...deals, ...extra];
}

/** Fields written to `Deal` when a legacy doc is edited ("migrate on edit"). */
export function dealFromLegacy(legacy, patch = {}) {
  // eslint-disable-next-line no-unused-vars
  const { _legacy, id, name, stage_name, pipeline_name, monetary_value, ...rest } = { ...legacy, ...patch };
  return { ...rest, migrated_from: "Opportunity" };
}

// ---------------------------------------------------------------------------------------------
// Duplicate contacts
// ---------------------------------------------------------------------------------------------

export const normalizeEmail = (v) => String(v || "").trim().toLowerCase();

/** Digits only, compared on the last 10 digits so "+1 (555) 010-0000" equals "5550100000". */
export function normalizePhone(v) {
  const digits = String(v || "").replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length < 7) return "";
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/**
 * Groups contacts sharing an email or a normalised phone (connected components, so A~B by email and
 * B~C by phone end up in one group). Returns [{ key, reason, contacts }] with 2+ contacts each,
 * largest first.
 */
export function findDuplicateGroups(contacts = []) {
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(rb, ra); };
  contacts.forEach((c) => parent.set(c.id, c.id));
  const firstBy = new Map();
  const reasons = new Map();
  for (const c of contacts) {
    const keys = [];
    const e = normalizeEmail(c.email);
    if (e) keys.push(["email", `e:${e}`]);
    const p = normalizePhone(c.phone);
    if (p) keys.push(["phone", `p:${p}`]);
    for (const [kind, k] of keys) {
      if (firstBy.has(k)) {
        union(firstBy.get(k), c.id);
        reasons.set(c.id, new Set([...(reasons.get(c.id) || []), kind]));
        reasons.set(firstBy.get(k), new Set([...(reasons.get(firstBy.get(k)) || []), kind]));
      } else {
        firstBy.set(k, c.id);
      }
    }
  }
  const groups = new Map();
  for (const c of contacts) {
    const root = find(c.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(c);
  }
  return Array.from(groups.entries())
    .filter(([, list]) => list.length > 1)
    .map(([root, list]) => {
      const kinds = new Set();
      list.forEach((c) => (reasons.get(c.id) || []).forEach((k) => kinds.add(k)));
      const reason = kinds.has("email") && kinds.has("phone") ? "Same email and phone" : kinds.has("email") ? "Same email" : "Same phone";
      // Oldest contact first: it is the natural primary.
      const sorted = [...list].sort((a, b) => String(a.created_date || a.created_at || "").localeCompare(String(b.created_date || b.created_at || "")));
      return { key: root, reason, contacts: sorted };
    })
    .sort((a, b) => b.contacts.length - a.contacts.length);
}

export const MERGE_FIELD_LABELS = [
  ["first_name", "First Name"], ["last_name", "Last Name"], ["email", "Email"], ["phone", "Phone"],
  ["company", "Business Name"], ["job_title", "Job Title"], ["status", "Status"], ["source", "Source"],
  ["address", "Street Address"], ["city", "City"], ["state", "State"], ["postal_code", "Postal Code"],
  ["country", "Country"], ["website", "Website"], ["date_of_birth", "Date of Birth"], ["timezone", "Timezone"],
  ["assigned_to", "Assigned To"],
];

/** Default winner per field: the primary when it has a value, else the first contact that does. */
export function defaultFieldChoices(contacts, primaryId, customFieldKeys = []) {
  const primary = contacts.find((c) => c.id === primaryId) || contacts[0];
  const others = contacts.filter((c) => c.id !== primary?.id);
  const has = (v) => !(v === undefined || v === null || (typeof v === "string" && !v.trim()));
  const choices = {};
  for (const [f] of MERGE_FIELD_LABELS) {
    const owner = has(primary?.[f]) ? primary : others.find((c) => has(c[f]));
    if (owner) choices[f] = owner.id;
  }
  for (const k of customFieldKeys) {
    const owner = has(primary?.custom_fields?.[k]) ? primary : others.find((c) => has(c.custom_fields?.[k]));
    if (owner) choices[`custom_fields.${k}`] = owner.id;
  }
  return choices;
}
