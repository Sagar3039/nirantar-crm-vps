/**
 * WhatsApp Business Platform (Meta Cloud API), Facebook Messenger and Instagram DMs on the VPS (docs/vps/META.md).
 * The Firebase logic (functions/src/conversations/whatsapp/*, meta/*, channels.js, leadAds/meta.js, the "Send WhatsApp
 * template" step) is vendored unchanged in ./vendor and runs on the apps document store (961_meta.sql). The stand-ins
 * of src/apps/fb answer its Firebase dependencies with the API's own modules (configureMeta below):
 *   permissions    src/auth/permissions.js through the route guard        tokens / secrets  CREDENTIALS_KEY secret box
 *   billing        src/billing/metering.js (whatsapp usage, refunds)      rate limits       rate_limits (lib/rateLimit.js)
 *   files          /srv/files (src/files/store.js)                        STOP / START      conversations/model.js rules
 *   lead ads       src/leadAds/process.js ingestLeadgen                   website chat      src/liveChat liveChatService
 * Messages are `activities` rows (types whatsapp / facebook / instagram) written through the store's Activity adapter,
 * so the inbox, outbox message.* (workflow triggers, AI agents) and last activity work as for SMS. WhatsApp sends of
 * the conversations module (inbox, scheduled, workflow "Send WhatsApp", AI replies) go through Meta first when the
 * sub-account chose it (registerWhatsAppRouter).
 *
 * Callables (POST /v1/callables/<name>, the Firebase payloads):
 *   whatsapp { op: status | set_provider | connect_embedded | connect_manual | refresh | disconnect | templates |
 *              sync_templates | create_template | delete_template | send_template | app_status | save_app_config }
 *   metaSaveAppConfig, metaAppStatus, metaConnectUrl, metaPendingPages, metaConnectPages, metaConnections, metaDisconnect
 *   sendChannelMessage { accountId, contactId, channel: live_chat | facebook | instagram, text, attachments }
 * Public:
 *   GET/POST /hooks/meta        Messenger + Instagram (+ Page leadgen -> lead ads; whatsapp_business_account objects
 *                               are passed to the WhatsApp handler, so one callback URL can serve every product)
 *   GET/POST /hooks/whatsapp    WhatsApp Cloud API webhook
 *   GET      /hooks/meta/oauth  Facebook Login redirect (metaOAuthCallback)
 * X-Hub-Signature-256 is checked on the raw body (HMAC-SHA256 with the app secret) before anything is parsed.
 */
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { appStore, registerCollections, setStoreSealer } from "../apps/store.js";
import { createSecretBox } from "../lib/secretBox.js";
import { hit } from "../lib/rateLimit.js";
import { withTx } from "../db/tx.js";
import { newId } from "../lib/ids.js";
import { getSubAccountDoc } from "../repo/tenancy.js";
import { checkActiveUser, checkPermission, checkStaffBox } from "../auth/permissions.js";
import { assertCanSend, recordUsage, refundFailedMessage } from "../billing/metering.js";
import { writeAudit } from "../admin/audit.js";
import { filesConfig, writeBuffer, safeObjectName, stableUrl, normalizeContentType } from "../files/store.js";
import * as convRepo from "../conversations/repo.js";
import * as M from "../conversations/model.js";
import { whatsappOptOutOf } from "../conversations/optOut.js";
import { normalizePhoneWithDefault } from "../lib/phoneDefault.js";
import { registerWhatsAppRouter, SendError } from "../conversations/send.js";
import { createGraph, ingestLeadgen, leadAdsConfig } from "../leadAds/process.js";
import { liveChatService } from "../liveChat/index.js";
import { registerWorkflowAction } from "../workflows/actions.js";
import { failStep } from "../workflows/model.js";
import { renderFor } from "../workflows/context.js";
import { engine } from "../workflows/engine.js";
import { automatedSendsOff } from "../workflows/services.js";
import { callableRequest, httpError, runExpress, STATUS_OF } from "./http.js";

