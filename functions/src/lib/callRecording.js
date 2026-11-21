/**
 * Shared call-recording helpers used by the in-call control action
 * (twilioVoice.invoke), the Twilio webhooks (voiceWebhooks / recordings),
 * the recordings Cloud Functions and the sub-account purge (billing/lifecycle).
 *
 * Data model - collection `CallRecording`, one doc per Twilio Recording
 * SID (doc id === RecordingSid):
 *   recording_sid, call_sid, sub_account_id, twilio_account_sid,
 *   kind:      "call" | "voicemail"
 *   trigger:   "manual" (agent pressed Record) | "auto" (sub-account policy) | "voicemail"
 *   status:    in-progress | paused | processing | completed | failed | absent
 *              (only moves forward: completed / failed / absent are final)
 *   direction, from_number, to_number, phone_keys (last 10 digits of from/to, for search),
 *   contact_id, contact_name, agent_uid, agent_email, recording_notice (the announcement played on this call),
 *   duration_seconds, channels, created_date, updated_date,
 *   started_by_uid / started_by_email (manual only), paused_by_uid / paused_at, resumed_by_uid / resumed_at,
 *   stopped_by_uid / stopped_at,
 *   legal_hold (false on create; never changed by webhooks - a held recording is never deleted)
 *
 * The audio itself never leaves Twilio; it is streamed to signed-in users
 * through the `recordingAudio` function (see recordings.js).
 * Clients can only READ this collection (firestore.rules); every write
 * happens here, through the Admin SDK.
 *
 * Server-only helper docs live in `CallRecordingMarker` (webhook replay receipts, playback-audit dedupe, the
 * retention sweep's cursor); markers carry an `expires_at` timestamp for a Firestore TTL policy.
 */
const crypto = require("node:crypto");
const twilio = require("twilio");
const { HttpsError } = require("firebase-functions/v2/https");
const { db } = require("./admin");
const { directFunctionUrl } = require("./functionUrl");
const { isAdminOf } = require("./guard");

const COLLECTION = "CallRecording";
const MARKERS = "CallRecordingMarker";
const RECORDING_MODES = ["off", "inbound", "outbound", "all"];
// Same choices as RETENTION_OPTIONS in src/lib/recordingService.js (0 = keep forever).
const RETENTION_OPTIONS = [0, 30, 60, 90, 180, 365];
const DEFAULT_NOTICE_TEXT = "This call may be recorded for quality and training purposes.";
const MAX_NOTICE_LENGTH = 300;
const MAX_RETENTION_DAYS = 3650;
const RECORDING_SID_RE = /^RE[0-9a-fA-F]{32}$/;
const ACTIVE_STATUSES = ["in-progress", "paused"];
const PENDING_STATUSES = ["in-progress", "paused", "processing"];
const FINAL_STATUSES = ["completed", "failed", "absent"];
const LEGAL_HOLD_MESSAGE = "This recording is on legal hold, so it can't be deleted until the hold is removed.";
const SETTINGS_FIELDS = Object.freeze({
  mode: "call_recording_mode",
  notice: "call_recording_notice",
  noticeText: "call_recording_notice_text",
  retentionDays: "call_recording_retention_days",
});

// ---- Settings (stored on SubAccount.settings, written by saveRecordingSettings) ----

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

/** The raw stored values (for the audit log's before/after). */
function rawRecordingSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  const out = {};
  for (const [key, field] of Object.entries(SETTINGS_FIELDS)) out[key] = s[field] === undefined ? null : s[field];
  return out;
}

/**
 * Validates what the Recordings page sends to saveRecordingSettings. Throws invalid-argument; returns
 * { mode, notice, noticeText, retentionDays } ready to store (noticeText "" = use the default wording).
 */
function validateRecordingSettingsInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpsError("invalid-argument", "Recording settings are required.");
  }
  if (!RECORDING_MODES.includes(input.mode)) {
    throw new HttpsError("invalid-argument", `Recording mode must be one of: ${RECORDING_MODES.join(", ")}.`);
  }
  if (typeof input.notice !== "boolean") {
    throw new HttpsError("invalid-argument", "The recording announcement setting must be on or off.");
  }
  const rawText = input.noticeText === undefined || input.noticeText === null ? "" : input.noticeText;
  if (typeof rawText !== "string") throw new HttpsError("invalid-argument", "The announcement text must be text.");
  const noticeText = rawText.replace(/[\u0000-\u001F\u007F]+/g, " ").trim();
  if (noticeText.length > MAX_NOTICE_LENGTH) {
    throw new HttpsError("invalid-argument", `The announcement can be at most ${MAX_NOTICE_LENGTH} characters.`);
  }
  const days = input.retentionDays === undefined || input.retentionDays === null ? 0 : Number(input.retentionDays);
  if (!RETENTION_OPTIONS.includes(days)) {
    throw new HttpsError("invalid-argument", "Keep recordings for: forever, 30, 60, 90, 180 or 365 days.");
  }
  return { mode: input.mode, notice: input.notice, noticeText, retentionDays: days };
}

