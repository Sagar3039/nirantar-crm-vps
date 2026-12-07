/**
 * Pure opportunity maths for the Forecast tab, the reports and the dashboards. No imports (no Firebase, no "@/"), so
 * Node tests can load it (tests/forecast-math.test.js). The stage helpers mirror src/lib/pipelineOps.js (findStage,
 * dealProbability, daysInStage, isDealStale), which imports Firebase and so cannot be loaded here.
 *
 * Rules every screen shares:
 *   - won / lost figures are counted on the day the deal was CLOSED (won_at / lost_at / last_status_change, then
 *     updated_at), never on the day it was created; close_date is only the EXPECTED close date.
 *   - win rate = won / (won + lost). Abandoned deals are left out of it and shown on their own.
 *   - stages are matched by stage_id first, then by name (older deals), in the pipeline's stage order.
 */

const DAY = 24 * 60 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/* ------------------------------------------------------------------ dates ------------------------------------------------------------------ */

/** Anything date-like (ISO string, Date, Firestore Timestamp, epoch number) -> Date, or null. */
export function toDate(v) {
  if (v === undefined || v === null || v === "") return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === "object") {
    if (typeof v.toDate === "function") return toDate(v.toDate());
    if (typeof v.seconds === "number") return new Date(v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6));
    if (typeof v._seconds === "number") return new Date(v._seconds * 1000);
    return null;
  }
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * A calendar day such as a deal's close_date ("YYYY-MM-DD") as a local Date, so it shows the day that was picked.
 * `new Date("2026-11-22")` is UTC midnight, which is the 21st anywhere west of UTC. Other values go through toDate.
 */
export function calendarDate(v) {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.trim())) {
    const [y, m, d] = v.trim().split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  return toDate(v);
}

const firstDate = (rec, fields) => {
  if (!rec) return null;
  for (const f of fields) {
    const d = toDate(rec[f]);
    if (d) return d;
  }
  return null;
};

export const DEAL_CREATED_FIELDS = ["created_at", "created_date", "createdAt", "date_added"];

/** When the deal was created. */
export function dealCreatedAt(deal) {
  return firstDate(deal, DEAL_CREATED_FIELDS);
}

/** Lower-case status, anything unknown counts as open. */
export function statusOf(deal) {
  const s = String(deal?.status || "open").toLowerCase();
  return s === "won" || s === "lost" || s === "abandoned" ? s : "open";
}

/**
 * When a won / lost / abandoned deal was closed: won_at (won) or lost_at (lost, abandoned), then last_status_change,
 * closed_at, updated_at, and finally the created date for very old deals. Null for open deals.
 */
export function dealClosedAt(deal) {
  const s = statusOf(deal);
  if (s === "open") return null;
  const own = s === "won" ? ["won_at"] : ["lost_at"];
  return firstDate(deal, [...own, "last_status_change", "closed_at", "updated_at", "updated_date", ...DEAL_CREATED_FIELDS]);
}

export function inRange(date, range) {
  if (!range || (!range.from && !range.to)) return true;
  if (!date) return false;
  if (range.from && date < range.from) return false;
  if (range.to && date > range.to) return false;
  return true;
}

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const endOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);

export const FORECAST_RANGES = [
  { key: "month", label: "This month" }, // i18n-ignore: English fallback, shown via pipeline:forecast.ranges
  { key: "30d", label: "Last 30 days" }, // i18n-ignore: English fallback, shown via pipeline:forecast.ranges
  { key: "90d", label: "Last 90 days" }, // i18n-ignore: English fallback, shown via pipeline:forecast.ranges
  { key: "quarter", label: "This quarter" }, // i18n-ignore: English fallback, shown via pipeline:forecast.ranges
  { key: "year", label: "This year" }, // i18n-ignore: English fallback, shown via pipeline:forecast.ranges
  { key: "all", label: "All time" }, // i18n-ignore: English fallback, shown via pipeline:forecast.ranges
  { key: "custom", label: "Custom dates" }, // i18n-ignore: English fallback, shown via pipeline:forecast.ranges
];

const parseDay = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

