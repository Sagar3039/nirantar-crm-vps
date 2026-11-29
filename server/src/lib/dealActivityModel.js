/**
 * Opportunity timeline entries (Activity docs with type "opportunity" and deal_id) for a deal change, the same titles
 * and descriptions the Firebase browser writes (src/components/pipeline/PipelineBoard.jsx logActivity,
 * modal/ContactOpportunities.jsx logDealActivity):
 *   created          "New Opportunity: <title>"           "Value: <money> in stage "<stage>""
 *   stage / pipeline "Opportunity Moved: <title>"         "Stage changed from "<a>" to "<b>"" (+ from_stage_id, to_stage_id, pipeline_id)
 *   status           "Opportunity Marked Won: <title>"    "Status set to won" | "Lost reason: <r> - <note>"
 *   undo (board)     "Opportunity Change Undone: <title>" "Status set back to <s>" | "Moved back to "<stage>""
 * Pure (no database). On Firebase only the browser wrote these, so only changes a person made in the app get one
 * (outbox actor type "user"); bulk jobs, imports, workflows and the public API write none, as before.
 */

export const STATUS_ACTIVITY = { won: "Marked Won", lost: "Marked Lost", abandoned: "Marked Abandoned", open: "Reopened" };

/** pipelineOps.formatMoney (Intl, narrow symbol, no decimals for whole amounts). */
export function formatMoney(amount, currency = "USD") {
  const n = Number(amount) || 0;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currencyDisplay: "narrowSymbol", currency, maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
  } catch {
    return `${currency} ${n.toLocaleString("en-US")}`;
  }
}

export const stageMoveText = (fromName, toName) => `Stage changed${fromName ? ` from "${fromName}"` : ""} to "${toName || ""}"`;

const statusOf = (d) => String(d?.status || "open").toLowerCase();
const lostText = (d) => (d.lost_reason ? `Lost reason: ${d.lost_reason}${d.lost_note ? ` - ${d.lost_note}` : ""}` : null);

/**
 * -> [{ title, description, extra }] for one deal change (before = null on create).
 * opts: { undo (the board's Undo wrote it), pipelineName(id) -> name | null, currency }
 */
export function dealActivityEntries(before, after, { undo = false, pipelineName = () => null, currency = null } = {}) {
  if (!after) return [];
  const title = String(after.title || "").trim() || "Untitled opportunity";
  if (!before) {
    return [{ title: `New Opportunity: ${title}`, description: `Value: ${formatMoney(after.value, after.currency || currency || "USD")} in stage "${after.stage || ""}"`, extra: null }];
  }
  const movedPipeline = (before.pipeline_id || null) !== (after.pipeline_id || null);
  const moved = movedPipeline || (before.stage_id || null) !== (after.stage_id || null);
  const statusChanged = statusOf(before) !== statusOf(after);
  if (undo && (moved || statusChanged)) {
    return [{
      title: `Opportunity Change Undone: ${title}`,
      description: statusChanged ? `Status set back to ${statusOf(after)}` : `Moved back to "${after.stage || "previous stage"}"`,
      extra: moved ? { from_stage_id: before.stage_id || null, to_stage_id: after.stage_id || null } : null,
    }];
  }
  const out = [];
  if (moved) {
    const pName = movedPipeline ? pipelineName(after.pipeline_id) : null;
    const dest = pName ? `${pName} › ${after.stage || ""}` : after.stage;
    out.push({
      title: `Opportunity Moved: ${title}`,
      description: stageMoveText(before.stage || null, dest),
      extra: { from_stage_id: before.stage_id || null, to_stage_id: after.stage_id || null, ...(movedPipeline ? { pipeline_id: after.pipeline_id || null } : {}) },
    });
  }
  if (statusChanged) {
    const s = statusOf(after);
    out.push({ title: `Opportunity ${STATUS_ACTIVITY[s] || "Updated"}: ${title}`, description: (s === "lost" && lostText(after)) || `Status set to ${s}`, extra: null });
  }
  return out;
}
