/**
 * Report roll-ups: running totals of contacts, calls / messages (Activity) and appointments per sub-account, so the
 * Reporting pages never read every record (functions/src/reporting/report.js sums them for a date range).
 *
 * Documents (ReportRollup, server-only, see firestore.rules):
 *   {acc}_{YYYYMMDD}           grain "day",  key "YYYYMMDD"      one UTC day
 *   {acc}_{YYYYMMDD}T{HHmm}    grain "slot", key "YYYYMMDDHHmm"  one UTC quarter hour (only quarters with records)
 *   {acc}_undated              grain "day",  key "00000000"      records with no date ("All time" only)
 *   {acc}_meta                 grain "meta"                      when the totals were last rebuilt (version)
 *   {acc}_evt_<eventId>        grain "event"                     a trigger event already counted (expires_at TTL, 3 days)
 *
 * A date range in the viewer's time zone starts and ends on a quarter hour (every zone's offset is a whole number of
 * quarter hours), so it is: the whole UTC days inside it (day docs) + the quarter hours of the two partial days at its
 * edges (slot docs). That gives exactly the browser's old numbers for any zone, with at most ~2 x 96 slot reads.
 * Day docs also keep new contacts per quarter hour (contacts.q) to split a day across a month boundary.
 *
 * Every figure is a count (or a sum) of what a record contributes, so a write is applied as
 * "remove what the old version added, add what the new version adds" (deltaForWrite); a rebuild recomputes
 * everything from the records (aggregate). Both use the same contribution functions below.
 */
const M = require("./reportMath.cjs");

const SLOT_MS = 15 * 60 * 1000;
const COLLECTION = "ReportRollup";
/** Bump when what a record contributes changes: every account is rebuilt the next time its report is opened. */
// 2: contacts with status "unqualified" are counted (CONTACT_STATUSES had left them out).
const ROLLUP_VERSION = 2;
const UNDATED_KEY = "00000000";
const MESSAGE_TYPES = ["email", "sms", "whatsapp"];
const ACTIVITY_TYPES = ["call", ...MESSAGE_TYPES];
const CONTACT_STATUSES = ["lead", "prospect", "customer", "churned", "unqualified"];
const MAX_LABEL = 300;

/* ------------------------------------------------------------------ keys ------------------------------------------------------------------ */

/** Map key for a label (source, touch, campaign, calendar): never empty, no characters Firestore field paths mind. */
function enc(label) {
  const s = String(label ?? "").slice(0, MAX_LABEL);
  return `k_${s.replace(/[^A-Za-z0-9 _-]/gu, (ch) => encodeURIComponent(ch).replace(/[!'()*~.]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))}`;
}
function dec(key) {
  const s = String(key || "");
  if (!s.startsWith("k_")) return s;
  try {
    return decodeURIComponent(s.slice(2));
  } catch {
    return s.slice(2);
  }
}

