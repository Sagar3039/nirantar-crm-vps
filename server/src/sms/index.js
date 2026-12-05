/**
 * SMS provider per sub-account on the VPS: Twilio (default) or MSG91 with India DLT templates. Port of
 * functions/src/sms/{store,routing,queue,webhook,api}.js on PostgreSQL (982_sms_providers.sql); the pure DLT rules and
 * the MSG91 v5 client are vendored unchanged (./vendor/dlt.cjs, ./vendor/msg91.cjs - re-copy when Firebase changes).
 *
 *   createSmsProvider({ pool, box, fetchImpl, now, billing, log }) -> {
 *     routeOutboundSms(accountId, { to, body, mediaCount })   null = Twilio sends; else { sid, status, formattedTo, provider: "msg91", queued, ... }
 *     checkSms(accountId, text, { draft })                    bulk / workflow pre-check (null = Twilio)
 *     drainQueue()                                            promotional texts whose 10:00-21:00 IST window opened
 *     applyReports(accountId, reports)                        MSG91 delivery reports (webhook)
 *     settings(ctx, data)                                     the smsSettings callable (status / save_provider / ...)
 *   }
 *   smsPublicRoutes(app, { cx })   GET|POST /v1/hooks/msg91?account=<id>&token=<webhook token>  (msg91Webhook)
 *
 * MSG91 replies are not received (as in Firebase: no inbound MSG91 webhook). The VPS never sends through MSG91 from
 * staging workflows (AUTOMATED_SENDS=off is checked by the callers, as for Twilio).
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { withTx } from "../db/tx.js";
import { newId } from "../lib/ids.js";
import { writeAudit } from "../admin/audit.js";
import * as M from "../conversations/model.js";
import { subAccountDialCodeOf } from "../conversations/repo.js";
import { recordBulkDelivery } from "../conversations/bulkStats.js";
import { smsUnits } from "../billing/hooks.js";

const require = createRequire(import.meta.url);
export const dlt = require("./vendor/dlt.cjs");
export const msg91 = require("./vendor/msg91.cjs");

export const PROVIDERS = ["twilio", "msg91"];
export const MAX_TEMPLATES = 2000;
const LEASE_MS = 5 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RECONCILE_GIVE_UP_MS = 2 * 24 * 60 * 60 * 1000;
const MAX_CSV_BYTES = 2 * 1024 * 1024;
const MAX_HEADERS = 50;
const SETTINGS_HINT = "Settings → Compliance → India (DLT)";
const SYSTEM = { type: "system", id: "sms", name: "SMS provider", source: "system" };
const ADMIN_ACTIONS = new Set(["save_provider", "test_connection", "disconnect_msg91", "rotate_webhook", "save_registry", "list_templates", "save_template", "delete_template", "import_csv"]);

/** An error with the Firebase HttpsError code (failed-precondition, invalid-argument, unavailable, ...). */
export class SmsError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.code = code;
    this.details = details;
  }
}
const refuse = (message, code = "dlt_refused") => new SmsError("failed-precondition", message, { code });
const bad = (message) => new SmsError("invalid-argument", message);

export const templateDocId = (accountId, templateId) => `${accountId}_${String(templateId).replace(/[^A-Za-z0-9_-]/g, "")}`;
export const logDocId = (requestId) => `msg91_${String(requestId).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120)}`;
export const maskSecret = (s) => (s ? (s.length <= 8 ? "••••" : `${s.slice(0, 4)}••••${s.slice(-4)}`) : null);
const tokenHash = (t) => createHash("sha256").update(String(t)).digest("hex");
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

export function templateDoc(r) {
  return {
    id: r.id, name: r.name || "", template_id: r.template_id, category: r.category, content: r.content, headers: r.headers || [],
    msg91_template_id: r.msg91_template_id || "", msg91_vars: r.msg91_vars || [], active: r.active !== false, source: r.source || "manual",
    sub_account_id: r.sub_account_id, created_at: iso(r.created_at), updated_at: iso(r.updated_at),
  };
}
export const publicTemplate = (t) => ({
  id: t.id, name: t.name || "", template_id: t.template_id, category: t.category, content: t.content, headers: Array.isArray(t.headers) ? t.headers : [],
  msg91_template_id: t.msg91_template_id || "", msg91_vars: Array.isArray(t.msg91_vars) ? t.msg91_vars : [], active: t.active !== false,
  variables: dlt.countVariables(t.content || ""), source: t.source || "manual", updated_at: t.updated_at || null,
});