/** { from: Date|null, to: Date|null } for a preset key (custom uses "YYYY-MM-DD" strings). */
export function resolveForecastRange(key, { from, to } = {}, now = new Date()) {
  switch (key) {
    case "month": return { from: new Date(now.getFullYear(), now.getMonth(), 1), to: endOfDay(now) };
    case "30d": return { from: startOfDay(new Date(now.getTime() - 29 * DAY)), to: endOfDay(now) };
    case "90d": return { from: startOfDay(new Date(now.getTime() - 89 * DAY)), to: endOfDay(now) };
    case "quarter": return { from: new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1), to: endOfDay(now) };
    case "year": return { from: new Date(now.getFullYear(), 0, 1), to: endOfDay(now) };
    case "custom": {
      const f = parseDay(from);
      const t = parseDay(to);
      return { from: f ? startOfDay(f) : null, to: t ? endOfDay(t) : null };
    }
    default: return { from: null, to: null };
  }
}

export const monthKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
export const monthLabel = (key) => {
  const [y, m] = String(key).split("-");
  return `${MONTHS[Number(m) - 1] || "?"} ${y}`;
};

/** Month keys from `from` to `to` (inclusive), oldest first, at most `cap`. */
export function monthsBetween(from, to, cap = 60) {
  if (!from || !to || from > to) return [];
  const out = [];
  const cur = new Date(from.getFullYear(), from.getMonth(), 1);
  while (cur <= to && out.length < cap) {
    out.push(monthKey(cur));
    cur.setMonth(cur.getMonth() + 1);
  }
  return out;
}

/* ------------------------------------------------------------------ stages ------------------------------------------------------------------ */

/** Default win probability for a stage by its position: 10% .. 90%. Same as pipelineOps. */
export function defaultStageProbability(index, count) {
  if (count <= 1) return 50;
  return Math.round(10 + (80 * index) / (count - 1));
}

/**
 * A pipeline's stages ready for charts: objects (older pipelines stored plain names), sorted by `order`, with
 * probability (default by position), show_in_funnel / show_in_pie (default true). Ids are kept as stored (no new
 * ids are made up, so stages without an id match deals by name).
 */
export function prepareStages(stages = []) {
  const list = (Array.isArray(stages) ? stages : [])
    .filter(Boolean)
    .map((s, i) => ({ s: typeof s === "string" ? { name: s } : s, i }))
    .sort((a, b) => {
      const ao = Number.isFinite(Number(a.s.order)) && a.s.order !== null && a.s.order !== "" ? Number(a.s.order) : a.i;
      const bo = Number.isFinite(Number(b.s.order)) && b.s.order !== null && b.s.order !== "" ? Number(b.s.order) : b.i;
      return ao - bo || a.i - b.i;
    })
    .map(({ s }) => s);
  return list.map((s, i) => {
    const p = Number(s.probability);
    const rot = Number(s.rot_days);
    return {
      ...s,
      id: s.id ? String(s.id) : null,
      name: String(s.name || `Stage ${i + 1}`).trim(),
      order: i,
      probability: s.probability !== null && s.probability !== undefined && s.probability !== "" && Number.isFinite(p)
        ? Math.min(100, Math.max(0, p))
        : defaultStageProbability(i, list.length),
      rot_days: Number.isFinite(rot) && rot > 0 ? rot : null,
      show_in_funnel: s.show_in_funnel !== false,
      show_in_pie: s.show_in_pie !== false,
    };
  });
}

/** The stage a deal is in: by stage_id first, then by name (older deals), else null. */
export function findStage(deal, stages = []) {
  if (!deal || !stages.length) return null;
  if (deal.stage_id) {
    const byId = stages.find((s) => s.id && s.id === deal.stage_id);
    if (byId) return byId;
  }
  const name = String(deal.stage || "").trim().toLowerCase();
  return name ? stages.find((s) => String(s.name || "").trim().toLowerCase() === name) || null : null;
}

const findStageByName = (name, stages) => {
  const n = String(name || "").trim().toLowerCase();
  return n ? stages.find((s) => String(s.name || "").trim().toLowerCase() === n) || null : null;
};

/** Win probability 0-100: won 100, lost / abandoned 0, else the deal's own, else its stage's, else by position. */
export function dealProbability(deal, stages = []) {
  const s = statusOf(deal);
  if (s === "won") return 100;
  if (s === "lost" || s === "abandoned") return 0;
  if (typeof deal?.probability === "number" && Number.isFinite(deal.probability)) return deal.probability;
  const stage = findStage(deal, stages);
  if (stage && typeof stage.probability === "number" && Number.isFinite(stage.probability)) return stage.probability;
  const i = stage ? stages.indexOf(stage) : 0;
  return defaultStageProbability(Math.max(0, i), stages.length || 1);
}

