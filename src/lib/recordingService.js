import app, { auth, db, functions } from "@/lib/firebase";
import { collection, query, where, orderBy, limit, onSnapshot, doc, getDoc, updateDoc } from "firebase/firestore";
import { httpsCallable } from "@/lib/callable";

/**
 * Client side of call recording.
 *
 *  - Recording control during a call (start / pause / resume / stop) goes
 *    through the `invoke` callable - Twilio records the call itself, so it
 *    captures both sides whatever the browser is doing.
 *  - Recordings are documents in `CallRecording` (written only by Cloud
 *    Functions, readable by admins / staff granted "Access Call Recordings").
 *  - The audio is streamed by the `recordingAudio` function. Twilio's
 *    credentials never reach the browser.
 */

// ---- Permissions (mirror firestore.rules + functions/src/lib/callRecording.js) ----

const isAdminRole = (user) => Boolean(user?.isPlatformAdmin || user?.isAgencyOwner || user?.isSubAccountAdmin);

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

/** Delete recordings and change recording settings. */
export const canManageRecordings = (user) => isAdminRole(user);

/** Record during a live call. */
export function canControlRecording(user) {
  if (!user || user.isViewer) return false;
  return user.permissions?.calling?.make_calls !== false;
}

// ---- Recording control during a call ----

/** action: startRecording | pauseRecording | resumeRecording | stopRecording | getRecordingState */
export async function controlRecording(action, accountId, callSid) {
  const res = await httpsCallable(functions, "invoke")({ action, accountId, callSid });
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

export async function fetchRecordingBlob(recordingSid, signal) {
  if (blobCache.has(recordingSid)) {
    const cached = blobCache.get(recordingSid);
    blobCache.delete(recordingSid);
    blobCache.set(recordingSid, cached);
    return cached;
  }
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Please sign in again to play recordings.");

  const res = await fetch(`${functionsBaseUrl()}/recordingAudio?recording=${encodeURIComponent(recordingSid)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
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
  blobCache.set(recordingSid, blob);
  while (blobCache.size > BLOB_CACHE_MAX) blobCache.delete(blobCache.keys().next().value);
  return blob;
}

export function forgetRecordingBlobs(recordingSids) {
  recordingSids.forEach((sid) => blobCache.delete(sid));
}

// ---- Listing (live) ----

const toRecording = (d) => ({ id: d.id, ...d.data() });
const newestFirst = (a, b) => String(b.created_date || "").localeCompare(String(a.created_date || ""));

/**
 * Live list of a sub-account's recordings, newest first. Uses the composite
 * index in firestore.indexes.json; if that isn't deployed yet it falls back
 * to an unordered query sorted in the browser so the page still works.
 */
export function subscribeToRecordings(accountId, onNext, onError, max = 500) {
  const base = collection(db, "CallRecording");
  let unsubscribe = () => {};
  unsubscribe = onSnapshot(
    query(base, where("sub_account_id", "==", accountId), orderBy("created_date", "desc"), limit(max)),
    (snap) => onNext(snap.docs.map(toRecording)),
    (err) => {
      if (err?.code === "failed-precondition") {
        console.warn("CallRecording index not deployed yet - sorting in the browser. Run: firebase deploy --only firestore:indexes");
        unsubscribe = onSnapshot(
          query(base, where("sub_account_id", "==", accountId)),
          (snap) => onNext(snap.docs.map(toRecording).sort(newestFirst)),
          onError
        );
      } else {
        onError(err);
      }
    }
  );
  return () => unsubscribe();
}

// ---- Delete ----

export async function deleteRecordings(accountId, recordingSids) {
  const res = await httpsCallable(functions, "deleteCallRecording")({ accountId, recordingSids });
  forgetRecordingBlobs(recordingSids);
  return res.data; // { success, deleted, failed: [{ recordingSid, error }] }
}

// ---- Settings (stored on SubAccount.settings) ----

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

export async function loadRecordingSettings(accountId) {
  const snap = await getDoc(doc(db, "SubAccount", accountId));
  return normalizeRecordingSettings(snap.exists() ? snap.data().settings : null);
}

export async function saveRecordingSettings(accountId, settings) {
  await updateDoc(doc(db, "SubAccount", accountId), {
    "settings.call_recording_mode": settings.mode,
    "settings.call_recording_notice": settings.notice,
    "settings.call_recording_notice_text": (settings.noticeText || "").trim().slice(0, 300),
    "settings.call_recording_retention_days": settings.retentionDays || 0,
    updated_at: new Date().toISOString(),
  });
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
