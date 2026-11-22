/**
 * Which sub-accounts the agency Sub-Accounts page counts and lists. A platform admin loads every agency's
 * sub-accounts; when one agency is selected (the agency switcher / filter) the stats and list cover that agency
 * only, and when none is selected they say "Across all agencies" instead of "Across your agency".
 *
 * Pure: importable from Node tests.
 */

/** "all" / "" / null -> null; anything else is an agency id. */
export function selectedAgencyId(filter) {
  return filter && filter !== "all" ? filter : null;
}

export function scopeSubAccounts(accounts, { isPlatformAdmin = false, agencyFilter = null } = {}) {
  const list = Array.isArray(accounts) ? accounts : [];
  const agencyId = selectedAgencyId(agencyFilter);
  if (!isPlatformAdmin || !agencyId) return list;
  return list.filter((a) => a?.agency_id === agencyId);
}

/** Hint under "Total Accounts". */
export function subAccountScopeHint({ isPlatformAdmin = false, agencyFilter = null, agencyName = "" } = {}) {
  if (!isPlatformAdmin) return "Across your agency";
  if (!selectedAgencyId(agencyFilter)) return "Across all agencies";
  return agencyName ? `In ${agencyName}` : "In the selected agency";
}

/**
 * A sub-account's effective state. Pause / delete write `lifecycle_status` (functions/src/billing/lifecycle.js:
 * "paused", "pending_deletion"), and resume / undo write it back to "active"; `status` is the older informational
 * field ("active", "trial", "suspended"). Reading lifecycle_status first (as Platform > Sub-Accounts did) showed a
 * suspended or trial account as "Active" after any pause / resume.
 */
export function subAccountLifecycle(account) {
  const l = account?.lifecycle_status;
  if (l === "paused" || l === "pending_deletion") return l;
  return account?.status || "active";
}

/** Counts as an active sub-account: not suspended, paused or scheduled for deletion. */
export const isActiveSubAccount = (account) => !["suspended", "paused", "pending_deletion"].includes(subAccountLifecycle(account));
