/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/lib/bulkSchedule.js on 2026-11-29.
 * Pure scheduling logic shared with the Firebase bulk sender. Update by copying the file again; do not edit the logic here. */
/**
 * When a bulk action runs: the schedule of bulk messages (bulkMessaging.js) and of contacts jobs that can wait
 * (bulkJobs.js: add / remove tags, add to workflow). Pure: no Firestore, unit tested in test/bulk-schedule.test.js.
 * src/lib/bulkScheduleModel.js is the browser copy (the dialog previews the same batch times; a test keeps them equal).
 *
 * BulkAction.schedule
 *   mode        "now"        everything at once (throttled by the provider rate limits)
 *               "scheduled"  everything at start_at
 *               "drip"       batch_size recipients every interval, starting at start_at, only on `days`, only inside
 *                            `window` (optional) - all in `tz`
 *   tz          the sub-account's IANA time zone (SubAccount.timezone; IST for Indian accounts)
 *   start_at    ISO instant (scheduled / drip), null for "now"
 *   batch_size  1..MAX_BATCH (drip)
 *   interval    { value: 1..MAX_INTERVAL, unit: "minutes" | "hours" | "days" } (drip). Days keep the wall-clock time
 *               across daylight-saving changes (09:00 stays 09:00), minutes / hours are exact durations.
 *   days        weekdays allowed, 0 = Sunday .. 6 = Saturday (drip; all seven when not limited)
 *   window      { start: "HH:mm", end: "HH:mm" } daily time window (drip, optional; start before end, end may be 24:00)
 *   dlt_window  { start: "10:00", end: "21:00", tz: "Asia/Kolkata" } set by the server for promotional India DLT SMS:
 *               batches wait for these hours (every mode) instead of failing
 *
 * The scheduler sends one batch per run: a batch starts at its slot; the next slot is slot + interval, moved forward
 * to the next allowed day / hour. A batch that cannot finish (rate limit, window closing) continues later as the same
 * batch.
 */
const engine = require("../../workflows/vendor/engine.cjs"); // VPS: was ../automation/engine

const MODES = ["now", "scheduled", "drip"];
const UNIT_MS = { minutes: 60000, hours: 3600000, days: 86400000 };
const UNITS = Object.keys(UNIT_MS);
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const MAX_BATCH = 10000;
const MAX_INTERVAL = 999;
const MAX_AHEAD_MS = 366 * 86400000;
const MIN_LEAD_MS = 30000; // a "scheduled" time must be at least this far ahead
const PAST_GRACE_MS = 5 * 60000; // a drip start a few minutes ago (the form sat open) means "start now"
const DEFAULT_TZ = "Asia/Kolkata"; // the product's home market (src/lib/localeDefaults.js PRODUCT_DEFAULT_TIMEZONE)
const DLT_WINDOW = Object.freeze({ start: "10:00", end: "21:00", tz: "Asia/Kolkata" });
const TZ_ALIASES = { "Asia/Calcutta": "Asia/Kolkata", "America/New_York_EDT": "America/New_York", "Asia/Katmandu": "Asia/Kathmandu", "Asia/Saigon": "Asia/Ho_Chi_Minh" };

class ScheduleError extends Error {
  constructor(message) {
    super(message);
    this.name = "ScheduleError";
    this.code = "invalid-argument";
  }
}

const iso = (ms) => new Date(ms).toISOString();

function canonicalTimeZone(tz) {
  if (typeof tz !== "string") return "";
  const t = tz.trim();
  return TZ_ALIASES[t] || t;
}

/** First valid zone among the candidates (sub-account first, then what the browser said), else IST. */
function resolveTimeZone(...candidates) {
  for (const c of candidates) {
    const tz = canonicalTimeZone(c);
    if (tz && engine.validTimeZone(tz)) return tz;
  }
  return DEFAULT_TZ;
}

const HM_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
/** "09:30" -> 570; "24:00" -> 1440 only when `endOfDay`; NaN otherwise. */
function hmMinutes(v, { endOfDay = false } = {}) {
  const s = String(v ?? "").trim();
  if (endOfDay && s === "24:00") return 1440;
  const m = HM_RE.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}
