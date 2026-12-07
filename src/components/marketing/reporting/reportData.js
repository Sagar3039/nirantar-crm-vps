/**
 * Pure report helpers shared by the sub-account Reporting page and the agency Reports page.
 * No Firestore: everything takes plain arrays of docs so it can be unit tested
 * (tests/growth-reporting.test.js, tests/forecast-math.test.js). Opportunity maths comes from the pure
 * forecastMath module so reports, dashboards and the Forecast tab count won / lost deals the same way.
 *
 * The app writes dates under different names over time (created_at, created_date, start_time,
 * Firestore Timestamps, epoch numbers), so every helper goes through toDate()/recordDate().
 */
import {
  statusOf, dealCreatedAt, dealClosedAt, prepareStages, findStage, defaultPipelineOf, outcomeTotals, createdInRange,
  closedInRange, averageDaysToClose, lostReasonBreakdown, sourceBreakdown, ownerLeaderboard,
} from "../../pipeline/forecast/forecastMath.js";
import { currencyForCountry } from "../../../lib/localeDefaults.js";
import { formatMoney } from "../../../lib/money.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY = 86400000;

/** Anything date-like -> Date, or null. */
export function toDate(v) {
  if (v === undefined || v === null || v === "") return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === "object") {
    if (typeof v.toDate === "function") return toDate(v.toDate());
    if (typeof v.seconds === "number") return new Date(v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6));
    if (typeof v._seconds === "number") return new Date(v._seconds * 1000);
    return null;
  }
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export const CREATED_FIELDS = ["created_at", "created_date", "createdAt", "date_added"];

/** First parseable date among `fields`. */
export function recordDate(record, fields = CREATED_FIELDS) {
  if (!record) return null;
  for (const f of fields) {
    const d = toDate(record[f]);
    if (d) return d;
  }
  return null;
}

/**
 * When a deal was won / lost (for recordDate / periodTotals). won_at / lost_at are stamped by dealWriteFields, older
 * deals only have last_status_change; close_date is the *expected* close date, so it is deliberately not used here.
 * Prefer forecastMath.dealClosedAt, which picks won_at or lost_at by status.
 */
export const DEAL_CLOSED_FIELDS = ["won_at", "lost_at", "last_status_change", "closed_at", "updated_at", "updated_date", ...CREATED_FIELDS];

/**
 * Totals for two back-to-back windows of `days` ending at `now`: { current, previous }.
 * `amount(row)` defaults to 1 (a count); pass e.g. (d) => Number(d.value) for sums.
 */
export function periodTotals(rows, { days = 30, fields = CREATED_FIELDS, amount = () => 1, now = new Date() } = {}) {
  const end = now.getTime();
  const mid = end - days * DAY;
  const start = mid - days * DAY;
  let current = 0;
  let previous = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    const d = recordDate(r, fields);
    if (!d) continue;
    const t = d.getTime();
    const v = Number(amount(r)) || 0;
    if (t > mid && t <= end) current += v;
    else if (t > start && t <= mid) previous += v;
  }
  return { current, previous };
}

/**
 * Real period-over-period change for a StatCard: { text, dir } or null when there is no baseline
 * (previous period empty), so the card shows no trend instead of a made-up one.
 */
export function trendOf({ current, previous }) {
  if (!previous) return null;
  const pct = Math.round(((current - previous) / previous) * 100);
  return { text: `${pct > 0 ? "+" : ""}${pct}%`, dir: pct > 0 ? "up" : pct < 0 ? "down" : "flat", pct };
}

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const endOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);

export const RANGE_PRESETS = [
  { key: "7d", label: "Last 7 days" }, // i18n-ignore: English fallback; shown through marketing:reports.range
  { key: "30d", label: "Last 30 days" }, // i18n-ignore: English fallback; shown through marketing:reports.range
  { key: "90d", label: "Last 90 days" }, // i18n-ignore: English fallback; shown through marketing:reports.range
  { key: "year", label: "This year" }, // i18n-ignore: English fallback; shown through marketing:reports.range
  { key: "all", label: "All time" }, // i18n-ignore: English fallback; shown through marketing:reports.range
  { key: "custom", label: "Custom" }, // i18n-ignore: English fallback; shown through marketing:reports.range
];

