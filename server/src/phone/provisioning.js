/**
 * Phone System provisioning on the VPS: what the API may change at Twilio and how (numbers' webhooks, the browser
 * dialer's TwiML App and API key, numbers bought / released). Port of functions/src/twilioCredentials.js,
 * twilioNumbers.js and lib/twilioWebhooks.js, plus number search / purchase / release (not in the Firebase version).
 *
 * The write gate (every Twilio change goes through it):
 *   1. TWILIO_WRITES=on in the API environment (config.twilioWrites; never on in staging: NODE_ENV=staging),
 *   2. PUBLIC_BASE_URL is an https address without /staging,
 *   3. the sub-account is served from PostgreSQL (backend_config.pg_accounts, or "*"): a number of a sub-account that
 *      still runs on Firebase is never touched, even on a shared Twilio account,
 *   4. the number is not also owned by a sub-account that still runs on Firebase.
 * Without it, the database side still works (assign, default, ...) and the answer says why Twilio was not changed.
 * Every change is written to twilio_change_log (before -> after).
 */
import { createPhoneClient } from "./twilioRest.js";
import { classifyUrl, messagingServiceIssue, numberPlan, vpsVoiceAppUrl } from "./webhookConfig.js";
import * as repo from "../conversations/repo.js";
import { digitsOf } from "../conversations/model.js";

export const APP_NAME_PREFIX = "Nirantar CRM";
export const KEY_NAME = "Nirantar CRM - Browser Dialer";

/** The REST client for provisioning: the Auth Token when stored (keys / subaccounts need it), else the API key. */
export function phoneClient(cx, cred) {
  return (cx.phoneClientFor || ((c) => createPhoneClient({
    accountSid: c.account_sid, authToken: c.auth_token || null, apiKeySid: c.api_key_sid || null, apiSecret: c.api_secret || null, fetchImpl: cx.fetchImpl,
  })))(cred);
}

/** backend_config.pg_accounts -> { all, ids } (the sub-accounts the web app serves from PostgreSQL). */
export async function vpsAccounts(db) {
  const { rows } = await db.query("SELECT pg_accounts FROM backend_config WHERE id = 'default'");
  const list = (rows[0]?.pg_accounts || []).map(String);
  return { all: list.includes("*"), ids: new Set(list.filter((x) => x !== "*")) };
}
export const isVps = (set, id) => Boolean(id && (set.all || set.ids.has(id)));

