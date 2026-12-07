/**
 * Bulk send modes as the dialogs edit them - "Send all at once", "Send at scheduled time", "Send in drip mode" (start,
 * batch quantity, repeat after N minutes / hours / days, send on weekdays, optional daily time window) - all in the
 * sub-account's time zone. Pure (no Firebase / DOM), unit tested in tests/bulk-schedule-model.test.js.
 *
 * The browser copy of functions/src/lib/bulkSchedule.js: same rules and messages, same batch times (a test compares
 * planBatches() with the server's for IST and DST zones). The server re-checks everything and decides.
 *
 * Form state: { mode, startLocal "YYYY-MM-DDTHH:mm" (wall-clock in tz), batchSize, repeatValue, repeatUnit, days [0..6],
 *               windowStart "HH:mm" | "", windowEnd "HH:mm" | "" }
 */
import { lt } from "./libText.js";

export const MODES = [
  { value: "now", get label() { return lt("bulkSchedule.modes.now", {}, "Send all at once"); } },
  { value: "scheduled", get label() { return lt("bulkSchedule.modes.scheduled", {}, "Send at scheduled time"); } },
  { value: "drip", get label() { return lt("bulkSchedule.modes.drip", {}, "Send in drip mode"); } },
];
export const REPEAT_UNITS = [
  { value: "minutes", get label() { return lt("bulkSchedule.repeat_units.minutes", {}, "Minutes"); } },
  { value: "hours", get label() { return lt("bulkSchedule.repeat_units.hours", {}, "Hours"); } },
  { value: "days", get label() { return lt("bulkSchedule.repeat_units.days", {}, "Days"); } },
];
/** Monday first, as on the dialog; values are JS weekdays (0 = Sunday). */
export const WEEKDAYS = [
  { value: 1, get label() { return lt("bulkSchedule.weekdays.mon", {}, "Mon"); } }, { value: 2, get label() { return lt("bulkSchedule.weekdays.tue", {}, "Tue"); } }, { value: 3, get label() { return lt("bulkSchedule.weekdays.wed", {}, "Wed"); } }, { value: 4, get label() { return lt("bulkSchedule.weekdays.thu", {}, "Thu"); } },
  { value: 5, get label() { return lt("bulkSchedule.weekdays.fri", {}, "Fri"); } }, { value: 6, get label() { return lt("bulkSchedule.weekdays.sat", {}, "Sat"); } }, { value: 0, get label() { return lt("bulkSchedule.weekdays.sun", {}, "Sun"); } },
];
export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
export const MAX_BATCH = 10000;
export const MAX_INTERVAL = 999;
export const UNIT_MS = { minutes: 60000, hours: 3600000, days: 86400000 };
export const DLT_WINDOW = Object.freeze({ start: "10:00", end: "21:00", tz: "Asia/Kolkata" });
const MAX_AHEAD_MS = 366 * 86400000;
const MIN_LEAD_MS = 30000;
const PAST_GRACE_MS = 5 * 60000;

// ---- time zone arithmetic (same algorithm as functions/src/automation/engine.js) -------------------------------------

const FORMATTERS = new Map();
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function formatter(tz) {
  let f = FORMATTERS.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    FORMATTERS.set(tz, f);
  }
  return f;
}

export function validTimeZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try { formatter(tz); return true; } catch { return false; }
}

/** Wall-clock parts of instant ms in tz: { year, month, day, hour, minute, second, weekday (0 = Sun) }. */
export function zonedParts(ms, tz) {
  const p = {};
  for (const x of formatter(tz).formatToParts(new Date(ms))) p[x.type] = x.value;
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour % 24, minute: +p.minute, second: +p.second, weekday: WD.indexOf(p.weekday) };
}

function tzOffsetMs(ms, tz) {
  const z = zonedParts(ms, tz);
  return Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute, z.second) - Math.floor(ms / 1000) * 1000;
}

/** Epoch ms of wall-clock year-month-day hour:minute in tz (DST-safe). */
export function zonedTimeToUtc(year, month, day, hour, minute, tz) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let t = guess - tzOffsetMs(guess, tz);
  const second = guess - tzOffsetMs(t, tz);
  if (second !== t) t = second;
  return t;
}

