/**
 * What vendor/service.cjs (functions/src/support/service.js) needs from functions/src/lib/guard.js: the pure profile
 * checks, copied unchanged (no Firestore, no request). Keep in step with lib/guard.js.
 */
"use strict";

const isPlatformAdmin = (profile) => profile?.role === "platform_admin" || profile?.role === "platformAdmin";
const isAgencyOwner = (profile) => ["agency_owner", "agency_admin", "admin", "owner"].includes(profile?.role);
const isSubAccountOwnerOf = (subAccount, uid) => Boolean(subAccount?.owner_uid && uid && subAccount.owner_uid === uid);
const assignedSubaccountsOf = (profile) => (Array.isArray(profile?.assigned_subaccounts) ? profile.assigned_subaccounts : []);

function isSuspendedInSubAccount(profile, accId, subAgencyId) {
  if (profile?.subaccount_access?.[accId]?.status !== "suspended") return false;
  return !(isAgencyOwner(profile) && subAgencyId && subAgencyId === (profile?.agency_id || null));
}

function canReachSubAccount(profile, subAccount, uid = null) {
  if (!profile || profile.status !== "active" || !subAccount) return false;
  if (isPlatformAdmin(profile)) return true;
  const subAgencyId = subAccount.agency_id || null;
  if (!profile.agency_id || isSuspendedInSubAccount(profile, subAccount.id, subAgencyId)) return false;
  if (isSubAccountOwnerOf(subAccount, uid) || profile.subaccount_access?.[subAccount.id]) return true;
  if (!subAgencyId || subAgencyId !== profile.agency_id) return false;
  return isAgencyOwner(profile) || assignedSubaccountsOf(profile).includes(subAccount.id);
}

module.exports = { isPlatformAdmin, isAgencyOwner, isSubAccountOwnerOf, canReachSubAccount };
