/**
 * Hourly inbound SMS recovery on the VPS (functions/src/sms/inboundHealth.js smsInboundHealth + recoverMissedTexts).
 *
 *   runCheck(cx)            every Twilio account in twilio_credentials: its numbers as Twilio sees them; for each number
 *                           whose "A message comes in" URL is THIS server's /webhooks/sms-inbound, the inbound texts
 *                           since the last check (10 min overlap, younger than 3 min left to the webhook) that were never
 *                           saved are saved now (recovered: true: no workflows, AI replies or opt-out confirmations).
 *                           State per account in sms_inbound_health. Numbers still on Firebase ("elsewhere") are
 *                           Firebase's to recover; nothing here ever changes a number's webhooks (the Firebase check
 *                           repairs them; on the VPS that belongs to the phone-system owner).
 *   POST /callables/recoverMissedTexts { accountId, from, to } | { accountId, days }   admins: received + sent texts of
 *                           the sub-account's numbers in that period (Settings > Phone Numbers), re-runnable.
 *   startInboundHealth(cx)  the hourly timer (one worker at a time: advisory lock).
 */
import { withTx } from "../db/tx.js";

import { twilioAccountOf } from "../billing/hooks.js";
import * as repo from "./repo.js";
import * as M from "./model.js";
import { saveInboundSms } from "./webhooks.js";

export const OVERLAP_MS = 10 * 60 * 1000;
export const LAG_MS = 3 * 60 * 1000;
export const MAX_RECOVER_DAYS = 90;
export const MAX_PER_NUMBER = 500;
export const MAX_RANGE_DAYS = 400;
const DAY_MS = 86400000;
const SYSTEM = { type: "system", id: "sms_recovery", name: "Recovered from Twilio", source: "webhook" };
const TWILIO_STATUS = { delivered: "delivered", undelivered: "undelivered", failed: "failed", sent: "sent", sending: "sent", queued: "sent", accepted: "sent", read: "read" };

const isDefaultKey = (k) => String(k || "").startsWith("agency_default");
const sentAt = (m) => Date.parse(m.date_sent || m.date_created || "") || null;
const keysRefused = (err) => err?.status === 401 || err?.status === 403 || Number(err?.code) === 20003;

function numbersOf(creds) {
  const sms = new Set();
  const wa = new Set();
  for (const c of creds) {
    if (isDefaultKey(c.sub_account_id)) continue;
    for (const n of [c.default_number, ...(c.assigned_numbers || [])]) if (n) sms.add(String(n).replace(/^whatsapp:/, ""));
    if (c.whatsapp_number) wa.add(`whatsapp:${String(c.whatsapp_number).replace(/^whatsapp:/, "")}`);
  }
  return { sms: [...sms], wa: [...wa] };
}

async function mediaOf(client, accountSid, m) {
  const n = Number(m.num_media) || 0;
  if (!n) return [];
  const list = await client.listMessageMedia(m.sid).catch(() => []);
  return list.slice(0, 10).map((x, i) => {
    const ext = String(x.content_type || "").split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin";
    return { url: `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages/${m.sid}/Media/${x.sid}`, content_type: x.content_type || null, name: `attachment-${i + 1}.${ext}`, source: "twilio" };
  });
}

