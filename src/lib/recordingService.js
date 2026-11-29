import app, { auth, db, functions } from "@/lib/firebase";
import {
  collection, query, where, orderBy, limit, startAfter, onSnapshot, doc, getDoc, getDocs,
  getAggregateFromServer, count, sum, average,
} from "firebase/firestore";
import { httpsCallable } from "@/lib/callable";
import { callConversations, usesPostgresConversations } from "@/lib/conversationsApi";
import { pgRequest } from "@/lib/contactsApi";
import { recordingsQuery } from "@/lib/messagingApiModel";
import { backendEnv } from "@/lib/backendEnv";
import { isAgencyOwnerHere } from "@/lib/permissions";
import {
  DEFAULT_PAGE_SIZE, EXPORT_MAX_ROWS, planRecordingQuery, degradePlan, whereClausesFor, matchesClientFilters,
  sanitizeRecording, isValidTimeZone,
} from "@/components/recordings/recordingsQuery";

export {
  recordingsToCsv, csvCell, isTwilioMediaUrl, sanitizeRecording, retentionBadge, retentionDaysLeft, summarizeRows,
} from "@/components/recordings/recordingsQuery";

/**
 * Client side of call recording.
 *
 *  - Recording control during a call (start / pause / resume / stop) goes
 *    through the `invoke` callable - Twilio records the call itself, so it
 *    captures both sides whatever the browser is doing.
 *  - Recordings are documents in `CallRecording` (written only by Cloud
 *    Functions, readable by admins / staff granted "Access Call Recordings").
 *  - The audio is streamed by the `recordingAudio` function. Twilio's
 *    credentials never reach the browser (Twilio media URLs on a doc are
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

function functionsBaseUrl() {
  const projectId = app.options.projectId;
  if (import.meta.env?.VITE_USE_FIREBASE_EMULATOR === "true") {
    return `http://127.0.0.1:5001/${projectId}/us-central1`;
  }
  const region = import.meta.env?.VITE_FUNCTIONS_REGION || "us-central1";
  return `https://${region}-${projectId}.cloudfunctions.net`;
}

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
  const { download = false, signal } = opts;
  if (!recordingSid) throw new Error("This recording has no audio.");
  if (!download && blobCache.has(recordingSid)) {
    const cached = blobCache.get(recordingSid);
    blobCache.delete(recordingSid);
    blobCache.set(recordingSid, cached);
    return cached;
  }
  const pgAccount = pgOwner.get(recordingSid);
  if (pgAccount) {
    // VPS: a short-lived signed link (GET /v1/accounts/:a/recordings/:sid/link), then the audio itself without a token
    const link = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(pgAccount)}/recordings/${encodeURIComponent(recordingSid)}/link`, { query: download ? { dl: "1" } : {} });
    const base = String(backendEnvUrl()).replace(/\/+$/, "");
    const res = await fetch(`${base}${link.url}`, { signal });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body?.error?.message || `Could not load the recording (${res.status}).`);
    }
    const blob = new Blob([await res.arrayBuffer()], { type: res.headers.get("content-type") || "audio/mpeg" });
    blobCache.delete(recordingSid);
    blobCache.set(recordingSid, blob);
    while (blobCache.size > BLOB_CACHE_MAX) blobCache.delete(blobCache.keys().next().value);
    return blob;
  }
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Please sign in again to play recordings.");

  const url = `${functionsBaseUrl()}/recordingAudio?recording=${encodeURIComponent(recordingSid)}${download ? "&dl=1" : ""}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal });
  if (!res.ok) {
    let message = "";
    try {
      message = (await res.json())?.error || "";
    } catch (e) {
      console.debug("recordingAudio response was not JSON:", e);
    }
    throw new Error(message || `Could not load the recording (${res.status}).`);
  }
  const buffer = await res.arrayBuffer();
  const blob = new Blob([buffer], { type: res.headers.get("content-type") || "audio/mpeg" });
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

const COLLECTION = "CallRecording";
const toRecording = (d) => sanitizeRecording({ id: d.id, ...d.data() });
const isMissingIndex = (err) => err?.code === "failed-precondition" || /requires an index/i.test(String(err?.message || ""));

function buildQuery(accountId, server, { cursor = null, take = 0 } = {}) {
  const parts = whereClausesFor(accountId, server).map(([field, op, value]) => where(field, op, value));
  parts.push(orderBy("created_date", "desc"));
  if (cursor) parts.push(startAfter(cursor));
  if (take) parts.push(limit(take));
  return query(collection(db, COLLECTION), ...parts);
}

/** Rows to read per round: more when some filters are checked in the browser, so a page still fills up. */
const batchSizeFor = (plan, pageSize) => (plan.hasClientFilters ? Math.min(pageSize * 4, 200) : pageSize);

