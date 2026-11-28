const { onRequest } = require("firebase-functions/v2/https");
const twilio = require("twilio");
const { db } = require("./lib/admin");
const { isValidTwilioRequest } = require("./lib/twilioSignature");
const { directFunctionUrl } = require("./lib/functionUrl");
const { getTwilioCredDoc, getTwilioCredDocByAccountSid, getTwilioCredDocForInbound } = require("./lib/credentialsStore");
const {
  getPhoneSearchCandidates, staffCan, requireAccountAccess, hasAcceptedRole, isPlatformAdmin, isAgencyOwner, isSuspendedInSubAccount,
  loadSubAccount,
} = require("./lib/guard");
const {
  loadRecordingSettings, shouldAutoRecord, shouldAnnounce, recordingStatusCallbackUrl, callActivityBelongsTo, RECORDING_SID_RE,
} = require("./lib/callRecording");
const { saveVoicemailRecording } = require("./recordings");
const { twilioAccountOf } = require("./billing/whoPays");
const { isOwnNumber, defaultSender, isPickedNumber } = require("./lib/senderNumbers");

const VoiceResponse = twilio.twiml.VoiceResponse;

// Maps hosting rewrite paths to Cloud Function names. Firebase Hosting
// rewrites strip the POST body when proxying to v2 functions, so Twilio
// callbacks MUST hit the Cloud Function URL directly.
const WEBHOOK_FUNCTION_MAP = {
  "/webhooks/outbound-call-status": "outboundCallStatus",
  "/webhooks/voicemail-greeting": "voicemailGreeting",
  "/webhooks/voicemail-recorded": "voicemailRecorded",
  "/webhooks/voice-inbound": "voiceInbound",
  "/webhooks/voice-outbound": "voiceOutbound",
  "/webhooks/recording-notice": "recordingNotice",
};

/**
 * Builds a direct Cloud Functions URL for a Twilio callback.
 * When the request arrived through hosting, x-forwarded-host is the
 * hosting domain; we swap it out for the direct function URL.
 */
function getCallbackUrl(req, webhookPath, queryParams) {
  const project = process.env.GCLOUD_PROJECT;
  const funcName = WEBHOOK_FUNCTION_MAP[webhookPath];
  // The target function's own region (functionRegions.json), not the region this webhook runs in.
  if (project && funcName) return directFunctionUrl(funcName, queryParams);
  // Fallback: use the request host (works if hosting rewrites are fixed in future)
  const host = req.get("x-forwarded-host") || req.get("host");
  const base = `https://${host}${webhookPath}`;
  return queryParams ? `${base}?${queryParams}` : base;
}

async function findContactByPhone(accountId, phoneDigits) {
  if (!accountId || !phoneDigits) return null;
  const candidates = getPhoneSearchCandidates(phoneDigits);
  if (candidates.length === 0) return null;
  const snap = await db.collection("Contact")
    .where("sub_account_id", "==", accountId)
    .where("phone", "in", candidates.slice(0, 30))
    .limit(1)
    .get();
  if (snap.empty) return null;
  const match = snap.docs[0];
  const data = match.data();
  return { id: match.id, name: `${data.first_name || ""} ${data.last_name || ""}`.trim() || data.name || null };
}

/**
 * The browser's Twilio identity (getTwilioVoiceToken sets it to the signed-in user's uid), which Twilio sends as
 * Caller / From = "client:<uid>" on a call placed from the dialer. Null for anything else.
 */
function dialerIdentity(body) {
  for (const v of [body.Caller, body.From]) {
    const m = typeof v === "string" ? /^client:([A-Za-z0-9_-]{1,128})$/.exec(v.trim()) : null;
    if (m) return m[1];
  }
  return null;
}

/**
 * The browser dialer passes the sub-account it is dialling from as an `accountId` parameter. Prefer it over the
 * Account-SID lookup (which can't tell sub-accounts apart when they share one Twilio account or an agency
 * default) - but only when that sub-account really uses the same Twilio account that placed this call AND the
 * person placing it (client:<uid>) has access to it: the parameter itself comes from the browser.
 * Returns { accountId, agent: { uid, email } | null, blocked: why the dialer may not call | null }.
 */
