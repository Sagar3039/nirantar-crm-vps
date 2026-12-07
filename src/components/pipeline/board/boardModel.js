/**
 * Pure helpers for the Opportunities board: filters, search, sort, saved-view shapes and CSV export.
 * No React and no Firestore here, so the rules are easy to read and to test.
 */
import { daysInStage, isDealStale, dealProbability, findStage, DEAL_STATUSES } from "../../../lib/pipelineOps.js";
import { isOpportunityCustomField } from "../modal/opportunityForm.js";

export const ME = "__me";
export const UNASSIGNED = "__unassigned";

// English labels: screens translate them by key (t(`board.status.${key}`, { defaultValue: label })).
export const STATUS_FILTERS = [
  { key: "open", label: "Open" }, // i18n-ignore
  { key: "won", label: "Won" }, // i18n-ignore
  { key: "lost", label: "Lost" }, // i18n-ignore
  { key: "abandoned", label: "Abandoned" }, // i18n-ignore
  { key: "all", label: "All statuses" }, // i18n-ignore
];

export const DEFAULT_FILTERS = Object.freeze({
  status: "open",
  owners: [],
  followers: [],
  tags: [],
  sources: [],
  valueMin: "",
  valueMax: "",
  createdFrom: "",
  createdTo: "",
  stageChangedFrom: "",
  stageChangedTo: "",
  expectedCloseFrom: "",
  expectedCloseTo: "",
  lostReasons: [],
  staleOnly: false,
  // stage ids of the open pipeline (GHL Filters > Stage)
  stages: [],
  custom: {},
});

const arr = (v) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x ?? "")).filter(Boolean))] : []);
const str = (v) => (v === null || v === undefined ? "" : String(v));

/** Any stored / shared filter object turned into the full shape (unknown keys dropped, bad values reset). */
export function normalizeFilters(raw) {
  const f = raw && typeof raw === "object" ? raw : {};
  const custom = {};
  if (f.custom && typeof f.custom === "object" && !Array.isArray(f.custom)) {
    for (const [k, v] of Object.entries(f.custom)) {
      if (isCustomValueActive(v)) custom[k] = v;
    }
  }
  return {
    status: STATUS_FILTERS.some((s) => s.key === f.status) ? f.status : "open",
    owners: arr(f.owners),
    followers: arr(f.followers),
    tags: arr(f.tags),
    sources: arr(f.sources),
    valueMin: str(f.valueMin),
    valueMax: str(f.valueMax),
    createdFrom: str(f.createdFrom),
    createdTo: str(f.createdTo),
    stageChangedFrom: str(f.stageChangedFrom),
    stageChangedTo: str(f.stageChangedTo),
    expectedCloseFrom: str(f.expectedCloseFrom),
    expectedCloseTo: str(f.expectedCloseTo),
    lostReasons: arr(f.lostReasons),
    staleOnly: Boolean(f.staleOnly),
    stages: arr(f.stages),
    custom,
  };
}

/* ── pipelines ─────────────────────────────────────────────────────────────────────────────────── */

const createdKey = (p) => String(p?.created_at || p?.created_date || "");

/**
 * Pipelines in the board's order: the default first, then oldest first. Pipelines made in Settings > Opportunities &
 * Pipelines used to carry only `created_date`, so sorting on created_at alone put every one of them first.
 */
export function sortPipelines(list = []) {
  return [...(list || [])].sort((a, b) =>
    (b?.is_default === true) - (a?.is_default === true)
    || createdKey(a).localeCompare(createdKey(b))
    || String(a?.name || "").localeCompare(String(b?.name || "")));
}

/* ── custom fields (CustomField docs with object_type "Opportunity") ─────────────────────────── */

/**
 * The custom fields the board can filter on: the sub-account's opportunity fields, without the ones named like a
 * built-in field ("Deal Value", "Close Date", "Stage", "Source", ... which Settings > Custom Fields creates by default).
 * The opportunity window never shows or saves those (isOpportunityCustomField), so filtering on them always emptied
 * the board.
 */
export function boardCustomFields(docs = []) {
  return (docs || [])
    .filter(isOpportunityCustomField)
    .sort((a, b) => String(a.field_name || "").localeCompare(String(b.field_name || "")));
}

