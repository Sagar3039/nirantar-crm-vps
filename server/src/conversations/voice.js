/**
 * Browser dialer on the VPS (port of functions/src/twilioVoice.js getTwilioVoiceToken + invoke, and the recording
 * control of lib/callRecording.js). Routes in routes.js call these after the sub-account guard.
 *
 *   voiceToken(cx, ctx)                      -> { token, identity, expiresIn }   identity = the signed-in uid, always
 *   callControl(cx, ctx, { action, callSid, hold, target, callerId })   endCall | setCallHold | blindTransfer |
 *       warmTransfer | getCallStatus | getRecordingState | startRecording | pauseRecording | resumeRecording | stopRecording
 *       -> { data: { success, ... } } (the callable's shape, so the dialer reads it unchanged)
 */
import { withTx } from "../db/tx.js";
import { isAdminOf } from "../auth/permissions.js";
import { InputError } from "../lib/contactModel.js";
import { callRefusal, canControlRecording, staffCan } from "./access.js";
import * as repo from "./repo.js";
import * as tenancy from "../repo/tenancy.js";
import * as M from "./model.js";
import { SendError } from "./send.js";
import { el, response, voiceAccessToken } from "./twilio.js";

const TOKEN_TTL_S = 3600;
const RECORDING_ACTIONS = new Set(["startRecording", "pauseRecording", "resumeRecording", "stopRecording", "getRecordingState"]);
const ACTIVE = ["in-progress", "paused"];

export async function voiceToken(cx, ctx) {
  const why = callRefusal(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount);
  if (why) throw new SendError(403, "permission-denied", why);
  const cred = await repo.getCredFor(cx.pool, cx.box, ctx.accountId, ctx.subAccount?.agency_id ?? undefined);
  if (!cred?.account_sid || !cred.auth_token) throw new SendError(412, "failed-precondition", "No Twilio credentials found. Configure them in Settings.");
  if (!cred.api_key_sid || !cred.api_secret || !cred.twiml_app_sid) {
    throw new SendError(412, "failed-precondition", "Browser calling requires a Twilio API Key SID (SK...), API Secret, and TwiML App SID (AP...). Configure them in Settings → Phone Integration.");
  }
  if (!cred.api_key_sid.startsWith("SK")) throw new InputError("Twilio API Key SID must start with 'SK'.");
  if (!cred.twiml_app_sid.startsWith("AP")) throw new InputError("Twilio TwiML App SID must start with 'AP'.");
  const token = voiceAccessToken({
    accountSid: cred.account_sid, apiKeySid: cred.api_key_sid, apiSecret: cred.api_secret, identity: ctx.uid,
    outgoingApplicationSid: cred.twiml_app_sid, ttl: TOKEN_TTL_S,
  });
  return { token, identity: ctx.uid, expiresIn: TOKEN_TTL_S };
}

/** Is this call (its activity) this sub-account's? Recording actions need the activity's own sub-account. */
async function callOwnedBy(cx, activity, accountId, strict) {
  if (!activity) return false;
  if (activity.sub_account_id === accountId) return true;
  if (strict) return false;
  const { rows } = await cx.pool.query("SELECT id, agency_id FROM sub_accounts WHERE id = ANY ($1::text[])", [[accountId, activity.sub_account_id]]);
  const a = rows.find((r) => r.id === accountId);
  const b = rows.find((r) => r.id === activity.sub_account_id);
  return Boolean(a && b && (a.agency_id || null) === (b.agency_id || null));
}

async function callActivity(cx, callSid) {
  const { rows } = await cx.pool.query("SELECT * FROM activities WHERE id = $1", [`call_${callSid}`]);
  return rows[0] || null;
}

/** The leg the call is logged under: the browser's own CallSid (outbound), else its parent (an answered inbound call). */
async function resolveOwnership(cx, client, callSid, accountId, strict) {
  const own = await callActivity(cx, callSid);
  if (await callOwnedBy(cx, own, accountId, strict)) return { activityCallSid: callSid, activity: own };
  let parent = null;
  try { parent = (await client.fetchCall(callSid))?.parent_call_sid || null; } catch { /* unknown call */ }
  if (parent) {
    const p = await callActivity(cx, parent);
    if (await callOwnedBy(cx, p, accountId, strict)) return { activityCallSid: parent, activity: p };
  }
  throw new SendError(403, "permission-denied", "That call does not belong to this account.");
}

