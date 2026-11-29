/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/calendar/availability.js on 2026-11-29.
 * Pure logic shared with the Firebase calendars, so both compute slots / tokens / messages identically.
 * Update by copying the file again; do not edit the logic here. */
/**
 * Availability engine for booking calendars (the GHL "calendar" concept):
 * working hours in a time zone, slot length/interval, buffers, minimum notice,
 * booking window, daily limits, seats (class / service calendars) and team
 * modes (round robin / collective).
 *
 * Working hours can come from one place for the whole calendar (cfg.hours +
 * cfg.timezone + cfg.date_overrides) or per member (cfg.memberSchedules[uid] =
 * { timezone, hours, overrides }), which is how a calendar uses each team
 * member's own schedule from Settings > Calendars > Availability.
 *
 * Busy time comes from every appointment owned by a member - which includes
 * events synced from Google / Outlook (only those marked Busy block time).
 *
 * Everything here is pure (no Firestore / network) so it is unit tested.
 */
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MIN = 60000;
const DAY_MS = 86400000;

function tzOffsetMs(utcMs, tz) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"), g("second")) - utcMs;
}

/** Wall-clock time in `tz` -> UTC milliseconds (DST safe). */
function zonedToUtc(y, mo, d, hh, mm, tz) {
  const guess = Date.UTC(y, mo - 1, d, hh, mm);
  let t = guess - tzOffsetMs(guess, tz);
  t = guess - tzOffsetMs(t, tz);
  return t;
}

const dayFormatters = new Map();
/** UTC ms -> "YYYY-MM-DD" in `tz`. */
function dayKeyIn(ms, tz) {
  let f = dayFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormatters.set(tz, f);
  }
  return f.format(new Date(ms));
}

function parseHM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ""));
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return v >= 0 && v <= 24 * 60 ? v : null;
}

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

function addDays(key, n) {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + n * DAY_MS);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

function isValidTimeZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Candidate slot starts (UTC ms) for one schedule between [fromMs, toMs).
 * sched: { timezone, hours: { mon: [{start,end}] }, overrides: { "YYYY-MM-DD": [{start,end}] } }
 * An override replaces that day's weekly hours; an empty array blocks the day.
 */
function scheduleStarts(sched, { dur, step, fromMs, toMs }) {
  const tz = isValidTimeZone(sched?.timezone) ? sched.timezone : "UTC";
  const out = [];
  const firstKey = addDays(dayKeyIn(fromMs, tz), -1);
  const lastKey = addDays(dayKeyIn(toMs, tz), 1);
  for (let key = firstKey, guard = 0; key <= lastKey && guard < 400; key = addDays(key, 1), guard++) {
    const [y, mo, d] = key.split("-").map(Number);
    const dow = DAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
    const override = sched?.overrides && Object.prototype.hasOwnProperty.call(sched.overrides, key) ? sched.overrides[key] : undefined;
    const windows = Array.isArray(override) ? override : sched?.hours?.[dow] || [];
    for (const win of windows) {
      const ws = parseHM(win.start), we = parseHM(win.end);
      if (ws === null || we === null || we <= ws) continue;
      for (let m = ws; m + dur <= we; m += step) {
        const start = zonedToUtc(y, mo, d, Math.floor(m / 60), m % 60, tz);
        if (start >= fromMs && start < toMs) out.push(start);
      }
    }
  }
  return out;
}

/**
 * cfg: { timezone, hours:{mon:[{start,end}],...}, date_overrides:{ "YYYY-MM-DD": [...] },
 *        memberSchedules:{ uid: { timezone, hours, overrides } },
 *        duration_minutes, slot_interval_minutes, buffer_before, buffer_after, min_notice_minutes,
 *        max_days_ahead, max_per_day, mode ("round_robin" | "collective"), seats_per_slot,
 *        round_robin_strategy ("availability" | "equal_distribution") }
 * members: [uid]   busy: { uid: [{start,end}] (ms) }   booked: { uid: { "YYYY-MM-DD": count } }
 * seatsTaken: { isoStart: count } (class / service calendars)   recentCounts: { uid: count } (equal distribution)
 * range: { from:"YYYY-MM-DD", to:"YYYY-MM-DD" } interpreted in cfg.timezone
 * Returns [{ start, end, members:[uid], seats_left? }] (ISO strings), sorted by start.
 */
