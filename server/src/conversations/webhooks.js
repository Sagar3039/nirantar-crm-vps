/**
 * Public Twilio webhooks on the VPS (no sign-in: every request must carry a valid X-Twilio-Signature). Caddy sends
 * /webhooks/* to the API unchanged (deploy/vps/caddy/Caddyfile), so Twilio's URL is PUBLIC_BASE_URL + the path:
 *
 *   POST /webhooks/sms-inbound            number "A message comes in" (SMS, MMS, WhatsApp)       smsWebhooks.smsInbound
 *   POST /webhooks/sms-status             delivery status callback (alias /webhooks/message-status) smsStatusCallback
 *   POST /webhooks/voice-inbound          number "A call comes in"                               voiceWebhooks.voiceInbound
 *   POST /webhooks/voice-outbound         the dialer's TwiML App voice URL                        voiceOutbound
 *   POST /webhooks/outbound-call-status   <Dial action> of a dialer call                          outboundCallStatus
 *   POST /webhooks/voicemail-greeting     <Dial action> of an inbound call: no answer -> voicemail voicemailGreeting
 *   POST /webhooks/voicemail-recorded     <Record action>                                          voicemailRecorded
 *   POST /webhooks/recording-status       recording status callback                                recordings.recordingStatus
 *   GET|POST /webhooks/recording-notice   the recording announcement (static TwiML, no side effects) recordingNotice
 *
 * Signature: HMAC-SHA1 over the URL Twilio called (PUBLIC_BASE_URL + path + query; never the Host header, which the
 * caller controls) and the POST parameters, with the auth token of a sub-account on the Twilio account named in the
 * body (AccountSid). Sub-accounts sharing one Twilio account share its token; each distinct stored token is tried.
 * Idempotency: msg_<MessageSid> / call_<CallSid> ids, the sms_inbound_seen marker, I-Twilio-Idempotency-Token for
 * recording callbacks, and status updates that only move forward.
 */
import { recordBulkDelivery, recordBulkReply } from "./bulkStats.js";
import { withTx } from "../db/tx.js";
import { parseContactInput } from "../lib/contactModel.js";
import { newId } from "../lib/ids.js";
import { insertContact, updateContact } from "../repo/contacts.js";
import * as tenancy from "../repo/tenancy.js";
import { checkActiveUser, checkAccountAccess, isSuspendedInSubAccount } from "../auth/permissions.js";
import { staffCan } from "./access.js";
import * as repo from "./repo.js";
import * as M from "./model.js";
import { el, response, twimlMessage, validTwilioSignature } from "./twilio.js";
import { twilioAccountOf } from "../billing/hooks.js";

const SYSTEM = { type: "system", id: "twilio", name: "Twilio", source: "webhook" };
const AGENCY_OWNER_ROLES = ["agency_owner", "agency_admin", "admin", "owner"];
const contactName = (c, fallback) => (c ? `${c.first_name || ""} ${c.last_name || ""}`.trim() || fallback : fallback);

/** application/x-www-form-urlencoded -> { key: value } (a repeated key -> [values], as Twilio signs them). */
export function parseForm(text) {
  const out = {};
  for (const [k, v] of new URLSearchParams(String(text || ""))) {
    if (Object.prototype.hasOwnProperty.call(out, k)) out[k] = [].concat(out[k], v);
    else out[k] = v;
  }
  return out;
}

