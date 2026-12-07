/**
 * Pure helpers for the Call Recordings page: URL params <-> filters, the Firestore query plan, CSV export,
 * retention countdown and display labels. No Firebase or "@/" imports so node tests can load this file directly.
 */

export const DAY_MS = 86400000;
export const DEFAULT_PAGE_SIZE = 25;
export const EXPORT_MAX_ROWS = 5000;
export const DELETE_BATCH_SIZE = 100;

export const TAB_VALUES = ["recordings", "settings"];
export const KIND_VALUES = ["all", "call", "voicemail"];
export const DIRECTION_VALUES = ["all", "inbound", "outbound"];
/** Date range choices, in menu order (labels: recordings:labels.range.<value>). */
export const RANGE_VALUES = ["all", "today", "7", "30", "90", "custom"];

const PARAM_DEFAULTS = {
  tab: "recordings", q: "", kind: "all", dir: "all", range: "all", from: "", to: "", agent: "", contact: "", id: "",
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A Firestore doc id taken from the URL: no slashes, no whitespace, bounded length. */
function cleanId(value) {
  const v = String(value || "").trim();
  return v && v.length <= 200 && !/[/\s]/.test(v) ? v : "";
}

function cleanDate(value) {
  const v = String(value || "").trim();
  if (!DATE_RE.test(v)) return "";
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? v : "";
}

/** Reads the page's URL state (URLSearchParams or a plain object) and drops anything invalid. */
export function parseRecordingParams(input) {
  const get = (k) => {
    const v = input && typeof input.get === "function" ? input.get(k) : input?.[k];
    return typeof v === "string" ? v.trim() : "";
  };
  const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
  const range = pick(get("range"), RANGE_VALUES, "all");
  let from = range === "custom" ? cleanDate(get("from")) : "";
  let to = range === "custom" ? cleanDate(get("to")) : "";
  if (from && to && from > to) [from, to] = [to, from];
  return {
    tab: pick(get("tab"), TAB_VALUES, "recordings"),
    q: get("q").slice(0, 100),
    kind: pick(get("kind"), KIND_VALUES, "all"),
    dir: pick(get("dir"), DIRECTION_VALUES, "all"),
    range,
    from,
    to,
    agent: cleanId(get("agent")),
    contact: cleanId(get("contact")),
    id: cleanId(get("id")),
  };
}

/** Returns new URLSearchParams with `patch` applied; defaults are removed so URLs stay short. Unknown keys are kept. */
export function writeRecordingParams(current, patch = {}) {
  const next = new URLSearchParams(current ? current.toString() : "");
  for (const [key, value] of Object.entries(patch)) {
    const v = value == null ? "" : String(value).trim();
    if (!v || v === PARAM_DEFAULTS[key]) next.delete(key);
    else next.set(key, v);
  }
  if ((next.get("range") || "all") !== "custom") {
    next.delete("from");
    next.delete("to");
  }
  return next;
}

/** Digits only. */
export const digitsOf = (value) => String(value || "").replace(/\D/g, "");

/** The key stored in CallRecording.phone_keys: the last 10 digits. Needs at least 7 digits to count as a number. */
export function phoneKeyOf(value) {
  const digits = digitsOf(value);
  return digits.length >= 7 ? digits.slice(-10) : "";
}

/** A search box value that is a phone number (only phone characters, at least 7 digits). */
export function isPhoneQuery(q) {
  const v = String(q || "").trim();
  return /^[\d\s()+.-]+$/.test(v) && digitsOf(v).length >= 7;
}

function localDay(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** { since, until } ISO strings (created_date >= since, < until) for the range, in the browser's time zone. */
export function rangeBounds({ range, from, to } = {}, now = new Date()) {
  if (range === "today" || range === "7" || range === "30" || range === "90") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    if (range !== "today") start.setDate(start.getDate() - (Number(range) - 1));
    return { since: start.toISOString(), until: "" };
  }
  if (range === "custom") {
    const since = from ? localDay(from).toISOString() : "";
    let until = "";
    if (to) {
      const end = localDay(to);
      end.setDate(end.getDate() + 1);
      until = end.toISOString();
    }
    return { since, until };
  }
  return { since: "", until: "" };
}

/** URL params -> the filter object the recording service understands (plus `text`, searched in the browser). */
export function filtersFromParams(params, now = new Date()) {
  const q = String(params?.q || "").trim();
  const phone = isPhoneQuery(q) ? phoneKeyOf(q) : "";
  const { since, until } = rangeBounds(params, now);
  return {
    kind: params?.kind && params.kind !== "all" ? params.kind : "",
    direction: params?.dir && params.dir !== "all" ? params.dir : "",
    contactId: params?.contact || "",
    agentUid: params?.agent || "",
    phone,
    since,
    until,
    text: phone ? "" : q,
  };
}

const NARROWING = ["contactId", "phone", "agentUid"];
const EQUALITY = ["contactId", "phone", "agentUid", "kind", "direction"];

/**
 * Splits filters into what Firestore can do with the deployed composite indexes and what has to be checked in the
 * browser. Indexes (firestore.indexes.json) cover sub_account_id + created_date with ONE of contact_id / phone_keys /
 * agent_uid, or with kind and/or direction. The date range is always server-side (it is the ordered field).
 */
export function planRecordingQuery(filters = {}) {
  const server = {};
  const client = {};
  const narrow = NARROWING.find((k) => filters[k]);
  if (narrow) {
    server[narrow] = filters[narrow];
    for (const k of EQUALITY) if (k !== narrow && filters[k]) client[k] = filters[k];
  } else {
    if (filters.kind) server.kind = filters.kind;
    if (filters.direction) server.direction = filters.direction;
  }
  if (filters.since) server.since = filters.since;
  if (filters.until) server.until = filters.until;
  return finishPlan(server, client);
}

function finishPlan(server, client) {
  return {
    server,
    client,
    hasClientFilters: Object.keys(client).length > 0,
    hasEqualityFilters: EQUALITY.some((k) => server[k]),
  };
}

/** Fallback while a composite index is still building: only the base index (sub_account_id + created_date). */
export function degradePlan(plan) {
  const server = {};
  const client = { ...plan.client };
  for (const [k, v] of Object.entries(plan.server)) {
    if (k === "since" || k === "until") server[k] = v;
    else client[k] = v;
  }
  return finishPlan(server, client);
}

/** The where() clauses for a server plan, as [field, op, value] triples. */
export function whereClausesFor(accountId, server = {}) {
  const clauses = [["sub_account_id", "==", accountId]];
  if (server.kind) clauses.push(["kind", "==", server.kind]);
  if (server.direction) clauses.push(["direction", "==", server.direction]);
  if (server.contactId) clauses.push(["contact_id", "==", server.contactId]);
  if (server.phone) clauses.push(["phone_keys", "array-contains", server.phone]);
  if (server.agentUid) clauses.push(["agent_uid", "==", server.agentUid]);
  if (server.since) clauses.push(["created_date", ">=", server.since]);
  if (server.until) clauses.push(["created_date", "<", server.until]);
  return clauses;
}

/** phone_keys, or (older docs) keys worked out from the from / to numbers. */
export function phoneKeysOf(rec) {
  if (Array.isArray(rec?.phone_keys) && rec.phone_keys.length) return rec.phone_keys.map(String);
  return [rec?.from_number, rec?.to_number].map(phoneKeyOf).filter(Boolean);
}

/** The browser-side half of a plan. */
export function matchesClientFilters(rec, client = {}) {
  if (!rec) return false;
  if (client.kind && (rec.kind || "call") !== client.kind) return false;
  if (client.direction && rec.direction !== client.direction) return false;
  if (client.contactId && rec.contact_id !== client.contactId) return false;
  if (client.agentUid && rec.agent_uid !== client.agentUid) return false;
  if (client.phone && !phoneKeysOf(rec).includes(client.phone)) return false;
  const created = String(rec.created_date || "");
  if (client.since && created < client.since) return false;
  if (client.until && created >= client.until) return false;
  return true;
}

/** Name / email / partial number search over rows already loaded. */
export function matchesText(rec, text) {
  const q = String(text || "").trim().toLowerCase();
  if (!q) return true;
  const hay = [rec.contact_name, rec.from_number, rec.to_number, rec.started_by_email, rec.agent_email]
    .filter(Boolean).join(" ").toLowerCase();
  if (hay.includes(q)) return true;
  const qDigits = digitsOf(q);
  return qDigits.length >= 3 && digitsOf([rec.from_number, rec.to_number].join(" ")).includes(qDigits);
}

const newestFirst = (a, b) => String(b.created_date || "").localeCompare(String(a.created_date || ""));

/** Merges lists by id (first occurrence wins), newest first. */
export function mergeRecordings(...lists) {
  const seen = new Map();
  for (const list of lists) for (const r of list || []) if (r?.id && !seen.has(r.id)) seen.set(r.id, r);
  return [...seen.values()].sort(newestFirst);
}

/**
 * When the live first page changes after more pages were loaded, rows pushed off its end would vanish from view
 * (the next page starts below them). Returns those rows so they can be kept with the extra pages.
 */
export function carryOverflow(prevItems, nextItems, nextHasMore) {
  if (!prevItems?.length || !nextHasMore || !nextItems?.length) return [];
  const ids = new Set(nextItems.map((r) => r.id));
  const tail = String(nextItems[nextItems.length - 1].created_date || "");
  return prevItems.filter((r) => !ids.has(r.id) && String(r.created_date || "") <= tail);
}

// ---- Audio URLs ----

/** Twilio media URLs need Twilio credentials: never hand them to an <audio> tag (the SID proxy must be used). */
export function isTwilioMediaUrl(url) {
  if (!url || typeof url !== "string") return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "twilio.com" || host.endsWith(".twilio.com");
  } catch {
    return /(^|[/.])api\.twilio\.com/i.test(url);
  }
}