const pad2 = (n) => String(n).padStart(2, "0");
const hmText = (v) => {
  const m = hmMinutes(v, { endOfDay: true });
  return m === 1440 ? "24:00" : `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
};

/**
 * A start time from the form: "YYYY-MM-DDTHH:mm" is wall-clock time in `tz` (the dialog's date-time picker), an ISO
 * string with Z / an offset is an instant. NaN when it is neither or names a date that does not exist.
 */
function parseStart(value, tz) {
  if (value === null || value === undefined || value === "") return NaN;
  const s = String(value).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(s);
  if (m) {
    const [y, mo, d, h, mi] = m.slice(1, 6).map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return NaN;
    const probe = new Date(Date.UTC(y, mo - 1, d));
    if (probe.getUTCMonth() !== mo - 1) return NaN; // 31 April
    return engine.zonedTimeToUtc(y, mo, d, h, mi, tz);
  }
  if (/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : NaN;
  }
  return NaN;
}

function cleanDays(raw) {
  if (raw === undefined || raw === null) return ALL_DAYS.slice();
  if (!Array.isArray(raw)) throw new ScheduleError("Send on must be a list of weekdays.");
  const days = Array.from(new Set(raw.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))).sort((a, b) => a - b);
  if (!days.length) throw new ScheduleError("Pick at least one day to send on.");
  return days;
}

function cleanWindow(raw) {
  if (!raw || typeof raw !== "object") return null;
  const startBlank = raw.start === undefined || raw.start === null || raw.start === "";
  const endBlank = raw.end === undefined || raw.end === null || raw.end === "";
  if (startBlank && endBlank) return null;
  if (startBlank || endBlank) throw new ScheduleError("Pick both the start and the end of the time window (or leave both empty).");
  const s = hmMinutes(raw.start);
  const e = hmMinutes(raw.end, { endOfDay: true });
  if (!Number.isFinite(s) || !Number.isFinite(e)) throw new ScheduleError("Time window times must look like 09:00.");
  if (s >= e) throw new ScheduleError("The time window must end after it starts.");
  if (s === 0 && e === 1440) return null; // the whole day
  return { start: hmText(raw.start), end: hmText(raw.end) };
}

/**
 * Checks and normalises what the dialog sent. Accepts the schedule shape above (start as start_local wall-clock text
 * or start_at) and the older delivery payload (scheduled_at, batch_quantity, repeat_after, repeat_unit, send_on_days,
 * window_start / window_end). Throws ScheduleError (code invalid-argument) with a sentence for people.
 *   editing: re-planning a paused job - a drip start in the past just means "continue now".
 */
function normalizeSchedule(raw, { tz, now = Date.now(), editing = false } = {}) {
  const r = raw || {};
  const zone = resolveTimeZone(tz);
  const mode = MODES.includes(r.mode) ? r.mode : r.mode === undefined || r.mode === null || r.mode === "" ? "now" : null;
  if (!mode) throw new ScheduleError("Mode must be send all at once, send at a scheduled time or send in drip mode.");
  const out = { mode, tz: zone, start_at: null, batch_size: null, interval: null, days: ALL_DAYS.slice(), window: null };
  if (mode === "now") return out;

  const startRaw = r.start_local ?? r.start_at ?? r.scheduled_at ?? null;
  let start = parseStart(startRaw, zone);
  if (mode === "scheduled") {
    if (!Number.isFinite(start)) throw new ScheduleError("Pick the date and time to send.");
    if (start < now + MIN_LEAD_MS) throw new ScheduleError("Pick a send time in the future.");
    if (start > now + MAX_AHEAD_MS) throw new ScheduleError("The scheduled time is more than a year away.");
    out.start_at = iso(start);
    return out;
  }

  // drip
  if (!Number.isFinite(start)) {
    if (startRaw !== null && startRaw !== "") throw new ScheduleError("The start date and time is not valid.");
    start = now; // API callers that leave it out start now; the dialog always sends it
  }
  if (!editing && start < now - PAST_GRACE_MS) throw new ScheduleError("The start date and time is in the past.");
  if (start > now + MAX_AHEAD_MS) throw new ScheduleError("The start date is more than a year away.");
  out.start_at = iso(Math.max(start, now));

  const size = Number(r.batch_size ?? r.batch_quantity);
  if (!Number.isInteger(size) || size < 1 || size > MAX_BATCH) throw new ScheduleError(`Batch quantity must be a whole number from 1 to ${MAX_BATCH.toLocaleString("en-US")}.`);
  out.batch_size = size;

  const iv = r.interval && typeof r.interval === "object" ? r.interval : { value: r.repeat_after, unit: r.repeat_unit };
  const value = Number(iv.value);
  if (!Number.isInteger(value) || value < 1 || value > MAX_INTERVAL) throw new ScheduleError(`Repeat after must be a whole number from 1 to ${MAX_INTERVAL}.`);
  if (!UNITS.includes(iv.unit)) throw new ScheduleError("Repeat after must be in minutes, hours or days.");
  out.interval = { value, unit: iv.unit };

  out.days = cleanDays(r.days ?? r.send_on_days);
  out.window = cleanWindow(r.window && typeof r.window === "object" ? r.window : (r.window_start || r.window_end ? { start: r.window_start, end: r.window_end } : null));
  return out;
}

// ---- allowed times ----------------------------------------------------------------------------------------------

/** The drip's weekday + hour limits as an engine time window (engine: start == end means the whole day). */
function dripWindow(s) {
  return {
    enabled: true,
    days: Array.isArray(s.days) && s.days.length ? s.days : ALL_DAYS,
    start: s.window?.start || "00:00",
    end: s.window ? s.window.end : "00:00",
    timezone: s.tz,
  };
}

function windowsOf(s) {
  const out = [];
  if (s?.mode === "drip") out.push(dripWindow(s));
  if (s?.dlt_window) out.push({ enabled: true, days: ALL_DAYS, start: s.dlt_window.start, end: s.dlt_window.end, timezone: s.dlt_window.tz || DLT_WINDOW.tz });
  return out;
}

/** May a batch be sent at instant `ms`? (drip days + window, and the DLT promotional hours when they apply). */
function isAllowed(s, ms = Date.now()) {
  return windowsOf(s).every((tw) => engine.inTimeWindow(tw, ms));
}

/**
 * The next opening of one window after `t`. keepTime (batch slots): a slot that falls on a day that is not allowed
 * moves to the next allowed day at the SAME local time when that time is inside the window ("every day at 10:00,
 * weekdays only": Saturday's batch goes Monday 10:00, not Monday 00:00); otherwise to the window's next opening.
 */
function nextOpen(tw, t, keepTime) {
  if (keepTime) {
    const z = engine.zonedParts(t, tw.timezone);
    if (!tw.days.includes(z.weekday)) {
      for (let i = 1; i <= 7; i++) {
        const d = new Date(Date.UTC(z.year, z.month - 1, z.day + i));
        if (!tw.days.includes(d.getUTCDay())) continue;
        const same = engine.zonedTimeToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), z.hour, z.minute, tw.timezone);
        if (same > t && engine.inTimeWindow(tw, same)) return same;
        break;
      }
    }
  }
  const next = Date.parse(engine.nextWindowOpen(tw, t));
  return Number.isFinite(next) && next > t ? next : t + 60000;
}

/**
 * The first instant at or after `fromMs` when sending is allowed (every window at once). keepTime: see nextOpen
 * (planning batch slots); without it, the earliest allowed instant (a run that found itself outside the window).
 */
function nextAllowedAt(s, fromMs = Date.now(), { keepTime = false } = {}) {
  const ws = windowsOf(s);
  let t = fromMs;
  for (let i = 0; i < 40; i++) {
    let moved = false;
    for (const [k, tw] of ws.entries()) {
      if (!engine.inTimeWindow(tw, t)) {
        t = nextOpen(tw, t, keepTime && k === 0 && s.mode === "drip");
        moved = true;
      }
    }
    if (!moved) return t;
  }
  return t;
}

/** `ms` moved on by the interval. Days keep the local wall-clock time in tz (DST-safe); minutes / hours are exact. */
function addInterval(ms, interval, tz) {
  const n = Number(interval?.value) || 1;
  if (interval?.unit === "days") {
    const z = engine.zonedParts(ms, tz);
    const next = engine.zonedTimeToUtc(z.year, z.month, z.day + n, z.hour, z.minute, tz);
    return next > ms ? next : ms + n * UNIT_MS.days;
  }
  return ms + n * (UNIT_MS[interval?.unit] || UNIT_MS.minutes);
}

/** When the first batch (or the whole send) goes out. */
function firstRunAt(s, now = Date.now()) {
  const start = Date.parse(s?.start_at);
  const from = s?.mode === "now" || !Number.isFinite(start) ? now : Math.max(start, now);
  return nextAllowedAt(s, from, { keepTime: true });
}

/** When the batch after the one that started at `slotMs` goes out (never before `now`). */
function nextBatchAt(s, slotMs, now = Date.now()) {
  const base = addInterval(Number.isFinite(slotMs) ? slotMs : now, s.interval, s.tz);
  return nextAllowedAt(s, Math.max(base, now), { keepTime: base >= now });
}

const batchCount = (count, size) => (count > 0 ? Math.ceil(count / Math.max(1, Number(size) || 1)) : 0);

/**
 * The planned batch times for `count` recipients: { batches, runs: [ms] (at most `max`), lastAt }.
 * "now" / "scheduled" are one run. (The real times move when a batch takes longer than the interval.)
 */
function planBatches(s, count, { now = Date.now(), max = 200 } = {}) {
  const first = firstRunAt(s, now);
  if (s?.mode !== "drip") return { batches: count > 0 ? 1 : 0, runs: count > 0 ? [first] : [], lastAt: count > 0 ? first : null };
  const batches = batchCount(count, s.batch_size);
  const runs = [];
  let t = first;
  for (let i = 0; i < batches; i++) {
    if (i > 0) t = nextBatchAt(s, t, t);
    if (runs.length < max) runs.push(t);
  }
  return { batches, runs, lastAt: batches ? t : null };
}

/** Does the drip's window ever overlap the DLT promotional hours? (else nothing would ever be sent) */
function windowsOverlap(s, now = Date.now()) {
  const t = nextAllowedAt(s, now);
  return isAllowed(s, t) && t - now < 9 * UNIT_MS.days;
}

// ---- words ------------------------------------------------------------------------------------------------------

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Short zone name: "IST" for India (en-US calls it GMT+5:30), else the locale's abbreviation ("EST", "GMT+4"). */
function zoneLabel(tz) {
  if (tz === "Asia/Kolkata" || tz === "Asia/Calcutta") return "IST";
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName");
    return part?.value || tz;
  } catch {
    return tz || "UTC";
  }
}

function formatAt(ms, tz) {
  try {
    return `${new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms))} ${zoneLabel(tz)}`;
  } catch {
    return new Date(ms).toISOString();
  }
}

function daysText(days) {
  const d = Array.isArray(days) && days.length ? days : ALL_DAYS;
  if (d.length === 7) return "every day";
  if (d.join() === "1,2,3,4,5") return "Mon-Fri";
  return d.map((x) => DAY_NAMES[x]).join(", ");
}

/** One line for logs, the audit log and the details drawer. */
function describeSchedule(s) {
  if (!s) return "";
  if (s.mode === "scheduled") return `Send at ${formatAt(Date.parse(s.start_at), s.tz)}`;
  if (s.mode === "drip") {
    const unit = s.interval.value === 1 ? s.interval.unit.replace(/s$/, "") : s.interval.unit;
    const win = s.window ? `, ${s.window.start}-${s.window.end}` : "";
    return `Drip: ${s.batch_size} every ${s.interval.value} ${unit}, ${daysText(s.days)}${win} (${zoneLabel(s.tz)}), from ${formatAt(Date.parse(s.start_at), s.tz)}`;
  }
  return "Send all at once";
}

/**
 * The schedule of a record written before `schedule` existed (mode, scheduled_at, drip / drip_config, send_on_days,
 * window { start, end, timezone }). `legacy: true` keeps its old batching (no per-batch rows).
 */
function scheduleOf(a) {
  if (a?.schedule && MODES.includes(a.schedule.mode)) return a.schedule;
  const mode = MODES.includes(a?.mode) ? a.mode : "now";
  const w = a?.window || {};
  const d = a?.drip || a?.drip_config || {};
  const limited = (w.start && w.start !== "00:00") || (w.end && w.end !== "24:00");
  return {
    mode, legacy: true, tz: resolveTimeZone(w.timezone, "UTC"),
    start_at: a?.scheduled_at || a?.created_at || null,
    batch_size: mode === "drip" ? Math.max(1, Number(d.batchQuantity) || 10) : null,
    interval: mode === "drip" ? { value: Math.max(1, Number(d.repeatAfter) || 1), unit: UNITS.includes(d.repeatUnit) ? d.repeatUnit : "minutes" } : null,
    days: Array.isArray(a?.send_on_days) && a.send_on_days.length ? a.send_on_days : ALL_DAYS.slice(),
    window: limited ? { start: w.start || "00:00", end: w.end || "24:00" } : null,
  };
}

module.exports = {
  MODES, UNITS, UNIT_MS, ALL_DAYS, MAX_BATCH, MAX_INTERVAL, DEFAULT_TZ, DLT_WINDOW, ScheduleError,
  canonicalTimeZone, resolveTimeZone, parseStart, normalizeSchedule, isAllowed, nextAllowedAt, addInterval,
  firstRunAt, nextBatchAt, batchCount, planBatches, windowsOverlap, zoneLabel, formatAt, describeSchedule, scheduleOf,
};
