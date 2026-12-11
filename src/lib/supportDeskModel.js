/**
 * Support desk (agent console, widget): the lists and labels of server/src/support/desk/model.js for the browser, plus
 * the SLA countdown wording. tests/support-desk-model.test.js keeps the two copies equal.
 */
import { lt } from "./libText.js";
export const STATES = Object.freeze(["new", "triage", "assigned", "in_progress", "waiting_on_customer", "escalated", "resolved", "closed", "reopened"]);
export const STATE_LABELS = Object.freeze({
  new: "New", triage: "Triage", assigned: "Assigned", in_progress: "In Progress", waiting_on_customer: "Waiting on Customer",
  escalated: "Escalated", resolved: "Resolved", closed: "Closed", reopened: "Reopened",
});
export const DONE_STATES = Object.freeze(["resolved", "closed"]);
export const SEVERITIES = Object.freeze(["P1", "P2", "P3", "P4"]);
export const SEVERITY_LABELS = Object.freeze({ P1: "P1 - Critical", P2: "P2 - High", P3: "P3 - Medium", P4: "P4 - Low" });
export const MODULES = Object.freeze([
  "contacts", "conversations", "calendars", "opportunities", "marketing", "automation", "sites", "payments", "phone",
  "reporting", "settings", "billing", "integrations", "other",
]);
export const MODULE_LABELS = Object.freeze({
  contacts: "Contacts", conversations: "Conversations", calendars: "Calendars", opportunities: "Opportunities", marketing: "Marketing",
  automation: "Automation", sites: "Sites & Funnels", payments: "Payments", phone: "Phone System", reporting: "Reporting",
  settings: "Settings", billing: "Billing & Plans", integrations: "Integrations", other: "Other",
});
export const CHANNEL_LABELS = Object.freeze({ widget: "In-app widget", email: "Email", web_form: "Web form", phone: "Phone", chat: "Assistant hand-off" });
export const TIERS = Object.freeze(["free", "gold", "platinum"]);
export const TIER_LABELS = Object.freeze({ free: "Free", gold: "Gold", platinum: "Platinum" });
/** Subscription plans (billing) and their names: Support Desk > Settings maps each to a support plan. */
export const BILLING_PLAN_LABELS = Object.freeze({ package_1: "Package 1", package_2: "Package 2", package_3: "Package 3", package_4: "Package 4", starter: "Starter", unlimited: "Unlimited", agency_pro: "Agency Pro" });
export const LEVELS = Object.freeze(["L1", "L2", "L3"]);
export const CLOSE_REASONS = Object.freeze(["merged", "duplicate", "spam", "no_response", "confirmed", "auto"]);

export const VIEWS = Object.freeze([
  { key: "mine", get label() { return lt("supportDesk.views.mine", {}, "My Cases"); } }, { key: "unassigned", get label() { return lt("supportDesk.views.unassigned", {}, "Unassigned"); } }, { key: "open", get label() { return lt("supportDesk.views.open", {}, "All Open"); } },
  { key: "breaching", get label() { return lt("supportDesk.views.breaching", {}, "SLA at Risk"); } }, { key: "escalated", get label() { return lt("supportDesk.views.escalated", {}, "Escalated"); } }, { key: "waiting", get label() { return lt("supportDesk.views.waiting", {}, "Waiting on Customer"); } },
  { key: "war_room", get label() { return lt("supportDesk.views.war_room", {}, "War Room"); } }, { key: "resolved", get label() { return lt("supportDesk.views.resolved", {}, "Resolved & Closed"); } },
]);

const STATE_TONE = { new: "blue", triage: "blue", assigned: "blue", in_progress: "amber", waiting_on_customer: "neutral", escalated: "red", resolved: "green", closed: "neutral", reopened: "amber" };
export const stateMeta = (s) => ({ label: STATE_LABELS[s] || s || lt("supportDesk.states.unknown", {}, "Unknown"), tone: STATE_TONE[s] || "neutral" });
const SEV_TONE = { P1: "red", P2: "amber", P3: "blue", P4: "neutral" };
export const severityTone = (s) => SEV_TONE[s] || "neutral";

/** "2 h 05 m", "3 d 4 h", "45 m" for a number of minutes (absolute value). */
export function formatMinutes(min) {
  const m = Math.round(Math.abs(Number(min) || 0));
  if (m < 60) return `${m} m`;
  if (m < 1440) return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} m`;
  return `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
}

/**
 * The countdown of one SLA milestone (server slaView) at `now`:
 * -> { text, tone: green | amber | red | neutral, label }  label: "First response" | "Resolution"
 * Running clocks count down to due_at (wall time); a paused clock says so; met / breached ones say how they ended.
 */
