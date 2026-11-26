/**
 * TenantLock marker docs read by firestore.rules (one exists() per check keeps the rules inside their
 * 1,000-expression budget; reading SubAccount + Agency docs there used most of it):
 *
 *   TenantLock/{subAccountId}       the sub-account's own users are locked out
 *                                   (sub-account paused, SaaS client locked, or the whole agency locked)
 *   TenantLock/{subAccountId}__all  everyone is locked out, the agency owner included (the agency is locked)
 *   TenantLock/agency_{agencyId}    the same, for agency-level documents that have no sub-account
 *
 * The source of truth stays on the documents themselves: Agency.billing_locked / Agency.status "suspended"
 * and SubAccount.billing_locked / SubAccount.lifecycle_status "paused" or "pending_deletion" (written by billing /
 * lifecycle code). A sub-account waiting to be deleted locks its own users out at the data layer too, not only on the
 * screen (the access callable already shows them the lock screen); the agency owner can still open it.
 * The two triggers below keep the markers in step with them.
 */
require("../lib/admin"); // sets up the Firebase app: a function deployed from this module loads only this module
const { onDocumentWritten } = require("firebase-functions/v2/firestore");

const agencyIsLocked = (a) => Boolean(a && (a.billing_locked === true || a.status === "suspended"));
const subIsLocked = (s) => Boolean(s && (s.billing_locked === true || s.lifecycle_status === "paused" || s.lifecycle_status === "pending_deletion"));

/** Pure: which markers should exist for one sub-account. */
function markersFor(subAccountId, sub, agency) {
  const all = agencyIsLocked(agency);
  return { [subAccountId]: all || subIsLocked(sub), [`${subAccountId}__all`]: all };
}

async function setMarker(db, id, on, reason) {
  const ref = db.collection("TenantLock").doc(id);
  if (on) await ref.set({ reason, updated_at: new Date().toISOString() });
  else await ref.delete().catch(() => {});
}

/** Re-derives the markers of one sub-account. */
async function syncSubAccount(db, subAccountId, subData = undefined) {
  const sub = subData !== undefined ? subData : (await db.collection("SubAccount").doc(subAccountId).get()).data();
  if (!sub) {
    for (const id of [subAccountId, `${subAccountId}__all`]) await setMarker(db, id, false);
    return null;
  }
  const agency = sub.agency_id ? (await db.collection("Agency").doc(sub.agency_id).get()).data() : null;
  const want = markersFor(subAccountId, sub, agency);
  for (const [id, on] of Object.entries(want)) await setMarker(db, id, on, agencyIsLocked(agency) ? "agency" : "sub_account");
  return want;
}

/** Re-derives the agency marker and the markers of every sub-account in the agency. */
async function syncAgency(db, agencyId, agencyData = undefined) {
  const agency = agencyData !== undefined ? agencyData : (await db.collection("Agency").doc(agencyId).get()).data();
  await setMarker(db, `agency_${agencyId}`, agencyIsLocked(agency), "agency");
  const subs = await db.collection("SubAccount").where("agency_id", "==", agencyId).limit(5000).get();
  for (const d of subs.docs) {
    const want = markersFor(d.id, d.data(), agency);
    for (const [id, on] of Object.entries(want)) await setMarker(db, id, on, agencyIsLocked(agency) ? "agency" : "sub_account");
  }
  return subs.size;
}

const changed = (before, after, fields) => fields.some((f) => (before?.[f] ?? null) !== (after?.[f] ?? null));

const tenantLockOnAgency = onDocumentWritten({ document: "Agency/{agencyId}", retry: false }, async (event) => {
  const before = event.data?.before?.data?.();
  const after = event.data?.after?.data?.();
  if (!changed(before, after, ["billing_locked", "status"])) return;
  const { db } = require("../lib/admin");
  await syncAgency(db, event.params.agencyId, after || null);
});

const tenantLockOnSubAccount = onDocumentWritten({ document: "SubAccount/{subAccountId}", retry: false }, async (event) => {
  const before = event.data?.before?.data?.();
  const after = event.data?.after?.data?.();
  if (before && after && !changed(before, after, ["billing_locked", "lifecycle_status", "agency_id"])) return;
  const { db } = require("../lib/admin");
  await syncSubAccount(db, event.params.subAccountId, after || null);
});

module.exports = { markersFor, syncSubAccount, syncAgency, tenantLockOnAgency, tenantLockOnSubAccount };
