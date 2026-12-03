/**
 * Wiring of the files + email modules (src/files, src/email) into the API (app.js) and the worker (worker.js), so
 * those shared files only carry registration lines.
 *
 *   createMarketingContext({ pool, config, env })  -> { files, email, apiUrl, ses, mailbox }
 *     config.files / config.emailTransport / config.ses / config.mailbox override the environment (tests: a temp files
 *     dir, the fake transport, a test SNS topic); config.emailFetch: the fetch of a workspace's own SES / SendGrid
 *     account (src/email/ownProviders.js, keys sealed with CREDENTIALS_KEY)
 *   marketingPublicRoutes(app, ...)   GET /v1/files/*, /t/o, /t/c, /unsubscribe, POST /hooks/ses-events, mailbox callback
 *   marketingApiRoutes(api, ...)      /v1 files + media + email + mailboxes (+ their callables) + platformEmail (signed in)
 *   startEmailWorker({ pool, connect, log })   the dispatcher (campaigns, bulk email, staff notification emails), the
 *                                    workflow "email" + "templates" services, the mailbox sync skeleton when enabled
 */
import { filesConfig } from "../files/store.js";
import { fileApiRoutes, fileRoutes } from "../files/routes.js";
import { createEmailService } from "./service.js";
import { createSesTransport } from "./transport.js";
import { createOwnProviders } from "./ownProviders.js";
import { createSecretBox } from "../lib/secretBox.js";
import { emailPublicRoutes, sesEventsConfig } from "./publicRoutes.js";
import { emailRoutes } from "./routes.js";
import { createEmailDispatcher } from "./dispatcher.js";
import { createMailboxSync, mailboxCallbackRoutes, mailboxConfig, mailboxRoutes } from "./mailbox.js";
import { registerWorkflowService } from "../workflows/services.js";
import { snsDeps } from "./events.js";
import { activeCaller } from "../admin/people.js";
import { platformEmailRoutes } from "./platformEmail.js";

export function createMarketingContext({ pool, config = {}, env = process.env }) {
  const files = { ...filesConfig(env, { publicApiUrl: config.publicApiUrl, streamSecret: config.streamSecret }), ...(config.files || {}) };
  const transport = config.emailTransport !== undefined ? config.emailTransport : createSesTransport(env);
  const box = createSecretBox(config.credentialsKey || env.CREDENTIALS_KEY || "", { oldKeys: [config.credentialsKeyOld || env.CREDENTIALS_KEY_OLD].filter(Boolean) });
  const ownProviders = createOwnProviders(pool, { box, fetchImpl: config.emailFetch || fetch });
  const email = createEmailService({ pool, transport, files, env: { ...env, ...(config.emailEnv || {}) }, ownProviders });
  return { files, email, transport, env, ownProviders, apiUrl: files.publicApiUrl, ses: config.ses || sesEventsConfig(env), snsDeps: config.snsDeps || snsDeps, mailbox: config.mailbox || mailboxConfig(env), mailboxFetch: config.mailboxFetch || fetch };
}

/** Email templates for workflow email steps (services.templates). Other kinds (SMS) are not on this module. */
export function templatesService(pool) {
  return {
    async get(kind, id, accountId) {
      if (kind !== "email" || !id) return null;
      const { rows } = await pool.query("SELECT * FROM email_templates WHERE id = $1 AND sub_account_id = $2", [id, accountId]);
      const t = rows[0];
      return t ? { id: t.id, sub_account_id: t.sub_account_id, name: t.name, subject: t.subject, body: t.body, body_format: t.body_format, from_name: t.from_name, from_email: t.from_email } : null;
    },
  };
}

export function registerWorkflowEmail(pool, cx) {
  if (cx.email) registerWorkflowService("email", cx.email);
  registerWorkflowService("templates", templatesService(pool));
}

export function marketingPublicRoutes(app, { pool, identity, guard, HttpError, cx }) {
  fileRoutes(app, { pool, identity, guard, HttpError, cfg: cx.files });
  emailPublicRoutes(app, { pool, ses: cx.ses, deps: cx.snsDeps, log: (m) => app.log.warn(m) });
  mailboxCallbackRoutes(app, { pool, cfg: cx.mailbox, fetchImpl: cx.mailboxFetch });
}

export function marketingApiRoutes(api, { pool, guard, HttpError, cx }) {
  fileApiRoutes(api, { pool, guard, HttpError, cfg: cx.files });
  emailRoutes(api, { pool, guard, HttpError, email: cx.email, apiUrl: cx.apiUrl, files: cx.files });
  // the mailbox callables need an approved, active person (Firebase guard.requireActiveUser)
  const activeUser = async (req) => {
    try { return await activeCaller(pool, req); } catch (err) {
      if (err?.code && !err.statusCode) throw new HttpError(err.code === "unauthenticated" ? 401 : 403, err.code, err.message);
      throw err;
    }
  };
  mailboxRoutes(api, { pool, HttpError, cfg: cx.mailbox, activeUser, fetchImpl: cx.mailboxFetch });
  platformEmailRoutes(api, { pool, HttpError, transport: cx.transport || null, env: cx.env || process.env }); // Platform Settings > Email
}

export async function startEmailWorker({ pool, connect, config = {}, log = () => {} }) {
  const cx = createMarketingContext({ pool, config });
  registerWorkflowEmail(pool, cx);
  if (!cx.email) log("email: Amazon SES is not set up (AWS keys + EMAIL_FROM / WORKFLOW_EMAIL_FROM): campaigns and bulk email wait");
  const dispatcher = createEmailDispatcher({ pool, email: cx.email, files: cx.files, apiUrl: cx.apiUrl, log });
  await dispatcher.start({ connect });
  const sync = createMailboxSync({ pool, cfg: cx.mailbox, log });
  const syncTimer = sync.enabled ? setInterval(() => sync.runOnce().catch((e) => log(`mailbox sync: ${e.message}`)), 60000) : null;
  return {
    dispatcher,
    async stop() {
      if (syncTimer) clearInterval(syncTimer);
      await dispatcher.stop();
    },
  };
}