/** null when the API may change Twilio for this sub-account, else the reason (shown to the admin). */
export async function writeBlock(cx, accountId, set = null) {
  if (!cx.twilioWrites) return "Automatic Twilio changes are switched off on this server (TWILIO_WRITES). The number was saved here, but its webhooks were not changed at Twilio.";
  const base = String(cx.publicBase || "");
  if (!/^https:\/\//.test(base) || /\/staging(\/|$)/.test(base)) return "This server has no public https address for Twilio (PUBLIC_BASE_URL), so Twilio was not changed.";
  const s = set || (await vpsAccounts(cx.pool));
  if (!isVps(s, accountId)) return "This sub-account still runs on the old system (Firebase), so its numbers are left as they are at Twilio.";
  return null;
}

export async function logChange(db, { accountId = null, accountSid = null, action, target = null, before = null, after = null, actor = null }) {
  await db.query(
    "INSERT INTO twilio_change_log (sub_account_id, account_sid, action, target, before, after, actor) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    [accountId, accountSid, action, target, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, actor],
  );
}

const numberSnapshot = (n) => ({ sid: n?.sid, phone_number: n?.phone_number, sms_url: n?.sms_url || null, sms_method: n?.sms_method || null, status_callback: n?.status_callback || null, voice_url: n?.voice_url || null, voice_method: n?.voice_method || null });

/** Other sub-accounts (same Twilio account) that have this number, and whether each runs on the VPS. */
export async function otherOwners(db, accountSid, number, accountId, set) {
  const { rows } = await db.query(
    "SELECT DISTINCT sub_account_id FROM phone_number_assignments WHERE account_sid = $1 AND digits = $2 AND sub_account_id <> $3",
    [accountSid, digitsOf(number), accountId],
  );
  return rows.map((r) => ({ id: r.sub_account_id, vps: isVps(set, r.sub_account_id) }));
}

/** Messaging Services of an account and their member numbers (PN sid -> service), read once per check. */
export async function messagingServiceMap(client) {
  const map = new Map();
  let services = [];
  try { services = await client.listMessagingServices(); } catch { return map; } // an API key without Messaging access: unknown
  for (const s of services) {
    let nums = [];
    try { nums = await client.listServiceNumbers(s.sid); } catch { continue; }
    for (const n of nums) map.set(n.sid, s);
  }
  return map;
}

/**
 * Points one Twilio number at the VPS (mode "assign": every field; "repair": only safe fields; "repoint": also
 * Firebase addresses) and reports Messaging Service problems (never changes the service).
 * -> { state: ok | repaired | firebase | elsewhere | messaging_service | blocked, changed, warning, messaging_service }
 */
export async function configureNumber(cx, { accountId, cred, number, mode = "assign", actor = null, client = null, services = null, force = false }) {
  const c = client || phoneClient(cx, cred);
  const plan = numberPlan(number, cx.publicBase, mode, { force });
  let state = plan.state;
  let changed = false;
  if (plan.patch) {
    await c.updateNumber(number.sid, plan.patch);
    changed = true;
    await logChange(cx.pool, { accountId, accountSid: cred.account_sid, action: mode === "assign" ? "configure_number" : mode, target: number.phone_number, before: numberSnapshot(number), after: plan.patch, actor });
    if (state === "needs_repair") state = "repaired";
  }
  const svcMap = services || (await messagingServiceMap(c));
  const svc = svcMap.get(number.sid) || null;
  const issue = messagingServiceIssue(svc, cx.publicBase);
  if (issue && (state === "ok" || state === "repaired")) state = "messaging_service";
  if (["ok", "repaired", "messaging_service"].includes(state)) {
    await cx.pool.query("UPDATE phone_number_assignments SET webhook_target = 'vps', updated_at = now() WHERE sub_account_id = $1 AND digits = $2", [accountId, digitsOf(number.phone_number)]);
  }
  const warning = issue?.message
    || (state === "elsewhere" ? `Twilio sends texts to ${number.phone_number} to another system (${plan.detail.sms_host}). The CRM left it unchanged; point it here only if nothing else uses it.` : null)
    || (state === "firebase" ? `${number.phone_number} still points at the old system (Firebase). The cutover's repoint step moves it.` : null);
  return { state, changed, warning, messaging_service: svc ? { sid: svc.sid, name: svc.friendly_name || svc.sid, defers_to_number: svc.use_inbound_webhook_on_number === true } : null, detail: plan.detail };
}

/** Saves the last check of each number (phone_webhook_health) for the badge and the status page. */
export async function saveHealth(db, accountId, accountSid, phoneNumber, state, detail = {}) {
  await db.query(
    `INSERT INTO phone_webhook_health (sub_account_id, digits, phone_number, account_sid, state, detail, checked_at) VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (sub_account_id, digits) DO UPDATE SET phone_number = EXCLUDED.phone_number, account_sid = EXCLUDED.account_sid, state = EXCLUDED.state, detail = EXCLUDED.detail, checked_at = now()`,
    [accountId, digitsOf(phoneNumber), phoneNumber, accountSid, state, JSON.stringify(detail || {})],
  );
}

/** The numbers a sub-account owns (default first, then assigned). */
export const ownedNumbers = (cred) => [...new Set([cred?.default_number, ...(cred?.assigned_numbers || [])].filter(Boolean))];

/**
 * Live state of the sub-account's numbers (getTwilioNumbers + repairWebhooks): lists the Twilio account's numbers,
 * caches them, checks (and with the write gate open, repairs) the owned ones, and the TwiML App.
 * -> { all, assigned, available, defaultNumber, receiving: { number: state }, warnings: { number: text }, blocked }
 */
export async function liveNumbers(cx, { accountId, cred, actor = null, repair = true }) {
  const client = phoneClient(cx, cred);
  const live = await client.listNumbers({ pageSize: 1000 });
  const all = live.map((n) => ({ sid: n.sid, phone_number: n.phone_number, friendly_name: n.friendly_name, capabilities: n.capabilities || null }));
  const own = cred.sub_account_id === accountId;
  if (own) await cx.pool.query("UPDATE twilio_credentials SET phone_numbers = $2::jsonb, updated_at = updated_at WHERE cred_key = $1", [accountId, JSON.stringify(all.map(({ sid, phone_number, friendly_name }) => ({ sid, phone_number, friendly_name })))]);
  const owned = ownedNumbers(cred);
  const set = await vpsAccounts(cx.pool);
  const blocked = await writeBlock(cx, accountId, set);
  const receiving = {};
  const warnings = {};
  const services = await messagingServiceMap(client);
  for (const num of owned) {
    const n = live.find((x) => digitsOf(x.phone_number) === digitsOf(num));
    if (!n) {
      receiving[num] = "missing";
      warnings[num] = `${num} is no longer in this Twilio account.`;
      await saveHealth(cx.pool, accountId, cred.account_sid, num, "missing");
      continue;
    }
    const others = await otherOwners(cx.pool, cred.account_sid, num, accountId, set);
    const mayWrite = repair && !blocked && !others.some((o) => !o.vps);
    let r;
    if (mayWrite) r = await configureNumber(cx, { accountId, cred, number: n, mode: "repair", actor, client, services });
    else {
      const plan = numberPlan(n, cx.publicBase, "repair");
      const issue = messagingServiceIssue(services.get(n.sid), cx.publicBase);
      r = { state: plan.state === "needs_repair" ? "needs_repair" : issue && plan.state === "ok" ? "messaging_service" : plan.state, warning: issue?.message || null, detail: plan.detail };
    }
    receiving[num] = r.state;
    if (r.warning) warnings[num] = r.warning;
    await saveHealth(cx.pool, accountId, cred.account_sid, num, r.state, { ...r.detail, messaging_service: r.messaging_service || null });
  }
  if (repair && !blocked && own && cred.twiml_app_sid) await checkVoiceApp(cx, { accountId, cred, client, actor }).catch(() => null);
  const assigned = owned;
  const available = all.filter((x) => !owned.some((n) => digitsOf(n) === digitsOf(x.phone_number)));
  return { all, assigned, available, defaultNumber: cred.default_number || owned[0] || null, receiving, warnings, blocked };
}

/** The TwiML App's Voice URL -> the VPS when it is empty / demo / ours elsewhere (repairVoiceApp). Shared apps: see ensureVoiceApp. */
export async function checkVoiceApp(cx, { accountId, cred, client = null, actor = null, mode = "repair" }) {
  const c = client || phoneClient(cx, cred);
  const app = await c.fetchApplication(cred.twiml_app_sid);
  const want = vpsVoiceAppUrl(cx.publicBase);
  const kind = classifyUrl(app.voice_url, cx.publicBase);
  if (app.voice_url === want && String(app.voice_method || "POST").toUpperCase() === "POST") return { state: "ok" };
  const ok = mode === "repoint" ? ["empty", "demo", "vps_other", "firebase", "vps"] : ["empty", "demo", "vps_other", "vps"];
  if (!ok.includes(kind)) return { state: kind === "firebase" ? "firebase" : "elsewhere", voice_url: app.voice_url };
  await c.updateApplication(cred.twiml_app_sid, { VoiceUrl: want, VoiceMethod: "POST" });
  await logChange(cx.pool, { accountId, accountSid: cred.account_sid, action: mode === "repoint" ? "repoint" : "voice_app", target: cred.twiml_app_sid, before: { voice_url: app.voice_url }, after: { voice_url: want }, actor });
  return { state: "repaired" };
}

/**
 * The browser dialer for this sub-account: an API key (created once, its secret is only shown at creation) and a
 * TwiML App of ITS OWN pointing at /webhooks/voice-outbound. An app shared with another sub-account (same AP sid on
 * another credentials row) is never repointed: a new app "Nirantar CRM - <sub-account id>" is created / reused.
 * -> { api_key_sid, twiml_app_sid, created: [..] }  (stored in twilio_credentials)
 */
export async function ensureVoice(cx, { accountId, cred, actor = null, forceKey = false }) {
  const client = phoneClient(cx, cred);
  const created = [];
  const patch = {};
  if (forceKey || !cred.api_key_sid || !cred.api_secret) {
    if (!cred.auth_token) throw Object.assign(new Error("Creating the dialer's API key needs the Twilio Auth Token."), { statusCode: 412, code: "failed-precondition" });
    const key = await client.createKey(KEY_NAME);
    patch.api_key_sid = key.sid;
    patch.api_secret = key.secret;
    created.push("api_key");
    await logChange(cx.pool, { accountId, accountSid: cred.account_sid, action: "api_key", target: key.sid, after: { friendly_name: KEY_NAME }, actor });
  }
  const want = vpsVoiceAppUrl(cx.publicBase);
  let appSid = cred.twiml_app_sid || null;
  if (appSid) {
    const { rows } = await cx.pool.query("SELECT cred_key FROM twilio_credentials WHERE twiml_app_sid = $1 AND account_sid = $2 AND cred_key <> $3", [appSid, cred.account_sid, accountId]);
    if (rows.length) appSid = null; // shared: leave it to the others
    else {
      const r = await checkVoiceApp(cx, { accountId, cred: { ...cred, twiml_app_sid: appSid }, client, actor, mode: "repoint" }).catch((e) => ({ state: "error", error: e.message }));
      if (r.state === "elsewhere" || r.state === "error") appSid = null;
    }
  }
  if (!appSid) {
    const name = `${APP_NAME_PREFIX} - ${accountId}`;
    const existing = (await client.listApplications(name)).find((a) => a.friendly_name === name);
    if (existing) {
      if (existing.voice_url !== want) await client.updateApplication(existing.sid, { VoiceUrl: want, VoiceMethod: "POST" });
      appSid = existing.sid;
    } else {
      const app = await client.createApplication({ FriendlyName: name, VoiceUrl: want, VoiceMethod: "POST" });
      appSid = app.sid;
      created.push("twiml_app");
    }
    await logChange(cx.pool, { accountId, accountSid: cred.account_sid, action: "voice_app", target: appSid, before: { previous: cred.twiml_app_sid || null }, after: { voice_url: want }, actor });
  }
  patch.twiml_app_sid = appSid;
  await repo.upsertTwilioCredDoc(cx.pool, cx.box, cred.id, { sub_account_id: accountId, ...patch });
  return { api_key_sid: patch.api_key_sid || cred.api_key_sid, twiml_app_sid: appSid, created };
}
