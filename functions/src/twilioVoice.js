const { onCall, HttpsError } = require("firebase-functions/v2/https");
const twilio = require("twilio");
const { db } = require("./lib/admin");
const { requireAccountAccess, requireActiveUser, loadSubAccount, assertStaffCan } = require("./lib/guard");
const { getTwilioCredDoc } = require("./lib/credentialsStore");
const { enforceRateLimit } = require("./lib/rateLimit");
const recording = require("./lib/callRecording");

const { AccessToken } = twilio.jwt;
const { VoiceGrant } = AccessToken;

/**
 * Issues a short-lived Twilio Voice Access Token for the in-browser
 * dialer (Twilio Voice SDK / WebRTC). Requires an API Key SID (SK...),
 * API Secret, and outbound TwiML App SID (AP...).
 */
const getTwilioVoiceToken = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  // The identity is always the signed-in user: inbound calls ring each team member by uid, so a
  // client-chosen identity would let anyone receive (or place calls as) someone else.
  const identity = request.auth.uid;

  const callingPerm = caller.profile?.permissions?.calling; // legacy shape
  if (callingPerm && callingPerm.make_calls === false) {
    throw new HttpsError("permission-denied", "Calling is disabled for your user account. Contact your administrator.");
  }
  assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "conversations", "make_calls", "make or take calls", await loadSubAccount(accountId));
  await require("./billing/hooks").checkCanSend(accountId); // empty wallet / locked account: no calls

  const cred = await getTwilioCredDoc(accountId);
  if (!cred?.account_sid || !cred?.auth_token) {
    throw new HttpsError("failed-precondition", "No Twilio credentials found. Configure them in Settings.");
  }
  if (!cred.api_key_sid || !cred.api_secret || !cred.twiml_app_sid) {
    throw new HttpsError(
      "failed-precondition",
      "Browser calling requires a Twilio API Key SID (SK...), API Secret, and TwiML App SID (AP...). Configure them in Settings → Phone Integration."
    );
  }

  const apiKeySid = cred.api_key_sid.trim();
  const twimlAppSid = cred.twiml_app_sid.trim();
  if (!apiKeySid.startsWith("SK")) {
    throw new HttpsError("invalid-argument", "Twilio API Key SID must start with 'SK'.");
  }
  if (!twimlAppSid.startsWith("AP")) {
    throw new HttpsError("invalid-argument", "Twilio TwiML App SID must start with 'AP'.");
  }

  const token = new AccessToken(cred.account_sid.trim(), apiKeySid, cred.api_secret.trim(), {
    identity: String(identity),
    ttl: 3600,
  });
  token.addGrant(new VoiceGrant({ outgoingApplicationSid: twimlAppSid, incomingAllow: true }));

  return { token: token.toJwt() };
});

const RECORDING_ACTIONS = new Set([
  "startRecording",
  "pauseRecording",
  "resumeRecording",
  "stopRecording",
  "getRecordingState",
]);

/**
 * A caller may only record a call that belongs to their own account (or, when
 * sub-accounts share one Twilio account, another sub-account of the same
 * agency). Skipped while the call's Activity doesn't exist yet - Twilio
 * itself only lets these credentials touch their own calls.
 */
async function assertCallBelongsToAccount(callSid, accountId) {
  const snap = await db.collection("Activity").doc(`call_${callSid}`).get();
  if (!snap.exists) {
    throw new HttpsError("permission-denied", "That call does not belong to this account.");
  }
  const owner = snap.data().sub_account_id;
  if (!owner || owner === accountId) return;
  const [mine, theirs] = await Promise.all([loadSubAccount(accountId), loadSubAccount(owner)]);
  if (!mine || !theirs || (mine.agency_id || null) !== (theirs.agency_id || null)) {
    throw new HttpsError("permission-denied", "That call does not belong to this account.");
  }
}

/**
 * In-call control. The browser dialer calls a generic "invoke" callable
 * with an action name for anything that happens mid-call - hold, blind
 * transfer, hang-up. Each action modifies the live call via Twilio's
 * REST API by CallSid.
 */
