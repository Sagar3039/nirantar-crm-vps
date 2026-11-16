/**
 * Workflow callables (deployed to us-east1, see functionRegions.json; exported through growthTriggers.cloudFunctions).
 *
 *   transferWorkflowOwner({ accountId, automationId, newOwnerUid })
 *       Sub-account admins only. The owner decides whose mailbox workflow emails use; when the owner leaves, an admin
 *       hands the workflow to an active team member (the browser can never change owner_uid itself).
 *   retryWorkflowRun({ accountId, runId })
 *       "Create and edit workflows" permission. A failed / partially failed enrollment is parked again at its failed
 *       step: that step runs once more (the steps after it already ran). An enrollment interrupted by a server restart
 *       continues from the step it was on.
 *   getWorkflowWebhookUrl({ accountId, automationId, rotate })
 *       "Create and edit workflows" permission. Returns the workflow's inbound-webhook URL; the secret lives in the
 *       server-only AutomationSecret/{automationId}, so viewers never see it. rotate: true issues a new URL (the old
 *       one stops working). An old secret stored in the trigger config is moved there, so existing URLs keep working
 *       until they are rotated.
 */
const crypto = require("node:crypto");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { db } = require("../lib/admin");
const {
  requireActiveUser, requireAccountAccess, requireString, assertStaffCan, loadSubAccount,
  isPlatformAdmin, isAgencyOwner, isSubAccountAdmin, isSubAccountOwnerOf,
} = require("../lib/guard");
const { MAILBOX_SECRETS } = require("../mailbox");
const engine = require("./engine");
const runner = require("./runner");

function callerName(caller) {
  const p = caller?.profile || {};
  return p.display_name || `${p.first_name || ""} ${p.last_name || ""}`.trim() || p.email || "a team member";
}

async function loadWorkflow(automationId, accountId) {
  const snap = await db.collection("Automation").doc(automationId).get();
  if (!snap.exists) throw new HttpsError("not-found", "Workflow not found.");
  const automation = { id: snap.id, ...snap.data() };
  if (automation.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Workflow does not belong to this sub-account.");
  if (automation.deleted_at) throw new HttpsError("not-found", "This workflow was deleted.");
  return automation;
}

// ---- Owner transfer -----------------------------------------------------------------

/** Platform admin, the agency's owner, the sub-account's owner or one of its admins. */
function isSubAccountAdminCaller(caller, accountId, subAccount) {
  const p = caller.profile || {};
  return isPlatformAdmin(p) || isAgencyOwner(p) || isSubAccountOwnerOf(subAccount, caller.uid) || isSubAccountAdmin(p, accountId);
}

async function transferOwner(caller, { accountId, automationId, newOwnerUid }) {
  const subAccount = await loadSubAccount(accountId);
  if (!isSubAccountAdminCaller(caller, accountId, subAccount)) {
    throw new HttpsError("permission-denied", "Only a sub-account admin can change who owns a workflow.");
  }
  const automation = await loadWorkflow(automationId, accountId);
  const snap = await db.collection("Users").doc(newOwnerUid).get();
  const profile = snap.exists ? { id: snap.id, ...snap.data() } : null;
  const role = profile?.subaccount_access?.[accountId]?.role || profile?.role;
  if (!profile || role === "viewer" || !runner.userCanAccessSubAccount(profile, subAccount)) {
    throw new HttpsError("failed-precondition", "Choose an active member of this sub-account's team (viewers can't own workflows).");
  }
  const name = profile.display_name || `${profile.first_name || ""} ${profile.last_name || ""}`.trim() || profile.full_name || profile.email || "Team member";
  if (automation.owner_uid === newOwnerUid) return { success: true, owner_uid: newOwnerUid, owner_name: name, changed: false };
  const now = new Date().toISOString();
  await db.collection("Automation").doc(automationId).update({
    owner_uid: newOwnerUid, owner_name: name, owner_email: profile.email || "",
    owner_changed_at: now, owner_changed_by: caller.uid, updated_at: now, updated_by: caller.uid,
  });
  await require("../lib/audit").writeAudit({
    agencyId: subAccount?.agency_id || null, subAccountId: accountId, actor: { uid: caller.uid, email: caller.profile?.email },
    action: "settings.workflow_owner", targetType: "workflow", targetId: automationId,
    summary: `Workflow "${automation.name || automationId}" now belongs to ${name}`,
    metadata: { from: automation.owner_uid || null, to: newOwnerUid },
  });
  return { success: true, owner_uid: newOwnerUid, owner_name: name, changed: true };
}

const transferWorkflowOwner = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const automationId = requireString(request.data?.automationId, "automationId");
  const newOwnerUid = requireString(request.data?.newOwnerUid, "newOwnerUid");
  return transferOwner(caller, { accountId, automationId, newOwnerUid });
});