/** inboundHealth.recoverTexts: inbound texts to `to` in [since, until] never saved -> saved. -> { recovered: { acc: n }, seen } */
export async function recoverTexts(cx, client, accountSid, to, since, until, { onlyAccountId = null } = {}) {
  const list = await client.listMessages({ to, sentAfter: since, sentBefore: until + DAY_MS, limit: MAX_PER_NUMBER });
  const out = { recovered: {}, seen: 0 };
  for (const m of list) {
    if (m.direction !== "inbound") continue;
    const t = sentAt(m);
    if (!t || t < since || t > until) continue;
    out.seen += 1;
    if (await repo.inboundSeen(cx.pool, m.sid)) continue;
    const cred = await repo.routeInbound(cx.pool, cx.box, accountSid, m.to, m.from);
    if (!cred?.sub_account_id || isDefaultKey(cred.sub_account_id)) continue;
    if (onlyAccountId && cred.sub_account_id !== onlyAccountId) continue;
    const attachments = await mediaOf(client, accountSid, m);
    const saved = await saveInboundSms(cx, cred, { from: m.from, to: m.to, body: m.body || "", messageSid: m.sid, attachments, receivedAt: new Date(t).toISOString(), recovered: { at: new Date().toISOString() } });
    if (saved.duplicate) continue;
    out.recovered[cred.sub_account_id] = (out.recovered[cred.sub_account_id] || 0) + 1;
    if (cx.billing) await cx.billing.recordInboundSms(cred.sub_account_id, { sid: m.sid, body: m.body || "", isWhatsApp: String(m.from || "").startsWith("whatsapp:"), mediaCount: attachments.length, account: twilioAccountOf(cred) });
  }
  return out;
}

/** inboundHealth.recoverSentTexts (manual only): sent texts to existing contacts that are not in the thread. */
export async function recoverSentTexts(cx, client, accountId, from, since, until) {
  const list = await client.listMessages({ from, sentAfter: since, sentBefore: until + DAY_MS, limit: MAX_PER_NUMBER });
  const out = { sent: 0, already: 0, skipped: 0 };
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
  for (const m of list) {
    if (!String(m.direction || "").startsWith("outbound")) continue;
    const t = sentAt(m);
    if (!t || t < since || t > until) continue;
    if (await repo.inboundSeen(cx.pool, m.sid)) { out.already += 1; continue; }
    if ((await cx.pool.query("SELECT 1 FROM activities WHERE provider_sid = $1 LIMIT 1", [m.sid])).rowCount) { out.already += 1; continue; }
    const to = String(m.to || "").replace(/^whatsapp:/, "");
    const contact = await repo.findContactByPhone(cx.pool, accountId, to);
    if (!contact) { out.skipped += 1; continue; }
    const logged = await cx.pool.query(
      `SELECT 1 FROM activities WHERE sub_account_id = $1 AND contact_id = $2 AND direction = 'outbound' AND type IN ('sms', 'whatsapp')
          AND created_at BETWEEN $3 AND $4 AND lower(regexp_replace(coalesce(body, ''), '\\s+', ' ', 'g')) = $5 LIMIT 1`,
      [accountId, contact.id, new Date(t - 600000).toISOString(), new Date(t + 600000).toISOString(), norm(m.body)],
    );
    if (logged.rowCount) { out.already += 1; continue; }
    const isWa = String(m.from || "").startsWith("whatsapp:");
    const media = Number(m.num_media) > 0;
    await withTx(cx.pool, SYSTEM, async (db) => {
      await repo.insertActivity(db, {
        id: `msg_${m.sid}`, sub_account_id: accountId, contact_id: contact.id, type: isWa ? "whatsapp" : "sms", direction: "outbound",
        status: TWILIO_STATUS[m.status] || "sent", title: `${isWa ? "WhatsApp" : media ? "MMS" : "SMS"} Sent to ${to}`, body: m.body || "",
        from_number: m.from, to_number: m.to, provider_sid: m.sid,
        data: { contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || to, owner_email: "", sender_name: "Recovered from Twilio", recovered: true, recovered_at: new Date().toISOString() },
        created_at: new Date(t).toISOString(),
      }, { onConflict: "nothing" });
      await repo.markInboundSeen(db, m.sid, accountId);
    });
    out.sent += 1;
  }
  return out;
}

