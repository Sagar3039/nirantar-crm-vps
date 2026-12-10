/**
 * Wiring of the messaging parity modules (docs/vps/MESSAGING_GAPS.md) into the API and the worker, so app.js /
 * worker.js carry only registration lines:
 *   recordings page (src/recordings), MSG91 / DLT (src/sms), bulk SMS / WhatsApp (bulk.js), trigger links
 *   (triggerLinks.js), hourly inbound recovery (inboundHealth.js), inbound media copies (inboundMedia.js), email sender
 *   identities (src/email/identities.js).
 */
import { recordingPublicRoutes, recordingRoutes, audioSecretFrom, startRecordingsWorker } from "../recordings/index.js";
import { smsPublicRoutes, smsSettingsRoutes } from "../sms/index.js";
import { bulkJobHandlers, bulkRoutes } from "./bulk.js";
import { aiCampaignRoutes } from "../aiCampaigns/routes.js";
import { bulkErrorCodeRoutes } from "./bulkErrorCodes.js";
import { triggerLinkPublicRoutes, triggerLinkRoutes } from "./triggerLinks.js";
import { inboundHealthRoutes, startInboundHealth } from "./inboundHealth.js";
import { startStatusRecheck } from "./statusRecheck.js";
import { inboundMediaRoutes, startInboundMediaSweep } from "./inboundMedia.js";
import { createSesIdentityClient, emailIdentityRoutes, startIdentityPoller } from "../email/identities.js";

const identityClientOf = (config, env) => (config.sesIdentityClient !== undefined ? config.sesIdentityClient : createSesIdentityClient(env));

export function registerMessagingPublic(app, { pool, cx, config = {} }) {
  const secret = audioSecretFrom(config.credentialsKey);
  recordingPublicRoutes(app, { pool, cx, secret });
  smsPublicRoutes(app, { cx, log: (m) => app.log.warn(m) });
  triggerLinkPublicRoutes(app, { pool, log: (m) => app.log.warn(m) });
}

// Loaded on first use: importing src/meta here would change the order its store collections register in
// (PlatformSecret must stay sealed as src/meta registers it, after src/aiAgents).
const refetchWhatsApp = (...args) => import("../meta/index.js").then((m) => m.refetchWhatsAppMedia(...args));

export function registerMessagingApi(api, { pool, HttpError, guard, cx, email = null, config = {}, env = process.env }) {
  recordingRoutes(api, { pool, HttpError, guard, cx, secret: audioSecretFrom(config.credentialsKey) });
  smsSettingsRoutes(api, { guard, HttpError, cx });
  bulkRoutes(api, { pool, HttpError, guard, cx, config, env: { ...env, ...(config.messagingEnv || {}) } });
  aiCampaignRoutes(api, { pool, HttpError, guard, cx, config, env: { ...env, ...(config.messagingEnv || {}) } }); // AI campaigns (src/aiCampaigns)
  bulkErrorCodeRoutes(api, { pool, HttpError, guard });
  triggerLinkRoutes(api, { pool, HttpError, guard });
  inboundHealthRoutes(api, { HttpError, guard, cx });
  // media still on Twilio / Meta (copy failed or older messages): copied when the conversation is opened
  inboundMediaRoutes(api, { guard, HttpError, cx, whatsapp: config.metaRefetchMedia || refetchWhatsApp, log: (m) => api.log?.warn?.(m) });
  emailIdentityRoutes(api, { pool, HttpError, guard, email, identityClient: identityClientOf(config, env), resolver: config.dnsTxtResolver, senders: email?.senders || null, env });
}

/** Job handlers for the runner (send_sms / send_whatsapp). */
export const messagingJobHandlers = (cx, opts = {}) => bulkJobHandlers(cx, opts);

/**
 * Worker timers: MSG91 queue (5 min), recordings sweep (daily), inbound recovery + media copies (hourly), domain checks
 * (15 min), stuck "sent" texts asked again of Twilio (every 2 h + nightly, statusRecheck.js).
 */
export function startMessagingWorker(cx, { config = {}, env = process.env, email = null, log = () => {} } = {}) {
  const drain = setInterval(() => cx.smsProvider?.drainQueue().catch((e) => log(`[sms] queue: ${e.message}`)), 5 * 60 * 1000);
  const recordings = startRecordingsWorker(cx, { log });
  const health = startInboundHealth(cx, { log });
  const recheck = startStatusRecheck(cx, { env, log });
  const media = startInboundMediaSweep(cx, { log });
  const domains = startIdentityPoller(cx.pool, { identityClient: identityClientOf(config, env), senders: email?.senders || null, log });
  return {
    stop() {
      clearInterval(drain);
      recordings.stop();
      health.stop();
      recheck.stop();
      media.stop();
      domains.stop();
    },
  };
}
