/**
 * Hourly Phone System health check on the VPS (port of the webhook part of functions/src/sms/inboundHealth.js):
 * for every sub-account served from PostgreSQL (backend_config.pg_accounts) that has its own Twilio credentials,
 * per Twilio account once: list the numbers, check every number the sub-account owns, repair the safe fields when
 * the write gate is open (empty / Twilio demo / one of our own other addresses), report Firebase addresses, other
 * systems and Messaging Services that do not defer to the number, and check the sub-account's own TwiML App.
 * Numbers of sub-accounts still on Firebase are never read for repair or changed, even on a shared Twilio account.
 * Results: phone_webhook_health (the badge), twilio_account_health (keys refused).
 *
 * Not ported here: the recovery of missed texts from Twilio's message log (inboundHealth recoverTexts) - see
 * docs/vps/PHONE_SYSTEM.md "Left to do" (owned by the messaging work).
 *
 *   runPhoneHealth(cx, { log }) -> { accounts, numbers, repaired, problems }
 *   startPhoneHealth(cx, { log, everyMs }) -> { stop }
 */
import * as repo from "../conversations/repo.js";
import { digitsOf } from "../conversations/model.js";
import * as P from "./provisioning.js";
import { messagingServiceIssue, numberPlan } from "./webhookConfig.js";

export async function runPhoneHealth(cx, { log = () => {} } = {}) {
  const set = await P.vpsAccounts(cx.pool);
  const out = { accounts: 0, numbers: 0, repaired: 0, problems: [] };
  if (!set.all && !set.ids.size) return out;
  const { rows } = await cx.pool.query("SELECT cred_key FROM twilio_credentials WHERE sub_account_id IS NOT NULL AND account_sid IS NOT NULL ORDER BY account_sid, cred_key");
  const byAccount = new Map();
  for (const r of rows) {
    if (!P.isVps(set, r.cred_key)) continue;
    const cred = await repo.getCredExact(cx.pool, cx.box, r.cred_key);
    if (!cred?.account_sid) continue;
    if (!byAccount.has(cred.account_sid)) byAccount.set(cred.account_sid, []);
    byAccount.get(cred.account_sid).push(cred);
  }
  for (const [accountSid, creds] of byAccount) {
    out.accounts += 1;
    const client = P.phoneClient(cx, creds.find((c) => c.auth_token) || creds[0]);
    let live;
    try {
      live = await client.listNumbers({ pageSize: 1000 });
      await cx.pool.query(
        "INSERT INTO twilio_account_health (account_sid, error, checked_at) VALUES ($1, NULL, now()) ON CONFLICT (account_sid) DO UPDATE SET error = NULL, checked_at = now()", [accountSid]);
    } catch (err) {
      const error = err.status === 401 || err.status === 403 || Number(err.code) === 20003 ? "keys_refused" : "unreachable";
      await cx.pool.query(
        "INSERT INTO twilio_account_health (account_sid, error, checked_at, info) VALUES ($1, $2, now(), $3) ON CONFLICT (account_sid) DO UPDATE SET error = EXCLUDED.error, checked_at = now(), info = EXCLUDED.info",
        [accountSid, error, JSON.stringify({ message: String(err.message || "").slice(0, 300) })]);
      out.problems.push({ accountSid, error });
      log(`[phone-health] ${accountSid}: ${error} (${err.message})`);
      continue;
    }
    const services = await P.messagingServiceMap(client);
    for (const cred of creds) {
      const accountId = cred.sub_account_id;
      const blocked = await P.writeBlock(cx, accountId, set);
      for (const num of P.ownedNumbers(cred)) {
        out.numbers += 1;
        const n = live.find((x) => digitsOf(x.phone_number) === digitsOf(num));
        if (!n) {
          await P.saveHealth(cx.pool, accountId, accountSid, num, "missing");
          out.problems.push({ accountId, number: num, state: "missing" });
          continue;
        }
        const shared = (await P.otherOwners(cx.pool, accountSid, num, accountId, set)).some((o) => !o.vps);
        try {
          const r = blocked || shared
            ? await dryState(cx, n, services)
            : await P.configureNumber(cx, { accountId, cred, number: n, mode: "repair", actor: "phone-health", client, services });
          if (r.state === "repaired") out.repaired += 1;
          if (!["ok", "repaired"].includes(r.state)) out.problems.push({ accountId, number: num, state: r.state });
          await P.saveHealth(cx.pool, accountId, accountSid, num, r.state, { ...r.detail, messaging_service: r.messaging_service || null, ...(shared ? { shared_with_firebase: true } : {}) });
        } catch (err) {
          out.problems.push({ accountId, number: num, state: "error", error: err.message });
          log(`[phone-health] ${accountId} ${num}: ${err.message}`);
        }
      }
      if (!blocked && cred.twiml_app_sid) {
        const shared = (await cx.pool.query("SELECT cred_key FROM twilio_credentials WHERE twiml_app_sid = $1 AND cred_key <> $2", [cred.twiml_app_sid, accountId])).rows
          .some((r) => !P.isVps(set, r.cred_key));
        if (!shared) {
          const r = await P.checkVoiceApp(cx, { accountId, cred, client, actor: "phone-health" }).catch((e) => ({ state: "error", error: e.message }));
          if (r.state !== "ok" && r.state !== "repaired") out.problems.push({ accountId, app: cred.twiml_app_sid, state: r.state });
        }
      }
    }
  }
  if (out.problems.length) log(`[phone-health] ${out.problems.length} problem(s): ${JSON.stringify(out.problems).slice(0, 800)}`);
  return out;
}

function dryState(cx, n, services) {
  const plan = numberPlan(n, cx.publicBase, "repair");
  const svc = services.get(n.sid) || null;
  const issue = messagingServiceIssue(svc, cx.publicBase);
  const state = plan.state === "ok" && issue ? "messaging_service" : plan.state;
  return { state, detail: plan.detail, messaging_service: svc ? { sid: svc.sid, name: svc.friendly_name || svc.sid, defers_to_number: svc.use_inbound_webhook_on_number === true } : null };
}

export function startPhoneHealth(cx, { log = (m) => console.warn(m), everyMs = 60 * 60 * 1000, firstAfterMs = 5 * 60 * 1000 } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runPhoneHealth(cx, { log }); } catch (err) { log(`[phone-health] failed: ${err.message}`); } finally { running = false; }
  };
  const first = setTimeout(tick, firstAfterMs);
  const timer = setInterval(tick, everyMs);
  return { stop: () => { clearTimeout(first); clearInterval(timer); } };
}
