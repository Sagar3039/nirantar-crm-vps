/**
 * Report maths on the server: a CommonJS copy of the pure helpers the Reporting pages used to run in the browser
 * (src/components/marketing/reporting/reportData.js and src/components/pipeline/forecast/forecastMath.js).
 *
 * Kept in step by tests/report-server-parity.test.js, which feeds the same records through the browser helpers and
 * through this server path (functions/src/reporting/*) and requires identical figures. Change both together.
 *
 * Differences on purpose: month buckets take an IANA time zone (the browser used its own local time; the page now
 * sends that zone), and nothing here reads Firestore.
 */

const { accountCurrency, PRODUCT_DEFAULT_CURRENCY } = require("../lib/accountCurrency");

const DAY = 86400000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/* ---------------------------------------------------------------- dates ---------------------------------------------------------------- */

/** Anything date-like (ISO string, Date, Firestore Timestamp, epoch number) -> Date, or null. */
function toDate(v) {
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

const CREATED_FIELDS = ["created_at", "created_date", "createdAt", "date_added"];
const ACTIVITY_DATE_FIELDS = ["created_date", "created_at", "timestamp"];
const APPOINTMENT_DATE_FIELDS = ["start_time", "created_at", "created_date"];
const CAMPAIGN_DATE_FIELDS = ["last_dispatched_at", "created_at", "created_date", "updated_at"];
const TRANSACTION_DATE_FIELDS = ["created_at"];

/** First parseable date among `fields`. */
function recordDate(record, fields = CREATED_FIELDS) {
  if (!record) return null;
  for (const f of fields) {
    const d = toDate(record[f]);
    if (d) return d;
  }
  return null;
}

/** range = { from: Date|null, to: Date|null } (inclusive). No bounds = everything, undated records included. */
function inRange(date, range) {
  if (!range || (!range.from && !range.to)) return true;
  if (!date) return false;
  if (range.from && date < range.from) return false;
  if (range.to && date > range.to) return false;
  return true;
}

function filterByRange(rows, range, fields = CREATED_FIELDS) {
  return (Array.isArray(rows) ? rows : []).filter((r) => inRange(recordDate(r, fields), range));
}

/* ------------------------------------------------------------- time zones ------------------------------------------------------------- */

const zoneFormatters = new Map();
function validTimeZone(tz) {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
function formatterFor(tz) {
  if (!zoneFormatters.has(tz)) {
    zoneFormatters.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hourCycle: "h23" }));
  }
  return zoneFormatters.get(tz);
}
/** { y, m (1-12), d } of an instant in a time zone. */
function zonedYmd(ms, tz) {
  const parts = formatterFor(tz).formatToParts(new Date(ms));
  const get = (t) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get("year"), m: get("month"), d: get("day") };
}

