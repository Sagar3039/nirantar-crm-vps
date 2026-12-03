/**
 * Where the Workflows list and builder read and write (Automation, Folder, AutomationVersion, AutomationRun): the VPS
 * API (server/src/workflows/routes.js, server/src/records). Firebase-zero: every sub-account is on the VPS.
 *
 * updateWorkflowDoc() takes the same patch the pages used to give updateDoc and turns the status / deleted_at changes
 * into the VPS's explicit operations (publish, unpublish, delete, restore), because the VPS keeps those server-side
 * (versions on publish, stopping waiting contacts on unpublish).
 */
import * as W from "@/lib/workflowsApi";
import { vpsAdd, vpsDelete, vpsList, vpsUpdate } from "@/lib/vpsRecords";
import { splitWorkflowPatch } from "@/lib/workflowsApiModel";
import { sentinelKind } from "@/lib/fieldValues";

/** Kept for callers: every sub-account's workflows are on the VPS. */
export const workflowsOnVps = (accountId) => Boolean(accountId);

/** deleteField() (src/lib/fieldValues.js) or null = clear the field. */
const isDelete = (v) => sentinelKind(v) === "deleteField";

/** -> { workflows (deleted ones included), folders (workflow folders) } */
export async function loadWorkflowsAndFolders(accountId) {
  const [live, deleted, folders] = await Promise.all([
    W.listWorkflows(accountId),
    W.listWorkflows(accountId, { deleted: true }),
    vpsList(accountId, "Folder", { folder_type: "workflow" }),
  ]);
  return { workflows: [...live, ...deleted], folders };
}

/** Every workflow of the sub-account (not deleted), e.g. for pickers. */
export async function listLiveWorkflows(accountId) {
  return W.listWorkflows(accountId);
}

/** -> the new workflow's id */
export async function createWorkflowDoc(accountId, data) {
  return (await W.createWorkflow(accountId, data)).id;
}

/** Imported / copied workflows ([{ id, data }]): all or none. */
export async function createWorkflowDocsIn(accountId, built) {
  if (!built.length) return;
  await W.createWorkflowsBatch(accountId, built.map((b) => ({ ...b.data, id: b.id })));
}

/**
 * The page's Firestore-style patch of one workflow: deleted_at -> delete / restore, status "active" -> publish (the
 * rest of the patch is its content), status "draft" on a published workflow -> unpublish, the rest -> PATCH.
 * `opts.current` (the workflow as the page has it) tells whether it is published; `opts.expectedUpdatedAt` /
 * `opts.force` are the builder's conflict check (409 -> err.conflict, err.remote).
 */
export async function updateWorkflowDoc(accountId, id, patch, { current = null, expectedUpdatedAt = null, force = false } = {}) {
  const plan = splitWorkflowPatch(patch, { isDelete, wasActive: current ? current.status === "active" : null });
  let out = null;
  if (plan.restore) out = await W.restoreWorkflow(accountId, id);
  if (plan.remove) return W.deleteWorkflow(accountId, id);
  if (plan.unpublish) out = await W.unpublishWorkflow(accountId, id, { content: plan.content, expectedUpdatedAt, force });
  if (plan.rest && Object.keys(plan.rest).length) out = await W.saveWorkflow(accountId, id, plan.rest, { expectedUpdatedAt: plan.unpublish ? null : expectedUpdatedAt, force: plan.unpublish ? true : force, isDelete });
  if (plan.publish) out = await W.publishWorkflow(accountId, id, { content: plan.content, expectedUpdatedAt: plan.rest && Object.keys(plan.rest).length ? null : expectedUpdatedAt, force });
  return out;
}

/** "Delete Forever" (a workflow already in the Deleted tab). */
export async function purgeWorkflowDoc(accountId, id) {
  return W.purgeWorkflow(accountId, id);
}

/* ---- workflow folders (Folder, folder_type "workflow") ---- */

export async function createWorkflowFolder(accountId, data) {
  return (await vpsAdd(accountId, "Folder", { ...data, folder_type: "workflow" })).id;
}
export async function updateWorkflowFolder(accountId, id, patch) {
  return vpsUpdate(accountId, "Folder", id, patch);
}
export async function deleteWorkflowFolder(accountId, id) {
  return vpsDelete(accountId, "Folder", id);
}

/* ---- versions (AutomationVersion) ---- */

export async function listWorkflowVersions(accountId, workflowId) {
  return W.listVersions(accountId, workflowId);
}
export async function deleteWorkflowVersion(accountId, workflowId, versionId) {
  return W.deleteVersion(accountId, workflowId, versionId);
}
/** A manual / labelled version: the server snapshots the stored workflow. */
export async function addWorkflowVersion(accountId, workflowId, data) {
  return W.saveVersion(accountId, workflowId, data?.label || "Manual save");
}
