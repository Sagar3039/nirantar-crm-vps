/**
 * Support desk (Phase 3 of the Inasuitcase CRM master plan, docs/vps/SUPPORT_DESK.md): the pure rules. No database here.
 *
 *   case lifecycle   9 states, the allowed moves, the legacy open / answered / solved mapping of the old requests
 *   severity         P1-P4 (the old priority urgent / high / medium / low maps onto it)
 *   entitlement      Free / Gold / Platinum capability matrix (blueprint section 3.1), plan + admin override + 14-day grace
 *   settings         SLA policies per tier x priority, business-hours calendars with holidays, queues, escalation timers
 *
 * src/lib/supportDeskModel.js repeats the labels and lists for the browser; tests/support-desk-model.test.js fails when
 * the two differ.
 */

export const STATES = Object.freeze(["new", "triage", "assigned", "in_progress", "waiting_on_customer", "escalated", "resolved", "closed", "reopened"]);
export const STATE_LABELS = Object.freeze({
  new: "New", triage: "Triage", assigned: "Assigned", in_progress: "In Progress", waiting_on_customer: "Waiting on Customer",
  escalated: "Escalated", resolved: "Resolved", closed: "Closed", reopened: "Reopened",
});
export const DONE_STATES = Object.freeze(["resolved", "closed"]);
export const OPEN_STATES = Object.freeze(STATES.filter((s) => !DONE_STATES.includes(s)));
export const isOpenState = (s) => OPEN_STATES.includes(s);

/** Where a case may go from each state (blueprint section 6). Closing an open case directly is for merges / duplicates. */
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

export const REOPEN_DAYS = 14;
export const AUTO_CLOSE_DAYS = 7;
export const PAUSE_CAP_DAYS = 3;
/** Waiting on customer: reminder after 2 business days, closed (no_response) after 5. 0 = off. */
export const WAITING_NUDGE_DAYS = 2;
export const WAITING_CLOSE_DAYS = 5;
const DAY_MS = 86400000;

export class DeskError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "DeskError";
    this.code = code;
    if (details) this.details = details;
  }
}
export const bad = (message, details) => new DeskError("invalid-argument", message, details);

/** Until when a resolved / closed case may be reopened (14 days after it was resolved); null when it never was. */
export function reopenUntil(c, days = REOPEN_DAYS) {
  const at = Date.parse(c?.resolved_at || c?.closed_at || "");
  return Number.isFinite(at) ? at + days * DAY_MS : null;
}
export const canReopen = (c, now = Date.now(), days = REOPEN_DAYS) => DONE_STATES.includes(c?.status) && !c?.merged_into && (reopenUntil(c, days) ?? 0) >= now;

/**
 * Checks one move; throws a DeskError the agent / customer can read. opts: { now, reopenDays, reason }
 * - unknown / same state, a move the table does not allow
 * - reopen only within the window; a merged case never reopens
 * - closing an open case needs a reason (merged / duplicate / spam / no_response)
 */
export function checkTransition(c, to, { now = Date.now(), reopenDays = REOPEN_DAYS, reason = "" } = {}) {
  if (!STATES.includes(to)) throw bad(`Status must be one of: ${STATES.map((s) => STATE_LABELS[s]).join(", ")}.`);
  const from = c?.status;
  if (from === to) throw bad(`The case is already ${STATE_LABELS[to]}.`);
  if (!(TRANSITIONS[from] || []).includes(to)) throw new DeskError("failed-precondition", `A case cannot move from ${STATE_LABELS[from] || from} to ${STATE_LABELS[to]}.`);
  if (to === "reopened" && !canReopen(c, now, reopenDays)) {
    throw new DeskError("failed-precondition", c?.merged_into ? "This case was merged into another one and cannot be reopened." : `Cases can be reopened up to ${reopenDays} days after they were resolved. Open a new case instead.`);
  }
  if (to === "closed" && isOpenState(from) && !CLOSE_REASONS.includes(reason)) throw bad("Give a reason to close an open case (merged, duplicate, spam or no response).");
  return true;
}
export const CLOSE_REASONS = Object.freeze(["merged", "duplicate", "spam", "no_response", "confirmed", "auto"]);

