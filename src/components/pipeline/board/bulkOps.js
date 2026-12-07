/**
 * Helpers for opportunity writes made from the board. Bulk edits and deletes no longer loop here: they run on the
 * server (src/lib/bulkActions.js startDealsJob -> functions/src/opportunities/dealJobs.js), so closing the tab never
 * stops one half-way.
 */
import { cleanData } from "@/lib/cleanData";
import { t as tr } from "@/i18n";

/** Tenant keys and UI-only flags never go into an update (the rules reject tenant changes). */
export function updatableFields(fields) {
  const { id: _id, sub_account_id: _s, agency_id: _a, _legacy: _l, ...rest } = fields || {};
  return cleanData(rest);
}

/**
 * Plain words for a failed write. `verb` is a key of pipeline:board.write.verbs ("move", "delete_many"...); any other
 * text is used as it is.
 */
export function writeErrorMessage(err, verb = "save_change") {
  const v = tr(`pipeline:board.write.verbs.${verb}`, { defaultValue: verb });
  if (err?.code === "permission-denied") return tr("pipeline:board.write.permission", { verb: v });
  if (err?.code === "not-found") return tr("pipeline:board.write.not_found");
  if (err?.code === "unavailable") return tr("pipeline:board.write.offline");
  return tr("pipeline:board.write.failed", { verb: v });
}
