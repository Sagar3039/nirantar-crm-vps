/**
 * msg91Webhook - MSG91 delivery reports -> message status (public HTTPS endpoint).
 *
 * URL (shown in Settings → SMS Provider): .../msg91Webhook?account=<sub-account id>&token=<secret>
 * The token is per sub-account (SmsProviderConfig.webhook_token, compared in constant time), so a report can only ever
 * touch messages that sub-account sent: each report is matched to SmsMessageLog/msg91_<requestId>, which must belong to
 * the same sub-account. MSG91 may also send the token in an "x-webhook-token" header (Webhook (New) custom headers).
 *
 * Idempotent: a status is applied once, never moves a message backwards (a late "sent" after "delivered" is ignored),
 * and the first final status (delivered / failed / undelivered) wins. Repeats answer 200 so MSG91 stops retrying.
 * Failed / undelivered messages go back through billing.refundFailedMessage (a no-op for the agency's own MSG91 account,
 * which billed nothing) and the bulk-send stats, exactly like Twilio's status callback.
 *
 * Inbound SMS (replies to an MSG91 long code / virtual number) is not handled here: MSG91 does not publish the format
 * of its inbound forward, so replies are not received for MSG91 sub-accounts (see DEPLOY.md "India SMS").
 */
const crypto = require("node:crypto");
const { onRequest } = require("firebase-functions/v2/https");
const { db } = require("../lib/admin");
const store = require("./store");
const { parseDeliveryReports, STATUS_RANK, isTerminal } = require("./msg91");
const { applyStatusToActivity } = require("./queue");

const MAX_REPORTS = 500;

function sameSecret(a, b) {
  const ha = crypto.createHash("sha256").update(String(a || "")).digest();
  const hb = crypto.createHash("sha256").update(String(b || "")).digest();
  return Boolean(a) && Boolean(b) && crypto.timingSafeEqual(ha, hb);
}

/** Applies one report. Returns true when it changed the message's status. */
async function applyReport(accountId, report) {
  const ref = db.collection(store.COLL.log).doc(store.logDocId(report.requestId));
  const nowIso = new Date().toISOString();
  const changed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().sub_account_id !== accountId) return false; // not a message of this sub-account
    const cur = snap.data();
    if (cur.status === report.status || isTerminal(cur.status) || (STATUS_RANK[report.status] ?? 0) < (STATUS_RANK[cur.status] ?? 0)) return false;
    tx.update(ref, {
      status: report.status,
      status_code: report.code ?? null,
      failure_reason: report.failureReason || null,
      reported_at: report.at || nowIso,
      needs_activity_sync: true,
      updated_at: nowIso,
    });
    return true;
  });
  if (!changed) return false;
  const found = await applyStatusToActivity(accountId, report.requestId, report.status, { code: report.code, reason: report.failureReason });
  if (found) await ref.update({ needs_activity_sync: false });
  if (report.status === "failed" || report.status === "undelivered") {
    await require("../billing/hooks").refundFailedMessage(accountId, `msg91:${report.requestId}`, report.status);
  }
  return true;
}

/** The request body as MSG91 sent it: parsed JSON / form fields, raw text, or the query string of a GET. */
function bodyOf(req) {
  const b = req.body;
  if (b && typeof b === "object" && !Buffer.isBuffer(b) && Object.keys(b).length) return b;
  if (typeof b === "string" && b.trim()) return b;
  if (Buffer.isBuffer(b) && b.length) return b.toString("utf8");
  if (req.rawBody && req.rawBody.length) return req.rawBody.toString("utf8");
  const { account: _a, token: _t, ...rest } = req.query || {};
  return Object.keys(rest).length ? rest : null;
}

async function handleMsg91Webhook(req, res) {
  if (req.method !== "POST" && req.method !== "GET") {
    res.status(405).send("Method not allowed");
    return;
  }
  const accountId = String(req.query?.account || "").trim();
  const token = String(req.query?.token || (typeof req.get === "function" ? req.get("x-webhook-token") : "") || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(accountId) || !token) {
    res.status(403).send("Forbidden");
    return;
  }
  const config = await store.getProviderConfig(accountId).catch(() => null);
  if (!config?.webhook_token || !sameSecret(token, config.webhook_token)) {
    res.status(403).send("Forbidden");
    return;
  }
  const reports = parseDeliveryReports(bodyOf(req), { max: MAX_REPORTS });
  let updated = 0;
  for (const r of reports) {
    try {
      if (await applyReport(accountId, r)) updated += 1;
    } catch (err) {
      console.error(`[msg91Webhook] report for ${r.requestId} not applied:`, err?.message);
      res.status(500).json({ ok: false }); // MSG91 retries later; applying is idempotent
      return;
    }
  }
  res.status(200).json({ ok: true, received: reports.length, updated });
}

const msg91Webhook = onRequest({ timeoutSeconds: 60 }, handleMsg91Webhook);

module.exports = { msg91Webhook, handleMsg91Webhook, applyReport, sameSecret };
