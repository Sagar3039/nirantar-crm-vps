const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { db } = require("./lib/admin");
const {
  requireActiveUser,
  requirePlatformAdmin,
  requireAgencyOwner,
  requireString,
  ROLES,
} = require("./lib/guard");
const { writeAudit } = require("./lib/audit");
const { billingSecretOptions } = require("./billing/providers/registry");

/**
 * Platform Admin is the only role that can create, suspend, or delete
 * agencies, or reassign agency ownership - it is the only role that
 * legitimately crosses the agency boundary.
 *
 * Billing follows the agency (B9): suspending pauses its billing (no renewals, retries or dunning, no new
 * commitments), reactivating restarts the billing clock at "now" (no catch-up charges), deleting cancels the
 * subscription and cancels its saved payment methods at the payment provider (billing/service.js
 * setPlatformSuspension / closeAgencyBilling).
 */

/** The billing service, loaded lazily (tests stub ../lib/admin before requiring this module). */
const billing = () => require("./billing/hooks").billingService();
/** BillingError (and LifecycleError) carry an HttpsError code; anything else is rethrown as is. */
const asHttps = (err) => (err && err.name === "BillingError" && err.code ? new HttpsError(err.code, err.message) : err);

async function getAgencyDoc(agencyId) {
  const snap = await db.collection("Agency").doc(agencyId).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

const listAgencies = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  // Platform admins see every agency. Agency owners see only their own
  // (used for e.g. an agency settings screen that reads agency metadata).
  if (caller.profile.role === ROLES.PLATFORM_ADMIN) {
    const snap = await db.collection("Agency").get();
    const agencies = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    return { agencies };
  }
  if (caller.profile.agency_id) {
    const agency = await getAgencyDoc(caller.profile.agency_id);
    return { agencies: agency ? [agency] : [] };
  }
  return { agencies: [] };
});

const createAgency = onCall(async (request) => {
  const caller = await requirePlatformAdmin(request);
  const name = requireString(request.data?.name, "name");
  const ownerEmail = typeof request.data?.owner_email === "string" ? request.data.owner_email.trim() : null;

  const now = new Date().toISOString();
  const ref = await db.collection("Agency").add({
    name,
    owner_email: ownerEmail,
    status: "active",
    created_at: now,
    updated_at: now,
  });

  await writeAudit({
    agencyId: ref.id, actor: caller, action: "agency.created", targetType: "agency", targetId: ref.id,
    summary: `Platform admin created agency "${name}"`, metadata: { owner_email: ownerEmail },
  });
  return { id: ref.id, name, owner_email: ownerEmail, status: "active" };
});

const updateAgency = onCall(async (request) => {
  const agencyId = requireString(request.data?.agencyId, "agencyId");
  const caller = await requireAgencyOwner(request, agencyId);

  const { name, status } = request.data || {};
  const patch = { updated_at: new Date().toISOString() };
  if (name !== undefined) patch.name = requireString(name, "name");
  if (status !== undefined) {
    // Suspension is a platform decision: an agency owner must never be able to lift their own.
    await requirePlatformAdmin(request);
    if (!["active", "suspended"].includes(status)) {
      throw new HttpsError("invalid-argument", "status must be 'active' or 'suspended'.");
    }
    patch.status = status;
  }

  await db.collection("Agency").doc(agencyId).set(patch, { merge: true });
  // B9: billing follows the platform's decision. Written after the Agency doc, which renewals also read, so a
  // failure here still leaves renewals paused for a suspended agency; reactivating again retries the restart.
  let billingResult = null;
  if (patch.status) {
    const reason = typeof request.data?.reason === "string" ? request.data.reason.trim().slice(0, 300) : null;
    try {
      billingResult = await billing().setPlatformSuspension(agencyId, patch.status === "suspended", { by: caller.uid, reason });
    } catch (err) {
      throw asHttps(err);
    }
  }
  await writeAudit({
    agencyId, actor: caller, action: patch.status ? `agency.${patch.status === "suspended" ? "suspended" : "reactivated"}` : "agency.updated",
    targetType: "agency", targetId: agencyId,
    summary: [patch.name ? `Renamed agency to "${patch.name}"` : null, patch.status ? `Agency status set to ${patch.status}${patch.status === "suspended" ? " (billing paused)" : " (billing restarted now)"}` : null].filter(Boolean).join("; ") || "Updated agency",
    ...(billingResult?.changed ? { metadata: { billing: patch.status === "suspended" ? "paused" : "resumed", saas_clients_resumed: billingResult.saas_clients_resumed || 0 } } : {}),
  });
  return { success: true, id: agencyId, ...patch, ...(billingResult ? { billing: { changed: Boolean(billingResult.changed), status: billingResult.account?.status || null } } : {}) };
});

// Deleting cancels the agency's saved payment methods at the payment provider, so it needs the provider secret.
const deleteAgency = onCall({ ...billingSecretOptions() }, async (request) => {
  const caller = await requirePlatformAdmin(request);
  const agencyId = requireString(request.data?.agencyId, "agencyId");

  // Refuse to delete an agency that still owns sub-accounts - force
  // an explicit cleanup first so tenant data is never silently orphaned.
  const subAccountsSnap = await db
    .collection("SubAccount")
    .where("agency_id", "==", agencyId)
    .limit(1)
    .get();
  if (!subAccountsSnap.empty) {
    throw new HttpsError(
      "failed-precondition",
      "This agency still has sub-accounts. Delete or reassign them first."
    );
  }

  const before = await getAgencyDoc(agencyId);
  // B9: stop the money first. A billing failure stops the deletion (nothing is deleted while it could still renew).
  let closed;
  try {
    closed = await billing().closeAgencyBilling(agencyId, { by: caller.uid });
  } catch (err) {
    throw asHttps(err);
  }
  await db.collection("Agency").doc(agencyId).delete();
  await writeAudit({
    agencyId, actor: caller, action: "agency.deleted", targetType: "agency", targetId: agencyId,
    summary: `Platform admin deleted agency "${before?.name || agencyId}"${closed.closed ? "; subscription cancelled and saved payment methods removed" : ""}`,
    metadata: {
      subscription_cancelled: Boolean(closed.closed), invoices_voided: closed.invoices_voided || 0,
      payment_methods_removed: closed.payment_methods_removed || 0, payment_methods_failed: closed.payment_methods_failed || 0,
    },
  });
  return { success: true, id: agencyId, billing: closed };
});

module.exports = { listAgencies, createAgency, updateAgency, deleteAgency, getAgencyDoc };
