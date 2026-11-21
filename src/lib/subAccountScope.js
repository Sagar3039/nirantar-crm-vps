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
