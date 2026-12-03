/**
 * Wiring of the admin modules (src/admin: tenancy writes, audit log, bell, reporting, custom values) into the API and
 * the worker. src/app.js and src/worker.js only call these (registration lines). docs/vps/ADMIN.md lists the routes.
 *
 * Callables (POST /v1/callables/<name>, body = the Firebase callable's data, answer = its result):
 *   ensureUserProfile, listUsers, setUserStatus, addTeamMember, listSubAccountStaff, inviteSubAccountStaff,
 *   resendStaffInvite, updateSubAccountStaff, assignSubAccountStaff, removeSubAccountStaff, assignSubAccountOwner,
 *   createSubAccountInvite, acceptSubAccountInvite, listSubAccountInvites, revokeSubAccountInvite, createSubAccount,
 *   subAccountLifecycle, subAccountContact, listAgencies, createAgency, updateAgency, deleteAgency, auditLogs,
 *   reportSummary, customSchema (save_field / save_folder / seed_defaults / save_value: src/admin/customSchema.js), requestAccess, resolveAccessRequest, exportAccountData, accountDeletion
 *   (workspace actions), snapshots (src/admin/extras.js)
 *   bootstrapFirstAdmin, linkPhoneNumber, authEmail, revokeMySessions (src/admin/signIn.js), pushDevice (src/admin/push.js),
 *   saas (src/admin/saas.js)
 *   public (no sign-in): getSubAccountInvite, getPlatformStatus, authConfig, sendOtp, verifyOtp, passwordReset (sign-in
 *   optional), requestPasswordReset
 * REST:
 *   PATCH /v1/me/profile                       own profile (not the privileged fields)
 *   PATCH /v1/accounts/:a/settings             SubAccount fields the browser wrote (firestore.rules update rule)
 *   PATCH /v1/agencies/:id/settings            Agency fields the owner may write
 *   GET, PUT /v1/platform/settings             SystemSettings/platform_config (platform admins)
 *   GET /v1/accounts/:a/dashboard              dashboard widgets
 *   GET /v1/agencies/:id/dashboard?accounts=   agency Dashboard numbers of the PostgreSQL sub-accounts (summed)
 *   GET, POST /v1/accounts/:a/custom-values, PATCH, DELETE /v1/accounts/:a/custom-values/:id
 *   POST /v1/accounts/:a/tag-list, DELETE /v1/accounts/:a/tag-list/:name
 *   /v1/notifications ...                      the bell (src/admin/notifications.js)
 *   GET, PUT /v1/accounts/:a/brand-settings    BrandSettings/{accountId}
 *   GET /v1/access-requests?accountId=         pending AccessRequests sent to me (the requests panel)
 *   GET /v1/accounts/:a/custom-schema, PATCH|DELETE .../custom-schema/fields/:id | folders/:id   custom fields + folders
 */
import { STATUS_OF } from "../billing/core.js";
import { createMarketingContext } from "../email/register.js";
import { createConversationsContext } from "../conversations/context.js";
import { createWorkflowSmsService } from "../conversations/workflowSms.js";
import { isId } from "../lib/ids.js";
import { CallableError } from "./people.js";
import { createTeam } from "./team.js";
import { createAccounts } from "./accounts.js";
import { createReports, rollupHandler, rebuildStaleRollups } from "./reports.js";
import { createAuditLogs } from "./auditLogs.js";
import { auditEntriesHandler, pruneExpired } from "./audit.js";
import { notificationRoutes } from "./notifications.js";
import { createExtras } from "./extras.js";
import { createCustomSchema } from "./customSchema.js";
import { sharedAuthAdmin } from "../auth/firebaseAdmin.js";
import { createAuthRest } from "../auth/firebaseAuthRest.js";
import { createSignIn } from "./signIn.js";
import { createPush, messagingFromEnv } from "./push.js";
import { createSaas } from "./saas.js";
import { tenancyListRoutes } from "./tenancyLists.js";
import { sweepOffVps } from "./subAccountBackend.js";
import { filesConfig } from "../files/store.js";

const contexts = new WeakMap();

