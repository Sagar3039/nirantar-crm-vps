/**
 * Call recording - Cloud Functions.
 *
 *   recordingStatus        Twilio webhook: keeps CallRecording docs in sync
 *                          (manual, auto-record and Dial-verb recordings).
 *   recordingNotice        Twilio "whisper" TwiML: tells the person we called
 *                          that the call may be recorded.
 *   recordingAudio         GET, Bearer <Firebase ID token>: streams the audio
 *                          from Twilio to an authorised user (?dl=1 = download).
 *                          The Twilio credentials never reach the browser.
 *   saveRecordingSettings  callable (sub-account admins): recording policy,
 *                          announcement and retention, with an audit entry.
 *   deleteCallRecording    callable (sub-account admins): removes audio + record.
 *   setRecordingLegalHold  callable (sub-account admins): puts one recording on legal hold
 *                          or releases it, with an audit entry. The only way to change
 *                          legal_hold (firestore.rules refuse every browser write).
 *   purgeExpiredRecordings daily: settles recordings stuck "in progress", then the
 *                          retention sweep (only for sub-accounts that set a
 *                          retention period).
 *
 * In-call start / pause / resume / stop live in twilioVoice.invoke.
 */
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const twilio = require("twilio");
const { Readable } = require("node:stream");
const { admin, db } = require("./lib/admin");
const guard = require("./lib/guard");
const { getTwilioCredDoc, getTwilioCredDocByAccountSid } = require("./lib/credentialsStore");
const { isValidTwilioRequest, idempotencyToken } = require("./lib/twilioSignature");
const { enforceRateLimit } = require("./lib/rateLimit");
const { writeAudit } = require("./lib/audit");
const rec = require("./lib/callRecording");

const RECORDING_SID_RE = rec.RECORDING_SID_RE;
const MAX_BULK_DELETE = 100;
const DAY_MS = 86400000;

// ---------------------------------------------------------------------------
// Twilio webhooks
// ---------------------------------------------------------------------------

/**
 * Recording status callback. Every recording - the agent pressing Record,
 * sub-account auto-record, or a <Dial record> - reports here, so the
 * Recordings page and the call's Activity always reflect Twilio's truth.
 */
