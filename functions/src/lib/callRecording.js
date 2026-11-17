/**
 * Shared call-recording helpers used by the in-call control action
 * (twilioVoice.invoke), the Twilio webhooks (voiceWebhooks / recordings)
 * and the recordings Cloud Functions.
 *
 * Data model - collection `CallRecording`, one doc per Twilio Recording
 * SID (doc id === RecordingSid):
 *   recording_sid, call_sid, sub_account_id,
 *   kind:      "call" | "voicemail"
 *   trigger:   "manual" (agent pressed Record) | "auto" (sub-account policy) | "voicemail"
 *   status:    Twilio status - in-progress | paused | processing | completed | failed
 *   direction, from_number, to_number, contact_id, contact_name,
 *   duration_seconds, channels, created_date, updated_date,
 *   started_by_uid / started_by_email (manual only)
 *
 * The audio itself never leaves Twilio; it is streamed to signed-in users
 * through the `recordingAudio` function (see recordings.js).
 * Clients can only READ this collection (firestore.rules); every write
 * happens here, through the Admin SDK.
 */
const twilio = require("twilio");
const { HttpsError } = require("firebase-functions/v2/https");
const { db } = require("./admin");
const { directFunctionUrl } = require("./functionUrl");

const COLLECTION = "CallRecording";
const RECORDING_MODES = ["off", "inbound", "outbound", "all"];
const DEFAULT_NOTICE_TEXT = "This call may be recorded for quality and training purposes.";
const MAX_NOTICE_LENGTH = 300;
const MAX_RETENTION_DAYS = 3650;
const ACTIVE_STATUSES = ["in-progress", "paused"];

// ---- Settings (stored on SubAccount.settings by the Recordings page) -------

function sanitizeNoticeText(value) {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text ? text.slice(0, MAX_NOTICE_LENGTH) : DEFAULT_NOTICE_TEXT;
}

function sanitizeRetentionDays(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return 0; // 0 = keep forever
  return Math.min(n, MAX_RETENTION_DAYS);
}

/** Normalises whatever is stored in SubAccount.settings; never throws. */
function normalizeRecordingSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  return {
    mode: RECORDING_MODES.includes(s.call_recording_mode) ? s.call_recording_mode : "off",
    // The onboarding wizard already writes call_recording_notice; only an
    // explicit `false` turns the announcement off.
    notice: s.call_recording_notice !== false,
    noticeText: sanitizeNoticeText(s.call_recording_notice_text),
    retentionDays: sanitizeRetentionDays(s.call_recording_retention_days),
  };
}

async function loadRecordingSettings(accountId) {
  try {
    if (!accountId) return normalizeRecordingSettings(null);
    const snap = await db.collection("SubAccount").doc(accountId).get();
    return normalizeRecordingSettings(snap.exists ? snap.data().settings : null);
  } catch (err) {
    console.warn("[callRecording] Could not load recording settings:", err.message);
    return normalizeRecordingSettings(null);
  }
}

function shouldAutoRecord(settings, direction) {
  if (!settings || settings.mode === "off") return false;
  return settings.mode === "all" || settings.mode === direction;
}

// ---- Permissions -----------------------------------------------------------

function isSubAccountAdminProfile(profile) {
  return profile?.role === "sub_account_admin";
}

function isPrivilegedProfile(profile) {
  return (
    profile?.role === "platform_admin" ||
    profile?.role === "platformAdmin" ||
    profile?.role === "agency_owner" ||
    profile?.role === "agency_admin" ||
    profile?.role === "admin" ||
    profile?.role === "owner" ||
    isSubAccountAdminProfile(profile)
  );
}

/**
 * Listen / download. Admin roles always; staff only with calling.recordings === true. With the recording's
 * sub-account (accountId), the person's role and permission INSIDE that sub-account win: My Staff writes
 * subaccount_access[acc].permissions.calling.recordings; the account-wide permissions are the fallback (same as
 * firestore.rules CallRecording / staffModulePermission).
 */
const AGENCY_WIDE_ROLES = ["platform_admin", "platformAdmin", "agency_owner", "agency_admin", "admin", "owner"];
function canAccessRecordings(profile, accountId = null) {
  if (!profile) return false;
  if (AGENCY_WIDE_ROLES.includes(profile.role)) return true;
  const scoped = accountId ? profile.subaccount_access?.[accountId] : null;
  const role = scoped?.role || profile.role; // the role inside that sub-account wins
  if (role === "sub_account_admin" || role === "sub_account_owner") return true;
  if (role !== "staff") return false;
  const scopedValue = scoped?.permissions?.calling?.recordings;
  const value = typeof scopedValue === "boolean" ? scopedValue : profile.permissions?.calling?.recordings;
  return value === true;
}