const pad = (n, w = 2) => String(n).padStart(w, "0");
/** "YYYYMMDD" of the UTC day of `ms`. */
function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}
/** "HHmm" of the UTC quarter hour `ms` falls in. */
function quarterKey(ms) {
  const d = new Date(Math.floor(ms / SLOT_MS) * SLOT_MS);
  return `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}
const slotKey = (ms) => `${dayKey(ms)}${quarterKey(ms)}`;
/** Start (ms) of a "YYYYMMDD" / "YYYYMMDDHHmm" key. */
function keyStart(key) {
  const k = String(key);
  return Date.UTC(Number(k.slice(0, 4)), Number(k.slice(4, 6)) - 1, Number(k.slice(6, 8)), Number(k.slice(8, 10) || 0), Number(k.slice(10, 12) || 0));
}
const docIdFor = (accountId, grain, key) => (grain === "slot" ? `${accountId}_${key.slice(0, 8)}T${key.slice(8)}` : key === UNDATED_KEY ? `${accountId}_undated` : `${accountId}_${key}`);
const metaId = (accountId) => `${accountId}_meta`;

/* ------------------------------------------------------------- contributions ------------------------------------------------------------- */

/**
 * What one record adds to the totals: { accountId, agencyId, at (ms) | null, entries: [[path[], amount]] } or null when
 * it adds nothing (no sub-account, a kind of record the reports don't count).
 */
function contribution(kind, rec) {
  if (!rec || typeof rec !== "object") return null;
  const accountId = typeof rec.sub_account_id === "string" && rec.sub_account_id ? rec.sub_account_id : null;
  if (!accountId || accountId.includes("/")) return null;
  const base = { accountId, agencyId: typeof rec.agency_id === "string" ? rec.agency_id : null };
  if (kind === "Contact") {
    const d = M.recordDate(rec, M.CREATED_FIELDS);
    const status = typeof rec.status === "string" && CONTACT_STATUSES.includes(rec.status) ? rec.status : null;
    const first = M.touchOf(rec, "first");
    const last = M.touchOf(rec, "last");
    const campaign = first.campaign || last.campaign ? last.campaign || first.campaign : null;
    const entries = [
      [["contacts", "n"], 1],
      [["contacts", "source", enc(M.clean(rec.source) || "Unknown")], 1],
      [["contacts", "first", enc(M.touchLabel(first))], 1],
      [["contacts", "last", enc(M.touchLabel(last))], 1],
    ];
    if (status) entries.push([["contacts", "status", status], 1]);
    if (campaign) entries.push([["contacts", "campaign", enc(campaign)], 1]);
    return { ...base, at: d ? d.getTime() : null, entries, contact: true };
  }
  if (kind === "Activity") {
    if (!ACTIVITY_TYPES.includes(rec.type)) return null;
    const d = M.recordDate(rec, M.ACTIVITY_DATE_FIELDS);
    const entries = [];
    if (rec.type === "call") {
      const secs = M.num(rec.duration_seconds);
      entries.push([["calls", "n"], 1]);
      if (rec.direction === "inbound") entries.push([["calls", "inbound"], 1]);
      if (rec.direction === "outbound") entries.push([["calls", "outbound"], 1]);
      if (rec.status === "missed" || rec.status === "no-answer" || rec.status === "no_answer") entries.push([["calls", "missed"], 1]);
      if (rec.status === "completed") entries.push([["calls", "completed"], 1]);
      if (secs) entries.push([["calls", "seconds"], secs]);
      if (secs > 0) entries.push([["calls", "timed"], 1]);
    } else {
      if (rec.direction === "inbound") entries.push([["messages", rec.type, "inbound"], 1]);
      else if (rec.direction === "outbound") entries.push([["messages", rec.type, "outbound"], 1]);
      if (rec.status === "failed" || rec.status === "undelivered" || rec.status === "bounced") entries.push([["messages", rec.type, "failed"], 1]);
    }
    return entries.length ? { ...base, at: d ? d.getTime() : null, entries } : null;
  }
  if (kind === "Appointment") {
    const d = M.recordDate(rec, M.APPOINTMENT_DATE_FIELDS);
    const v = String(rec.status || "").toLowerCase();
    const bucket = v === "completed" || v === "showed" || v === "show" ? "showed"
      : v === "no_show" || v === "noshow" || v === "no-show" ? "noShow"
        : v === "cancelled" || v === "canceled" ? "cancelled" : "upcoming";
    const calId = rec.booking_calendar_id || rec.calendar_id || "";
    const cal = enc(JSON.stringify([String(calId), rec.calendar_name ? String(rec.calendar_name) : ""]));
    return { ...base, at: d ? d.getTime() : null, entries: [[["appointments", cal, "n"], 1], [["appointments", cal, bucket], 1]] };
  }
  return null;
}

/* ---------------------------------------------------------------- deltas ---------------------------------------------------------------- */

/**
 * Adds one contribution (sign +1 / -1) to `out`: Map(docId -> { meta: { sub_account_id, agency_id, grain, key },
 * values: Map(path joined by "\u0001" -> amount) }).
 */
function addContribution(out, c, sign) {
  if (!c) return out;
  const targets = [];
  if (c.at === null || !Number.isFinite(c.at)) {
    targets.push({ grain: "day", key: UNDATED_KEY, q: null });
  } else {
    targets.push({ grain: "day", key: dayKey(c.at), q: c.contact ? quarterKey(c.at) : null });
    targets.push({ grain: "slot", key: slotKey(c.at), q: null });
  }
  for (const t of targets) {
    const id = docIdFor(c.accountId, t.grain, t.key);
    if (!out.has(id)) out.set(id, { meta: { sub_account_id: c.accountId, agency_id: c.agencyId, grain: t.grain, key: t.key }, values: new Map() });
    const doc = out.get(id);
    if (c.agencyId && !doc.meta.agency_id) doc.meta.agency_id = c.agencyId;
    const add = (path, amount) => {
      const k = path.join("\u0001");
      doc.values.set(k, (doc.values.get(k) || 0) + sign * amount);
    };
    for (const [path, amount] of c.entries) add(path, amount);
    if (t.q) add(["contacts", "q", t.q], 1);
  }
  return out;
}

/** The changes one write makes to the roll-ups (empty when nothing counted changed). Zero amounts are dropped. */
function deltaForWrite(kind, before, after) {
  const out = new Map();
  addContribution(out, contribution(kind, before), -1);
  addContribution(out, contribution(kind, after), +1);
  for (const [id, doc] of out) {
    for (const [k, v] of doc.values) if (!v) doc.values.delete(k);
    if (!doc.values.size) out.delete(id);
  }
  return out;
}

/** Sets path (array) in a nested object to `value(leafOld)`. */
function setPath(obj, path, fn) {
  let cur = obj;
  for (let i = 0; i < path.length - 1; i++) {
    if (!cur[path[i]] || typeof cur[path[i]] !== "object") cur[path[i]] = {};
    cur = cur[path[i]];
  }
  const leaf = path[path.length - 1];
  cur[leaf] = fn(cur[leaf]);
}

/** A delta entry as a nested object of `wrap(amount)` (FieldValue.increment for Firestore writes, numbers in tests). */
function nestedValues(values, wrap) {
  const out = {};
  for (const [k, v] of values) setPath(out, k.split("\u0001"), () => wrap(v));
  return out;
}

/** Applies a delta to plain in-memory docs (tests; and the rebuild, which adds everything up before writing). */
function applyDelta(store, delta) {
  for (const [id, d] of delta) {
    if (!store.has(id)) store.set(id, { ...d.meta });
    const doc = store.get(id);
    if (d.meta.agency_id && !doc.agency_id) doc.agency_id = d.meta.agency_id;
    for (const [k, v] of d.values) setPath(doc, k.split("\u0001"), (old) => (Number(old) || 0) + v);
  }
  return store;
}

/** Every roll-up doc of one sub-account from its records: Map(docId -> doc). */
function aggregate({ contacts = [], activities = [], appointments = [] } = {}) {
  const delta = new Map();
  for (const c of contacts) addContribution(delta, contribution("Contact", c), +1);
  for (const a of activities) addContribution(delta, contribution("Activity", a), +1);
  for (const a of appointments) addContribution(delta, contribution("Appointment", a), +1);
  return applyDelta(new Map(), delta);
}

/* ---------------------------------------------------------------- ranges ---------------------------------------------------------------- */

/**
 * Which roll-up docs cover a range { from: ms|null, to: ms|null } (to inclusive, like the browser's end of day).
 *   { allTime: true }                                   every day doc, the undated one included
 *   { days: [fromKey, toKey|null] | null, slots: [[fromKey, toKey], ...] }
 */
function planRange({ from = null, to = null } = {}) {
  if (from === null && to === null) return { allTime: true };
  const DAY = M.DAY;
  const start = from === null ? null : Math.floor(from / SLOT_MS) * SLOT_MS;
  const end = to === null ? null : Math.floor(to / SLOT_MS) * SLOT_MS + SLOT_MS; // exclusive, quarter aligned
  const slots = [];
  const slotRange = (a, b) => {
    if (b > a) slots.push([slotKey(a), slotKey(b - SLOT_MS)]);
  };
  // Whole UTC days inside [start, end): first = the day after a partial start, last = the day before the end's day.
  const firstFull = start === null ? null : start % DAY === 0 ? start : Math.floor(start / DAY) * DAY + DAY;
  const lastFullEnd = end === null ? null : Math.floor(end / DAY) * DAY; // exclusive end of the last whole day
  if (firstFull !== null && lastFullEnd !== null && firstFull >= lastFullEnd) {
    // No whole day inside: the range is part of one or two UTC days.
    if (start !== null && end !== null) slotRange(start, end);
    return { days: null, slots };
  }
  if (start !== null && start < firstFull) slotRange(start, firstFull);
  if (end !== null && lastFullEnd < end) slotRange(lastFullEnd, end);
  const days = [firstFull === null ? "00000001" : dayKey(firstFull), lastFullEnd === null ? null : dayKey(lastFullEnd - DAY)];
  return { days, slots };
}

/** In-memory version of the Firestore reads planRange describes (tests; same filters as report.js loadRollups). */
function pickDocs(docs, plan) {
  const list = [...(docs instanceof Map ? docs.values() : docs)];
  if (plan.allTime) return list.filter((d) => d.grain === "day");
  return list.filter((d) => {
    if (d.grain === "day" && plan.days) return d.key >= plan.days[0] && (plan.days[1] === null || d.key <= plan.days[1]);
    if (d.grain === "slot") return plan.slots.some(([a, b]) => d.key >= a && d.key <= b);
    return false;
  });
}

/* ----------------------------------------------------------------- sums ----------------------------------------------------------------- */

const emptySums = () => ({
  contacts: { n: 0, status: {}, source: {}, first: {}, last: {}, campaign: {} },
  calls: { n: 0, inbound: 0, outbound: 0, missed: 0, completed: 0, seconds: 0, timed: 0 },
  messages: Object.fromEntries(MESSAGE_TYPES.map((t) => [t, { outbound: 0, inbound: 0, failed: 0 }])),
  appointments: {}, // encoded [calendarId, calendar_name] -> { n, showed, noShow, cancelled, upcoming }
  months: {}, // "YYYY-MM" (viewer's zone) -> new contacts
});

const addMap = (into, from, decode = true) => {
  for (const [k, v] of Object.entries(from || {})) {
    const key = decode ? dec(k) : k;
    into[key] = (into[key] || 0) + M.num(v);
  }
};

/**
 * Adds roll-up docs to running sums. `tz` splits new contacts into the viewer's months: a day that crosses a month
 * boundary there is split by its quarter-hour counts.
 */
function addDocs(sums, docs, tz) {
  for (const doc of docs) {
    const c = doc.contacts || {};
    sums.contacts.n += M.num(c.n);
    addMap(sums.contacts.status, c.status, false);
    addMap(sums.contacts.source, c.source);
    addMap(sums.contacts.first, c.first);
    addMap(sums.contacts.last, c.last);
    addMap(sums.contacts.campaign, c.campaign);
    for (const k of Object.keys(sums.calls)) sums.calls[k] += M.num(doc.calls?.[k]);
    for (const t of MESSAGE_TYPES) for (const k of ["outbound", "inbound", "failed"]) sums.messages[t][k] += M.num(doc.messages?.[t]?.[k]);
    for (const [cal, row] of Object.entries(doc.appointments || {})) {
      const into = sums.appointments[cal] || (sums.appointments[cal] = { n: 0, showed: 0, noShow: 0, cancelled: 0, upcoming: 0 });
      for (const k of Object.keys(into)) into[k] += M.num(row?.[k]);
    }
    if (doc.key === UNDATED_KEY || !M.num(c.n)) continue;
    const startMs = keyStart(doc.key);
    if (doc.grain === "slot") {
      const m = M.monthKeyIn(startMs, tz);
      sums.months[m] = (sums.months[m] || 0) + M.num(c.n);
      continue;
    }
    const m0 = M.monthKeyIn(startMs, tz);
    if (m0 === M.monthKeyIn(startMs + M.DAY - 1, tz)) {
      sums.months[m0] = (sums.months[m0] || 0) + M.num(c.n);
    } else {
      for (const [q, n] of Object.entries(c.q || {})) {
        const m = M.monthKeyIn(startMs + (Number(q.slice(0, 2)) * 60 + Number(q.slice(2))) * 60000, tz);
        sums.months[m] = (sums.months[m] || 0) + M.num(n);
      }
    }
  }
  return sums;
}

/** Sums of several sub-accounts. */
function mergeSums(list) {
  const out = emptySums();
  for (const s of list) {
    out.contacts.n += s.contacts.n;
    for (const k of ["status", "source", "first", "last", "campaign"]) addMap(out.contacts[k], s.contacts[k], false);
    for (const k of Object.keys(out.calls)) out.calls[k] += s.calls[k];
    for (const t of MESSAGE_TYPES) for (const k of ["outbound", "inbound", "failed"]) out.messages[t][k] += s.messages[t][k];
    for (const [cal, row] of Object.entries(s.appointments)) {
      const into = out.appointments[cal] || (out.appointments[cal] = { n: 0, showed: 0, noShow: 0, cancelled: 0, upcoming: 0 });
      for (const k of Object.keys(into)) into[k] += row[k];
    }
    addMap(out.months, s.months, false);
  }
  return out;
}

module.exports = {
  COLLECTION, ROLLUP_VERSION, UNDATED_KEY, SLOT_MS, ACTIVITY_TYPES, MESSAGE_TYPES,
  enc, dec, dayKey, quarterKey, slotKey, keyStart, docIdFor, metaId,
  contribution, addContribution, deltaForWrite, nestedValues, applyDelta, aggregate,
  planRange, pickDocs, emptySums, addDocs, mergeSums,
};