const recordingStatus = onRequest(async (req, res) => {
  const body = req.body || {};
  const accountId = String(req.query.accountId || "");
  const recordingSid = body.RecordingSid;

  const cred = accountId
    ? await getTwilioCredDoc(accountId)
    : body.AccountSid
      ? await getTwilioCredDocByAccountSid(body.AccountSid)
      : null;
  const sidMatches = !body.AccountSid || !cred?.account_sid || cred.account_sid === body.AccountSid;
  if (!cred || !sidMatches || !isValidTwilioRequest(req, cred.auth_token, { functionName: "recordingStatus" })) {
    console.error(
      `[recordingStatus] REJECTED: ${!cred ? "no credentials" : !sidMatches ? "AccountSid mismatch" : "signature validation failed"}.`,
      `accountId=${accountId}, RecordingSid=${recordingSid}`
    );
    res.status(403).send("Invalid Twilio signature");
    return;
  }
  if (!recordingSid || !RECORDING_SID_RE.test(recordingSid)) {
    res.status(200).send("ignored");
    return;
  }

  // Twilio re-sends a delivery with the same idempotency token; a stored receipt makes the retry a no-op.
  const replayToken = idempotencyToken(req);
  if (await rec.webhookAlreadyProcessed("recordingStatus", replayToken)) {
    res.status(200).send("duplicate");
    return;
  }

  try {
    const scopedAccountId = accountId || cred.sub_account_id;
    const status = body.RecordingStatus || "completed";
    const existing = await db.collection(rec.COLLECTION).doc(recordingSid).get();
    const prev = existing.exists ? existing.data() : null;
    // A recording never changes tenant, and the call it belongs to must be this sub-account's.
    if (prev?.sub_account_id && prev.sub_account_id !== scopedAccountId) {
      console.error(`[recordingStatus] REJECTED: ${recordingSid} belongs to ${prev.sub_account_id}, callback claims ${scopedAccountId}.`);
      res.status(403).send("Invalid account scope");
      return;
    }
    if (body.CallSid && !(await rec.callActivityBelongsTo(body.CallSid, scopedAccountId))) {
      console.error(`[recordingStatus] REJECTED: call ${body.CallSid} is not in ${scopedAccountId} (RecordingSid=${recordingSid}).`);
      res.status(403).send("Invalid account scope");
      return;
    }
    // "absent" = nothing was captured (e.g. call never connected). Don't create clutter.
    if (status === "absent" && !prev) {
      res.status(200).send("ok");
      return;
    }
    const queryTrigger = ["manual", "auto"].includes(req.query.trigger) ? req.query.trigger : null;
    const trigger = queryTrigger || (body.RecordingSource === "StartCallRecordingAPI" ? "manual" : "auto");
    await rec.upsertRecordingDoc(recordingSid, {
      accountId: scopedAccountId,
      callSid: body.CallSid,
      status,
      trigger,
      source: body.RecordingSource,
      channels: body.RecordingChannels ? Number(body.RecordingChannels) : undefined,
      durationSeconds: body.RecordingDuration !== undefined ? Number(body.RecordingDuration) : undefined,
      startedAt: body.RecordingStartTime,
      fromNumber: body.From,
      toNumber: body.To,
      twilioAccountSid: body.AccountSid || cred.account_sid || null,
    });
    if (status === "completed" && Number(body.RecordingDuration) > 0) {
      await require("./billing/hooks").recordCallRecording(scopedAccountId, { recordingSid, seconds: Number(body.RecordingDuration), account: require("./billing/whoPays").twilioAccountOf(cred) });
    }
    await rec.rememberWebhook("recordingStatus", replayToken, { recording_sid: recordingSid, status });
    res.status(200).send("ok");
  } catch (err) {
    if (err?.code === "permission-denied") {
      res.status(403).send("Invalid account scope");
      return;
    }
    console.error("[recordingStatus] Failed to save recording:", err);
    res.status(500).send("error");
  }
});

/**
 * TwiML played to the person we're calling, on <Dial><Number url=...>, just
 * before the call is bridged. Deliberately unauthenticated and infallible:
 * it returns static text and has no side effects, and if it ever errored the
 * outbound call would drop.
 */
const recordingNotice = onRequest(async (req, res) => {
  let text = rec.DEFAULT_NOTICE_TEXT;
  try {
    const accountId = String(req.query.accountId || "");
    if (accountId) text = (await rec.loadRecordingSettings(accountId)).noticeText;
  } catch (err) {
    // fall back to the default wording
  }
  const twiml = new twilio.twiml.VoiceResponse();
  twiml.say(text);
  res.type("text/xml").send(twiml.toString());
});

// ---------------------------------------------------------------------------
// Audio proxy
// ---------------------------------------------------------------------------

function httpStatusFor(err) {
  switch (err?.code) {
    case "unauthenticated": return 401;
    case "permission-denied": return 403;
    case "not-found": return 404;
    case "invalid-argument": return 400;
    case "failed-precondition": return 412;
    case "resource-exhausted": return 429;
    default: return 500;
  }
}

