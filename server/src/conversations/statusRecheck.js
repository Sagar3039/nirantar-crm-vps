/**
 * Stuck "sent" texts (master plan Phase 0.6, docs/vps/DB_SAFETY.md "SMS status re-check"): a Twilio delivery receipt
 * (POST /webhooks/sms-status) can get lost - the callback URL was down, a webhook was pointed elsewhere, a number moved.
 * The message then shows "sent" for ever. This worker asks Twilio for the status of every outbound SMS / WhatsApp text
 * still "sent" more than 2 hours after it was sent, and applies the answer exactly as the status webhook would
 * (status only moves forward, error code stored, bulk counters, STOP 21610 -> opt-out, refund of a failed
 * platform-paid message).
 *
 *   every 2 hours   texts of the last 3 days       at most 500 a run
 *   nightly (02:00) texts of the last 30 days      at most 5,000 a run
 * A text is asked about at most once per 20 hours and at most 5 times (data.status_checks / status_checked_at); after
 * that it keeps "sent" (Twilio itself never got a receipt from the carrier).
 *
 * Rate: one request at a time per Twilio account, at most 5 a second (Twilio allows far more; this keeps the worker
 * gentle on shared accounts). A 429 / 20429 from Twilio stops that account for this run; anything else is recorded on
 * the message (data.status_check_error) and the run goes on.
 * SMS_STATUS_RECHECK=off turns the timer off.
 */
import { withTx } from "../db/tx.js";
import * as repo from "./repo.js";
import * as M from "./model.js";
import { recordBulkDelivery } from "./bulkStats.js";
import { recordSmsUnsubscribed } from "./optOut.js";
import { noteDelivery } from "./smsHygiene.js";

export const RECHECK = Object.freeze({
  afterMs: 2 * 3600 * 1000,
  everyMs: 2 * 3600 * 1000,
  recheckAfterMs: 20 * 3600 * 1000,
  maxChecks: 5,
  perSecond: 5,
  regular: { lookbackDays: 3, limit: 500 },
  nightly: { lookbackDays: 30, limit: 5000, hour: 2 },
});

const SYSTEM = { type: "system", id: "twilio", name: "Twilio status re-check", source: "status_recheck" };

/**
 * The texts to ask about, oldest first: outbound SMS / WhatsApp through Twilio (SM / MM sids), status "sent", sent
 * more than afterMs ago and within lookbackDays, not asked in the last recheckAfterMs, asked fewer than maxChecks times.
 */
export async function stuckSentMessages(db, { now = new Date(), lookbackDays = RECHECK.regular.lookbackDays, limit = RECHECK.regular.limit, afterMs = RECHECK.afterMs } = {}) {
  const { rows } = await db.query(
    `SELECT id, sub_account_id, provider_sid, type, status, from_number, to_number, data, created_at
       FROM activities
      WHERE type IN ('sms', 'whatsapp') AND direction = 'outbound' AND status = 'sent'
        AND provider_sid ~ '^(SM|MM)[0-9a-fA-F]{32}$'
        AND coalesce(data->>'provider', 'twilio') = 'twilio'
        AND created_at < $1::timestamptz - make_interval(secs => $2 / 1000.0)
        AND created_at > $1::timestamptz - make_interval(days => $3)
        AND coalesce((data->>'status_checks')::int, 0) < $4
        AND (data->>'status_checked_at' IS NULL OR (data->>'status_checked_at')::timestamptz < $1::timestamptz - make_interval(secs => $5 / 1000.0))
      ORDER BY created_at, id
      LIMIT $6`,
    [now.toISOString(), afterMs, lookbackDays, RECHECK.maxChecks, RECHECK.recheckAfterMs, limit],
  );
  return rows;
}

const isRateLimited = (err) => err?.status === 429 || String(err?.code) === "20429";

/**
 * One run. -> { checked, updated, byStatus: { delivered, undelivered, failed, ... }, errors, skippedAccounts }
 * opts: now, mode ("regular" | "nightly"), sleep (tests), perSecond, log
 */
