/**
 * Texts sent to the CRM's Twilio numbers are never silently lost. Every hour, for every Twilio account in
 * TwilioCredentials (smsInboundHealth):
 *
 *   1. Addresses: every number the CRM uses must send its texts and calls to the CRM's own webhooks. One that points at
 *      a wrong address of ours, nowhere, or Twilio's demo reply is re-pointed (lib/twilioWebhooks.js). One that points
 *      at another system is left alone and its sub-account's admins are told (weekly) that its texts don't arrive here.
 *   2. Recovery: Twilio's own message log is compared with what was saved. A text that reached Twilio but not the CRM
 *      (wrong address, webhook down or crashed, signature refused) is saved now (smsWebhooks.saveInboundSms with
 *      `recovered`), at the time it was sent, without starting workflows or auto-replies; the admins are told how many,
 *      and an ERROR log alerts the platform owner that the webhook missed texts.
 *   3. Keys: when Twilio refuses the stored keys, the admins are told (daily) that texts and calls have stopped.
 *
 * A text is recovered once only: the webhook and the recovery both leave a SmsInboundSeen marker, so a conversation
 * someone deleted does not come back. A number's first check only starts its clock; older texts are recovered on
 * request (recoverMissedTexts, Settings > Phone Numbers).
 *
 * State per Twilio account: SmsInboundHealth/<AccountSid> (server only)
 *   { checked_at, error, numbers: { "+1555...": { state: "ok" | "repaired" | "elsewhere", url_host, checked_until } } }
 */
require("../lib/admin"); // sets up the Firebase app: a function deployed from this module loads only this module
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onCall, HttpsError } = require("firebase-functions/v2/https");

const HEALTH = "SmsInboundHealth";
const OVERLAP_MS = 10 * 60 * 1000; // each check looks back a little before the last one ended
const LAG_MS = 3 * 60 * 1000; // texts younger than this are the webhook's to save; the next check looks at them
const MAX_RECOVER_DAYS = 90;
const MAX_PER_NUMBER = 500;

const deps = {
  db: () => require("../lib/admin").db,
  twilio: () => require("twilio"),
  hooks: () => require("../lib/twilioWebhooks"),
  inbound: () => require("../smsWebhooks"),
  routeFor: (...a) => require("../lib/credentialsStore").getTwilioCredDocForInbound(...a),
  notify: () => require("../lib/notify"),
  logger: () => require("firebase-functions/logger"),
  now: () => Date.now(),
};

const digits = (v) => String(v || "").replace(/\D/g, "");
const isAgencyKey = (key) => String(key || "").startsWith("agency_default");
const hostOf = (url) => { try { return new URL(String(url)).host; } catch { return ""; } };
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const week = (ms) => `${new Date(ms).getUTCFullYear()}w${Math.floor((ms - Date.UTC(new Date(ms).getUTCFullYear(), 0, 1)) / (7 * 86400000))}`;

function clientFor(cred) {
  const twilio = deps.twilio();
  if (cred?.api_key_sid && cred?.api_secret) {
    return twilio(cred.api_key_sid.trim(), cred.api_secret.trim(), { accountSid: cred.account_sid.trim(), timeout: 15000 });
  }
  if (cred?.auth_token) return twilio(cred.account_sid.trim(), cred.auth_token.trim(), { timeout: 15000 });
  return null;
}

const authRefused = (err) => err?.status === 401 || err?.status === 403 || err?.code === 20003;

/** The numbers each credential record uses: { "+1555...": [cred, ...] } (SMS numbers and WhatsApp senders). */
function numbersOf(creds) {
  const out = new Map();
  const add = (n, cred) => {
    const k = String(n || "").replace(/^whatsapp:/, "").trim();
    if (!digits(k)) return;
    if (!out.has(k)) out.set(k, []);
    if (!out.get(k).includes(cred)) out.get(k).push(cred);
  };
  for (const c of creds) {
    add(c.default_number, c);
    for (const n of c.assigned_numbers || []) add(n, c);
  }
  return out;
}

