/**
 * Helpers for opportunity writes made from the board. Bulk edits and deletes no longer loop here: they run on the
 * server (src/lib/bulkActions.js startDealsJob -> functions/src/opportunities/dealJobs.js), so closing the tab never
 * stops one half-way.
 */
import { cleanData } from "@/lib/firestoreCrud";

/** Tenant keys and UI-only flags never go into an update (the rules reject tenant changes). */
export function updatableFields(fields) {
  const { id: _id, sub_account_id: _s, agency_id: _a, _legacy: _l, ...rest } = fields || {};
  return cleanData(rest);
}

/** Plain words for a failed write. */
export function writeErrorMessage(err, verb = "save the change") {
  if (err?.code === "permission-denied") return `You do not have permission to ${verb}.`;
  if (err?.code === "not-found") return "That opportunity no longer exists (someone may have deleted it).";
  if (err?.code === "unavailable") return "You seem to be offline. Check your connection and try again.";
  return `Could not ${verb}. Try again.`;
}
