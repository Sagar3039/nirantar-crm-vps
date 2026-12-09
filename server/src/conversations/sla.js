/**
 * Conversations SLA (GoHighLevel "Settings > SLA Settings > Set SLA"), pure: no imports, so the browser's copy
 * (src/lib/inboxSla.js) is checked against this one by tests/inbox-sla.test.js.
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
 * The SQL condition for "SLA is <status>" on the conversations summary `c` (server only). `add(v)` -> "$n";
 * `nowRef` is the SQL "now" ("$n" of an instant). Channel targets become one CASE on c.last_type.
 */
export function slaSqlCondition(status, config, add, nowRef) {
  if (!config?.enabled) return "false";
  const col = `c.sla_since_${slaVariant(config.settings)}`;
  const interval = (key) => {
    const s = config.settings || DEFAULT_SLA;
    const base = `${slaTargets(s, "__common__")[key]}`;
    if (s.mode !== "channel" || !Object.keys(s.channels || {}).length) return `(${add(Number(base))}::bigint * interval '1 millisecond')`;
    const cases = Object.keys(s.channels).filter((ch) => SLA_CHANNELS.includes(ch))
      .map((ch) => `WHEN ${add(ch)} THEN ${add(slaTargets(s, ch)[key])}::bigint`).join(" ");
    return `((CASE coalesce(c.last_type, 'sms') ${cases} ELSE ${add(Number(base))}::bigint END) * interval '1 millisecond')`;
  };
  const running = [`${col} IS NOT NULL`];
  if (config.enabledAt) running.push(`${col} >= ${add(new Date(msOf(config.enabledAt)).toISOString())}::timestamptz`);
  running.push(`(c.sla_dismissed_at IS NULL OR c.sla_dismissed_at < ${col})`);
  const base = running.join(" AND ");
  // built only when used: every add() is a query parameter, and an unused one makes the query fail
  const overdue = () => `${col} + ${interval("overdueMs")} <= ${nowRef}`;
  const dueSoon = () => `${col} + ${interval("dueSoonMs")} <= ${nowRef}`;
  if (status === "overdue") return `(${base} AND ${overdue()})`;
  if (status === "due_soon") return `(${base} AND ${dueSoon()} AND NOT (${overdue()}))`;
  if (status === "on_track") return `(${base} AND NOT (${dueSoon()}))`;
  if (status === "any") return `(${base})`;
  throw new SlaError("SLA status is overdue, due_soon or on_track.");
}