export function slaCountdown(sla, now = Date.now()) {
  if (!sla) return null;
  const label = sla.kind === "first_response" ? "First response" : "Resolution";
  if (sla.status === "met") return { label, text: "Met", tone: "green" };
  if (sla.status === "met_late") return { label, text: "Met late", tone: "amber" };
  if (sla.status === "paused") return { label, text: "Paused (waiting on customer)", tone: "neutral" };
  const due = Date.parse(sla.due_at || "");
  const left = Number.isFinite(due) ? (due - now) / 60000 : Number(sla.remaining) || 0;
  if (sla.status === "breached" || left <= 0) return { label, text: `Breached ${formatMinutes(left)} ago`, tone: "red" };
  return { label, text: `${formatMinutes(left)} left`, tone: sla.status === "warning" ? "amber" : "green" };
}

/** Moves the console offers from a status (the server's TRANSITIONS; it checks again). */
export const TRANSITIONS = Object.freeze({
  new: ["triage", "assigned", "in_progress", "waiting_on_customer", "escalated", "resolved", "closed"],
  triage: ["assigned", "in_progress", "waiting_on_customer", "escalated", "resolved", "closed"],
  assigned: ["triage", "in_progress", "waiting_on_customer", "escalated", "resolved", "closed"],
  in_progress: ["assigned", "waiting_on_customer", "escalated", "resolved", "closed"],
  waiting_on_customer: ["in_progress", "escalated", "resolved", "closed"],
  escalated: ["assigned", "in_progress", "waiting_on_customer", "resolved", "closed"],
  resolved: ["closed", "reopened"],
  closed: ["reopened"],
  reopened: ["assigned", "in_progress", "waiting_on_customer", "escalated", "resolved", "closed"],
});

/** Timeline line of one case event (server case_events). */
export function eventText(e) {
  const p = e.payload || {};
  const st = (s) => STATE_LABELS[s] || s;
  switch (e.type) {
    case "created": return `Case opened by ${CHANNEL_LABELS[p.channel] || p.channel} (${p.severity}, ${TIER_LABELS[p.tier] || p.tier}, ${MODULE_LABELS[p.module] || p.module})${p.verified === false ? " - unverified sender" : ""}`;
    case "migrated": return `Request from before the support desk (was "${p.legacy_status}")`;
    case "status": return `${st(e.from)} → ${st(e.to)}${p.reason === "auto_triage" ? " (auto-triage)" : p.reason ? ` (${String(p.reason).replace(/_/g, " ")})` : ""}`;
    case "queued": return `Queued: ${p.queue_name || p.queue}`;
    case "assigned": return `Assigned to ${p.assignee_name || p.assignee}${p.reason === "sticky" ? " (previous agent)" : p.reason === "load_balanced" ? " (load-balanced)" : p.reason === "replied" ? " (answered first)" : ""}`;
    case "unassigned": return "Unassigned";
    case "agent_reply": return p.first ? "First response sent" : "Agent replied";
    case "customer_reply": return `Customer replied${p.channel === "email" ? " by e-mail" : ""}`;
    case "note": return "Internal note added";
    case "updated": return `Changed ${Object.entries(p).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v?.before ?? "none"} → ${v?.after ?? "none"}`).join(", ")}`;
    case "war_room": return p.on === false || p.war_room?.after === false ? "War room closed" : "War room opened";
    case "escalated": return `Escalated ${p.from_level} → ${p.to_level === "manager" ? "manager" : p.to_level} (${p.trigger})${p.summary ? `: ${p.summary}` : ""}`;
    case "sla_warning": return `SLA warning: ${p.milestone === "first_response" ? "first response" : "resolution"} at ${p.pct}%`;
    case "sla_breach": return `SLA breached: ${p.milestone === "first_response" ? "first response" : "resolution"}`;
    case "waiting_nudge": return `Reminder sent: pending closure${p.close_at ? ` on ${new Date(p.close_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""}`;
    case "sla_breach_reason": return `SLA miss reason (${p.milestone === "first_response" ? "first response" : "resolution"}): ${p.label || p.reason}${p.note ? ` - ${p.note}` : ""}`;
    case "merged": return `Merged into case #${p.into_number}`;
    case "merge_received": return `Case #${p.from_number} merged into this one${p.subject ? ` ("${p.subject}")` : ""}`;
    case "csat": return `Customer rated ${p.score}/5${p.comment ? `: "${p.comment}"` : ""}`;
    default: return e.type.replace(/_/g, " ");
  }
}

/** Minutes <-> "hours" fields of the SLA settings form. */
export const minutesToHours = (m) => Math.round((Number(m) / 60) * 100) / 100;
export const hoursToMinutes = (h) => Math.max(1, Math.round(Number(h) * 60));
