/**
 * Waiting on customer: a reminder ("pending closure") after Support Desk > Settings `waiting_nudge_days` business days
 * and an automatic close (reason no_response) after `waiting_close_days`, both counted from `waiting_since` on the
 * business-hours calendar (holidays skipped). 0 switches either off. The SLA clocks are not touched: they are paused
 * while the case waits (sla.js), exactly as before.
 */
import { addBusinessMinutes, minutesPerDay } from "./clock.js";

/** The business-hours calendar the waiting days count on: the first business calendar, else the first one. */
export const waitingCalendar = (settings) => settings.calendars.find((c) => c.mode === "business") || settings.calendars[0];

/**
 * -> { nudge_at, close_at, action: "close" | "nudge" | null } (ms). nudgedAt: when this wait was nudged (null = not yet;
 * a nudge from an earlier wait does not count).
 */
export function waitingPlan(settings, waitingSince, nudgedAt, now) {
  const since = typeof waitingSince === "number" ? waitingSince : Date.parse(waitingSince || "");
  if (!Number.isFinite(since)) return { nudge_at: null, close_at: null, action: null };
  const cal = waitingCalendar(settings);
  const day = minutesPerDay(cal);
  const at = (days) => (days > 0 ? addBusinessMinutes(cal, since, days * day) : null);
  const closeAt = at(settings.waiting_close_days);
  const nudgeAt = at(settings.waiting_nudge_days);
  const nudged = nudgedAt != null && (typeof nudgedAt === "number" ? nudgedAt : Date.parse(nudgedAt)) >= since;
  let action = null;
  if (closeAt != null && now >= closeAt) action = "close";
  else if (nudgeAt != null && now >= nudgeAt && !nudged) action = "nudge";
  return { nudge_at: nudgeAt, close_at: closeAt, action };
}

/** "Fri, 11 Dec 2026" in the calendar's time zone. */
export function closeDateLabel(settings, ms) {
  if (ms == null) return "";
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: waitingCalendar(settings).timezone || "UTC" }).format(new Date(ms));
}