/** Browser origins allowed to call recordingAudio: our hosting domains, APP_BASE_URL origins, local dev servers. */
function audioOrigins() {
  const { projectId, ownWebOrigins } = require("./lib/appUrls");
  const escaped = projectId().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [
    ...ownWebOrigins().filter((s) => /^https?:\/\//i.test(s)), // APP_ORIGIN, APP_BASE_URL, the hosting domains
    new RegExp(`^https://${escaped}--[a-z0-9-]+\\.web\\.app$`), // hosting preview channels
    "http://localhost:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5174",
  ];
}

const notFound = () => new HttpsError("not-found", "Recording not found.");

/** Mirrors firestore.rules lockedForAll / lockedForUsers (TenantLock markers kept by billing/lockMarkers.js). */
async function assertRecordingsUnlocked(profile, subAccount, accountId) {
  if (guard.isPlatformAdmin(profile)) return;
  const [all, users] = await Promise.all([
    db.collection("TenantLock").doc(`${accountId}__all`).get(),
    db.collection("TenantLock").doc(accountId).get(),
  ]);
  const agencyOwner = guard.isAgencyOwner(profile) && subAccount?.agency_id && profile?.agency_id === subAccount.agency_id;
  if (all.exists || (users.exists && !agencyOwner)) {
    throw new HttpsError("permission-denied", "This account is paused or locked, so its recordings can't be played right now.");
  }
}

/**
 * One audit entry per person, recording, day and kind (play / download): a marker doc (create() fails when it
 * already exists) dedupes replays and the browser's re-fetches. Never throws.
 */
async function auditPlayback({ caller, recording, recordingSid, subAccount, download }) {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const kind = download ? "dl" : "play";
  const key = `${kind}_${caller.uid}_${recordingSid}_${day}`;
  try {
    await db.collection(rec.MARKERS).doc(key).create({
      kind: `audio_${kind}`, uid: caller.uid, recording_sid: recordingSid, sub_account_id: recording.sub_account_id,
      created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 2 * DAY_MS),
    });
  } catch (err) {
    if (err?.code === 6 || /already exists/i.test(String(err?.message))) return;
    console.warn("[recordingAudio] playback marker failed:", err?.message);
  }
  await writeAudit({
    agencyId: subAccount?.agency_id || null,
    subAccountId: recording.sub_account_id,
    actor: { uid: caller.uid, email: caller.profile?.email || null },
    action: download ? "subaccount.recording_downloaded" : "subaccount.recording_played",
    targetType: "call_recording",
    targetId: recordingSid,
    summary: `${download ? "Downloaded" : "Played"} ${recording.kind === "voicemail" ? "voicemail" : "call recording"}${recording.contact_name ? ` with ${recording.contact_name}` : ""}`,
    metadata: { call_sid: recording.call_sid || null, kind: recording.kind || "call" },
  });
}

/**
 * Twilio media needs the account's credentials, so the browser can't fetch
 * it directly. The client calls this with its Firebase ID token in an
 * Authorization header (an <audio src> can't send one, so the app downloads
 * the bytes with fetch() and plays a blob). `?dl=1` answers as an attachment.
 */