function planFor(filters) {
  const plan = planRecordingQuery(filters);
  return filters.degraded ? degradePlan(plan) : plan;
}

async function pageWithPlan(accountId, plan, cursor, pageSize) {
  const take = batchSizeFor(plan, pageSize);
  const maxRounds = plan.hasClientFilters ? 5 : 1;
  const items = [];
  let last = cursor || null;
  let hasMore = true;
  for (let round = 0; round < maxRounds && hasMore && items.length < pageSize; round += 1) {
    const snap = await getDocs(buildQuery(accountId, plan.server, { cursor: last, take }));
    for (const d of snap.docs) {
      const rec = toRecording(d);
      if (matchesClientFilters(rec, plan.client)) items.push(rec);
    }
    if (snap.docs.length) last = snap.docs[snap.docs.length - 1];
    hasMore = snap.docs.length === take;
  }
  return { items, cursor: last, hasMore };
}

/**
 * One page of recordings, newest first.
 * filters: { accountId, kind, direction, contactId, agentUid, phone, since, until, cursor, pageSize, degraded }
 * Resolves { items, cursor, hasMore, degraded }. `cursor` is opaque - pass it back for the next page.
 * If a composite index isn't deployed yet it retries on the base index and filters in the browser (degraded: true).
 */
export async function fetchRecordingsPage(filters = {}) {
  const { accountId, cursor = null, pageSize = DEFAULT_PAGE_SIZE } = filters;
  if (!accountId) throw new Error("accountId is required");
  if (usesPostgresConversations(accountId)) return pgPage(filters, cursor, pageSize);
  const plan = planFor(filters);
  try {
    return { ...(await pageWithPlan(accountId, plan, cursor, pageSize)), degraded: Boolean(filters.degraded) };
  } catch (err) {
    if (filters.degraded || !isMissingIndex(err) || !plan.hasEqualityFilters) throw err;
    console.warn("CallRecording index still building - filtering in the browser for now.");
    return { ...(await pageWithPlan(accountId, degradePlan(plan), cursor, pageSize)), degraded: true };
  }
}

/**
 * Live first page (same filters as fetchRecordingsPage). onNext({ items, cursor, hasMore, degraded }).
 * Later pages are fetched with fetchRecordingsPage({ ...filters, cursor }). Returns the unsubscribe function.
 */
export function subscribeFirstPage(filters, onNext, onError) {
  const { accountId, pageSize = DEFAULT_PAGE_SIZE } = filters || {};
  if (!accountId) return () => {};
  if (usesPostgresConversations(accountId)) {
    // the VPS list is read again every 20 s while the page is open (no live listener)
    let stopped = false;
    const load = () => pgPage(filters, null, pageSize).then((r) => { if (!stopped) onNext(r); }).catch((err) => { if (!stopped) onError?.(err); });
    load();
    const timer = setInterval(load, 20000);
    return () => { stopped = true; clearInterval(timer); };
  }
  let unsubscribe = () => {};
  let stopped = false;
  const listen = (plan, degraded) => {
    const take = batchSizeFor(plan, pageSize);
    unsubscribe = onSnapshot(
      buildQuery(accountId, plan.server, { take }),
      (snap) => {
        onNext({
          items: snap.docs.map(toRecording).filter((r) => matchesClientFilters(r, plan.client)),
          cursor: snap.docs.length ? snap.docs[snap.docs.length - 1] : null,
          hasMore: snap.docs.length === take,
          degraded,
        });
      },
      (err) => {
        if (stopped) return;
        if (!degraded && isMissingIndex(err) && plan.hasEqualityFilters) {
          console.warn("CallRecording index still building - filtering in the browser for now.");
          listen(degradePlan(plan), true);
          return;
        }
        onError?.(err);
      }
    );
  };
  listen(planFor(filters), Boolean(filters.degraded));
  return () => {
    stopped = true;
    unsubscribe();
  };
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

/**
 * Totals for the filters from server aggregates: { total, seconds, average, voicemails } (voicemails is null when
 * no index can count them). Resolves null when some filters can only be checked in the browser - use the loaded
 * rows then. Rejects if the aggregate fails (e.g. index still building).
 */
export async function fetchRecordingStats(filters = {}) {
  const { accountId } = filters;
  if (!accountId) return null;
  if (usesPostgresConversations(accountId)) {
    return pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/recordings/stats`, { query: recordingsQuery(filters) });
  }
  const plan = planFor(filters);
  if (plan.hasClientFilters) return null;
  const agg = (server, spec) => getAggregateFromServer(buildQuery(accountId, server), spec).then((s) => s.data());
  const narrowed = Boolean(plan.server.contactId || plan.server.phone || plan.server.agentUid);
  const voicemailCount = plan.server.kind
    ? null
    : narrowed
      ? Promise.resolve(null) // no (contact | phone | agent) + kind index
      : agg({ ...plan.server, kind: "voicemail" }, { n: count() }).then((d) => d.n || 0).catch(() => null);
  const [all, vm] = await Promise.all([
    agg(plan.server, { total: count(), seconds: sum("duration_seconds"), average: average("duration_seconds") }),
    voicemailCount,
  ]);
  const total = Number(all.total) || 0;
  return {
    total,
    seconds: Number(all.seconds) || 0,
    average: Number(all.average) || 0,
    voicemails: plan.server.kind ? (plan.server.kind === "voicemail" ? total : 0) : vm,
  };
}

/** One recording by id (for deep links). Null when it doesn't exist or belongs to another sub-account. */
export async function getRecording(accountId, recordingId) {
  if (!accountId || !recordingId) return null;
  if (usesPostgresConversations(accountId)) {
    try {
      const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/recordings/${encodeURIComponent(recordingId)}`);
      if (r.call && r.recording?.call_sid) activityCache.set(r.recording.call_sid, r.call);
      return rememberPg(accountId, [pgRecording(r.recording)])[0];
    } catch (err) {
      if (err?.status === 404) return null;
      throw err;
    }
  }
  const snap = await getDoc(doc(db, COLLECTION, recordingId));
  if (!snap.exists()) return null;
  const rec = toRecording(snap);
  return rec.sub_account_id === accountId ? rec : null;
}