/** The old request status the customer pages and the old inbox show. */
export function legacyStatusOf(state) {
  if (state === "waiting_on_customer") return "answered";
  if (DONE_STATES.includes(state)) return "solved";
  return "open";
}
/** Old status -> case state (migration, and a change made in the old inbox). open -> New, or In Progress once worked. */
export function stateFromLegacy(legacy, { worked = false } = {}) {
  if (legacy === "answered") return "waiting_on_customer";
  if (legacy === "solved") return "resolved";
  return worked ? "in_progress" : "new";
}

// ------------------------------------------------------------------ severity, module, channel ----

export const SEVERITIES = Object.freeze(["P1", "P2", "P3", "P4"]);
export const SEVERITY_LABELS = Object.freeze({ P1: "P1 - Critical", P2: "P2 - High", P3: "P3 - Medium", P4: "P4 - Low" });
const SEV_OF_PRIORITY = { urgent: "P1", high: "P2", medium: "P3", low: "P4" };
const PRIORITY_OF_SEV = { P1: "urgent", P2: "high", P3: "medium", P4: "low" };
export const severityFromPriority = (p) => SEV_OF_PRIORITY[p] || null;
export const priorityFromSeverity = (s) => PRIORITY_OF_SEV[s] || null;
/** What the customer's topic suggests until an agent triages (account access blocks work: P2). */
export const severityForTopic = (topic) => ({ access: "P2", bug: "P3", billing: "P3", question: "P4", other: "P4" })[topic] || "P3";
export const bumpSeverity = (s) => SEVERITIES[Math.max(0, SEVERITIES.indexOf(s) - 1)] || s;

export const MODULES = Object.freeze([
  "contacts", "conversations", "calendars", "opportunities", "marketing", "automation", "sites", "payments", "phone",
  "reporting", "settings", "billing", "integrations", "other",
]);
export const MODULE_LABELS = Object.freeze({
  contacts: "Contacts", conversations: "Conversations", calendars: "Calendars", opportunities: "Opportunities", marketing: "Marketing",
  automation: "Automation", sites: "Sites & Funnels", payments: "Payments", phone: "Phone System", reporting: "Reporting",
  settings: "Settings", billing: "Billing & Plans", integrations: "Integrations", other: "Other",
});
const PATH_MODULE = {
  contacts: "contacts", smart_lists: "contacts", conversations: "conversations", inbox: "conversations", calendars: "calendars", calendar: "calendars",
  opportunities: "opportunities", pipelines: "opportunities", marketing: "marketing", email: "marketing", social: "marketing",
  automation: "automation", workflows: "automation", sites: "sites", funnels: "sites", websites: "sites", forms: "sites",
  payments: "payments", invoices: "payments", phone: "phone", calls: "phone", reporting: "reporting", reports: "reporting", dashboard: "reporting",
  settings: "settings", billing: "billing", integrations: "integrations", apps: "integrations",
};
/** The module of the page somebody asked from: /account/<id>/<module>/... -> "contacts". */
export function moduleFromPath(path) {
  const parts = String(path || "").split("?")[0].split("/").filter(Boolean);
  const seg = parts[0] === "account" ? parts[2] : parts[0];
  return PATH_MODULE[String(seg || "").toLowerCase().replace(/-/g, "_")] || "other";
}
export const cleanModule = (m) => (MODULES.includes(m) ? m : null);

export const CHANNELS = Object.freeze(["widget", "email", "web_form", "phone", "chat"]);
export const CHANNEL_LABELS = Object.freeze({ widget: "In-app widget", email: "Email", web_form: "Web form", phone: "Phone", chat: "Assistant hand-off" });
export const LEVELS = Object.freeze(["L1", "L2", "L3"]);
export const LANGUAGES = Object.freeze(["en", "es", "pt", "hi"]);

// ------------------------------------------------------------------ entitlement ----