const recordingAudio = onRequest({ cors: audioOrigins(), timeoutSeconds: 120, memory: "512MiB" }, async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.status(405).send("Method not allowed");
    return;
  }
  try {
    const match = /^Bearer (.+)$/i.exec(req.get("Authorization") || "");
    if (!match) throw new HttpsError("unauthenticated", "Sign in to play recordings.");
    let decoded;
    try {
      decoded = await admin.auth().verifyIdToken(match[1]);
    } catch (e) {
      throw new HttpsError("unauthenticated", "Your session has expired. Refresh the page and try again.");
    }
    await enforceRateLimit("recording_audio", `user_${decoded.uid}`, 60);

    const recordingSid = String(req.query.recording || "");
    if (!RECORDING_SID_RE.test(recordingSid)) throw new HttpsError("invalid-argument", "Invalid recording id.");

    const fakeRequest = { auth: { uid: decoded.uid } };
    const caller = await guard.requireActiveUser(fakeRequest);

    const snap = await db.collection(rec.COLLECTION).doc(recordingSid).get();
    if (!snap.exists) throw notFound();
    const recording = snap.data();
    const accountId = recording.sub_account_id;
    // Someone with no access to the recording's sub-account gets the same answer as for an unknown id.
    try {
      await guard.requireAccountAccess(fakeRequest, accountId);
    } catch (err) {
      if (err?.code === "permission-denied" || err?.code === "not-found" || err?.code === "invalid-argument") throw notFound();
      throw err;
    }
    const subAccount = await guard.loadSubAccount(accountId);
    await assertRecordingsUnlocked(caller.profile, subAccount, accountId);
    if (!rec.canAccessRecordings({ ...caller.profile, uid: caller.uid }, accountId, subAccount)) {
      throw new HttpsError("permission-denied", "You do not have permission to access call recordings.");
    }
    await require("./billing/hooks").checkModule(accountId, "recordings", "Call recordings");

    const { cred } = await rec.makeCredResolver(accountId).cred(recording);
    if (!cred?.account_sid || (!cred.auth_token && !(cred.api_key_sid && cred.api_secret))) {
      throw new HttpsError("failed-precondition", "Twilio is not configured for this account.");
    }
    const basicUser = cred.auth_token ? cred.account_sid.trim() : cred.api_key_sid.trim();
    const basicPass = cred.auth_token ? cred.auth_token.trim() : cred.api_secret.trim();
    const url = `https://api.twilio.com/2010-04-01/Accounts/${cred.account_sid.trim()}/Recordings/${recordingSid}.mp3`;
    const download = req.query.dl === "1" || req.query.dl === "true";

    const [upstream] = await Promise.all([
      fetch(url, {
        method: "GET",
        headers: { Authorization: "Basic " + Buffer.from(`${basicUser}:${basicPass}`).toString("base64") },
        redirect: "follow",
      }),
      req.method === "GET" ? auditPlayback({ caller, recording, recordingSid, subAccount, download }) : null,
    ]);
    if (upstream.status === 404) {
      throw new HttpsError("not-found", "This recording is no longer available from Twilio.");
    }
    if (!upstream.ok || !upstream.body) {
      console.error(`[recordingAudio] Twilio returned ${upstream.status} for ${recordingSid}`);
      res.status(502).send("Could not fetch the recording from Twilio.");
      return;
    }

    res.status(200);
    res.set("Content-Type", upstream.headers.get("content-type") || "audio/mpeg");
    res.set("Cache-Control", "private, no-store");
    res.set("X-Content-Type-Options", "nosniff");
    if (download) res.set("Content-Disposition", `attachment; filename="${rec.downloadFileName(recording)}"`);
    const length = upstream.headers.get("content-length");
    if (length) res.set("Content-Length", length);
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = Readable.fromWeb(upstream.body);
    stream.on("error", (err) => {
      console.error("[recordingAudio] stream error:", err.message);
      res.destroy(err);
    });
    stream.pipe(res);
  } catch (err) {
    const status = httpStatusFor(err);
    if (status === 500) console.error("[recordingAudio] error:", err);
    if (!res.headersSent) {
      res.status(status).json({ error: status === 500 ? "Could not load the recording." : err.message });
    }
  }
});

// ---------------------------------------------------------------------------
// Settings (sub-account admins)
// ---------------------------------------------------------------------------

/**
 * saveRecordingSettings({ accountId, settings: { mode, notice, noticeText, retentionDays } })
 * The only way to change the recording policy: firestore.rules refuse browser writes to settings.call_recording_*.
 */
