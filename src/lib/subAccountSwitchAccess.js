/**
 * Can a person open a section (and a Settings tab) in another sub-account, as far as the switcher can tell before
 * that account loads: the agency's Features and Limits (enabled_features, the same gate as SubAccountLayout's outlet)
 * and the person's role there (the same locks the sidebar and the page walls use, SubAccountLocks.js). The plan is
 * checked by the page itself (UpgradeWall). Used with switchSubAccountPath (src/lib/subAccountSwitchPath.js).
 */
import { SUB_PATH_MODULE } from "@/lib/planAccess";
import { getScopedUser, isSubAccountAdminRole } from "@/lib/permissions";
import { pageRoleLock, settingsRoleLock } from "@/components/access/SubAccountLocks";

/** Pages every sub-account opens whatever its Features and Limits (the list SubAccountLayout's gate skips). */
const ALWAYS_ON = new Set(["launchpad", "dashboard", "app-marketplace", "settings-account", "suggestions", "support"]);

/** -> { canOpen(section), canOpenTab(tab) } for `user` in sub-account `acc` ({ id, agency_id, owner_uid, enabled_features }). */
export function sectionAccessIn(user, acc) {
  const isPlatformAdmin = Boolean(user?.isPlatformAdmin);
  const isAgencyOwner = Boolean(user?.isAgencyOwner) || user?.role === "agency_owner";
  const scopedRole = user?.subaccount_access?.[acc?.id]?.role || null;
  const agencyOwnerHere = isAgencyOwner && Boolean(acc?.agency_id) && acc.agency_id === user?.agency_id;
  const isAdmin = isPlatformAdmin || Boolean(user?.uid && acc?.owner_uid === user.uid) || agencyOwnerHere
    || isSubAccountAdminRole(scopedRole)
    || (!isAgencyOwner && !scopedRole && (user?.isSubAccountAdmin === true || user?.isSubAccountOwner === true));
  const ctx = { isAdmin, canManageBilling: isPlatformAdmin || agencyOwnerHere, scopedUser: getScopedUser(user, acc?.id, acc), pending: false };
  const features = Array.isArray(acc?.enabled_features) ? acc.enabled_features : null;
  return {
    canOpen: (section) => {
      if (features && !ALWAYS_ON.has(section)) {
        const mod = SUB_PATH_MODULE[section] || section;
        if (!features.includes(mod) && !features.includes(section)) return false;
      }
      return !pageRoleLock(section, ctx);
    },
    canOpenTab: (tab) => !settingsRoleLock(tab, ctx),
  };
}