/** Whole days since the deal entered its current stage (falls back to created). */
export function daysInStage(deal, now = Date.now()) {
  const since = toDate(deal?.last_stage_change) || dealCreatedAt(deal);
  const t = now instanceof Date ? now.getTime() : now;
  return since ? Math.max(0, Math.floor((t - since.getTime()) / DAY)) : 0;
}

/** True when an open deal has sat in its stage longer than the stage's rot_days. */
export function isDealStale(deal, stages = [], now = Date.now()) {
  if (statusOf(deal) !== "open") return false;
  const stage = findStage(deal, stages);
  return Boolean(stage?.rot_days) && daysInStage(deal, now) > stage.rot_days;
}

/* ------------------------------------------------------------------ helpers ------------------------------------------------------------------ */

export const dealValue = (d) => {
  const n = Number(d?.value);
  return Number.isFinite(n) ? n : 0;
};

const sum = (rows, fn = dealValue) => rows.reduce((t, r) => t + (Number(fn(r)) || 0), 0);
const pct1 = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

/** Deals of one pipeline: its own deals, plus deals without a pipeline when it is the default pipeline. */
export function dealsOfPipeline(deals, pipeline, { isDefault = Boolean(pipeline?.is_default) } = {}) {
  if (!pipeline) return [];
  return (deals || []).filter((d) => (d?.pipeline_id ? d.pipeline_id === pipeline.id : isDefault));
}

/** The pipeline a dashboard shows first: the default one, else the first. */
export function defaultPipelineOf(pipelines = []) {
  const list = (pipelines || []).filter((p) => p && !p.deleted_at);
  return list.find((p) => p.is_default === true) || list[0] || null;
}

/**
 * Groups rows by `keyOf(row)` -> [{ key, name, count, value }] sorted by value, then count (largest first).
 * `nameOf(key, row)` gives the label.
 */
export function groupDeals(rows, keyOf, nameOf = (k) => k) {
  const map = new Map();
  for (const r of rows || []) {
    const key = keyOf(r);
    if (!map.has(key)) map.set(key, { key, name: nameOf(key, r), count: 0, value: 0 });
    const g = map.get(key);
    g.count++;
    g.value += dealValue(r);
  }
  return [...map.values()].sort((a, b) => b.value - a.value || b.count - a.count || String(a.name).localeCompare(String(b.name)));
}

const clean = (v) => (v === undefined || v === null ? "" : String(v).trim());

/** Closed deals of one status whose close date falls in the range. */
export function closedInRange(deals, status, range) {
  return (deals || []).filter((d) => statusOf(d) === status && inRange(dealClosedAt(d), range));
}

/** Deals created in the range. */
export function createdInRange(deals, range) {
  return (deals || []).filter((d) => inRange(dealCreatedAt(d), range));
}

/**
 * Won / lost / abandoned totals for a period, by close date. Win rate (percent, one decimal, null when nothing was
 * decided) leaves abandoned deals out.
 */
export function outcomeTotals(deals, range = null) {
  const won = closedInRange(deals, "won", range);
  const lost = closedInRange(deals, "lost", range);
  const abandoned = closedInRange(deals, "abandoned", range);
  return {
    won: { count: won.length, value: sum(won) },
    lost: { count: lost.length, value: sum(lost) },
    abandoned: { count: abandoned.length, value: sum(abandoned) },
    winRate: pct1(won.length, won.length + lost.length),
  };
}

/** Open deals right now: count, value and value weighted by each deal's win probability. */
export function openTotals(deals, stages = []) {
  const open = (deals || []).filter((d) => statusOf(d) === "open");
  return {
    count: open.length,
    value: sum(open),
    weighted: Math.round(sum(open, (d) => (dealValue(d) * dealProbability(d, stages)) / 100) * 100) / 100,
  };
}

/** Average whole days from created to won for won deals (null when none has both dates). */
export function averageDaysToClose(wonDeals) {
  const spans = [];
  for (const d of wonDeals || []) {
    const c = dealCreatedAt(d);
    const w = dealClosedAt(d);
    if (c && w && w >= c) spans.push((w - c) / DAY);
  }
  return spans.length ? Math.round((spans.reduce((a, b) => a + b, 0) / spans.length) * 10) / 10 : null;
}

/* ------------------------------------------------------------------ stage history ------------------------------------------------------------------ */