/** Disposition + notes from the call's Activity doc (call_<callSid>). Null when missing or not readable. */
export async function fetchCallActivity(callSid) {
  if (!callSid) return null;
  if (activityCache.has(callSid)) return activityCache.get(callSid);
  const pgAccount = pgOwner.get(`call:${callSid}`);
  if (pgAccount) {
    try {
      const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(pgAccount)}/messages/${encodeURIComponent(`call_${callSid}`)}`);
      const a = r.message || {};
      const result = { disposition: typeof a.disposition === "string" ? a.disposition : "", notes: typeof a.notes === "string" ? a.notes : "" };
      activityCache.set(callSid, result);
      return result;
    } catch {
      return null;
    }
  }
  let result = null;
  try {
    const snap = await getDoc(doc(db, "Activity", `call_${callSid}`));
    if (snap.exists()) {
      const a = snap.data();
      result = {
        disposition: typeof a.disposition === "string" ? a.disposition : "",
        // Only what the agent typed. `description` is the server's call summary (it can hold old Twilio media
        // URLs and repeats the notes), so it is never shown as notes.
        notes: typeof a.notes === "string" ? a.notes : "",
      };
    }
  } catch (err) {
    if (err?.code !== "permission-denied") console.debug("Could not read the call activity:", err?.message);
    return null; // not cached: a later try may work
  }
  activityCache.set(callSid, result);
  return result;
}

// ---- Delete ----

export async function deleteRecordings(accountId, recordingSids) {
  const res = await httpsCallable(functions, "deleteCallRecording")({ accountId, recordingSids });
  forgetRecordingBlobs(recordingSids);
  return res.data; // { success, deleted, failed: [{ recordingSid, error }] }
}

// ---- Settings (stored on SubAccount.settings, written by the saveRecordingSettings callable) ----

export const RECORDING_MODES = [
  { value: "off", label: "Off", hint: "Only record when an agent presses Record" },
  { value: "inbound", label: "Inbound calls", hint: "Record every call that comes in" },
  { value: "outbound", label: "Outbound calls", hint: "Record every call made from the dialer" },
  { value: "all", label: "All calls", hint: "Record every inbound and outbound call" },
];
export const DEFAULT_NOTICE_TEXT = "This call may be recorded for quality and training purposes.";
export const RETENTION_OPTIONS = [
  { value: 0, label: "Keep forever" },
  { value: 30, label: "30 days" },
  { value: 60, label: "60 days" },
  { value: 90, label: "90 days" },
  { value: 180, label: "6 months" },
  { value: 365, label: "1 year" },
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
  const snap = await getDoc(doc(db, "SubAccount", accountId));
  const data = snap.exists() ? snap.data() : {};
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
