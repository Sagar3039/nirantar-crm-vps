/**
 * The unauthenticated intake routes, each in its own Fastify scope (own error shape, CORS, body parsing):
 *   publicApi.js       /v1/contacts, /v1/opportunities, /v1/pipelines, /v1/appointments (API keys)
 *   publicForms.js     /submitForm, /sitesPublic/form
 *   leadAdsWebhook.js  /hooks/meta/leadgen
 * and the worker's lead-ads sweep (every 10 minutes, like the Firebase leadAdsSweep).
 */
import { createGraph, leadAdsConfig, sweepLeads } from "../leadAds/process.js";
import { publicApiRoutes } from "./publicApi.js";
import { publicFormRoutes } from "./publicForms.js";
import { leadAdsWebhookRoutes } from "./leadAdsWebhook.js";

/** Paths whose CORS is open to every origin (public API, forms embedded on customer sites). */
export const PUBLIC_CORS_PATHS = /^\/(v1\/(contacts|opportunities|pipelines|appointments|public\/booking|public\/appointments|public\/documents|public\/chat|public\/reviews|public\/call-tracking|public\/backend-config)|submitForm|sitesPublic)(\/|\?|$)/;

export function registerIntake(app, { pool, config = {}, leadAdsGraph = null }) {
  const leadAds = config.leadAds || leadAdsConfig();
  const graph = leadAdsGraph || createGraph({ version: leadAds.graphVersion, appSecret: leadAds.appSecret });
  app.register(async (s) => publicApiRoutes(s, { pool, limit: config.publicApiRateLimit }));
  app.register(async (s) => {
    s.setErrorHandler((err, req, reply) => {
      if (err.statusCode && err.statusCode < 500) return reply.code(400).send({ error: "Invalid request." });
      req.log.error(err);
      return reply.code(500).send({ error: "Something went wrong. Try again." });
    });
    publicFormRoutes(s, { pool, limits: config.formLimits });
  });
  app.register(async (s) => leadAdsWebhookRoutes(s, { pool, config: leadAds, graph }));
}

export function startLeadAdsSweep(pool, { everyMs = 10 * 60 * 1000, log = () => {}, config = leadAdsConfig(), graph = null } = {}) {
  const g = graph || createGraph({ version: config.graphVersion, appSecret: config.appSecret });
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await sweepLeads(pool, { config, graph: g });
      if (r.processed) log(`lead ads sweep: ${JSON.stringify(r)}`);
    } catch (err) {
      log(`lead ads sweep failed: ${err.message}`);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, everyMs);
  return { stop: () => clearInterval(timer), tick };
}