const saveRecordingSettings = onCall(async (request) => {
  if (guard.isAgencyDefaultKey(request.data?.accountId)) {
    throw new HttpsError("invalid-argument", "Recording settings belong to a sub-account.");
  }
  const caller = await guard.requireSubAccountAdmin(request, request.data?.accountId);
  const accountId = caller.accountId;
  const next = rec.validateRecordingSettingsInput(request.data?.settings);
  await enforceRateLimit("recording_settings", accountId, 20);

  const ref = db.collection("SubAccount").doc(accountId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Sub-account not found.");
  const before = rec.rawRecordingSettings(snap.data().settings);
  const changed = Object.keys(next).filter((k) => before[k] !== next[k]);
  await ref.update({ ...rec.recordingSettingsPatch(next), updated_at: new Date().toISOString() });

  if (changed.length) {
    await writeAudit({
      agencyId: snap.data().agency_id || caller.subAccount?.agency_id || null,
      subAccountId: accountId,
      actor: caller,
      action: "subaccount.recording_settings_changed",
      targetType: "sub_account",
      targetId: accountId,
      summary: `Changed call recording settings (${changed.join(", ")})`,
      metadata: { before, after: next, changed },
    });
  }
  return {
    success: true,
    changed,
    settings: rec.normalizeRecordingSettings({
      call_recording_mode: next.mode,
      call_recording_notice: next.notice,
      call_recording_notice_text: next.noticeText,
      call_recording_retention_days: next.retentionDays,
    }),
  };
});

// ---------------------------------------------------------------------------
// Delete (sub-account admins)
// ---------------------------------------------------------------------------

const deleteCallRecording = onCall(async (request) => {
  // Scoped: platform admin, the agency owner of this sub-account's agency, its owner, or an admin OF THIS sub-account.
  const caller = await guard.requireSubAccountAdmin(request, request.data?.accountId);
  const accountId = caller.accountId;

  const raw = request.data?.recordingSids ?? request.data?.recordingSid;
  const sids = Array.from(new Set(Array.isArray(raw) ? raw : [raw])).filter(Boolean);
  if (sids.length === 0) throw new HttpsError("invalid-argument", "recordingSid is required.");
  if (sids.length > MAX_BULK_DELETE) {
    throw new HttpsError("invalid-argument", `You can delete up to ${MAX_BULK_DELETE} recordings at a time.`);
  }
  if (!sids.every((s) => typeof s === "string" && RECORDING_SID_RE.test(s))) {
    throw new HttpsError("invalid-argument", "One or more recording ids are invalid.");
  }

  await enforceRateLimit("recording_delete", accountId, 30);

  const all = await db.getAll(...sids.map((sid) => db.collection(rec.COLLECTION).doc(sid)));
  const snaps = all.filter((s) => s.exists); // already deleted - nothing to do
  if (snaps.some((s) => s.data().sub_account_id !== accountId)) {
    throw new HttpsError("permission-denied", "That recording does not belong to this account.");
  }
  if (snaps.length === 0) return { success: true, deleted: 0, failed: [] };
  if (snaps.every((s) => s.data().legal_hold === true)) {
    throw new HttpsError(
      "failed-precondition",
      snaps.length === 1 ? rec.LEGAL_HOLD_MESSAGE : "These recordings are on legal hold, so they can't be deleted until the hold is removed."
    );
  }

  const result = await rec.removeRecordings(snaps, { resolver: rec.makeCredResolver(accountId) });
  await writeAudit({
    agencyId: caller.subAccount?.agency_id || null,
    subAccountId: accountId,
    actor: caller,
    action: "subaccount.recording_deleted",
    targetType: "call_recording",
    targetId: result.deletedSids.length === 1 ? result.deletedSids[0] : null,
    summary: `Deleted ${result.deleted} call recording${result.deleted === 1 ? "" : "s"}${result.failed.length ? ` (${result.failed.length} not deleted)` : ""}`,
    metadata: {
      deleted_sids: result.deletedSids,
      failed_sids: result.failed.map((f) => f.recordingSid),
      held_sids: result.held,
      unverified_sids: result.unverified,
    },
  });
  return { success: result.failed.length === 0, ...result };
});

// ---------------------------------------------------------------------------
// Legal hold (sub-account admins)
// ---------------------------------------------------------------------------

const LEGAL_HOLD_REASON_MAX = 500;

/**
 * setRecordingLegalHold({ accountId, recordingSid, hold: true | false, reason? })
 * A recording on legal hold is never deleted: not by an admin, not by the retention sweep, not when the sub-account
 * is purged. While one is on hold the sub-account (and its agency) cannot be scheduled for deletion, and a hold
 * cannot be placed in a sub-account that is already waiting to be deleted: the deletion has to be undone first, so
 * the recording stays reachable.
 */
const setRecordingLegalHold = onCall(async (request) => {
  if (guard.isAgencyDefaultKey(request.data?.accountId)) {
    throw new HttpsError("invalid-argument", "A recording belongs to a sub-account.");
  }
  const caller = await guard.requireSubAccountAdmin(request, request.data?.accountId);
  const accountId = caller.accountId;
  const sid = request.data?.recordingSid;
  if (typeof sid !== "string" || !RECORDING_SID_RE.test(sid)) throw new HttpsError("invalid-argument", "recordingSid is invalid.");
  const hold = request.data?.hold;
  if (typeof hold !== "boolean") throw new HttpsError("invalid-argument", "hold must be true or false.");
  const rawReason = request.data?.reason;
  if (rawReason !== undefined && rawReason !== null && typeof rawReason !== "string") {
    throw new HttpsError("invalid-argument", "reason must be text.");
  }
  const reason = String(rawReason || "").trim().slice(0, LEGAL_HOLD_REASON_MAX);

  await enforceRateLimit("recording_legal_hold", accountId, 30);

  const ref = db.collection(rec.COLLECTION).doc(sid);
  const subRef = db.collection("SubAccount").doc(accountId);
  const now = new Date().toISOString();
  const email = caller.token?.email || caller.profile?.email || null;
  // One transaction with the deletion side (billing/lifecycle.js scheduleSubAccountDeletion, dataRights/deletion.js
  // requestAgencyDeletion): it re-reads the workspace and the agency's deletion request, and placing a hold also writes
  // the SubAccount doc (legal_hold_changed_at), which those transactions read. Whichever commits second sees the
  // other, so a hold and a scheduled deletion can never both go through.
  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    // The same answer for a recording that does not exist and one that belongs to another sub-account.
    if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Recording not found.");
    const before = snap.data();
    const wasHeld = before.legal_hold === true;
    const placing = hold && !wasHeld;
    if (placing) {
      const subSnap = await tx.get(subRef);
      const sub = subSnap.exists ? subSnap.data() : {};
      let pendingDeletion = !subSnap.exists || sub.lifecycle_status === "pending_deletion";
      if (!pendingDeletion && sub.agency_id) {
        const reqSnap = await tx.get(db.collection("AccountDeletionRequest").doc(`agency_${sub.agency_id}`));
        pendingDeletion = reqSnap.exists && reqSnap.data().status === "pending";
      }
      if (pendingDeletion) {
        throw new HttpsError(
          "failed-precondition",
          "This account is scheduled for deletion. Undo the deletion first, then place the hold: a recording on legal hold has to stay reachable."
        );
      }
    }
    if (wasHeld === hold) return { changed: false, before };
    const patch = hold
      ? { legal_hold: true, legal_hold_reason: reason || null, legal_hold_set_at: now, legal_hold_set_by: caller.uid, legal_hold_set_by_email: email }
      : { legal_hold: false, legal_hold_reason: null, legal_hold_released_at: now, legal_hold_released_by: caller.uid, legal_hold_released_by_email: email };
    tx.update(ref, patch);
    if (placing) tx.update(subRef, { legal_hold_changed_at: now });
    return { changed: true, before, patch };
  });
  const { before, patch } = outcome;
  if (!outcome.changed) return { success: true, changed: false, legal_hold: hold, legal_hold_reason: before.legal_hold_reason || null };

  await writeAudit({
    agencyId: caller.subAccount?.agency_id || null,
    subAccountId: accountId,
    actor: caller,
    action: hold ? "subaccount.recording_legal_hold_set" : "subaccount.recording_legal_hold_released",
    targetType: "call_recording",
    targetId: sid,
    summary: hold
      ? `Put a call recording on legal hold${reason ? `: ${reason}` : ""}`
      : `Released the legal hold on a call recording${reason ? `: ${reason}` : ""}`,
    metadata: { reason: reason || null, previous_reason: before.legal_hold_reason || null, call_sid: before.call_sid || null },
  });
  return { success: true, changed: true, ...patch };
});

