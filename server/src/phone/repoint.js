/**
 * Cutover step "repoint" (and "rollback-twilio") of one sub-account's Twilio numbers - what was done by hand in the
 * Twilio console for "Testing" (docs/vps/CUTOVER.md), done by the API's own code so it is the same every time:
 *
 *   repoint:  each number the sub-account owns (default + assigned) -> SmsUrl / StatusCallback / VoiceUrl of the VPS
 *             (fields that are Firebase, empty, Twilio demo or another address of ours; another system's SMS URL is
 *             left alone and reported). Its TwiML App -> /webhooks/voice-outbound when the App is its own; an App
 *             shared with another sub-account is never changed: a new "Nirantar CRM - <id>" App is created / reused
 *             and stored for this sub-account. Messaging Services are only reported (never changed).
 *   rollback: the same numbers back to functions/src/lib/twilioWebhooks.js numberWebhooks() (only fields that are
 *             ours), the TwiML App back to Firebase voiceOutbound when it points at the VPS.
 *
 * Refuses numbers that another sub-account also owns (shared Twilio accounts: those keep Firebase). Dry run prints the
 * plan and changes nothing. Every change goes to twilio_change_log (actor "cutover.sh").
 *
 *   repointAccount(cx, accountId, { rollback, dryRun, actor }) -> { numbers: [...], app: {...}, changed }
 *   CLI (inside the api container): node src/phone/repoint.js <sub-account> [--dry-run] [--rollback]
 */
import pg from "pg";
import { pathToFileURL } from "node:url";
import * as repo from "../conversations/repo.js";
import { digitsOf } from "../conversations/model.js";
import { createConversationsContext } from "../conversations/context.js";
import { loadConfig } from "../config.js";
import * as P from "./provisioning.js";
import { classifyUrl, firebaseVoiceAppUrl, messagingServiceIssue, numberPlan, vpsVoiceAppUrl } from "./webhookConfig.js";

