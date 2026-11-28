const { onCall, HttpsError } = require("firebase-functions/v2/https");
const twilio = require("twilio");
const { db } = require("./lib/admin");
const {
  requireAccountAccess, requireActiveUser, loadSubAccount, assertStaffCan,
  isPlatformAdmin, isAgencyOwner, isSubAccountAdmin, isSubAccountOwnerOf, isAdminOf,
} = require("./lib/guard");
const { getTwilioCredDoc } = require("./lib/credentialsStore");
const { enforceRateLimit } = require("./lib/rateLimit");
const { writeAudit } = require("./lib/audit");
const recording = require("./lib/callRecording");
const { isOwnNumber, isPickedNumber } = require("./lib/senderNumbers");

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

  const profile = { ...caller.profile, uid: caller.uid };
  const subAccount = await loadSubAccount(accountId);
  // Admins here first: a stale account-wide switch from an earlier staff role must not lock them out.
  const callingPerm = caller.profile?.permissions?.calling; // legacy shape
  if (!isAdminOf(profile, accountId, subAccount) && callingPerm && callingPerm.make_calls === false) {
    throw new HttpsError("permission-denied", "Calling is disabled for your user account. Contact your administrator.");
  }
  assertStaffCan(profile, accountId, "conversations", "make_calls", "make or take calls", subAccount);
  const cred = await getTwilioCredDoc(accountId);
  // Locked / paused account: no calls. The wallet matters only when the platform pays Twilio for calls (whoPays.js);
  // each call is checked again (with a time limit) in the voice webhook, since this token lives for an hour.
  await require("./billing/hooks").checkCanSend(accountId, { service: "call_outbound", account: require("./billing/whoPays").twilioAccountOf(cred) });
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

const notThisAccount = () => new HttpsError("permission-denied", "That call does not belong to this account.");

async function loadCallActivity(callSid) {
  const snap = await db.collection("Activity").doc(`call_${callSid}`).get();
  return snap.exists ? snap.data() : null;
}

/**
 * Is a call (its Activity) this account's? Recording actions (`strict`) need the Activity's own sub-account: a
 * recording is filed under accountId, so a sibling sub-account must never record (or stop) another one's call.
 * Hang-up / hold / transfer keep the older rule: when sub-accounts share one Twilio account, another sub-account
 * of the same agency is accepted.
 */
async function callOwnedBy(activity, accountId, strict) {
  if (!activity) return false;
  const owner = activity.sub_account_id;
  if (owner === accountId) return true;
  if (strict) return false;
  if (!owner) return true;
  const [mine, theirs] = await Promise.all([loadSubAccount(accountId), loadSubAccount(owner)]);
  return Boolean(mine && theirs && (mine.agency_id || null) === (theirs.agency_id || null));
}

/**
 * Outbound calls are logged under the browser's own CallSid. An answered inbound call is logged under the
 * caller's (parent) leg, while the browser holds the child leg: ownership is then checked through the parent.
 * Returns { activityCallSid, activity }.
 */
async function resolveCallOwnership(client, callSid, accountId, strict) {
  const own = await loadCallActivity(callSid);
  if (await callOwnedBy(own, accountId, strict)) return { activityCallSid: callSid, activity: own };
  let parentSid = null;
  try { parentSid = (await client.calls(callSid).fetch())?.parentCallSid || null; } catch { /* unknown call */ }
  if (!parentSid) throw notThisAccount();
  const parent = await loadCallActivity(parentSid);
  if (await callOwnedBy(parent, accountId, strict)) return { activityCallSid: parentSid, activity: parent };
  throw notThisAccount();
}

/** Platform admin, the agency owner of this sub-account's agency, its owner, or an admin of THIS sub-account. */
function isRecordingAdmin(caller, accountId, subAccount) {
  const p = caller?.profile;
  if (!p) return false;
  if (isPlatformAdmin(p)) return true;
  if (isAgencyOwner(p) && subAccount?.agency_id && p.agency_id === subAccount.agency_id) return true;
  if (isSubAccountOwnerOf(subAccount, caller.uid)) return true;
  return isSubAccountAdmin(p, accountId);
}

