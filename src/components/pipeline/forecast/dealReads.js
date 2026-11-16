/**
 * Deal reads for screens outside the board (dashboards, reports, tasks, affiliates, forecast) that also work for staff
 * limited to "only assigned data": firestore.rules refuse any Deal query that is not limited to owner_id == uid /
 * follower_ids array-contains uid for them, so every read goes through pipelineOps.fetchDeals with the right flag.
 */
import { fetchDeals, isRestrictedUser } from "@/lib/pipelineOps";

/** Platform admins and agency owners see every deal of every sub-account they reach (never restricted). */
export function seesEveryDeal(user) {
  return Boolean(user?.isPlatformAdmin || user?.isAgencyOwner);
}

/**
 * The deals of one sub-account this person may read. `conds` are extra equality filters ([["status", "won"]]).
 * When the full read is refused for someone the profile did not mark as restricted (a profile loaded before the flag
 * was set), it is retried as their own / followed deals: the rules are the truth.
 */
export async function loadAccountDeals(user, accountId, conds = []) {
  const uid = user?.uid || null;
  const restricted = Boolean(uid) && isRestrictedUser(user, accountId);
  try {
    return await fetchDeals({ accountId, uid, restricted, conds });
  } catch (err) {
    if (err?.code === "permission-denied" && !restricted && uid && !seesEveryDeal(user)) {
      return fetchDeals({ accountId, uid, restricted: true, conds });
    }
    throw err;
  }
}

/**
 * Deals of several sub-accounts, one read each, so one refused or failed sub-account never hides the others.
 * Returns { rows, failedIds, error } (error = the first failure, for a message).
 */
export async function loadDealsForAccounts(user, accountIds = [], conds = []) {
  const ids = [...new Set((accountIds || []).filter(Boolean))];
  const parts = await Promise.all(
    ids.map((id) =>
      loadAccountDeals(user, id, conds).then(
        (rows) => ({ id, rows }),
        (error) => {
          console.warn(`Opportunities of ${id} could not be loaded:`, error?.code || error?.message || error);
          return { id, rows: [], error };
        }
      )
    )
  );
  const failed = parts.filter((p) => p.error);
  return { rows: parts.flatMap((p) => p.rows), failedIds: failed.map((p) => p.id), error: failed[0]?.error || null };
}

/** True when this person sees only their own / followed deals in at least one of these sub-accounts. */
export function anyRestricted(user, accountIds = []) {
  return Boolean(user?.uid) && (accountIds || []).some((id) => isRestrictedUser(user, id));
}

/** Plain words for a failed deal read. */
export function dealLoadMessage(err) {
  if (err?.code === "permission-denied") return "You do not have access to these opportunities.";
  if (err?.code === "unavailable") return "You seem to be offline. Refresh to try again.";
  if (err?.code === "failed-precondition") return "Opportunities could not be loaded right now (the database is still being prepared). Try again in a few minutes.";
  return "Opportunities could not be loaded. Refresh to try again.";
}
