/**
 * Business-hours clock of the support desk SLA engine. A calendar (model.js DEFAULT_CALENDARS):
 *   { mode: "24x7" | "business", timezone: "Asia/Kolkata", hours: { mon: [["09:00","18:00"]], ... }, holidays: ["2026-12-25"] }
 * Working windows are wall-clock times in the calendar's time zone (daylight saving aware: every day is converted on its
 * own); holidays are whole local dates without working time. Pure: no database, no clock of its own.
 *
 *   businessMinutesBetween(cal, a, b)   working minutes in [a, b] (ms)
 *   addBusinessMinutes(cal, start, n)   the instant n working minutes after start (ms)
 *   minutesPerDay(cal)                  one "business day" of this calendar (24x7: 1440)
 */
const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MAX_DAYS = 3700;
const MIN = 60000;
const fmts = new Map();

function fmt(tz) {
  if (!fmts.has(tz)) {
    fmts.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }));
  }
  return fmts.get(tz);
}

/** Local wall-clock parts of an instant in a zone. */
export function zonedParts(ms, tz) {
  const p = {};
  for (const { type, value } of fmt(tz).formatToParts(new Date(ms))) p[type] = value;
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hh: Number(p.hour) % 24, mi: Number(p.minute), ss: Number(p.second) };
}

/** zone offset (ms) at an instant: local wall time - UTC. */
function offsetAt(ms, tz) {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mi, p.ss) - (Math.floor(ms / 1000) * 1000);
}

/** The instant of a local wall-clock time in a zone (a time skipped by a DST change moves forward). */
export function zonedToUtc(y, m, d, hh, mi, tz) {
  const guess = Date.UTC(y, m - 1, d, hh, mi);
  const o1 = offsetAt(guess - offsetAt(guess, tz), tz);
  let t = guess - o1;
  const o2 = offsetAt(t, tz);
  if (o2 !== o1) t = guess - o2;
  return t;
}

const is24 = (cal) => !cal || cal.mode === "24x7" || !cal.hours || !Object.values(cal.hours).some((v) => v && v.length);
const toMin = (s) => { const [h, m] = String(s).split(":").map(Number); return h * 60 + m; };
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** Working windows [startMs, endMs] of one local date. */
function windowsOn(cal, y, m, d) {
  if ((cal.holidays || []).includes(ymd(y, m, d))) return [];
  const key = DAY_KEYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const raw = cal.hours?.[key];
  if (!raw || !raw.length) return [];
  const list = Array.isArray(raw[0]) ? raw : [raw];
  return list.map(([a, b]) => {
    const s = toMin(a);
    const e = toMin(b);
    return [zonedToUtc(y, m, d, Math.floor(s / 60), s % 60, cal.timezone), zonedToUtc(y, m, d, Math.floor(e / 60), e % 60, cal.timezone)];
  }).filter(([s, e]) => e > s);
}

function* days(cal, fromMs) {
  const p = zonedParts(fromMs, cal.timezone);
  for (let i = 0; i < MAX_DAYS; i++) {
    const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + i));
    yield [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
  }
}

export function businessMinutesBetween(cal, a, b) {
  if (!(b > a)) return 0;
  if (is24(cal)) return (b - a) / MIN;
  let total = 0;
  for (const [y, m, d] of days(cal, a)) {
    const wins = windowsOn(cal, y, m, d);
    if (zonedToUtc(y, m, d, 0, 0, cal.timezone) > b) break;
    for (const [s, e] of wins) {
      const from = Math.max(s, a);
      const to = Math.min(e, b);
      if (to > from) total += (to - from) / MIN;
    }
  }
  return total;
}

export function addBusinessMinutes(cal, start, minutes) {
  if (!(minutes > 0)) return start;
  if (is24(cal)) return start + minutes * MIN;
  let left = minutes;
  for (const [y, m, d] of days(cal, start)) {
    for (const [s, e] of windowsOn(cal, y, m, d)) {
      const from = Math.max(s, start);
      if (e <= from) continue;
      const avail = (e - from) / MIN;
      if (avail >= left) return from + left * MIN;
      left -= avail;
    }
  }
  return start + minutes * MIN; // a calendar without any working time in ten years: fall back to wall time
}

/** Average working minutes of a working day (Mon-Fri 09:00-18:00 -> 540); 24x7 -> 1440. */
export function minutesPerDay(cal) {
  if (is24(cal)) return 1440;
  const lens = Object.values(cal.hours).filter((v) => v && v.length).map((raw) => (Array.isArray(raw[0]) ? raw : [raw]).reduce((n, [a, b]) => n + Math.max(0, toMin(b) - toMin(a)), 0));
  return lens.length ? Math.round(lens.reduce((a, b) => a + b, 0) / lens.length) : 1440;
}

/** "15 minutes", "4 hours", "2 business days" for a target on this calendar. */
export function describeMinutes(cal, minutes) {
  const n = Number(minutes) || 0;
  const biz = !is24(cal);
  const per = minutesPerDay(cal);
  const plural = (v, w) => `${v} ${w}${v === 1 ? "" : "s"}`;
  if (n < 60) return plural(n, "minute");
  if (n < per || n % per) {
    const h = Math.round((n / 60) * 10) / 10;
    return plural(h, biz ? "business hour" : "hour");
  }
  return plural(n / per, biz ? "business day" : "day");
}

/** A time zone as people say it: "India time", "London time"; "UTC" as it is. */
export function timezoneName(timezone) {
  const tz = String(timezone || "UTC");
  if (/^Asia\/(Kolkata|Calcutta)$/.test(tz)) return "India time";
  return tz.includes("/") ? `${tz.split("/").pop().replace(/_/g, " ")} time` : tz;
}

/** "Mon-Fri 09:00-18:00 (India time)" or "24x7". */
export function describeCalendar(cal) {
  if (is24(cal)) return "24x7";
  const order = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  const on = order.filter((d) => cal.hours[d]?.length);
  const first = JSON.stringify(cal.hours[on[0]]);
  const same = on.every((d) => JSON.stringify(cal.hours[d]) === first);
  const cap = (d) => d[0].toUpperCase() + d.slice(1);
  const contiguous = on.length > 1 && order.indexOf(on[on.length - 1]) - order.indexOf(on[0]) === on.length - 1;
  const daysText = on.length === 1 ? cap(on[0]) : contiguous ? `${cap(on[0])}-${cap(on[on.length - 1])}` : on.map(cap).join(", ");
  const hrs = (raw) => (Array.isArray(raw[0]) ? raw : [raw]).map(([a, b]) => `${a}-${b}`).join(", ");
  return same ? `${daysText} ${hrs(cal.hours[on[0]])} (${timezoneName(cal.timezone)})` : `${on.map((d) => `${cap(d)} ${hrs(cal.hours[d])}`).join("; ")} (${timezoneName(cal.timezone)})`;
}