/** Dotted-path update for SubAccount (same fields the browser used to write directly). */
function recordingSettingsPatch(valid) {
  return {
    [`settings.${SETTINGS_FIELDS.mode}`]: valid.mode,
    [`settings.${SETTINGS_FIELDS.notice}`]: valid.notice,
    [`settings.${SETTINGS_FIELDS.noticeText}`]: valid.noticeText,
    [`settings.${SETTINGS_FIELDS.retentionDays}`]: valid.retentionDays,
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

/**
 * Does this account play the recording announcement when a call is set up (voiceInbound / voiceOutbound)? Only when
 * the announcement is on AND the account records calls (mode not "off") - in either direction, because an agent may
 * also press Record on a call the policy doesn't record. Accounts with recording "off" never hear an announcement
 * (and their outbound calls don't depend on the recordingNotice function). startRecording uses the same rule: when
 * it is true, only a call whose Activity says recording_notice: true may be recorded.
 */
function shouldAnnounce(settings) {
  return Boolean(settings && settings.notice && settings.mode && settings.mode !== "off");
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
 * Listen / download. Admins of the recording's sub-account always (guard.isAdminOf: the platform admin, its owner,
 * the agency owner of ITS agency - pass `subAccount` - and its admins); staff only with calling.recordings === true.
 * With the recording's sub-account (accountId), the person's role and permission INSIDE that sub-account win: My Staff
 * writes subaccount_access[acc].permissions.calling.recordings; the account-wide permissions are the fallback (same as
 * firestore.rules CallRecording / staffModulePermission). `profile.uid` must be the server-supplied uid.
 */
function canAccessRecordings(profile, accountId = null, subAccount = null) {
  if (!profile) return false;
  if (isAdminOf(profile, accountId, subAccount)) return true;
  const scoped = accountId ? profile.subaccount_access?.[accountId] : null;
  if (scoped?.status === "suspended") return false;
  const role = scoped?.role || profile.role; // the role inside that sub-account wins
  if (role !== "staff") return false;
  const scopedValue = scoped?.permissions?.calling?.recordings;
  const value = typeof scopedValue === "boolean" ? scopedValue : profile.permissions?.calling?.recordings;
  return value === true;
}

/**
 * Account-wide role check kept for callers that have no sub-account at hand. deleteCallRecording uses
 * guard.requireSubAccountAdmin (scoped) instead.
 */
function canDeleteRecordings(profile) {
  return isPrivilegedProfile(profile);
}

/**
 * Start / pause / resume / stop during a live call. Admins of the sub-account first (a stale account-wide
 * calling.make_calls: false never blocks them); otherwise the role and calling.make_calls INSIDE that sub-account win
 * over the account-wide ones. `profile.uid` must be the server-supplied uid.
 */
function canControlRecording(profile, accountId = null, subAccount = null) {
  if (!profile) return false;
  if (isAdminOf(profile, accountId, subAccount)) return true;
  const scoped = accountId ? profile.subaccount_access?.[accountId] : null;
  if (scoped?.status === "suspended") return false;
  if ((scoped?.role || profile.role) === "viewer") return false;
  const scopedValue = scoped?.permissions?.calling?.make_calls;
  return (typeof scopedValue === "boolean" ? scopedValue : profile.permissions?.calling?.make_calls) !== false;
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

const isTwilioNotFound = (err) => err?.status === 404 || err?.code === 20404;

/**
 * Picks the Twilio credentials a recording must be fetched / deleted with: the ones of the Twilio account that
 * holds it (doc.twilio_account_sid), so a sub-account that switched Twilio accounts can still reach (and really
 * delete) its older recordings. Docs written before twilio_account_sid existed use the sub-account's current
 * credentials ("verified: false" - a 404 then can't prove the audio is gone).
 */
function makeCredResolver(accountId, deps = {}) {
  const store = () => require("./credentialsStore");
  const loadCurrent = deps.loadCurrent || ((id) => store().getTwilioCredDoc(id));
  const loadByAccountSid = deps.loadByAccountSid || ((sid) => store().getTwilioCredDocByAccountSid(sid));
  let currentP = null;
  const bySid = new Map();
  const clients = new Map();

  async function cred(data = {}) {
    if (!currentP) currentP = Promise.resolve(loadCurrent(accountId)).catch(() => null);
    const current = await currentP;
    const want = typeof data.twilio_account_sid === "string" ? data.twilio_account_sid.trim() : "";
    if (!want) {
      if (!current) throw new HttpsError("failed-precondition", "Twilio is not configured for this account.");
      return { cred: current, verified: false };
    }
    if (current?.account_sid && current.account_sid.trim() === want) return { cred: current, verified: true };
    if (!bySid.has(want)) bySid.set(want, Promise.resolve(loadByAccountSid(want)).catch(() => null));
    const other = await bySid.get(want);
    if (!other?.account_sid || other.account_sid.trim() !== want) {
      throw new HttpsError(
        "failed-precondition",
        "The Twilio account that holds this recording is no longer connected, so its audio can't be reached. Reconnect that Twilio account and try again."
      );
    }
    return { cred: other, verified: true };
  }

  async function client(data = {}) {
    const { cred: c, verified } = await cred(data);
    const key = c.account_sid.trim();
    if (!clients.has(key)) clients.set(key, twilioClientFromCred(c));
    return { client: clients.get(key), verified, accountSid: key };
  }

  return { cred, client };
}

function recordingStatusCallbackUrl(accountId, trigger) {
  return directFunctionUrl("recordingStatus", { accountId, trigger });
}

const uniqueLegs = (legs) => Array.from(new Set((Array.isArray(legs) ? legs : [legs]).filter(Boolean)));

/**
 * Current recording (if any) on a live call: idle | recording | paused. `legs` is one CallSid or a list - for an
 * answered inbound call pass [caller leg, browser leg] so a recording made by the sub-account's auto-record policy
 * (it lives on the caller's leg) is found too.
 */
async function getRecordingState(client, legs) {
  const list = uniqueLegs(legs);
  let hasAny = false;
  for (let i = 0; i < list.length; i++) {
    let recs;
    try {
      recs = await client.calls(list[i]).recordings.list({ limit: 20 });
    } catch (err) {
      if (i === 0) throw err;
      continue; // a secondary leg we can't read - ignore
    }
    if (recs.length) hasAny = true;
    const active = recs.find((r) => ACTIVE_STATUSES.includes(r.status));
    if (active) {
      return {
        state: active.status === "paused" ? "paused" : "recording",
        recordingSid: active.sid,
        recordingCallSid: list[i],
        source: active.source || null,
        hasAny: true,
      };
    }
  }
  return { state: "idle", recordingSid: null, recordingCallSid: null, source: null, hasAny };
}

const publicState = (st) => ({ state: st.state, recordingSid: st.recordingSid, hasAny: st.hasAny });

/**
 * Starts a manual recording. `legs[0]` is the leg whose Activity the call is logged under (the caller's leg on an
 * answered inbound call): the recording is made there so it links to that call's contact, direction and numbers.
 * `recordingNotice`: whether the call heard the announcement (the Activity's flag wins when it has one).
 */
async function startCallRecording({ client, accountId, callSid, legs, uid, email, twilioAccountSid, recordingNotice }) {
  const all = uniqueLegs(legs && legs.length ? legs : [callSid]);
  const current = await getRecordingState(client, all);
  if (current.state !== "idle") {
    return { ...publicState(current), alreadyRecording: true };
  }
  const target = all[0];
  const created = await client.calls(target).recordings.create({
    recordingChannels: "dual", // agent and customer on separate channels
    recordingTrack: "both",
    recordingStatusCallback: recordingStatusCallbackUrl(accountId, "manual"),
    recordingStatusCallbackEvent: ["in-progress", "completed", "absent"],
    recordingStatusCallbackMethod: "POST",
  });
  await upsertRecordingDoc(created.sid, {
    accountId,
    callSid: target,
    status: "in-progress",
    trigger: "manual",
    source: "StartCallRecordingAPI",
    channels: 2,
    startedByUid: uid || null,
    startedByEmail: email || null,
    agentUid: uid || null,
    agentEmail: email || null,
    twilioAccountSid: twilioAccountSid || null,
    ...(typeof recordingNotice === "boolean" ? { recordingNotice } : {}),
  });
  return { state: "recording", recordingSid: created.sid, hasAny: true, alreadyRecording: false };
}

/**
 * pause -> "paused", resume -> "in-progress", stop -> "stopped".
 * options: { accountId, uid, canStopAuto, twilioAccountSid }. Stopping a recording the sub-account's policy
 * started (trigger "auto") needs canStopAuto (a sub-account admin); pausing it is allowed (e.g. card numbers).
 */
async function changeRecording(client, legs, action, options = {}) {
  const status = { pause: "paused", resume: "in-progress", stop: "stopped" }[action];
  if (!status) throw new HttpsError("invalid-argument", `Unknown recording action: ${action}`);
  const current = await getRecordingState(client, legs);
  if (current.state === "idle") {
    throw new HttpsError("failed-precondition", "This call is not being recorded.");
  }
  if (action === "pause" && current.state === "paused") return { ...publicState(current), unchanged: true };
  if (action === "resume" && current.state === "recording") return { ...publicState(current), unchanged: true };

  const ref = db.collection(COLLECTION).doc(current.recordingSid);
  const snap = await ref.get();
  const prev = snap.exists ? snap.data() : null;
  const trigger = prev?.trigger || (current.source && current.source !== "StartCallRecordingAPI" ? "auto" : "manual");
  if (action === "stop" && trigger === "auto" && !options.canStopAuto) {
    throw new HttpsError(
      "permission-denied",
      "This call is recorded automatically by your account's recording policy. Only a sub-account admin can stop it - you can pause it instead."
    );
  }
  if (prev && options.accountId && prev.sub_account_id && prev.sub_account_id !== options.accountId) {
    throw new HttpsError("permission-denied", "That recording belongs to another account.");
  }

  await client.calls(current.recordingCallSid).recordings(current.recordingSid).update({ status });

  const now = new Date().toISOString();
  const docStatus = { pause: "paused", resume: "in-progress", stop: "processing" }[action];
  const who = options.uid || null;
  const patch = { pause: { paused_by_uid: who, paused_at: now }, resume: { resumed_by_uid: who, resumed_at: now }, stop: { stopped_by_uid: who, stopped_at: now } }[action];
  try {
    if (!prev && options.accountId) {
      // The status webhook hasn't arrived yet: create the doc properly (sub-account, call, contact...) first.
      await upsertRecordingDoc(current.recordingSid, {
        accountId: options.accountId,
        callSid: current.recordingCallSid,
        status: docStatus,
        trigger,
        source: current.source || null,
        twilioAccountSid: options.twilioAccountSid || null,
      });
    }
    // Never write a partial doc (no sub-account) - the status webhook creates it. The status is re-read inside a
    // transaction: the recordingStatus webhook may have set a final status ("completed") while Twilio was being
    // asked, and nextStatus() must see that, not the value read before the Twilio call.
    if (prev || options.accountId) {
      await db.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        if (!cur.exists) return;
        const fresh = cur.data() || {};
        tx.set(ref, { ...patch, status: nextStatus(fresh.status, docStatus), updated_date: now }, { merge: true });
      });
    }
  } catch (err) {
    console.warn("[callRecording] Could not update the recording doc:", err.message);
  }
  const state = action === "pause" ? "paused" : action === "resume" ? "recording" : "idle";
  return { state, recordingSid: current.recordingSid, hasAny: true, trigger };
}

// ---- Firestore -------------------------------------------------------------

function toIso(value, fallback) {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : fallback;
}

/**
 * Status only moves forward: in-progress <-> paused -> processing -> completed | failed | absent (final).
 * A late or replayed "in-progress" callback, or Stop after Twilio already finished, never undoes a final state.
 */
const STATUS_RANK = { "in-progress": 1, paused: 1, stopped: 2, processing: 2, completed: 3, failed: 3, absent: 3 };
function nextStatus(prev, incoming) {
  const inc = incoming === "stopped" ? "processing" : incoming;
  if (!inc) return prev || "in-progress";
  if (!prev) return inc;
  const rp = STATUS_RANK[prev] || 0;
  const ri = STATUS_RANK[inc] || 0;
  if (rp >= 3) return prev;
  if (ri < rp) return prev;
  return ri === 0 ? prev : inc;
}

/** Last 10 digits of a phone number (search key), or null for browser identities / junk. */
function phoneKey(value) {
  const s = String(value || "").trim();
  if (!s || /^(client|sip):/i.test(s)) return null;
  const digits = s.replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : null;
}

function phoneKeys(...numbers) {
  return Array.from(new Set(numbers.map(phoneKey).filter(Boolean)));
}

/** True when the call's Activity is missing or belongs to accountId (same semantics as voicemailRecorded). */
async function callActivityBelongsTo(callSid, accountId) {
  if (!callSid || !accountId) return true;
  const snap = await db.collection("Activity").doc(`call_${callSid}`).get();
  return !snap.exists || snap.data()?.sub_account_id === accountId;
}

/**
 * Creates or merge-updates CallRecording/{recordingSid}. Idempotent.
 * Never moves a recording to another sub-account (throws permission-denied), and only copies contact / number /
 * agent fields from the call's Activity (or flags that Activity) when it belongs to the same sub-account.
 */
async function upsertRecordingDoc(recordingSid, fields) {
  const ref = db.collection(COLLECTION).doc(recordingSid);
  const [existing, activitySnap] = await Promise.all([
    ref.get(),
    fields.callSid ? db.collection("Activity").doc(`call_${fields.callSid}`).get() : null,
  ]);
  const prev = existing.exists ? existing.data() : {};
  const actRaw = activitySnap && activitySnap.exists ? activitySnap.data() : null;

  if (prev.sub_account_id && fields.accountId && fields.accountId !== prev.sub_account_id) {
    console.error(
      `[callRecording] REFUSED to move recording ${recordingSid} from sub-account ${prev.sub_account_id} to ${fields.accountId}.`
    );
    throw new HttpsError("permission-denied", "That recording belongs to another account.");
  }
  const accountId = prev.sub_account_id || fields.accountId || actRaw?.sub_account_id || null;
  const actTrusted = Boolean(actRaw && accountId && actRaw.sub_account_id === accountId);
  if (actRaw && !actTrusted) {
    console.warn(`[callRecording] Activity call_${fields.callSid} is not in ${accountId}; not linking recording ${recordingSid} to it.`);
  }
  const act = actTrusted ? actRaw : {};
  const now = new Date().toISOString();

  const kind = prev.kind || fields.kind || "call";
  const fromNumber = prev.from_number || act.from_number || fields.fromNumber || null;
  const toNumber = prev.to_number || act.to_number || fields.toNumber || null;
  const pickBool = (...vals) => vals.find((v) => typeof v === "boolean");
  const notice = pickBool(prev.recording_notice, act.recording_notice, fields.recordingNotice);
  const doc = {
    recording_sid: recordingSid,
    call_sid: prev.call_sid || fields.callSid || null,
    sub_account_id: accountId,
    kind,
    trigger: prev.trigger || fields.trigger || (kind === "voicemail" ? "voicemail" : "auto"),
    status: nextStatus(prev.status, fields.status),
    source: prev.source || fields.source || null,
    direction: kind === "voicemail" ? "inbound" : prev.direction || act.direction || fields.direction || null,
    from_number: fromNumber,
    to_number: toNumber,
    phone_keys: phoneKeys(fromNumber, toNumber),
    contact_id: prev.contact_id || act.contact_id || null,
    contact_name: prev.contact_name || act.contact_name || fields.fromNumber || fields.toNumber || null,
    agent_uid: prev.agent_uid || act.agent_uid || fields.agentUid || null,
    agent_email: prev.agent_email || act.agent_email || fields.agentEmail || null,
    recording_notice: notice === undefined ? null : notice,
    twilio_account_sid: prev.twilio_account_sid || fields.twilioAccountSid || null,
    updated_date: now,
  };
  if (fields.channels) doc.channels = fields.channels;
  else if (prev.channels) doc.channels = prev.channels;
  if (fields.durationSeconds !== undefined && fields.durationSeconds !== null) {
    doc.duration_seconds = Math.max(0, Number(fields.durationSeconds) || 0);
  }
  if (fields.startedByUid && !prev.started_by_uid) doc.started_by_uid = fields.startedByUid;
  if (fields.startedByEmail && !prev.started_by_email) doc.started_by_email = fields.startedByEmail;
  if (!existing.exists) {
    doc.created_date = toIso(fields.startedAt, now);
    doc.legal_hold = false;
  }

  await ref.set(doc, { merge: true });
  if (actTrusted && doc.call_sid && doc.status !== "absent") {
    await markActivityRecording(doc.call_sid, true, recordingSid);
  }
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
 * After recordings of a call are deleted: no recording left -> has_recording false and last_recording_sid /
 * recording_kind removed; otherwise point last_recording_sid at one that still exists.
 */
async function refreshActivityAfterDelete(callSid, accountId, deletedSids) {
  try {
    const { FieldValue } = require("firebase-admin/firestore");
    const actRef = db.collection("Activity").doc(`call_${callSid}`);
    const snap = await actRef.get();
    if (!snap.exists) return;
    const act = snap.data() || {};
    if (accountId && act.sub_account_id && act.sub_account_id !== accountId) return;
    const left = await db.collection(COLLECTION).where("call_sid", "==", callSid).limit(10).get();
    const remaining = left.docs.filter((d) => !deletedSids.has(d.id) && d.data()?.sub_account_id === (act.sub_account_id || accountId));
    if (remaining.length === 0) {
      await actRef.update({ has_recording: false, last_recording_sid: FieldValue.delete(), recording_kind: FieldValue.delete() });
    } else if (!act.last_recording_sid || deletedSids.has(act.last_recording_sid)) {
      await actRef.update({ has_recording: true, last_recording_sid: remaining[0].id });
    }
  } catch (err) {
    console.warn(`[callRecording] Could not update Activity call_${callSid} after delete:`, err.message);
  }
}

/** Deletes one recording's audio at Twilio. 404 = already gone. Returns { verified, alreadyGone }. */
async function deleteRecordingMedia(recordingSid, data, resolver) {
  const { client, verified } = await resolver.client(data);
  try {
    await client.recordings(recordingSid).remove();
    return { verified, alreadyGone: false };
  } catch (err) {
    if (!isTwilioNotFound(err)) throw err;
    return { verified, alreadyGone: true };
  }
}

/**
 * Deletes recordings from Twilio, then from Firestore. Twilio first: if the media delete fails for a real reason
 * the doc is kept so it can be retried. Recordings on legal hold are never touched.
 * `docs` are Firestore DocumentSnapshots; `resolver` comes from makeCredResolver.
 * Returns { deleted, deletedSids, failed: [{ recordingSid, error }], held: [sid], unverified: [sid] } -
 * `unverified`: Twilio said 404 for a legacy doc without twilio_account_sid, so we could not prove the audio
 * lived in the account we asked.
 */
async function removeRecordings(docs, { resolver }) {
  let deleted = 0;
  const deletedSids = [];
  const failed = [];
  const held = [];
  const unverified = [];
  const touchedCalls = new Map();
  for (const snap of docs) {
    const data = snap.data() || {};
    if (data.legal_hold === true) {
      held.push(snap.id);
      failed.push({ recordingSid: snap.id, error: LEGAL_HOLD_MESSAGE, code: "legal-hold" });
      continue;
    }
    try {
      const media = await deleteRecordingMedia(snap.id, data, resolver);
      if (media.alreadyGone && !media.verified) {
        unverified.push(snap.id);
        console.warn(`[callRecording] ${snap.id}: Twilio returned 404 with the current credentials (no twilio_account_sid on the doc).`);
      }
      await snap.ref.delete();
      deleted += 1;
      deletedSids.push(snap.id);
      if (data.call_sid) touchedCalls.set(data.call_sid, data.sub_account_id || null);
    } catch (err) {
      console.error(`[callRecording] Failed to delete ${snap.id}:`, err.message);
      failed.push({ recordingSid: snap.id, error: err.message || "Delete failed" });
    }
  }
  const deletedSet = new Set(deletedSids);
  for (const [callSid, accountId] of touchedCalls) await refreshActivityAfterDelete(callSid, accountId, deletedSet);
  return { deleted, deletedSids, failed, held, unverified };
}

/**
 * Sub-account purge (billing/lifecycle.js): deletes the Twilio audio of these CallRecording docs while the
 * sub-account's Twilio credentials still exist. Bounded by `budgetMs`; never throws; recordings on legal hold are
 * skipped. The Firestore docs are left to the caller, which must delete ONLY the ones listed in `done`: their audio
 * is gone (deleted now, or Twilio answered 404). `unverified` counts 404s for legacy docs without
 * twilio_account_sid (asked with the sub-account's current credentials - nothing else could be tried). Failed and
 * time-skipped docs are not in `done`: they must be kept so the next run can retry them.
 */
async function purgeRecordingMediaDocs(accountId, docs, { budgetMs = 25000, resolver = null, clock = Date.now } = {}) {
  const started = clock();
  const out = { media_deleted: 0, already_gone: 0, unverified: 0, failed: 0, held: 0, skipped_time_budget: 0, done: [] };
  const res = resolver || makeCredResolver(accountId);
  for (const d of docs) {
    const data = (typeof d.data === "function" ? d.data() : d) || {};
    if (data.legal_hold === true) { out.held += 1; continue; }
    if (clock() - started > budgetMs) { out.skipped_time_budget += 1; continue; }
    try {
      const r = await deleteRecordingMedia(d.id, data, res);
      if (r.alreadyGone) {
        out.already_gone += 1;
        if (!r.verified) out.unverified += 1;
      } else out.media_deleted += 1;
      out.done.push(d.id);
    } catch (err) {
      out.failed += 1;
      console.warn(`[callRecording] purge ${accountId}: could not delete ${d.id} at Twilio:`, err.message);
    }
  }
  const { done, ...counts } = out;
  console.log(`[callRecording] Twilio audio purge for sub-account ${accountId}:`, JSON.stringify({ ...counts, done: done.length }));
  return out;
}

// ---- Markers (CallRecordingMarker) -----------------------------------------

const markerTtl = (ms) => new Date(Date.now() + ms);

function webhookReceiptId(functionName, token) {
  return `tw_${functionName}_${crypto.createHash("sha256").update(String(token)).digest("hex").slice(0, 40)}`;
}

/** True when a Twilio delivery with this I-Twilio-Idempotency-Token was already processed. */
async function webhookAlreadyProcessed(functionName, token) {
  if (!token) return false;
  try {
    const snap = await db.collection(MARKERS).doc(webhookReceiptId(functionName, token)).get();
    return snap.exists;
  } catch (err) {
    console.warn("[callRecording] receipt lookup failed:", err.message);
    return false;
  }
}

async function rememberWebhook(functionName, token, meta = {}) {
  if (!token) return;
  try {
    await db.collection(MARKERS).doc(webhookReceiptId(functionName, token)).set({
      kind: "twilio_webhook", function: functionName, ...meta,
      created_at: new Date().toISOString(), expires_at: markerTtl(3 * 86400000),
    });
  } catch (err) {
    console.warn("[callRecording] receipt write failed:", err.message);
  }
}

/** File name for a download: same shape as recordingFileName() in src/lib/recordingService.js. */
function downloadFileName(recording = {}) {
  const who = String(recording.contact_name || recording.from_number || recording.to_number || "call").replace(/[^\w+-]+/g, "_").slice(0, 60);
  const d = recording.created_date ? new Date(recording.created_date) : null;
  const when = d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 16).replace(/[:T]/g, "-") : "recording";
  return `${recording.kind === "voicemail" ? "voicemail" : "call"}-${who}-${when}.mp3`;
}

module.exports = {
  COLLECTION,
  MARKERS,
  RECORDING_MODES,
  RETENTION_OPTIONS,
  DEFAULT_NOTICE_TEXT,
  RECORDING_SID_RE,
  PENDING_STATUSES,
  FINAL_STATUSES,
  LEGAL_HOLD_MESSAGE,
  normalizeRecordingSettings,
  rawRecordingSettings,
  validateRecordingSettingsInput,
  recordingSettingsPatch,
  loadRecordingSettings,
  shouldAutoRecord,
  shouldAnnounce,
  canAccessRecordings,
  canDeleteRecordings,
  canControlRecording,
  twilioClientFromCred,
  isTwilioNotFound,
  makeCredResolver,
  recordingStatusCallbackUrl,
  getRecordingState,
  startCallRecording,
  changeRecording,
  nextStatus,
  phoneKey,
  phoneKeys,
  callActivityBelongsTo,
  upsertRecordingDoc,
  markActivityRecording,
  refreshActivityAfterDelete,
  deleteRecordingMedia,
  removeRecordings,
  purgeRecordingMediaDocs,
  webhookAlreadyProcessed,
  rememberWebhook,
  downloadFileName,
  sanitizeNoticeText,
  sanitizeRetentionDays,
};
