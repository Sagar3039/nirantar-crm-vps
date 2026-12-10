/**
 * Wiring of the apps modules (docs/vps/APPS.md: documents & contracts, reputation, live chat, AI agents, ...) into the API and the worker.
 * src/app.js and src/worker.js only call these (registration lines).
 */
import { appStore } from "./store.js";
import { documentsRoutes, documentsPublicRoutes, documentPaymentHandler, startDocumentsWorker, registerDocumentsWorkflow, loadDocumentRecord } from "../documents/index.js";
import { registerRecordLoader } from "../workflows/sources.js";
import { aiRoutes, registerAiWorkflow, configureAi, aiInboundHandler, startAiWorker } from "../aiAgents/index.js";
import { startAiCampaignWorker } from "../aiCampaigns/engine.js";
import { aiCampaignEventHandler } from "../aiCampaigns/inbound.js";
import { aiAssistRoutes } from "../aiAssist/index.js";
import { workflowAiDraftRoutes } from "../workflows/aiDraft.js";
import { aiSpellcheckRoutes } from "../aiAssist/spellcheck.js";
import { liveChatRoutes, liveChatPublicRoutes } from "../liveChat/index.js";
import { reputationRoutes, reputationPublicRoutes, registerReputationWorkflow, loadReviewRecord } from "../reputation/index.js";
import { metaRoutes, metaPublicRoutes, registerMetaWorkflow, configureMeta, startMetaWorker } from "../meta/index.js";
import { socialRoutes, socialPublicRoutes, startSocialWorker } from "../social/index.js";

/** Public routes (no sign-in). Also sets up the apps document store and the workflow steps of this process. */
export function registerAppsPublic(app, { pool, config = {} }) {
  appStore(pool);
  registerAppsWorkflow(pool, config);
  documentsPublicRoutes(app, { pool, config });
  reputationPublicRoutes(app, { pool, config });
  liveChatPublicRoutes(app, { pool, config });
  metaPublicRoutes(app, { pool, config, log: (m) => app.log?.warn?.(m) });
  socialPublicRoutes(app, { pool, config });
}

/** Authenticated routes (inside /v1). */
export function registerAppsApi(api, { pool, guard, HttpError, config = {} }) {
  documentsRoutes(api, { pool, guard, HttpError, config });
  reputationRoutes(api, { pool, guard, HttpError, config });
  liveChatRoutes(api, { pool, guard, HttpError, config });
  aiRoutes(api, { pool, guard, HttpError, config });
  metaRoutes(api, { pool, guard, HttpError, config });
  socialRoutes(api, { pool, guard, HttpError, config });
  aiAssistRoutes(api, { pool, guard, HttpError, config }); // AI assist across the CRM (docs/vps/AI_ASSIST.md)
  workflowAiDraftRoutes(api, { pool, guard, HttpError, config }); // Workflows: Build with AI (draft only)
  aiSpellcheckRoutes(api, { pool, guard, HttpError, config }); // spell and grammar check in the message composers
}

/** Workflow steps + record loaders (the API's test runs and the worker's scheduler both use them). */
export function registerAppsWorkflow(pool, config = {}, env = process.env) {
  registerDocumentsWorkflow(pool, config, env);
  registerRecordLoader("Document", loadDocumentRecord);
  registerReputationWorkflow(pool, config, env);
  registerRecordLoader("Review", loadReviewRecord);
  configureAi(pool, config, env);
  registerAiWorkflow(pool, config);
  configureMeta(pool, config, env);
  registerMetaWorkflow(pool, config, env);
}

/** Worker: outbox handlers + timers. -> { handlers, stop() } */
export function startAppsWorker(pool, { config = {}, log = () => {} } = {}) {
  appStore(pool);
  registerAppsWorkflow(pool, config);
  const documents = startDocumentsWorker(pool, { config, log });
  const ai = startAiWorker(pool, { config, log });
  const aiCampaigns = startAiCampaignWorker(pool, { config, log });
  const meta = startMetaWorker(pool, { config, log });
  const social = startSocialWorker(pool, { config, log });
  return {
    handlers: [documentPaymentHandler(), aiInboundHandler(), aiCampaignEventHandler()],
    stop() { documents.stop(); ai.stop(); aiCampaigns.stop(); meta.stop(); social.stop(); },
  };
}