export function createSmsProvider({ pool, box, fetchImpl = (...a) => globalThis.fetch(...a), now = () => new Date(), billing = null, publicApiUrl = process.env.PUBLIC_API_URL || "", log = () => {} }) {
  const open = (v) => {
    if (!v) return null;
    try { return box.open(v); } catch { return null; }
  };

  /* ---- store ---- */

  async function getConfig(db, accountId) {
    const { rows } = await db.query("SELECT * FROM sms_provider_configs WHERE sub_account_id = $1", [accountId]);
    const r = rows[0];
    if (!r) return null;
    return { ...r, msg91_auth_key: open(r.msg91_auth_key_enc), webhook_token: open(r.webhook_token_enc), last_test: r.data?.last_test || null };
  }
  async function getRegistry(db, accountId) {
    return (await db.query("SELECT * FROM dlt_registry WHERE sub_account_id = $1", [accountId])).rows[0] || null;
  }
  async function listTemplates(db, accountId) {
    return (await db.query("SELECT * FROM dlt_templates WHERE sub_account_id = $1 ORDER BY lower(name), template_id", [accountId])).rows.map(templateDoc);
  }
  const providerFor = async (db, accountId) => {
    const config = await getConfig(db, accountId);
    return { provider: config?.provider === "msg91" ? "msg91" : "twilio", config };
  };

  /* ---- routing (routing.js) ---- */

  async function planDltSend(db, accountId, text, { draft = false } = {}) {
    const [registry, all] = await Promise.all([getRegistry(db, accountId), listTemplates(db, accountId)]);
    if (!registry?.entity_id) throw refuse(`Not sent: add your DLT entity (PE) ID in ${SETTINGS_HINT} before sending SMS through MSG91.`, "dlt_no_entity");
    const r = dlt.findTemplate(text, all.filter((t) => t.active !== false), { draft });
    if (!r.ok) throw refuse(`Not sent: ${r.message}`, r.code === "no_templates" ? "dlt_no_templates" : "dlt_no_match");
    const t = r.template;
    const name = t.name || t.template_id;
    if (!t.msg91_template_id) {
      throw refuse(`Not sent: the text matches DLT template "${name}", but that template is not linked to an MSG91 template yet. Add its MSG91 template ID in ${SETTINGS_HINT}.`, "dlt_not_linked");
    }
    const registered = Array.isArray(registry.headers) ? registry.headers : [];
    const own = Array.isArray(t.headers) ? t.headers : [];
    if (registered.length && own.length && !own.some((h) => registered.includes(h))) {
      throw refuse(`Not sent: template "${name}" uses sender header ${own.join(", ")}, which is not one of your registered headers (${registered.join(", ")}). Fix it in ${SETTINGS_HINT}.`, "dlt_header");
    }
    return { template: t, values: r.values, rendered: r.rendered, category: dlt.normalizeCategory(t.category) || "service_implicit", header: own.find((h) => registered.includes(h)) || own[0] || registered[0] || null };
  }
  const dltSummary = (plan) => ({ template_id: plan.template.template_id, template_name: plan.template.name || "", category: plan.category, header: plan.header });
  const providerError = (err) => {
    const status = Number(err?.status) || null;
    const retry = status === 429 || (status >= 500 && status <= 599);
    return new SmsError(retry ? "unavailable" : "failed-precondition", err?.message || "MSG91 did not send the message.", { status, code: err?.code ?? null, retryable: retry });
  };

  async function sendPlannedNow(accountId, config, plan, formattedTo) {
    const names = dlt.msg91VarNames(plan.template);
    const vars = {};
    names.forEach((n, i) => { vars[n] = plan.values[i] ?? ""; });
    let requestId;
    try {
      ({ requestId } = await msg91.sendFlow({ authKey: config.msg91_auth_key, templateId: plan.template.msg91_template_id, mobile: formattedTo, vars, fetchImpl }));
    } catch (err) {
      throw providerError(err);
    }
    await pool.query(
      `INSERT INTO sms_message_log (id, sub_account_id, agency_id, request_id, to_number, template_doc_id, dlt_template_id, msg91_template_id, category, header, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'sent') ON CONFLICT (id) DO NOTHING`,
      [logDocId(requestId), accountId, config.agency_id || null, requestId, formattedTo, plan.template.id || null, plan.template.template_id, plan.template.msg91_template_id, plan.category, plan.header],
    ).catch((err) => log(`[sms] MSG91 message ${requestId} sent but its log was not written: ${err.message}`));
    // the agency's own MSG91 account pays: metered with charge 0 (whoPays account "customer")
    if (billing) await billing.recordSms(accountId, { sid: `msg91:${requestId}`, body: plan.rendered, isWhatsApp: false, account: "customer" });
    return { sid: requestId, status: "sent", formattedTo, isWhatsApp: false, provider: "msg91", queued: false, body: plan.rendered, dlt: dltSummary(plan) };
  }

  async function queueForWindow(accountId, plan, formattedTo, timing, contactId) {
    const id = newId();
    const placeholder = `dltq_${id}`;
    await pool.query(
      `INSERT INTO sms_queue (id, sub_account_id, contact_id, to_number, body, template_doc_id, dlt_template_id, category, header, send_after, placeholder_sid)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id, accountId, contactId || null, formattedTo, plan.rendered, plan.template.id || null, plan.template.template_id, plan.category, plan.header, timing.sendAfter.toISOString(), placeholder],
    );
    return { sid: placeholder, status: "queued", formattedTo, isWhatsApp: false, provider: "msg91", queued: true, send_after: timing.sendAfter.toISOString(), notice: timing.reason, body: plan.rendered, dlt: dltSummary(plan) };
  }

  async function routeOutboundSms(accountId, { to, body, mediaCount = 0, contactId = null }) {
    const route = await providerFor(pool, accountId);
    if (route.provider !== "msg91") return null;
    const config = route.config || {};
    if (mediaCount > 0) throw bad("This sub-account sends SMS through MSG91, which carries text only. Remove the picture or file, or send it by WhatsApp or email.");
    if (!config.msg91_auth_key) throw refuse("Not sent: MSG91 is chosen for SMS in this sub-account, but its auth key is missing. Add it in Settings → SMS Provider.", "msg91_not_configured");
    // A number without "+" takes the SUB-ACCOUNT's calling code (lib/phoneDefault.js); the MSG91 setting only when the
    // sub-account has no location at all.
    const dial = (await subAccountDialCodeOf(pool, accountId).catch(() => "")) || config.default_country_code || "91";
    const formattedTo = M.formatE164(String(to || ""), dial);
    if (!formattedTo || formattedTo.replace(/\D/g, "").length < 8) throw bad(`"${to}" doesn't look like a valid phone number.`);
    const plan = await planDltSend(pool, accountId, body);
    // locks only (paused / locked account); the agency's own MSG91 account pays, the wallet is never charged
    if (billing) await billing.checkCanSend(accountId, { service: "sms_outbound", account: "customer", units: smsUnits({ isWhatsApp: false, body: plan.rendered }), originKey: `sms:${randomBytes(12).toString("hex")}` });
    const timing = dlt.sendTiming(plan.category, now());
    if (!timing.now) return queueForWindow(accountId, plan, formattedTo, timing, contactId);
    return sendPlannedNow(accountId, config, plan, formattedTo);
  }

  async function checkSms(accountId, text, { draft = false } = {}) {
    const route = await providerFor(pool, accountId);
    if (route.provider !== "msg91") return null;
    if (!route.config?.msg91_auth_key) return { ok: false, provider: "msg91", reason: "MSG91 is chosen for SMS in this sub-account, but its auth key is missing (Settings → SMS Provider)." };
    try {
      const plan = await planDltSend(pool, accountId, text, { draft });
      const timing = dlt.sendTiming(plan.category, now());
      return { ok: true, provider: "msg91", template: dltSummary(plan), category: plan.category, ...(timing.now ? {} : { queuedUntil: timing.sendAfter.toISOString(), notice: timing.reason }) };
    } catch (err) {
      return { ok: false, provider: "msg91", reason: String(err?.message || "").replace(/^Not sent: /, "") };
    }
  }

  /* ---- delivery status onto the message (queue.js applyStatusToActivity) ---- */

  const RANK = msg91.STATUS_RANK;
  async function applyStatusToActivity(db, accountId, requestId, status, { code = null, reason = null } = {}) {
    const { rows } = await db.query("SELECT * FROM activities WHERE provider_sid = $1 AND sub_account_id = $2 FOR UPDATE", [requestId, accountId]);
    let found = 0;
    for (const a of rows) {
      found += 1;
      const cur = a.status || "sent";
      if (msg91.isTerminal(cur) || (RANK[cur] ?? 0) > (RANK[status] ?? 0) || cur === status) continue;
      const t = now().toISOString();
      const data = { ...(a.data || {}), ...(status === "delivered" && !a.data?.delivered_at ? { delivered_at: t } : {}), ...((status === "failed" || status === "undelivered") && !a.data?.failed_at ? { failed_at: t } : {}),
        ...(code !== null && code !== undefined ? { error_code: String(code) } : {}), ...(reason ? { error_message: String(reason).slice(0, 300) } : {}) };
      await db.query("UPDATE activities SET status = $3, data = $4, updated_at = now() WHERE sub_account_id = $1 AND id = $2", [accountId, a.id, status, JSON.stringify(data)]);
      await recordBulkDelivery(db, a, status, code);
    }
    return found;
  }

  /** MSG91 delivery reports of one sub-account (webhook.applyReport). -> number applied */
  async function applyReports(accountId, reports) {
    let updated = 0;
    for (const report of reports) {
      const changed = await withTx(pool, SYSTEM, async (db) => {
        const id = logDocId(report.requestId);
        const log0 = (await db.query("SELECT * FROM sms_message_log WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!log0 || log0.sub_account_id !== accountId) return false;
        if (log0.status === report.status || msg91.isTerminal(log0.status) || (RANK[report.status] ?? 0) < (RANK[log0.status] ?? 0)) return false;
        await db.query("UPDATE sms_message_log SET status = $2, status_code = $3, failure_reason = $4, reported_at = now(), needs_activity_sync = true, updated_at = now() WHERE id = $1",
          [id, report.status, report.code === null || report.code === undefined ? null : String(report.code), report.failureReason || null]);
        const found = await applyStatusToActivity(db, accountId, log0.request_id, report.status, { code: report.code, reason: report.failureReason });
        if (found) await db.query("UPDATE sms_message_log SET needs_activity_sync = false WHERE id = $1", [id]);
        return true;
      });
      if (changed) {
        updated += 1;
        if (billing && (report.status === "failed" || report.status === "undelivered")) await billing.refundFailedMessage(accountId, `msg91:${report.requestId}`, report.status);
      }
    }
    return updated;
  }

  /* ---- queue (queue.js drainQueue) ---- */

  async function drainQueue({ limit = 100 } = {}) {
    const out = { sent: 0, failed: 0, requeued: 0, cancelled: 0, interrupted: 0, synced: 0 };
    // rows left in "sending" past their lease: never resent (a duplicate text costs the customer)
    const stale = await pool.query("UPDATE sms_queue SET status = 'failed', error = 'Interrupted while sending - not retried to avoid a duplicate message.', updated_at = now() WHERE status = 'sending' AND lease_until < now() RETURNING *");
    for (const q of stale.rows) {
      out.interrupted += 1;
      await failActivity(q, "Interrupted while sending - not retried to avoid a duplicate message.");
    }
    const { rows: due } = await pool.query(
      `UPDATE sms_queue SET status = 'sending', lease_until = now() + make_interval(secs => $2), attempts = attempts + 1, updated_at = now()
        WHERE id IN (SELECT id FROM sms_queue WHERE status = 'queued' AND send_after <= now() ORDER BY send_after LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING *`,
      [limit, LEASE_MS / 1000],
    );
    for (const q of due) {
      try {
        const timing = dlt.sendTiming(q.category, now());
        if (!timing.now) {
          await pool.query("UPDATE sms_queue SET status = 'queued', send_after = $2, attempts = attempts - 1, lease_until = NULL, updated_at = now() WHERE id = $1", [q.id, timing.sendAfter.toISOString()]);
          out.requeued += 1;
          continue;
        }
        const route = await providerFor(pool, q.sub_account_id);
        if (route.provider !== "msg91" || !route.config?.msg91_auth_key) throw refuse("MSG91 is no longer set up for this sub-account.");
        if (q.contact_id) {
          const c = (await pool.query("SELECT dnd, dnd_settings FROM contacts WHERE sub_account_id = $1 AND id = $2", [q.sub_account_id, q.contact_id])).rows[0];
          if (c && M.isChannelDnd(c, "sms")) {
            await pool.query("UPDATE sms_queue SET status = 'cancelled', error = 'Do Not Disturb', lease_until = NULL, updated_at = now() WHERE id = $1", [q.id]);
            await failActivity(q, "Not sent: the contact turned on Do Not Disturb for SMS.", "cancelled");
            out.cancelled += 1;
            continue;
          }
        }
        const plan = await planDltSend(pool, q.sub_account_id, q.body);
        if (billing) await billing.checkCanSend(q.sub_account_id, { service: "sms_outbound", account: "customer", originKey: `sms:${q.id}` });
        const r = await sendPlannedNow(q.sub_account_id, route.config, plan, q.to_number);
        await pool.query("UPDATE sms_queue SET status = 'sent', request_id = $2, sent_at = now(), lease_until = NULL, updated_at = now() WHERE id = $1", [q.id, r.sid]);
        await pool.query(
          `UPDATE activities SET provider_sid = $3, status = 'sent', data = (data - 'queued_until') || jsonb_build_object('sent_at', $4::text), updated_at = now()
            WHERE sub_account_id = $1 AND provider_sid = $2`,
          [q.sub_account_id, q.placeholder_sid, r.sid, now().toISOString()],
        );
        await pool.query("UPDATE campaign_recipients SET provider_message_id = $3, updated_at = now() WHERE sub_account_id = $1 AND provider_message_id = $2", [q.sub_account_id, q.placeholder_sid, r.sid]);
        out.sent += 1;
      } catch (err) {
        const retry = err?.code === "unavailable" && q.attempts < MAX_ATTEMPTS;
        if (retry) {
          await pool.query("UPDATE sms_queue SET status = 'queued', send_after = now() + make_interval(secs => $2), last_error = $3, lease_until = NULL, updated_at = now() WHERE id = $1", [q.id, RETRY_MS / 1000, String(err.message).slice(0, 300)]);
          out.requeued += 1;
        } else {
          await pool.query("UPDATE sms_queue SET status = 'failed', error = $2, lease_until = NULL, updated_at = now() WHERE id = $1", [q.id, String(err?.message || err).slice(0, 300)]);
          await failActivity(q, String(err?.message || err));
          out.failed += 1;
        }
      }
    }
    // reports that arrived before their message was in activities (needs_activity_sync)
    const { rows: pending } = await pool.query("SELECT * FROM sms_message_log WHERE needs_activity_sync ORDER BY updated_at LIMIT 200");
    for (const l of pending) {
      const found = await withTx(pool, SYSTEM, (db) => applyStatusToActivity(db, l.sub_account_id, l.request_id, l.status, { code: l.status_code, reason: l.failure_reason }));
      if (found || now().getTime() - new Date(l.updated_at).getTime() > RECONCILE_GIVE_UP_MS) {
        await pool.query("UPDATE sms_message_log SET needs_activity_sync = false WHERE id = $1", [l.id]);
        if (found) out.synced += 1;
      }
    }
    return out;
  }

  async function failActivity(q, message, status = "failed") {
    await pool.query(
      `UPDATE activities SET status = $3, data = (data - 'queued_until') || jsonb_build_object('error_message', $4::text, 'failed_at', $5::text), updated_at = now()
        WHERE sub_account_id = $1 AND provider_sid = $2`,
      [q.sub_account_id, q.placeholder_sid, status === "cancelled" ? "failed" : status, String(message).slice(0, 300), now().toISOString()],
    );
    await pool.query("UPDATE campaign_recipients SET status = 'failed', error = $3, updated_at = now() WHERE sub_account_id = $1 AND provider_message_id = $2 AND status = 'sent'", [q.sub_account_id, q.placeholder_sid, String(message).slice(0, 300)]);
  }

  /* ---- smsSettings callable (api.js) ---- */

  const webhookUrlFor = (accountId, token) => `${String(publicApiUrl).replace(/\/+$/, "")}/v1/hooks/msg91?${new URLSearchParams({ account: accountId, token })}`;

  async function status(accountId, isAdmin, includeTemplates) {
    const [config, registry, templates] = await Promise.all([getConfig(pool, accountId), getRegistry(pool, accountId), listTemplates(pool, accountId)]);
    const active = templates.filter((t) => t.active !== false);
    const waiting = isAdmin ? (await pool.query("SELECT count(*)::int AS n FROM sms_queue WHERE sub_account_id = $1 AND status = 'queued'", [accountId])).rows[0].n : null;
    return {
      provider: config?.provider === "msg91" ? "msg91" : "twilio",
      msg91: { configured: Boolean(config?.msg91_auth_key), key_masked: isAdmin && config?.msg91_auth_key ? maskSecret(config.msg91_auth_key) : null, default_country_code: config?.default_country_code || "91", last_test: isAdmin ? config?.last_test || null : null },
      dlt: { entity_id: registry?.entity_id || "", headers: registry?.headers || [], template_count: templates.length, active_count: active.length, linked_count: active.filter((t) => t.msg91_template_id).length, updated_at: iso(registry?.updated_at) },
      ...(includeTemplates ? { templates: active.map(publicTemplate) } : {}),
      can_manage: isAdmin,
      ...(isAdmin && config?.webhook_token ? { webhook_url: webhookUrlFor(accountId, config.webhook_token) } : {}),
      ...(isAdmin ? { payload_template: msg91.WEBHOOK_PAYLOAD_TEMPLATE, queue_waiting: waiting } : {}),
    };
  }

  async function testKey(authKey, accountId) {
    const linked = (await listTemplates(pool, accountId)).filter((t) => t.active !== false && t.msg91_template_id);
    try {
      const flows = await msg91.listTemplates({ authKey, fetchImpl });
      const ids = new Set(flows.map((f) => f.id));
      const missing = linked.filter((t) => !ids.has(t.msg91_template_id));
      return {
        ok: true, msg91_templates: flows.length, linked: linked.length,
        missing: missing.slice(0, 20).map((t) => ({ name: t.name || t.template_id, msg91_template_id: t.msg91_template_id })),
        message: missing.length
          ? `Connected. MSG91 has ${flows.length} template${flows.length === 1 ? "" : "s"}, but ${missing.length} of your ${linked.length} linked DLT template${linked.length === 1 ? "" : "s"} point${missing.length === 1 ? "s" : ""} to an MSG91 template ID this account does not have.`
          : `Connected. MSG91 has ${flows.length} template${flows.length === 1 ? "" : "s"}${linked.length ? `; all ${linked.length} linked DLT template${linked.length === 1 ? " is" : "s are"} there` : ""}.`,
      };
    } catch (err) {
      return { ok: false, message: err?.message || "Could not check the key with MSG91." };
    }
  }

  async function upsertConfig(db, accountId, agencyId, fields, uid) {
    const cur = (await db.query("SELECT * FROM sms_provider_configs WHERE sub_account_id = $1 FOR UPDATE", [accountId])).rows[0] || null;
    const next = { provider: cur?.provider || "twilio", msg91_auth_key_enc: cur?.msg91_auth_key_enc || null, default_country_code: cur?.default_country_code || "91", webhook_token_enc: cur?.webhook_token_enc || null, webhook_token_hash: cur?.webhook_token_hash || null, data: cur?.data || {} };
    if (fields.provider !== undefined) next.provider = fields.provider;
    if (fields.authKey !== undefined) next.msg91_auth_key_enc = fields.authKey ? box.seal(fields.authKey) : null;
    if (fields.cc !== undefined) next.default_country_code = fields.cc;
    if (fields.token !== undefined || !next.webhook_token_enc) {
      const t = fields.token || randomBytes(24).toString("hex");
      next.webhook_token_enc = box.seal(t);
      next.webhook_token_hash = tokenHash(t);
    }
    if (fields.data) next.data = { ...next.data, ...fields.data };
    await db.query(
      `INSERT INTO sms_provider_configs (sub_account_id, agency_id, provider, msg91_auth_key_enc, default_country_code, webhook_token_enc, webhook_token_hash, data, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
       ON CONFLICT (sub_account_id) DO UPDATE SET agency_id = EXCLUDED.agency_id, provider = EXCLUDED.provider, msg91_auth_key_enc = EXCLUDED.msg91_auth_key_enc,
         default_country_code = EXCLUDED.default_country_code, webhook_token_enc = EXCLUDED.webhook_token_enc, webhook_token_hash = EXCLUDED.webhook_token_hash,
         data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [accountId, agencyId, next.provider, next.msg91_auth_key_enc, next.default_country_code, next.webhook_token_enc, next.webhook_token_hash, JSON.stringify(next.data), uid || null],
    );
  }

  async function upsertTemplateRow(db, id, accountId, agencyId, t, uid) {
    await db.query(
      `INSERT INTO dlt_templates (id, sub_account_id, agency_id, template_id, name, content, category, headers, msg91_template_id, msg91_vars, active, source, updated_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, coalesce($14::timestamptz, now()), now())
       ON CONFLICT (id) DO UPDATE SET template_id = EXCLUDED.template_id, name = EXCLUDED.name, content = EXCLUDED.content, category = EXCLUDED.category, headers = EXCLUDED.headers,
         msg91_template_id = EXCLUDED.msg91_template_id, msg91_vars = EXCLUDED.msg91_vars, active = EXCLUDED.active, source = EXCLUDED.source, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [id, accountId, agencyId, t.template_id, t.name || "", t.content || "", t.category || "service_implicit", t.headers || [], t.msg91_template_id || null, t.msg91_vars || [], t.active !== false, t.source || "manual", uid || null, t.created_at || null],
    );
  }

  /** ctx: the route guard's context (access checked). data: the Firebase smsSettings payload. */
  async function settings(ctx, data = {}, { isAdmin }) {
    const action = String(data.action || "status");
    const accountId = ctx.accountId;
    if (ADMIN_ACTIONS.has(action) && !isAdmin) throw new SmsError("permission-denied", "This action requires a sub-account admin.");
    const agencyId = ctx.subAccount?.agency_id || null;
    const audit = (db, act, summary, metadata) => writeAudit(db, { agencyId, subAccountId: accountId, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token }, action: act, targetType: "sms_settings", targetId: accountId, summary, metadata });
    const tx = (fn) => withTx(pool, ctx.actor || SYSTEM, fn);
    switch (action) {
      case "status":
        return status(accountId, isAdmin, data.include_templates === true);
      case "save_provider": {
        const provider = String(data.provider || "");
        if (!PROVIDERS.includes(provider)) throw bad("Choose Twilio or MSG91.");
        const existing = await getConfig(pool, accountId);
        const key = typeof data.auth_key === "string" ? data.auth_key.trim() : "";
        if (key && !/^[A-Za-z0-9]{10,64}$/.test(key)) throw bad("That does not look like an MSG91 auth key (letters and digits, from MSG91 → Authkey).");
        if (provider === "msg91" && !key && !existing?.msg91_auth_key) throw bad("Add your MSG91 auth key first.");
        const cc = String(data.default_country_code ?? existing?.default_country_code ?? "91").replace(/\D/g, "").slice(0, 4) || "91";
        await tx(async (db) => {
          await upsertConfig(db, accountId, agencyId, { provider, ...(key ? { authKey: key } : {}), cc, data: { ...(key ? { msg91_key_saved_at: now().toISOString() } : {}), ...(key && existing?.msg91_auth_key !== key ? { last_test: null } : {}) } }, ctx.uid);
          await audit(db, "settings.sms_provider", `SMS provider set to ${provider === "msg91" ? "MSG91" : "Twilio"}${key ? " (MSG91 auth key saved)" : ""}`, { provider, key_changed: Boolean(key) });
        });
        return status(accountId, isAdmin, false);
      }
      case "test_connection": {
        const existing = await getConfig(pool, accountId);
        const typed = typeof data.auth_key === "string" ? data.auth_key.trim() : "";
        const authKey = typed || existing?.msg91_auth_key;
        if (!authKey) throw bad("Enter your MSG91 auth key to test it.");
        const result = await testKey(authKey, accountId);
        if (existing && (!typed || typed === existing.msg91_auth_key)) {
          await pool.query("UPDATE sms_provider_configs SET data = data || jsonb_build_object('last_test', $2::jsonb), updated_at = now() WHERE sub_account_id = $1", [accountId, JSON.stringify({ ok: result.ok, at: now().toISOString(), message: result.message })]);
        }
        return result;
      }
      case "disconnect_msg91":
        await tx(async (db) => {
          await upsertConfig(db, accountId, agencyId, { provider: "twilio", authKey: null, data: { last_test: null } }, ctx.uid);
          await audit(db, "settings.sms_provider", "MSG91 disconnected; SMS goes through Twilio again", { provider: "twilio" });
        });
        return status(accountId, isAdmin, false);
      case "rotate_webhook":
        await tx(async (db) => {
          await upsertConfig(db, accountId, agencyId, { token: randomBytes(24).toString("hex") }, ctx.uid);
          await audit(db, "settings.sms_webhook_rotated", "MSG91 delivery-report URL replaced (the old URL no longer works)", {});
        });
        return status(accountId, isAdmin, false);
      case "save_registry": {
        const entity = String(data.entity_id ?? "").replace(/[\s-]/g, "");
        const problem = dlt.entityIdProblem(entity);
        if (problem) throw bad(problem);
        const headers = dlt.splitHeaders(data.headers);
        if (headers.length > MAX_HEADERS) throw bad(`At most ${MAX_HEADERS} sender headers.`);
        for (const h of headers) { const p = dlt.headerProblem(h); if (p) throw bad(p); }
        await tx(async (db) => {
          await db.query(
            `INSERT INTO dlt_registry (sub_account_id, agency_id, entity_id, headers, updated_by, updated_at) VALUES ($1, $2, $3, $4, $5, now())
             ON CONFLICT (sub_account_id) DO UPDATE SET entity_id = EXCLUDED.entity_id, headers = EXCLUDED.headers, updated_by = EXCLUDED.updated_by, updated_at = now()`,
            [accountId, agencyId, entity, headers, ctx.uid],
          );
          await audit(db, "settings.dlt_registry", `DLT entity ID and ${headers.length} sender header${headers.length === 1 ? "" : "s"} saved`, { headers });
        });
        return { ok: true, entity_id: entity, headers };
      }
      case "list_templates":
        return { templates: (await listTemplates(pool, accountId)).map(publicTemplate) };
      case "save_template": {
        const v = dlt.validateTemplate(data.template || {});
        if (!v.ok) throw bad(Object.values(v.errors)[0]);
        const id = templateDocId(accountId, v.value.template_id);
        const oldId = data.template?.id ? String(data.template.id) : null;
        if (oldId && !oldId.startsWith(`${accountId}_`)) throw bad("That template belongs to another sub-account.");
        const out = await tx(async (db) => {
          await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`dlt:${accountId}`]);
          const clash = (await db.query("SELECT * FROM dlt_templates WHERE id = $1", [id])).rows[0];
          if (clash && id !== oldId) throw bad(`DLT template ${v.value.template_id} is already saved here. Edit that one instead.`);
          if (!clash) {
            const n = (await db.query("SELECT count(*)::int AS n FROM dlt_templates WHERE sub_account_id = $1", [accountId])).rows[0].n;
            if (n >= MAX_TEMPLATES) throw bad(`A sub-account can keep at most ${MAX_TEMPLATES} templates. Delete unused ones first.`);
          }
          const prev = oldId ? (await db.query("SELECT * FROM dlt_templates WHERE id = $1 AND sub_account_id = $2", [oldId, accountId])).rows[0] : null;
          await upsertTemplateRow(db, id, accountId, agencyId, { ...v.value, source: prev?.source || clash?.source || "manual", created_at: iso(prev?.created_at || clash?.created_at) }, ctx.uid);
          if (prev && oldId !== id) await db.query("DELETE FROM dlt_templates WHERE id = $1", [oldId]);
          await audit(db, "settings.dlt_template_saved", `DLT template ${v.value.template_id} (${v.value.name}) saved`, { template_id: v.value.template_id, category: v.value.category });
          return publicTemplate({ id, ...v.value });
        });
        return { ok: true, template: out };
      }
      case "delete_template": {
        const id = String(data.id || "");
        if (!id.startsWith(`${accountId}_`)) throw bad("Template not found.");
        await tx(async (db) => {
          const { rows } = await db.query("DELETE FROM dlt_templates WHERE id = $1 AND sub_account_id = $2 RETURNING template_id", [id, accountId]);
          if (!rows[0]) throw new SmsError("not-found", "Template not found.");
          await audit(db, "settings.dlt_template_deleted", `DLT template ${rows[0].template_id} deleted`, { template_id: rows[0].template_id });
        });
        return { ok: true };
      }
      case "import_csv": {
        const csv = typeof data.csv === "string" ? data.csv : "";
        if (!csv.trim()) throw bad("Choose the CSV file exported from your DLT portal.");
        if (Buffer.byteLength(csv, "utf8") > MAX_CSV_BYTES) throw bad("The file is larger than 2 MB. Export only the approved templates.");
        const parsed = dlt.parseDltCsv(csv);
        if (parsed.error) throw bad(parsed.error);
        return tx(async (db) => {
          await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`dlt:${accountId}`]);
          const existing = new Map((await listTemplates(db, accountId)).map((t) => [t.id, t]));
          let added = 0;
          let updated = 0;
          let unchanged = 0;
          const skipped = parsed.skipped.slice();
          for (const t of parsed.templates) {
            const id = templateDocId(accountId, t.template_id);
            const prev = existing.get(id);
            if (!prev && existing.size + added >= MAX_TEMPLATES) { skipped.push({ line: t.line, reason: `The sub-account already has ${MAX_TEMPLATES} templates.` }); continue; }
            const next = {
              name: t.name, template_id: t.template_id, content: t.content, category: t.category, headers: t.headers.length ? t.headers : prev?.headers || [],
              msg91_template_id: t.msg91_template_id || prev?.msg91_template_id || "",
              msg91_vars: t.msg91_vars.length ? t.msg91_vars : prev && dlt.countVariables(prev.content) === dlt.countVariables(t.content) ? prev.msg91_vars || [] : [],
              active: prev ? prev.active !== false : true,
            };
            if (prev && ["name", "content", "category", "msg91_template_id"].every((k) => String(prev[k] ?? "") === String(next[k] ?? ""))
              && JSON.stringify(prev.headers || []) === JSON.stringify(next.headers) && JSON.stringify(prev.msg91_vars || []) === JSON.stringify(next.msg91_vars)) { unchanged += 1; continue; }
            await upsertTemplateRow(db, id, accountId, agencyId, { ...next, source: prev ? prev.source || "csv" : "csv", created_at: prev?.created_at || null }, ctx.uid);
            if (prev) updated += 1; else added += 1;
          }
          const registry = await getRegistry(db, accountId);
          const mismatch = parsed.entityIds.length && registry?.entity_id && !parsed.entityIds.includes(registry.entity_id) ? parsed.entityIds[0] : null;
          await audit(db, "settings.dlt_templates_imported", `DLT templates imported from CSV: ${added} added, ${updated} updated, ${skipped.length} skipped`, { added, updated, skipped: skipped.length });
          return { ok: true, added, updated, unchanged, skipped: skipped.slice(0, 200), columns: parsed.columns, entity_ids: parsed.entityIds, ...(mismatch ? { warning: `The file is for entity ID ${mismatch}, but this sub-account's entity ID is ${registry.entity_id}.` } : {}) };
        });
      }
      default:
        throw bad(`Unknown action "${action}".`);
    }
  }

  /** The webhook's token check: constant time on SHA-256 hashes (webhook.js). */
  async function verifyWebhook(accountId, token) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(accountId || "")) || !token) return false;
    const { rows } = await pool.query("SELECT webhook_token_hash FROM sms_provider_configs WHERE sub_account_id = $1", [accountId]);
    const want = rows[0]?.webhook_token_hash;
    if (!want) return false;
    const a = Buffer.from(want, "hex");
    const b = Buffer.from(tokenHash(token), "hex");
    return a.length === b.length && timingSafeEqual(a, b);
  }

  return { routeOutboundSms, checkSms, planDltSend: (accountId, text, o) => planDltSend(pool, accountId, text, o), drainQueue, applyReports, applyStatusToActivity, settings, verifyWebhook, getConfig: (accountId) => getConfig(pool, accountId) };
}