const require = createRequire(import.meta.url);
const { rt } = require("../apps/fb/runtime.cjs");
const graph = require("./vendor/meta/graph.cjs");
const metaConfig = require("./vendor/meta/config.cjs");
const metaConnect = require("./vendor/meta/connect.cjs");
const metaWebhook = require("./vendor/meta/webhook.cjs");
const waApi = require("./vendor/whatsapp/api.cjs");
const waSend = require("./vendor/whatsapp/send.cjs");
const waStore = require("./vendor/whatsapp/store.cjs");
const waWebhook = require("./vendor/whatsapp/webhook.cjs");
const waCloud = require("./vendor/whatsapp/cloud.cjs");
const waTemplateStep = require("./vendor/whatsappTemplate.cjs");
const channels = require("./vendor/channels.cjs");

registerCollections({
  WhatsAppConnection: "app_whatsapp_connections",
  WhatsAppTemplate: "app_whatsapp_templates",
  WhatsAppThread: "app_whatsapp_threads",
  MetaPendingConnect: { table: "app_meta_pending", sealed: ["pages"] }, // Page tokens offered after Facebook Login
  MetaSeen: "app_meta_seen",
  MetaThread: "app_meta_threads",
  // PlatformSecret/meta app_secret sealed (PlatformSecret/ai keeps its own *_sealed field, social its *_enc fields).
  PlatformSecret: { table: "app_platform_secrets", sealed: ["app_secret"] },
});

const DEFAULT_LEAD_STOP_MS = 15000;

/* ---- the stand-ins' VPS side -------------------------------------------------------------------------------------- */

/** STOP / START on WhatsApp (smsWebhooks.resolveOptKeyword / handleOptKeyword): the rules of the SMS webhook. */
function optKeywords(pool) {
  return {
    async resolve(text, loadSub) {
      const sub = await loadSub();
      return M.parseOptKeyword(text, { stopWords: M.customOptOutWords(sub?.compliance?.a2p?.opt_out_keywords) });
    },
    async handle({ accountId, contactId, contactName, body, keyword, waId = "", sender = "" }) {
      const sub = await getSubAccountDoc(pool, accountId);
      const channel = "whatsapp";
      const label = "WhatsApp";
      const nowIso = new Date().toISOString();
      const replyText = M.optConfirmationText(keyword, sub?.name || "");
      await withTx(pool, { type: "system", source: "webhook" }, async (db) => {
        const { rows } = await db.query("SELECT dnd_settings, phone FROM contacts WHERE sub_account_id = $1 AND id = $2 FOR UPDATE", [accountId, contactId]);
        if (!rows[0]) return;
        const next = M.applyOptKeyword(rows[0].dnd_settings, channel, keyword);
        const stamp = keyword === "stop" ? `${channel}_opted_out_at` : `${channel}_opted_in_at`;
        await db.query(
          `UPDATE contacts SET dnd_settings = $3::jsonb, extra = extra || jsonb_build_object($4::text, $5::text), updated_at = now(), version = version + 1,
                  updated_by = 'system', updated_by_source = 'webhook' WHERE sub_account_id = $1 AND id = $2`,
          [accountId, contactId, JSON.stringify(next), stamp, nowIso],
        );
        // the number that wrote (wa_id; the contact's phone when unknown), source / sender as on SMS rows: the latest
        // row per number is the WhatsApp opt-out state every WhatsApp send checks (conversations/optOut.js)
        const senderDigits = M.digitsOf(sender);
        await db.query(
          "INSERT INTO messaging_opt_events (sub_account_id, contact_id, phone_digits, channel, keyword, body, message_sid, source, sender) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
          [accountId, contactId, M.digitsOf(waId) || M.digitsOf(rows[0].phone || ""), channel, keyword, String(body).slice(0, 200), null, "keyword", senderDigits ? `+${senderDigits}`.slice(0, 64) : null],
        );
        await convRepo.insertActivity(db, {
          id: newId(), sub_account_id: accountId, agency_id: sub?.agency_id || null, contact_id: contactId, type: "note", direction: "internal", status: "completed",
          title: keyword === "stop" ? `${label} opt-out` : `${label} opt-in`,
          body: keyword === "stop"
            ? `${contactName || "The contact"} replied "${String(body).trim()}". Do Not Disturb is now on for ${label}; manual and automated ${label} messages are blocked. Confirmation sent: "${replyText}"`
            : `${contactName || "The contact"} replied "${String(body).trim()}". Do Not Disturb for ${label} is now off. Confirmation sent: "${replyText}"`,
          data: { contact_name: contactName || "", owner_email: "", sender_name: "System", visibility: "internal", automated: true, dnd_event: keyword },
          created_at: nowIso,
        });
      });
      return replyText;
    },
  };
}