async function checkAccount(cx, accountSid, creds, now) {
  const prev = (await cx.pool.query("SELECT * FROM sms_inbound_health WHERE account_sid = $1", [accountSid])).rows[0] || null;
  const cred = creds.find((c) => c.auth_token || (c.api_key_sid && c.api_secret));
  const save = (fields) => cx.pool.query(
    `INSERT INTO sms_inbound_health (account_sid, checked_at, error, numbers, updated_at) VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (account_sid) DO UPDATE SET checked_at = EXCLUDED.checked_at, error = EXCLUDED.error, numbers = EXCLUDED.numbers, updated_at = now()`,
    [accountSid, new Date(now).toISOString(), fields.error, JSON.stringify(fields.numbers ?? prev?.numbers ?? {})],
  );
  if (!cred) return { accountSid, error: "no_keys" };
  const client = cx.twilioFor(cred);
  let live;
  try {
    live = await client.listIncomingNumbers({ limit: 500 });
  } catch (err) {
    const error = keysRefused(err) ? "keys_refused" : "unreachable";
    await save({ error });
    return { accountSid, error };
  }
  const ours = cx.webhookUrl("/webhooks/sms-inbound");
  const { sms, wa } = numbersOf(creds);
  const numbers = {};
  const recovered = {};
  for (const key of [...sms, ...wa]) {
    const isWa = key.startsWith("whatsapp:");
    const digits = M.digitsOf(key.replace(/^whatsapp:/, ""));
    const ln = isWa ? null : live.find((n) => M.digitsOf(n.phone_number) === digits);
    let state = "ok";
    let host = null;
    if (!isWa) {
      if (!ln) state = "missing";
      else {
        try { host = ln.sms_url ? new URL(ln.sms_url).host : null; } catch { host = null; }
        state = ours && String(ln.sms_url || "").split("?")[0] === ours ? "ok" : "elsewhere";
      }
    } else if (!(await cx.pool.query("SELECT 1 FROM phone_number_assignments WHERE account_sid = $1 AND digits = $2 AND is_whatsapp AND webhook_target = 'vps' LIMIT 1", [accountSid, digits]).catch(() => ({ rowCount: 0 }))).rowCount) {
      state = "elsewhere"; // a WhatsApp sender's inbound URL is not visible here: recovered only when marked as cut over
    }
    const before = prev?.numbers?.[key] || {};
    const entry = { state, url_host: host, checked_until: before.checked_until || null };
    if (state === "ok") {
      const until = now - LAG_MS;
      if (!before.checked_until) entry.checked_until = new Date(until).toISOString();
      else {
        try {
          const r = await recoverTexts(cx, client, accountSid, key, Date.parse(before.checked_until) - OVERLAP_MS, until);
          for (const [acc, n] of Object.entries(r.recovered)) recovered[acc] = (recovered[acc] || 0) + n;
          entry.checked_until = new Date(until).toISOString();
        } catch (err) {
          cx.log?.(`[sms-recovery] ${accountSid} ${key}: ${err.message}`);
        }
      }
    }
    numbers[key] = entry;
  }
  await save({ error: null, numbers });
  const total = Object.values(recovered).reduce((a, b) => a + b, 0);
  return { accountSid, numbers: Object.keys(numbers).length, recovered: total, byAccount: recovered };
}

/** One hourly pass over every Twilio account. -> [{ accountSid, numbers, recovered } | { accountSid, error }] */
export async function runCheck(cx, { now = Date.now(), log = () => {} } = {}) {
  const { rows } = await cx.pool.query("SELECT DISTINCT account_sid FROM twilio_credentials WHERE account_sid ~* '^AC[0-9a-f]{32}$'");
  const out = [];
  for (const { account_sid: sid } of rows) {
    const creds = await repo.credsByAccountSid(cx.pool, cx.box, sid);
    const r = await checkAccount({ ...cx, log }, sid, creds, now).catch((err) => ({ accountSid: sid, error: err.message }));
    if (r.recovered) log(`[smsInboundHealth] ERROR ${r.recovered} text(s) reached Twilio but not the CRM; recovered now. The webhook missed them: check /webhooks/sms-inbound. ${JSON.stringify({ accountSid: sid, recovered: r.byAccount })}`);
    out.push(r);
  }
  return out;
}