function computeSlots(cfg, { members, busy = {}, booked = {}, seatsTaken = {}, recentCounts = null, range, now = Date.now() }) {
  const tz = isValidTimeZone(cfg.timezone) ? cfg.timezone : "UTC";
  const dur = Math.max(5, Number(cfg.duration_minutes) || 30);
  const step = Math.max(5, Number(cfg.slot_interval_minutes) || dur);
  const before = Math.max(0, Number(cfg.buffer_before) || 0) * MIN;
  const after = Math.max(0, Number(cfg.buffer_after) || 0) * MIN;
  const earliest = now + Math.max(0, Number(cfg.min_notice_minutes) || 0) * MIN;
  const latest = now + Math.max(1, Number(cfg.max_days_ahead) || 60) * DAY_MS;
  const perDay = Math.max(0, Number(cfg.max_per_day) || 0);
  const seats = Math.max(1, Number(cfg.seats_per_slot) || 1);
  const mode = cfg.mode === "collective" ? "collective" : "round_robin";
  const uids = (members || []).filter(Boolean);
  if (!uids.length || !range?.from || !range?.to) return [];

  const [fy, fm, fd] = range.from.split("-").map(Number);
  const [ty, tm, td] = addDays(range.to, 1).split("-").map(Number);
  const fromMs = zonedToUtc(fy, fm, fd, 0, 0, tz);
  const toMs = zonedToUtc(ty, tm, td, 0, 0, tz);

  // start ms -> Set(uid) of members whose working hours contain that slot
  const working = new Map();
  for (const uid of uids) {
    const sched = cfg.memberSchedules?.[uid] || { timezone: tz, hours: cfg.hours, overrides: cfg.date_overrides };
    for (const s of scheduleStarts(sched, { dur, step, fromMs, toMs })) {
      if (!working.has(s)) working.set(s, new Set());
      working.get(s).add(uid);
    }
  }

  const minRecent = recentCounts ? Math.min(...uids.map((u) => recentCounts[u] || 0)) : 0;
  const preferred = recentCounts ? new Set(uids.filter((u) => (recentCounts[u] || 0) === minRecent)) : null;

  const build = (restrictToPreferred) => {
    const out = [];
    for (const start of [...working.keys()].sort((a, b) => a - b)) {
      if (out.length >= 2000) break;
      const end = start + dur * MIN;
      if (start < earliest || start > latest) continue;
      const iso = new Date(start).toISOString();
      const taken = Number(seatsTaken[iso]) || 0;
      if (taken >= seats) continue;
      const key = dayKeyIn(start, tz);
      const inHours = working.get(start);
      const free = uids.filter((uid) => {
        if (!inHours.has(uid)) return false;
        if (perDay && (booked[uid]?.[key] || 0) >= perDay) return false;
        return !(busy[uid] || []).some((b) => overlaps(start - before, end + after, b.start, b.end));
      });
      let pool = free;
      if (mode === "round_robin" && restrictToPreferred && preferred) pool = free.filter((u) => preferred.has(u));
      const ok = mode === "collective" ? free.length === uids.length : pool.length > 0;
      if (!ok) continue;
      const slot = { start: iso, end: new Date(end).toISOString(), members: mode === "collective" ? free : pool };
      if (seats > 1) slot.seats_left = seats - taken;
      out.push(slot);
    }
    return out;
  };

  const strict = mode === "round_robin" && cfg.round_robin_strategy === "equal_distribution" && preferred;
  const out = build(Boolean(strict));
  // Equal distribution only offers the next-in-line member's times; if they have none in this window, fall back to everyone.
  return strict && out.length === 0 ? build(false) : out;
}

/**
 * Round robin pick.
 *   availability (default): highest priority member first, then fewest recent bookings, then uid.
 *   equal_distribution: fewest recent bookings first, then priority, then uid.
 * priorities: { uid: number } (higher wins). Deterministic.
 */
function pickMember(candidates, recentCounts = {}, { strategy = "availability", priorities = {} } = {}) {
  const pr = (u) => Number(priorities[u]) || 0;
  const rc = (u) => recentCounts[u] || 0;
  return (
    [...candidates].sort((a, b) =>
      strategy === "equal_distribution"
        ? rc(a) - rc(b) || pr(b) - pr(a) || String(a).localeCompare(String(b))
        : pr(b) - pr(a) || rc(a) - rc(b) || String(a).localeCompare(String(b))
    )[0] || null
  );
}

/** Appointments -> busy intervals for one member. */
function busyFromAppointments(appts, { allDayBlocks = true } = {}) {
  return appts
    .filter((a) => a.status !== "cancelled" && a.busy !== false && !(a.all_day && !allDayBlocks))
    .map((a) => ({ start: new Date(a.start_time).getTime(), end: new Date(a.end_time || a.start_time).getTime() }))
    .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end));
}

module.exports = { computeSlots, pickMember, busyFromAppointments, zonedToUtc, tzOffsetMs, dayKeyIn, scheduleStarts, isValidTimeZone, addDays, DAYS };