/** WhatsApp / Messenger usage (billing/hooks.js recordSms / recordInboundSms on the VPS metering). */
function billingImpl(pool) {
  const units = ({ isWhatsApp, mediaCount = 0, body }) => (isWhatsApp || mediaCount > 0 ? 1 : Math.max(1, Math.ceil(String(body || "").length / 153)));
  return {
    checkCanSend: (accountId, { wallet = true, service = null, account = null } = {}) => assertCanSend(pool, accountId, { wallet, service, account }),
    recordSms: (accountId, { sid, body, isWhatsApp, mediaCount = 0, account = null }) =>
      recordUsage(pool, { accountId, category: isWhatsApp ? "whatsapp" : mediaCount > 0 ? "mms_outbound" : "sms_outbound", units: units({ isWhatsApp, mediaCount, body }), ref: sid || null, account, providerRef: sid || null }),
    recordInboundSms: (accountId, { sid, isWhatsApp, account = null }) =>
      recordUsage(pool, { accountId, category: isWhatsApp ? "whatsapp" : "sms_inbound", units: 1, ref: `in:${sid}`, account, direction: "inbound", providerRef: sid }),
    refundFailedMessage: (accountId, sid, status) => refundFailedMessage(pool, accountId, sid, status),
  };
}

/** Inbound WhatsApp media -> accounts/<id>/conversations/inbound/<folder>/<time>_<rand>_<name> on the VPS disk. */
function saveFileImpl(pool, config, env) {
  const cfg = config.files || filesConfig(env, config);
  return async (accountId, folder, name, contentType, buffer) => {
    const safeFolder = String(folder || "files").split("/").map((s) => safeObjectName(s)).join("/");
    const objectPath = `accounts/${accountId}/conversations/inbound/${safeFolder}/${Date.now()}_${randomBytes(3).toString("hex")}_${safeObjectName(name || "file")}`;
    const type = normalizeContentType(contentType, name);
    const w = await writeBuffer(cfg, objectPath, buffer, { maxBytes: 16 * 1024 * 1024 });
    await pool.query(
      `INSERT INTO stored_files (path, sub_account_id, content_type, size, sha256, created_by) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (path) DO UPDATE SET content_type = EXCLUDED.content_type, size = EXCLUDED.size, sha256 = EXCLUDED.sha256, updated_at = now()`,
      [objectPath, accountId, type, w.size, w.sha256, "system:whatsapp"],
    );
    return { path: objectPath, url: stableUrl(cfg, objectPath), name: name || "file", content_type: type, size: w.size };
  };
}

/** Page leadgen changes of the shared webhook -> lead ads (outcome counts like functions/src/leadAds/webhook.js). */
function leadgenImpl(pool, config, env) {
  return async (payload, cfg, { stopAt }) => {
    const base = config.leadAds || leadAdsConfig(env);
    const lc = {
      ...base, enabled: Boolean(base.enabled || cfg?.lead_ads_enabled), appSecret: cfg?.app_secret || base.appSecret, graphVersion: cfg?.graph_version || base.graphVersion,
      credentialsKey: base.credentialsKey || config.credentialsKey || "", credentialsKeyOld: base.credentialsKeyOld || config.credentialsKeyOld || "",
    };
    const g = config.leadAdsGraph || createGraph({ version: lc.graphVersion, appSecret: lc.appSecret, ...(config.metaFetch ? { fetchImpl: config.metaFetch } : {}) });
    const list = await ingestLeadgen(pool, payload, { config: lc, graph: g, stopAt: stopAt || Date.now() + DEFAULT_LEAD_STOP_MS });
    const out = {};
    for (const r of list || []) out[r.outcome] = (out[r.outcome] || 0) + 1;
    return out;
  };
}