export const TIERS = Object.freeze(["free", "gold", "platinum"]);
export const TIER_LABELS = Object.freeze({ free: "Free", gold: "Gold", platinum: "Platinum" });
/** Blueprint section 3.1. live_chat / war_room: "none" | "business_hours" | "24x7" ; "none" | "notify" | "full". */
export const DEFAULT_MATRIX = Object.freeze({
  free: { docs: true, chatbot: true, open_case: false, live_chat: "none", phone: false, sla: false, tam: false, war_room: "none" },
  gold: { docs: true, chatbot: true, open_case: true, live_chat: "business_hours", phone: false, sla: true, tam: false, war_room: "notify" },
  platinum: { docs: true, chatbot: true, open_case: true, live_chat: "24x7", phone: true, sla: true, tam: true, war_room: "full" },
});
const CAPS = { docs: "bool", chatbot: "bool", open_case: "bool", live_chat: ["none", "business_hours", "24x7"], phone: "bool", sla: "bool", tam: "bool", war_room: ["none", "notify", "full"] };

/**
 * The support plan of each subscription plan (billing core.cjs PLANS), set in Support Desk > Settings. A plan not in the
 * list gets `default_tier`.
 */
export const DEFAULT_BILLING_PLANS = Object.freeze({ package_1: "gold", package_2: "gold", package_3: "platinum", package_4: "platinum", starter: "gold", unlimited: "gold", agency_pro: "platinum" });
export const BILLING_PLAN_LABELS = Object.freeze({ package_1: "Package 1", package_2: "Package 2", package_3: "Package 3", package_4: "Package 4", starter: "Starter", unlimited: "Unlimited", agency_pro: "Agency Pro" });
/** Subscriptions that ended: Free support. */
const ENDED_BILLING = new Set(["canceled", "expired", "trial_expired", "suspended"]);
/** Billing accounts that never had a subscription: the support plan is the admin's (or the default). */
const NO_BILLING = new Set(["", "none", "incomplete"]);

/**
 * The agency's support plan from its billing account { status, plan_id, past_due_since (ms or ISO) }, or null when
 * billing says nothing (no account / never subscribed). Past due / unpaid: past_due_since from billing, so the grace
 * period and the downgrade follow the invoices without anybody typing a date.
 */
export function supportPlanFromBilling(billing, settings) {
  const st = String(billing?.status || "");
  if (!billing || NO_BILLING.has(st)) return null;
  const s = settings || defaultSettings();
  if (ENDED_BILLING.has(st)) return { plan: "free", past_due_since: null, billing_status: st, billing_plan: billing.plan_id || null };
  const plan = s.billing_plans?.[billing.plan_id] || s.default_tier;
  const raw = billing.past_due_since;
  const ms = typeof raw === "number" ? raw : Date.parse(raw || "");
  const overdue = st === "past_due" || st === "unpaid";
  return {
    plan: overdue && !Number.isFinite(ms) && st === "unpaid" ? "free" : plan,
    past_due_since: overdue && Number.isFinite(ms) ? new Date(ms).toISOString() : null,
    billing_status: st, billing_plan: billing.plan_id || null,
  };
}

/**
 * One agency's support entitlement. row: support_entitlements { plan, override_tier, past_due_since, grace_days }.
 * -> { tier, plan, override, status: active | grace | downgraded, grace_until, capabilities }
 * Past due: GRACE days (default 14) more at the paid tier, then Free until the plan is paid / changed.
 */
export function resolveEntitlement(stored, settings, now = Date.now(), billing = null) {
  const s = settings || defaultSettings();
  const fromBilling = supportPlanFromBilling(billing, s);
  // Billing sets the plan and "past due since"; the admin's override (and grace days) still win.
  const row = fromBilling ? { ...(stored || {}), plan: fromBilling.plan, past_due_since: fromBilling.past_due_since } : stored;
  const plan = TIERS.includes(row?.plan) ? row.plan : s.default_tier;
  const override = TIERS.includes(row?.override_tier) ? row.override_tier : null;
  let tier = override || plan;
  let status = "active";
  let graceUntil = null;
  const pastDue = Date.parse(row?.past_due_since || "");
  if (!override && tier !== "free" && Number.isFinite(pastDue)) {
    const days = Number.isInteger(row?.grace_days) && row.grace_days >= 0 ? row.grace_days : s.grace_days;
    graceUntil = pastDue + days * DAY_MS;
    if (now <= graceUntil) status = "grace";
    else { status = "downgraded"; tier = "free"; }
  }
  return {
    tier, plan, override, status, grace_until: graceUntil ? new Date(graceUntil).toISOString() : null,
    plan_source: fromBilling ? "billing" : TIERS.includes(stored?.plan) ? "manual" : "default",
    billing_status: fromBilling?.billing_status || null, billing_plan: fromBilling?.billing_plan || null,
    past_due_since: Number.isFinite(pastDue) ? new Date(pastDue).toISOString() : null,
    capabilities: { ...(s.matrix[tier] || DEFAULT_MATRIX[tier]) },
  };
}