const pad2 = (n) => String(n).padStart(2, "0");
const HM_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
function hmMinutes(v, { endOfDay = false } = {}) {
  const s = String(v ?? "").trim();
  if (endOfDay && s === "24:00") return 1440;
  const m = HM_RE.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}

/** "YYYY-MM-DDTHH:mm" of instant ms in tz - the value of a datetime-local input. */
export function localInputValue(ms, tz) {
  if (!Number.isFinite(ms)) return "";
  const z = zonedParts(ms, tz);
  return `${z.year}-${pad2(z.month)}-${pad2(z.day)}T${pad2(z.hour)}:${pad2(z.minute)}`;
}

/** The instant a datetime-local value names in tz; NaN when empty / impossible. ISO strings with an offset pass. */
export function parseStart(value, tz) {
  if (value === null || value === undefined || value === "") return NaN;
  const s = String(value).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(s);
  if (m) {
    const [y, mo, d, h, mi] = m.slice(1, 6).map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return NaN;
    if (new Date(Date.UTC(y, mo - 1, d)).getUTCMonth() !== mo - 1) return NaN;
    return zonedTimeToUtc(y, mo, d, h, mi, tz);
  }
  if (/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : NaN;
  }
  return NaN;
}

// ---- windows ------------------------------------------------------------------------------------------------------

function inWindow(tw, ms) {
  const z = zonedParts(ms, tw.timezone);
  const day = z.weekday;
  const minutes = z.hour * 60 + z.minute;
  const start = hmMinutes(tw.start, { endOfDay: false }) || 0;
  const endRaw = hmMinutes(tw.end, { endOfDay: true });
  const end = Number.isFinite(endRaw) ? endRaw : 1440;
  if (start === end) return tw.days.includes(day);
  if (start < end) return tw.days.includes(day) && minutes >= start && minutes < end;
  return (tw.days.includes(day) && minutes >= start) || (tw.days.includes((day + 6) % 7) && minutes < end);
}

function nextWindowOpen(tw, now) {
  if (inWindow(tw, now)) return now;
  const start = hmMinutes(tw.start) || 0;
  const endRaw = hmMinutes(tw.end, { endOfDay: true });
  const opensAt = start === (Number.isFinite(endRaw) ? endRaw : 1440) ? 0 : start;
  const today = zonedParts(now, tw.timezone);
  for (let i = 0; i <= 8; i++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    if (!tw.days.includes(date.getUTCDay())) continue;
    let t = zonedTimeToUtc(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), Math.floor(opensAt / 60), opensAt % 60, tw.timezone);
    if (t <= now) continue;
    if (!inWindow(tw, t)) t += 3600000;
    if (inWindow(tw, t)) return t;
  }
  return now + 3600000;
}

function windowsOf(s) {
  const out = [];
  if (s?.mode === "drip") out.push({ days: Array.isArray(s.days) && s.days.length ? s.days : ALL_DAYS, start: s.window?.start || "00:00", end: s.window ? s.window.end : "00:00", timezone: s.tz });
  if (s?.dlt_window) out.push({ days: ALL_DAYS, start: s.dlt_window.start, end: s.dlt_window.end, timezone: s.dlt_window.tz || DLT_WINDOW.tz });
  return out;
}

export function isAllowed(s, ms) {
  return windowsOf(s).every((tw) => inWindow(tw, ms));
}

/** keepTime: a slot on a day that is not allowed moves to the next allowed day at the same local time (if inside). */
function nextOpen(tw, t, keepTime) {
  if (keepTime) {
    const z = zonedParts(t, tw.timezone);
    if (!tw.days.includes(z.weekday)) {
      for (let i = 1; i <= 7; i++) {
        const d = new Date(Date.UTC(z.year, z.month - 1, z.day + i));
        if (!tw.days.includes(d.getUTCDay())) continue;
        const same = zonedTimeToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), z.hour, z.minute, tw.timezone);
        if (same > t && inWindow(tw, same)) return same;
        break;
      }
    }
  }
  const next = nextWindowOpen(tw, t);
  return next > t ? next : t + 60000;
}

export function nextAllowedAt(s, fromMs, { keepTime = false } = {}) {
  const ws = windowsOf(s);
  let t = fromMs;
  for (let i = 0; i < 40; i++) {
    let moved = false;
    for (const [k, tw] of ws.entries()) {
      if (!inWindow(tw, t)) {
        t = nextOpen(tw, t, keepTime && k === 0 && s.mode === "drip");
        moved = true;
      }
    }
    if (!moved) return t;
  }
  return t;
}