/** { from: Date|null, to: Date|null } for a preset (or custom "YYYY-MM-DD" strings). */
export function resolveRange(preset, { from, to } = {}, now = new Date()) {
  switch (preset) {
    case "7d": return { from: startOfDay(new Date(now.getTime() - 6 * DAY)), to: endOfDay(now) };
    case "30d": return { from: startOfDay(new Date(now.getTime() - 29 * DAY)), to: endOfDay(now) };
    case "90d": return { from: startOfDay(new Date(now.getTime() - 89 * DAY)), to: endOfDay(now) };
    case "year": return { from: new Date(now.getFullYear(), 0, 1), to: endOfDay(now) };
    case "custom": {
      const parse = (s) => {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
        return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
      };
      const f = parse(from);
      const t = parse(to);
      return { from: f ? startOfDay(f) : null, to: t ? endOfDay(t) : null };
    }
    default: return { from: null, to: null };
  }
}

export function inRange(date, range) {
  if (!range || (!range.from && !range.to)) return true;
  if (!date) return false;
  if (range.from && date < range.from) return false;
  if (range.to && date > range.to) return false;
  return true;
}

export function filterByRange(rows, range, fields = CREATED_FIELDS) {
  return (Array.isArray(rows) ? rows : []).filter((r) => inRange(recordDate(r, fields), range));
}

export const monthKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
export const monthLabel = (key) => {
  const [y, m] = String(key).split("-");
  return `${MONTHS[Number(m) - 1] || "?"} ${y}`;
};