/** Delete is admin-only - staff can never delete call evidence. */
function canDeleteRecordings(profile) {
  return isPrivilegedProfile(profile);
}

/** Start / pause / resume / stop during a live call. */
function canControlRecording(profile) {
  if (!profile) return false;
  if (profile.role === "viewer") return false;
  return profile.permissions?.calling?.make_calls !== false;
}

// ---- Twilio ----------------------------------------------------------------

function twilioClientFromCred(cred) {
  const hasAuthToken = Boolean(cred?.auth_token);
  const hasApiKey = Boolean(cred?.api_key_sid && cred?.api_secret);
  if (!cred?.account_sid || (!hasAuthToken && !hasApiKey)) {
    throw new HttpsError("failed-precondition", "Twilio is not configured for this account.");
  }
  return hasApiKey
    ? twilio(cred.api_key_sid.trim(), cred.api_secret.trim(), {
        accountSid: cred.account_sid.trim(),
        timeout: 15000,
      })
    : twilio(cred.account_sid.trim(), cred.auth_token.trim(), { timeout: 15000 });
}

function recordingStatusCallbackUrl(accountId, trigger) {
  return directFunctionUrl("recordingStatus", { accountId, trigger });
}

/** Current recording (if any) on a live call: idle | recording | paused. */
async function getRecordingState(client, callSid) {
  const list = await client.calls(callSid).recordings.list({ limit: 20 });
  const active = list.find((r) => ACTIVE_STATUSES.includes(r.status));
  return {
    state: !active ? "idle" : active.status === "paused" ? "paused" : "recording",
    recordingSid: active ? active.sid : null,
    hasAny: list.length > 0,
  };
}

async function startCallRecording({ client, accountId, callSid, uid, email }) {
  const current = await getRecordingState(client, callSid);
  if (current.state !== "idle") {
    return { ...current, alreadyRecording: true };
  }
  const rec = await client.calls(callSid).recordings.create({
    recordingChannels: "dual", // agent and customer on separate channels
    recordingTrack: "both",
    recordingStatusCallback: recordingStatusCallbackUrl(accountId, "manual"),
    recordingStatusCallbackEvent: ["in-progress", "completed", "absent"],
    recordingStatusCallbackMethod: "POST",
  });
  await upsertRecordingDoc(rec.sid, {
    accountId,
    callSid,
    status: "in-progress",
    trigger: "manual",
    source: "StartCallRecordingAPI",
    channels: 2,
    startedByUid: uid || null,
    startedByEmail: email || null,
  });
  return { state: "recording", recordingSid: rec.sid, hasAny: true, alreadyRecording: false };
}

/** pause -> "paused", resume -> "in-progress", stop -> "stopped" */
async function changeRecording(client, callSid, action) {
  const current = await getRecordingState(client, callSid);
  if (current.state === "idle") {
    throw new HttpsError("failed-precondition", "This call is not being recorded.");
  }
  if (action === "pause" && current.state === "paused") return current;
  if (action === "resume" && current.state === "recording") return current;

  const status = { pause: "paused", resume: "in-progress", stop: "stopped" }[action];
  if (!status) throw new HttpsError("invalid-argument", `Unknown recording action: ${action}`);

  await client.calls(callSid).recordings(current.recordingSid).update({ status });
  const state = action === "pause" ? "paused" : action === "resume" ? "recording" : "idle";
  if (action === "stop") {
    await db.collection(COLLECTION).doc(current.recordingSid).set(
      { status: "processing", updated_date: new Date().toISOString() },
      { merge: true }
    ).catch(() => {});
  }
  return { state, recordingSid: current.recordingSid, hasAny: true };
}

// ---- Firestore -------------------------------------------------------------

function toIso(value, fallback) {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : fallback;
}