export function addInterval(ms, interval, tz) {
  const n = Number(interval?.value) || 1;
  if (interval?.unit === "days") {
    const z = zonedParts(ms, tz);
    const next = zonedTimeToUtc(z.year, z.month, z.day + n, z.hour, z.minute, tz);
    return next > ms ? next : ms + n * UNIT_MS.days;
  }
  return ms + n * (UNIT_MS[interval?.unit] || UNIT_MS.minutes);
}

export function firstRunAt(s, now = Date.now()) {
  const start = Date.parse(s?.start_at);
  return nextAllowedAt(s, s?.mode === "now" || !Number.isFinite(start) ? now : Math.max(start, now), { keepTime: true });
}

export function nextBatchAt(s, slotMs, now = Date.now()) {
  const base = addInterval(Number.isFinite(slotMs) ? slotMs : now, s.interval, s.tz);
  return nextAllowedAt(s, Math.max(base, now), { keepTime: base >= now });
}

export const batchCount = (count, size) => (count > 0 ? Math.ceil(count / Math.max(1, Number(size) || 1)) : 0);

/** { batches, runs: [ms] (max), lastAt } - the same plan the server makes. */
export function planBatches(s, count, { now = Date.now(), max = 200 } = {}) {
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

// ---- words ----------------------------------------------------------------------------------------------------------

/** "IST" for India (en-US would say GMT+5:30), else the short name ("EST", "GMT+4"). */
export function zoneLabel(tz) {
  if (tz === "Asia/Kolkata" || tz === "Asia/Calcutta") return "IST";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value || tz;
  } catch {
    return tz || "UTC";
  }
}

/** "Nov 25, 2026, 10:30 AM IST" */
export function formatAt(ms, tz) {
  if (!Number.isFinite(ms)) return "";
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
  return d.map((x) => WD[x]).join(", ");
}

/** One line, the same words as the server ("Drip: 100 every 2 hours, Mon-Fri, 09:00-17:00 (IST), from ..."). */
export function describeSchedule(s) {
  if (!s) return "";
  if (s.mode === "scheduled") return `Send at ${formatAt(Date.parse(s.start_at), s.tz)}`;
  if (s.mode === "drip") {
    const unit = s.interval.value === 1 ? s.interval.unit.replace(/s$/, "") : s.interval.unit;
    const win = s.window ? `, ${s.window.start}-${s.window.end}` : "";
    return `Drip: ${s.batch_size} every ${s.interval.value} ${unit}, ${daysText(s.days)}${win} (${zoneLabel(s.tz)}), from ${formatAt(Date.parse(s.start_at), s.tz)}`;
  }
  return "Send all at once";
}

// ---- the form -------------------------------------------------------------------------------------------------------

/** As GoHighLevel opens it: all at once; drip fields at 0 with every weekday ticked and no window. */
export function defaultScheduleForm() {
  return { mode: "now", startLocal: "", batchSize: 0, repeatValue: 0, repeatUnit: "days", days: ALL_DAYS.slice(), windowStart: "", windowEnd: "" };
}

/** A saved schedule back into the form (editing a paused job). */
export function scheduleToForm(s) {
  if (!s) return defaultScheduleForm();
  const tz = s.tz;
  return {
    mode: s.mode || "now",
    startLocal: s.start_at ? localInputValue(Date.parse(s.start_at), tz) : "",
    batchSize: s.batch_size || 0,
    repeatValue: s.interval?.value || 0,
    repeatUnit: s.interval?.unit || "days",
    days: Array.isArray(s.days) && s.days.length ? s.days.slice() : ALL_DAYS.slice(),
    windowStart: s.window?.start || "",
    windowEnd: s.window?.end || "",
  };
}

const intIn = (v, lo, hi) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi;
};

/**
 * Problems with the form (empty = fine), worded like the server. `editing`: a paused job's start may have passed.
 */