/** One context per (pool, config): mail through SES (src/email/service.js), SMS through the conversations send path. */
export function adminContext(pool, config = {}, { identity = null, env = process.env } = {}) {
  const byConfig = contexts.get(pool) || new WeakMap();
  contexts.set(pool, byConfig);
  if (byConfig.has(config)) {
    const hit = byConfig.get(config);
    if (identity && !hit.identityRef.current) hit.identityRef.current = identity;
    return hit;
  }
  const identityRef = { current: identity };
  const mk = createMarketingContext({ pool, config, env });
  const mailer = config.adminMailer !== undefined ? config.adminMailer : mk.email;
  const mail = mailer ? ({ accountId, to, subject, html, text, category }) => mailer.send({ accountId, to, subject, html, text, category, tags: { category }, skipSuppression: true, disableTracking: true }) : null;
  let smsSvc = config.adminSms;
  if (smsSvc === undefined) {
    try { smsSvc = createWorkflowSmsService(createConversationsContext({ pool, config })); } catch { smsSvc = null; }
  }
  const sms = smsSvc ? ({ accountId, to, message }) => (typeof smsSvc === "function" ? smsSvc({ accountId, to, message }) : smsSvc.send({ accountId, to, message, channel: "sms", internal: true, idempotencyKey: null })) : null;
  const appUrl = String(env.APP_ORIGIN || config.publicBaseUrl || "").replace(/\/+$/, "");
  const now = config.clock || (() => Date.now());
  const invalidate = () => { try { identityRef.current?.clearCache?.(); } catch { /* cache only */ } };
  // Firebase Authentication: the public REST API with the web API key (src/auth/firebaseAuthRest.js; Firebase e-mails
  // reset / verify links) and, only if a service-account key exists, firebase-admin (optional, src/auth/firebaseAdmin.js).
  const authAdmin = config.authAdmin !== undefined ? config.authAdmin : sharedAuthAdmin();
  const authRest = config.authRest !== undefined ? config.authRest : createAuthRest({ apiKey: env.FIREBASE_WEB_API_KEY || undefined });
  const log = config.adminLog || ((m) => console.warn(m));
  const team = createTeam({ pool, mail, appUrl, now, invalidate, authAdmin, log });
  const backendRef = { clear: () => {} }; // the API's backend_config cache (app.js), dropped when a sub-account joins pg_accounts
  const accounts = createAccounts({ pool, mail, sms, team, appUrl, now, invalidate, onBackendChange: () => { try { backendRef.clear(); } catch { /* cache only */ } } });
  accounts.invalidate = invalidate;
  const reports = createReports({ pool });
  const audit = createAuditLogs({ pool, files: mk.files, now });
  const extras = createExtras({ pool, mail, appUrl, files: mk.files, accounts, now, authAdmin });
  const schema = createCustomSchema({ pool, accounts, now });
  const signIn = createSignIn({ pool, mail, authAdmin, authRest, appUrl, now, env, platformSms: config.platformSms || null, log });
  const push = createPush({ pool, messaging: config.pushMessaging !== undefined ? config.pushMessaging : messagingFromEnv(env), now, log });
  const saas = createSaas({ pool, accounts, now });
  const ctx = { mail, sms, appUrl, team, accounts, reports, audit, extras, schema, signIn, push, saas, authAdmin, files: mk.files, identityRef, backendRef };
  byConfig.set(config, ctx);
  return ctx;
}

function runner(HttpError) {
  return (fn) => async (req) => {
    try {
      return await fn(req, req.body && typeof req.body === "object" ? req.body : {});
    } catch (err) {
      if (err instanceof CallableError) throw Object.assign(new HttpError(STATUS_OF[err.code] || 400, err.code, err.message), err.details != null ? { details: err.details } : {});
      if (err?.name === "BillingError") throw new HttpError(STATUS_OF[err.code] || 400, err.code, err.message);
      throw err;
    }
  };
}

/** Public routes (no sign-in): the invite preview and the platform status banner. */
export function registerAdminPublic(app, { pool, config, HttpError, identity = null }) {
  const c = adminContext(pool, config, { identity });
  const run = runner(HttpError);
  /** A sign-in is optional on these routes (passwordReset "self" / options): a valid token sets req.uid. */
  const maybeAuth = (fn) => async (req, d) => {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers?.authorization || "");
    if (m && identity?.verifyToken) {
      try { req.token = await identity.verifyToken(m[1]); req.uid = req.token.uid; } catch { /* treated as signed out */ }
    }
    return fn(req, d);
  };
  app.post("/v1/callables/getSubAccountInvite", run((req, d) => c.team.getSubAccountInvite(req, d)));
  app.post("/v1/callables/getPlatformStatus", run(() => c.accounts.getPlatformStatus()));
  // Sign-in helpers that were Cloud Functions (src/admin/signIn.js).
  app.post("/v1/callables/authConfig", run(() => c.signIn.authConfig()));
  app.post("/v1/callables/sendOtp", run((req, d) => c.signIn.sendOtp(req, d)));
  app.post("/v1/callables/verifyOtp", run((req, d) => c.signIn.verifyOtp(req, d)));
  app.post("/v1/callables/passwordReset", run(maybeAuth((req, d) => c.signIn.passwordReset(req, d))));
  app.post("/v1/callables/requestPasswordReset", run((req, d) => c.signIn.requestPasswordReset(req, d)));
}