let configured = null;

/** Points the stand-ins at this pool / config (once per process; tests call it again with fakes). */
export function configureMeta(pool, config = {}, env = process.env) {
  if (configured && configured.pool === pool && configured.config === config) return configured;
  const box = createSecretBox(env.CREDENTIALS_KEY || config.credentialsKey || "", { oldKeys: [env.CREDENTIALS_KEY_OLD || config.credentialsKeyOld].filter(Boolean) });
  setStoreSealer(box);
  rt.pool = pool;
  rt.config = config;
  rt.env = { ...env, ...(config.metaEnv || {}), PUBLIC_API_URL: env.PUBLIC_API_URL || config.publicApiUrl || "", APP_ORIGIN: env.APP_ORIGIN || (config.metaEnv || {}).APP_ORIGIN || config.publicBaseUrl || "" };
  rt.box = () => box;
  rt.impl = {
    permissions: { checkActiveUser, checkPermission, checkStaffBox },
    subAccountDoc: (id) => getSubAccountDoc(pool, id),
    rateLimit: (bucket, key, perMinute) => hit(pool, bucket, key, perMinute),
    writeAudit: (entry) => writeAudit(pool, entry),
    billing: billingImpl(pool),
    twilioCred: async (accountId) => {
      const c = await convRepo.getCredFor(pool, box, accountId).catch(() => null);
      return c ? { whatsapp_number: c.whatsapp_number || null, default_country_code: c.default_country_code || "1" } : null;
    },
    // A number without "+" is read with the SUB-ACCOUNT's calling code (lib/phoneDefault.js), with or without Twilio.
    defaultDialCode: async (accountId) => (await convRepo.subAccountDialCodeOf(pool, accountId).catch(() => "")) || "",
    normalizePhone: normalizePhoneWithDefault,
    saveFile: saveFileImpl(pool, config, env),
    optKeyword: optKeywords(pool),
    // WhatsApp STOP (latest opt event per number) -> the refusal message, else null: template sends check it
    whatsappOptOut: async (accountId, phone) => ((await whatsappOptOutOf(pool, accountId, phone)) ? M.WHATSAPP_OPTED_OUT_MESSAGE : null),
    processLeadgen: leadgenImpl(pool, config, env),
    liveChatSend: (args) => liveChatService(pool, config, env).send(args),
    ...(config.metaImpl || {}),
  };
  appStore(pool);
  metaConfig.clearConfigCache();
  // Tests: fake Graph API / media CDN (never Meta itself).
  graph.setTransport(config.metaFetch || null);
  waCloud.setMediaTransport(config.metaMediaFetch || null);
  if (config.metaSleep) waWebhook.deps.sleep = config.metaSleep;
  registerWhatsAppRouter(async (accountId, args) => {
    try {
      return await waSend.routeWhatsApp(accountId, args);
    } catch (err) {
      if (err?.statusCode || typeof err?.code !== "string") throw err;
      throw new SendError(STATUS_OF[err.code] || 400, err.code, err.message, err.details || null);
    }
  });
  configured = { pool, config, box };
  return configured;
}

/**
 * Downloads again a Meta WhatsApp file that could not be saved when it arrived (an attachment with wa_media_id and no
 * url): Graph API media info with the sub-account's own connection token, the file from Meta's CDN only
 * (waCloud.downloadMedia checks the host and the 16 MB limit), stored like the webhook does. -> { path, url, ... }
 * Needs configureMeta first (the API does it at start-up; the backfill CLI calls it).
 */
