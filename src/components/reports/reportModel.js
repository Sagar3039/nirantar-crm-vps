/** Pure sums of the call / appointment reports (tests/call-reports.test.js). */
export const CALL_COLORS = { answered: "#10b981", missed: "#f97316", voicemail: "#3b82f6", "no-answer": "#f97316", busy: "#eab308", failed: "#ef4444", cancelled: "#94a3b8", open: "#8b5cf6" };
export const APPT_STATUSES = ["scheduled", "confirmed", "showed", "no_show", "cancelled", "rescheduled", "invalid"];
export const APPT_COLORS = { scheduled: "#3b82f6", confirmed: "#8b5cf6", showed: "#10b981", no_show: "#f97316", cancelled: "#ef4444", rescheduled: "#eab308", invalid: "#94a3b8" };

/** Buckets (direction, outcome, first_time, n, seconds, talked) of one direction -> { total, seconds, average, slices: [{ key, n }] }. */
export function callTotals(buckets = [], { direction = null, firstTime = false } = {}) {
  const rows = buckets.filter((b) => (!direction || b.direction === direction) && (!firstTime || b.first_time));
  const by = new Map();
  let total = 0;
  let seconds = 0;
  let talked = 0;
  for (const b of rows) {
    total += b.n;
    seconds += b.seconds || 0;
    talked += b.talked || 0;
    by.set(b.outcome, (by.get(b.outcome) || 0) + b.n);
  }
  return { total, seconds, average: talked ? Math.round(seconds / talked) : 0, slices: [...by].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n) };
}

/** Sources of one direction, most calls first, at most `max`. */
export const topSources = (sources = [], direction, max = 8) => sources.filter((s) => s.direction === direction).sort((a, b) => b.n - a.n).slice(0, max)
  .map((s) => ({ ...s, average: s.talked ? Math.round(s.seconds / s.talked) : 0 }));

/** Show rate = showed / (showed + no-show); null when neither happened. */
export const showRate = ({ showed = 0, no_show = 0 }) => (showed + no_show ? Math.round((showed / (showed + no_show)) * 100) : null);
