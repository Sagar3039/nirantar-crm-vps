/**
 * SLA milestones (blueprint section 8.1): every case under an SLA has two, first_response and resolution. Pure maths on
 * one milestone row of support_sla_milestones:
 *   { kind, target_minutes, started_at, paused_minutes, pause_started_at, met_at, warned_at, breached_at }
 * Time is counted in working minutes of the policy's calendar (clock.js). While the case waits on the customer the
 * clock pauses, but at most PAUSE_CAP working days in total: a customer can't be stalled to hide a breach.
 */
import { addBusinessMinutes, businessMinutesBetween, minutesPerDay } from "./clock.js";

const ms = (v) => (v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v || ""));
const iso = (t) => (Number.isFinite(t) ? new Date(t).toISOString() : null);

export const pauseCapMinutes = (cal, capDays) => Math.max(0, capDays) * minutesPerDay(cal);

/** Working minutes paused so far (closed pauses + the running one), before the cap. */
export function pausedMinutes(cal, m, now) {
  const end = Number.isFinite(ms(m.met_at)) ? ms(m.met_at) : now;
  const running = Number.isFinite(ms(m.pause_started_at)) ? businessMinutesBetween(cal, ms(m.pause_started_at), end) : 0;
  return (Number(m.paused_minutes) || 0) + running;
}

/**
 * Where a milestone stands at `now`.
 * -> { elapsed, remaining, pct, paused (bool: the clock is stopped now), status, due_at }
 *    status: met | met_late | breached | warning | running | paused
 */
export function milestoneState(cal, m, now, { capDays = 3, warnPct = 75 } = {}) {
  const start = ms(m.started_at);
  const end = Number.isFinite(ms(m.met_at)) ? ms(m.met_at) : now;
  const cap = pauseCapMinutes(cal, capDays);
  const pausedRaw = pausedMinutes(cal, m, now);
  const credited = Math.min(pausedRaw, cap);
  const elapsed = Math.max(0, businessMinutesBetween(cal, start, end) - credited);
  const target = Number(m.target_minutes) || 1;
  const remaining = target - elapsed;
  const pct = Math.round((elapsed / target) * 1000) / 10;
  const met = Number.isFinite(ms(m.met_at));
  const pausedNow = !met && Number.isFinite(ms(m.pause_started_at)) && pausedRaw < cap;
  let status;
  if (met) status = elapsed <= target ? "met" : "met_late";
  else if (remaining <= 0) status = "breached";
  else if (pausedNow) status = "paused";
  else if (pct >= warnPct) status = "warning";
  else status = "running";
  // Due: start + target + credited pause, while nothing else pauses it. Unknown while it is paused.
  const due = pausedNow ? null : addBusinessMinutes(cal, start, target + credited);
  return { elapsed: Math.round(elapsed), remaining: Math.round(remaining), pct, paused: pausedNow, status, due_at: met ? null : iso(due) };
}

/** Clock stops (entering Waiting on Customer). */
export const pause = (m, now) => (m.met_at || m.pause_started_at ? m : { ...m, pause_started_at: iso(now) });

/** Clock runs again: the pause is added to paused_minutes. */
export function resume(cal, m, now) {
  if (!m.pause_started_at) return m;
  const add = m.met_at ? 0 : businessMinutesBetween(cal, ms(m.pause_started_at), now);
  return { ...m, paused_minutes: Math.round((Number(m.paused_minutes) || 0) + add), pause_started_at: null };
}

/**
 * The SLA alerts a milestone owes now (the worker sends each once): "warning" at warn_pct, "breach" at 100%.
 * -> ["warning"] | ["breach"] | ["warning", "breach"] | []
 */
export function dueAlerts(cal, m, now, opts) {
  if (m.met_at) return [];
  const s = milestoneState(cal, m, now, opts);
  const out = [];
  if (!m.warned_at && (s.status === "warning" || s.status === "breached")) out.push("warning");
  if (!m.breached_at && s.status === "breached") out.push("breach");
  return out;
}

/** Re-baseline on reopen: the resolution clock starts again with half the original target (blueprint 8.1). */
export const rebaseline = (m, now) => ({
  ...m, started_at: iso(now), target_minutes: Math.max(1, Math.round((Number(m.base_target_minutes || m.target_minutes) || 1) / 2)),
  paused_minutes: 0, pause_started_at: null, met_at: null, warned_at: null, breached_at: null,
});

/** The milestone a list sorts and colours by: the first one not met. */
export function nextMilestone(list) {
  return (list || []).find((m) => m.kind === "first_response" && !m.met_at) || (list || []).find((m) => m.kind === "resolution" && !m.met_at) || null;
}
