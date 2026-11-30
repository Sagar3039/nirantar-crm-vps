/**
 * Where the Workflows list and builder read and write (Automation, Folder, AutomationVersion, AutomationRun): the VPS
 * API (server/src/workflows/routes.js, server/src/records) for a sub-account on the VPS, Firestore otherwise. The pages
 * call only these functions, so a VPS sub-account's edits reach the VPS workflow engine and never Firestore.
 *
 * updateWorkflowDoc() takes the same patch the pages used to give updateDoc and turns the status / deleted_at changes
 * into the VPS's explicit operations (publish, unpublish, delete, restore), because the VPS keeps those server-side
 * (versions on publish, stopping waiting contacts on unpublish).
 */
import { addDoc, collection, deleteDoc, deleteField, doc, getDocs, query, updateDoc, where, writeBatch } from "firebase/firestore";
import { db } from "@/lib/firebase";
import * as W from "@/lib/workflowsApi";
import { vpsAdd, vpsDelete, vpsList, vpsUpdate } from "@/lib/vpsRecords";
import { splitWorkflowPatch } from "@/lib/workflowsApiModel";

export const workflowsOnVps = (accountId) => W.workflowsOnPostgres(accountId);

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
const isDelete = (v) => {
  try { return Boolean(v) && typeof v.isEqual === "function" && v.isEqual(deleteField()); } catch { return false; }
};

/** -> { workflows (deleted ones included), folders (workflow folders) } */
export async function loadWorkflowsAndFolders(accountId) {
  if (workflowsOnVps(accountId)) {
    const [live, deleted, folders] = await Promise.all([
      W.listWorkflows(accountId),
      W.listWorkflows(accountId, { deleted: true }),
      vpsList(accountId, "Folder", { folder_type: "workflow" }),
    ]);
    return { workflows: [...live, ...deleted], folders };
  }
  const [wSnap, fSnap] = await Promise.all([
    getDocs(query(collection(db, "Automation"), where("sub_account_id", "==", accountId))),
    getDocs(query(collection(db, "Folder"), where("sub_account_id", "==", accountId))),
  ]);
  return { workflows: docsOf(wSnap), folders: docsOf(fSnap).filter((f) => f.folder_type === "workflow") };
}

/** Every workflow of the sub-account (not deleted), e.g. for pickers. */
export async function listLiveWorkflows(accountId) {
  if (workflowsOnVps(accountId)) return W.listWorkflows(accountId);
  return docsOf(await getDocs(query(collection(db, "Automation"), where("sub_account_id", "==", accountId)))).filter((w) => !w.deleted_at);
}

/** -> the new workflow's id */
export async function createWorkflowDoc(accountId, data) {
  if (workflowsOnVps(accountId)) return (await W.createWorkflow(accountId, data)).id;
  return (await addDoc(collection(db, "Automation"), data)).id;
}

/** Imported / copied workflows ([{ id, data }]): all or none. */
export async function createWorkflowDocsIn(accountId, built) {
  if (!built.length) return;
  if (workflowsOnVps(accountId)) {
    await W.createWorkflowsBatch(accountId, built.map((b) => ({ ...b.data, id: b.id })));
    return;
  }
  const batch = writeBatch(db);
  for (const b of built) batch.set(doc(db, "Automation", b.id), b.data);
  await batch.commit();
}

/**
 * The page's Firestore-style patch of one workflow. VPS: deleted_at -> delete / restore, status "active" -> publish
 * (the rest of the patch is its content), status "draft" on a published workflow -> unpublish, the rest -> PATCH.
 * `opts.current` (the workflow as the page has it) tells whether it is published; `opts.expectedUpdatedAt` /
 * `opts.force` are the builder's conflict check (409 -> err.conflict, err.remote).
 */
export async function updateWorkflowDoc(accountId, id, patch, { current = null, expectedUpdatedAt = null, force = false } = {}) {
  if (!workflowsOnVps(accountId)) {
    await updateDoc(doc(db, "Automation", id), patch);
    return null;
  }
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
  if (workflowsOnVps(accountId)) return W.purgeWorkflow(accountId, id);
  return deleteDoc(doc(db, "Automation", id));
}

/* ---- workflow folders (Folder, folder_type "workflow") ---- */

export async function createWorkflowFolder(accountId, data) {
  if (workflowsOnVps(accountId)) return (await vpsAdd(accountId, "Folder", { ...data, folder_type: "workflow" })).id;
  return (await addDoc(collection(db, "Folder"), { ...data, folder_type: "workflow", sub_account_id: accountId })).id;
}
export async function updateWorkflowFolder(accountId, id, patch) {
  if (workflowsOnVps(accountId)) return vpsUpdate(accountId, "Folder", id, patch);
  return updateDoc(doc(db, "Folder", id), patch);
}
export async function deleteWorkflowFolder(accountId, id) {
  if (workflowsOnVps(accountId)) return vpsDelete(accountId, "Folder", id);
  return deleteDoc(doc(db, "Folder", id));
}

/* ---- versions (AutomationVersion) ---- */

export async function listWorkflowVersions(accountId, workflowId) {
  if (workflowsOnVps(accountId)) return W.listVersions(accountId, workflowId);
  return docsOf(await getDocs(query(collection(db, "AutomationVersion"), where("sub_account_id", "==", accountId), where("automation_id", "==", workflowId))));
}
export async function deleteWorkflowVersion(accountId, workflowId, versionId) {
  if (workflowsOnVps(accountId)) return W.deleteVersion(accountId, workflowId, versionId);
  return deleteDoc(doc(db, "AutomationVersion", versionId));
}
/** A manual / labelled version. Firestore: the page writes it; VPS: the server snapshots the stored workflow. */
export async function addWorkflowVersion(accountId, workflowId, data) {
  if (workflowsOnVps(accountId)) return W.saveVersion(accountId, workflowId, data?.label || "Manual save");
  return addDoc(collection(db, "AutomationVersion"), data);
}