const monthKeyOf = (y, m) => `${y}-${String(m).padStart(2, "0")}`;
/** "YYYY-MM" of an instant (Date or ms) in `tz` - what the browser's monthKey(date) gave in its own zone. */
function monthKeyIn(date, tz) {
  const ms = date instanceof Date ? date.getTime() : Number(date);
  const { y, m } = zonedYmd(ms, tz);
  return monthKeyOf(y, m);
}
function monthLabel(key) {
  const [y, m] = String(key).split("-");
  return `${MONTHS[Number(m) - 1] || "?"} ${y}`;
}
/** Month keys from the month of `from` to the month of `to` (inclusive, in `tz`), oldest first, at most `cap`. */
function monthsBetween(from, to, tz, cap = 60) {
  if (!from || !to || from > to) return [];
  const a = zonedYmd(from.getTime(), tz);
  const b = zonedYmd(to.getTime(), tz);
  const out = [];
  let y = a.y;
  let m = a.m;
  while ((y < b.y || (y === b.y && m <= b.m)) && out.length < cap) {
    out.push(monthKeyOf(y, m));
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/* ------------------------------------------------------------------ helpers ------------------------------------------------------------------ */

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const clean = (v) => (v === undefined || v === null ? "" : String(v).trim());

/** [{ name, value }] from a { name: count } map, largest first then by name; zero / negative rows left out. */
function countList(map) {
  return Object.entries(map || {})
    .filter(([, v]) => num(v) > 0)
    .map(([name, value]) => ({ name, value: num(value) }))
    .sort((a, b) => b.value - a.value || String(a.name).localeCompare(String(b.name)));
}

/* --------------------------------------------------------------- attribution --------------------------------------------------------------- */

/**
 * First / last touch for a contact (same rule as reportData.touchOf): explicit first/last-touch objects, then the flat
 * utm_* fields forms write (contact.attribution), then a `utm` object / top-level utm_* fields, finally the source.
 */
function touchOf(contact, which) {
  const key = which === "first" ? "first_touch" : "last_touch";
  const pick = (o) => ({ source: clean(o?.utm_source || o?.source), medium: clean(o?.utm_medium || o?.medium), campaign: clean(o?.utm_campaign || o?.campaign) });
  const candidates = [contact?.attribution?.[key], contact?.[key], contact?.attribution, contact?.utm, contact];
  for (const o of candidates) {
    if (!o || typeof o !== "object") continue;
    const t = pick(o === contact ? { utm_source: o.utm_source, utm_medium: o.utm_medium, utm_campaign: o.utm_campaign } : o);
    if (t.source || t.medium || t.campaign) return t;
  }
  return { source: clean(contact?.source), medium: "", campaign: "" };
}
const touchLabel = (t) => [t.source || "Direct / unknown", t.medium].filter(Boolean).join(" / ");

/* ----------------------------------------------------------------- campaigns ----------------------------------------------------------------- */

function campaignMetrics(c) {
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
const isMessageCampaign = (c) => c?.type === "email" || c?.type === "sms";

function campaignReport(campaigns) {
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

/* --------------------------------------------------------------- opportunities --------------------------------------------------------------- */

const firstDate = (rec, fields) => recordDate(rec, fields);
const DEAL_CREATED_FIELDS = CREATED_FIELDS;
const dealCreatedAt = (deal) => firstDate(deal, DEAL_CREATED_FIELDS);

function statusOf(deal) {
  const s = String(deal?.status || "open").toLowerCase();
  return s === "won" || s === "lost" || s === "abandoned" ? s : "open";
}

function dealClosedAt(deal) {
  const s = statusOf(deal);
  if (s === "open") return null;
  const own = s === "won" ? ["won_at"] : ["lost_at"];
  return firstDate(deal, [...own, "last_status_change", "closed_at", "updated_at", "updated_date", ...DEAL_CREATED_FIELDS]);
}

function defaultStageProbability(index, count) {
  if (count <= 1) return 50;
  return Math.round(10 + (80 * index) / (count - 1));
}

function prepareStages(stages = []) {
  const list = (Array.isArray(stages) ? stages : [])
    .filter(Boolean)
    .map((s, i) => ({ s: typeof s === "string" ? { name: s } : s, i }))
    .sort((a, b) => {
      const ao = Number.isFinite(Number(a.s.order)) && a.s.order !== null && a.s.order !== "" ? Number(a.s.order) : a.i;
      const bo = Number.isFinite(Number(b.s.order)) && b.s.order !== null && b.s.order !== "" ? Number(b.s.order) : b.i;
      return ao - bo || a.i - b.i;
    })
    .map(({ s }) => s);
  return list.map((s, i) => {
    const p = Number(s.probability);
    const rot = Number(s.rot_days);
    return {
      ...s,
      id: s.id ? String(s.id) : null,
      name: String(s.name || `Stage ${i + 1}`).trim(),
      order: i,
      probability: s.probability !== null && s.probability !== undefined && s.probability !== "" && Number.isFinite(p)
        ? Math.min(100, Math.max(0, p))
        : defaultStageProbability(i, list.length),
      rot_days: Number.isFinite(rot) && rot > 0 ? rot : null,
      show_in_funnel: s.show_in_funnel !== false,
      show_in_pie: s.show_in_pie !== false,
    };
  });
}

function findStage(deal, stages = []) {
  if (!deal || !stages.length) return null;
  if (deal.stage_id) {
    const byId = stages.find((s) => s.id && s.id === deal.stage_id);
    if (byId) return byId;
  }
  const name = String(deal.stage || "").trim().toLowerCase();
  return name ? stages.find((s) => String(s.name || "").trim().toLowerCase() === name) || null : null;
}

function defaultPipelineOf(pipelines = []) {
  const list = (pipelines || []).filter((p) => p && !p.deleted_at);
  return list.find((p) => p.is_default === true) || list[0] || null;
}

const dealValue = (d) => {
  const n = Number(d?.value);
  return Number.isFinite(n) ? n : 0;
};
const sumOf = (rows, fn = dealValue) => rows.reduce((t, r) => t + (Number(fn(r)) || 0), 0);
const pct1 = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

function groupDeals(rows, keyOf, nameOf = (k) => k) {
  const map = new Map();
  for (const r of rows || []) {
    const key = keyOf(r);
    if (!map.has(key)) map.set(key, { key, name: nameOf(key, r), count: 0, value: 0 });
    const g = map.get(key);
    g.count++;
    g.value += dealValue(r);
  }
  return [...map.values()].sort((a, b) => b.value - a.value || b.count - a.count || String(a.name).localeCompare(String(b.name)));
}

const closedInRange = (deals, status, range) => (deals || []).filter((d) => statusOf(d) === status && inRange(dealClosedAt(d), range));
const createdInRange = (deals, range) => (deals || []).filter((d) => inRange(dealCreatedAt(d), range));

function outcomeTotals(deals, range = null) {
  const won = closedInRange(deals, "won", range);
  const lost = closedInRange(deals, "lost", range);
  const abandoned = closedInRange(deals, "abandoned", range);
  return {
    won: { count: won.length, value: sumOf(won) },
    lost: { count: lost.length, value: sumOf(lost) },
    abandoned: { count: abandoned.length, value: sumOf(abandoned) },
    winRate: pct1(won.length, won.length + lost.length),
  };
}

function averageDaysToClose(wonDeals) {
  const spans = [];
  for (const d of wonDeals || []) {
    const c = dealCreatedAt(d);
    const w = dealClosedAt(d);
    if (c && w && w >= c) spans.push((w - c) / DAY);
  }
  return spans.length ? Math.round((spans.reduce((a, b) => a + b, 0) / spans.length) * 10) / 10 : null;
}

function lostReasonBreakdown(lostDeals) {
  return groupDeals(lostDeals, (d) => clean(d.lost_reason).toLowerCase() || "__none", (k, d) => (k === "__none" ? "No reason given" : clean(d.lost_reason)))
    .sort((a, b) => b.count - a.count || b.value - a.value);
}

function sourceBreakdown(wonDeals) {
  return groupDeals(wonDeals, (d) => clean(d.source).toLowerCase() || "__none", (k, d) => (k === "__none" ? "No source" : clean(d.source)));
}

function ownerLeaderboard(deals, range = null, ownerNames = {}) {
  const map = new Map();
  const row = (d) => {
    const id = clean(d.owner_id) || "__none";
    if (!map.has(id)) {
      map.set(id, { id, name: id === "__none" ? "Unassigned" : ownerNames[id] || clean(d.owner_name) || "Team member", won: 0, wonValue: 0, lost: 0, open: 0, openValue: 0 });
    } else if (id !== "__none" && map.get(id).name === "Team member" && clean(d.owner_name)) {
      map.get(id).name = clean(d.owner_name);
    }
    return map.get(id);
  };
  for (const d of deals || []) {
    const s = statusOf(d);
    if (s === "open") {
      const r = row(d);
      r.open++;
      r.openValue += dealValue(d);
    } else if ((s === "won" || s === "lost") && inRange(dealClosedAt(d), range)) {
      const r = row(d);
      if (s === "won") {
        r.won++;
        r.wonValue += dealValue(d);
      } else {
        r.lost++;
      }
    }
  }
  return [...map.values()]
    .map((r) => ({ ...r, winRate: pct1(r.won, r.won + r.lost) }))
    .sort((a, b) => b.wonValue - a.wonValue || b.won - a.won || b.openValue - a.openValue || a.name.localeCompare(b.name));
}

/** Same as reportData.salesReport (see there for what each figure means). */
function salesReport(deals, transactions = [], pipelineNames = {}, { range = null, pipelines = [] } = {}) {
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

/** Same as reportData.salesByMonth, with months in `tz`. */
function salesByMonth(deals, range, tz) {
  const buckets = new Map();
  const bucket = (k) => {
    if (!buckets.has(k)) buckets.set(k, { key: k, month: monthLabel(k), won: 0, wonCount: 0, created: 0, createdCount: 0 });
    return buckets.get(k);
  };
  for (const d of deals || []) {
    const c = dealCreatedAt(d);
    if (c) {
      const b = bucket(monthKeyIn(c, tz));
      b.created += num(d.value);
      b.createdCount++;
    }
    if (statusOf(d) === "won") {
      const w = dealClosedAt(d);
      if (w) {
        const b = bucket(monthKeyIn(w, tz));
        b.won += num(d.value);
        b.wonCount++;
      }
    }
  }
  let keys = [...buckets.keys()].sort();
  if (range?.from && range?.to) keys = monthsBetween(range.from, range.to, tz);
  else if (range?.from) keys = keys.filter((k) => k >= monthKeyIn(range.from, tz));
  return keys.map((k) => buckets.get(k) || { key: k, month: monthLabel(k), won: 0, wonCount: 0, created: 0, createdCount: 0 });
}

const wonValueInRange = (deals, range) => outcomeTotals(deals, range).won.value;

/* ------------------------------------------------------------------ money ------------------------------------------------------------------ */

/** Saved currency, else the country's, else INR (lib/accountCurrency.js; same rule as reportData.currencyOf). */
function currencyOf(subAccount) {
  return accountCurrency(subAccount);
}
function sharedCurrency(subAccounts = []) {
  const codes = new Set((subAccounts || []).map(currencyOf));
  return codes.size <= 1 ? [...codes][0] || PRODUCT_DEFAULT_CURRENCY : null;
}

module.exports = {
  DAY, CREATED_FIELDS, ACTIVITY_DATE_FIELDS, APPOINTMENT_DATE_FIELDS, CAMPAIGN_DATE_FIELDS, TRANSACTION_DATE_FIELDS,
  toDate, recordDate, inRange, filterByRange, validTimeZone, zonedYmd, monthKeyIn, monthLabel, monthsBetween,
  num, clean, countList, touchOf, touchLabel, campaignMetrics, isMessageCampaign, campaignReport,
  statusOf, dealCreatedAt, dealClosedAt, prepareStages, findStage, defaultPipelineOf, outcomeTotals, salesReport, salesByMonth,
  wonValueInRange, currencyOf, sharedCurrency,
};