// ------------------------------------------------------------------ settings (platform_settings "support_desk") ----

const WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const DEFAULT_CALENDARS = Object.freeze([
  {
    id: "business_in", name: "Business hours (India)", mode: "business", timezone: "Asia/Kolkata",
    hours: { mon: [["09:00", "18:00"]], tue: [["09:00", "18:00"]], wed: [["09:00", "18:00"]], thu: [["09:00", "18:00"]], fri: [["09:00", "18:00"]] },
    holidays: [],
  },
  { id: "always", name: "24x7", mode: "24x7", timezone: "UTC", hours: {}, holidays: [] },
]);

const H = 60;
const BD = 9 * H; // one business day of business_in (09:00-18:00)
const D = 24 * H;
/** Blueprint section 8 (minutes on the tier's calendar). Gold: business hours; Platinum: 24x7. */
export const DEFAULT_SLA = Object.freeze({
  gold: {
    calendar: "business_in",
    P1: { first_response: 1 * H, resolution: 8 * H }, P2: { first_response: 4 * H, resolution: 2 * BD },
    P3: { first_response: 1 * BD, resolution: 5 * BD }, P4: { first_response: 2 * BD, resolution: 10 * BD },
  },
  platinum: {
    calendar: "always",
    P1: { first_response: 15, resolution: 4 * H }, P2: { first_response: 1 * H, resolution: 1 * D },
    P3: { first_response: 4 * H, resolution: 2 * D }, P4: { first_response: 1 * D, resolution: 5 * D },
  },
});
/** L1 -> L2 when a case of that severity is not resolved within (minutes on its calendar); P1: war room at once. */
export const DEFAULT_ESCALATION = Object.freeze({ P1: 0, P2: 60, P3: 240, P4: 240 });
export const DEFAULT_QUEUES = Object.freeze([
  { id: "general", name: "General", modules: [], languages: [], tiers: [], level: "L1" },
  { id: "platinum", name: "Platinum", modules: [], languages: [], tiers: ["platinum"], level: "L1" },
  { id: "billing", name: "Billing & Plans", modules: ["billing", "payments"], languages: [], tiers: [], level: "L1" },
  { id: "technical", name: "L2 Technical", modules: [], languages: [], tiers: [], level: "L2" },
]);

/** Why an SLA was missed: the agent picks one per breached milestone (Support Desk > Settings edits the list). */
export const DEFAULT_BREACH_REASONS = Object.freeze([
  { id: "understaffed", label: "Not enough agents on shift" },
  { id: "complex_issue", label: "Complex technical issue" },
  { id: "third_party", label: "Waiting on a third party (provider, carrier, Meta)" },
  { id: "engineering", label: "Waiting on engineering (bug fix)" },
  { id: "wrong_priority", label: "Wrong priority or queue at intake" },
  { id: "missed", label: "Missed in the queue" },
  { id: "other", label: "Other" },
]);
export const reasonId = (label) => String(label || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
/** The label of a reason id; an id no longer in the list reads as its words. */
export function breachReasonLabel(settings, id) {
  if (!id) return "";
  return (settings?.breach_reasons || DEFAULT_BREACH_REASONS).find((r) => r.id === id)?.label || String(id).replace(/_/g, " ");
}
function cleanBreachReasons(list) {
  if (!Array.isArray(list)) throw bad("The SLA breach reasons must be a list.");
  const out = [];
  for (const item of list) {
    const label = String(typeof item === "string" ? item : item?.label || "").trim().slice(0, 80);
    if (!label) continue;
    const id = (typeof item === "object" && /^[a-z0-9_]{1,40}$/.test(item?.id || "") ? item.id : reasonId(label)) || null;
    if (!id || out.some((r) => r.id === id)) continue;
    out.push({ id, label });
  }
  if (!out.length) throw bad("Keep at least one SLA breach reason.");
  if (out.length > 30) throw bad("At most 30 SLA breach reasons.");
  return out;
}

export function defaultSettings() {
  return {
    version: 1, default_tier: "gold", grace_days: 14, reopen_days: REOPEN_DAYS, auto_close_days: AUTO_CLOSE_DAYS, pause_cap_days: PAUSE_CAP_DAYS,
    waiting_nudge_days: WAITING_NUDGE_DAYS, waiting_close_days: WAITING_CLOSE_DAYS, warn_pct: 75, capacity_default: 8, billing_plans: { ...DEFAULT_BILLING_PLANS }, breach_reasons: DEFAULT_BREACH_REASONS.map((r) => ({ ...r })), digest_enabled: true, digest_hour: 9,
    matrix: JSON.parse(JSON.stringify(DEFAULT_MATRIX)), calendars: JSON.parse(JSON.stringify(DEFAULT_CALENDARS)),
    sla: JSON.parse(JSON.stringify(DEFAULT_SLA)), escalation: { ...DEFAULT_ESCALATION }, queues: JSON.parse(JSON.stringify(DEFAULT_QUEUES)),
  };
}

const intIn = (v, min, max, dflt) => (Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max && v !== "" && v !== null ? Number(v) : dflt);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[a-z0-9_-]{1,40}$/;
const text = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const validZone = (tz) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };

function cleanCalendar(c) {
  if (!c || !ID.test(c.id || "")) throw bad("Every calendar needs an id (lower-case letters, digits, - or _).");
  const mode = c.mode === "24x7" ? "24x7" : "business";
  const timezone = validZone(c.timezone) ? c.timezone : null;
  if (!timezone) throw bad(`Calendar "${c.id}": choose a valid time zone (for example Asia/Kolkata).`);
  const hours = {};
  if (mode === "business") {
    for (const d of WEEK) {
      const raw = c.hours?.[d];
      if (!raw || !raw.length) continue;
      const list = (Array.isArray(raw[0]) ? raw : [raw]).map(([a, b]) => [String(a), String(b)]);
      for (const [a, b] of list) if (!TIME.test(a) || !TIME.test(b) || a >= b) throw bad(`Calendar "${c.id}": ${d} hours must look like 09:00-18:00.`);
      hours[d] = list.slice(0, 4);
    }
    if (!Object.keys(hours).length) throw bad(`Calendar "${c.id}" has no working hours.`);
  }
  const holidays = [...new Set((Array.isArray(c.holidays) ? c.holidays : []).map(String).filter((d) => DATE.test(d)))].sort().slice(0, 200);
  return { id: c.id, name: text(c.name, 80) || c.id, mode, timezone, hours, holidays };
}

