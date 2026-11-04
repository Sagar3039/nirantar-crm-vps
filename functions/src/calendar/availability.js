/**
 * Availability engine for booking calendars (the GHL "calendar" concept):
 * working hours in a time zone, slot length/interval, buffers, minimum notice,
 * booking window, daily limits, and team modes (round robin / collective).
 * Busy time comes from every appointment owned by a member - which includes
 * events synced from Google / Outlook (only those marked Busy block time).
 *
 * Everything here is pure (no Firestore / network) so it is unit tested.
 */
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MIN = 60000;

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

function parseHM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * cfg: { timezone, hours:{mon:[{start,end}],...}, duration_minutes, slot_interval_minutes,
 *        buffer_before, buffer_after, min_notice_minutes, max_days_ahead, max_per_day, mode }
 * members: [uid]   busy: { uid: [{start,end}] (ms) }   booked: { uid: { "YYYY-MM-DD": count } }
 * range: { from:"YYYY-MM-DD", to:"YYYY-MM-DD" } interpreted in cfg.timezone
 * Returns [{ start, end, members:[uid] }] (ISO strings).
 */
function computeSlots(cfg, { members, busy = {}, booked = {}, range, now = Date.now() }) {
  const tz = cfg.timezone || "UTC";
  const dur = Math.max(5, Number(cfg.duration_minutes) || 30);
  const step = Math.max(5, Number(cfg.slot_interval_minutes) || dur);
  const before = Math.max(0, Number(cfg.buffer_before) || 0) * MIN;
  const after = Math.max(0, Number(cfg.buffer_after) || 0) * MIN;
  const earliest = now + Math.max(0, Number(cfg.min_notice_minutes) || 0) * MIN;
  const latest = now + Math.max(1, Number(cfg.max_days_ahead) || 60) * 86400000;
  const perDay = Math.max(0, Number(cfg.max_per_day) || 0);
  const mode = cfg.mode === "collective" ? "collective" : "round_robin";
  const out = [];

  const [fy, fm, fd] = range.from.split("-").map(Number);
  const [ty, tm, td] = range.to.split("-").map(Number);
  const endDay = Date.UTC(ty, tm - 1, td);
  for (let day = Date.UTC(fy, fm - 1, fd); day <= endDay && out.length < 2000; day += 86400000) {
    const dt = new Date(day);
    const y = dt.getUTCFullYear(), mo = dt.getUTCMonth() + 1, d = dt.getUTCDate();
    const key = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    for (const win of cfg.hours?.[DAYS[dt.getUTCDay()]] || []) {
      const ws = parseHM(win.start), we = parseHM(win.end);
      if (ws === null || we === null || we <= ws) continue;
      for (let m = ws; m + dur <= we; m += step) {
        const start = zonedToUtc(y, mo, d, Math.floor(m / 60), m % 60, tz);
        const end = start + dur * MIN;
        if (start < earliest || start > latest) continue;
        const free = members.filter((uid) => {
          if (perDay && (booked[uid]?.[key] || 0) >= perDay) return false;
          return !(busy[uid] || []).some((b) => overlaps(start - before, end + after, b.start, b.end));
        });
        const ok = mode === "collective" ? free.length === members.length && members.length > 0 : free.length > 0;
        if (ok) out.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), members: free });
      }
    }
  }
  return out;
}

/** Round robin: member with the fewest recent bookings wins; ties break by uid so the result is deterministic. */
function pickMember(candidates, recentCounts = {}) {
  return [...candidates].sort((a, b) => (recentCounts[a] || 0) - (recentCounts[b] || 0) || String(a).localeCompare(String(b)))[0] || null;
}

/** Appointments -> busy intervals for one member. */
function busyFromAppointments(appts, { allDayBlocks = true } = {}) {
  return appts
    .filter((a) => a.status !== "cancelled" && a.busy !== false && !(a.all_day && !allDayBlocks))
    .map((a) => ({ start: new Date(a.start_time).getTime(), end: new Date(a.end_time || a.start_time).getTime() }))
    .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end));
}

module.exports = { computeSlots, pickMember, busyFromAppointments, zonedToUtc, tzOffsetMs, DAYS };
