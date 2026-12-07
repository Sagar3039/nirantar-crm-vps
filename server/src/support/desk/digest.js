/**
 * The daily manager digest (Support Desk > Settings digest_enabled / digest_hour): once a day, at the hour on the
 * business-hours calendar's clock, every support manager gets one e-mail with
 *   - the SLA breaches of the last 24 hours (first response / resolution, the cases),
 *   - the backlog by priority now (open, breached, unassigned),
 *   - CSAT (last 24 hours and last 7 days).
 * digestDue says whether today's digest is due; buildDigest turns the numbers into the e-mail (support/mail.js format).
 */
import { zonedParts } from "./clock.js";

const SEV_LABEL = { P1: "P1 - Critical", P2: "P2 - High", P3: "P3 - Medium", P4: "P4 - Low" };
const KIND = { first_response: "first response", resolution: "resolution" };

export const digestTimezone = (settings) => (settings.calendars.find((c) => c.mode === "business") || settings.calendars[0])?.timezone || "UTC";

/** -> the local day "YYYY-MM-DD" when the digest is due at `now`, else null (switched off / before the hour). */
export function digestDue(settings, now) {
  if (!settings.digest_enabled) return null;
  const p = zonedParts(now, digestTimezone(settings));
  if (p.hh < settings.digest_hour) return null;
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

const avg = (v) => (v === null || v === undefined ? "no ratings" : `${Number(v).toFixed(1)} / 5`);

/**
 * data: { day, breaches: { first_response, resolution, cases: [{ number, subject, severity, kind }] },
 *         backlog: [{ severity, open, breached, unassigned }], csat: { day: { count, avg }, week: { count, avg } } }
 * -> { subject, title, intro, blocks, button }
 */
export function buildDigest(data) {
  const b = data.breaches;
  const total = b.first_response + b.resolution;
  const open = data.backlog.reduce((n, r) => n + r.open, 0);
  const breachedOpen = data.backlog.reduce((n, r) => n + r.breached, 0);
  const blocks = [
    { type: "rows", rows: [["SLA breaches (last 24 hours)", String(total)], ["First response", String(b.first_response)], ["Resolution", String(b.resolution)]] },
  ];
  if (b.cases.length) {
    blocks.push({ type: "list", items: b.cases.slice(0, 10).map((c) => ({ title: `#${c.number} ${c.subject}`, text: `${c.severity} · ${KIND[c.kind] || c.kind} missed` })), more: b.cases.length > 10 ? `and ${b.cases.length - 10} more` : undefined });
  }
  blocks.push("Backlog by priority (open now):");
  blocks.push({ type: "rows", rows: data.backlog.map((r) => [SEV_LABEL[r.severity] || r.severity, `${r.open} open · ${r.breached} breached · ${r.unassigned} unassigned`]) });
  blocks.push({ type: "rows", rows: [["CSAT, last 24 hours", `${avg(data.csat.day.avg)} (${data.csat.day.count} ratings)`], ["CSAT, last 7 days", `${avg(data.csat.week.avg)} (${data.csat.week.count} ratings)`]] });
  return {
    subject: `Support desk daily summary ${data.day}: ${total} SLA breach${total === 1 ? "" : "es"}, ${open} open`,
    title: "Support desk: daily summary",
    intro: `${data.day}. ${total} SLA breach${total === 1 ? "" : "es"} in the last 24 hours; ${open} open case${open === 1 ? "" : "s"}, ${breachedOpen} of them past their SLA.`,
    blocks,
    button: { label: "Open Support Desk", path: "/platform/support-desk" },
  };
}
