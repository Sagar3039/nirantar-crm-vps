/**
 * Inbound call handling TwiML for the VPS voice webhooks (conversations/webhooks.js voice-inbound and
 * voicemail-greeting, plus phone/voiceWebhooks.js): who rings and how, business hours, the phone menu, whisper,
 * voicemail greeting and missed-call text-back. The decisions are in routingModel.js (pure).
 *
 *   callTakers(cx, accountId, sub)        people who may take calls here (assigned / agency owner, Make calls, not suspended)
 *   inboundTwiml(cx, call)                the TwiML for a call to a number: menu, after hours, or the first ring leg
 *   ringLegTwiml(cx, call, legs, index)   one ring step (sequential / round robin) or everyone at once
 *   voicemailTwiml(cx, call, settings)    greeting (spoken or recorded) + <Record>, or "no voicemail" + hang up
 *   missedCallTextBack(cx, call)          the text to a caller whose call was missed (once per call, DND respected)
 */
import { withTx } from "../db/tx.js";
import * as tenancy from "../repo/tenancy.js";
import { staffCan } from "../conversations/access.js";
import * as repo from "../conversations/repo.js";
import * as M from "../conversations/model.js";
import { el, response } from "../conversations/twilio.js";
import { createWorkflowSmsService } from "../conversations/workflowSms.js";
import { buildLegs, callSettings, isOpenAt } from "./routingModel.js";
import { automatedSendsOff } from "../workflows/services.js";

const AGENCY_OWNER_ROLES = ["agency_owner", "agency_admin", "admin", "owner"];
const SYSTEM = { type: "system", id: "twilio", name: "Twilio", source: "webhook" };