// ---------------------------------------------------------------------------
// Stuck recordings + retention
// ---------------------------------------------------------------------------

/**
 * Recordings whose final status callback never arrived would spin "in progress" forever. After 24 hours ask Twilio
 * what happened (completed -> keep with its duration; gone -> "absent"); if Twilio can't be asked, mark "failed"
 * (immediately when the account has no usable credentials, otherwise after 72 hours of trying).
 */
async function reconcileStuckRecordings({ now = Date.now(), limit = 200, timeLeft = () => true } = {}) {
  const cutoff = new Date(now - DAY_MS).toISOString();
  const snap = await db
    .collection(rec.COLLECTION)
    .where("status", "in", rec.PENDING_STATUSES)
    .where("updated_date", "<", cutoff)
    .limit(limit)
    .get();
  const resolvers = new Map();
  const out = { checked: 0, completed: 0, absent: 0, failed: 0, retry_later: 0 };
  for (const d of snap.docs) {
    if (!timeLeft()) break;
    const x = d.data() || {};
    out.checked += 1;
    let status = null;
    let duration;
    try {
      if (!resolvers.has(x.sub_account_id)) resolvers.set(x.sub_account_id, rec.makeCredResolver(x.sub_account_id));
      const { client } = await resolvers.get(x.sub_account_id).client(x);
      const r = await client.recordings(d.id).fetch();
      if (r?.status === "completed") {
        status = "completed";
        duration = Number(r.duration);
      } else if (r?.status === "absent") status = "absent";
      else status = "failed"; // failed, or still "in progress" a day later
    } catch (err) {
      if (rec.isTwilioNotFound(err)) status = "absent";
      else if (err?.code === "failed-precondition") status = "failed";
      else if (Date.parse(x.updated_date || "") < now - 3 * DAY_MS) status = "failed";
      else {
        out.retry_later += 1;
        continue;
      }
    }
    const patch = { status, stuck_resolved_at: new Date(now).toISOString(), updated_date: new Date(now).toISOString() };
    if (Number.isFinite(duration) && duration >= 0) patch.duration_seconds = duration;
    await d.ref.set(patch, { merge: true });
    if (status === "completed" && x.call_sid && (await rec.callActivityBelongsTo(x.call_sid, x.sub_account_id))) {
      await rec.markActivityRecording(x.call_sid, true, d.id);
    }
    out[status] += 1;
  }
  return out;
}

