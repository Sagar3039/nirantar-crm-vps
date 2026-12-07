import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { callConversations } from "@/lib/conversationsApi";
import { getSubAccountDoc } from "@/lib/tenancyApi";
import { routeAccountId } from "@/lib/vpsRecords";
import { pgRequest } from "@/lib/contactsApi";
import { recordingsQuery } from "@/lib/messagingApiModel";
import { backendEnv } from "@/lib/backendEnv";
import { isAgencyOwnerHere } from "@/lib/permissions";
import { DEFAULT_PAGE_SIZE, EXPORT_MAX_ROWS, sanitizeRecording, isValidTimeZone } from "@/components/recordings/recordingsQuery";
import { serverErrorText, withServerKey } from "./serverErrorText.js";

import { lt } from "./libText.js";
export {
  recordingsToCsv, csvCell, isTwilioMediaUrl, sanitizeRecording, retentionBadge, retentionDaysLeft, summarizeRows,
} from "@/components/recordings/recordingsQuery";

/**
 * Client side of call recording.
 *
 *  - Recording control during a call (start / pause / resume / stop) goes
 *    through the `invoke` callable - Twilio records the call itself, so it
 *    captures both sides whatever the browser is doing.
 *  - Recordings are listed by the VPS (/v1/accounts/:a/recordings, readable by
 *    admins / staff granted "Access Call Recordings").
 *  - The audio comes through a short-lived signed VPS link. Twilio's
 *    credentials never reach the browser (Twilio media URLs on a record are
 *    stripped - players always go through the SID proxy).
 */

// ---- Permissions (mirror firestore.rules + functions/src/lib/callRecording.js) ----

// An agency owner only counts in their own agency's sub-accounts (isAgencyOwnerHere), as on the server.
const isAdminRole = (user) => Boolean(user?.isPlatformAdmin || isAgencyOwnerHere(user) || user?.isSubAccountAdmin);

/**
 * Listen / download / see the Recordings page. Pass the user from getScopedUser(user, accountId): the sub-account's
 * calling.recordings wins and, when it isn't set there, the account-wide value applies - the same per-permission
 * fallback as staffModulePermission in firestore.rules and canAccessRecordings in functions/src/lib/callRecording.js.
 */
export function canAccessRecordings(user) {
  if (!user) return false;
  if (isAdminRole(user)) return true;
  if (user.isStaff !== true) return false;
  const scopedValue = user.permissions?.calling?.recordings;
  const value = typeof scopedValue === "boolean" ? scopedValue : user.globalPermissions?.calling?.recordings;
  return value === true;
}

/** Delete / export recordings and change recording settings. */
export const canManageRecordings = (user) => isAdminRole(user);

/** Record during a live call. Admins here first (as canControlRecording in functions/src/lib/callRecording.js). */
export function canControlRecording(user) {
  if (!user) return false;
  if (isAdminRole(user)) return true;
  if (user.isViewer) return false;
  return user.permissions?.calling?.make_calls !== false;
}

// ---- Recording control during a call ----

/** action: startRecording | pauseRecording | resumeRecording | stopRecording | getRecordingState */
export async function controlRecording(action, accountId, callSid) {
  const res = await callConversations("invoke", { action, accountId, callSid });
  const payload = res.data?.data || {};
  if (payload.success === false) throw new Error(payload.error || "Recording action failed");
  return payload; // { state: "idle" | "recording" | "paused", recordingSid, ... }
}

// ---- Audio ----

const blobCache = new Map(); // recordingSid -> Blob (small LRU so replays are instant)
const BLOB_CACHE_MAX = 6;

const isAbortSignal = (v) => Boolean(v) && typeof v.aborted === "boolean" && typeof v.addEventListener === "function";

/**
 * The audio of one recording, through the authenticated proxy.
 *   fetchRecordingBlob(sid)                      - play (cached)
 *   fetchRecordingBlob(sid, signal)              - play, abortable (older call style)
 *   fetchRecordingBlob(sid, { download: true })  - audited download (?dl=1); always goes to the server
 */