export function webhookRoutes(app, { cx, identity, log = () => {} }) {
  app.register(async (hooks) => {
    hooks.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 256 * 1024 }, (req, body, done) => {
      try { done(null, parseForm(body)); } catch (err) { done(err); }
    });

    const xml = (reply, body, code = 200) => reply.code(code).type("text/xml").send(body);
    const forbidden = (reply, why) => reply.code(403).type("text/plain").send(why || "Invalid Twilio signature");

    /** Checks X-Twilio-Signature against our public URL with the auth tokens stored for that Twilio account. */
    async function verify(req) {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const sig = req.headers["x-twilio-signature"];
      const accountSid = typeof body.AccountSid === "string" ? body.AccountSid : "";
      if (!cx.publicBase || !sig || !accountSid) return null;
      const creds = await repo.credsByAccountSid(cx.pool, cx.box, accountSid);
      const url = `${cx.publicBase}${req.url}`;
      const tokens = [...new Set(creds.map((c) => c.auth_token).filter(Boolean))];
      if (!tokens.some((t) => validTwilioSignature(t, sig, url, body))) {
        log(`[webhooks] signature check failed for ${req.url.split("?")[0]} (AccountSid ${accountSid}, ${tokens.length} token(s))`);
        return null;
      }
      return { body, accountSid, creds };
    }

    /** The sub-account named in ?accountId= when it really uses the Twilio account that called (else null). */
    async function scopedAccount(accountId, accountSid) {
      if (!accountId) return null;
      const c = await repo.getCredFor(cx.pool, cx.box, String(accountId));
      return c?.account_sid === accountSid ? String(accountId) : null;
    }
    /** callActivityBelongsTo: no activity for this call yet, or it is this sub-account's. */
    async function callBelongs(callSid, accountId) {
      if (!callSid || !accountId) return true;
      const { rows } = await cx.pool.query("SELECT sub_account_id FROM activities WHERE id = $1", [`call_${callSid}`]);
      return !rows[0] || rows[0].sub_account_id === accountId;
    }

    /* ---- SMS / MMS / WhatsApp in ------------------------------------------------------------------------------- */

    hooks.post("/webhooks/sms-inbound", async (req, reply) => {
      const v = await verify(req);
      if (!v) return forbidden(reply);
      const b = v.body;
      const cred = await repo.routeInbound(cx.pool, cx.box, v.accountSid, b.To, b.From);
      if (!cred?.sub_account_id || String(cred.sub_account_id).startsWith("agency_default")) {
        log(`[sms-inbound] no sub-account owns ${b.To} on ${v.accountSid}`);
        return xml(reply, twimlMessage(null));
      }
      try {
        const attachments = M.twilioMediaAttachments(b);
        const messageSid = b.MessageSid || b.SmsSid || null;
        const text = typeof b.Body === "string" ? b.Body : "";
        const saved = await saveInboundSms(cx, cred, { from: b.From, to: b.To, body: text, messageSid, attachments });
        if (!saved.duplicate && messageSid && cx.billing) {
          await cx.billing.recordInboundSms(cred.sub_account_id, { sid: messageSid, body: text, isWhatsApp: String(b.From || "").startsWith("whatsapp:"), mediaCount: attachments.length, account: twilioAccountOf(cred) });
        }
        return xml(reply, twimlMessage(saved.replyText || null));
      } catch (err) {
        log(`[sms-inbound] could not save ${b.MessageSid} for ${cred.sub_account_id}: ${err.message}`);
        // 500: Twilio's debugger shows the failure; the hourly recovery (src/conversations/inboundHealth.js) re-fetches it.
        return xml(reply, twimlMessage(null), 500);
      }
    });

    /* ---- delivery status ----------------------------------------------------------------------------------------- */

    const statusHandler = async (req, reply) => {
      const v = await verify(req);
      if (!v) return forbidden(reply);
      const b = v.body;
      if (b.MessageSid && b.MessageStatus) {
        const owner = await withTx(cx.pool, SYSTEM, async (db) => {
          const act = await repo.activityByProviderSid(db, String(b.MessageSid), { forUpdate: true });
          if (!act) return null;
          // The message names its sub-account; accepted only when that sub-account uses the Twilio account that
          // reported (several sub-accounts may share one Twilio account; `To` is the customer's number here).
          const cred = await repo.getCredFor(db, cx.box, act.sub_account_id);
          if (cred?.account_sid !== v.accountSid) return null;
          const patch = M.twilioStatusPatch({ status: act.status, from_number: act.from_number, ...act.data }, { status: b.MessageStatus, errorCode: b.ErrorCode || null, from: b.From || null });
          if (!patch) return act.sub_account_id;
          const { data, ...columns } = patch;
          await repo.patchActivity(db, act.sub_account_id, act.id, { columns, data });
          await recordBulkDelivery(db, act, String(b.MessageStatus), b.ErrorCode || null);
          return act.sub_account_id;
        });
        // Twilio reported failed / undelivered: the charge of a platform-paid message goes back (idempotent).
        if (owner && cx.billing && ["failed", "undelivered"].includes(String(b.MessageStatus))) await cx.billing.refundFailedMessage(owner, String(b.MessageSid), String(b.MessageStatus));
      }
      return reply.code(200).type("text/plain").send("OK");
    };
    hooks.post("/webhooks/sms-status", statusHandler);
    hooks.post("/webhooks/message-status", statusHandler);

    /* ---- calls placed from the browser dialer ------------------------------------------------------------------- */

    hooks.post("/webhooks/voice-outbound", async (req, reply) => {
      const v = await verify(req);
      if (!v) return forbidden(reply);
      const b = v.body;
      const to = typeof b.To === "string" ? b.To.trim() : "";
      const callSid = b.CallSid || null;
      // Which sub-account places the call: the one the dialer names (an `accountId` parameter from the browser), when
      // it uses this Twilio account AND the person (client:<uid>) has access to it; else a sub-account of this Twilio
      // account the person has access to; calls without a dialer identity: the first sub-account of the account.
      const subs = v.creds.filter((c) => !String(c.sub_account_id).startsWith("agency_default")).map((c) => c.sub_account_id);
      const uid = M.dialerIdentity(b);
      const requested = typeof b.accountId === "string" ? b.accountId.trim() : "";
      let accountId = subs[0] || v.creds[0]?.sub_account_id;
      let access = null;
      let blocked = null;
      if (uid) {
        const can = async (id) => {
          if (!id || !(await scopedAccount(id, v.accountSid))) return null;
          const a = await identity.loadAccess(uid, id).catch(() => null);
          return a && checkActiveUser({ uid }, a.profile).ok && checkAccountAccess({ uid, profile: a.profile, accountId: id, subAccount: a.subAccount }).ok ? a : null;
        };
        for (const id of [requested, ...subs.filter((x) => x !== requested)]) {
          access = await can(id);
          if (access) { accountId = id; break; }
        }
        if (!access) {
          const a = await identity.loadAccess(uid, accountId).catch(() => null);
          if (!a || !checkActiveUser({ uid }, a.profile).ok) blocked = "inactive or no role";
          else if (isSuspendedInSubAccount(a.profile, accountId, a.subAccount?.agency_id || null)) blocked = "suspended in this sub-account";
          else blocked = "no access to a sub-account of this Twilio account";
        }
      }
      const parts = [];
      if (blocked) {
        log(`[voice-outbound] refused call from ${uid} for ${accountId}: ${blocked}`);
        parts.push(el("Say", {}, "This user can't place calls right now."), el("Hangup"));
        return xml(reply, response(parts));
      }
      if (!to) return xml(reply, response([el("Say", {}, "No destination number was provided.")]));
      const own = await repo.getCredFor(cx.pool, cx.box, accountId);
      const from = typeof b.From === "string" ? b.From : "";
      const callerId = M.isPickedNumber(from) ? (M.isOwnNumber(own, from) ? from.trim() : null) : M.defaultSender(own);
      if (!callerId) {
        parts.push(el("Say", {}, M.isPickedNumber(from)
          ? "The number you are calling from is not assigned to this account. Pick one of its numbers and try again."
          : "No phone number is assigned to this account yet."), el("Hangup"));
        return xml(reply, response(parts));
      }
      // Locked / paused accounts and wallets that cannot pay a platform-paid minute are refused; a platform-paid call
      // is cut off when the balance runs out (timeLimit). Customer-paid calls only wait on the locks.
      const gate = cx.billing ? await cx.billing.callGate(accountId, { account: twilioAccountOf(own) }) : { allowed: true, time_limit_s: null };
      if (!gate.allowed) {
        log(`[voice-outbound] call refused for ${accountId}: ${gate.message}`);
        return xml(reply, response([el("Say", {}, gate.message || "Calling is paused for this account."), el("Hangup")]));
      }
      const sub = await tenancy.getSubAccountDoc(cx.pool, accountId);
      const rec = M.recordingSettings(sub?.settings);
      const autoRecord = M.shouldAutoRecord(rec, "outbound");
      const announce = M.shouldAnnounce(rec);
      if (callSid) {
        try {
          await withTx(cx.pool, { ...SYSTEM, ...(uid ? { type: "user", id: uid, source: "dialer" } : {}) }, async (db) => {
            const contact = await repo.findContactByPhone(db, accountId, to);
            await repo.insertActivity(db, {
              id: `call_${callSid}`, sub_account_id: accountId, agency_id: sub?.agency_id || null, contact_id: contact?.id || null, type: "call",
              direction: "outbound", status: "initiated", title: `Outbound call to ${to}`, body: "", from_number: callerId, to_number: to, provider_sid: callSid,
              sender_id: uid, data: { contact_name: contactName(contact, to), owner_email: "", agent_uid: uid || null, agent_email: access?.profile?.email || null, recording_notice: announce },
            }, { onConflict: "nothing" });
            if (contact && M.isPickedNumber(from) && M.isManualFlag(b.FromChosen)) {
              const value = M.conversationNumberValue({ ...(contact.extra || {}) }, { cred: own, number: from, source: "manual_call" });
              if (value) await repo.setConversationNumber(db, accountId, contact.id, value, uid || "system");
            }
          });
        } catch (err) {
          log(`[voice-outbound] call activity not saved for ${callSid}: ${err.message}`);
        }
      }
      const cleanTo = to.startsWith("+") ? `+${to.replace(/\D/g, "")}` : to.replace(/\D/g, "");
      const dial = {
        callerId, answerOnBridge: true, action: cx.webhookUrl("/webhooks/outbound-call-status", { accountId }),
        ...(gate.time_limit_s ? { timeLimit: gate.time_limit_s } : {}),
        ...(autoRecord ? {
          record: "record-from-answer-dual", recordingStatusCallback: cx.webhookUrl("/webhooks/recording-status", { accountId, trigger: "auto" }),
          recordingStatusCallbackEvent: "in-progress completed absent", recordingStatusCallbackMethod: "POST",
        } : {}),
      };
      const number = announce ? el("Number", { url: cx.webhookUrl("/webhooks/recording-notice", { accountId }) }, cleanTo || to) : el("Number", {}, cleanTo || to);
      return xml(reply, response([el("Dial", dial, [number])]));
    });

    hooks.post("/webhooks/outbound-call-status", async (req, reply) => {
      const v = await verify(req);
      if (!v) return forbidden(reply);
      const b = v.body;
      const requested = req.query?.accountId ? String(req.query.accountId) : "";
      const accountId = requested ? await scopedAccount(requested, v.accountSid) : null;
      if (requested && !accountId) return forbidden(reply, "Invalid account scope");
      if (b.CallSid && accountId && !(await callBelongs(b.CallSid, accountId))) return forbidden(reply, "Invalid account scope");
      if (b.CallSid) {
        const sec = Number(b.DialCallDuration) || 0;
        const status = b.DialCallStatus || "completed";
        const owner = await withTx(cx.pool, SYSTEM, async (db) => {
          const act = await db.query("SELECT sub_account_id FROM activities WHERE id = $1", [`call_${b.CallSid}`]);
          if (!act.rows[0]) return null;
          await repo.patchActivity(db, act.rows[0].sub_account_id, `call_${b.CallSid}`, {
            columns: { status, body: `Duration: ${M.formatCallDuration(sec)}. Status: ${status}.` }, data: { duration_seconds: sec },
          });
          return act.rows[0].sub_account_id;
        });
        // Call minutes (charge 0 on the customer's own Twilio). Ref = CallSid: a repeated callback is not billed twice.
        if (owner && sec > 0 && cx.billing) {
          const cred = await repo.getCredFor(cx.pool, cx.box, owner);
          await cx.billing.recordCall(owner, { callSid: b.CallSid, seconds: sec, direction: "outbound", account: twilioAccountOf(cred) });
        }
      }
      return xml(reply, response([]));
    });

    /* ---- calls to a number ---------------------------------------------------------------------------------------- */

    /** Who may take calls in this sub-account (assigned, or the agency owner), not viewers / disabled / no "Make calls". */
    async function callTakers(accountId, sub) {
      const { rows } = await cx.pool.query(
        `SELECT id FROM users WHERE status = 'active' AND ($1 = ANY (assigned_subaccounts) OR (role = ANY ($2::text[]) AND agency_id IS NOT NULL AND agency_id = $3))
          ORDER BY id LIMIT 500`,
        [accountId, AGENCY_OWNER_ROLES, sub?.agency_id || null],
      );
      const out = [];
      for (const r of rows) {
        const user = await tenancy.getUserDoc(cx.pool, r.id);
        if (!user || user.subaccount_access?.[accountId]?.status === "suspended") continue;
        if (staffCan(user, r.id, accountId, "conversations", "make_calls", sub)) out.push({ uid: r.id, data: user });
      }
      return out;
    }

    hooks.post("/webhooks/voice-inbound", async (req, reply) => {
      const v = await verify(req);
      if (!v) return forbidden(reply);
      const b = v.body;
      const cred = await repo.routeInbound(cx.pool, cx.box, v.accountSid, b.To);
      const accountId = cred?.sub_account_id;
      if (!accountId || String(accountId).startsWith("agency_default")) return xml(reply, response([el("Say", {}, "This number is not in service."), el("Hangup")]));
      const from = typeof b.From === "string" ? b.From : "";
      const callSid = b.CallSid || null;
      const sub = await tenancy.getSubAccountDoc(cx.pool, accountId);
      const rec = M.recordingSettings(sub?.settings);
      const autoRecord = M.shouldAutoRecord(rec, "inbound");
      const mainNumber = cred.default_number || cred.assigned_numbers?.[0] || null;
      const { clients, numbers } = M.ringTargets(await callTakers(accountId, sub), b.To, mainNumber);
      const willRing = clients.length > 0 || numbers.length > 0;
      const announce = Boolean(M.shouldAnnounce(rec) && willRing);
      let contact = null;
      if (callSid) {
        try {
          contact = await withTx(cx.pool, SYSTEM, async (db) => {
            const tail = M.tailOf(from);
            if (tail.length >= 7) await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`contact:${accountId}:${tail}`]);
            let c = await repo.findContactByPhone(db, accountId, from);
            if (!c && tail.length >= 7 && !/^client:/i.test(from)) {
              c = await insertContact(db, { accountId, agencyId: sub?.agency_id || null, actorUid: "system", source: "webhook",
                input: parseContactInput({ first_name: from, last_name: "", phone: from, source: "Phone call" }) });
            }
            const inserted = await repo.insertActivity(db, {
              id: `call_${callSid}`, sub_account_id: accountId, agency_id: sub?.agency_id || null, contact_id: c?.id || null, type: "call", direction: "inbound",
              status: "ringing", title: `Inbound call from ${from || "Unknown"}`, body: "", from_number: from || null, to_number: b.To || null, provider_sid: callSid,
              data: { contact_name: contactName(c, from || "Unknown"), owner_email: "", recording_notice: announce },
            }, { onConflict: "nothing" });
            if (inserted && c && b.To) {
              const value = M.conversationNumberValue({ ...(c.extra || {}) }, { cred, number: b.To, source: "inbound_call" });
              if (value) await repo.setConversationNumber(db, accountId, c.id, value);
            }
            return c;
          });
        } catch (err) {
          log(`[voice-inbound] call activity not saved for ${callSid}: ${err.message}`);
        }
      }
      const voicemailUrl = cx.webhookUrl("/webhooks/voicemail-greeting", { accountId, from, callSid });
      if (!willRing) return xml(reply, response([el("Redirect", {}, voicemailUrl)]));
      const dialAttrs = {
        timeout: 20, action: voicemailUrl,
        ...(autoRecord ? {
          record: "record-from-answer-dual", recordingStatusCallback: cx.webhookUrl("/webhooks/recording-status", { accountId, trigger: "auto" }),
          recordingStatusCallbackEvent: "in-progress completed absent", recordingStatusCallbackMethod: "POST",
        } : {}),
      };
      const targets = [
        ...numbers.map((n) => el("Number", {}, n)),
        ...clients.map((uid) => el("Client", {}, [
          el("Identity", {}, uid),
          el("Parameter", { name: "accountId", value: accountId }),
          ...(contact?.id ? [el("Parameter", { name: "contactId", value: contact.id })] : []),
          ...(contact ? [el("Parameter", { name: "contactName", value: contactName(contact, from).slice(0, 80) })] : []),
          ...(callSid ? [el("Parameter", { name: "parentCallSid", value: callSid })] : []),
        ])),
      ];
      return xml(reply, response([...(announce ? [el("Say", {}, rec.noticeText)] : []), el("Dial", dialAttrs, targets)]));
    });

    hooks.post("/webhooks/voicemail-greeting", async (req, reply) => {
      const v = await verify(req);
      if (!v) return forbidden(reply);
      const b = v.body;
      const callSid = req.query?.callSid || b.CallSid || null;
      const requested = req.query?.accountId ? String(req.query.accountId) : "";
      const accountId = requested ? await scopedAccount(requested, v.accountSid) : null;
      if (requested && !accountId) return forbidden(reply, "Invalid account scope");
      if (callSid && !(await callBelongs(callSid, accountId))) return forbidden(reply, "Invalid account scope");
      const dialStatus = b.DialCallStatus;
      if (callSid && accountId) {
        const answered = dialStatus === "completed";
        const sec = Number(b.DialCallDuration) || 0;
        await withTx(cx.pool, SYSTEM, (db) => repo.patchActivity(db, accountId, `call_${callSid}`, {
          columns: { status: answered ? "completed" : "missed", body: answered ? `Duration: ${M.formatCallDuration(sec)}. Status: completed.` : "Status: missed call." },
          data: { duration_seconds: sec },
        }));
        if (answered && sec > 0 && cx.billing) {
          const cred = await repo.getCredFor(cx.pool, cx.box, accountId);
          await cx.billing.recordCall(accountId, { callSid, seconds: sec, direction: "inbound", account: twilioAccountOf(cred) });
        }
      }
      if (dialStatus && !["no-answer", "busy", "failed", "canceled"].includes(dialStatus)) return xml(reply, response([]));
      return xml(reply, response([
        el("Say", {}, "Sorry we missed you. Please leave a message after the tone."),
        el("Record", { action: cx.webhookUrl("/webhooks/voicemail-recorded", { accountId, callSid }), maxLength: 120, playBeep: true }),
        el("Say", {}, "We didn't receive a recording. Goodbye."),
      ]));
    });

    hooks.post("/webhooks/voicemail-recorded", async (req, reply) => {
      const v = await verify(req);
      if (!v) return forbidden(reply);
      const b = v.body;
      const callSid = req.query?.callSid || b.CallSid || null;
      const requested = req.query?.accountId ? String(req.query.accountId) : "";
      const accountId = requested ? await scopedAccount(requested, v.accountSid) : null;
      if (!accountId) return forbidden(reply, "Invalid account scope");
      if (callSid && !(await callBelongs(callSid, accountId))) return forbidden(reply, "Invalid account scope");
      const sid = typeof b.RecordingSid === "string" && M.RECORDING_SID_RE.test(b.RecordingSid) ? b.RecordingSid : null;
      const secs = Number(b.RecordingDuration) || 0;
      await withTx(cx.pool, SYSTEM, async (db) => {
        if (sid) {
          await repo.upsertRecording(db, sid, {
            accountId, callSid, kind: "voicemail", trigger: "voicemail", status: "completed", direction: "inbound", fromNumber: b.From || null,
            durationSeconds: secs, channels: 1, twilioAccountSid: v.accountSid,
          });
        }
        const columns = { status: "voicemail", body: sid ? `Voicemail (${secs || "?"}s)` : "Recording unavailable" };
        const data = { voicemail_duration_seconds: secs, ...(sid ? { has_recording: true, last_recording_sid: sid, recording_kind: "voicemail" } : {}) };
        const existing = callSid ? await repo.getActivity(db, accountId, `call_${callSid}`) : null;
        if (existing) await repo.patchActivity(db, accountId, existing.id, { columns, data });
        else {
          const contact = await repo.findContactByPhone(db, accountId, b.From);
          await repo.insertActivity(db, {
            id: callSid ? `call_${callSid}` : newId(), sub_account_id: accountId, contact_id: contact?.id || null, type: callSid ? "call" : "voicemail",
            direction: "inbound", title: `Voicemail from ${b.From || "Unknown"}`, from_number: b.From || null, to_number: b.To || null, provider_sid: callSid,
            ...columns, data: { ...data, contact_name: contactName(contact, b.From || "") },
          }, { onConflict: "nothing" });
        }
      });
      if (callSid && secs > 0 && cx.billing) {
        const cred = await repo.getCredFor(cx.pool, cx.box, accountId);
        await cx.billing.recordCall(accountId, { callSid: `vm_${callSid}`, seconds: secs, direction: "inbound", account: twilioAccountOf(cred) });
      }
      return xml(reply, response([]));
    });

    /* ---- recordings ------------------------------------------------------------------------------------------------ */

    hooks.post("/webhooks/recording-status", async (req, reply) => {
      const v = await verify(req);
      if (!v) return forbidden(reply);
      const b = v.body;
      const requested = req.query?.accountId ? String(req.query.accountId) : "";
      const accountId = requested ? await scopedAccount(requested, v.accountSid) : null;
      if (!accountId) return forbidden(reply, "Invalid account scope");
      const sid = b.RecordingSid;
      if (!sid || !M.RECORDING_SID_RE.test(sid)) return reply.code(200).type("text/plain").send("ignored");
      const token = typeof req.headers["i-twilio-idempotency-token"] === "string" ? req.headers["i-twilio-idempotency-token"].slice(0, 200) : null;
      try {
        const out = await withTx(cx.pool, SYSTEM, async (db) => {
          if (token && !(await repo.rememberWebhook(db, "recording-status", token, { recording_sid: sid }))) return "duplicate";
          if (b.CallSid && !(await callBelongs(b.CallSid, accountId))) return "scope";
          const status = b.RecordingStatus || "completed";
          const prev = (await db.query("SELECT 1 FROM call_recordings WHERE recording_sid = $1", [sid])).rowCount;
          if (status === "absent" && !prev) return "ok";
          const trigger = ["manual", "auto"].includes(req.query?.trigger) ? req.query.trigger : b.RecordingSource === "StartCallRecordingAPI" ? "manual" : "auto";
          await repo.upsertRecording(db, sid, {
            accountId, callSid: b.CallSid || null, status, trigger, source: b.RecordingSource || null,
            channels: b.RecordingChannels ? Number(b.RecordingChannels) : undefined,
            durationSeconds: b.RecordingDuration !== undefined ? Number(b.RecordingDuration) : undefined,
            startedAt: b.RecordingStartTime, fromNumber: b.From, toNumber: b.To, twilioAccountSid: v.accountSid,
          });
          return status === "completed" ? "completed" : "ok";
        });
        if (out === "scope") return forbidden(reply, "Invalid account scope");
        if (out === "completed") {
          if (cx.billing && Number(b.RecordingDuration) > 0) {
            const cred = await repo.getCredFor(cx.pool, cx.box, accountId);
            await cx.billing.recordCallRecording(accountId, { recordingSid: sid, seconds: Number(b.RecordingDuration), account: twilioAccountOf(cred) });
          }
          return reply.code(200).type("text/plain").send("ok");
        }
        return reply.code(200).type("text/plain").send(out);
      } catch (err) {
        if (err?.code === "permission-denied") return forbidden(reply, "Invalid account scope");
        throw err;
      }
    });

    const notice = async (req, reply) => {
      let text = M.DEFAULT_NOTICE_TEXT;
      try {
        const id = req.query?.accountId ? String(req.query.accountId) : "";
        if (/^[A-Za-z0-9_-]{1,128}$/.test(id)) text = M.recordingSettings((await tenancy.getSubAccountDoc(cx.pool, id))?.settings).noticeText;
      } catch { /* the default wording */ }
      return xml(reply, response([el("Say", {}, text)]));
    };
    hooks.get("/webhooks/recording-notice", notice);
    hooks.post("/webhooks/recording-notice", notice);
  });
}