/** Creates or merge-updates CallRecording/{recordingSid}. Idempotent. */
async function upsertRecordingDoc(recordingSid, fields) {
  const ref = db.collection(COLLECTION).doc(recordingSid);
  const [existing, activitySnap] = await Promise.all([
    ref.get(),
    fields.callSid ? db.collection("Activity").doc(`call_${fields.callSid}`).get() : null,
  ]);
  const prev = existing.exists ? existing.data() : {};
  const act = activitySnap && activitySnap.exists ? activitySnap.data() : {};
  const now = new Date().toISOString();

  const kind = fields.kind || prev.kind || "call";
  const doc = {
    recording_sid: recordingSid,
    call_sid: fields.callSid || prev.call_sid || null,
    sub_account_id: fields.accountId || prev.sub_account_id || act.sub_account_id || null,
    kind,
    trigger: fields.trigger || prev.trigger || (kind === "voicemail" ? "voicemail" : "auto"),
    status: fields.status || prev.status || "in-progress",
    source: fields.source || prev.source || null,
    direction: kind === "voicemail" ? "inbound" : prev.direction || act.direction || fields.direction || null,
    from_number: prev.from_number || act.from_number || fields.fromNumber || null,
    to_number: prev.to_number || act.to_number || fields.toNumber || null,
    contact_id: prev.contact_id || act.contact_id || null,
    contact_name: prev.contact_name || act.contact_name || fields.fromNumber || fields.toNumber || null,
    updated_date: now,
  };
  if (fields.channels) doc.channels = fields.channels;
  else if (prev.channels) doc.channels = prev.channels;
  if (fields.durationSeconds !== undefined && fields.durationSeconds !== null) {
    doc.duration_seconds = Math.max(0, Number(fields.durationSeconds) || 0);
  }
  if (fields.startedByUid) doc.started_by_uid = fields.startedByUid;
  if (fields.startedByEmail) doc.started_by_email = fields.startedByEmail;
  if (!existing.exists) doc.created_date = toIso(fields.startedAt, now);

  await ref.set(doc, { merge: true });
  if (doc.call_sid && doc.status !== "absent") await markActivityRecording(doc.call_sid, true, recordingSid);
  return doc;
}

/** Best-effort flag on the call's Activity so lists can show a recording icon. */
async function markActivityRecording(callSid, hasRecording, recordingSid) {
  try {
    const patch = { has_recording: hasRecording };
    if (recordingSid) patch.last_recording_sid = recordingSid;
    await db.collection("Activity").doc(`call_${callSid}`).update(patch);
  } catch (err) {
    // NOT_FOUND (no Activity for this call) is expected; anything else is non-fatal.
    if (err.code !== 5 && !/NOT_FOUND/i.test(String(err.message))) {
      console.warn("[callRecording] Could not flag Activity:", err.message);
    }
  }
}

/**
 * Deletes recordings from Twilio, then from Firestore. Twilio first: if the
 * media delete fails for a real reason the doc is kept so it can be retried.
 * `docs` are Firestore DocumentSnapshots. Returns { deleted, failed }.
 */
async function removeRecordings(client, docs) {
  let deleted = 0;
  const failed = [];
  const touchedCalls = new Set();
  for (const snap of docs) {
    const rec = snap.data();
    try {
      try {
        await client.recordings(snap.id).remove();
      } catch (err) {
        if (!(err?.status === 404 || err?.code === 20404)) throw err; // already gone at Twilio - fine
      }
      await snap.ref.delete();
      if (rec.call_sid) touchedCalls.add(rec.call_sid);
      deleted += 1;
    } catch (err) {
      console.error(`[callRecording] Failed to delete ${snap.id}:`, err.message);
      failed.push({ recordingSid: snap.id, error: err.message || "Delete failed" });
    }
  }
  for (const callSid of touchedCalls) {
    const left = await db.collection(COLLECTION).where("call_sid", "==", callSid).limit(1).get();
    if (left.empty) await markActivityRecording(callSid, false);
  }
  return { deleted, failed };
}

module.exports = {
  COLLECTION,
  RECORDING_MODES,
  DEFAULT_NOTICE_TEXT,
  normalizeRecordingSettings,
  loadRecordingSettings,
  shouldAutoRecord,
  canAccessRecordings,
  canDeleteRecordings,
  canControlRecording,
  twilioClientFromCred,
  recordingStatusCallbackUrl,
  getRecordingState,
  startCallRecording,
  changeRecording,
  upsertRecordingDoc,
  markActivityRecording,
  removeRecordings,
  sanitizeNoticeText,
  sanitizeRetentionDays,
};