const STAGE_MOVE_RE = /stage changed(?: from "([^"]*)")? to "([^"]*)"/i;
const MOVED_BACK_RE = /moved back to "([^"]*)"/i;

/**
 * A stage move from an Activity entry (type "opportunity", deal_id): { dealId, at, fromId, from, toId, to } or null.
 * Reads structured fields when present (from_stage_id / to_stage_id / from_stage / to_stage), else the board's
 * description text ('Stage changed from "A" to "B"', 'Moved back to "A"').
 */
export function parseStageMove(activity) {
  if (!activity?.deal_id) return null;
  const at = firstDate(activity, ["created_date", "created_at", "timestamp"]);
  if (!at) return null;
  if (activity.to_stage_id || activity.to_stage) {
    return {
      dealId: String(activity.deal_id), at,
      fromId: activity.from_stage_id || null, from: activity.from_stage || null,
      toId: activity.to_stage_id || null, to: activity.to_stage || null,
    };
  }
  const text = `${activity.description || ""}`;
  let m = STAGE_MOVE_RE.exec(text);
  if (m) return { dealId: String(activity.deal_id), at, fromId: null, from: m[1] || null, toId: null, to: m[2] };
  m = MOVED_BACK_RE.exec(text);
  if (m) return { dealId: String(activity.deal_id), at, fromId: null, from: null, toId: null, to: m[1] };
  return null;
}

/** Activity entries -> Map(dealId -> moves sorted oldest first). */
export function stageMovesByDeal(activities = []) {
  const map = new Map();
  for (const a of activities || []) {
    const mv = parseStageMove(a);
    if (!mv) continue;
    if (!map.has(mv.dealId)) map.set(mv.dealId, []);
    map.get(mv.dealId).push(mv);
  }
  for (const list of map.values()) list.sort((a, b) => a.at - b.at);
  return map;
}

/**
 * Average days spent in each stage. Every deal adds the stay in its current stage (until it closed, or until now when
 * still open); deals with logged moves (`moves`: stageMovesByDeal) add each earlier stay too.
 * Returns { rows: [{ id, name, color, avgDays, samples }], source: "history" | "current" }.
 */
export function timeInStage(deals, stages = [], { moves = null, now = Date.now() } = {}) {
  const t = now instanceof Date ? now.getTime() : now;
  const acc = new Map(stages.map((s) => [s, []]));
  const add = (stage, ms) => {
    if (stage && acc.has(stage) && Number.isFinite(ms) && ms >= 0) acc.get(stage).push(ms / DAY);
  };
  const stageOf = (id, name) => (id ? stages.find((s) => s.id === id) : null) || findStageByName(name, stages);
  let usedHistory = false;

  for (const d of deals || []) {
    const current = findStage(d, stages);
    const closed = dealClosedAt(d);
    const end = closed ? closed.getTime() : t;
    const list = moves?.get(String(d.id)) || [];
    let currentStart = toDate(d.last_stage_change) || dealCreatedAt(d);

    if (list.length) {
      usedHistory = true;
      let at = dealCreatedAt(d);
      let stage = stageOf(list[0].fromId, list[0].from);
      for (const mv of list) {
        if (at && stage) add(stage, mv.at - at);
        stage = stageOf(mv.toId, mv.to);
        at = mv.at;
      }
      if (!currentStart || (at && at > currentStart)) currentStart = at;
    }
    if (current && currentStart) add(current, end - currentStart.getTime());
  }

  const rows = stages.map((s) => {
    const xs = acc.get(s) || [];
    return {
      id: s.id, name: s.name, color: s.color || null,
      avgDays: xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null,
      samples: xs.length,
    };
  });
  return { rows, source: usedHistory ? "history" : "current" };
}

/* ------------------------------------------------------------------ funnel ------------------------------------------------------------------ */