const AUDIT_ACTION = {
  startRecording: "subaccount.recording_started",
  pauseRecording: "subaccount.recording_paused",
  resumeRecording: "subaccount.recording_resumed",
  stopRecording: "subaccount.recording_stopped",
};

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
  let subAccount = null;
  const isRecordingAction = RECORDING_ACTIONS.has(action);
  if (isRecordingAction) {
    caller = await requireActiveUser(request);
    subAccount = await loadSubAccount(accountId);
    if (!recording.canControlRecording({ ...caller.profile, uid: caller.uid }, accountId, subAccount)) {
      throw new HttpsError("permission-denied", "Your account is not allowed to record calls.");
    }
    // Pause / resume (e.g. while a card number is read out) is open to everyone who may make calls here.
    assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "conversations", "make_calls", "record calls", subAccount);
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

  const owned = await resolveCallOwnership(client, callSid, accountId, isRecordingAction);
  // Recording legs, the call's own (Activity) leg first: on an answered inbound call that is the caller's leg,
  // where a <Dial record> auto-recording lives - so it is found, and a manual one links to the right call.
  const legs = Array.from(new Set([owned.activityCallSid, callSid]));

  const audit = (act, recordingSid, extra = {}) => writeAudit({
    agencyId: subAccount?.agency_id || null,
    subAccountId: accountId,
    actor: { uid: caller.uid, email: caller.profile?.email || null },
    action: AUDIT_ACTION[act],
    targetType: "call_recording",
    targetId: recordingSid || null,
    summary: `${act.replace("Recording", "")} call recording`,
    metadata: { call_sid: owned.activityCallSid, ...extra },
  });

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

        let callerId = typeof request.data?.callerId === "string" ? request.data.callerId.trim() : "";
        // A caller ID picked in the dialer must be one of this sub-account's own numbers (Settings > Phone System),
        // never another number of a Twilio account it shares with other sub-accounts.
        if (isPickedNumber(callerId) && !isOwnNumber(cred, callerId)) {
          throw new HttpsError("permission-denied", "That number is not assigned to this sub-account. Pick one of its numbers.");
        }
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
        const st = await recording.getRecordingState(client, legs);
        return { data: { success: true, state: st.state, recordingSid: st.recordingSid, hasAny: st.hasAny } };
      }

      case "startRecording": {
        // Consent: when this sub-account records calls (mode not "off") with the announcement on, only calls that
        // heard it at call set-up (voiceInbound / voiceOutbound stamp recording_notice on the call's Activity) may be
        // recorded. With recording "off" nothing is announced, and a manual recording is allowed (recording_notice
        // false on the recording; the dialer reminds the agent to tell the other person).
        const settings = await recording.loadRecordingSettings(accountId);
        const heardNotice = owned.activity?.recording_notice === true;
        if (recording.shouldAnnounce(settings) && !heardNotice) {
          throw new HttpsError(
            "failed-precondition",
            "This call can't be recorded: it started without the recording announcement your account requires. Calls placed or received from now on can be recorded."
          );
        }
        const email = caller.profile?.email || null;
        if (!owned.activity?.agent_uid) {
          // Inbound calls don't know who answered until that person acts on the call.
          await db.collection("Activity").doc(`call_${owned.activityCallSid}`)
            .update({ agent_uid: caller.uid, agent_email: email })
            .catch((e) => console.warn("Could not stamp the call's agent:", e.message));
        }
        const st = await recording.startCallRecording({
          client,
          accountId,
          callSid,
          legs,
          uid: caller.uid,
          email,
          twilioAccountSid: cred.account_sid.trim(),
          recordingNotice: heardNotice,
        });
        if (!st.alreadyRecording) await audit(action, st.recordingSid);
        return { data: { success: true, ...st } };
      }

      case "pauseRecording":
      case "resumeRecording":
      case "stopRecording": {
        const verb = action.replace("Recording", "");
        const st = await recording.changeRecording(client, legs, verb, {
          accountId,
          uid: caller.uid,
          // Stopping a recording the sub-account's policy started is an admin decision.
          canStopAuto: isRecordingAdmin(caller, accountId, subAccount),
          twilioAccountSid: cred.account_sid.trim(),
        });
        if (!st.unchanged) await audit(action, st.recordingSid, { trigger: st.trigger || null });
        return { data: { success: true, state: st.state, recordingSid: st.recordingSid, hasAny: st.hasAny } };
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
