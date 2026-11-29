/**
 * Wiring of the admin modules (src/admin: tenancy writes, audit log, bell, reporting, custom values) into the API and
 * the worker. src/app.js and src/worker.js only call these (registration lines). docs/vps/ADMIN.md lists the routes.
 *
 * Callables (POST /v1/callables/<name>, body = the Firebase callable's data, answer = its result):
 *   ensureUserProfile, listUsers, setUserStatus, addTeamMember, listSubAccountStaff, inviteSubAccountStaff,
 *   resendStaffInvite, updateSubAccountStaff, assignSubAccountStaff, removeSubAccountStaff, assignSubAccountOwner,
 *   createSubAccountInvite, acceptSubAccountInvite, listSubAccountInvites, revokeSubAccountInvite, createSubAccount,
 *   subAccountLifecycle, subAccountContact, listAgencies, createAgency, updateAgency, deleteAgency, auditLogs,
 *   reportSummary, customSchema (save_value only)
 *   public (no sign-in): getSubAccountInvite, getPlatformStatus
 * REST:
 *   PATCH /v1/me/profile                       own profile (not the privileged fields)
 *   PATCH /v1/accounts/:a/settings             SubAccount fields the browser wrote (firestore.rules update rule)
 *   PATCH /v1/agencies/:id/settings            Agency fields the owner may write
 *   GET, PUT /v1/platform/settings             SystemSettings/platform_config (platform admins)
 *   GET /v1/accounts/:a/dashboard              dashboard widgets
 *   GET, POST /v1/accounts/:a/custom-values, PATCH, DELETE /v1/accounts/:a/custom-values/:id
 *   POST /v1/accounts/:a/tag-list, DELETE /v1/accounts/:a/tag-list/:name
 *   /v1/notifications ...                      the bell (src/admin/notifications.js)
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
  const team = createTeam({ pool, mail, appUrl, now, invalidate });
  const accounts = createAccounts({ pool, mail, sms, team, appUrl, now, invalidate });
  const reports = createReports({ pool });
  const audit = createAuditLogs({ pool, files: mk.files, now });
  const ctx = { mail, sms, appUrl, team, accounts, reports, audit, files: mk.files, identityRef };
  byConfig.set(config, ctx);
  return ctx;
}

function runner(HttpError) {
  return (fn) => async (req) => {
    try {
      return await fn(req, req.body && typeof req.body === "object" ? req.body : {});
    } catch (err) {
      if (err instanceof CallableError) throw new HttpError(STATUS_OF[err.code] || 400, err.code, err.message);
      if (err?.name === "BillingError") throw new HttpError(STATUS_OF[err.code] || 400, err.code, err.message);
      throw err;
    }
  };
}

/** Public routes (no sign-in): the invite preview and the platform status banner. */
export function registerAdminPublic(app, { pool, config, HttpError }) {
  const c = adminContext(pool, config);
  const run = runner(HttpError);
  app.post("/v1/callables/getSubAccountInvite", run((req, d) => c.team.getSubAccountInvite(req, d)));
  app.post("/v1/callables/getPlatformStatus", run(() => c.accounts.getPlatformStatus()));
}

/** Authenticated routes (inside /v1). */
export function registerAdminApi(api, { pool, HttpError, identity, config }) {
  const c = adminContext(pool, config, { identity });
  const run = runner(HttpError);
  const { team, accounts, reports, audit } = c;
  const callables = {
    ensureUserProfile: team.ensureProfile, listUsers: team.listUsers, setUserStatus: team.setUserStatus, addTeamMember: team.addTeamMember,
    listSubAccountStaff: team.listSubAccountStaff, inviteSubAccountStaff: team.inviteSubAccountStaff, resendStaffInvite: team.resendStaffInvite,
    updateSubAccountStaff: team.updateSubAccountStaff, assignSubAccountStaff: team.assignSubAccountStaff, removeSubAccountStaff: team.removeSubAccountStaff,
    assignSubAccountOwner: team.assignSubAccountOwner, createSubAccountInvite: team.createSubAccountInvite, acceptSubAccountInvite: team.acceptSubAccountInvite,
    listSubAccountInvites: team.listSubAccountInvites, revokeSubAccountInvite: team.revokeSubAccountInvite,
    createSubAccount: accounts.createSubAccount, subAccountLifecycle: accounts.subAccountLifecycle, subAccountContact: accounts.subAccountContact,
    listAgencies: accounts.listAgencies, createAgency: accounts.createAgency, updateAgency: accounts.updateAgency, deleteAgency: accounts.deleteAgency,
    auditLogs: audit.auditLogs, reportSummary: reports.reportSummary,
    customSchema: async (req, d) => {
      if (d.action !== "save_value") throw new CallableError("unimplemented", "Only custom values are saved on the VPS yet (custom fields and folders stay on Firebase).");
      return accounts.saveCustomValue(req, String(d.accountId || ""), d.id || null, d.data || {});
    },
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
  api.get("/accounts/:accountId/custom-values", run((req) => accounts.listCustomValues(req, acc(req))));
  api.post("/accounts/:accountId/custom-values", run((req, b) => accounts.saveCustomValue(req, acc(req), null, b)));
  api.patch("/accounts/:accountId/custom-values/:id", run((req, b) => accounts.saveCustomValue(req, acc(req), req.params.id, b)));
  api.delete("/accounts/:accountId/custom-values/:id", run((req) => accounts.deleteCustomValue(req, acc(req), req.params.id)));
  api.post("/accounts/:accountId/tag-list", run((req, b) => accounts.saveTag(req, acc(req), b)));
  api.delete("/accounts/:accountId/tag-list/:name", run((req) => accounts.removeTagFromList(req, acc(req), decodeURIComponent(req.params.name))));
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

/** Worker timers: audit retention + expired codes hourly; stale report roll-ups rebuilt every 10 minutes. -> { stop() } */
export function startAdminWorker(pool, { log = () => {} } = {}) {
  let busy = false;
  const hourly = async () => {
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
  const t1 = setInterval(hourly, 60 * 60 * 1000);
  const t2 = setInterval(rollups, 10 * 60 * 1000);
  setTimeout(rollups, 30000).unref?.();
  return { stop() { clearInterval(t1); clearInterval(t2); } };
}