export async function fetchRecordingBlob(recordingSid, options) {
  const opts = isAbortSignal(options) ? { signal: options } : options || {};
  const { download = false, signal, accountId = null } = opts;
  if (!recordingSid) throw new Error("This recording has no audio.");
  if (!download && blobCache.has(recordingSid)) {
    const cached = blobCache.get(recordingSid);
    blobCache.delete(recordingSid);
    blobCache.set(recordingSid, cached);
    return cached;
  }
  // The audio is on the VPS (Firebase-zero): the recording's sub-account comes from the list it was loaded with.
  const pgAccount = pgOwner.get(recordingSid) || accountId;
  if (!pgAccount) throw new Error("This recording could not be found. Open it again from the Recordings page.");
  // VPS: a short-lived signed link (GET /v1/accounts/:a/recordings/:sid/link), then the audio itself without a token
  const link = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(pgAccount)}/recordings/${encodeURIComponent(recordingSid)}/link`, { query: download ? { dl: "1" } : {} });
  const base = String(backendEnvUrl()).replace(/\/+$/, "");
  const res = await fetch(`${base}${link.url}`, { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw withServerKey(new Error(serverErrorText(body?.error, `Could not load the recording (${res.status}).`)), body?.error);
  }
  const blob = new Blob([await res.arrayBuffer()], { type: res.headers.get("content-type") || "audio/mpeg" });
  blobCache.delete(recordingSid);
  blobCache.set(recordingSid, blob);
  while (blobCache.size > BLOB_CACHE_MAX) blobCache.delete(blobCache.keys().next().value);
  return blob;
}

export function forgetRecordingBlobs(recordingSids) {
  (recordingSids || []).forEach((sid) => blobCache.delete(sid));
}

const activityCache = new Map(); // callSid -> { disposition, notes } | null
// Recordings of sub-accounts whose conversations are on the VPS: sid / call sid -> sub-account (audio, call details).
const pgOwner = new Map();
const backendEnvUrl = () => backendEnv.VITE_CRM_API_URL || "";
const rememberPg = (accountId, items) => {
  for (const r of items) {
    pgOwner.set(r.recording_sid || r.id, accountId);
    if (r.call_sid) pgOwner.set(`call:${r.call_sid}`, accountId);
  }
  return items;
};
const pgRecording = (r) => sanitizeRecording({ id: r.recording_sid, ...r });
async function pgPage(filters, cursor, pageSize) {
  const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(filters.accountId)}/recordings`, { query: recordingsQuery(filters, { cursor, limit: pageSize }) });
  const items = rememberPg(filters.accountId, (r.recordings || []).map(pgRecording));
  return { items, cursor: r.nextCursor || null, hasMore: Boolean(r.nextCursor), degraded: false };
}
const contextCache = new Map(); // accountId -> { settings, timeZone, name }

/** Drops cached audio and call details (call on sign-out so the next person can't replay them). */
export function clearRecordingCache() {
  pgOwner.clear();
  blobCache.clear();
  activityCache.clear();
  contextCache.clear();
}

// ---- Listing ----

/**
 * One page of recordings, newest first.
 * filters: { accountId, kind, direction, contactId, agentUid, phone, since, until, cursor, pageSize, degraded }
 * Resolves { items, cursor, hasMore, degraded }. `cursor` is opaque - pass it back for the next page.
 */
export async function fetchRecordingsPage(filters = {}) {
  const { accountId, cursor = null, pageSize = DEFAULT_PAGE_SIZE } = filters;
  if (!accountId) throw new Error("accountId is required");
  return pgPage(filters, cursor, pageSize);
}

/**
 * Live first page (same filters as fetchRecordingsPage). onNext({ items, cursor, hasMore, degraded }).
 * Later pages are fetched with fetchRecordingsPage({ ...filters, cursor }). Returns the unsubscribe function.
 */