async function recordingState(client, legs) {
  let hasAny = false;
  for (let i = 0; i < legs.length; i++) {
    let recs;
    try {
      recs = await client.listCallRecordings(legs[i]);
    } catch (err) {
      if (i === 0) throw err;
      continue;
    }
    if (recs.length) hasAny = true;
    const active = recs.find((r) => ACTIVE.includes(r.status));
    if (active) return { state: active.status === "paused" ? "paused" : "recording", recordingSid: active.sid, recordingCallSid: legs[i], source: active.source || null, hasAny: true };
  }
  return { state: "idle", recordingSid: null, recordingCallSid: null, source: null, hasAny };
}

export async function callControl(cx, ctx, data = {}) {
  const action = String(data.action || "");
  const callSid = String(data.callSid || "");
  if (!action) throw new InputError("action is required.");
  if (!/^CA[0-9a-fA-F]{32}$/.test(callSid)) throw new InputError("callSid is required.");
  if (!cx.rateLimit.take(`call_control:${ctx.accountId}`, 120)) throw new SendError(429, "resource-exhausted", "Too many call actions. Try again in a moment.");
  const isRec = RECORDING_ACTIONS.has(action);
  if (isRec) {
    if (!canControlRecording(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) throw new SendError(403, "permission-denied", "Your account is not allowed to record calls.");
    if (!staffCan(ctx.profile, ctx.uid, ctx.accountId, "conversations", "make_calls", ctx.subAccount)) {
      throw new SendError(403, "permission-denied", "You don't have permission to record calls in this sub-account. Ask an admin to change your role.");
    }
  }
  const cred = await repo.getCredFor(cx.pool, cx.box, ctx.accountId, ctx.subAccount?.agency_id ?? undefined);
  if (!cred?.account_sid || (!cred.auth_token && !(cred.api_key_sid && cred.api_secret))) throw new SendError(412, "failed-precondition", "Twilio is not configured for this account.");
  const client = cx.twilioFor(cred);
  const owned = await resolveOwnership(cx, client, callSid, ctx.accountId, isRec);
  const legs = [...new Set([owned.activityCallSid, callSid])];
  const actor = { type: "user", id: ctx.uid, name: ctx.actor?.name || null, source: "dialer" };
  try {
    switch (action) {
      case "endCall":
        await client.updateCall(callSid, { status: "completed" });
        return { data: { success: true } };
      case "setCallHold": {
        const hold = Boolean(data.hold);
        await withTx(cx.pool, actor, (db) => repo.patchActivity(db, owned.activity.sub_account_id, owned.activity.id, { data: { is_on_hold: hold } })).catch(() => null);
        return { data: { success: true, hold } };
      }
      case "blindTransfer":
      case "warmTransfer": {
        const target = String(data.target || "");
        if (!target) throw new InputError("target is required for transfer.");
        if (!/^[+0-9()\-.\s]{7,20}$/.test(target)) throw new InputError(`"${target}" doesn't look like a valid transfer destination.`);
        let clean = target.replace(/[^0-9+*#]/g, "");
        if (!clean.startsWith("+")) clean = M.formatE164(clean, cred.default_country_code || "1");
        const current = await client.fetchCall(callSid).catch(() => null);
        let targetSid = callSid;
        if (current?.parent_call_sid) targetSid = current.parent_call_sid;
        else {
          const kids = await client.listCalls({ parentCallSid: callSid, status: "in-progress", limit: 5 }).catch(() => []);
          if (kids.length) targetSid = kids[0].sid;
        }
        let callerId = typeof data.callerId === "string" ? data.callerId.trim() : "";
        if (M.isPickedNumber(callerId) && !M.isOwnNumber(cred, callerId)) throw new SendError(403, "permission-denied", "That number is not assigned to this sub-account. Pick one of its numbers.");
        if (!callerId || callerId.startsWith("client:")) {
          if (current?.from && !current.from.startsWith("client:")) callerId = current.from;
          else if (current?.to && !current.to.startsWith("client:")) callerId = current.to;
          else callerId = null;
        }
        const twiml = response([el("Dial", callerId ? { callerId } : {}, clean)]);
        await client.updateCall(targetSid, { twiml });
        return { data: { success: true, target: clean } };
      }
      case "getCallStatus": {
        const c = await client.fetchCall(callSid);
        return { data: { success: true, status: c.status, duration: c.duration } };
      }
      case "getRecordingState": {
        const st = await recordingState(client, legs);
        return { data: { success: true, state: st.state, recordingSid: st.recordingSid, hasAny: st.hasAny } };
      }
      case "startRecording": {
        // The sub-account's recording policy as stored now (the guard's copy may be up to 30 s old).
        const rec = M.recordingSettings((await tenancy.getSubAccountDoc(cx.pool, ctx.accountId))?.settings ?? ctx.subAccount?.settings);
        const heard = owned.activity?.data?.recording_notice === true;
        if (M.shouldAnnounce(rec) && !heard) {
          throw new SendError(412, "failed-precondition", "This call can't be recorded: it started without the recording announcement your account requires. Calls placed or received from now on can be recorded.");
        }
        const st = await recordingState(client, legs);
        if (st.state !== "idle") return { data: { success: true, state: st.state, recordingSid: st.recordingSid, hasAny: true, alreadyRecording: true } };
        const created = await client.createCallRecording(legs[0], {
          RecordingChannels: "dual", RecordingTrack: "both", RecordingStatusCallback: cx.webhookUrl("/webhooks/recording-status", { accountId: ctx.accountId, trigger: "manual" }),
          RecordingStatusCallbackEvent: ["in-progress", "completed", "absent"], RecordingStatusCallbackMethod: "POST",
        });
        await withTx(cx.pool, actor, async (db) => {
          if (!owned.activity?.data?.agent_uid) await repo.patchActivity(db, owned.activity.sub_account_id, owned.activity.id, { data: { agent_uid: ctx.uid, agent_email: ctx.profile?.email || null } });
          await repo.upsertRecording(db, created.sid, {
            accountId: ctx.accountId, callSid: legs[0], status: "in-progress", trigger: "manual", source: "StartCallRecordingAPI", channels: 2,
            agentUid: ctx.uid, agentEmail: ctx.profile?.email || null, twilioAccountSid: cred.account_sid, recordingNotice: heard,
          });
        });
        return { data: { success: true, state: "recording", recordingSid: created.sid, hasAny: true, alreadyRecording: false } };
      }
      case "pauseRecording":
      case "resumeRecording":
      case "stopRecording": {
        const verb = action.replace("Recording", "");
        const st = await recordingState(client, legs);
        if (st.state === "idle") throw new SendError(412, "failed-precondition", "This call is not being recorded.");
        if ((verb === "pause" && st.state === "paused") || (verb === "resume" && st.state === "recording")) {
          return { data: { success: true, state: st.state, recordingSid: st.recordingSid, hasAny: true } };
        }
        const { rows } = await cx.pool.query("SELECT * FROM call_recordings WHERE recording_sid = $1", [st.recordingSid]);
        const prev = rows[0] || null;
        const trigger = prev?.trigger || (st.source && st.source !== "StartCallRecordingAPI" ? "auto" : "manual");
        if (verb === "stop" && trigger === "auto" && !isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) {
          throw new SendError(403, "permission-denied", "This call is recorded automatically by your account's recording policy. Only a sub-account admin can stop it - you can pause it instead.");
        }
        if (prev && prev.sub_account_id !== ctx.accountId) throw new SendError(403, "permission-denied", "That recording belongs to another account.");
        await client.updateCallRecording(st.recordingCallSid, st.recordingSid, { pause: "paused", resume: "in-progress", stop: "stopped" }[verb]);
        await withTx(cx.pool, actor, (db) => repo.upsertRecording(db, st.recordingSid, {
          accountId: ctx.accountId, callSid: st.recordingCallSid, status: { pause: "paused", resume: "in-progress", stop: "processing" }[verb], trigger,
          source: st.source, twilioAccountSid: cred.account_sid,
        }));
        return { data: { success: true, state: verb === "pause" ? "paused" : verb === "resume" ? "recording" : "idle", recordingSid: st.recordingSid, hasAny: true } };
      }
      default:
        throw new InputError(`Unknown action: ${action}`);
    }
  } catch (err) {
    if (err instanceof InputError) throw err;
    return { data: { success: false, error: err.message || "Call control action failed." } };
  }
}