const whatsappSenders = (creds) => [...new Set(creds.map((c) => String(c.whatsapp_number || "").replace(/^whatsapp:/, "").trim()).filter((n) => digits(n)))];

/** The sub-accounts whose admins hear about `number` (agency default records have no sub-account of their own). */
const ownersOf = (credsForNumber) => [...new Set((credsForNumber || []).map((c) => c.sub_account_id).filter((id) => id && !isAgencyKey(id)))];

async function tell(accountIds, entry, dedupe) {
  const notify = deps.notify();
  let n = 0;
  for (const accountId of accountIds) {
    try {
      const snap = await deps.db().collection("SubAccount").doc(accountId).get();
      const sub = snap.exists ? snap.data() : null;
      if (!sub) continue;
      const people = await notify.subAccountManagers(accountId, sub);
      const written = await notify.notifyMany(people, {
        type: "connection_lost",
        ...entry,
        link: entry.link || `/account/${accountId}/settings-account?tab=phone`,
        sub_account_id: accountId, sub_account_name: sub.name || "", agency_id: sub.agency_id || null,
      }, `${dedupe}_${accountId}`);
      n += written.length;
    } catch (err) {
      console.warn("[smsInboundHealth] notice not written:", err?.message);
    }
  }
  return n;
}

/** Media of one Twilio message as the webhook stores it (conversations/helpers.twilioMediaAttachments). */
async function mediaOf(client, accountSid, message) {
  if (!(Number(message.numMedia) > 0)) return [];
  try {
    const list = await client.messages(message.sid).media.list({ limit: 10 });
    return list.map((m, i) => {
      const type = String(m.contentType || "application/octet-stream");
      return {
        url: `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages/${message.sid}/Media/${m.sid}`,
        content_type: type, name: `attachment-${i + 1}.${(type.split("/")[1] || "bin").split(";")[0]}`, source: "twilio",
      };
    });
  } catch {
    return [];
  }
}

/**
 * Saves the inbound texts to `to` (a number, or "whatsapp:+...") sent after `sinceMs` that were never saved here.
 * `onlyAccountId`: recover only texts that belong to this sub-account. -> { recovered: { [accountId]: n }, seen }
 */
async function recoverTexts(client, accountSid, to, sinceMs, untilMs, { onlyAccountId = null } = {}) {
  const inbound = deps.inbound();
  const out = { recovered: {}, seen: 0 };
  const messages = await client.messages.list({ to, dateSentAfter: new Date(sinceMs), dateSentBefore: new Date(untilMs + 86400000), limit: MAX_PER_NUMBER });
  for (const m of messages) {
    if (m.direction !== "inbound") continue;
    const at = new Date(m.dateSent || m.dateCreated || 0).getTime();
    if (!at || at < sinceMs || at > untilMs) continue;
    if (await inbound.inboundSeen(m.sid)) { out.seen += 1; continue; }
    const cred = await deps.routeFor(accountSid, m.to, m.from);
    if (!cred?.sub_account_id || isAgencyKey(cred.sub_account_id)) continue;
    if (onlyAccountId && cred.sub_account_id !== onlyAccountId) continue;
    const saved = await inbound.saveInboundSms({
      cred, from: m.from, to: m.to, body: m.body || "", messageSid: m.sid,
      attachments: await mediaOf(client, accountSid, m), numMedia: m.numMedia, recovered: { at },
    });
    if (!saved.duplicate) out.recovered[cred.sub_account_id] = (out.recovered[cred.sub_account_id] || 0) + 1;
  }
  return out;
}

const TWILIO_STATUS = { delivered: "delivered", undelivered: "undelivered", failed: "failed", sent: "sent", sending: "sent", queued: "sent", accepted: "sent", read: "read" };
const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
const LOGGED_WINDOW_MS = 10 * 60 * 1000;