export function startInboundHealth(cx, { everyMs = 60 * 60 * 1000, log = () => {} } = {}) {
  let stopped = false;
  let timer = null;
  const tick = async () => {
    const c = await cx.pool.connect().catch(() => null);
    if (c) {
      try {
        const { rows } = await c.query("SELECT pg_try_advisory_lock(hashtext('sms_inbound_health')) AS ok");
        if (rows[0].ok) {
          try {
            const r = await runCheck(cx, { log });
            log(`[smsInboundHealth] ${r.map((x) => `${x.accountSid}: ${x.error || `${x.numbers} numbers, ${x.recovered} recovered`}`).join("; ") || "no Twilio accounts"}`);
          } finally {
            await c.query("SELECT pg_advisory_unlock(hashtext('sms_inbound_health'))");
          }
        }
      } catch (err) {
        log(`[smsInboundHealth] failed: ${err.message}`);
      } finally {
        c.release();
      }
    }
    if (!stopped) timer = setTimeout(tick, everyMs);
  };
  timer = setTimeout(tick, 60000);
  return { stop() { stopped = true; clearTimeout(timer); } };
}

/** recoveryPeriod -> { fromMs, toMs } or throws a message. */
export function recoveryPeriod(d, now = Date.now()) {
  let fromMs;
  let toMs;
  if (d.from || d.to) {
    fromMs = Date.parse(d.from);
    toMs = Date.parse(d.to);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) throw new Error("Pick a From and a To date.");
  } else {
    const days = Math.min(Math.max(Math.floor(Number(d.days) || 30), 1), MAX_RECOVER_DAYS);
    toMs = now;
    fromMs = now - days * DAY_MS;
  }
  toMs = Math.min(toMs, now - LAG_MS);
  if (fromMs > toMs) throw new Error("The From date must be before the To date.");
  if (fromMs < now - MAX_RANGE_DAYS * DAY_MS) throw new Error(`Twilio keeps texts for about 400 days. Pick a From date after ${new Date(now - MAX_RANGE_DAYS * DAY_MS).toISOString().slice(0, 10)}.`);
  return { fromMs, toMs };
}

export function inboundHealthRoutes(api, { HttpError, guard, cx }) {
  api.post("/callables/recoverMissedTexts", async (req) => {
    const d = req.body || {};
    if (isDefaultKey(d.accountId)) throw new HttpError(400, "invalid-argument", "Open a sub-account to recover its texts.");
    const ctx = await guard(req, d.accountId, { module: "conversations", action: "edit", admin: true });
    let period;
    try { period = recoveryPeriod(d); } catch (err) { throw new HttpError(400, "invalid-argument", err.message); }
    const cred = await repo.getCredExact(cx.pool, cx.box, ctx.accountId);
    if (!cred?.account_sid || (!cred.auth_token && !(cred.api_key_sid && cred.api_secret))) throw new HttpError(412, "failed-precondition", "Twilio is not connected for this sub-account.");
    const client = cx.twilioFor(cred);
    const { sms, wa } = numbersOf([cred]);
    const targets = [...sms, ...wa];
    const out = { numbers: targets.length, received: 0, sent: 0, already: 0, skipped: 0, from: new Date(period.fromMs).toISOString(), to: new Date(period.toMs).toISOString() };
    try {
      for (const t of targets) {
        const r = await recoverTexts(cx, client, cred.account_sid, t, period.fromMs, period.toMs, { onlyAccountId: ctx.accountId });
        out.received += r.recovered[ctx.accountId] || 0;
      }
      for (const t of targets) {
        const r = await recoverSentTexts(cx, client, ctx.accountId, t, period.fromMs, period.toMs);
        out.sent += r.sent;
        out.already += r.already;
        out.skipped += r.skipped;
      }
    } catch (err) {
      if (keysRefused(err)) throw new HttpError(412, "failed-precondition", "Twilio refused the saved keys. Update them in Settings > Phone first.");
      throw new HttpError(503, "unavailable", "Twilio could not be reached. Try again in a few minutes.");
    }
    return out;
  });
}