/** The importer: one Firestore doc of SmsProviderConfig / DltRegistry / DltTemplate into its table (secrets sealed). */
export async function upsertSmsProviderDoc(db, box, id, d) {
  const token = d.webhook_token || null;
  await db.query(
    `INSERT INTO sms_provider_configs (sub_account_id, agency_id, provider, msg91_auth_key_enc, default_country_code, webhook_token_enc, webhook_token_hash, data, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::timestamptz, now()))
     ON CONFLICT (sub_account_id) DO UPDATE SET provider = EXCLUDED.provider, msg91_auth_key_enc = EXCLUDED.msg91_auth_key_enc, default_country_code = EXCLUDED.default_country_code,
       webhook_token_enc = EXCLUDED.webhook_token_enc, webhook_token_hash = EXCLUDED.webhook_token_hash, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [d.sub_account_id || id, d.agency_id || null, d.provider === "msg91" ? "msg91" : "twilio", d.msg91_auth_key ? box.seal(String(d.msg91_auth_key)) : null, String(d.default_country_code || "91"),
      token ? box.seal(String(token)) : null, token ? tokenHash(token) : null, JSON.stringify({ msg91_key_saved_at: d.msg91_key_saved_at || null, last_test: d.last_test || null }), d.updated_by || null, d.updated_at || null],
  );
}
export async function upsertDltRegistryDoc(db, id, d) {
  await db.query(
    `INSERT INTO dlt_registry (sub_account_id, agency_id, entity_id, headers, updated_by, updated_at) VALUES ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()))
     ON CONFLICT (sub_account_id) DO UPDATE SET entity_id = EXCLUDED.entity_id, headers = EXCLUDED.headers, updated_at = EXCLUDED.updated_at`,
    [d.sub_account_id || id, d.agency_id || null, d.entity_id || null, Array.isArray(d.headers) ? d.headers.map(String) : [], d.updated_by || null, d.updated_at || null],
  );
}
export async function upsertDltTemplateDoc(db, id, d) {
  await db.query(
    `INSERT INTO dlt_templates (id, sub_account_id, agency_id, template_id, name, content, category, headers, msg91_template_id, msg91_vars, active, source, updated_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, coalesce($14::timestamptz, now()), coalesce($15::timestamptz, now()))
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, content = EXCLUDED.content, category = EXCLUDED.category, headers = EXCLUDED.headers, msg91_template_id = EXCLUDED.msg91_template_id,
       msg91_vars = EXCLUDED.msg91_vars, active = EXCLUDED.active, updated_at = EXCLUDED.updated_at`,
    [id, d.sub_account_id, d.agency_id || null, String(d.template_id), d.name || "", d.content || "", d.category || "service_implicit", Array.isArray(d.headers) ? d.headers : [],
      d.msg91_template_id || null, Array.isArray(d.msg91_vars) ? d.msg91_vars : [], d.active !== false, d.source || "manual", d.updated_by || null, d.created_at || null, d.updated_at || null],
  );
}

/** MSG91 delivery reports: GET or POST, JSON / form / text bodies; ?account=&token= (or x-webhook-token). */
export function smsPublicRoutes(app, { cx, log = () => {} }) {
  app.register(async (s) => {
    s.addContentTypeParser("*", { parseAs: "string", bodyLimit: 1024 * 1024 }, (req, body, done) => done(null, body));
    const handler = async (req, reply) => {
      const provider = cx.smsProvider;
      const q = req.query || {};
      const accountId = String(q.account || "");
      const token = String(q.token || req.headers["x-webhook-token"] || "");
      if (!provider || !(await provider.verifyWebhook(accountId, token))) return reply.code(403).type("text/plain").send("Forbidden");
      let body = req.body;
      if (req.method === "GET") {
        const { account: _a, token: _t, ...rest } = q;
        body = rest;
      } else if (typeof body === "string") {
        const text = body.trim();
        if (/^[[{]/.test(text)) { try { body = JSON.parse(text); } catch { /* raw text */ } } else if (/application\/x-www-form-urlencoded/i.test(String(req.headers["content-type"] || ""))) body = Object.fromEntries(new URLSearchParams(text));
      }
      const reports = msg91.parseDeliveryReports(body, { max: 500 });
      try {
        const updated = await provider.applyReports(accountId, reports);
        return { ok: true, received: reports.length, updated };
      } catch (err) {
        log(`[msg91] report for ${accountId} not applied: ${err.message}`);
        return reply.code(500).send({ ok: false });
      }
    };
    s.post("/v1/hooks/msg91", handler);
    s.get("/v1/hooks/msg91", handler);
  });
}

const SMS_STATUS = { "invalid-argument": 400, "failed-precondition": 412, "permission-denied": 403, "not-found": 404, unavailable: 503, "resource-exhausted": 429 };

/** POST /v1/callables/smsSettings (the Firebase payload { accountId, action, ... }). Status for anyone with access. */
export function smsSettingsRoutes(api, { guard, HttpError, cx }) {
  api.post("/callables/smsSettings", async (req) => {
    const d = req.body || {};
    if (String(d.accountId || "").startsWith("agency_default")) throw new HttpError(400, "invalid-argument", "SMS provider settings belong to a sub-account. Open the sub-account's settings.");
    const action = String(d.action || "status");
    const ctx = await guard(req, d.accountId, { module: "conversations", action: action === "status" || action === "list_templates" ? "view" : "edit" });
    const { isAdminOf } = await import("../auth/permissions.js");
    const isAdmin = isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount);
    try {
      return await cx.smsProvider.settings(ctx, d, { isAdmin });
    } catch (err) {
      if (err instanceof SmsError) throw new HttpError(SMS_STATUS[err.code] || 400, err.code, err.message);
      throw err;
    }
  });
}