// ---- Retry a failed enrollment --------------------------------------------------------

async function retryRun({ runId, accountId, by = "a team member" }) {
  const ref = db.collection("AutomationRun").doc(runId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Enrollment not found.");
  const run = snap.data();
  if (run.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Enrollment does not belong to this sub-account.");
  if (run.is_test) throw new HttpsError("failed-precondition", "Test runs can't be retried - run the test again.");
  if (run.status !== "failed" && run.status !== "partial") throw new HttpsError("failed-precondition", "Only enrollments with a failed step can be retried.");
  const automation = await loadWorkflow(run.automation_id, accountId);
  if (automation.status !== "active") throw new HttpsError("failed-precondition", "Publish the workflow again before retrying.");
  let program;
  try {
    program = engine.compileProgram(engine.getSteps(automation));
  } catch (err) {
    throw new HttpsError("failed-precondition", `This workflow can't run: ${err.message} Fix its steps first.`);
  }

  // Where to restart: an interrupted run continues from its step; otherwise the latest failed action runs again.
  const steps = Array.isArray(run.steps) ? run.steps : [];
  const last = steps[steps.length - 1];
  const interrupted = Boolean(last && last.kind === "error" && !last.node_id && run.current_node_id && program.nodes[run.current_node_id]);
  const failed = [...steps].reverse().find((s) => s.status === "failed" && !s.superseded && s.node_id && program.nodes[s.node_id]?.node.kind === engine.STEP_KINDS.ACTION);
  let restartAt;
  let single;
  if (interrupted) { restartAt = run.current_node_id; single = false; }
  else if (failed) { restartAt = failed.node_id; single = true; }
  else throw new HttpsError("failed-precondition", "There is no failed step to retry (it may have been removed from the workflow).");
  const stepName = program.nodes[restartAt].node.name || program.nodes[restartAt].node.type || "step";

  // The contact may have entered the workflow again since: never two active runs for one contact.
  const recordScoped = runner.isRecordScoped({ recordId: run.record_id, collection: run.record_collection });
  const lockId = run.lock_id || runner.lockIdFor(run.automation_id, run.contact_id, recordScoped ? run.record_id : null);
  const locked = await runner.acquireLock(lockId, { runId, automationId: run.automation_id, contactId: run.contact_id, recordId: recordScoped ? run.record_id : null, subAccountId: accountId });
  if (!locked) throw new HttpsError("failed-precondition", "This contact is in this workflow again right now - retry after that enrollment finishes.");

  const nowIso = new Date().toISOString();
  const ok = await db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (!cur.exists || cur.data().status !== run.status) return false;
    const log = [...(cur.data().steps || [])];
    runner.logStep(log, { kind: "info", status: "info", message: single ? `Retrying "${stepName}" (requested by ${by}).` : `Continuing from "${stepName}" (requested by ${by}).` });
    tx.update(ref, {
      status: "waiting", current_node_id: restartAt, resume_at: nowIso, queued: true, retry: null, retry_mode: single ? "single" : null,
      claimed_at: null, finished_at: null, expires_at: null, wait_for_reply: false, wait_for_link: null, lock_id: lockId, steps: runner.trimSteps(log),
    });
    return true;
  });
  if (!ok) {
    const now = await ref.get();
    if (!now.exists || !runner.ACTIVE_STATUSES.has(now.data().status)) await runner.releaseLock(runId, lockId);
    throw new HttpsError("failed-precondition", "This enrollment changed in the meantime - refresh and try again.");
  }
  // It counts as active again; the finish of the retry counts it once more, so undo the first finish.
  await runner.bumpStats(run.automation_id, { enrolled_active: 1, run_count: -1, ...runner.finishCounters(run.status, -1) });
  return { success: true, runId, restartAt, mode: single ? "step" : "continue" };
}

