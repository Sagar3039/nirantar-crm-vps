/**
 * accountDeletion callable: what a customer can ask to have deleted (see deletion.js for what each one does).
 *
 *   { action: "workspace_status", accountId }                 admins of the workspace
 *   { action: "request_workspace", accountId, confirmName }   admins of the workspace -> scheduled, undoable
 *   { action: "undo_workspace", accountId }                   the agency owner; admins of the workspace only when the
 *                                                             workspace asked for the deletion itself
 *   { action: "agency_status", agencyId? }                    the agency owner
 *   { action: "request_agency", agencyId?, confirmName }      the agency owner -> scheduled, undoable
 *   { action: "undo_agency", agencyId? }                      the agency owner
 *   { action: "delete_login", uid, accountId? }               the agency owner; or, with accountId, an admin of that
 *                                                             workspace for someone who works only there
 *
 * "Admin of the workspace" is guard.requireSubAccountAdmin: platform admin, the owner of the agency the workspace
 * belongs to, the owner stamped on the workspace, or someone whose role IN THAT WORKSPACE is admin. Suspended and
 * unapproved people are refused by requireActiveUser before anything else.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { admin, db } = require("../lib/admin");
const guard = require("../lib/guard");
const { enforceRateLimit } = require("../lib/rateLimit");
const { writeAudit } = require("../lib/audit");
const { createDeletionService, DeletionError } = require("./deletion");

let _svc = null;
function deletionService() {
  if (!_svc) {
    _svc = createDeletionService({
      db,
      lifecycle: require("../billing/hooks").billingService().lifecycle,
      notifier: require("../lib/notify"),
      writeAudit,
      // A notice about deleting an account goes out from the platform, never through a sender the account controls.
      sendEmail: (message) => require("../email").sendEmailInternal({ ...message, platformSender: true, disableTracking: true, category: "security" }),
      auth: admin.auth(),
      removeFile: (path) => admin.storage().bucket().file(path).delete({ ignoreNotFound: true }),
    });
  }
  return _svc;
}

/** Errors of the deletion and lifecycle services carry an HttpsError code; anything else stays an internal error. */
function toHttpsError(err) {
  if (err instanceof DeletionError || err?.name === "DeletionError" || err?.name === "BillingError") {
    return new HttpsError(err.code || "failed-precondition", err.message);
  }
  return err;
}

const agencyWideFor = (profile, sub) => guard.isPlatformAdmin(profile)
  || (guard.isAgencyOwner(profile) && Boolean(sub?.agency_id) && profile?.agency_id === sub.agency_id);

async function workspaceCaller(request) {
  const accountId = request.data?.accountId;
  if (guard.isAgencyDefaultKey(accountId)) throw new HttpsError("invalid-argument", "Choose a workspace.");
  const caller = await guard.requireSubAccountAdmin(request, accountId);
  if (!caller.subAccount) throw new HttpsError("not-found", "Sub-account not found.");
  return { caller, sub: caller.subAccount, agencyWide: agencyWideFor(caller.profile, caller.subAccount) };
}

async function agencyCaller(request) {
  const first = await guard.requireActiveUser(request);
  const p = first.profile;
  const agencyId = guard.isPlatformAdmin(p) ? String(request.data?.agencyId || p.agency_id || "") : String(p.agency_id || "");
  if (!agencyId) throw new HttpsError("failed-precondition", "No agency is linked to your account.");
  const caller = await guard.requireAgencyOwner(request, agencyId);
  return { caller, agencyId };
}

const accountDeletion = onCall({ maxInstances: 2 }, async (request) => {
  const data = request.data || {};
  const action = String(data.action || "");
  const svc = deletionService();
  try {
    switch (action) {
      case "workspace_status": {
        const { sub, agencyWide } = await workspaceCaller(request);
        return await svc.workspaceStatus(sub, { agencyWide });
      }
      case "request_workspace": {
        const { caller, sub, agencyWide } = await workspaceCaller(request);
        await enforceRateLimit("account_deletion", sub.id, 10);
        return await svc.requestWorkspaceDeletion({ sub, caller, agencyWide, confirmName: data.confirmName });
      }
      case "undo_workspace": {
        // A workspace admin can undo only a deletion the workspace asked for; the agency's own, only the agency.
        const { caller, sub, agencyWide } = await workspaceCaller(request);
        await enforceRateLimit("account_deletion", sub.id, 10);
        return await svc.undoWorkspaceDeletion({ sub, caller, agencyWide });
      }
      case "agency_status": {
        const { agencyId } = await agencyCaller(request);
        return await svc.agencyStatus(agencyId);
      }
      case "request_agency": {
        const { caller, agencyId } = await agencyCaller(request);
        await enforceRateLimit("account_deletion", agencyId, 10);
        return await svc.requestAgencyDeletion({ agencyId, caller, confirmName: data.confirmName });
      }
      case "undo_agency": {
        const { caller, agencyId } = await agencyCaller(request);
        await enforceRateLimit("account_deletion", agencyId, 10);
        return await svc.undoAgencyDeletion({ agencyId, caller });
      }
      case "delete_login": {
        const targetUid = guard.requireString(data.uid, "uid");
        let caller;
        let viaAccountId = null;
        if (data.accountId) {
          ({ caller } = await workspaceCaller(request));
          viaAccountId = caller.accountId;
        } else {
          caller = await guard.requireAgencyAdmin(request);
        }
        await enforceRateLimit("login_deletion", caller.profile?.agency_id || caller.uid, 20);
        return await svc.deleteStaffLogin({ targetUid, caller, viaAccountId });
      }
      default:
        throw new HttpsError("invalid-argument", "Unknown action.");
    }
  } catch (err) {
    throw toHttpsError(err);
  }
});

module.exports = { accountDeletion, deletionService, toHttpsError };
