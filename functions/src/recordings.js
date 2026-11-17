/**
 * Call recording - Cloud Functions.
 *
 *   recordingStatus        Twilio webhook: keeps CallRecording docs in sync
 *                          (manual, auto-record and Dial-verb recordings).
 *   recordingNotice        Twilio "whisper" TwiML: tells the person we called
 *                          that the call may be recorded.
 *   recordingAudio         GET, Bearer <Firebase ID token>: streams the audio
 *                          from Twilio to an authorised user. The Twilio
 *                          credentials never reach the browser.
 *   deleteCallRecording    callable (admins): removes audio + record.
 *   purgeExpiredRecordings daily retention sweep (only for sub-accounts that
 *                          set a retention period).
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
const { isValidTwilioRequest } = require("./lib/twilioSignature");
const { enforceRateLimit } = require("./lib/rateLimit");
const rec = require("./lib/callRecording");

const RECORDING_SID_RE = /^RE[0-9a-fA-F]{32}$/;
const MAX_BULK_DELETE = 100;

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
  if (!cred || !sidMatches || !isValidTwilioRequest(req, cred.auth_token)) {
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

  try {
    const status = body.RecordingStatus || "completed";
    const existing = await db.collection(rec.COLLECTION).doc(recordingSid).get();
    // "absent" = nothing was captured (e.g. call never connected). Don't create clutter.
    if (status === "absent" && !existing.exists) {
      res.status(200).send("ok");
      return;
    }
    const trigger =
      req.query.trigger || (body.RecordingSource === "StartCallRecordingAPI" ? "manual" : "auto");
    await rec.upsertRecordingDoc(recordingSid, {
      accountId: accountId || cred.sub_account_id,
      callSid: body.CallSid,
      status,
      trigger,
      source: body.RecordingSource,
      channels: body.RecordingChannels ? Number(body.RecordingChannels) : undefined,
      durationSeconds: body.RecordingDuration !== undefined ? Number(body.RecordingDuration) : undefined,
      startedAt: body.RecordingStartTime,
      fromNumber: body.From,
      toNumber: body.To,
    });
    if (status === "completed" && Number(body.RecordingDuration) > 0) {
      await require("./billing/hooks").recordCallRecording(accountId || cred.sub_account_id, { recordingSid, seconds: Number(body.RecordingDuration) });
    }
    res.status(200).send("ok");
  } catch (err) {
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
    default: return 500;
  }
}

/**
 * Twilio media needs the account's credentials, so the browser can't fetch
 * it directly. The client calls this with its Firebase ID token in an
 * Authorization header (an <audio src> can't send one, so the app downloads
 * the bytes with fetch() and plays a blob).
 */
const recordingAudio = onRequest({ cors: true, timeoutSeconds: 120, memory: "512MiB" }, async (req, res) => {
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

    const recordingSid = String(req.query.recording || "");
    if (!RECORDING_SID_RE.test(recordingSid)) throw new HttpsError("invalid-argument", "Invalid recording id.");

    const snap = await db.collection(rec.COLLECTION).doc(recordingSid).get();
    if (!snap.exists) throw new HttpsError("not-found", "Recording not found.");
    const recording = snap.data();

    const fakeRequest = { auth: { uid: decoded.uid } };
    const caller = await guard.requireActiveUser(fakeRequest);
    await guard.requireAccountAccess(fakeRequest, recording.sub_account_id);
    if (!rec.canAccessRecordings(caller.profile, recording.sub_account_id)) {
      throw new HttpsError("permission-denied", "You do not have permission to access call recordings.");
    }

    const cred = await getTwilioCredDoc(recording.sub_account_id);
    if (!cred?.account_sid || (!cred.auth_token && !(cred.api_key_sid && cred.api_secret))) {
      throw new HttpsError("failed-precondition", "Twilio is not configured for this account.");
    }
    const basicUser = cred.auth_token ? cred.account_sid.trim() : cred.api_key_sid.trim();
    const basicPass = cred.auth_token ? cred.auth_token.trim() : cred.api_secret.trim();
    const url = `https://api.twilio.com/2010-04-01/Accounts/${cred.account_sid.trim()}/Recordings/${recordingSid}.mp3`;

    const upstream = await fetch(url, {
      method: "GET",
      headers: { Authorization: "Basic " + Buffer.from(`${basicUser}:${basicPass}`).toString("base64") },
      redirect: "follow",
    });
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
// Delete (admins only)
// ---------------------------------------------------------------------------

const deleteCallRecording = onCall(async (request) => {
  const caller = await guard.requireActiveUser(request);
  const accountId = await guard.requireAccountAccess(request, request.data?.accountId);
  if (!rec.canDeleteRecordings(caller.profile)) {
    throw new HttpsError("permission-denied", "Only admins can delete call recordings.");
  }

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

  const snaps = [];
  for (const sid of sids) {
    const snap = await db.collection(rec.COLLECTION).doc(sid).get();
    if (!snap.exists) continue; // already deleted - nothing to do
    if (snap.data().sub_account_id !== accountId) {
      throw new HttpsError("permission-denied", "That recording does not belong to this account.");
    }
    snaps.push(snap);
  }
  if (snaps.length === 0) return { success: true, deleted: 0, failed: [] };

  const client = rec.twilioClientFromCred(await getTwilioCredDoc(accountId));
  const result = await rec.removeRecordings(client, snaps);
  return { success: result.failed.length === 0, ...result };
});

// ---------------------------------------------------------------------------
// Retention
// ---------------------------------------------------------------------------

/**
 * Deletes recordings older than each sub-account's retention period.
 * Sub-accounts that haven't set one (the default) are never touched.
 */
async function runRetentionSweep({ now = Date.now(), perAccountLimit = 200 } = {}) {
  const accounts = await db.collection("SubAccount").where("settings.call_recording_retention_days", ">", 0).get();
  const summary = { accounts: 0, deleted: 0, failed: 0 };
  for (const account of accounts.docs) {
    const days = rec.sanitizeRetentionDays(account.data().settings?.call_recording_retention_days);
    if (!days) continue;
    summary.accounts += 1;
    try {
      const cutoff = new Date(now - days * 86400000).toISOString();
      const expired = await db
        .collection(rec.COLLECTION)
        .where("sub_account_id", "==", account.id)
        .where("created_date", "<", cutoff)
        .limit(perAccountLimit)
        .get();
      // never touch a recording that is still being written
      const eligible = expired.docs.filter((d) => !["in-progress", "paused", "processing"].includes(d.data().status));
      if (eligible.length === 0) continue;
      const client = rec.twilioClientFromCred(await getTwilioCredDoc(account.id));
      const { deleted, failed } = await rec.removeRecordings(client, eligible);
      summary.deleted += deleted;
      summary.failed += failed.length;
    } catch (err) {
      console.error(`[retention] Skipped ${account.id}:`, err.message);
      summary.failed += 1;
    }
  }
  console.log("[retention] sweep finished", summary);
  return summary;
}

const purgeExpiredRecordings = onSchedule(
  { schedule: "30 3 * * *", timeZone: "Etc/UTC", timeoutSeconds: 540, memory: "512MiB" },
  async () => {
    await runRetentionSweep();
  }
);

/** Voicemails are stored alongside call recordings so they share the page and player. */
async function saveVoicemailRecording({ accountId, callSid, recordingSid, durationSeconds, from }) {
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
  });
}

module.exports = {
  recordingStatus,
  recordingNotice,
  recordingAudio,
  deleteCallRecording,
  purgeExpiredRecordings,
  runRetentionSweep,
  saveVoicemailRecording,
};