export async function repointAccount(cx, accountId, { rollback = false, dryRun = true, actor = "cutover.sh" } = {}) {
  const base = String(cx.publicBase || "");
  if (!/^https:\/\//.test(base) || /\/staging(\/|$)/.test(base)) throw new Error(`PUBLIC_BASE_URL (${base || "unset"}) is not the production https address: refusing to point numbers at it.`);
  const cred = await repo.getCredExact(cx.pool, cx.box, accountId);
  if (!cred?.account_sid) throw new Error(`${accountId} has no Twilio credentials of its own on the VPS (an agency default is shared with other sub-accounts: repoint its numbers by hand).`);
  const client = P.phoneClient(cx, cred);
  const live = await client.listNumbers({ pageSize: 1000 });
  const services = await P.messagingServiceMap(client);
  const mode = rollback ? "rollback" : "repoint";
  const out = { accountId, mode, dryRun, numbers: [], app: null, changed: 0 };
  for (const num of P.ownedNumbers(cred)) {
    const n = live.find((x) => digitsOf(x.phone_number) === digitsOf(num));
    if (!n) { out.numbers.push({ number: num, action: "missing" }); continue; }
    const { rows } = await cx.pool.query("SELECT DISTINCT sub_account_id FROM phone_number_assignments WHERE account_sid = $1 AND digits = $2 AND sub_account_id <> $3", [cred.account_sid, digitsOf(num), accountId]);
    if (rows.length) { out.numbers.push({ number: num, action: "skipped", reason: `also owned by ${rows.map((r) => r.sub_account_id).join(", ")}` }); continue; }
    const plan = numberPlan(n, base, mode);
    const issue = rollback ? null : messagingServiceIssue(services.get(n.sid), base);
    const row = { number: num, sid: n.sid, before: { sms_url: n.sms_url || "", status_callback: n.status_callback || "", voice_url: n.voice_url || "" }, state: plan.state, patch: plan.patch, ...(issue ? { warning: issue.message } : {}) };
    if (plan.state === "elsewhere") row.action = "left_alone";
    else if (!plan.patch) row.action = "already";
    else if (dryRun) row.action = "would_change";
    else {
      await client.updateNumber(n.sid, plan.patch);
      await P.logChange(cx.pool, { accountId, accountSid: cred.account_sid, action: mode, target: num, before: row.before, after: plan.patch, actor });
      row.action = "changed";
      out.changed += 1;
    }
    if (!dryRun && row.action !== "left_alone") {
      await cx.pool.query("UPDATE phone_number_assignments SET webhook_target = $3, updated_at = now() WHERE sub_account_id = $1 AND digits = $2", [accountId, digitsOf(num), rollback ? "firebase" : "vps"]);
    }
    out.numbers.push(row);
  }
  // The browser dialer's TwiML App
  if (cred.twiml_app_sid) {
    const { rows: sharers } = await cx.pool.query("SELECT cred_key FROM twilio_credentials WHERE twiml_app_sid = $1 AND account_sid = $2 AND cred_key <> $3", [cred.twiml_app_sid, cred.account_sid, accountId]);
    const app = await client.fetchApplication(cred.twiml_app_sid).catch(() => null);
    const kind = app ? classifyUrl(app.voice_url, base) : "missing";
    const a = { sid: cred.twiml_app_sid, before: app?.voice_url || null, shared_with: sharers.map((r) => r.cred_key) };
    if (rollback) {
      if (kind === "vps" || kind === "vps_other") {
        a.action = dryRun ? "would_change" : "changed";
        a.after = firebaseVoiceAppUrl();
        if (!dryRun) {
          await client.updateApplication(cred.twiml_app_sid, { VoiceUrl: a.after, VoiceMethod: "POST" });
          await P.logChange(cx.pool, { accountId, accountSid: cred.account_sid, action: "rollback", target: cred.twiml_app_sid, before: { voice_url: a.before }, after: { voice_url: a.after }, actor });
          out.changed += 1;
        }
      } else a.action = "already";
    } else if (sharers.length) {
      a.action = dryRun ? "would_create_own_app" : "own_app";
      if (!dryRun) {
        const r = await P.ensureVoice(cx, { accountId, cred, actor });
        a.after_sid = r.twiml_app_sid;
        out.changed += 1;
      }
    } else if (app && app.voice_url === vpsVoiceAppUrl(base)) a.action = "already";
    else if (kind === "foreign") a.action = "left_alone";
    else {
      a.action = dryRun ? "would_change" : "changed";
      a.after = vpsVoiceAppUrl(base);
      if (!dryRun) {
        await client.updateApplication(cred.twiml_app_sid, { VoiceUrl: a.after, VoiceMethod: "POST" });
        await P.logChange(cx.pool, { accountId, accountSid: cred.account_sid, action: "repoint", target: cred.twiml_app_sid, before: { voice_url: a.before }, after: { voice_url: a.after }, actor });
        out.changed += 1;
      }
    }
    out.app = a;
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const args = process.argv.slice(2);
  const accountId = args.find((a) => !a.startsWith("--"));
  if (!accountId || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) {
    console.error("usage: node src/phone/repoint.js <sub-account> [--dry-run] [--rollback]");
    process.exit(2);
  }
  const config = loadConfig();
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 2 });
  const cx = createConversationsContext({ pool, config: { ...config, billing: null } });
  repointAccount(cx, accountId, { rollback: args.includes("--rollback"), dryRun: args.includes("--dry-run") })
    .then((r) => {
      for (const n of r.numbers) console.log(`${n.number}  ${n.action}${n.reason ? ` (${n.reason})` : ""}  sms: ${n.before?.sms_url || "-"}  voice: ${n.before?.voice_url || "-"}${n.patch ? `  -> ${JSON.stringify(n.patch)}` : ""}${n.warning ? `\n    WARNING: ${n.warning}` : ""}`);
      if (r.app) console.log(`TwiML App ${r.app.sid}  ${r.app.action}  ${r.app.before || "-"}${r.app.after ? ` -> ${r.app.after}` : ""}${r.app.after_sid ? ` -> new app ${r.app.after_sid}` : ""}${r.app.shared_with.length ? `  (shared with ${r.app.shared_with.join(", ")})` : ""}`);
      console.log(`${r.mode}${r.dryRun ? " (dry run, nothing changed)" : ""}: ${r.changed} change(s)`);
    })
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => pool.end());
}