const invoke = onCall(async (request) => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const action = request.data?.action;
  const callSid = request.data?.callSid;
  if (!action) throw new HttpsError("invalid-argument", "action is required.");
  if (!callSid) throw new HttpsError("invalid-argument", "callSid is required.");

  await enforceRateLimit("call_control", accountId, 120);

  let caller = null;
  if (RECORDING_ACTIONS.has(action)) {
    caller = await requireActiveUser(request);
    if (!recording.canControlRecording(caller.profile)) {
      throw new HttpsError("permission-denied", "Your account is not allowed to record calls.");
    }
    assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "conversations", "make_calls", "record calls", await loadSubAccount(accountId));
  }

  const cred = await getTwilioCredDoc(accountId);
  const hasAuthToken = Boolean(cred?.auth_token);
  const hasApiKey = Boolean(cred?.api_key_sid && cred?.api_secret);
  if (!cred?.account_sid || (!hasAuthToken && !hasApiKey)) {
    throw new HttpsError("failed-precondition", "Twilio is not configured for this account.");
  }
  const client = hasApiKey
    ? twilio(cred.api_key_sid.trim(), cred.api_secret.trim(), {
        accountSid: cred.account_sid.trim(),
        timeout: 15000,
      })
    : twilio(cred.account_sid.trim(), cred.auth_token.trim(), { timeout: 15000 });

  // Outbound calls are logged under the browser's own CallSid. An answered inbound call is logged under the
  // caller's (parent) leg, while the browser holds the child leg: check ownership through the parent then.
  try {
    await assertCallBelongsToAccount(callSid, accountId);
  } catch (err) {
    let parentSid = null;
    try { parentSid = (await client.calls(callSid).fetch())?.parentCallSid || null; } catch { /* unknown call */ }
    if (!parentSid) throw err;
    await assertCallBelongsToAccount(parentSid, accountId);
  }

  try {
    switch (action) {
      case "endCall": {
        await client.calls(callSid).update({ status: "completed" });
        return { data: { success: true } };
      }

      case "setCallHold": {
        const hold = Boolean(request.data?.hold);
        // Note: For direct browser-to-PSTN calls using <Dial>, hold is managed
        // cleanly client-side on the WebRTC media stream (muting mic & speaker
        // without severing the active carrier bridge, and playing the hold announcement).
        if (callSid) {
          try {
            await db.collection("Activity").doc(`call_${callSid}`).set(
              { is_on_hold: hold },
              { merge: true }
            );
          } catch (syncErr) {
            console.warn("Could not sync hold state to Activity record:", syncErr);
          }
        }
        return { data: { success: true, hold } };
      }

      case "blindTransfer":
      case "warmTransfer": {
        const target = request.data?.target;
        if (!target) throw new HttpsError("invalid-argument", "target is required for transfer.");
        if (!/^[+0-9()\-.\s]{7,20}$/.test(target)) {
          throw new HttpsError("invalid-argument", `"${target}" doesn't look like a valid transfer destination.`);
        }
        let cleanTarget = target.replace(/[^0-9+*#]/g, "");
        if (!cleanTarget.startsWith("+")) {
          cleanTarget = cleanTarget.length === 10 ? `+1${cleanTarget}` : `+${cleanTarget}`;
        }
        const currentCall = await client.calls(callSid).fetch().catch(() => null);
        let targetCallSid = callSid;

        // If this call has a parent or child, find the customer leg to redirect
        if (currentCall?.parentCallSid) {
          // If browser leg is child (inbound call), customer is the parent
          targetCallSid = currentCall.parentCallSid;
        } else {
          // Outbound call from browser: customer is child call
          const childCalls = await client.calls.list({ parentCallSid: callSid, status: "in-progress", limit: 5 }).catch(() => []);
          if (childCalls && childCalls.length > 0) {
            targetCallSid = childCalls[0].sid;
          }
        }

        let callerId = request.data?.callerId;
        if (!callerId || callerId.startsWith("client:")) {
          if (currentCall?.from && !currentCall.from.startsWith("client:")) {
            callerId = currentCall.from;
          } else if (currentCall?.to && !currentCall.to.startsWith("client:")) {
            callerId = currentCall.to;
          } else {
            callerId = undefined;
          }
        }
        const dialTwiml = callerId
          ? `<Response><Dial callerId="${callerId}">${cleanTarget}</Dial></Response>`
          : `<Response><Dial>${cleanTarget}</Dial></Response>`;

        await client.calls(targetCallSid).update({ twiml: dialTwiml });
        return { data: { success: true, target: cleanTarget } };
      }

      case "getCallStatus": {
        const call = await client.calls(callSid).fetch();
        return { data: { success: true, status: call.status, duration: call.duration } };
      }

      // ---- Call recording -------------------------------------------------
      // The recording is made by Twilio on the call itself, so it captures both
      // sides regardless of what the browser is doing. The webhook
      // (recordingStatus) writes the finished recording to Firestore.
      case "getRecordingState": {
        const st = await recording.getRecordingState(client, callSid);
        return { data: { success: true, ...st } };
      }

      case "startRecording": {
        const st = await recording.startCallRecording({
          client,
          accountId,
          callSid,
          uid: caller.uid,
          email: caller.profile?.email || null,
        });
        return { data: { success: true, ...st } };
      }

      case "pauseRecording":
      case "resumeRecording":
      case "stopRecording": {
        const verb = action.replace("Recording", "");
        const st = await recording.changeRecording(client, callSid, verb);
        return { data: { success: true, ...st } };
      }

      default:
        throw new HttpsError("invalid-argument", `Unknown action: ${action}`);
    }
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    return { data: { success: false, error: err.message || "Call control action failed." } };
  }
});

module.exports = { getTwilioVoiceToken, invoke };