/** The key part of a field's merge tag ({{opportunity.deal_value}} -> deal_value), else a slug of its name. */
export function customFieldSlug(field) {
  const m = String(field?.unique_key || "").match(/\{\{\s*[a-z_]+\.([a-z0-9_]+)\s*\}\}/i);
  if (m) return m[1];
  return String(field?.field_name || field?.name || "").toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
}

/** A deal's value for a custom field: stored by field id (current), merge-tag key or field name (older data). */
export function customFieldValue(deal, field) {
  const cf = deal?.custom_fields;
  if (!cf || typeof cf !== "object" || !field) return undefined;
  for (const key of [field.id, customFieldSlug(field), field.field_name]) {
    if (key && cf[key] !== undefined && cf[key] !== null && cf[key] !== "") return cf[key];
  }
  return undefined;
}

export function isCustomValueActive(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === "object") return Object.values(v).some((x) => x !== null && x !== undefined && String(x).trim() !== "");
  return String(v).trim() !== "";
}

function matchCustom(deal, field, want) {
  const raw = customFieldValue(deal, field);
  const type = field.field_type || "text";
  if (type === "checkbox") {
    const on = raw === true || ["true", "yes", "1", "on", "checked"].includes(String(raw ?? "").trim().toLowerCase());
    return want === "yes" ? on : !on;
  }
  if (type === "number") {
    const n = Number(raw);
    if (raw === undefined || !Number.isFinite(n)) return false;
    const min = want?.min === "" || want?.min === undefined ? null : Number(want.min);
    const max = want?.max === "" || want?.max === undefined ? null : Number(want.max);
    return (min === null || !Number.isFinite(min) || n >= min) && (max === null || !Number.isFinite(max) || n <= max);
  }
  if (type === "date") {
    const t = Date.parse(raw ?? "");
    if (!Number.isFinite(t)) return false;
    return inDateRange(t, want?.from, want?.to);
  }
  if (raw === undefined) return false;
  const values = Array.isArray(raw) ? raw.map((x) => String(x).toLowerCase()) : [String(raw).toLowerCase()];
  const w = String(want).trim().toLowerCase();
  if (type === "dropdown") return values.includes(w);
  return values.some((v) => v.includes(w));
}

/* ── dates ─────────────────────────────────────────────────────────────────────────────────────── */

/** "2026-11-16" -> start of that day in local time (ms), or null. */
export function dayStart(ymd) {
  if (!ymd) return null;
  const t = Date.parse(`${ymd}T00:00:00`);
  return Number.isFinite(t) ? t : null;
}

function inDateRange(t, from, to) {
  const a = dayStart(from);
  const b = dayStart(to);
  if (a !== null && t < a) return false;
  if (b !== null && t >= b + 24 * 60 * 60 * 1000) return false;
  return true;
}

const ts = (v) => {
  const t = Date.parse(v || "");
  return Number.isFinite(t) ? t : null;
};
export const createdAt = (d) => ts(d?.created_at || d?.created_date);

/* ── filtering / search ────────────────────────────────────────────────────────────────────────── */

export function countActiveFilters(filters) {
  const f = normalizeFilters(filters);
  let n = 0;
  if (f.status !== "open") n++;
  if (f.owners.length) n++;
  if (f.followers.length) n++;
  if (f.tags.length) n++;
  if (f.sources.length) n++;
  if (f.valueMin !== "" || f.valueMax !== "") n++;
  if (f.createdFrom || f.createdTo) n++;
  if (f.stageChangedFrom || f.stageChangedTo) n++;
  if (f.expectedCloseFrom || f.expectedCloseTo) n++;
  if (f.lostReasons.length) n++;
  if (f.staleOnly) n++;
  if (f.stages.length) n++;
  n += Object.keys(f.custom).length;
  return n;
}

/**
 * Deals matching the filters. ctx: { uid (for "Me"), stages (for stale), customFields, now }.
 * Owner / follower / tag / source lists match ANY of the picked values.
 */