/** Drops Twilio URLs from a recording so players fall back to the authenticated proxy. */
export function sanitizeRecording(rec) {
  if (!rec) return rec;
  let out = rec;
  for (const key of ["recording_url", "media_url", "audio_url"]) {
    if (isTwilioMediaUrl(out[key])) {
      if (out === rec) out = { ...rec };
      delete out[key];
    }
  }
  return out;
}

// ---- Stats ----

/** Stats over rows in memory (used when the server aggregate isn't available). */
export function summarizeRows(rows = []) {
  let seconds = 0;
  let timed = 0;
  let voicemails = 0;
  for (const r of rows) {
    const s = Number(r.duration_seconds);
    if (Number.isFinite(s) && s > 0) {
      seconds += s;
      timed += 1;
    }
    if (r.kind === "voicemail") voicemails += 1;
  }
  return { total: rows.length, seconds, voicemails, average: timed ? seconds / timed : 0 };
}

// ---- Retention / hold ----

export const isDeletable = (rec) => Boolean(rec) && rec.legal_hold !== true;

/** Whole days until the retention job deletes this recording, or null when it never will. */
export function retentionDaysLeft(rec, retentionDays, now = Date.now()) {
  const days = Number(retentionDays);
  if (!rec || !Number.isFinite(days) || days <= 0 || rec.legal_hold === true) return null;
  const created = Date.parse(rec.created_date);
  if (!Number.isFinite(created)) return null;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  return Math.max(0, Math.ceil((created + days * DAY_MS - nowMs) / DAY_MS));
}