const retryWorkflowRun = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "automation", "edit_workflows", "retry workflow enrollments", await loadSubAccount(accountId));
  const runId = requireString(request.data?.runId, "runId");
  return retryRun({ runId, accountId, by: callerName(caller) });
});

// ---- Inbound webhook URL ---------------------------------------------------------------

const newSecret = () => crypto.randomBytes(24).toString("hex");

function webhookUrl(automationId, secret) {
  const { directFunctionUrl } = require("../lib/functionUrl");
  return `${directFunctionUrl("automationWebhook")}/${encodeURIComponent(automationId)}/${secret}`;
}

/** Remove any webhook secret from the workflow doc itself (readable by viewers). */
function triggersWithoutSecrets(automation) {
  let changed = false;
  const strip = (t) => {
    if (!t || typeof t !== "object" || !t.config || !("webhook_secret" in t.config)) return t;
    changed = true;
    const { webhook_secret: _secret, ...config } = t.config; // eslint-disable-line no-unused-vars
    return { ...t, config };
  };
  const patch = {};
  if (Array.isArray(automation.triggers)) patch.triggers = automation.triggers.map(strip);
  if (automation.trigger && typeof automation.trigger === "object") patch.trigger = strip(automation.trigger);
  return changed ? patch : null;
}

async function webhookUrlFor(automation, { rotate = false } = {}) {
  const ref = db.collection("AutomationSecret").doc(automation.id);
  const legacy = engine.getTriggers(automation).find((t) => t.type === engine.TRIGGER_TYPES.INBOUND_WEBHOOK && t.config?.webhook_secret)?.config.webhook_secret || null;
  const nowIso = new Date().toISOString();
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists ? snap.data() : null;
    if (current?.secret && !rotate) return { secret: current.secret, rotated: false, created_at: current.created_at || null };
    // First call: keep the URL the workflow already had (legacy secret), so connected forms keep working.
    const secret = rotate || !legacy ? newSecret() : String(legacy);
    tx.set(ref, {
      secret, automation_id: automation.id, sub_account_id: automation.sub_account_id,
      created_at: current?.created_at || nowIso, rotated_at: rotate ? nowIso : current?.rotated_at || null,
    });
    return { secret, rotated: rotate, created_at: current?.created_at || nowIso };
  });
  const strip = triggersWithoutSecrets(automation);
  if (strip) await db.collection("Automation").doc(automation.id).update(strip).catch((err) => console.warn(`[automation] webhook secret not removed from ${automation.id}:`, err?.message));
  return { url: webhookUrl(automation.id, result.secret), rotated: result.rotated, created_at: result.created_at };
}

const getWorkflowWebhookUrl = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "automation", "edit_workflows", "see or change workflow webhook URLs", await loadSubAccount(accountId));
  const automationId = requireString(request.data?.automationId, "automationId");
  const automation = await loadWorkflow(automationId, accountId);
  return { success: true, ...(await webhookUrlFor(automation, { rotate: request.data?.rotate === true })) };
});

module.exports = { transferWorkflowOwner, retryWorkflowRun, getWorkflowWebhookUrl, transferOwner, retryRun, webhookUrlFor, triggersWithoutSecrets };