export async function refetchWhatsAppMedia(accountId, contactId, att) {
  if (!configured) throw new Error("WhatsApp (Meta) is not set up on this server.");
  if (!att?.wa_media_id) throw new Error("No WhatsApp media id.");
  const conn = await waStore.loadConnection(accountId);
  if (!conn || conn.sub_account_id !== accountId || !conn.phone_number_id) throw new Error("WhatsApp (Meta) is not connected for this sub-account.");
  const cfg = await metaConfig.loadAppConfig().catch(() => null);
  const token = waStore.accessToken(conn);
  const info = await waCloud.mediaInfo(cfg, { mediaId: String(att.wa_media_id), token, appSecret: waStore.appSecretFor(conn, cfg), phoneNumberId: conn.phone_number_id });
  if (Number(info?.file_size) > waCloud.MAX_MEDIA_BYTES) throw new Error("Media file is too large.");
  const data = await waCloud.downloadMedia(info?.url, token);
  const saved = await rt.impl.saveFile(accountId, `whatsapp/${contactId || "unknown"}`, att.name || "file", info?.mime_type || att.content_type, data);
  return { path: saved.path, url: saved.url, name: saved.name, content_type: saved.content_type, size: saved.size };
}

/* ---- workflow steps ------------------------------------------------------------------------------------------------ */

const PERMANENT_CHANNEL_CODES = new Set(["failed-precondition", "not-found", "invalid-argument", "permission-denied", "out-of-range", "unauthenticated", "already-exists", "unimplemented"]);
const CHAT_CHANNEL_NAME = Object.freeze({ live_chat: "website chat", facebook: "Facebook", instagram: "Instagram" });
const CHAT_CHANNEL_FIELD = Object.freeze({ live_chat: "chat_session_id", facebook: "facebook_psid", instagram: "instagram_igsid" });
const CHAT_MESSAGE_LIMIT = 2000;
const isDnd = (c, channel) => M.isChannelDnd(c, channel);

/** H of the vendored whatsappTemplate step (runner helpers) on the VPS engine. */
const helpers = (pool) => ({
  isDnd,
  failStep: (m) => failStep(m),
  renderFor: (run, text) => renderFor(pool, run, text),
  providerError(err) {
    const msg = String(err?.message || "").trim() || "The WhatsApp template could not be sent.";
    const e = new Error(msg);
    e.isStepFailure = true;
    const d = err?.details && typeof err.details === "object" ? err.details : {};
    e.retryable = Boolean(err?.retryable) || engine.isRetryableError({ code: String(err?.code || ""), status: d.status ?? err?.status, message: msg });
    return e;
  },
});

/** "Send WhatsApp template" (send_whatsapp_template): the vendored step, one send per step execution. */
export function whatsappTemplateAction(pool, config = {}, env = process.env) {
  const H = helpers(pool);
  return {
    external: true,
    idempotent: false,
    prepare() {
      if (automatedSendsOff(env)) failStep("Automated WhatsApp messages are turned off in this environment (AUTOMATED_SENDS=off, staging) - nothing was sent.");
      return {};
    },
    async send(x) {
      configureMeta(pool, config, env);
      return { message: await waTemplateStep.runWhatsAppTemplate(x.cfg, x.run, H), provider: "meta" };
    },
    record(tx, x, plan, result) {
      return result.message;
    },
    async preview(x) {
      configureMeta(pool, config, env);
      return waTemplateStep.previewWhatsAppTemplate(x.cfg, x.run, H);
    },
  };
}

/** runner.resolveChatChannel: { channel, how } or { error }. */
async function resolveChatChannel(pool, cfg, run) {
  const want = String(cfg.channel || "auto");
  const c = run.contact;
  if (want !== "auto") {
    if (!engine.CHAT_CHANNELS.includes(want)) return { error: "Choose website chat, Facebook, Instagram or Automatic." };
    if (!c?.[CHAT_CHANNEL_FIELD[want]]) return { error: `The contact hasn't messaged you on ${CHAT_CHANNEL_NAME[want]}, so there is no conversation to send to.` };
    return { channel: want, how: "" };
  }
  const p = run.triggerPayload || {};
  if (run.triggerType === engine.TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED && engine.CHAT_CHANNELS.includes(p.channel)) return { channel: p.channel, how: " (the channel they wrote on)" };
  const { rows } = await pool.query(
    "SELECT type FROM activities WHERE sub_account_id = $1 AND contact_id = $2 AND direction = 'inbound' AND type = ANY ($3::text[]) ORDER BY created_at DESC LIMIT 1",
    [run.automation.sub_account_id, c.id, engine.CHAT_CHANNELS],
  );
  if (rows[0]) return { channel: rows[0].type, how: " (the contact's latest channel)" };
  const known = engine.CHAT_CHANNELS.find((ch) => c?.[CHAT_CHANNEL_FIELD[ch]]);
  if (known) return { channel: known, how: "" };
  return { error: "The contact hasn't messaged you on website chat, Facebook or Instagram, so there is no conversation to send to." };
}