async function resolveOutboundAccountId(cred, body) {
  const fallback = cred.sub_account_id;
  const uid = dialerIdentity(body);
  let agent = null;
  let profileData = null;
  let profileRead = false;
  if (uid) {
    try {
      const profile = await db.collection("Users").doc(uid).get();
      profileData = profile.exists ? profile.data() : null;
      profileRead = true;
      agent = { uid, email: profileData?.email || null };
    } catch (err) {
      // A Firestore hiccup must not drop a valid call: only a profile we could read can refuse it.
      console.warn(`[voiceOutbound] Could not read the profile of ${uid}, not checking whether they may call:`, err.message);
      agent = { uid, email: null };
    }
  }
  const resolve = async () => {
    const requested = typeof body.accountId === "string" ? body.accountId.trim() : "";
    if (!requested || requested === fallback) return fallback;
    if (!uid) {
      console.warn(`[voiceOutbound] Ignoring accountId=${requested}: the call has no dialer identity to verify it against.`);
      return fallback;
    }
    try {
      const requestedCred = await getTwilioCredDoc(requested);
      if (!requestedCred?.account_sid || requestedCred.account_sid !== body.AccountSid) return fallback;
      const allowed = await requireAccountAccess({ auth: { uid } }, requested);
      if (allowed === requested) return requested;
    } catch (err) {
      console.warn(`[voiceOutbound] ${uid} may not place calls for ${requested}:`, err.message);
    }
    return fallback;
  };
  const accountId = await resolve();
  return { accountId, agent, blocked: uid && profileRead ? await dialerBlocked(profileData, accountId) : null };
}

/**
 * A voice token stays valid for up to an hour, so suspending or removing someone must also stop calls they place
 * with a token issued before that. Same rules as the guard: requireActiveUser (an active profile with a known role),
 * then requireAccountAccess's per-sub-account suspension, which holds neither platform admins nor the agency owners of
 * the sub-account's agency. Returns why the dialer may not call, or null; a read that fails lets the call through.
 */
async function dialerBlocked(profile, accountId) {
  if (!profile) return "no profile";
  if (profile.status !== "active") return `status ${profile.status || "unknown"}`;
  if (!hasAcceptedRole(profile)) return "no role";
  if (isPlatformAdmin(profile)) return null;
  if (!isSuspendedInSubAccount(profile, accountId, null)) return null; // not disabled in this sub-account
  if (!isAgencyOwner(profile)) return "suspended in this sub-account";
  // An agency owner is exempt in their own agency's sub-accounts: that needs the sub-account's agency.
  let subAgencyId;
  try {
    subAgencyId = (await loadSubAccount(accountId))?.agency_id || null;
  } catch (err) {
    console.warn(`[voiceOutbound] Could not read sub-account ${accountId}, not checking whether the dialer may call:`, err.message);
    return null;
  }
  return isSuspendedInSubAccount(profile, accountId, subAgencyId) ? "suspended in this sub-account" : null;
}

/**
 * The caller ID of a dialer call: the number picked in the dialer when it is assigned to the sub-account placing the
 * call (Settings > Phone System), else its default number when nothing was picked. Never another number of a Twilio
 * account it shares with other sub-accounts. Returns { number } or { refused, picked }.
 */
async function outboundCallerId(cred, accountId, from) {
  let own = cred;
  if (accountId !== cred.sub_account_id) {
    try {
      own = await getTwilioCredDoc(accountId);
    } catch (err) {
      console.warn(`[voiceOutbound] Could not read the numbers of ${accountId}:`, err.message);
      own = null;
    }
  }
  if (isPickedNumber(from)) {
    return isOwnNumber(own, from) ? { number: from.trim() } : { refused: `${from} is not assigned to it`, picked: true };
  }
  const fallback = defaultSender(own);
  return fallback ? { number: fallback } : { refused: "it has no assigned number", picked: false };
}

/** Deterministic Activity ID per CallSid so retried/duplicate webhook posts can't double-log a call. */
function callActivityRef(callSid) {
  return db.collection("Activity").doc(`call_${callSid}`);
}

const verifyCallActivityScope = callActivityBelongsTo;

function formatCallDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(hrs)} hr, ${pad(mins)} min, ${pad(secs)} sec`;
}

/**
 * TwiML App "Voice Request URL". Twilio calls this the moment the
 * in-browser dialer places a call - tells Twilio what to dial, and opens
 * the call's Activity record immediately (status "initiated") so every
 * outbound call shows up in Conversations, not just voicemails.
 */
const voiceOutbound = onRequest(async (req, res) => {
  const to = req.body.To;
  const from = req.body.From;
  const accountSid = req.body.AccountSid;
  const callSid = req.body.CallSid;

  const cred = accountSid ? await getTwilioCredDocByAccountSid(accountSid) : null;
  if (!cred || !isValidTwilioRequest(req, cred.auth_token, { functionName: "voiceOutbound" })) {
    console.error(
      `[voiceOutbound] REJECTED: ${!cred ? "No credentials found for AccountSid=" + accountSid : "Twilio signature validation FAILED"}.`,
      `To=${to}, From=${from}, Host=${req.get("x-forwarded-host") || req.get("host")},`,
      `RawHost=${req.get("host")}, URL=${req.originalUrl}, Method=${req.method}`
    );
    res.status(403).send("Invalid Twilio signature");
    return;
  }

  const { accountId, agent, blocked } = await resolveOutboundAccountId(cred, req.body);
  const twiml = new VoiceResponse();
  // Every call is checked here, not only when the dialer's hour-long token was issued: a locked or paused account
  // cannot call, and when the platform pays Twilio for calls (billing/whoPays.js) the call needs a funded wallet and
  // is cut off when the balance runs out (timeLimit).
  const gate = blocked || !to ? null : await require("./billing/hooks").callGate(accountId, { account: twilioAccountOf(cred) });
  let caller = null; // the caller ID: { number } or { refused, picked }
  if (blocked) {
    console.warn(`[voiceOutbound] Refused call from ${agent?.uid} for ${accountId}: ${blocked}.`);
    twiml.say("This user can't place calls right now.");
    twiml.hangup();
  } else if (!to) {
    twiml.say("No destination number was provided.");
  } else if (gate && !gate.allowed) {
    console.warn(`[voiceOutbound] Refused call for ${accountId}: ${gate.message}`);
    twiml.say("Calling is paused for this account. Please contact your administrator.");
    twiml.hangup();
  } else if (!(caller = await outboundCallerId(cred, accountId, from)).number) {
    console.warn(`[voiceOutbound] Refused call from ${agent?.uid || "?"} for ${accountId}: ${caller.refused}.`);
    twiml.say(caller.picked
      ? "The number you are calling from is not assigned to this account. Pick one of its numbers and try again."
      : "No phone number is assigned to this account yet.");
    twiml.hangup();
  } else {
    // Sub-account policy: automatically record outbound calls. The announcement is whispered only when the notice
    // is on AND the account records calls (mode not "off"); then it plays on every call, since an agent may still
    // press Record (startRecording requires recording_notice on the Activity). Accounts with recording "off" hear
    // nothing and their calls never depend on the recordingNotice function.
    const recordingSettings = await loadRecordingSettings(accountId);
    const autoRecord = shouldAutoRecord(recordingSettings, "outbound");
    const announce = shouldAnnounce(recordingSettings);

    if (callSid) {
      try {
        const digits = to.replace(/\D/g, "");
        const contact = await findContactByPhone(accountId, digits);
        await callActivityRef(callSid).set({
          type: "call",
          title: `Outbound call to ${to}`,
          description: "",
          contact_id: contact?.id || null,
          contact_name: contact?.name || to,
          sub_account_id: accountId,
          owner_email: "",
          agent_uid: agent?.uid || null,
          agent_email: agent?.email || null,
          recording_notice: announce,
          status: "initiated",
          provider_sid: callSid,
          direction: "outbound",
          from_number: caller.number,
          to_number: to,
          created_date: new Date().toISOString(),
        });
        // The caller ID was picked by hand in the dialer: it becomes this contact's conversation number.
        const cn = require("./conversations/conversationNumber");
        if (contact?.id && from && cn.isManualFlag(req.body.FromChosen)) {
          const own = await getTwilioCredDoc(accountId);
          if (own) await cn.recordConversationNumber(db, { contactId: contact.id, cred: { ...own, sub_account_id: accountId }, number: from, source: "manual_call" });
        }
      } catch (err) {
        console.error("Failed to open outbound call Activity:", err);
      }
    }

    const cleanTo = to.startsWith("+")
      ? ("+" + to.replace(/\D/g, ""))
      : to.replace(/\D/g, "");

    const dialAttrs = {
      callerId: caller.number,
      answerOnBridge: true,
      action: getCallbackUrl(req, "/webhooks/outbound-call-status", `accountId=${encodeURIComponent(accountId)}`),
    };
    if (gate?.time_limit_s) dialAttrs.timeLimit = gate.time_limit_s; // seconds the paying wallet can afford
    if (autoRecord) {
      dialAttrs.record = "record-from-answer-dual";
      dialAttrs.recordingStatusCallback = recordingStatusCallbackUrl(accountId, "auto");
      dialAttrs.recordingStatusCallbackEvent = "in-progress completed absent";
      dialAttrs.recordingStatusCallbackMethod = "POST";
    }
    const dial = twiml.dial(dialAttrs);
    if (announce) {
      // Whisper: played to the person we called, before the two legs are bridged.
      dial.number(
        { url: getCallbackUrl(req, "/webhooks/recording-notice", `accountId=${encodeURIComponent(accountId)}`) },
        cleanTo || to
      );
    } else {
      dial.number(cleanTo || to);
    }
  }

  res.type("text/xml").send(twiml.toString());
});

/**
 * Finalizes the outbound call's Activity once the dial ends (answered,
 * no-answer, busy, failed, or the caller hung up) - always returns empty
 * TwiML since the browser side handles its own disconnect.
 */
const outboundCallStatus = onRequest(async (req, res) => {
  const callSid = req.body.CallSid;
  const dialStatus = req.body.DialCallStatus;
  const duration = req.body.DialCallDuration;
  const requestedAccountId = req.query.accountId || req.body.accountId || "";
  const cred = req.body.AccountSid ? await getTwilioCredDocByAccountSid(req.body.AccountSid) : null;

  if (!cred || !isValidTwilioRequest(req, cred.auth_token, { functionName: "outboundCallStatus" })) {
    res.status(403).send("Invalid Twilio signature");
    return;
  }
  if (requestedAccountId) {
    const requestedCred = await getTwilioCredDoc(requestedAccountId);
    if (!requestedCred || requestedCred.account_sid !== req.body.AccountSid) {
      res.status(403).send("Invalid account scope");
      return;
    }
  }
  if (callSid && requestedAccountId && !(await verifyCallActivityScope(callSid, requestedAccountId))) {
    res.status(403).send("Invalid account scope");
    return;
  }

  if (callSid) {
    try {
      const durSec = duration ? Number(duration) : 0;
      await callActivityRef(callSid).set(
        {
          status: dialStatus || "completed", // completed | no-answer | busy | failed | canceled
          duration_seconds: durSec,
          description: `Duration: ${formatCallDuration(durSec)}. Status: ${dialStatus || "completed"}.`,
        },
        { merge: true }
      );
      if (durSec > 0 && requestedAccountId) {
        await require("./billing/hooks").recordCall(requestedAccountId, { callSid, seconds: durSec, direction: "outbound", account: twilioAccountOf(cred) });
      }
    } catch (err) {
      console.error("Failed to finalize outbound call Activity:", err);
    }
  }
  res.type("text/xml").send(new VoiceResponse().toString());
});

/**
 * Phone number "A Call Comes In" webhook. No presence system exists, so
 * this rings every active staff member's browser client at once and
 * falls back to voicemail if nobody answers. Opens the call's Activity
 * record immediately so a missed/unanswered inbound call is still
 * visible even before any voicemail is left.
 */
/**
 * Who an inbound call rings, from each person's My Staff > Call & Voicemail settings:
 *  - "Inbound number": a person's dedicated number rings only the people it is assigned to;
 *    other numbers ring everyone who may take calls.
 *  - "Forward calls to": Web App (the browser) and/or My Phone Number (their own phone, rung at the same time).
 * Pure; exported for tests. `users` = [{ uid, data }] already filtered to people allowed to take calls here.
 */
function ringTargets(users, to, mainNumber = null) {
  const digits = (v) => String(v || "").replace(/\D/g, "");
  const dialled = digits(to);
  // The sub-account's main number always rings the whole team (people saved with it as their "dedicated"
  // number by the old editor default must not capture every call).
  const isMain = Boolean(mainNumber) && digits(mainNumber) === dialled;
  const dedicated = dialled && !isMain ? users.filter((u) => digits(u.data?.call_settings?.inbound_number) === dialled) : [];
  const ring = dedicated.length ? dedicated : users;
  const clients = [];
  const numbers = [];
  for (const u of ring) {
    const fw = Array.isArray(u.data?.call_settings?.forward_calls_to) && u.data.call_settings.forward_calls_to.length
      ? u.data.call_settings.forward_calls_to : ["web_app"];
    const phone = String(u.data?.phone_number || u.data?.phone || "").trim();
    const canPhone = fw.includes("my_phone") && /^\+[1-9]\d{7,14}$/.test(phone);
    if (fw.includes("web_app") || !canPhone) clients.push(u.uid);
    if (canPhone && !numbers.includes(phone)) numbers.push(phone);
  }
  return { clients, numbers };
}

const voiceInbound = onRequest(async (req, res) => {
  const from = req.body.From;
  const to = req.body.To;
  const accountSid = req.body.AccountSid;
  const callSid = req.body.CallSid;

  const cred = await getTwilioCredDocForInbound(accountSid, to);
  if (!cred || !isValidTwilioRequest(req, cred.auth_token, { functionName: "voiceInbound" })) {
    res.status(403).send("Invalid Twilio signature");
    return;
  }

  const recordingSettings = await loadRecordingSettings(cred.sub_account_id);
  const autoRecord = shouldAutoRecord(recordingSettings, "inbound");
  const activeStaff = await db.collection("Users").where("status", "==", "active").get();
  const subAccount = await db.collection("SubAccount").doc(cred.sub_account_id).get();
  const agencyId = subAccount.exists ? subAccount.data().agency_id : null;
  const identities = activeStaff.docs
    .filter((doc) => {
      const user = doc.data();
      const assigned = Array.isArray(user.assigned_subaccounts) && user.assigned_subaccounts.includes(cred.sub_account_id);
      const agencyOwner = ["agency_owner", "agency_admin", "admin", "owner"].includes(user.role) && agencyId && user.agency_id === agencyId;
      if (!assigned && !agencyOwner) return false;
      // Only ring people who may take calls here: not viewers, not anyone disabled here, not "Make calls" unticked.
      if (user.subaccount_access?.[cred.sub_account_id]?.status === "suspended") return false;
      return staffCan({ ...user, uid: doc.id }, cred.sub_account_id, "conversations", "make_calls", subAccount.exists ? subAccount.data() : null);
    })
    .map((doc) => ({ uid: doc.id, data: doc.data() }));
  const mainNumber = cred.default_number || (Array.isArray(cred.assigned_numbers) ? cred.assigned_numbers[0] : null) || null;
  const { clients, numbers } = ringTargets(identities, to, mainNumber);
  const willRing = clients.length > 0 || numbers.length > 0;
  // The announcement plays on every call that can be answered when the notice is on AND the account records calls
  // (mode not "off" - an agent may press Record on any call then), never for accounts with recording "off".
  // startRecording checks this flag on the Activity.
  const announce = Boolean(shouldAnnounce(recordingSettings) && willRing);

  let callerContact = null;
  if (callSid) {
    try {
      const digits = (from || "").replace(/\D/g, "");
      let contact = await findContactByPhone(cred.sub_account_id, digits);
      // Unknown caller: create the contact (as inbound SMS does), so the call, its recording, any voicemail and
      // the "Call missed" / "Call completed" workflows all attach to someone.
      if (!contact && digits.length >= 7 && !/^client:/i.test(from || "")) {
        const now = new Date().toISOString();
        const sub = await db.collection("SubAccount").doc(cred.sub_account_id).get().catch(() => null);
        const ref = await db.collection("Contact").add({
          first_name: from, last_name: "", phone: from, sub_account_id: cred.sub_account_id,
          ...(sub?.exists && sub.data().agency_id ? { agency_id: sub.data().agency_id } : {}),
          source: "Phone call", created_date: now, updated_date: now,
        });
        contact = { id: ref.id, name: from };
      }
      callerContact = contact;
      await callActivityRef(callSid).set({
        type: "call",
        title: `Inbound call from ${from || "Unknown"}`,
        description: "",
        contact_id: contact?.id || null,
        contact_name: contact?.name || from || "Unknown",
        sub_account_id: cred.sub_account_id,
        owner_email: "",
        recording_notice: announce,
        status: "ringing",
        provider_sid: callSid,
        direction: "inbound",
        from_number: from || null,
        to_number: to || null,
        created_date: new Date().toISOString(),
      });
      // The number the contact called becomes the one we call / text them back from.
      if (contact?.id && to) {
        await require("./conversations/conversationNumber").recordConversationNumber(db, { contactId: contact.id, cred, number: to, source: "inbound_call" });
      }
    } catch (err) {
      console.error("Failed to open inbound call Activity:", err);
    }
  }

  const twiml = new VoiceResponse();
  const voicemailUrl = getCallbackUrl(req, "/webhooks/voicemail-greeting", `accountId=${encodeURIComponent(cred.sub_account_id)}&from=${encodeURIComponent(from || "")}&callSid=${encodeURIComponent(callSid || "")}`);

  if (!willRing) {
    twiml.redirect(voicemailUrl);
  } else {
    if (announce) twiml.say(recordingSettings.noticeText);
    const dialAttrs = { timeout: 20, action: voicemailUrl };
    if (autoRecord) {
      dialAttrs.record = "record-from-answer-dual";
      dialAttrs.recordingStatusCallback = recordingStatusCallbackUrl(cred.sub_account_id, "auto");
      dialAttrs.recordingStatusCallbackEvent = "in-progress completed absent";
      dialAttrs.recordingStatusCallbackMethod = "POST";
    }
    const dial = twiml.dial(dialAttrs);
    // Each browser rings with who is calling (shown on the incoming-call panel), the logged call's id and the
    // sub-account the call belongs to (the browser may be viewing a sibling sub-account: recording actions must name
    // the call's own one). People who forward to their own phone ring there at the same time.
    numbers.forEach((n) => dial.number(n));
    clients.forEach((uid) => {
      const client = dial.client();
      client.identity(uid);
      client.parameter({ name: "accountId", value: cred.sub_account_id });
      if (callerContact?.id) client.parameter({ name: "contactId", value: callerContact.id });
      if (callerContact?.name) client.parameter({ name: "contactName", value: String(callerContact.name).slice(0, 80) });
      if (callSid) client.parameter({ name: "parentCallSid", value: callSid });
    });
  }
  res.type("text/xml").send(twiml.toString());
});

/**
 * No-answer fallback and voicemail entry point. Also finalizes the
 * inbound call's Activity: "completed" (answered) with duration, or
 * "missed" before falling through to record a voicemail.
 */
const voicemailGreeting = onRequest(async (req, res) => {
  const dialStatus = req.body.DialCallStatus;
  const duration = req.body.DialCallDuration;
  const callSid = req.query.callSid || req.body.CallSid;
  const requestedAccountId = req.query.accountId || req.body.accountId || "";
  const cred = req.body.AccountSid ? await getTwilioCredDocByAccountSid(req.body.AccountSid) : null;

  if (!cred || !isValidTwilioRequest(req, cred.auth_token, { functionName: "voicemailGreeting" })) {
    res.status(403).send("Invalid Twilio signature");
    return;
  }
  if (requestedAccountId && requestedAccountId !== cred.sub_account_id) {
    res.status(403).send("Invalid account scope");
    return;
  }

  if (callSid) {
    try {
      const answered = dialStatus === "completed";
      const durSec = duration ? Number(duration) : 0;
      await callActivityRef(callSid).set(
        {
          status: answered ? "completed" : "missed",
          duration_seconds: durSec,
          description: answered
            ? `Duration: ${formatCallDuration(durSec)}. Status: completed.`
            : "Status: missed call.",
        },
        { merge: true }
      );
      if (answered && durSec > 0 && cred.sub_account_id) {
        await require("./billing/hooks").recordCall(cred.sub_account_id, { callSid, seconds: durSec, direction: "inbound", account: twilioAccountOf(cred) });
      }
    } catch (err) {
      console.error("Failed to finalize inbound call Activity:", err);
    }
  }

  if (dialStatus && !["no-answer", "busy", "failed", "canceled"].includes(dialStatus)) {
    res.type("text/xml").send(new VoiceResponse().toString());
    return;
  }

  const twiml = new VoiceResponse();
  twiml.say("Sorry we missed you. Please leave a message after the tone.");
  twiml.record({
    action: getCallbackUrl(req, "/webhooks/voicemail-recorded", `accountId=${encodeURIComponent(cred.sub_account_id)}&callSid=${encodeURIComponent(callSid || "")}`),
    maxLength: 120,
    playBeep: true,
  });
  twiml.say("We didn't receive a recording. Goodbye.");
  res.type("text/xml").send(twiml.toString());
});

/**
 * Saves the finished voicemail recording. Updates the same call Activity
 * (status -> "voicemail", adds the recording) instead of creating a
 * second, separate Activity for the same call.
 */
const voicemailRecorded = onRequest(async (req, res) => {
  const accountId = req.query.accountId || "";
  const callSid = req.query.callSid || req.body.CallSid;
  const from = req.body.From || "";
  const recordingSid = req.body.RecordingSid;
  const duration = req.body.RecordingDuration;
  const accountSid = req.body.AccountSid;
  const cred = accountSid ? await getTwilioCredDocByAccountSid(accountSid) : null;

  if (!cred || !isValidTwilioRequest(req, cred.auth_token, { functionName: "voicemailRecorded" })) {
    res.status(403).send("Invalid Twilio signature");
    return;
  }

  const verifiedAccountId = cred.sub_account_id;
  if (accountId && accountId !== verifiedAccountId) {
    res.status(403).send("Invalid account scope");
    return;
  }
  const scopedAccountId = verifiedAccountId;

  if (callSid && !(await verifyCallActivityScope(callSid, cred.sub_account_id))) {
    res.status(403).send("Invalid account scope");
    return;
  }

  if (recordingSid && scopedAccountId) {
    try {
      await saveVoicemailRecording({
        accountId: scopedAccountId,
        callSid,
        recordingSid,
        durationSeconds: duration ? Number(duration) : 0,
        from,
        twilioAccountSid: accountSid,
      });
    } catch (err) {
      console.error("Failed to store voicemail recording:", err);
    }
    // Twilio bills the caller's inbound minutes and the recording for a voicemail too; meter both (each is
    // idempotent per sid, so a Twilio retry isn't charged twice).
    const secs = duration ? Number(duration) : 0;
    if (secs > 0) {
      const hooks = require("./billing/hooks");
      if (callSid) await hooks.recordCall(scopedAccountId, { callSid: `vm_${callSid}`, seconds: secs, direction: "inbound", account: twilioAccountOf(cred) });
      await hooks.recordCallRecording(scopedAccountId, { recordingSid, seconds: secs, account: twilioAccountOf(cred) });
    }
  }

  try {
    // Never a media URL here: the audio is only reachable through recordingAudio (signed-in, permission-checked).
    const hasRecording = typeof recordingSid === "string" && RECORDING_SID_RE.test(recordingSid);
    const patch = {
      status: "voicemail",
      description: hasRecording ? `Voicemail (${duration ? Number(duration) : "?"}s)` : "Recording unavailable",
      voicemail_duration_seconds: duration ? Number(duration) : 0,
      ...(hasRecording ? { has_recording: true, last_recording_sid: recordingSid, recording_kind: "voicemail" } : {}),
    };

    if (callSid) {
      await callActivityRef(callSid).set(patch, { merge: true });
    } else {
      // No CallSid (shouldn't normally happen) - fall back to a standalone record.
      let contactId = null;
      let contactName = from;
      if (scopedAccountId && from) {
        const digits = from.replace(/\D/g, "");
        const contact = await findContactByPhone(scopedAccountId, digits);
        if (contact) {
          contactId = contact.id;
          contactName = contact.name || from;
        }
      }
      await db.collection("Activity").add({
        type: "voicemail",
        title: `Voicemail from ${from}`,
        contact_id: contactId,
        contact_name: contactName,
        sub_account_id: scopedAccountId || null,
        owner_email: "",
        created_date: new Date().toISOString(),
        ...patch,
      });
    }
  } catch (err) {
    console.error("Failed to save voicemail Activity:", err);
  }

  res.type("text/xml").send(new VoiceResponse().toString());
});

module.exports = { voiceOutbound, outboundCallStatus, voiceInbound, voicemailGreeting, voicemailRecorded, ringTargets };