/** Authenticated routes (inside /v1). */
export function registerAdminApi(api, { pool, HttpError, identity, config, backendConfig = null }) {
  const c = adminContext(pool, config, { identity });
  if (backendConfig?.clear) c.backendRef.clear = () => backendConfig.clear();
  const run = runner(HttpError);
  const { team, accounts, reports, audit, extras, schema, signIn, push, saas } = c;
  const callables = {
    ensureUserProfile: team.ensureProfile, listUsers: team.listUsers, setUserStatus: team.setUserStatus, addTeamMember: team.addTeamMember,
    listSubAccountStaff: team.listSubAccountStaff, inviteSubAccountStaff: team.inviteSubAccountStaff, resendStaffInvite: team.resendStaffInvite,
    updateSubAccountStaff: team.updateSubAccountStaff, assignSubAccountStaff: team.assignSubAccountStaff, removeSubAccountStaff: team.removeSubAccountStaff,
    assignSubAccountOwner: team.assignSubAccountOwner, createSubAccountInvite: team.createSubAccountInvite, acceptSubAccountInvite: team.acceptSubAccountInvite,
    listSubAccountInvites: team.listSubAccountInvites, revokeSubAccountInvite: team.revokeSubAccountInvite,
    createSubAccount: accounts.createSubAccount, subAccountLifecycle: accounts.subAccountLifecycle, subAccountContact: accounts.subAccountContact,
    listAgencies: accounts.listAgencies, createAgency: accounts.createAgency, updateAgency: accounts.updateAgency, deleteAgency: accounts.deleteAgency,
    auditLogs: audit.auditLogs, reportSummary: reports.reportSummary,
    requestAccess: extras.requestAccess, resolveAccessRequest: extras.resolveAccessRequest, exportAccountData: extras.exportAccountData,
    accountDeletion: extras.accountDeletion, snapshots: extras.snapshots,
    customSchema: schema.customSchema,
    // were Cloud Functions: first admin, sign-in helpers, web push, SaaS reselling
    bootstrapFirstAdmin: team.bootstrapFirstAdmin, linkPhoneNumber: signIn.linkPhoneNumber, authEmail: signIn.authEmail, revokeMySessions: signIn.revokeMySessions,
    pushDevice: push.pushDevice, saas: saas.saas,
  };
  for (const [name, fn] of Object.entries(callables)) api.post(`/callables/${name}`, run(fn));

  const acc = (req) => {
    if (!isId(req.params.accountId)) throw new HttpError(400, "invalid-argument", "accountId is required.");
    return req.params.accountId;
  };
  api.patch("/me/profile", run((req, b) => team.updateOwnProfile(req, b)));
  api.patch("/accounts/:accountId/settings", run((req, b) => accounts.saveSubAccountSettings(req, acc(req), b)));
  api.patch("/agencies/:agencyId/settings", run((req, b) => accounts.saveAgencySettings(req, req.params.agencyId, b)));
  api.get("/platform/settings", run((req) => accounts.getPlatformSettings(req)));
  api.put("/platform/settings", run((req, b) => accounts.savePlatformSettings(req, b)));
  api.get("/accounts/:accountId/dashboard", run((req) => reports.dashboard(req, acc(req))));
  api.get("/agencies/:agencyId/dashboard", run((req) => reports.agencyDashboard(req, req.params.agencyId, req.query?.accounts)));
  api.get("/accounts/:accountId/custom-values", run((req) => accounts.listCustomValues(req, acc(req))));
  api.post("/accounts/:accountId/custom-values", run((req, b) => accounts.saveCustomValue(req, acc(req), null, b)));
  api.patch("/accounts/:accountId/custom-values/:id", run((req, b) => accounts.saveCustomValue(req, acc(req), req.params.id, b)));
  api.delete("/accounts/:accountId/custom-values/:id", run((req) => accounts.deleteCustomValue(req, acc(req), req.params.id)));
  api.post("/accounts/:accountId/tag-list", run((req, b) => accounts.saveTag(req, acc(req), b)));
  api.delete("/accounts/:accountId/tag-list/:name", run((req) => accounts.removeTagFromList(req, acc(req), decodeURIComponent(req.params.name))));
  api.get("/accounts/:accountId/brand-settings", run((req) => extras.getBrandSettings(req, acc(req))));
  api.put("/accounts/:accountId/brand-settings", run((req, b) => extras.saveBrandSettings(req, acc(req), b)));
  api.get("/accounts/:accountId/custom-schema", run((req) => schema.listSchema(req, acc(req))));
  api.patch("/accounts/:accountId/custom-schema/fields/:id", run((req, b) => schema.updateField(req, acc(req), req.params.id, b)));
  api.delete("/accounts/:accountId/custom-schema/fields/:id", run((req) => schema.deleteField(req, acc(req), req.params.id)));
  api.patch("/accounts/:accountId/custom-schema/folders/:id", run((req, b) => schema.updateFolder(req, acc(req), req.params.id, b)));
  api.delete("/accounts/:accountId/custom-schema/folders/:id", run((req) => schema.deleteFolder(req, acc(req), req.params.id)));
  api.get("/access-requests", run((req) => extras.listAccessRequests(req, req.query || {})));
  api.get("/me/push-devices/:id", run((req) => push.deviceRegistered(req, req.params.id)));
  tenancyListRoutes(api, { pool, run }); // agency / platform lists (src/admin/tenancyLists.js)
  notificationRoutes(api, { pool, HttpError });
}