export function applyFilters(deals, filters, { uid = null, stages = [], customFields = [], now = Date.now() } = {}) {
  const f = normalizeFilters(filters);
  const owners = new Set(f.owners.map((o) => (o === ME ? uid : o)).filter(Boolean));
  const wantUnassigned = f.owners.includes(UNASSIGNED);
  const followers = new Set(f.followers.map((o) => (o === ME ? uid : o)).filter(Boolean));
  const tags = new Set(f.tags.map((t) => t.toLowerCase()));
  const sources = new Set(f.sources.map((s) => s.toLowerCase()));
  const stageIds = new Set(f.stages);
  const vMin = f.valueMin === "" ? null : Number(f.valueMin);
  const vMax = f.valueMax === "" ? null : Number(f.valueMax);
  const customRules = Object.entries(f.custom)
    .map(([id, want]) => [customFields.find((cf) => cf.id === id), want])
    .filter(([field]) => field);

  return deals.filter((d) => {
    const status = String(d.status || "open").toLowerCase();
    if (f.status !== "all" && status !== f.status) return false;
    if (owners.size || wantUnassigned) {
      const owner = d.owner_id || null;
      if (!((owner && owners.has(owner)) || (!owner && wantUnassigned))) return false;
    }
    if (followers.size) {
      const list = Array.isArray(d.follower_ids) ? d.follower_ids : [];
      if (!list.some((id) => followers.has(id))) return false;
    }
    if (tags.size) {
      const list = Array.isArray(d.tags) ? d.tags : [];
      if (!list.some((t) => tags.has(String(t).toLowerCase()))) return false;
    }
    if (sources.size && !sources.has(String(d.source || "").trim().toLowerCase())) return false;
    if (stageIds.size && !stageIds.has(String(d.stage_id || ""))) return false;
    const value = Number(d.value) || 0;
    if (vMin !== null && Number.isFinite(vMin) && value < vMin) return false;
    if (vMax !== null && Number.isFinite(vMax) && value > vMax) return false;
    if (f.createdFrom || f.createdTo) {
      const t = createdAt(d);
      if (t === null || !inDateRange(t, f.createdFrom, f.createdTo)) return false;
    }
    if (f.stageChangedFrom || f.stageChangedTo) {
      const t = ts(d.last_stage_change) ?? createdAt(d);
      if (t === null || !inDateRange(t, f.stageChangedFrom, f.stageChangedTo)) return false;
    }
    if (f.expectedCloseFrom || f.expectedCloseTo) {
      const t = ts(d.expected_close_date || d.expectedCloseDate);
      if (t === null || !inDateRange(t, f.expectedCloseFrom, f.expectedCloseTo)) return false;
    }
    if (f.lostReasons.length) {
      const lr = String(d.lost_reason || d.lostReason || "").trim().toLowerCase();
      if (!f.lostReasons.some((r) => r.toLowerCase() === lr)) return false;
    }
    if (f.staleOnly && !isDealStale(d, stages, now)) return false;
    for (const [field, want] of customRules) {
      if (!matchCustom(d, field, want)) return false;
    }
    return true;
  });
}

const digits = (v) => String(v || "").replace(/\D/g, "");

/**
 * Free-text search over title, contact name / email / phone / company, tags and source. Every word must match
 * somewhere. A query that looks like a phone number is compared digits-only ("(555) 010-0199" finds "+15550100199").
 */