/** Open deals per stage (stages with show_in_funnel), plus open deals whose stage is unknown. */
export function stageFunnel(deals, stages = []) {
  const open = (deals || []).filter((d) => statusOf(d) === "open");
  const rows = stages.map((s) => ({ id: s.id, name: s.name, color: s.color || null, probability: s.probability, show_in_funnel: s.show_in_funnel !== false, show_in_pie: s.show_in_pie !== false, count: 0, value: 0, weighted: 0 }));
  const unstaged = { count: 0, value: 0 };
  for (const d of open) {
    const st = findStage(d, stages);
    const i = st ? stages.indexOf(st) : -1;
    if (i < 0) {
      unstaged.count++;
      unstaged.value += dealValue(d);
      continue;
    }
    rows[i].count++;
    rows[i].value += dealValue(d);
    rows[i].weighted += (dealValue(d) * dealProbability(d, stages)) / 100;
  }
  for (const r of rows) r.weighted = Math.round(r.weighted * 100) / 100;
  return { funnel: rows.filter((r) => r.show_in_funnel), pie: rows.filter((r) => r.show_in_pie && r.count > 0), unstaged };
}

/**
 * Stage-to-stage conversion for a group of deals (usually those created in the period): how many reached each funnel
 * stage and what share of them reached the next one, ending with "Won". A won deal reached every stage; any other
 * deal reached the stage it is in now (or the furthest stage seen in its logged moves).
 */
export function stageConversion(deals, stages = [], { moves = null } = {}) {
  const funnelStages = stages.filter((s) => s.show_in_funnel !== false);
  const reached = new Array(stages.length).fill(0);
  let won = 0;
  for (const d of deals || []) {
    const s = statusOf(d);
    let furthest;
    if (s === "won") {
      furthest = stages.length - 1;
      won++;
    } else {
      const st = findStage(d, stages);
      furthest = st ? stages.indexOf(st) : 0;
      for (const mv of moves?.get(String(d.id)) || []) {
        const to = (mv.toId ? stages.find((x) => x.id === mv.toId) : null) || findStageByName(mv.to, stages);
        if (to) furthest = Math.max(furthest, stages.indexOf(to));
      }
    }
    for (let i = 0; i <= furthest && i < reached.length; i++) reached[i]++;
  }
  const rows = funnelStages.map((st, k) => {
    const i = stages.indexOf(st);
    const next = funnelStages[k + 1];
    const toCount = next ? reached[stages.indexOf(next)] : won;
    return { from: st.name, to: next ? next.name : "Won", fromCount: reached[i], toCount, pct: pct1(toCount, reached[i]) };
  });
  return { rows, total: (deals || []).length, won };
}

/* ------------------------------------------------------------------ breakdowns ------------------------------------------------------------------ */

/** Lost deals of the period by reason: [{ name, count, value }]. */
export function lostReasonBreakdown(lostDeals) {
  return groupDeals(lostDeals, (d) => clean(d.lost_reason).toLowerCase() || "__none", (k, d) => (k === "__none" ? "No reason given" : clean(d.lost_reason)))
    .sort((a, b) => b.count - a.count || b.value - a.value);
}

/** Won deals of the period by source: [{ name, count, value }]. */
export function sourceBreakdown(wonDeals) {
  return groupDeals(wonDeals, (d) => clean(d.source).toLowerCase() || "__none", (k, d) => (k === "__none" ? "No source" : clean(d.source)));
}

/**
 * Leaderboard by owner: won count / value and lost count in the period (by close date), open count / value now,
 * win rate. `ownerNames` maps uid -> name (falls back to the deal's owner_name).
 */
export function ownerLeaderboard(deals, range = null, ownerNames = {}) {
  const map = new Map();
  const row = (d) => {
    const id = clean(d.owner_id) || "__none";
    if (!map.has(id)) {
      map.set(id, { id, name: id === "__none" ? "Unassigned" : ownerNames[id] || clean(d.owner_name) || "Team member", won: 0, wonValue: 0, lost: 0, open: 0, openValue: 0 });
    } else if (id !== "__none" && map.get(id).name === "Team member" && clean(d.owner_name)) {
      map.get(id).name = clean(d.owner_name);
    }
    return map.get(id);
  };
  for (const d of deals || []) {
    const s = statusOf(d);
    if (s === "open") {
      const r = row(d);
      r.open++;
      r.openValue += dealValue(d);
    } else if ((s === "won" || s === "lost") && inRange(dealClosedAt(d), range)) {
      const r = row(d);
      if (s === "won") {
        r.won++;
        r.wonValue += dealValue(d);
      } else {
        r.lost++;
      }
    }
  }
  return [...map.values()]
    .map((r) => ({ ...r, winRate: pct1(r.won, r.won + r.lost) }))
    .sort((a, b) => b.wonValue - a.wonValue || b.won - a.won || b.openValue - a.openValue || a.name.localeCompare(b.name));
}