async function chatMessageText(pool, cfg, run) {
  const text = (await renderFor(pool, run, cfg.text ?? cfg.body ?? "")).trim();
  if (!text) return { error: "The message is empty - write it in the step." };
  if (text.length > CHAT_MESSAGE_LIMIT) return { error: `The message is ${text.length} characters long after filling in merge tags - the limit is 2,000.` };
  return { text };
}

/** "Send social / chat message" (send_channel_message): channels.deliverOutbound, marked automated. */
export function channelMessageAction(pool, config = {}, env = process.env) {
  return {
    external: true,
    idempotent: false,
    async prepare(x) {
      if (automatedSendsOff(env)) failStep("Automated chat / Facebook / Instagram messages are turned off in this environment (AUTOMATED_SENDS=off, staging) - nothing was sent.");
      const picked = await resolveChatChannel(pool, x.cfg, x.run);
      if (picked.error) failStep(picked.error);
      const name = CHAT_CHANNEL_NAME[picked.channel];
      if (isDnd(x.run.contact, picked.channel)) failStep(`Contact has Do Not Disturb enabled for ${name} - not sent.`);
      const content = await chatMessageText(pool, x.cfg, x.run);
      if (content.error) failStep(content.error);
      return { ...picked, name, text: content.text };
    },
    async send(x, plan) {
      configureMeta(pool, config, env);
      const { automation, runId } = x.run;
      const label = `Automation: ${automation.name || "Workflow"}`;
      try {
        const r = await channels.deliverOutbound({
          accountId: automation.sub_account_id, contactId: x.run.contact.id, channel: plan.channel, text: plan.text, attachments: [],
          sender: { uid: null, email: "", name: x.run.subAccount?.name || "" },
          extra: { automated: true, owner_name: label, sender_id: automation.owner_uid || null, sender_name: label, sender_email: "", automation_id: automation.id, automation_name: automation.name || "", automation_run_id: runId },
        });
        return { id: r.activityId, provider: plan.channel };
      } catch (err) {
        if (err?.isStepFailure) throw err;
        const code = String(err?.code || "").replace(/^functions\//, "");
        const msg = String(err?.message || "").trim() || `The ${plan.name} message could not be sent.`;
        if (PERMANENT_CHANNEL_CODES.has(code)) failStep(msg);
        const step = new Error(msg);
        step.isStepFailure = true;
        const d = err?.details && typeof err.details === "object" ? err.details : {};
        step.retryable = Boolean(err?.retryable) || engine.isRetryableError({ code, status: d.status ?? err?.status, message: msg });
        throw step;
      }
    },
    record(tx, x, plan) {
      return `${plan.name === "website chat" ? "Website chat" : plan.name} message sent${plan.how}.`;
    },
    async preview(x) {
      const picked = await resolveChatChannel(pool, x.cfg, x.run);
      if (picked.error) return { outcome: "would_fail", detail: picked.error };
      const name = CHAT_CHANNEL_NAME[picked.channel];
      if (isDnd(x.run.contact, picked.channel)) return { outcome: "would_fail", detail: `Contact has Do Not Disturb enabled for ${name} - it would not be sent.` };
      const content = await chatMessageText(pool, x.cfg, x.run);
      if (content.error) return { outcome: "would_fail", detail: content.error };
      const short = content.text.length > 160 ? `${content.text.slice(0, 157)}...` : content.text;
      return { outcome: "would_run", detail: `Would send a ${name} message${picked.how}: "${short}"`, preview: { channel: picked.channel, message: content.text } };
    },
  };
}

export function registerMetaWorkflow(pool, config = {}, env = process.env) {
  registerWorkflowAction("send_whatsapp_template", whatsappTemplateAction(pool, config, env));
  registerWorkflowAction(engine.ACTION_TYPES.SEND_CHANNEL_MESSAGE, channelMessageAction(pool, config, env));
}

/* ---- routes ---------------------------------------------------------------------------------------------------------- */

const CALLABLES = {
  whatsapp: () => waApi.cloudFunctions.whatsapp,
  metaSaveAppConfig: () => metaConnect.cloudFunctions.metaSaveAppConfig,
  metaAppStatus: () => metaConnect.cloudFunctions.metaAppStatus,
  metaConnectUrl: () => metaConnect.cloudFunctions.metaConnectUrl,
  metaPendingPages: () => metaConnect.cloudFunctions.metaPendingPages,
  metaConnectPages: () => metaConnect.cloudFunctions.metaConnectPages,
  metaConnections: () => metaConnect.cloudFunctions.metaConnections,
  metaDisconnect: () => metaConnect.cloudFunctions.metaDisconnect,
  sendChannelMessage: () => channels.cloudFunctions.sendChannelMessage,
};
export const META_CALLABLES = Object.keys(CALLABLES);

export function metaRoutes(api, { pool, guard, HttpError, config = {} }) {
  for (const [name, fnOf] of Object.entries(CALLABLES)) {
    api.post(`/callables/${name}`, async (req) => {
      configureMeta(pool, config);
      try {
        return await fnOf()(callableRequest(req, { pool, guard }));
      } catch (err) {
        throw httpError(HttpError, err);
      }
    });
  }
}

/** Webhooks + the Facebook Login redirect, in one encapsulated scope (raw JSON bodies for the signature check). */
export function metaPublicRoutes(app, { pool, config = {}, log = () => {} }) {
  app.register(async (s) => {
    s.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 2 * 1024 * 1024 }, (req, body, done) => done(null, body));
    const raw = (req) => (Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === "string" ? req.body : ""));
    const objectOf = (buf) => {
      try { return JSON.parse(buf.toString("utf8"))?.object || null; } catch { return null; }
    };
    const hook = (handlerOf) => async (req, reply) => {
      configureMeta(pool, config);
      const body = req.method === "POST" ? raw(req) : null;
      const handle = handlerOf(body);
      try {
        return await runExpress(handle, req, reply, { rawBody: body });
      } catch (err) {
        log(`meta webhook failed: ${err?.message}`);
        return reply.code(500).type("text/plain").send("RETRY");
      }
    };
    const metaHandle = (body) => (body && objectOf(body) === "whatsapp_business_account" ? waWebhook.handleWebhookRequest : metaWebhook.handleWebhookRequest);
    s.get("/hooks/meta", hook(() => metaWebhook.handleWebhookRequest));
    s.post("/hooks/meta", hook(metaHandle));
    s.get("/hooks/whatsapp", hook(() => waWebhook.handleWebhookRequest));
    s.post("/hooks/whatsapp", hook(() => waWebhook.handleWebhookRequest));
    s.get("/hooks/meta/oauth", hook(() => metaConnect.handleOAuthCallback));
  });
}

/* ---- worker housekeeping ------------------------------------------------------------------------------------------- */

/** Deletes webhook message-id claims (7 days) and expired Page lists after Facebook Login. -> rows deleted */
export async function metaHousekeeping(pool, { now = Date.now() } = {}) {
  const a = await pool.query("DELETE FROM app_meta_seen WHERE created_at < $1", [new Date(now - 8 * 24 * 3600 * 1000).toISOString()]);
  const b = await pool.query("DELETE FROM app_meta_pending WHERE (doc ->> 'expires_ms')::numeric < $1", [now - 3600 * 1000]);
  return (a.rowCount || 0) + (b.rowCount || 0);
}

export function startMetaWorker(pool, { config = {}, log = () => {}, intervalMs = 60 * 60 * 1000 } = {}) {
  configureMeta(pool, config);
  const t = setInterval(() => metaHousekeeping(pool).catch((err) => log(`[meta] housekeeping: ${err.message}`)), intervalMs);
  t.unref?.();
  return { stop() { clearInterval(t); } };
}

/** For tests and the importer: the hash Meta message ids are claimed under. */
export const metaSeenKey = (mid) => createHash("sha256").update(String(mid)).digest("hex").slice(0, 40);
