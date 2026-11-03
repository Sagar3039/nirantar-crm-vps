/**
 * Snapshots & Templates Client API.
 * Wraps the Firebase Cloud Function 'snapshots' to manage prebuilt and custom snapshots.
 */
import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";

const callable = (name) => httpsCallable(functions, name);

async function invoke(name, payload) {
  try {
    const res = await callable(name)(payload);
    return res.data;
  } catch (err) {
    const e = new Error(err?.message?.replace(/^.*?:\s*(?=[A-Z])/, "") || "Something went wrong. Please try again.");
    e.code = err?.code;
    throw e;
  }
}

export const listSnapshots = (agencyId) =>
  invoke("snapshots", { action: "list", agencyId });

export const createSnapshot = (agencyId, snapshot) =>
  invoke("snapshots", { action: "create", agencyId, snapshot });

export const deploySnapshot = (agencyId, snapshotId, targetSubAccountId) =>
  invoke("snapshots", { action: "deploy", agencyId, snapshotId, targetSubAccountId });

export const deleteSnapshot = (agencyId, snapshotId) =>
  invoke("snapshots", { action: "delete", agencyId, snapshotId });