export function searchDeals(deals, q) {
  const query = String(q || "").trim().toLowerCase();
  if (!query) return deals;
  const qDigits = digits(query);
  const phoneLike = /^[+\d\s().-]+$/.test(query) && qDigits.length >= 3;
  const terms = query.split(/\s+/).filter(Boolean);
  return deals.filter((d) => {
    if (phoneLike && digits(d.contact_phone).includes(qDigits)) return true;
    const hay = [
      d.title, d.contact_name, d.contact_email, d.contact_phone, d.contact_company, d.source,
      ...(Array.isArray(d.tags) ? d.tags : []),
    ].filter(Boolean).join(" \u0001 ").toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

/* ── sorting ───────────────────────────────────────────────────────────────────────────────────── */

export const DEFAULT_SORT = Object.freeze({ key: "created", dir: "desc" });

export const SORT_PRESETS = [
  { id: "created_desc", label: "Newest first", sort: { key: "created", dir: "desc" } }, // i18n-ignore
  { id: "created_asc", label: "Oldest first", sort: { key: "created", dir: "asc" } }, // i18n-ignore
  { id: "updated_desc", label: "Recently updated", sort: { key: "updated", dir: "desc" } }, // i18n-ignore
  { id: "value_desc", label: "Highest value", sort: { key: "value", dir: "desc" } }, // i18n-ignore
  { id: "value_asc", label: "Lowest value", sort: { key: "value", dir: "asc" } }, // i18n-ignore
  { id: "name_asc", label: "Name (A to Z)", sort: { key: "name", dir: "asc" } }, // i18n-ignore
  { id: "days_in_stage_desc", label: "Longest in stage", sort: { key: "days_in_stage", dir: "desc" } }, // i18n-ignore
];

export const SORT_KEY_LABELS = {
  created: "Created",
  updated: "Last updated",
  value: "Value",
  name: "Name",
  days_in_stage: "Days in stage",
  contact: "Contact",
  stage: "Stage",
  status: "Status",
  owner: "Owner",
  source: "Source",
};

export function normalizeSort(raw) {
  const key = raw && SORT_KEY_LABELS[raw.key] ? raw.key : DEFAULT_SORT.key;
  const dir = raw?.dir === "asc" || raw?.dir === "desc" ? raw.dir : DEFAULT_SORT.dir;
  return { key, dir };
}

/** The sort order in words. `t` (the "pipeline" namespace's) gives it in the person's language; without it, English. */
export function sortLabel(sort, t = null) {
  const s = normalizeSort(sort);
  const preset = SORT_PRESETS.find((p) => p.sort.key === s.key && p.sort.dir === s.dir);
  if (preset) return t ? t(`board.sort.${preset.id}`, { defaultValue: preset.label }) : preset.label;
  const key = t ? t(`board.sort_key.${s.key}`, { defaultValue: SORT_KEY_LABELS[s.key] }) : SORT_KEY_LABELS[s.key];
  if (t) return t(s.dir === "asc" ? "board.sort_asc" : "board.sort_desc", { key });
  return `${key} (${s.dir === "asc" ? "ascending" : "descending"})`; // i18n-ignore: English without t
}

/** A copy of `deals` in the given order. Empty values always sort last; ties keep newest first. */
export function sortDeals(deals, sort, { stages = [], now = Date.now() } = {}) {
  const { key, dir } = normalizeSort(sort);
  const text = (v) => {
    const s = String(v ?? "").trim().toLowerCase();
    return s || null;
  };
  const stageIndex = (d) => {
    const st = findStage(d, stages);
    return st ? stages.indexOf(st) : null;
  };
  const get = {
    created: (d) => createdAt(d),
    updated: (d) => ts(d.updated_at) ?? createdAt(d),
    value: (d) => Number(d.value) || 0,
    name: (d) => text(d.title),
    days_in_stage: (d) => daysInStage(d, now),
    contact: (d) => text(d.contact_name),
    stage: (d) => stageIndex(d),
    status: (d) => DEAL_STATUSES.indexOf(String(d.status || "open").toLowerCase()),
    owner: (d) => text(d.owner_name),
    source: (d) => text(d.source),
  }[key];
  const sign = dir === "asc" ? 1 : -1;
  return deals
    .map((d) => ({ d, v: get(d), c: createdAt(d) ?? 0 }))
    .sort((a, b) => {
      const av = a.v;
      const bv = b.v;
      if (av === null && bv === null) return b.c - a.c;
      if (av === null) return 1;
      if (bv === null) return -1;
      const cmp = typeof av === "string" ? av.localeCompare(bv) : av - bv;
      return cmp !== 0 ? cmp * sign : b.c - a.c;
    })
    .map((x) => x.d);
}

/* ── board columns ─────────────────────────────────────────────────────────────────────────────── */

/**
 * Deals grouped by stage id (in the order given). A deal whose stage no longer exists goes to the first stage so it is
 * never invisible. Each column: { stage, deals, count, total, weighted }.
 */
export function groupByStage(deals, stages) {
  const cols = new Map(stages.map((s) => [s.id, { stage: s, deals: [], count: 0, total: 0, weighted: 0 }]));
  const first = stages[0] ? cols.get(stages[0].id) : null;
  for (const d of deals) {
    const st = findStage(d, stages);
    const col = (st && cols.get(st.id)) || first;
    if (!col) continue;
    const value = Number(d.value) || 0;
    col.deals.push(d);
    col.count += 1;
    col.total += value;
    col.weighted += (value * dealProbability(d, stages)) / 100;
  }
  return cols;
}

/* ── active-filter chips ───────────────────────────────────────────────────────────────────────── */

/**
 * One chip per active filter: { id, label, clear(filters) -> filters }.
 * ctx: { assigneesById: Map, customFields }.
 */
export function filterChips(filters, { assigneesById = new Map(), customFields = [], stages = [], t = null, formatDay = null } = {}) {
  const f = normalizeFilters(filters);
  // English unless the screen passes its t ("pipeline" namespace): L(key, english, values)
  const L = (key, en, values = {}) => (t ? t(`board.chips.${key}`, { ...values, defaultValue: en }) : en.replace(/\{\{(\w+)\}\}/g, (_, k) => values[k] ?? ""));
  const name = (id) => (id === ME ? L("me", "Me") : id === UNASSIGNED ? L("unassigned", "Unassigned") : assigneesById.get(id)?.name || L("former_member", "Former team member"));
  const list = (values) => (values.length > 2 ? `${values.slice(0, 2).join(", ")} +${values.length - 2}` : values.join(", "));
  const day = (v) => {
    const ms = dayStart(v);
    if (ms === null) return v;
    return formatDay ? formatDay(ms) : new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  };
  const range = (a, b) => (a && b ? L("range", "{{from}} to {{to}}", { from: day(a), to: day(b) }) : a ? L("from", "from {{from}}", { from: day(a) }) : L("until", "until {{to}}", { to: day(b) }));
  const chips = [];
  const set = (patch) => (cur) => ({ ...normalizeFilters(cur), ...patch });
  if (f.status !== "open") {
    chips.push({ id: "status", label: L("status", "Status: {{value}}", { value: t ? t(`board.status.${f.status}`, { defaultValue: STATUS_FILTERS.find((s) => s.key === f.status)?.label }) : STATUS_FILTERS.find((s) => s.key === f.status)?.label }), clear: set({ status: "open" }) });
  }
  if (f.owners.length) chips.push({ id: "owners", label: L("owner", "Owner: {{value}}", { value: list(f.owners.map(name)) }), clear: set({ owners: [] }) });
  if (f.followers.length) chips.push({ id: "followers", label: L("follower", "Follower: {{value}}", { value: list(f.followers.map(name)) }), clear: set({ followers: [] }) });
  if (f.tags.length) chips.push({ id: "tags", label: L("tag", "Tag: {{value}}", { value: list(f.tags) }), clear: set({ tags: [] }) });
  if (f.sources.length) chips.push({ id: "sources", label: L("source", "Source: {{value}}", { value: list(f.sources) }), clear: set({ sources: [] }) });
  if (f.valueMin !== "" || f.valueMax !== "") {
    const label = f.valueMin !== "" && f.valueMax !== "" ? L("range", "{{from}} to {{to}}", { from: f.valueMin, to: f.valueMax }) : f.valueMin !== "" ? L("at_least", "at least {{value}}", { value: f.valueMin }) : L("at_most", "at most {{value}}", { value: f.valueMax });
    chips.push({ id: "value", label: L("value", "Value: {{value}}", { value: label }), clear: set({ valueMin: "", valueMax: "" }) });
  }
  if (f.createdFrom || f.createdTo) chips.push({ id: "created", label: L("created", "Created {{range}}", { range: range(f.createdFrom, f.createdTo) }), clear: set({ createdFrom: "", createdTo: "" }) });
  if (f.stageChangedFrom || f.stageChangedTo) {
    chips.push({ id: "stageChanged", label: L("stage_changed", "Stage changed {{range}}", { range: range(f.stageChangedFrom, f.stageChangedTo) }), clear: set({ stageChangedFrom: "", stageChangedTo: "" }) });
  }
  if (f.staleOnly) chips.push({ id: "stale", label: L("stale", "Stale only"), clear: set({ staleOnly: false }) });
  if (f.stages.length) {
    const stageName = (id) => stages.find((st) => st.id === id)?.name || L("removed_stage", "Removed stage");
    chips.push({ id: "stages", label: L("stage", "Stage: {{value}}", { value: list(f.stages.map(stageName)) }), clear: set({ stages: [] }) });
  }
  for (const [id, want] of Object.entries(f.custom)) {
    const field = customFields.find((cf) => cf.id === id);
    const label = field?.field_name || L("custom_field", "Custom field");
    let text;
    if (typeof want === "object") {
      const a = want.min ?? want.from ?? "";
      const b = want.max ?? want.to ?? "";
      text = field?.field_type === "date" ? range(a, b) : a !== "" && b !== "" ? L("range", "{{from}} to {{to}}", { from: a, to: b }) : a !== "" ? L("at_least", "at least {{value}}", { value: a }) : L("at_most", "at most {{value}}", { value: b });
    } else {
      text = want === "yes" && field?.field_type === "checkbox" ? L("checked", "checked") : want === "no" && field?.field_type === "checkbox" ? L("not_checked", "not checked") : `"${want}"`;
    }
    chips.push({
      id: `custom:${id}`,
      label: `${label}: ${text}`,
      clear: (cur) => {
        const n = normalizeFilters(cur);
        const custom = { ...n.custom };
        delete custom[id];
        return { ...n, custom };
      },
    });
  }
  return chips;
}

/* ── CSV export ────────────────────────────────────────────────────────────────────────────────── */

/** One CSV cell. Text that a spreadsheet would run as a formula (= + - @, tab, CR) is prefixed with a quote. */
export function csvCell(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

const pad = (n) => String(n).padStart(2, "0");
/** ISO -> "2026-11-16 14:05" in the browser's time zone; date-only strings stay as they are. */
export function csvDate(v, { withTime = true } = {}) {
  if (!v) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return String(v);
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return withTime ? `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
}

export const CSV_HEADERS = [
  "Opportunity Name", "Contact Name", "Contact Email", "Contact Phone", "Company", "Owner", "Pipeline", "Stage",
  "Status", "Value", "Currency", "Probability (%)", "Source", "Tags", "Lost Reason", "Created", "Last Stage Change",
  "Close Date",
];

/**
 * CSV text (UTF-8 BOM, CRLF) for the given deals. ctx: { pipelinesById: Map(id -> pipeline with stages),
 * assigneesById: Map, currency (sub-account default), fallbackPipeline (the pipeline the board shows deals without a
 * pipeline in: the default one; their Pipeline, Stage and Probability come from it) }.
 */
export function buildDealsCsv(deals, { pipelinesById = new Map(), assigneesById = new Map(), currency = "USD", fallbackPipeline = null } = {}) {
  const rows = deals.map((d) => {
    const pipeline = pipelinesById.get(d.pipeline_id) || (d.pipeline_id ? null : fallbackPipeline);
    const stages = pipeline?.stages || [];
    const stage = findStage(d, stages);
    const status = String(d.status || "open").toLowerCase();
    return [
      d.title || "",
      d.contact_name || "",
      d.contact_email || "",
      d.contact_phone || "",
      d.contact_company || "",
      d.owner_name || assigneesById.get(d.owner_id)?.name || "",
      pipeline?.name || "",
      stage?.name || d.stage || "",
      status.charAt(0).toUpperCase() + status.slice(1),
      Number(d.value) || 0,
      d.currency || currency,
      dealProbability(d, stages),
      d.source || "",
      Array.isArray(d.tags) ? d.tags.join("; ") : "",
      status === "lost" ? [d.lost_reason, d.lost_note].filter(Boolean).join(" - ") : "",
      csvDate(d.created_at || d.created_date),
      csvDate(d.last_stage_change),
      csvDate(d.close_date, { withTime: false }),
    ].map(csvCell).join(",");
  });
  return String.fromCharCode(0xfeff) + [CSV_HEADERS.map(csvCell).join(","), ...rows].join("\r\n");
}

/** Saves text as a file in the browser. */
export function downloadTextFile(filename, text, type = "text/csv;charset=utf-8") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function slugForFile(name) {
  return String(name || "opportunities").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "opportunities";
}