export function subscribeFirstPage(filters, onNext, onError) {
  const { accountId, pageSize = DEFAULT_PAGE_SIZE } = filters || {};
  if (!accountId) return () => {};
  // the VPS list is read again every 20 s while the page is open (no live listener)
  let stopped = false;
  const load = () => pgPage(filters, null, pageSize).then((r) => { if (!stopped) onNext(r); }).catch((err) => { if (!stopped) onError?.(err); });
  load();
  const timer = setInterval(load, 20000);
  return () => { stopped = true; clearInterval(timer); };
}

/**
 * Pages through everything matching the filters (for CSV export), up to `max` rows.
 * onProgress(rowsSoFar). Resolves { items, truncated }.
 */
export async function fetchAllRecordings(filters, { max = EXPORT_MAX_ROWS, onProgress, pageSize = 500 } = {}) {
  let items = [];
  let cursor = null;
  let degraded = Boolean(filters?.degraded);
  let hasMore = true;
  while (hasMore && items.length < max) {
    const res = await fetchRecordingsPage({ ...filters, cursor, degraded, pageSize: Math.min(pageSize, max - items.length) });
    items = items.concat(res.items);
    cursor = res.cursor;
    degraded = res.degraded;
    hasMore = res.hasMore && Boolean(cursor);
    onProgress?.(Math.min(items.length, max));
  }
  return { items: items.slice(0, max), truncated: hasMore || items.length > max };
}

/** Totals for the filters, counted by the server: { total, seconds, average, voicemails }. */
export async function fetchRecordingStats(filters = {}) {
  const { accountId } = filters;
  if (!accountId) return null;
  return pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/recordings/stats`, { query: recordingsQuery(filters) });
}

/** One recording by id (for deep links). Null when it doesn't exist or belongs to another sub-account. */
export async function getRecording(accountId, recordingId) {
  if (!accountId || !recordingId) return null;
  try {
    const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/recordings/${encodeURIComponent(recordingId)}`);
    if (r.call && r.recording?.call_sid) activityCache.set(r.recording.call_sid, r.call);
    return rememberPg(accountId, [pgRecording(r.recording)])[0];
  } catch (err) {
    if (err?.status === 404) return null;
    throw err;
  }
}