/**
 * Opportunities created and won per month: [{ key, month, created, createdValue, won, wonValue }]. Months cover the
 * range; a range shorter than 3 months (or "all time") shows the 6 months up to its end, or the data's own months
 * for all time (at most 24).
 */
export function createdVsWonByMonth(deals, range = null, now = new Date()) {
  const buckets = new Map();
  const bucket = (k) => {
    if (!buckets.has(k)) buckets.set(k, { key: k, month: monthLabel(k), created: 0, createdValue: 0, won: 0, wonValue: 0 });
    return buckets.get(k);
  };
  for (const d of deals || []) {
    const c = dealCreatedAt(d);
    if (c) {
      const b = bucket(monthKey(c));
      b.created++;
      b.createdValue += dealValue(d);
    }
    if (statusOf(d) === "won") {
      const w = dealClosedAt(d);
      if (w) {
        const b = bucket(monthKey(w));
        b.won++;
        b.wonValue += dealValue(d);
      }
    }
  }
  const end = range?.to || now;
  let keys;
  if (range?.from && range?.to && monthsBetween(range.from, range.to).length >= 3) {
    keys = monthsBetween(range.from, range.to);
  } else if (!range?.from) {
    const known = [...buckets.keys()].filter((k) => k <= monthKey(end)).sort();
    const sixBack = monthKey(new Date(end.getFullYear(), end.getMonth() - 5, 1));
    const first = known[0] && known[0] < sixBack ? known[0] : sixBack;
    const [fy, fm] = first.split("-").map(Number);
    keys = monthsBetween(new Date(fy, fm - 1, 1), end);
    keys = keys.slice(-24);
  } else {
    keys = monthsBetween(new Date(end.getFullYear(), end.getMonth() - 5, 1), end);
  }
  return keys.map((k) => buckets.get(k) || { key: k, month: monthLabel(k), created: 0, createdValue: 0, won: 0, wonValue: 0 });
}

/** Open deals past their stage's rot_days, most overdue first: [{ deal, stage, days, overBy }]. */
export function staleDeals(deals, stages = [], now = Date.now()) {
  const out = [];
  for (const d of deals || []) {
    if (!isDealStale(d, stages, now)) continue;
    const stage = findStage(d, stages);
    const days = daysInStage(d, now);
    out.push({ deal: d, stage, days, overBy: days - stage.rot_days });
  }
  return out.sort((a, b) => b.overBy - a.overBy || dealValue(b.deal) - dealValue(a.deal));
}

/* ------------------------------------------------------------------ the whole forecast ------------------------------------------------------------------ */

/**
 * Everything the Forecast tab shows for one pipeline's deals.
 *   open*, funnel, pie, stale         -> open deals right now
 *   won / lost / abandoned / winRate,
 *   avgDealSize, avgDaysToClose,
 *   lostReasons, bySource, byOwner    -> deals CLOSED in the range
 *   conversion                        -> deals CREATED in the range
 *   monthly                           -> created and won per month
 *   timeInStage                       -> every deal of the pipeline (logged moves when available)
 */
export function forecastReport({ deals = [], stages = [], range = null, now = new Date(), moves = null, ownerNames = {} } = {}) {
  const list = Array.isArray(deals) ? deals : [];
  const nowMs = now instanceof Date ? now.getTime() : now;
  const nowDate = new Date(nowMs);
  const open = openTotals(list, stages);
  const outcome = outcomeTotals(list, range);
  const wonDeals = closedInRange(list, "won", range);
  const lostDeals = closedInRange(list, "lost", range);
  const { funnel, pie, unstaged } = stageFunnel(list, stages);
  return {
    open,
    ...outcome,
    avgDealSize: outcome.won.count ? Math.round((outcome.won.value / outcome.won.count) * 100) / 100 : null,
    avgDaysToClose: averageDaysToClose(wonDeals),
    createdCount: createdInRange(list, range).length,
    funnel,
    pie,
    unstaged,
    conversion: stageConversion(createdInRange(list, range), stages, { moves }),
    timeInStage: timeInStage(list, stages, { moves, now: nowMs }),
    lostReasons: lostReasonBreakdown(lostDeals),
    bySource: sourceBreakdown(wonDeals),
    byOwner: ownerLeaderboard(list, range, ownerNames),
    monthly: createdVsWonByMonth(list, range, nowDate),
    stale: staleDeals(list, stages, nowMs),
  };
}