/** True when the CRM already shows a text like this one: same contact, outbound, same words, within 10 minutes. */
async function alreadyLogged(accountId, contactId, body, at, cache) {
  if (!cache.has(contactId)) {
    const snap = await deps.db().collection("Activity").where("contact_id", "==", contactId).limit(2000).get();
    cache.set(contactId, snap.docs.map((d) => d.data()).filter((a) => a.sub_account_id === accountId && a.direction === "outbound"));
  }
  const words = norm(body);
  return cache.get(contactId).some((a) => norm(a.description) === words && Math.abs(Date.parse(a.created_date || 0) - at) <= LOGGED_WINDOW_MS);
}

/**
 * The other side of the conversation: texts the sub-account's numbers SENT in the period (from Twilio, another system,
 * or a CRM send that never logged its Twilio id) that Conversations doesn't show. Only texts to someone who is a
 * contact of the sub-account (so internal staff alerts never become conversations); a text the CRM already logged
 * (by its Twilio id, or the same words to the same contact within 10 minutes) is skipped. Saved as outbound Activity
 * msg_<sid>, recovered: true, at the time it was sent; never billed, never starts anything.
 * -> { recovered: { [accountId]: n }, seen, skipped }
 */
async function recoverSentTexts(client, accountSid, from, sinceMs, untilMs, { onlyAccountId = null } = {}) {
  const db = deps.db();
  const inbound = deps.inbound();
  const out = { recovered: {}, seen: 0, skipped: 0 };
  const cache = new Map();
  const messages = await client.messages.list({ from, dateSentAfter: new Date(sinceMs), dateSentBefore: new Date(untilMs + 86400000), limit: MAX_PER_NUMBER });
  for (const m of messages) {
    if (!String(m.direction || "").startsWith("outbound")) continue;
    const at = new Date(m.dateSent || m.dateCreated || 0).getTime();
    if (!at || at < sinceMs || at > untilMs) continue;
    if (await inbound.inboundSeen(m.sid)) { out.seen += 1; continue; }
    if (!(await db.collection("Activity").where("provider_sid", "==", m.sid).limit(1).get()).empty) { out.seen += 1; continue; }
    const cred = await deps.routeFor(accountSid, m.from, m.to);
    const accountId = cred?.sub_account_id;
    if (!accountId || isAgencyKey(accountId)) continue;
    if (onlyAccountId && accountId !== onlyAccountId) continue;
    const isWhatsApp = String(m.from || "").startsWith("whatsapp:");
    const toNumber = String(m.to || "").replace(/^whatsapp:/, "").trim();
    const contact = await inbound.findContactDocByPhone(accountId, toNumber);
    if (!contact) { out.skipped += 1; continue; }
    if (await alreadyLogged(accountId, contact.id, m.body, at, cache)) { out.seen += 1; continue; }
    const c = contact.data();
    const attachments = await mediaOf(client, accountSid, m);
    const nowIso = new Date(deps.now()).toISOString();
    await db.collection("Activity").doc(`msg_${m.sid}`).set({
      type: isWhatsApp ? "whatsapp" : "sms",
      title: `${isWhatsApp ? "WhatsApp" : attachments.length ? "MMS" : "SMS"} Sent to ${toNumber}`,
      description: m.body || "",
      ...(attachments.length ? { attachments } : {}),
      contact_id: contact.id,
      contact_name: `${c.first_name || ""} ${c.last_name || ""}`.trim() || toNumber,
      sub_account_id: accountId,
      owner_email: "",
      sender_name: "Recovered from Twilio",
      status: TWILIO_STATUS[m.status] || "sent",
      provider_sid: m.sid,
      direction: "outbound",
      from_number: m.from || null,
      to_number: m.to || null,
      recovered: true,
      recovered_at: nowIso,
      created_date: new Date(at).toISOString(),
      updated_date: nowIso,
    });
    await db.collection(inbound.SEEN_COLLECTION).doc(m.sid).set({ sub_account_id: accountId, at: nowIso, expires_at: new Date(deps.now() + 120 * 86400000) })
      .catch(() => null);
    out.recovered[accountId] = (out.recovered[accountId] || 0) + 1;
  }
  return out;
}