/** Stored settings over the defaults; throws on anything an admin typed wrong. */
export function cleanSettings(raw = {}) {
  const d = defaultSettings();
  const r = raw && typeof raw === "object" ? raw : {};
  const out = {
    ...d,
    default_tier: TIERS.includes(r.default_tier) ? r.default_tier : d.default_tier,
    grace_days: intIn(r.grace_days, 0, 90, d.grace_days),
    reopen_days: intIn(r.reopen_days, 1, 90, d.reopen_days),
    auto_close_days: intIn(r.auto_close_days, 1, 60, d.auto_close_days),
    pause_cap_days: intIn(r.pause_cap_days, 0, 30, d.pause_cap_days),
    waiting_nudge_days: intIn(r.waiting_nudge_days, 0, 30, d.waiting_nudge_days),
    waiting_close_days: intIn(r.waiting_close_days, 0, 60, d.waiting_close_days),
    warn_pct: intIn(r.warn_pct, 10, 99, d.warn_pct),
    capacity_default: intIn(r.capacity_default, 1, 200, d.capacity_default),
    digest_enabled: typeof r.digest_enabled === "boolean" ? r.digest_enabled : d.digest_enabled,
    digest_hour: intIn(r.digest_hour, 0, 23, d.digest_hour),
  };
  if (out.waiting_close_days > 0 && out.waiting_nudge_days >= out.waiting_close_days) {
    throw bad("The reminder must come before the automatic close: set fewer reminder days than closing days (or 0 for no reminder).");
  }
  if (r.billing_plans && typeof r.billing_plans === "object") {
    for (const [id, tier] of Object.entries(r.billing_plans)) {
      if (!/^[a-z0-9_-]{1,40}$/.test(id)) continue;
      if (!TIERS.includes(tier)) throw bad(`Choose Free, Gold or Platinum for the ${BILLING_PLAN_LABELS[id] || id} plan.`);
      out.billing_plans[id] = tier;
    }
  }
  if (r.breach_reasons !== undefined) out.breach_reasons = cleanBreachReasons(r.breach_reasons);
  if (r.matrix && typeof r.matrix === "object") {
    for (const t of TIERS) {
      const m = r.matrix[t] || {};
      for (const [k, kind] of Object.entries(CAPS)) {
        if (m[k] === undefined) continue;
        if (kind === "bool") out.matrix[t][k] = m[k] === true;
        else if (kind.includes(m[k])) out.matrix[t][k] = m[k];
      }
    }
  }
  if (Array.isArray(r.calendars) && r.calendars.length) {
    out.calendars = r.calendars.slice(0, 20).map(cleanCalendar);
    if (new Set(out.calendars.map((c) => c.id)).size !== out.calendars.length) throw bad("Two calendars have the same id.");
  }
  const calIds = new Set(out.calendars.map((c) => c.id));
  if (r.sla && typeof r.sla === "object") {
    for (const t of ["gold", "platinum"]) {
      const p = r.sla[t];
      if (!p) continue;
      if (p.calendar !== undefined) {
        if (!calIds.has(p.calendar)) throw bad(`The ${TIER_LABELS[t]} SLA uses a calendar that does not exist.`);
        out.sla[t].calendar = p.calendar;
      }
      for (const s of SEVERITIES) {
        for (const k of ["first_response", "resolution"]) {
          const v = p[s]?.[k];
          if (v === undefined) continue;
          const n = intIn(v, 1, 60 * 24 * 90, null);
          if (n === null) throw bad(`${TIER_LABELS[t]} ${s} ${k === "first_response" ? "first response" : "resolution"} must be between 1 minute and 90 days.`);
          out.sla[t][s][k] = n;
        }
        if (out.sla[t][s].first_response > out.sla[t][s].resolution) throw bad(`${TIER_LABELS[t]} ${s}: first response cannot be longer than resolution.`);
      }
    }
  }
  for (const t of ["gold", "platinum"]) if (!calIds.has(out.sla[t].calendar)) out.sla[t].calendar = out.calendars[0].id;
  if (r.escalation && typeof r.escalation === "object") {
    for (const s of SEVERITIES) if (r.escalation[s] !== undefined) out.escalation[s] = intIn(r.escalation[s], 0, 60 * 24 * 30, d.escalation[s]);
  }
  if (Array.isArray(r.queues) && r.queues.length) {
    out.queues = r.queues.slice(0, 50).map((q) => {
      if (!ID.test(q?.id || "")) throw bad("Every queue needs an id (lower-case letters, digits, - or _).");
      return {
        id: q.id, name: text(q.name, 80) || q.id,
        modules: (Array.isArray(q.modules) ? q.modules : []).filter((m) => MODULES.includes(m)),
        languages: (Array.isArray(q.languages) ? q.languages : []).map((l) => text(l, 10).toLowerCase()).filter(Boolean).slice(0, 20),
        tiers: (Array.isArray(q.tiers) ? q.tiers : []).filter((t) => TIERS.includes(t)),
        level: LEVELS.includes(q.level) ? q.level : "L1",
      };
    });
    if (new Set(out.queues.map((q) => q.id)).size !== out.queues.length) throw bad("Two queues have the same id.");
  }
  return out;
}

/** The SLA policy of a case: { calendar (object), first_response, resolution } in calendar minutes; null without one. */
export function policyFor(settings, tier, severity) {
  const p = settings?.sla?.[tier];
  if (!p || !settings.matrix?.[tier]?.sla) return null;
  const cal = settings.calendars.find((c) => c.id === p.calendar) || settings.calendars[0];
  const t = p[severity] || p.P3;
  return { calendar: cal, first_response: t.first_response, resolution: t.resolution };
}

export const calendarOf = (settings, id) => settings.calendars.find((c) => c.id === id) || settings.calendars[0];