/** "Deletes in 3d" when deletion is within a week, else null. */
export function retentionBadge(rec, retentionDays, now = Date.now()) {
  const left = retentionDaysLeft(rec, retentionDays, now);
  if (left === null || left > 7) return null;
  return left === 0 ? "Deletes today" : `Deletes in ${left}d`;
}

// ---- Labels ----
// Each label has a key function (the screens translate recordings:labels.<kind>.<key>) and an English text function
// (CSV export and tests; the CSV stays English like its column headers).

export const TRIGGER_LABELS = { manual: "Recorded by agent", auto: "Auto-recorded", voicemail: "Voicemail" };
export const triggerKey = (rec) => (Object.hasOwn(TRIGGER_LABELS, rec?.trigger || "") ? rec.trigger : "other");
export const triggerLabel = (rec) => TRIGGER_LABELS[rec?.trigger] || "Recording";

const NOTICE_LABELS = { announced: "Announced", not_announced: "Not announced", unknown: "Unknown" };
export function noticeKey(rec) {
  if (rec?.recording_notice === true) return "announced";
  if (rec?.recording_notice === false) return "not_announced";
  return "unknown";
}
export const noticeLabel = (rec) => NOTICE_LABELS[noticeKey(rec)];

const DIRECTION_LABELS = { voicemail: "Voicemail", inbound: "Inbound", outbound: "Outbound", unknown: "Unknown" };
export function directionKey(rec) {
  if (rec?.kind === "voicemail") return "voicemail";
  if (rec?.direction === "inbound") return "inbound";
  if (rec?.direction === "outbound") return "outbound";
  return "unknown";
}
export const directionLabel = (rec) => DIRECTION_LABELS[directionKey(rec)];

const CHANNELS_LABELS = { stereo: "Stereo (agent and caller on separate channels)", mono: "Mono", unknown: "Unknown" };
export function channelsKey(rec) {
  const n = Number(rec?.channels);
  if (n === 2) return "stereo";
  if (n === 1) return "mono";
  return "unknown";
}
export const channelsLabel = (rec) => CHANNELS_LABELS[channelsKey(rec)];

