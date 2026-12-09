/**
 * Conversations SLA in the browser (GoHighLevel "Settings > SLA Settings > Set SLA"): the same rules as the server's
 * server/src/conversations/sla.js (tests/inbox-sla.test.js checks both give the same answers), plus the inbox's
 * SLA sorts. Pure: no imports.
 *
 * settings = {
 *   mode: "common" | "channel",
 *   common: { due_soon: { value, unit }, overdue: { value, unit } },   unit: minutes | hours | days
 *   channels: { sms: { due_soon, overdue }, email: ..., ... }          (mode "channel"; a missing channel uses common)
 *   count_workflow: boolean      workflow / bulk messages count as a reply
 *   count_ai: boolean            AI agent replies count as a reply
 *   dismiss: "all" | "admins"    who may dismiss a running SLA
 * }
 * A conversation's clock starts at the first customer message after the last reply that counts and stops at the next
 * counted reply (the conversations summary keeps one start per way of counting: sla_since_h / hw / ha / hwa).
 * Status: none (no clock, dismissed, or the wait began before SLA was switched on) | on_track | due_soon | overdue.
 */
export const SLA_CHANNELS = ["sms", "whatsapp", "email", "call", "live_chat", "facebook", "instagram"];
export const SLA_UNITS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
export const SLA_STATUSES = ["overdue", "due_soon", "on_track"];
const MAX_MS = 30 * 86_400_000;

export const DEFAULT_SLA = Object.freeze({
  mode: "common",
  common: { due_soon: { value: 15, unit: "minutes" }, overdue: { value: 1, unit: "hours" } },
  channels: {},
  count_workflow: false,
  count_ai: true,
  dismiss: "all",
});

export class SlaError extends Error {}

const durationMs = (d) => (Number(d?.value) || 0) * (SLA_UNITS[d?.unit] || 0);

function cleanDuration(d, label) {
  const value = Math.floor(Number(d?.value));
  if (!Number.isFinite(value) || value < 1 || value > 999) throw new SlaError(`${label}: enter a whole number from 1 to 999.`);
  if (!SLA_UNITS[d?.unit]) throw new SlaError(`${label}: the unit is minutes, hours or days.`);
  return { value, unit: d.unit };
}

function cleanPair(p, label) {
  const due_soon = cleanDuration(p?.due_soon, `${label} "Due Soon"`);
  const overdue = cleanDuration(p?.overdue, `${label} "Overdue"`);
  if (durationMs(overdue) > MAX_MS) throw new SlaError(`${label}: "Overdue" can be at most 30 days.`);
  if (durationMs(due_soon) >= durationMs(overdue)) throw new SlaError(`${label}: "Due Soon" must come before "Overdue".`);
  return { due_soon, overdue };
}

/** Anything -> checked settings (throws SlaError with a readable reason). */
export function normalizeSlaSettings(raw = {}) {
  const r = raw && typeof raw === "object" ? raw : {};
  const mode = r.mode === "channel" ? "channel" : "common";
  const common = cleanPair(r.common || DEFAULT_SLA.common, "SLA");
  const channels = {};
  if (mode === "channel") {
    for (const ch of SLA_CHANNELS) if (r.channels?.[ch]) channels[ch] = cleanPair(r.channels[ch], ch);
  }
  return {
    mode, common, channels,
    count_workflow: r.count_workflow === true,
    count_ai: r.count_ai !== false,
    dismiss: r.dismiss === "admins" ? "admins" : "all",
  };
}

/** Which "waiting since" column applies: h (people only), hw (+ workflows), ha (+ AI), hwa (any reply). */
export function slaVariant(settings) {
  const s = settings || DEFAULT_SLA;
  return `h${s.count_workflow ? "w" : ""}${s.count_ai ? "a" : ""}`;
}

/** { dueSoonMs, overdueMs } for a channel. */
export function slaTargets(settings, channel) {
  const s = settings || DEFAULT_SLA;
  const pair = (s.mode === "channel" && s.channels?.[channel]) || s.common || DEFAULT_SLA.common;
  return { dueSoonMs: durationMs(pair.due_soon), overdueMs: durationMs(pair.overdue) };
}

const msOf = (v) => {
  if (v == null || v === "") return null;
  const t = v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/**
 * One conversation's SLA now. `conv` = { since, dismissedAt, channel } (times as ms, ISO or Date); `config` =
 * { enabled, enabledAt, settings }. -> { status, since, dueSoonAt, overdueAt } (times in ms, null when status none).
 */
export function slaState(conv, config, now = Date.now()) {
  const none = { status: "none", since: null, dueSoonAt: null, overdueAt: null };
  if (!config?.enabled) return none;
  const since = msOf(conv?.since);
  if (since == null) return none;
  const enabledAt = msOf(config.enabledAt);
  if (enabledAt != null && since < enabledAt) return none;
  const dismissed = msOf(conv?.dismissedAt);
  if (dismissed != null && dismissed >= since) return none;
  const { dueSoonMs, overdueMs } = slaTargets(config.settings, conv?.channel || "sms");
  const dueSoonAt = since + dueSoonMs;
  const overdueAt = since + overdueMs;
  const t = msOf(now) ?? Date.now();
  const status = t >= overdueAt ? "overdue" : t >= dueSoonAt ? "due_soon" : "on_track";
  return { status, since, dueSoonAt, overdueAt };
}

/** "12m", "3h 5m", "2d 4h": how long ago / until, for the badge. */
export function slaDuration(ms) {
  const m = Math.max(0, Math.floor(Math.abs(ms) / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

/**
 * The inbox's SLA sorts, on rows that carry `sla` ({ status, since, overdue_at } from the server):
 *   sla_overdue  "Longest SLA Overdue": overdue first, the longest waiting first; then the other running SLAs
 *   sla_next     "Next SLA Target": the running SLA that reaches its next target (Due Soon, then Overdue) first
 * Rows without a running SLA go last (in the order given by `fallback`). Returns a compare function.
 */
const RANK = { overdue: 0, due_soon: 1, on_track: 2 };
export function slaCompare(sort, slaOf, fallback = () => 0) {
  const t = (v) => (v ? Date.parse(v) : NaN);
  return (a, b) => {
    const x = slaOf(a);
    const y = slaOf(b);
    const xr = x && RANK[x.status] !== undefined;
    const yr = y && RANK[y.status] !== undefined;
    if (xr !== yr) return xr ? -1 : 1;
    if (!xr) return fallback(a, b);
    if (sort === "sla_overdue") {
      if ((x.status === "overdue") !== (y.status === "overdue")) return x.status === "overdue" ? -1 : 1;
      return t(x.since) - t(y.since) || fallback(a, b);
    }
    // overdue ones have no target left: after the others, the longest waiting first
    const next = (s) => (s.status === "on_track" ? t(s.due_soon_at) : s.status === "due_soon" ? t(s.overdue_at) : Infinity);
    const d = next(x) - next(y);
    if (Number.isFinite(d) && d) return d;
    if (next(x) !== next(y)) return next(x) === Infinity ? 1 : -1;
    return t(x.since) - t(y.since) || fallback(a, b);
  };
}

export const SLA_SORTS = ["sla_overdue", "sla_next"];