const SWEEP_STATE_ID = "sweep_retention";
const SWEEP_PAGE = 100;

/** One sub-account's expired recordings, oldest first, resuming at `position`. */
async function sweepAccount(account, { now, position, timeLeft, perAccountScan }) {
  const { FieldPath } = require("firebase-admin/firestore");
  const days = rec.sanitizeRetentionDays(account.data().settings?.call_recording_retention_days);
  const cutoff = new Date(now - days * DAY_MS).toISOString();
  const base = db
    .collection(rec.COLLECTION)
    .where("sub_account_id", "==", account.id)
    .where("created_date", "<", cutoff)
    .orderBy("created_date")
    .orderBy(FieldPath.documentId());
  const resolver = rec.makeCredResolver(account.id);
  const out = { days, scanned: 0, deleted: 0, failed: 0, held: 0, active: 0, deletedSids: [], position: position || null };
  while (out.scanned < perAccountScan) {
    if (!timeLeft()) return out; // resume here next run
    let q = base.limit(SWEEP_PAGE);
    if (out.position) q = q.startAfter(out.position.created_date, out.position.id);
    const page = await q.get();
    if (page.empty) {
      out.position = null;
      return out;
    }
    out.scanned += page.docs.length;
    const eligible = [];
    for (const d of page.docs) {
      const x = d.data() || {};
      // never touch a recording that is still being written, or one on legal hold
      if (rec.PENDING_STATUSES.includes(x.status)) out.active += 1;
      else if (x.legal_hold === true) out.held += 1;
      else eligible.push(d);
    }
    if (eligible.length) {
      const r = await rec.removeRecordings(eligible, { resolver });
      out.deleted += r.deleted;
      out.failed += r.failed.length;
      out.deletedSids.push(...r.deletedSids);
    }
    const last = page.docs[page.docs.length - 1];
    out.position = { created_date: last.data().created_date, id: last.id };
    if (page.docs.length < SWEEP_PAGE) {
      out.position = null; // reached the end
      return out;
    }
  }
  return out;
}

/**
 * Deletes recordings older than each sub-account's retention period. Sub-accounts that haven't set one (the
 * default) are never touched. Works within a time budget: each run starts where the previous one stopped (a
 * cursor in CallRecordingMarker/sweep_retention), so a sub-account with a huge backlog can't starve the others,
 * and recordings it must skip (in progress, legal hold, failed deletes) never block the ones behind them.
 */