/** Every month key between two dates (inclusive), oldest first. Capped at 60 months. */
export function monthsBetween(from, to) {
  if (!from || !to || from > to) return [];
  const out = [];
  const cur = new Date(from.getFullYear(), from.getMonth(), 1);
  while (cur <= to && out.length < 60) {
    out.push(monthKey(cur));
    cur.setMonth(cur.getMonth() + 1);
  }
  return out;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * New contacts and deal value per month. Months come from the range (or, for "all time",
 * from the data itself), so January 2025 and January 2026 are separate buckets.
 */
export function growthByMonth(contacts, deals, range) {
  const buckets = new Map();
  const add = (d, field, amount) => {
    if (!d) return;
    const k = monthKey(d);
    if (!buckets.has(k)) buckets.set(k, { key: k, month: monthLabel(k), contacts: 0, revenue: 0 });
    buckets.get(k)[field] += amount;
  };
  for (const c of contacts || []) add(recordDate(c), "contacts", 1);
  for (const d of deals || []) add(recordDate(d), "revenue", num(d.value));
  let keys = [...buckets.keys()].sort();
  if (range?.from && range?.to) keys = monthsBetween(range.from, range.to);
  return keys.map((k) => buckets.get(k) || { key: k, month: monthLabel(k), contacts: 0, revenue: 0 });
}

const countBy = (rows, fn) => {
  const map = new Map();
  for (const r of rows) {
    const k = fn(r);
    map.set(k, (map.get(k) || 0) + 1);
  }
  return [...map.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value || String(a.name).localeCompare(String(b.name)));
};

const clean = (v) => (v === undefined || v === null ? "" : String(v).trim());

/**
 * First / last touch for a contact. Prefers explicit first/last-touch objects; otherwise falls back
 * to the flat utm_* fields that form submissions write (contact.attribution = { utm_source, ... },
 * set once on the first tracked submission), then top-level / `utm` object utm_* fields, and finally
 * the contact's source.
 */
export function touchOf(contact, which) {
  const key = which === "first" ? "first_touch" : "last_touch";
  const pick = (o) => ({ source: clean(o?.utm_source || o?.source), medium: clean(o?.utm_medium || o?.medium), campaign: clean(o?.utm_campaign || o?.campaign) });
  const candidates = [
    contact?.attribution?.[key],
    contact?.[key],
    contact?.attribution, // flat utm_* written by forms (functions/src/sites/api.js)
    contact?.utm,
    contact,
  ];
  for (const o of candidates) {
    if (!o || typeof o !== "object") continue;
    const t = pick(o === contact ? { utm_source: o.utm_source, utm_medium: o.utm_medium, utm_campaign: o.utm_campaign } : o);
    if (t.source || t.medium || t.campaign) return t;
  }
  return { source: clean(contact?.source), medium: "", campaign: "" };
}

const touchLabel = (t) => [t.source || "Direct / unknown", t.medium].filter(Boolean).join(" / ");

export function attributionReport(contacts) {
  const list = contacts || [];
  return {
    total: list.length,
    bySource: countBy(list, (c) => clean(c.source) || "Unknown"),
    firstTouch: countBy(list, (c) => touchLabel(touchOf(c, "first"))),
    lastTouch: countBy(list, (c) => touchLabel(touchOf(c, "last"))),
    byCampaign: countBy(list.filter((c) => touchOf(c, "first").campaign || touchOf(c, "last").campaign), (c) => touchOf(c, "last").campaign || touchOf(c, "first").campaign),
    customers: list.filter((c) => c.status === "customer").length,
  };
}

/** booked / showed / no-show / cancelled, overall and per calendar. */
export function appointmentReport(appointments, calendarNames = {}) {
  const list = appointments || [];
  const bucket = (s) => {
    const v = String(s || "").toLowerCase();
    if (v === "completed" || v === "showed" || v === "show") return "showed";
    if (v === "no_show" || v === "noshow" || v === "no-show") return "noShow";
    if (v === "cancelled" || v === "canceled") return "cancelled";
    return "upcoming";
  };
  const empty = () => ({ booked: 0, showed: 0, noShow: 0, cancelled: 0, upcoming: 0 });
  const totals = empty();
  const per = new Map();
  for (const a of list) {
    const b = bucket(a.status);
    totals.booked++;
    totals[b]++;
    const calId = a.booking_calendar_id || a.calendar_id || "";
    const name = calendarNames[calId] || a.calendar_name || (calId ? "Calendar" : "No calendar");
    if (!per.has(name)) per.set(name, { name, ...empty() });
    const row = per.get(name);
    row.booked++;
    row[b]++;
  }
  const decided = totals.showed + totals.noShow;
  return { ...totals, showRate: decided ? Math.round((totals.showed / decided) * 1000) / 10 : 0, byCalendar: [...per.values()].sort((x, y) => y.booked - x.booked) };
}

/** Activity type "call": inbound / outbound / missed / completed and talk time. */
export function callReport(activities) {
  const calls = (activities || []).filter((a) => a.type === "call");
  const missed = calls.filter((c) => c.status === "missed" || c.status === "no-answer" || c.status === "no_answer");
  const completed = calls.filter((c) => c.status === "completed");
  const totalSeconds = calls.reduce((s, c) => s + num(c.duration_seconds), 0);
  const withDuration = calls.filter((c) => num(c.duration_seconds) > 0);
  return {
    total: calls.length,
    inbound: calls.filter((c) => c.direction === "inbound").length,
    outbound: calls.filter((c) => c.direction === "outbound").length,
    missed: missed.length,
    completed: completed.length,
    totalSeconds,
    avgSeconds: withDuration.length ? Math.round(totalSeconds / withDuration.length) : 0,
  };
}

/** Campaign counters: backend writes *_count; older docs used sent/opened/clicked. */
export function campaignMetrics(c) {
  const pick = (...keys) => {
    for (const k of keys) if (c?.[k] !== undefined && c?.[k] !== null) return num(c[k]);
    return 0;
  };
  return {
    id: c?.id || "",
    name: c?.name || "Unnamed",
    type: c?.type || "",
    status: c?.status || "",
    sent: pick("sent_count", "sent"),
    delivered: pick("delivered_count", "delivered"),
    opened: pick("open_count", "opened"),
    clicked: pick("click_count", "clicked"),
    bounced: pick("bounce_count", "bounced"),
    unsubscribed: pick("unsubscribe_count", "unsubscribed"),
    spam: pick("spam_count", "spam_reports"),
    failed: pick("failed_count"),
  };
}

/** Only email / SMS campaigns (the Campaign collection also stores social posts). */
export const isMessageCampaign = (c) => c?.type === "email" || c?.type === "sms";

export function campaignReport(campaigns) {
  const rows = (campaigns || []).filter(isMessageCampaign).map(campaignMetrics);
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  const totals = { sent: sum("sent"), delivered: sum("delivered"), opened: sum("opened"), clicked: sum("clicked"), bounced: sum("bounced"), unsubscribed: sum("unsubscribed"), spam: sum("spam"), failed: sum("failed") };
  const emailSent = rows.filter((r) => r.type === "email").reduce((s, r) => s + r.sent, 0);
  return {
    rows,
    totals,
    openRate: emailSent ? Math.round((totals.opened / emailSent) * 1000) / 10 : 0,
    clickRate: emailSent ? Math.round((totals.clicked / emailSent) * 1000) / 10 : 0,
  };
}

/** One-to-one messages from Activity: email / sms / whatsapp, outbound vs inbound. */
export function messagingReport(activities) {
  const out = {};
  for (const ch of ["email", "sms", "whatsapp"]) out[ch] = { outbound: 0, inbound: 0, failed: 0 };
  for (const a of activities || []) {
    if (!out[a.type]) continue;
    if (a.direction === "inbound") out[a.type].inbound++;
    else if (a.direction === "outbound") out[a.type].outbound++;
    if (a.status === "failed" || a.status === "undelivered" || a.status === "bounced") out[a.type].failed++;
  }
  return out;
}

/**
 * Opportunities + succeeded payments for a period.
 *   created / open         -> deals created in the range (open = still open)
 *   won / lost / abandoned -> deals CLOSED in the range (won_at / lost_at / last_status_change, then updated_at)
 *   winRate                -> won / (won + lost), abandoned left out (null when nothing was decided)
 *   byStage                -> deals created in the range per pipeline and stage, matched by stage_id, in stage
 *                             order (deals without a pipeline belong to the default pipeline)
 *   lostReasons / bySource / byOwner -> lost deals by reason, won revenue by source, sales by owner
 * `pipelineNames` ({ id: name }) still works on its own; pass `pipelines` (docs with stages) for stage order.
 */
export function salesReport(deals, transactions = [], pipelineNames = {}, { range = null, pipelines = [] } = {}) {
  const list = Array.isArray(deals) ? deals : [];
  const pipes = (pipelines || []).filter((p) => p && !p.deleted_at).map((p) => ({ ...p, stages: prepareStages(p.stages) }));
  const byId = new Map(pipes.map((p) => [p.id, p]));
  const def = defaultPipelineOf(pipes);
  const pipeRank = new Map(
    [...pipes]
      .sort((a, b) => Number(b === def) - Number(a === def) || String(a.name || "").localeCompare(String(b.name || "")))
      .map((p, i) => [p.id, i])
  );
  const nameOf = (id) => pipelineNames[id] || byId.get(id)?.name || (id ? "Pipeline" : "No pipeline");

  const created = createdInRange(list, range);
  const openRows = created.filter((d) => statusOf(d) === "open");
  const outcome = outcomeTotals(list, range);
  const wonRows = closedInRange(list, "won", range);

  const stageMap = new Map();
  for (const d of created) {
    const pipe = byId.get(d.pipeline_id) || (!d.pipeline_id ? def : null);
    const st = pipe ? findStage(d, pipe.stages) : null;
    const pipeId = pipe ? pipe.id : d.pipeline_id || "";
    const stageKey = st ? `id:${st.id || st.name}` : `name:${String(d.stage || "").trim().toLowerCase()}`;
    const key = `${pipeId}\u0000${stageKey}`;
    if (!stageMap.has(key)) {
      stageMap.set(key, {
        pipeline: nameOf(pipeId),
        stage: st ? st.name : String(d.stage || "").trim() || "No stage",
        rank: pipe ? pipeRank.get(pipe.id) ?? 999 : 1000,
        order: st ? st.order : 999,
        count: 0, open: 0, won: 0, lost: 0, value: 0,
      });
    }
    const row = stageMap.get(key);
    row.count++;
    row.value += num(d.value);
    const s = statusOf(d);
    if (s === "open") row.open++;
    else if (s === "won") row.won++;
    else if (s === "lost") row.lost++;
  }
  const byStage = [...stageMap.values()]
    .sort((a, b) => a.rank - b.rank || a.pipeline.localeCompare(b.pipeline) || a.order - b.order || b.count - a.count)
    .map(({ rank: _rank, order: _order, ...row }) => row);

  // Test-mode payments (mock test cards, Stripe test keys) are not revenue (functions/src/billing/testMode.js).
  const real = (transactions || []).filter((t) => t.mode !== "test" && t.livemode !== false);
  // A partly refunded payment (billing/payments.js: status partially_refunded + refunded_cents) is still a payment;
  // refunds count what was actually given back. Both used to drop partly refunded payments from every figure.
  const paid = real.filter((t) => t.status === "succeeded" || t.status === "partially_refunded");
  const refundedOf = (t) => (t.status === "refunded" ? num(t.refunded_cents) || num(t.amount_cents) : t.status === "partially_refunded" ? num(t.refunded_cents) : 0);
  return {
    total: created.length,
    created: created.length,
    open: { count: openRows.length, value: openRows.reduce((t, d) => t + num(d.value), 0) },
    won: outcome.won,
    lost: outcome.lost,
    abandoned: outcome.abandoned,
    winRate: outcome.winRate,
    avgDealSize: outcome.won.count ? Math.round((outcome.won.value / outcome.won.count) * 100) / 100 : null,
    avgDaysToClose: averageDaysToClose(wonRows),
    byStage,
    lostReasons: lostReasonBreakdown(closedInRange(list, "lost", range)),
    bySource: sourceBreakdown(wonRows),
    byOwner: ownerLeaderboard(list, range).filter((r) => r.won || r.lost || r.open),
    paymentsCount: paid.length,
    collectedCents: paid.reduce((s, t) => s + num(t.amount_cents), 0),
    refundedCents: real.reduce((s, t) => s + refundedOf(t), 0),
  };
}

/**
 * Opportunity value per month: `won` = value of deals WON that month (by won date), `created` = value of deals
 * created that month (new pipeline). Months come from the range, or from the data for "all time".
 */
export function salesByMonth(deals, range) {
  const buckets = new Map();
  const bucket = (k) => {
    if (!buckets.has(k)) buckets.set(k, { key: k, month: monthLabel(k), won: 0, wonCount: 0, created: 0, createdCount: 0 });
    return buckets.get(k);
  };
  for (const d of deals || []) {
    const c = dealCreatedAt(d);
    if (c) {
      const b = bucket(monthKey(c));
      b.created += num(d.value);
      b.createdCount++;
    }
    if (statusOf(d) === "won") {
      const w = dealClosedAt(d);
      if (w) {
        const b = bucket(monthKey(w));
        b.won += num(d.value);
        b.wonCount++;
      }
    }
  }
  let keys = [...buckets.keys()].sort();
  if (range?.from && range?.to) keys = monthsBetween(range.from, range.to);
  else if (range?.from) keys = keys.filter((k) => k >= monthKey(range.from));
  return keys.map((k) => buckets.get(k) || { key: k, month: monthLabel(k), won: 0, wonCount: 0, created: 0, createdCount: 0 });
}

/** Value of deals won in the range (by won date). */
export function wonValueInRange(deals, range) {
  return outcomeTotals(deals, range).won.value;
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.round(num(seconds)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${r}s` : `${r}s`;
}

// ---- CSV ---------------------------------------------------------------------

/** One CSV cell: quoted when needed, spreadsheet formulas neutralised. */
export function csvCell(value) {
  let s = value === undefined || value === null ? "" : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** columns: [{ key, label }] (key may be a function row => value). */
export function toCsv(rows, columns) {
  const head = columns.map((c) => csvCell(c.label ?? c.key)).join(",");
  const body = (rows || []).map((r) => columns.map((c) => csvCell(typeof c.key === "function" ? c.key(r) : r?.[c.key])).join(","));
  return [head, ...body].join("\r\n");
}

/** Browser-only: download a CSV string. */
export function downloadCsv(filename, csv) {
  const blob = new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Whole-unit money in a currency (ISO code); the code + number when the browser does not know the code. */
export function fmtCurrency(v, currency = "USD") {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "USD", currencyDisplay: "narrowSymbol", maximumFractionDigits: 0 }).format(num(v));
  } catch {
    return `${currency} ${num(v).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  }
}

/**
 * A sub-account's currency code: business_currency, else its country's currency, else INR. Same rule as the server
 * (functions/src/lib/accountCurrency.js, reporting/math.js); it used to fall back to USD, so the agency Dashboard and
 * Reports showed "$" for sub-accounts whose own dashboard showed "₹".
 */
export function currencyOf(subAccount) {
  const c = String(subAccount?.business_currency || subAccount?.currency || "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(c) ? c : currencyForCountry(subAccount?.country) || "INR";
}

/** The one currency these sub-accounts share, else null (mixed currencies). */
export function sharedCurrency(subAccounts = []) {
  const codes = new Set((subAccounts || []).map(currencyOf));
  return codes.size <= 1 ? [...codes][0] || "INR" : null;
}

/** Minor units (paise / cents) in the report's currency; plain numbers when currencies are mixed (null). */
export function fmtCents(c, currency) {
  if (!currency) return (num(c) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return formatMoney(Math.round(num(c)), currency);
}