/** The state of one live number after any repair: "ok" | "repaired" | "elsewhere". */
function numberState(live, repairedNumbers) {
  if (repairedNumbers.includes(live.phoneNumber)) return "repaired";
  const want = deps.hooks().numberWebhooks().smsUrl;
  return String(live.smsUrl || "").trim() === want ? "ok" : "elsewhere";
}

/** One Twilio account: repair addresses, recover missed texts, tell people. Never throws. */
async function checkAccount(accountSid, creds, { now = deps.now() } = {}) {
  const db = deps.db();
  const ref = db.collection(HEALTH).doc(accountSid);
  const prev = (await ref.get()).data() || {};
  const byNumber = numbersOf(creds);
  const report = { accountSid, numbers: byNumber.size, repaired: [], elsewhere: [], recovered: {}, error: null };
  const usable = creds.find((c) => c.auth_token || (c.api_key_sid && c.api_secret));
  const client = usable ? clientFor(usable) : null;
  if (!client || !byNumber.size) return report;

  let live;
  try {
    live = await client.incomingPhoneNumbers.list({ limit: 500 });
  } catch (err) {
    report.error = authRefused(err) ? "keys_refused" : "unreachable";
    if (report.error === "keys_refused" && prev.error !== "keys_refused") {
      await tell(ownersOf(creds), {
        title: "Twilio refused your keys: texts and calls stopped",
        body: "Twilio no longer accepts the Account SID and Auth Token saved in Settings > Phone. Texts and calls can't be sent, and replies can't be checked, until they are updated.",
      }, `sms_keys_${accountSid}_${day(now)}`);
    }
    await ref.set({ checked_at: new Date(now).toISOString(), error: report.error }, { merge: true });
    return report;
  }

  const hooks = deps.hooks();
  const fix = await hooks.repairNumberWebhooks(client, live, [...byNumber.keys()]);
  report.repaired = fix.repaired;
  // The browser dialer's TwiML App(s) on this account: outgoing calls must reach voiceOutbound too.
  for (const appSid of new Set(creds.map((c) => c.twiml_app_sid).filter(Boolean))) await hooks.repairVoiceApp(client, appSid);
  const numbers = { ...(prev.numbers || {}) };
  const until = now - LAG_MS;
  for (const [number, owners] of byNumber) {
    const n = live.find((x) => digits(x.phoneNumber) === digits(number));
    const before = numbers[number] || {};
    if (!n) { numbers[number] = { ...before, state: "missing" }; continue; }
    const state = numberState(n, fix.repaired);
    if (state === "elsewhere") {
      report.elsewhere.push(number);
      await tell(ownersOf(owners), {
        title: `Texts to ${number} don't reach the CRM`,
        body: `Twilio sends this number's texts to ${hostOf(n.smsUrl) || "another address"}, not to the CRM, so replies to it don't show in Conversations. Point it at the CRM in Settings > Phone Numbers (Sync webhooks) if this number should be used here.`,
      }, `sms_elsewhere_${digits(number)}_${week(now)}`);
    }
    let checkedUntil = before.checked_until || null;
    if (state !== "elsewhere") {
      if (!checkedUntil) {
        checkedUntil = new Date(until).toISOString(); // first check: start the clock (older texts: recoverMissedTexts)
      } else {
        try {
          const got = await recoverTexts(client, accountSid, n.phoneNumber, Date.parse(checkedUntil) - OVERLAP_MS, until);
          for (const [id, k] of Object.entries(got.recovered)) report.recovered[id] = (report.recovered[id] || 0) + k;
          checkedUntil = new Date(until).toISOString();
        } catch (err) {
          console.warn(`[smsInboundHealth] ${number}: message log not read:`, err?.message);
        }
      }
    }
    numbers[number] = { state, url_host: hostOf(n.smsUrl), checked_until: checkedUntil };
  }

  // WhatsApp senders on this account: the same recovery (their address is set on the WhatsApp sender, not here).
  for (const wa of whatsappSenders(creds)) {
    const key = `whatsapp:${wa}`;
    const before = numbers[key] || {};
    try {
      if (before.checked_until) {
        const got = await recoverTexts(client, accountSid, key, Date.parse(before.checked_until) - OVERLAP_MS, until);
        for (const [id, k] of Object.entries(got.recovered)) report.recovered[id] = (report.recovered[id] || 0) + k;
      }
      numbers[key] = { state: "ok", checked_until: new Date(until).toISOString() };
    } catch (err) {
      console.warn(`[smsInboundHealth] ${key}: message log not read:`, err?.message);
    }
  }

  const total = Object.values(report.recovered).reduce((a, b) => a + b, 0);
  if (total) {
    deps.logger().error(`[smsInboundHealth] ${total} text(s) reached Twilio but not the CRM; recovered now. The webhook missed them: check smsInbound.`, { accountSid, recovered: report.recovered });
    for (const [accountId, k] of Object.entries(report.recovered)) {
      await tell([accountId], {
        title: `${k} missed text${k === 1 ? "" : "s"} recovered`,
        body: `${k === 1 ? "A text" : `${k} texts`} reached your Twilio number but not the CRM at first. ${k === 1 ? "It is" : "They are"} now in Conversations, at the time ${k === 1 ? "it was" : "they were"} sent. Nothing was sent back automatically, so reply if needed.`,
        link: `/account/${accountId}/conversations`,
      }, `sms_recovered_${accountSid}_${now}`);
    }
  }
  if (report.repaired.length) deps.logger().warn(`[smsInboundHealth] Re-pointed ${report.repaired.join(", ")} at the CRM's webhooks.`, { accountSid });

  await ref.set({ checked_at: new Date(now).toISOString(), error: null, numbers }, { merge: false });
  return report;
}