async function runRetentionSweep({ now = Date.now(), budgetMs = 480000, perAccountScan = 1000, clock = Date.now } = {}) {
  const started = clock();
  const timeLeft = () => clock() - started < budgetMs;
  const summary = { accounts: 0, deleted: 0, failed: 0, held: 0, active: 0, complete: true, stuck: null };

  try {
    summary.stuck = await reconcileStuckRecordings({ now, timeLeft });
  } catch (err) {
    console.error("[retention] stuck-recording check failed:", err.message);
  }

  const accountsSnap = await db.collection("SubAccount").where("settings.call_recording_retention_days", ">", 0).get();
  const accounts = accountsSnap.docs
    .filter((a) => rec.sanitizeRetentionDays(a.data().settings?.call_recording_retention_days) > 0)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const stateRef = db.collection(rec.MARKERS).doc(SWEEP_STATE_ID);
  const stateSnap = await stateRef.get();
  const state = stateSnap.exists ? stateSnap.data() || {} : {};
  const positions = { ...(state.positions || {}) };
  let startIdx = state.next_account_id ? accounts.findIndex((a) => a.id >= state.next_account_id) : 0;
  if (startIdx < 0) startIdx = 0;
  const order = [...accounts.slice(startIdx), ...accounts.slice(0, startIdx)];

  let nextAccountId = null;
  for (const account of order) {
    if (!timeLeft()) {
      nextAccountId = account.id;
      summary.complete = false;
      break;
    }
    summary.accounts += 1;
    try {
      const r = await sweepAccount(account, { now, position: positions[account.id], timeLeft, perAccountScan });
      if (r.position) positions[account.id] = r.position;
      else delete positions[account.id];
      summary.deleted += r.deleted;
      summary.failed += r.failed;
      summary.held += r.held;
      summary.active += r.active;
      if (r.deleted || r.failed) {
        await writeAudit({
          agencyId: account.data().agency_id || null,
          subAccountId: account.id,
          actor: null,
          action: "subaccount.recordings_retention_purged",
          targetType: "sub_account",
          targetId: account.id,
          summary: `Retention: deleted ${r.deleted} recording${r.deleted === 1 ? "" : "s"} older than ${r.days} days${r.failed ? ` (${r.failed} could not be deleted)` : ""}`,
          metadata: { retention_days: r.days, deleted: r.deleted, failed: r.failed, held: r.held, in_progress: r.active, deleted_sids: r.deletedSids.slice(0, 20) },
        });
      }
      if (r.position && !timeLeft()) {
        nextAccountId = account.id; // out of time inside this account: it goes first next run
        summary.complete = false;
        break;
      }
    } catch (err) {
      console.error(`[retention] Skipped ${account.id}:`, err.message);
      summary.failed += 1;
    }
  }

  const live = new Set(accounts.map((a) => a.id));
  for (const id of Object.keys(positions)) if (!live.has(id)) delete positions[id];
  await stateRef.set({ next_account_id: nextAccountId, positions, updated_at: new Date().toISOString() });
  console.log("[retention] sweep finished", JSON.stringify(summary));
  return summary;
}

const purgeExpiredRecordings = onSchedule(
  { schedule: "30 3 * * *", timeZone: "Etc/UTC", timeoutSeconds: 540, memory: "512MiB" },
  async () => {
    await runRetentionSweep();
  }
);

/** Voicemails are stored alongside call recordings so they share the page and player. */
async function saveVoicemailRecording({ accountId, callSid, recordingSid, durationSeconds, from, twilioAccountSid }) {
  if (!recordingSid || !RECORDING_SID_RE.test(recordingSid)) return null;
  return rec.upsertRecordingDoc(recordingSid, {
    accountId,
    callSid,
    kind: "voicemail",
    trigger: "voicemail",
    status: "completed",
    direction: "inbound",
    fromNumber: from || null,
    durationSeconds,
    channels: 1,
    twilioAccountSid: twilioAccountSid || null,
  });
}

module.exports = {
  recordingStatus,
  recordingNotice,
  recordingAudio,
  saveRecordingSettings,
  deleteCallRecording,
  setRecordingLegalHold,
  purgeExpiredRecordings,
  runRetentionSweep,
  reconcileStuckRecordings,
  saveVoicemailRecording,
  audioOrigins,
};
