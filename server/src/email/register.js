/**
 * Wiring of the files + email modules (src/files, src/email) into the API (app.js) and the worker (worker.js), so
 * those shared files only carry registration lines.
 *
 *   createMarketingContext({ pool, config, env })  -> { files, email, apiUrl, ses, mailbox, mailboxMail, inbound }
 *     config.files / config.emailTransport / config.ses / config.mailbox override the environment (tests: a temp files
 *     dir, the fake transport, a test SNS topic); config.emailFetch: the fetch of a workspace's own SES / SendGrid
 *     account (src/email/ownProviders.js, keys sealed with CREDENTIALS_KEY); config.inbound: the inbound e-mail settings
 *     (src/email/inbound.js inboundConfig)
 *   marketingPublicRoutes(app, ...)   GET /v1/files/*, /t/o, /t/c, /unsubscribe, POST /hooks/ses-events, mailbox callback,
 *                                    POST /hooks/ses-inbound, /hooks/email-inbound, /hooks/sendgrid-events, GET /v1/media-zips/:id,
 *                                    GET /hooks/media/callback
 *   marketingApiRoutes(api, ...)      /v1 files + media (+ mediaZip, mediaLibrary) + email + mailboxes (+ their callables) + platformEmail
 *   startEmailWorker({ pool, connect, log })   the dispatcher (campaigns, bulk email, staff notification emails), the
 *                                    workflow "email" (+ the owner's mailbox) and "templates" services, the mailbox inbox sync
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
import { mailboxCallbackRoutes, mailboxConfig, mailboxRoutes } from "./mailbox.js";
import { createMailboxMail, withMailboxSender } from "./mailboxMail.js";
import { createMailboxSync } from "./mailboxSync.js";
import { inboundConfig, inboundEmailRoutes, pruneInboundSeen } from "./inbound.js";
import { sendgridEventRoutes } from "./sendgridEvents.js";
import { mediaZipPublicRoutes, mediaZipRoutes } from "../files/mediaZip.js";
import { mediaLibraryCallbackRoutes, mediaLibraryFor, mediaLibraryRoutes } from "../files/mediaLibrary.js";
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
  const mailbox = config.mailbox || mailboxConfig(env);
  const mailboxFetch = config.mailboxFetch || fetch;
  const mailboxMail = createMailboxMail({ pool, cfg: mailbox, fetchImpl: mailboxFetch });
  const inbound = { ...inboundConfig(env, { files }), ...(config.inbound || {}), files };
  // Media Storage outside sources (stock, link import, Drive, Canva, AI images, "used in"); config.mediaLibrary: test fakes
  const media = mediaLibraryFor(pool, files, { env, ...(config.mediaLibrary || {}) });
  return { files, media, mediaCheckModule: config.mediaLibrary?.checkModule || null, email, transport, env, ownProviders, apiUrl: files.publicApiUrl, ses: config.ses || sesEventsConfig(env), snsDeps: config.snsDeps || snsDeps, mailbox, mailboxFetch, mailboxMail, inbound, inboundDeps: config.inboundDeps || {}, emailEnv: config.emailEnv || {}, sesIdentityClient: config.sesIdentityClient };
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
  if (cx.email) registerWorkflowService("email", withMailboxSender(cx.email, cx.mailboxMail));
  registerWorkflowService("templates", templatesService(pool));
}

export function marketingPublicRoutes(app, { pool, identity, guard, HttpError, cx }) {
  fileRoutes(app, { pool, identity, guard, HttpError, cfg: cx.files });
  emailPublicRoutes(app, { pool, ses: cx.ses, deps: cx.snsDeps, log: (m) => app.log.warn(m) });
  mailboxCallbackRoutes(app, { pool, cfg: cx.mailbox, fetchImpl: cx.mailboxFetch });
  inboundEmailRoutes(app, { pool, cfg: cx.inbound, deps: cx.inboundDeps, log: (m) => app.log.warn(m) }); // SES receiving + SendGrid Inbound Parse
  sendgridEventRoutes(app, { pool, env: { ...(cx.env || process.env), ...cx.emailEnv }, log: (m) => app.log.warn(m) });
  mediaZipPublicRoutes(app, { pool, cfg: cx.files, log: (m) => app.log.warn(m) });
  if (cx.media) mediaLibraryCallbackRoutes(app, { svc: cx.media, log: (m) => app.log.warn(m) }); // GET /hooks/media/callback (Drive / Canva consent)
}

export function marketingApiRoutes(api, { pool, guard, HttpError, cx }) {
  fileApiRoutes(api, { pool, guard, HttpError, cfg: cx.files });
  mediaZipRoutes(api, { pool, guard, HttpError, cfg: cx.files }); // Media Storage "Download as zip"
  if (cx.media) mediaLibraryRoutes(api, { pool, guard, HttpError, svc: cx.media, ...(cx.mediaCheckModule ? { checkModule: cx.mediaCheckModule } : {}), log: (m) => api.log.warn(m) }); // mediaLibrary callable + media status
  emailRoutes(api, { pool, guard, HttpError, email: cx.email, apiUrl: cx.apiUrl, files: cx.files });
  // the mailbox callables need an approved, active person (Firebase guard.requireActiveUser)
  const activeUser = async (req) => {
    try { return await activeCaller(pool, req); } catch (err) {
      if (err?.code && !err.statusCode) throw new HttpError(err.code === "unauthenticated" ? 401 : 403, err.code, err.message);
      throw err;
    }
  };
  mailboxRoutes(api, { pool, HttpError, cfg: cx.mailbox, activeUser, fetchImpl: cx.mailboxFetch });
  platformEmailRoutes(api, { pool, HttpError, transport: cx.transport || null, env: cx.env || process.env, identityClient: cx.sesIdentityClient }); // Platform Settings > Email
}

export async function startEmailWorker({ pool, connect, config = {}, log = () => {} }) {
  const cx = createMarketingContext({ pool, config });
  registerWorkflowEmail(pool, cx);
  if (!cx.email) log("email: Amazon SES is not set up (AWS keys + EMAIL_FROM / WORKFLOW_EMAIL_FROM): campaigns and bulk email wait");
  const dispatcher = createEmailDispatcher({ pool, email: cx.email, files: cx.files, apiUrl: cx.apiUrl, log });
  await dispatcher.start({ connect });
  const sync = createMailboxSync({ pool, cfg: cx.mailbox, fetchImpl: cx.mailboxFetch, mail: cx.mailboxMail, log });
  let syncing = false;
  const syncTick = async () => {
    if (syncing) return;
    syncing = true;
    try { await sync.runDue(); } catch (e) { log(`mailbox sync: ${e.message}`); } finally { syncing = false; }
  };
  const syncTimer = sync.enabled ? setInterval(syncTick, 60000) : null;
  const pruneTimer = setInterval(() => pruneInboundSeen(pool).catch(() => {}), 6 * 3600 * 1000);
  return {
    cx, // the conversations' scheduled emails go out on it too (src/worker.js)
    dispatcher,
    async stop() {
      if (syncTimer) clearInterval(syncTimer);
      clearInterval(pruneTimer);
      await dispatcher.stop();
    },
  };
}