/** Every Twilio account in TwilioCredentials, grouped by Account SID: [[accountSid, [cred, ...]], ...]. */
async function accounts() {
  const snap = await deps.db().collection("TwilioCredentials").get();
  const groups = new Map();
  for (const d of snap.docs) {
    const c = { id: d.id, ...d.data() };
    const sid = String(c.account_sid || "").trim();
    if (!/^AC[0-9a-f]{32}$/i.test(sid)) continue;
    if (!groups.has(sid)) groups.set(sid, []);
    groups.get(sid).push(c);
  }
  return [...groups.entries()];
}

async function runCheck({ now = deps.now() } = {}) {
  const reports = [];
  for (const [sid, creds] of await accounts()) {
    try {
      reports.push(await checkAccount(sid, creds, { now }));
    } catch (err) {
      console.error(`[smsInboundHealth] ${sid.slice(0, 8)}… check failed:`, err?.message);
    }
  }
  return reports;
}

const smsInboundHealth = onSchedule({ schedule: "every 60 minutes", maxInstances: 1, timeoutSeconds: 540, retryCount: 0 }, async () => {
  const reports = await runCheck();
  const summary = reports.map((r) => `${r.accountSid.slice(0, 8)}… ${r.numbers} numbers${r.error ? ` (${r.error})` : ""}${r.repaired.length ? `, re-pointed ${r.repaired.length}` : ""}${r.elsewhere.length ? `, ${r.elsewhere.length} elsewhere` : ""}${Object.keys(r.recovered).length ? `, recovered ${Object.values(r.recovered).reduce((a, b) => a + b, 0)}` : ""}`);
  console.log(`[smsInboundHealth] ${summary.join(" | ") || "no Twilio accounts"}`);
});

/**
 * recoverMissedTexts({ accountId, from, to }) -> { numbers, received, sent, already, skipped, from, to }
 * A sub-account admin (or the agency owner / platform admin) picks a period; Twilio's message log for the
 * sub-account's numbers in that period is compared with Conversations, and BOTH sides that are missing come back:
 * texts the numbers received (recoverTexts) and texts they sent (recoverSentTexts). `from` / `to` are ISO times (the
 * browser sends the start of the first day and the end of the last day in the user's own time zone); `days` (older
 * screens) means the last N days. Texts saved once are skipped, so a run that stops half-way can simply run again.
 */