/**
 * Saves one incoming text on the conversation of the sub-account that owns the number (smsWebhooks.saveInboundSms):
 * finds or creates the contact, applies STOP / START, writes msg_<MessageSid> and the seen marker, records the
 * conversation number. One transaction; a second delivery of the same MessageSid is a no-op.
 * -> { duplicate: true } | { activityId, contactId, replyText }
 */
export async function saveInboundSms(cx, cred, { from, to, body = "", messageSid = null, attachments = [], receivedAt = null, recovered = null }) {
  const accountId = cred.sub_account_id;
  const isWhatsApp = String(from || "").startsWith("whatsapp:");
  const displayFrom = String(from || "").replace("whatsapp:", "").trim();
  return withTx(cx.pool, SYSTEM, async (db) => {
    if (messageSid) {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`sms:${messageSid}`]);
      if (await repo.inboundSeen(db, messageSid)) return { duplicate: true };
    }
    const nowIso = new Date().toISOString();
    const receivedIso = receivedAt && !Number.isNaN(Date.parse(receivedAt)) ? new Date(receivedAt).toISOString() : nowIso;
    const sub = await tenancy.getSubAccountDoc(db, accountId);
    const tail = M.tailOf(displayFrom);
    if (tail.length >= 7) await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`contact:${accountId}:${tail}`]);
    let contact = await repo.findContactByPhone(db, accountId, displayFrom);
    if (!contact && displayFrom) contact = await repo.contactTextedAt(db, accountId, displayFrom);
    if (contact && !contact.phone && displayFrom) {
      contact = await updateContact(db, { accountId, id: contact.id, actorUid: "system", source: "webhook", input: parseContactInput({ phone: displayFrom }) });
    }
    if (!contact) {
      contact = await insertContact(db, { accountId, agencyId: sub?.agency_id || null, actorUid: "system", source: "webhook",
        input: parseContactInput({ first_name: displayFrom, last_name: "", phone: displayFrom, source: isWhatsApp ? "WhatsApp" : "SMS" }) });
    }
    const name = contactName(contact, displayFrom);
    const channel = isWhatsApp ? "whatsapp" : "sms";
    const label = isWhatsApp ? "WhatsApp" : "SMS";

    // STOP / START first: Do Not Disturb is on before the inbound message starts "Customer replied" workflows.
    const custom = M.customOptOutWords(sub?.compliance?.a2p?.opt_out_keywords);
    const keyword = M.parseOptKeyword(body, { stopWords: custom });
    let replyText = null;
    if (keyword) {
      const next = M.applyOptKeyword(contact.dnd_settings, channel, keyword);
      const stamp = keyword === "stop" ? `${channel}_opted_out_at` : `${channel}_opted_in_at`;
      await db.query(
        `UPDATE contacts SET dnd_settings = $3::jsonb, extra = extra || jsonb_build_object($4::text, $5::text), updated_at = now(), version = version + 1,
                updated_by = 'system', updated_by_source = 'webhook' WHERE sub_account_id = $1 AND id = $2`,
        [accountId, contact.id, JSON.stringify(next), stamp, nowIso],
      );
      // a recovered STOP / START is applied, but no confirmation goes out hours later (confirm: false)
      replyText = recovered ? null : M.optConfirmationText(keyword, sub?.name || "");
      await db.query(
        "INSERT INTO messaging_opt_events (sub_account_id, contact_id, phone_digits, channel, keyword, body, message_sid) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [accountId, contact.id, M.digitsOf(displayFrom), channel, keyword, String(body).slice(0, 200), messageSid],
      );
      await repo.insertActivity(db, {
        id: newId(), sub_account_id: accountId, agency_id: sub?.agency_id || null, contact_id: contact.id, type: "note", direction: "internal", status: "completed",
        title: keyword === "stop" ? `${label} opt-out` : `${label} opt-in`,
        body: keyword === "stop"
          ? `${name || "The contact"} replied "${String(body).trim()}". Do Not Disturb is now on for ${label}; manual and automated ${label} messages are blocked.${replyText ? ` Confirmation sent: "${replyText}"` : ""}`
          : `${name || "The contact"} replied "${String(body).trim()}". Do Not Disturb for ${label} is now off.${replyText ? ` Confirmation sent: "${replyText}"` : ""}`,
        data: { contact_name: name, owner_email: "", sender_name: "System", visibility: "internal", automated: true, dnd_event: keyword },
        created_at: nowIso,
      });
    }

    const act = await repo.insertActivity(db, {
      id: messageSid ? `msg_${messageSid}` : newId(), sub_account_id: accountId, agency_id: sub?.agency_id || null, contact_id: contact.id,
      type: isWhatsApp ? "whatsapp" : "sms", direction: "inbound", status: "completed",
      title: `${isWhatsApp ? "WhatsApp" : attachments.length ? "MMS" : "SMS"} Received from ${displayFrom}`, body,
      from_number: from || null, to_number: to || null, provider_sid: messageSid,
      data: { contact_name: name, owner_email: "", ...(attachments.length ? { attachments } : {}), ...(keyword ? { opt_keyword: keyword } : {}),
        ...(recovered ? { recovered: true, recovered_at: recovered.at || nowIso } : {}) },
      created_at: receivedIso,
    }, { onConflict: "nothing" });
    if (!act) return { duplicate: true };
    if (messageSid) await repo.markInboundSeen(db, messageSid, accountId);
    // bulk SMS / WhatsApp "replied" counter (STOP / START are not replies)
    if (!keyword) await recordBulkReply(db, { accountId, contactId: contact.id, channel, now: Date.parse(receivedIso) || Date.now() });
    if (!isWhatsApp && to) {
      const value = M.conversationNumberValue({ ...(contact.extra || {}) }, { cred, number: to, source: "inbound_sms", at: receivedIso });
      if (value) await repo.setConversationNumber(db, accountId, contact.id, value);
    }
    return { activityId: act.id, contactId: contact.id, replyText };
  });
}