export async function callTakers(cx, accountId, sub) {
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

const recordAttrs = (cx, accountId, autoRecord) => (autoRecord ? {
  record: "record-from-answer-dual", recordingStatusCallback: cx.webhookUrl("/webhooks/recording-status", { accountId, trigger: "auto" }),
  recordingStatusCallbackEvent: "in-progress completed absent", recordingStatusCallbackMethod: "POST",
} : {});

/** The round-robin start for this call (and moves it on by one), per route key. */
async function nextRoundRobin(db, accountId, key) {
  const { rows } = await db.query(
    `INSERT INTO call_routing_state (sub_account_id, route_key, next_index) VALUES ($1, $2, 1)
     ON CONFLICT (sub_account_id, route_key) DO UPDATE SET next_index = call_routing_state.next_index + 1, updated_at = now()
     RETURNING next_index - 1 AS start`,
    [accountId, key],
  );
  return rows[0]?.start || 0;
}

/**
 * call: { accountId, sub, cred, callSid, from, to, contact, rec (recording settings), announce, autoRecord }.
 * legs: [{ clients, numbers }]. index: which leg rings now. Saves the ring plan on the call so the next step
 * (/webhooks/voice-route-next) continues it.
 */
export function ringLegTwiml(cx, call, legs, index, settings, { simultaneous = false } = {}) {
  const { accountId, callSid } = call;
  const leg = legs[index];
  const last = index >= legs.length - 1;
  const voicemailUrl = cx.webhookUrl("/webhooks/voicemail-greeting", { accountId, from: call.from, callSid });
  if (!leg) return response([el("Redirect", {}, voicemailUrl)]);
  const action = simultaneous || last ? voicemailUrl : cx.webhookUrl("/webhooks/voice-route-next", { accountId, callSid, step: index + 1 });
  const whisper = settings.routing.whisper.enabled ? cx.webhookUrl("/webhooks/call-whisper", { accountId, callSid }) : null;
  // Who picked up, for the call and agent reports.
  const answered = callSid ? { statusCallbackEvent: "answered", statusCallback: cx.webhookUrl("/webhooks/call-answered", { accountId, callSid }) } : {};
  const dialAttrs = { timeout: simultaneous ? settings.timeout : settings.routing.ring_seconds_each, action, ...recordAttrs(cx, accountId, call.autoRecord) };
  const name = call.contactName ? String(call.contactName).slice(0, 80) : null;
  const targets = [
    ...leg.numbers.map((n) => el("Number", { ...(whisper ? { url: whisper } : {}), ...answered }, n)),
    ...leg.clients.map((uid) => el("Client", { ...(whisper ? { url: whisper } : {}), ...answered }, [
      el("Identity", {}, uid),
      el("Parameter", { name: "accountId", value: accountId }),
      ...(call.contactId ? [el("Parameter", { name: "contactId", value: call.contactId })] : []),
      ...(name ? [el("Parameter", { name: "contactName", value: name })] : []),
      ...(callSid ? [el("Parameter", { name: "parentCallSid", value: callSid })] : []),
    ])),
  ];
  return response([...(call.sayFirst || []), el("Dial", dialAttrs, targets)]);
}

/** Saves the ring plan of a call (sequential / round robin) on its activity: data.ring_plan = { legs }. */
async function savePlan(cx, accountId, callSid, legs) {
  if (!callSid) return;
  await withTx(cx.pool, SYSTEM, (db) => repo.patchActivity(db, accountId, `call_${callSid}`, { data: { ring_plan: { legs } } })).catch(() => null);
}

/** Rings `users` (or everyone) + `numbers` with the sub-account's ring mode. routeKey: the round-robin counter. */
export async function ringTwiml(cx, call, settings, { users = settings.routing.users, numbers = settings.routing.forward_numbers, routeKey = "main" } = {}) {
  const takers = await callTakers(cx, call.accountId, call.sub);
  const mainNumber = call.cred?.default_number || call.cred?.assigned_numbers?.[0] || null;
  const mode = settings.routing.mode;
  const start = mode === "round_robin" ? await nextRoundRobin(cx.pool, call.accountId, routeKey) : 0;
  const legs = buildLegs({ takers, to: call.to, mainNumber, mode, users, numbers, start });
  if (!legs.length) return response([...(call.sayFirst || []), el("Redirect", {}, cx.webhookUrl("/webhooks/voicemail-greeting", { accountId: call.accountId, from: call.from, callSid: call.callSid }))]);
  if (mode !== "simultaneous") await savePlan(cx, call.accountId, call.callSid, legs);
  return ringLegTwiml(cx, call, legs, 0, settings, { simultaneous: mode === "simultaneous" });
}

/**
 * The answer to a call to a number, after the call activity is saved: after-hours handling, the phone menu
 * (<Gather>), or ringing. The recording notice (when the policy wants it and someone will ring) is spoken first.
 */
export async function inboundTwiml(cx, call) {
  const settings = callSettings(call.sub?.settings, { timezone: call.sub?.timezone });
  const notice = call.announce && call.rec?.noticeText ? [el("Say", {}, call.rec.noticeText)] : [];
  const r = settings.routing;
  if (!isOpenAt(r.business_hours, call.now || new Date())) {
    const msg = r.after_hours.message ? [el("Say", {}, r.after_hours.message)] : [];
    await markRoute(cx, call, "after_hours");
    if (r.after_hours.action === "forward" && r.after_hours.number) {
      return response([...msg, ...notice, el("Dial", { timeout: settings.timeout, action: cx.webhookUrl("/webhooks/voicemail-greeting", { accountId: call.accountId, from: call.from, callSid: call.callSid }), ...recordAttrs(cx, call.accountId, call.autoRecord) }, [el("Number", {}, r.after_hours.number)])]);
    }
    return response([...msg, el("Redirect", {}, cx.webhookUrl("/webhooks/voicemail-greeting", { accountId: call.accountId, from: call.from, callSid: call.callSid, reason: "after_hours" }))]);
  }
  if (r.ivr.enabled) {
    const action = cx.webhookUrl("/webhooks/voice-ivr", { accountId: call.accountId, callSid: call.callSid, from: call.from });
    return response([
      el("Gather", { input: "dtmf", numDigits: 1, timeout: r.ivr.timeout_s, action, method: "POST" }, [el("Say", {}, r.ivr.greeting)]),
      el("Redirect", {}, `${action}&attempt=1`),
    ]);
  }
  return ringTwiml(cx, { ...call, sayFirst: notice }, settings);
}

async function markRoute(cx, call, route) {
  if (!call.callSid) return;
  await withTx(cx.pool, SYSTEM, (db) => repo.patchActivity(db, call.accountId, `call_${call.callSid}`, { data: { route } })).catch(() => null);
}

/** Voicemail: the recorded greeting (<Play>) or the spoken one, then <Record>; voicemail off -> a goodbye. */
export function voicemailTwiml(cx, { accountId, callSid }, settings) {
  if (!settings.voicemail_enabled) return response([el("Say", {}, "Sorry, no one is available to take your call. Goodbye."), el("Hangup")]);
  return response([
    settings.voicemail_audio_url ? el("Play", {}, settings.voicemail_audio_url) : el("Say", {}, settings.voicemail_text),
    el("Record", { action: cx.webhookUrl("/webhooks/voicemail-recorded", { accountId, callSid }), maxLength: 120, playBeep: true }),
    el("Say", {}, "We didn't receive a recording. Goodbye."),
  ]);
}

/**
 * Missed-call text-back (GoHighLevel "Missed call text back"): when switched on, one text per missed call to the
 * caller, from the number they called (if it is this sub-account's), with merge tags. Skipped for browser callers,
 * contacts with SMS Do Not Disturb, and calls already texted (idempotency key missed_call_text:<CallSid>).
 * -> { sent: boolean, reason? }
 */
export async function missedCallTextBack(cx, { accountId, callSid, from, to }) {
  const sub = await tenancy.getSubAccountDoc(cx.pool, accountId);
  const settings = callSettings(sub?.settings);
  if (!settings.missed_text) return { sent: false, reason: "off" };
  if (automatedSendsOff(cx.env || process.env)) return { sent: false, reason: "automated_sends_off" }; // staging never texts real callers
  if (!callSid || !from || /^client:/i.test(from) || M.tailOf(from).length < 7) return { sent: false, reason: "no_caller" };
  const cred = await repo.getCredFor(cx.pool, cx.box, accountId);
  if (!cred?.account_sid) return { sent: false, reason: "no_twilio" };
  const contact = await repo.findContactByPhone(cx.pool, accountId, from);
  if (contact && M.isChannelDnd(contact, "sms")) return { sent: false, reason: "dnd" };
  const sender = to && M.isOwnNumber(cred, to) ? String(to).trim() : null;
  const message = M.renderMergeTags(settings.missed_text_message, { contact: contact || { phone: from }, location: { name: sub?.name || "", phone: sub?.phone || "", email: sub?.email || "" } }).trim();
  if (!message) return { sent: false, reason: "empty" };
  try {
    const r = await createWorkflowSmsService(cx).send({ accountId, contactId: contact?.id || null, to: from, from: sender, message, idempotencyKey: `missed_call_text:${callSid}`, workflow: { id: "missed_call_text_back", name: "Missed call text-back" } });
    await withTx(cx.pool, SYSTEM, (db) => repo.patchActivity(db, accountId, `call_${callSid}`, { data: { missed_text_sent: true, missed_text_sid: r?.id || null } })).catch(() => null);
    return { sent: !r?.repeated, sid: r?.id || null, repeated: Boolean(r?.repeated) };
  } catch (err) {
    return { sent: false, reason: "error", error: err.message };
  }
}