const MAX_RANGE_DAYS = 400; // Twilio keeps the message log for about 400 days

function recoveryPeriod(data, now) {
  if (data?.from || data?.to) {
    const fromMs = Date.parse(String(data.from || ""));
    const toMs = Math.min(Date.parse(String(data.to || "")), now - LAG_MS);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) throw new HttpsError("invalid-argument", "Pick a From and a To date.");
    if (fromMs >= toMs) throw new HttpsError("invalid-argument", "The From date must be before the To date.");
    if (fromMs < now - MAX_RANGE_DAYS * 86400000) throw new HttpsError("invalid-argument", `Twilio keeps texts for about ${MAX_RANGE_DAYS} days. Pick a From date after ${new Date(now - MAX_RANGE_DAYS * 86400000).toISOString().slice(0, 10)}.`);
    return { fromMs, toMs };
  }
  const days = Math.min(MAX_RECOVER_DAYS, Math.max(1, Math.floor(Number(data?.days) || 30)));
  return { fromMs: now - days * 86400000, toMs: now - LAG_MS };
}

const recoverMissedTexts = onCall({ timeoutSeconds: 540 }, async (request) => {
  const { requireAccountAccess, requireSubAccountAdmin, isAgencyDefaultKey } = require("../lib/guard");
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  if (isAgencyDefaultKey(accountId)) throw new HttpsError("invalid-argument", "Open a sub-account to recover its texts.");
  await requireSubAccountAdmin(request, accountId);
  const now = deps.now();
  const { fromMs, toMs } = recoveryPeriod(request.data, now);
  const cred = await require("../lib/credentialsStore").getTwilioCredDocExact(accountId);
  if (!cred?.account_sid) throw new HttpsError("failed-precondition", "Twilio is not connected for this sub-account.");
  const client = clientFor(cred);
  if (!client) throw new HttpsError("failed-precondition", "Twilio is not connected for this sub-account.");
  const accountSid = cred.account_sid.trim();
  const owned = [...numbersOf([cred]).keys()];
  const targets = [...owned, ...whatsappSenders([cred]).map((n) => `whatsapp:${n}`)];
  const result = { numbers: targets.length, received: 0, sent: 0, already: 0, skipped: 0, from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };
  try {
    await deps.hooks().repairNumberWebhooks(client, await client.incomingPhoneNumbers.list({ limit: 500 }), owned);
    // Received first: a person who only texted in becomes a contact, so the texts sent back to them come too.
    for (const number of targets) {
      const got = await recoverTexts(client, accountSid, number, fromMs, toMs, { onlyAccountId: accountId });
      result.received += got.recovered[accountId] || 0;
      result.already += got.seen;
    }
    for (const number of targets) {
      const got = await recoverSentTexts(client, accountSid, number, fromMs, toMs, { onlyAccountId: accountId });
      result.sent += got.recovered[accountId] || 0;
      result.already += got.seen;
      result.skipped += got.skipped;
    }
  } catch (err) {
    if (authRefused(err)) throw new HttpsError("failed-precondition", "Twilio refused the saved keys. Update them in Settings > Phone first.");
    console.error("[recoverMissedTexts] failed:", err?.message);
    throw new HttpsError("unavailable", "Twilio could not be reached. Try again in a few minutes.");
  }
  if (result.received || result.sent) {
    deps.logger().warn(`[recoverMissedTexts] ${accountId}: recovered ${result.received} received and ${result.sent} sent text(s), ${result.from.slice(0, 10)} to ${result.to.slice(0, 10)}.`);
  }
  return result;
});

module.exports = { smsInboundHealth, recoverMissedTexts, runCheck, checkAccount, recoverTexts, recoverSentTexts, recoveryPeriod, numbersOf, deps, HEALTH, OVERLAP_MS, LAG_MS };