const STATUS_LABELS = { completed: "Completed", failed: "Failed", absent: "No audio", in_progress: "In progress", processing: "Processing" };
export function statusKey(rec) {
  switch (rec?.status) {
    case "completed":
    case undefined:
      return "completed";
    case "failed":
      return "failed";
    case "absent":
      return "absent";
    case "in-progress":
    case "paused":
      return "in_progress";
    default:
      return "processing";
  }
}
export const statusLabel = (rec) => STATUS_LABELS[statusKey(rec)];

/** Who handled the call: agent email, then whoever pressed Record, then the team list. */
export function agentLabel(rec, agentName) {
  if (rec?.agent_email) return rec.agent_email;
  const named = rec?.agent_uid && typeof agentName === "function" ? agentName(rec.agent_uid) : "";
  return named || rec?.started_by_email || "";
}

export function isValidTimeZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** "Nov 19, 2026, 2:05 PM EST" in the sub-account's time zone when it has one. */
export function formatRecordingDate(iso, timeZone, locale) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "—";
  const opts = { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" };
  if (isValidTimeZone(timeZone)) opts.timeZone = timeZone;
  return new Intl.DateTimeFormat(locale, opts).format(d);
}

/** "2026-11-19 14:05" (24h) in the given time zone, for spreadsheets. */
function spreadsheetDate(iso, timeZone) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  const opts = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  if (isValidTimeZone(timeZone)) opts.timeZone = timeZone;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", opts).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

function clockDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

// ---- CSV ----

const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One CSV cell. Strings starting with = + - @ (or tab / CR) get a leading ' so spreadsheet apps treat them as text,
 * not formulas (CSV injection). Cells with commas, quotes, line breaks or edge spaces are quoted.
 */
export function csvCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  let s = String(value);
  // Plain phone numbers / numbers ("+1 555-0100") can't run a formula, so they keep their leading + or -.
  if (FORMULA_START.test(s) && !/^[+-]?[\d\s().-]+$/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s) || /^\s|\s$/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export const CSV_COLUMNS = [
  "Created (UTC)", "Local Time", "Type", "Direction", "Contact", "From", "To", "Duration (s)", "Duration",
  "Agent", "Trigger", "Caller Notice", "Status", "On Hold", "Recording ID", "Call SID", "Contact ID",
];

/** rows -> CSV text (CRLF line endings, header first). options: { timeZone, agentName(uid) }. */
export function recordingsToCsv(rows = [], { timeZone, agentName } = {}) {
  const lines = [CSV_COLUMNS.map(csvCell).join(",")];
  for (const r of rows) {
    const secs = Number(r.duration_seconds);
    const hasSecs = Number.isFinite(secs) && r.duration_seconds !== null && r.duration_seconds !== undefined;
    lines.push([
      r.created_date ? String(r.created_date) : "",
      spreadsheetDate(r.created_date, timeZone),
      r.kind === "voicemail" ? "Voicemail" : "Call",
      directionLabel(r),
      r.contact_name || "",
      r.from_number || "",
      r.to_number || "",
      hasSecs ? Math.max(0, Math.round(secs)) : "",
      hasSecs ? clockDuration(secs) : "",
      agentLabel(r, agentName),
      triggerLabel(r),
      noticeLabel(r),
      statusLabel(r),
      r.legal_hold === true,
      r.recording_sid || r.id || "",
      r.call_sid || "",
      r.contact_id || "",
    ].map(csvCell).join(","));
  }
  return lines.join("\r\n");
}

/** call-recordings-<account>-<yyyy-mm-dd>.csv */
export function exportFileName(account, date = new Date()) {
  const slug = String(account || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "account";
  const pad = (n) => String(n).padStart(2, "0");
  return `call-recordings-${slug}-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.csv`;
}

// ---- Bulk delete ----

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Deletes in batches (the server caps one request at 100). A failed batch doesn't stop the rest; counts accumulate.
 * deleteBatch(ids) resolves { deleted, failed: [{ recordingSid, error }] }.
 */
export async function deleteInBatches(ids, deleteBatch, size = DELETE_BATCH_SIZE) {
  let deleted = 0;
  const failed = [];
  const deletedIds = [];
  for (const batch of chunk(ids || [], size)) {
    try {
      const res = await deleteBatch(batch);
      const failedHere = Array.isArray(res?.failed) ? res.failed : [];
      const failedIds = new Set(failedHere.map((f) => f?.recordingSid));
      failed.push(...failedHere);
      const ok = batch.filter((id) => !failedIds.has(id));
      deletedIds.push(...ok);
      deleted += Number.isFinite(Number(res?.deleted)) ? Number(res.deleted) : ok.length;
    } catch (err) {
      const error = err?.message || "Delete failed";
      batch.forEach((recordingSid) => failed.push({ recordingSid, error }));
    }
  }
  return { deleted, failed, deletedIds };
}