/** Disposition + notes from the call's Activity doc (call_<callSid>). Null when missing or not readable. */
export async function fetchCallActivity(callSid) {
  if (!callSid) return null;
  if (activityCache.has(callSid)) return activityCache.get(callSid);
  // the call's sub-account: the list the recording was loaded with, else the page's
  const pgAccount = pgOwner.get(`call:${callSid}`) || routeAccountId();
  if (!pgAccount) return null;
  try {
    const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(pgAccount)}/messages/${encodeURIComponent(`call_${callSid}`)}`);
    const a = r.message || {};
    // Only what the agent typed. `description` is the server's call summary (it can hold old Twilio media URLs and
    // repeats the notes), so it is never shown as notes.
    const result = { disposition: typeof a.disposition === "string" ? a.disposition : "", notes: typeof a.notes === "string" ? a.notes : "" };
    activityCache.set(callSid, result);
    return result;
  } catch {
    return null; // not cached: a later try may work
  }
}

// ---- Delete ----

export async function deleteRecordings(accountId, recordingSids) {
  const res = await httpsCallable(functions, "deleteCallRecording")({ accountId, recordingSids });
  forgetRecordingBlobs(recordingSids);
  return res.data; // { success, deleted, failed: [{ recordingSid, error }] }
}

// ---- Settings (stored on SubAccount.settings, written by the saveRecordingSettings callable) ----

export const RECORDING_MODES = [
  { value: "off", get label() { return lt("recording.recording_modes.off", {}, "Off"); }, get hint() { return lt("recording.recording_modes.off_hint", {}, "Only record when an agent presses Record"); } },
  { value: "inbound", get label() { return lt("recording.recording_modes.inbound", {}, "Inbound calls"); }, get hint() { return lt("recording.recording_modes.inbound_hint", {}, "Record every call that comes in"); } },
  { value: "outbound", get label() { return lt("recording.recording_modes.outbound", {}, "Outbound calls"); }, get hint() { return lt("recording.recording_modes.outbound_hint", {}, "Record every call made from the dialer"); } },
  { value: "all", get label() { return lt("recording.recording_modes.all", {}, "All calls"); }, get hint() { return lt("recording.recording_modes.all_hint", {}, "Record every inbound and outbound call"); } },
];
export const DEFAULT_NOTICE_TEXT = "This call may be recorded for quality and training purposes.";
export const RETENTION_OPTIONS = [
  { value: 0, get label() { return lt("recording.retention.forever", {}, "Keep forever"); } },
  { value: 30, get label() { return lt("recording.retention.days_30", {}, "30 days"); } },
  { value: 60, get label() { return lt("recording.retention.days_60", {}, "60 days"); } },
  { value: 90, get label() { return lt("recording.retention.days_90", {}, "90 days"); } },
  { value: 180, get label() { return lt("recording.retention.months_6", {}, "6 months"); } },
  { value: 365, get label() { return lt("recording.retention.year_1", {}, "1 year"); } },
];

export function normalizeRecordingSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  const days = Math.floor(Number(s.call_recording_retention_days));
  return {
    mode: RECORDING_MODES.some((m) => m.value === s.call_recording_mode) ? s.call_recording_mode : "off",
    notice: s.call_recording_notice !== false,
    noticeText: typeof s.call_recording_notice_text === "string" ? s.call_recording_notice_text : "",
    retentionDays: Number.isFinite(days) && days > 0 ? Math.min(days, 3650) : 0,
  };
}

/** Recording settings, time zone and name of a sub-account (one read, cached until sign-out or a save). */
export async function loadRecordingContext(accountId, { fresh = false } = {}) {
  if (!fresh && contextCache.has(accountId)) return contextCache.get(accountId);
  const data = (await getSubAccountDoc(accountId)) || {};
  const ctx = {
    settings: normalizeRecordingSettings(data.settings),
    timeZone: isValidTimeZone(data.timezone) ? data.timezone : "",
    name: data.name || data.business_name || data.company_name || "",
  };
  contextCache.set(accountId, ctx);
  return ctx;
}

export async function loadRecordingSettings(accountId) {
  return (await loadRecordingContext(accountId, { fresh: true })).settings;
}

function callableMessage(err, fallback) {
  const code = String(err?.code || "");
  if (code === "functions/not-found") return "Saving recording settings isn't available yet. Please try again shortly.";
  const msg = String(err?.message || "").trim();
  if (!msg || /^internal$/i.test(msg)) return fallback;
  return msg;
}

/**
 * Saves through the saveRecordingSettings callable (admins only; the server validates and may refuse with a message).
 * Resolves the saved settings.
 */
export async function saveRecordingSettings(accountId, settings) {
  const payload = {
    mode: settings.mode,
    notice: Boolean(settings.notice),
    noticeText: (settings.noticeText || "").trim().slice(0, 300),
    retentionDays: Number(settings.retentionDays) || 0,
  };
  let res;
  try {
    res = await httpsCallable(functions, "saveRecordingSettings")({ accountId, settings: payload });
  } catch (err) {
    throw new Error(callableMessage(err, "Could not save recording settings."));
  }
  const data = res?.data?.data ?? res?.data ?? {};
  if (data && data.success === false) throw new Error(data.error || data.message || "Could not save recording settings.");
  contextCache.delete(accountId);
  return payload;
}

// ---- Formatting ----

export function formatDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function recordingFileName(rec) {
  const who = (rec.contact_name || rec.from_number || rec.to_number || "call").replace(/[^\w+-]+/g, "_");
  const when = rec.created_date ? new Date(rec.created_date).toISOString().slice(0, 16).replace(/[:T]/g, "-") : "recording";
  return `${rec.kind === "voicemail" ? "voicemail" : "call"}-${who}-${when}.mp3`;
}
