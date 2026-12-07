/** The dashboard's date range presets -> { from, to, tz } (ISO). Pure: Node tests import it. */
export const RANGE_PRESETS = [
  { key: "today", label: "Today" }, // i18n-ignore: English fallback; shown through dashboard:range.preset
  { key: "7d", label: "7 days" }, // i18n-ignore: English fallback; shown through dashboard:range.preset
  { key: "30d", label: "30 days" }, // i18n-ignore: English fallback; shown through dashboard:range.preset
  { key: "90d", label: "90 days" }, // i18n-ignore: English fallback; shown through dashboard:range.preset
  { key: "month", label: "This month" }, // i18n-ignore: English fallback; shown through dashboard:range.preset
  { key: "custom", label: "Custom" }, // i18n-ignore: English fallback; shown through dashboard:range.preset
];

const startOfLocalDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** -> { from, to, tz } or null (a custom range not filled in yet / backwards). `to` is the end of today (exclusive). */
export function dashboardRange(preset, custom = {}, now = new Date()) {
  let tz = "UTC";
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { /* keep UTC */ }
  const today = startOfLocalDay(now);
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const back = (days) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1);
  let from;
  let to = end;
  if (preset === "today") from = today;
  else if (preset === "7d") from = back(7);
  else if (preset === "90d") from = back(90);
  else if (preset === "month") from = new Date(today.getFullYear(), today.getMonth(), 1);
  else if (preset === "custom") {
    const a = /^\d{4}-\d{2}-\d{2}$/.test(custom.from || "") ? new Date(`${custom.from}T00:00:00`) : null;
    const b = /^\d{4}-\d{2}-\d{2}$/.test(custom.to || "") ? new Date(`${custom.to}T00:00:00`) : null;
    if (!a || !b || Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b < a) return null;
    from = a;
    to = new Date(b.getFullYear(), b.getMonth(), b.getDate() + 1);
  } else from = back(30);
  return { from: from.toISOString(), to: to.toISOString(), tz };
}
