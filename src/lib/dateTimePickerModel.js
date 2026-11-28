/**
 * Pure helpers of the shared date & time picker (src/components/ui/date-time-picker.jsx). Values are wall-clock
 * strings "YYYY-MM-DDTHH:mm" - the same format as an <input type="datetime-local"> - so the picker is a drop-in
 * replacement and the time zone stays the caller's business (a sub-account zone, or the browser's).
 */

const pad2 = (n) => String(n).padStart(2, "0");
const VALUE_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "YYYY-MM-DDTHH:mm[:ss]" -> { y, mo, d, h, mi }, or null when empty / not a real date & time. */
export function parseLocal(value) {
  if (!value) return null;
  const m = VALUE_RE.exec(String(value).trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1, 6).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59) return null;
  if (d > daysInMonth(y, mo)) return null;
  return { y, mo, d, h, mi };
}

export function daysInMonth(y, mo) {
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

/** { y, mo, d, h, mi } -> "YYYY-MM-DDTHH:mm". */
export function formatLocal(p) {
  if (!p) return "";
  return `${String(p.y).padStart(4, "0")}-${pad2(p.mo)}-${pad2(p.d)}T${pad2(p.h)}:${pad2(p.mi)}`;
}

/** A value cut to the minute ("…T09:30:15" -> "…T09:30"); "" when not valid. */
export const normalizeLocal = (value) => formatLocal(parseLocal(value));

/** Wall-clock "now" in `timeZone` (the browser's zone when not given or unknown), as a picker value. */
export function nowLocal(timeZone, ms = Date.now()) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || undefined, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(ms));
  } catch {
    return nowLocal(undefined, ms);
  }
  const get = (t) => Number(parts.find((p) => p.type === t)?.value);
  return formatLocal({ y: get("year"), mo: get("month"), d: get("day"), h: get("hour") % 24, mi: get("minute") });
}

/** The picker value with its date replaced; the time is kept (or `fallbackTime` "HH:mm" when there was none). */
export function withDate(value, { y, mo, d }, fallbackTime = "09:00") {
  const cur = parseLocal(value);
  const [fh, fm] = String(fallbackTime).split(":").map(Number);
  return formatLocal({ y, mo, d, h: cur ? cur.h : fh || 0, mi: cur ? cur.mi : fm || 0 });
}

/** The picker value with its time replaced; the date is kept (or taken from `fallbackDate`, a picker value). */
export function withTime(value, { h, mi }, fallbackDate) {
  const cur = parseLocal(value) || parseLocal(fallbackDate);
  if (!cur) return "";
  return formatLocal({ ...cur, h, mi });
}

/** 24-hour clock -> { hour12: 1..12, pm }. */
export const to12h = (h) => ({ hour12: h % 12 === 0 ? 12 : h % 12, pm: h >= 12 });

/** 12-hour clock -> 0..23. */
export const from12h = (hour12, pm) => (hour12 % 12) + (pm ? 12 : 0);

/** Minutes offered in the minute column: every `step`, plus the value's own minute when it is off the step. */
export function minuteOptions(step = 5, current = null) {
  const s = Math.max(1, Math.min(30, Math.floor(Number(step) || 1)));
  const list = [];
  for (let m = 0; m < 60; m += s) list.push(m);
  if (Number.isInteger(current) && current >= 0 && current < 60 && !list.includes(current)) list.push(current);
  return list.sort((a, b) => a - b);
}

/** Next minute on the step at or after `value`'s time ("09:31", step 5 -> "09:35"); rolls into the next hour / day. */
export function roundUpToStep(value, step = 5) {
  const p = parseLocal(value);
  if (!p) return "";
  const s = Math.max(1, Math.floor(Number(step) || 1));
  const mins = Math.ceil((p.h * 60 + p.mi) / s) * s;
  if (mins < 24 * 60) return formatLocal({ ...p, h: Math.floor(mins / 60), mi: mins % 60 });
  const next = new Date(Date.UTC(p.y, p.mo - 1, p.d + 1));
  return formatLocal({ y: next.getUTCFullYear(), mo: next.getUTCMonth() + 1, d: next.getUTCDate(), h: 0, mi: (mins - 24 * 60) % 60 });
}

/** Compares two picker values (both normalized to the minute); "" sorts first. */
export const compareLocal = (a, b) => {
  const x = normalizeLocal(a);
  const y = normalizeLocal(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** True when `value` is set and earlier than `min` (also set). */
export const isBeforeMin = (value, min) => Boolean(normalizeLocal(value) && normalizeLocal(min)) && compareLocal(value, min) < 0;

/** True when `value` is set and later than `max` (also set). */
export const isAfterMax = (value, max) => Boolean(normalizeLocal(value) && normalizeLocal(max)) && compareLocal(value, max) > 0;

/** "Nov 28, 2026, 9:30 AM" - read from the wall-clock value itself, so no time zone shifts it. */
export function displayLocal(value) {
  const p = parseLocal(value);
  if (!p) return "";
  const { hour12, pm } = to12h(p.h);
  return `${MONTHS[p.mo - 1]} ${p.d}, ${p.y}, ${hour12}:${pad2(p.mi)} ${pm ? "PM" : "AM"}`;
}

/** Index after a key press in a list of `length` options (ArrowUp / ArrowDown / Home / End); null for other keys. */
export function listKeyIndex(key, index, length) {
  if (!length) return null;
  const i = index < 0 ? 0 : index;
  if (key === "ArrowDown") return Math.min(length - 1, i + 1);
  if (key === "ArrowUp") return Math.max(0, i - 1);
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  if (key === "PageDown") return Math.min(length - 1, i + 5);
  if (key === "PageUp") return Math.max(0, i - 5);
  return null;
}
