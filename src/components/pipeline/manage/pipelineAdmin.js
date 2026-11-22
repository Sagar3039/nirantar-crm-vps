/**
 * Firestore steps used by the pipeline editor and the delete flow that pipelineOps.js does not cover.
 * Deal moves themselves go through pipelineOps (moveStageDeals / movePipelineDeals / renameStageOnDeals).
 */
import { collection, query, where, getDocs, writeBatch, doc, updateDoc, deleteDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";

const norm = (v) => String(v || "").trim().toLowerCase();

/**
 * Older deals carry only the stage NAME (no stage_id). renameStageOnDeals() only fixes deals that have the id, so
 * before a renamed stage's old name disappears, those name-only deals are linked to the stage id. Not a stage change:
 * last_stage_change and updated_at stay as they are (same as renameStageOnDeals).
 *
 * Only the id is written here, under the OLD name; renameStageOnDeals() (run right after) then writes the new name on
 * every deal with that id. One write with both the id and the new name looked like a stage move to the workflow
 * engine (the deal had no id before, so the names were compared: "Old" -> "New"), and every older deal fired the
 * "Pipeline stage changed" workflows when someone only renamed a stage.
 *   renamed: [{ before, after }] from stageChanges(); savedIds: ids of the pipeline's stages before the edit.
 * Returns how many deals were relinked.
 */
export async function relinkRenamedStages(accountId, pipelineId, renamed = [], savedIds = []) {
  if (!accountId || !pipelineId || !renamed.length) return 0;
  const known = new Set(savedIds.map(String));
  const byOldName = new Map(renamed.map((r) => [norm(r.before.name), r.after]));
  const snap = await getDocs(query(collection(db, "Deal"), where("sub_account_id", "==", accountId), where("pipeline_id", "==", pipelineId)));
  const updates = [];
  for (const d of snap.docs) {
    const data = d.data();
    if (data.stage_id && known.has(String(data.stage_id))) continue; // renameStageOnDeals handles these
    const target = byOldName.get(norm(data.stage));
    if (target) updates.push([doc(db, "Deal", d.id), { stage_id: target.id }]);
  }
  for (let i = 0; i < updates.length; i += 400) {
    const batch = writeBatch(db);
    for (const [ref, data] of updates.slice(i, i + 400)) batch.update(ref, data);
    await batch.commit();
  }
  return updates.length;
}

/** Marks one pipeline as the sub-account's default (used when the screen has no handler of its own). */
export async function setDefaultPipelineDirect(pipelines = [], pipelineId) {
  await Promise.all(
    pipelines
      .filter((p) => p.id && (p.id === pipelineId || p.is_default))
      .map((p) => updateDoc(doc(db, "Pipeline", p.id), { is_default: p.id === pipelineId }))
  );
}

export async function deletePipelineDirect(pipelineId) {
  await deleteDoc(doc(db, "Pipeline", pipelineId));
}

/**
 * A sentence for a Firestore / callable error. Our own errors (thrown with a plain message and no code, e.g. "A
 * pipeline needs at least one stage.") are shown as they are; a Firebase error's message is technical ("No document to
 * update: projects/…/documents/Pipeline/x"), so only its code is turned into words.
 */
export function friendlyError(err, fallback = "Something went wrong. Try again.") {
  const code = String(err?.code || "").replace(/^[a-z]+\//, ""); // "functions/not-found" -> "not-found"
  if (code.includes("permission-denied")) return "You don't have permission to do this. Ask a sub-account admin.";
  if (code.includes("unavailable") || code.includes("network")) return "You seem to be offline. Check your connection and try again.";
  if (code === "not-found") return `${fallback} It no longer exists (someone else may have deleted it). Reload the page.`;
  if (code === "failed-precondition") return `${fallback} The database is still being prepared. Try again in a few minutes.`;
  if (FIREBASE_CODES.has(code) || err?.name === "FirebaseError") return `${fallback} Try again.`;
  return err?.message ? `${fallback} (${err.message})` : fallback;
}

// Status codes of Firestore / callable errors: their messages are for developers, not for the person using the app.
const FIREBASE_CODES = new Set([
  "cancelled", "unknown", "invalid-argument", "deadline-exceeded", "already-exists", "resource-exhausted", "aborted",
  "out-of-range", "unimplemented", "internal", "data-loss", "unauthenticated",
]);
