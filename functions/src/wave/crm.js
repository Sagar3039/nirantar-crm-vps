/**
 * Wave module "crm": Cloud Functions added by the crm build agent. Every export here is
 * re-exported from functions/index.js automatically (see the wave block at the bottom of index.js).
 *
 * Callables
 *   migrateOpportunities({ accountId })                       -> { migrated, mirrorsRemoved, total }
 *   mergeContacts({ accountId, primaryId, duplicateIds, fieldChoices }) -> { primaryId, mergedCount, moved, skipped, contact }
 *   crmListAssignees({ accountId })                            -> { users: [{ id, name, email, role }] }
 *   crmListContactPayments({ accountId, contactId })           -> { invoices: [...], transactions: [...] }
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { db } = require("../lib/admin");
const { requireAccountAccess, requirePermission, requireSubAccountAdmin, requireString, loadSubAccount } = require("../lib/guard");
const model = require("./crmModel");
const { currencyFor } = require("../lib/dealModel");
const auditContext = require("../audit/context");
const auditEvents = require("../audit/events");
const { stampFields } = require("../audit/model");

/** Turn the model's coded errors into HttpsErrors; let HttpsErrors through untouched. */
async function guarded(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    if (err && typeof err.code === "string" && ["invalid-argument", "not-found", "permission-denied", "failed-precondition"].includes(err.code)) {
      throw new HttpsError(err.code, err.message);
    }
    console.error("[crm] callable failed:", err);
    throw new HttpsError("internal", "Something went wrong. Try again in a moment.");
  }
}

/** Copies the sub-account's legacy Opportunity docs into Deal and deletes them. */
const migrateOpportunities = onCall({ timeoutSeconds: 300, memory: "512MiB" }, async (request) => guarded(async () => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  await requirePermission(request, accountId, "opportunities", "edit");
  const sub = await loadSubAccount(accountId);
  return model.runMigrateOpportunities(db, { accountId, agencyId: sub?.agency_id || null, currency: currencyFor(sub) });
}));

/** Merges duplicate contacts into one, re-pointing related records. */
const mergeContacts = onCall({ timeoutSeconds: 300, memory: "512MiB" }, async (request) => guarded(async () => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "contacts", "delete");
  const d = request.data || {};
  const primaryId = requireString(d.primaryId, "primaryId");
  const fieldChoices = d.fieldChoices && typeof d.fieldChoices === "object" && !Array.isArray(d.fieldChoices) ? d.fieldChoices : {};
  const profile = caller.profile || {};
  const sub = await loadSubAccount(accountId);
  const who = auditContext.callerActor(caller, { tenantAgencyId: sub?.agency_id || null });
  const out = await model.runMergeContacts(db, {
    accountId,
    primaryId,
    duplicateIds: d.duplicateIds,
    fieldChoices,
    actor: { email: profile.email || request.auth?.token?.email || null, name: profile.display_name || profile.first_name || null },
    stamp: who ? stampFields(who) : null,
  });
  // Audit log: "Contacts Merged" on the contact kept and on each one removed (deleting them names nobody otherwise).
  await auditEvents.contactsMerged({ accountId, agencyId: sub?.agency_id || null, caller: who, primary: out.contact, duplicates: out.merged || [], request });
  return out;
}));

/** Users who can own / follow records in this sub-account (any signed-in member may list them). */
const crmListAssignees = onCall(async (request) => guarded(async () => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const subAccount = await loadSubAccount(accountId);
  if (!subAccount) throw new HttpsError("not-found", "Sub-account not found.");
  return { users: await model.runListAssignees(db, { accountId, subAccount }) };
}));

/** A contact's invoices and transactions (billing data: sub-account admins and above only). */
const crmListContactPayments = onCall(async (request) => guarded(async () => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  await requireSubAccountAdmin(request, accountId);
  const contactId = requireString(request.data?.contactId, "contactId");
  return model.runListContactPayments(db, { accountId, contactId });
}));

module.exports = { migrateOpportunities, mergeContacts, crmListAssignees, crmListContactPayments };