export function validateScheduleForm(f, { tz, now = Date.now(), editing = false } = {}) {
  const errors = [];
  if (!f || f.mode === "now") return errors;
  const start = parseStart(f.startLocal, tz);
  if (f.mode === "scheduled") {
    if (!Number.isFinite(start)) errors.push("Pick the date and time to send.");
    else if (start < now + MIN_LEAD_MS) errors.push("Pick a send time in the future.");
    else if (start > now + MAX_AHEAD_MS) errors.push("The scheduled time is more than a year away.");
    return errors;
  }
  if (!Number.isFinite(start)) errors.push("Pick a start date and time.");
  else if (!editing && start < now - PAST_GRACE_MS) errors.push("The start date and time is in the past.");
  else if (start > now + MAX_AHEAD_MS) errors.push("The start date is more than a year away.");
  if (!intIn(f.batchSize, 1, MAX_BATCH)) errors.push(`Batch quantity must be a whole number from 1 to ${MAX_BATCH.toLocaleString("en-US")}.`);
  if (!intIn(f.repeatValue, 1, MAX_INTERVAL)) errors.push(`Repeat after must be a whole number from 1 to ${MAX_INTERVAL}.`);
  if (!REPEAT_UNITS.some((u) => u.value === f.repeatUnit)) errors.push("Repeat after must be in minutes, hours or days.");
  if (!Array.isArray(f.days) || !f.days.length) errors.push("Pick at least one day to send on.");
  const ws = String(f.windowStart || "");
  const we = String(f.windowEnd || "");
  if (ws || we) {
    if (!ws || !we) errors.push("Pick both the start and the end of the time window (or leave both empty).");
    else if (!(hmMinutes(ws) < hmMinutes(we, { endOfDay: true }))) errors.push("The time window must end after it starts.");
  }
  return errors;
}

/** Form -> what startBulkMessage / bulkJobs / update_schedule take as `schedule`. */
export function buildSchedulePayload(f, tz) {
  if (!f || f.mode === "now") return { mode: "now", tz };
  if (f.mode === "scheduled") return { mode: "scheduled", tz, start_local: f.startLocal };
  return {
    mode: "drip", tz, start_local: f.startLocal, batch_size: Number(f.batchSize), interval: { value: Number(f.repeatValue), unit: f.repeatUnit },
    days: [...f.days].map(Number).sort((a, b) => a - b), window: f.windowStart || f.windowEnd ? { start: f.windowStart, end: f.windowEnd } : null,
  };
}

/** The form as a schedule (for the preview), or null when it is not valid yet. */
export function formSchedule(f, tz, { now = Date.now(), editing = false } = {}) {
  if (validateScheduleForm(f, { tz, now, editing }).length) return null;
  const base = { mode: f.mode, tz, start_at: null, batch_size: null, interval: null, days: ALL_DAYS.slice(), window: null };
  if (f.mode === "now") return base;
  if (f.mode === "scheduled") return { ...base, start_at: new Date(parseStart(f.startLocal, tz)).toISOString() };
  const start = Math.max(parseStart(f.startLocal, tz), now);
  const hm = (v) => { const m = hmMinutes(v, { endOfDay: true }); return m === 1440 ? "24:00" : `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`; };
  const win = f.windowStart && f.windowEnd && !(hmMinutes(f.windowStart) === 0 && hmMinutes(f.windowEnd, { endOfDay: true }) === 1440) ? { start: hm(f.windowStart), end: hm(f.windowEnd) } : null;
  return { ...base, start_at: new Date(start).toISOString(), batch_size: Number(f.batchSize), interval: { value: Number(f.repeatValue), unit: f.repeatUnit }, days: Array.from(new Set(f.days.map(Number))).sort((a, b) => a - b), window: win };
}

/** "5 batches of 100 · first Nov 25, 9:00 AM IST · last about Nov 26, 1:00 PM IST" for the dialog. */
export function planSummary(f, count, tz, { now = Date.now() } = {}) {
  const s = formSchedule(f, tz, { now });
  if (!s || !count) return "";
  if (s.mode === "now") return "";
  if (s.mode === "scheduled") return `${count.toLocaleString("en-US")} contact${count === 1 ? "" : "s"} at ${formatAt(firstRunAt(s, now), tz)}`;
  const p = planBatches(s, count, { now });
  const first = formatAt(p.runs[0], tz);
  if (p.batches === 1) return `1 batch of ${count.toLocaleString("en-US")} at ${first}`;
  return `${p.batches.toLocaleString("en-US")} batches of up to ${s.batch_size.toLocaleString("en-US")} · first ${first} · last about ${formatAt(p.lastAt, tz)}`;
}