/** The /v1/me hook: link a first sign-in (placeholder / owner e-mail) before the profile is read. */
export function adminProfileLinker(pool, config, identity) {
  const c = adminContext(pool, config, { identity });
  return async (req) => {
    const { withTx } = await import("../db/tx.js");
    try {
      return await withTx(pool, { type: "user", id: req.uid, source: "web" }, (db) => c.team.linkOnSignIn(db, req));
    } catch (err) {
      if (err instanceof CallableError) return null; // identity in use etc.: /me answers without a profile
      throw err;
    }
  };
}

/** Outbox handlers: Firebase-style audit entries and the report roll-ups. */
export const adminEventHandlers = () => [auditEntriesHandler, rollupHandler];

/** Worker timers: audit retention + expired codes + expired exports hourly; stale report roll-ups and the off-VPS sub-account sweep every 10 minutes. -> { stop() } */
export function startAdminWorker(pool, { log = () => {}, config = {}, env = process.env } = {}) {
  let busy = false;
  const files = { ...filesConfig(env, { publicApiUrl: config.publicApiUrl, streamSecret: config.streamSecret }), ...(config.files || {}) };
  const extras = createExtras({ pool, files });
  const hourly = async () => {
    try {
      const x = await extras.cleanupExports();
      if (x.files_removed || x.records_removed) log(`[admin] exports cleanup ${JSON.stringify(x)}`);
    } catch (err) { log(`[admin] exports cleanup failed: ${err.message}`); }
    try {
      const n = await pruneExpired(pool);
      await pool.query("DELETE FROM verification_codes WHERE expires_at < now() - interval '1 day'");
      if (n) log(`[admin] audit retention removed ${n} entries`);
    } catch (err) { log(`[admin] retention failed: ${err.message}`); }
  };
  const rollups = async () => {
    if (busy) return;
    busy = true;
    try { await rebuildStaleRollups(pool, { max: 3, log }); } catch (err) { log(`[admin] roll-ups: ${err.message}`); } finally { busy = false; }
  };
  // Safety net: every sub-account on the VPS (src/admin/subAccountBackend.js sweepOffVps).
  const offVps = async () => {
    try {
      const r = await sweepOffVps(pool, { log: (m) => log(`[admin] ${m}`) });
      if (r.readded.length) log(`[admin] off-vps sweep put back ${r.readded.length}: ${r.readded.join(", ")}`);
    } catch (err) { log(`[admin] off-vps sweep failed: ${err.message}`); }
  };
  // Web push of new bell entries (src/admin/push.js): every 15 s, only with the FCM credential.
  const messaging = config.pushMessaging !== undefined ? config.pushMessaging : messagingFromEnv(env);
  const pusher = messaging ? createPush({ pool, messaging, log: (m) => log(`[admin] ${m}`) }) : null;
  let pushing = false;
  const pushTick = async () => {
    if (!pusher || pushing) return;
    pushing = true;
    try { await pusher.pushNewNotifications(); } catch (err) { log(`[admin] push: ${err.message}`); } finally { pushing = false; }
  };
  const t4 = pusher ? setInterval(pushTick, 15000) : null;
  const t1 = setInterval(hourly, 60 * 60 * 1000);
  const t2 = setInterval(rollups, 10 * 60 * 1000);
  const t3 = setInterval(offVps, 10 * 60 * 1000);
  setTimeout(rollups, 30000).unref?.();
  setTimeout(offVps, 60000).unref?.();
  return { stop() { clearInterval(t1); clearInterval(t2); clearInterval(t3); if (t4) clearInterval(t4); } };
}
