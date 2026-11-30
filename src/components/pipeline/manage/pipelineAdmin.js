/**
 * Firestore steps used by the pipeline editor and the delete flow. Rewriting deals (moving those of a deleted stage or
 * pipeline, linking older name-only deals of a renamed stage and writing the new name) is a server job:
 * functions/src/opportunities/stageJob.js, started with src/lib/bulkActions.js startPipelineJob.
 */
import { doc, updateDoc, deleteDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { accountOnVps, routeAccountId } from "@/lib/vpsRecords";
import { pgDeletePipeline, pgSetDefaultPipeline } from "@/lib/opportunitiesApi";

/** Marks one pipeline as the sub-account's default (used when the screen has no handler of its own). */
export async function setDefaultPipelineDirect(pipelines = [], pipelineId, accountId = null) {
  // a sub-account on the VPS: one server call (it clears the other defaults itself)
  const acc = accountId || pipelines.find((p) => p.id === pipelineId)?.sub_account_id || routeAccountId();
  if (accountOnVps(acc)) { await pgSetDefaultPipeline(acc, pipelineId); return; }
  await Promise.all(
    pipelines
      .filter((p) => p.id && (p.id === pipelineId || p.is_default))
      .map((p) => updateDoc(doc(db, "Pipeline", p.id), { is_default: p.id === pipelineId }))
  );
}

export async function deletePipelineDirect(pipelineId, accountId = null) {
  const acc = accountId || routeAccountId();
  if (accountOnVps(acc)) { await pgDeletePipeline(acc, pipelineId); return; }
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