export async function recheckStuckSms(cx, { now = new Date(), mode = "regular", perSecond = RECHECK.perSecond, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} } = {}) {
  const window = RECHECK[mode] || RECHECK.regular;
  const rows = await stuckSentMessages(cx.pool, { now, lookbackDays: window.lookbackDays, limit: window.limit });
  const out = { mode, candidates: rows.length, checked: 0, updated: 0, byStatus: {}, errors: 0, skippedAccounts: [] };
  if (!rows.length) return out;
  // credentials per sub-account, then one queue per Twilio account (paced, sequential)
  const credOf = new Map();
  const queues = new Map();
  for (const r of rows) {
    if (!credOf.has(r.sub_account_id)) credOf.set(r.sub_account_id, await repo.getCredFor(cx.pool, cx.box, r.sub_account_id).catch(() => null));
    const cred = credOf.get(r.sub_account_id);
    const key = cred?.account_sid || `none:${r.sub_account_id}`;
    if (!queues.has(key)) queues.set(key, { cred, rows: [] });
    queues.get(key).rows.push(r);
  }
  const gap = Math.ceil(1000 / Math.max(perSecond, 0.1));
  await Promise.all([...queues.entries()].map(async ([key, q]) => {
    if (!q.cred?.account_sid) {
      for (const r of q.rows) await stamp(cx, r, { error: "No Twilio account is connected to this sub-account any more." }, now);
      out.errors += q.rows.length;
      return;
    }
    let client;
    try { client = cx.twilioFor(q.cred); } catch (err) {
      out.errors += q.rows.length;
      out.skippedAccounts.push(`${key}: ${err.message}`);
      return;
    }
    for (const [i, r] of q.rows.entries()) {
      if (i) await sleep(gap);
      let msg;
      try {
        msg = await client.fetchMessage(r.provider_sid);
      } catch (err) {
        if (isRateLimited(err)) { out.skippedAccounts.push(`${key}: rate limited by Twilio`); return; }
        out.errors++;
        await stamp(cx, r, { error: String(err?.message || err).slice(0, 300) }, now);
        continue;
      }
      out.checked++;
      const changed = await applyStatus(cx, r, msg, now);
      if (changed) {
        out.updated++;
        out.byStatus[changed] = (out.byStatus[changed] || 0) + 1;
      }
    }
  }));
  log(`[sms-recheck] ${mode}: ${out.candidates} stuck, ${out.checked} asked, ${out.updated} updated ${JSON.stringify(out.byStatus)}${out.errors ? `, ${out.errors} errors` : ""}${out.skippedAccounts.length ? `; ${out.skippedAccounts.join("; ")}` : ""}`);
  return out;
}

/** Notes the check on the message (and why it failed) without changing its status. */
async function stamp(cx, r, { error = null } = {}, now = new Date()) {
  await withTx(cx.pool, SYSTEM, (db) => repo.patchActivity(db, r.sub_account_id, r.id, {
    data: { status_checked_at: now.toISOString(), status_checks: (Number(r.data?.status_checks) || 0) + 1, status_check_error: error },
  }));
}

/** Twilio's answer -> the message, as POST /webhooks/sms-status does. -> the new status, or null (unchanged). */
async function applyStatus(cx, r, msg, now = new Date()) {
  const status = String(msg?.status || "");
  const errorCode = msg?.error_code ?? null;
  const result = await withTx(cx.pool, SYSTEM, async (db) => {
    const act = await repo.getActivity(db, r.sub_account_id, r.id, { forUpdate: true });
    if (!act) return null;
    const check = { status_checked_at: now.toISOString(), status_checks: (Number(act.data?.status_checks) || 0) + 1, status_check_error: null, status_check_twilio: status || null };
    const patch = M.twilioStatusPatch({ status: act.status, from_number: act.from_number, ...act.data }, { status, errorCode, from: msg?.from || null }, now.toISOString());
    if (!patch || !patch.status) {
      await repo.patchActivity(db, act.sub_account_id, act.id, { data: { ...(patch?.data || {}), ...check } });
      return null;
    }
    const { data, ...columns } = patch;
    if (errorCode && msg?.error_message) data.error_message = String(msg.error_message).slice(0, 300);
    await repo.patchActivity(db, act.sub_account_id, act.id, { columns, data: { ...data, ...check, status_source: "recheck" } });
    await recordBulkDelivery(db, act, status, errorCode);
    await noteDelivery(db, act, status, errorCode);
    if (M.isUnsubscribedError(errorCode) && act.type !== "whatsapp" && act.to_number) {
      await recordSmsUnsubscribed(db, { accountId: act.sub_account_id, phone: act.to_number, sender: act.from_number || null, messageSid: act.provider_sid });
    }
    return { status: columns.status, accountId: act.sub_account_id, sid: act.provider_sid };
  });
  if (result && cx.billing && ["failed", "undelivered"].includes(result.status)) {
    await cx.billing.refundFailedMessage(result.accountId, result.sid, result.status).catch(() => {});
  }
  return result?.status || null;
}

/** Worker timer: every 2 hours, the first run after 02:00 (server time zone, Asia/Kolkata) each day is the nightly one. */
export function startStatusRecheck(cx, { env = process.env, everyMs = RECHECK.everyMs, firstMs = 5 * 60 * 1000, log = () => {} } = {}) {
  if (String(env.SMS_STATUS_RECHECK || "").toLowerCase() === "off") return { stop() {} };
  let stopped = false;
  let timer = null;
  let nightlyDay = null;
  const tick = async () => {
    const c = await cx.pool.connect().catch(() => null);
    if (c) {
      try {
        const { rows } = await c.query("SELECT pg_try_advisory_lock(hashtext('sms_status_recheck')) AS ok");
        if (rows[0].ok) {
          try {
            const now = new Date();
            const day = now.toDateString();
            const nightly = now.getHours() >= RECHECK.nightly.hour && nightlyDay !== day;
            if (nightly) nightlyDay = day;
            await recheckStuckSms(cx, { mode: nightly ? "nightly" : "regular", log });
          } finally {
            await c.query("SELECT pg_advisory_unlock(hashtext('sms_status_recheck'))");
          }
        }
      } catch (err) {
        log(`[sms-recheck] failed: ${err.message}`);
      } finally {
        c.release();
      }
    }
    if (!stopped) timer = setTimeout(tick, everyMs);
  };
  timer = setTimeout(tick, firstMs);
  timer.unref?.();
  return { stop() { stopped = true; clearTimeout(timer); } };
}
