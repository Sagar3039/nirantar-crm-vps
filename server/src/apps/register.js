/**
 * Wiring of the apps modules (docs/vps/APPS.md: documents & contracts, ...) into the API and the worker.
 * src/app.js and src/worker.js only call these (registration lines).
 */
import { appStore } from "./store.js";
import { documentsRoutes, documentsPublicRoutes, documentPaymentHandler, startDocumentsWorker, registerDocumentsWorkflow, loadDocumentRecord } from "../documents/index.js";
import { registerRecordLoader } from "../workflows/sources.js";

/** Public routes (no sign-in). Also sets up the apps document store and the workflow steps of this process. */
export function registerAppsPublic(app, { pool, config = {} }) {
  appStore(pool);
  registerAppsWorkflow(pool, config);
  documentsPublicRoutes(app, { pool, config });
}

/** Authenticated routes (inside /v1). */
export function registerAppsApi(api, { pool, guard, HttpError, config = {} }) {
  documentsRoutes(api, { pool, guard, HttpError, config });
}

/** Workflow steps + record loaders (the API's test runs and the worker's scheduler both use them). */
export function registerAppsWorkflow(pool, config = {}, env = process.env) {
  registerDocumentsWorkflow(pool, config, env);
  registerRecordLoader("Document", loadDocumentRecord);
}

/** Worker: outbox handlers + timers. -> { handlers, stop() } */
export function startAppsWorker(pool, { config = {}, log = () => {} } = {}) {
  appStore(pool);
  registerAppsWorkflow(pool, config);
  const documents = startDocumentsWorker(pool, { config, log });
  return {
    handlers: [documentPaymentHandler()],
    stop() { documents.stop(); },
  };
}
