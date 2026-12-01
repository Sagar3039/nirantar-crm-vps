/**
 * Tenancy edits from the browser, one place for all of them (rules in src/lib/tenancyWritesModel.js):
 *
 *   readSubAccount(accountId)            SubAccount/{id}: the VPS copy for a VPS sub-account (it is the master there),
 *                                        else Firestore
 *   writeSubAccount(accountId, update)   updateDoc semantics (dotted paths, deleteField, serverTimestamp). VPS
 *                                        sub-account: PATCH /v1/accounts/:a/settings FIRST (same checks as
 *                                        firestore.rules, audited, SSE `sub_account` event), then the same update on
 *                                        the Firestore document. The VPS refusing stops the save (nothing written);
 *                                        the mirror failing after the VPS saved shows a warning and resolves
 *                                        ({ mirrored: false }) - the edit is on the master.
 *   watchSubAccount(accountId, onData)   the document now and again after each change (SSE on the VPS)
 *   writeOwnProfile(uid, data)           Users/{uid} setDoc-merge of the signed-in person's own fields
 *   writeAgency(agencyId, data, {merge}) Agency/{id}
 *
 * Profiles and agencies are platform-wide: once the app runs against the VPS they are written there first too (the
 * VPS server reads names, phone, notification preferences, availability, agency branding). Firestore stays their
 * master until VITE_TENANCY_BACKEND=postgres, so when the VPS cannot be reached (or does not have the record yet) the
 * Firestore write still happens and the gap is reported; a refusal by the VPS stops the save.
 */
import { doc, getDoc, setDoc, updateDoc, deleteField, serverTimestamp } from "firebase/firestore";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { backendEnv } from "@/lib/backendEnv";
import { vpsRequest } from "@/lib/vpsRecords";
import { subscribeAccount } from "@/lib/contactsApi";
import {
  subAccountRoute, platformRoute, toSettingsBody, mergeToPaths, withRecordingKept, writesWholeSettings, mirrorWarning,
} from "@/lib/tenancyWritesModel";

const enc = encodeURIComponent;
const DELETE = deleteField();
const STAMP = serverTimestamp();
function kind(v) {
  if (!v || typeof v !== "object" || typeof v.isEqual !== "function") return null;
  if (typeof v.toDate === "function" && typeof v.seconds === "number") return "timestamp"; // a Firestore Timestamp value
  try {
    if (v.isEqual(DELETE)) return "deleteField";
    if (v.isEqual(STAMP)) return "serverTimestamp";
  } catch { /* not a FieldValue */ }
  return v._methodName || "fieldValue";
}

export const subAccountOnVps = (accountId) => subAccountRoute(accountId, backendEnv) !== "firestore";

async function firestoreSubAccount(accountId) {
  const snap = await getDoc(doc(db, "SubAccount", accountId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

async function vpsSubAccount(accountId) {
  try {
    const r = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}`);
    return r.subAccount ? { ...r.subAccount, id: accountId } : null;
  } catch (err) {
    if (err.code === "not-found") return null;
    throw err;
  }
}

/** SubAccount/{id} ({ id, ...fields }) or null. */
export async function readSubAccount(accountId) {
  if (!accountId) return null;
  return subAccountOnVps(accountId) ? vpsSubAccount(accountId) : firestoreSubAccount(accountId);
}

function warn(message, err) {
  console.warn(message, err);
  try { toast.warning(message); } catch { /* no toaster mounted */ }
}

/**
 * updateDoc(doc(db, "SubAccount", accountId), update) on the right side(s). -> { vps: subAccount | null, mirrored }.
 * `label` names the edit in the partial-failure warning ("Business information"); `quiet` logs it instead (background syncs).
 */
export async function writeSubAccount(accountId, update, { label = "Your changes", quiet = false } = {}) {
  if (!accountId) throw new Error("No sub-account is selected.");
  if (!update || !Object.keys(update).length) return { vps: null, mirrored: true }; // nothing changed
  const route = subAccountRoute(accountId, backendEnv);
  if (route === "firestore") {
    await updateDoc(doc(db, "SubAccount", accountId), update);
    return { vps: null, mirrored: true };
  }
  // 1. the master. A whole `settings` map keeps each side's own call-recording keys (only that screen changes them).
  let vpsUpdate = update;
  if (writesWholeSettings(update)) vpsUpdate = withRecordingKept(update, (await vpsSubAccount(accountId))?.settings);
  const saved = await vpsRequest("PATCH", `/v1/accounts/${enc(accountId)}/settings`, { body: toSettingsBody(vpsUpdate, { kind }) });
  if (route === "vps") return { vps: saved.subAccount || null, mirrored: true };
  // 2. the Firestore copy
  try {
    let fsUpdate = update;
    if (writesWholeSettings(update)) fsUpdate = withRecordingKept(update, (await firestoreSubAccount(accountId))?.settings);
    await updateDoc(doc(db, "SubAccount", accountId), fsUpdate);
    return { vps: saved.subAccount || null, mirrored: true };
  } catch (err) {
    if (quiet) console.warn(mirrorWarning(label, err), err);
    else warn(mirrorWarning(label, err), err);
    return { vps: saved.subAccount || null, mirrored: false, mirrorError: err };
  }
}

/** onSnapshot of SubAccount/{id}: onData(doc) now and after every change. -> unsubscribe */
export function watchSubAccount(accountId, onData, onError = () => {}) {
  if (!accountId) return () => {};
  let live = true;
  let pending = null;
  const load = () => readSubAccount(accountId).then((d) => { if (live) onData(d); }).catch((err) => { if (live) onError(err); });
  load();
  if (!subAccountOnVps(accountId)) return () => { live = false; };
  const off = subscribeAccount(accountId, (ev) => {
    if (ev?.type !== "resync" && ev?.entity_type !== "sub_account") return;
    clearTimeout(pending);
    pending = setTimeout(load, 300);
  });
  return () => { live = false; clearTimeout(pending); off(); };
}

/** VPS write of a platform-wide document; -> "saved" | "absent" (not on the VPS) | "unreachable". Refusals throw. */
async function platformVpsWrite(method, path, body) {
  try {
    await vpsRequest(method, path, { body });
    return "saved";
  } catch (err) {
    if (err.code === "not-found") return "absent";
    const status = Number(err.status) || 0;
    if (!status || status >= 500 || err.code === "unavailable" || err.code === "internal" || err.code === "unauthenticated") return "unreachable";
    throw err;
  }
}

/** Users/{uid} of the signed-in person: setDoc merge (default) or updateDoc (`merge: false`). */
export async function writeOwnProfile(uid, data, { merge = true, label = "Your profile" } = {}) {
  const route = platformRoute(backendEnv);
  const body = toSettingsBody(merge ? mergeToPaths(data) : data, { kind });
  if (route === "vps") {
    await vpsRequest("PATCH", "/v1/me/profile", { body });
    return { vps: "saved", mirrored: true };
  }
  const vps = route === "vps+firestore" ? await platformVpsWrite("PATCH", "/v1/me/profile", body) : null;
  try {
    if (merge) await setDoc(doc(db, "Users", uid), data, { merge: true });
    else await updateDoc(doc(db, "Users", uid), data);
  } catch (err) {
    if (vps === "saved") { warn(mirrorWarning(label, err), err); return { vps, mirrored: false, mirrorError: err }; }
    throw err;
  }
  if (vps === "unreachable") console.warn(`${label}: saved in Firebase; the new servers could not be reached, so they keep the old value until the next sync.`);
  return { vps, mirrored: true };
}

/** Agency/{id}: setDoc merge (default) or updateDoc (`merge: false`, dotted paths allowed). */
export async function writeAgency(agencyId, data, { merge = true, label = "Agency settings" } = {}) {
  if (!agencyId) throw new Error("No agency is selected. Pick an agency first.");
  const route = platformRoute(backendEnv);
  const body = toSettingsBody(merge ? mergeToPaths(data) : data, { kind });
  const path = `/v1/agencies/${enc(agencyId)}/settings`;
  if (route === "vps") {
    await vpsRequest("PATCH", path, { body });
    return { vps: "saved", mirrored: true };
  }
  const vps = route === "vps+firestore" ? await platformVpsWrite("PATCH", path, body) : null;
  const ref = doc(db, "Agency", agencyId);
  try {
    if (merge) await setDoc(ref, data, { merge: true });
    else await updateDoc(ref, data);
  } catch (err) {
    if (vps === "saved") { warn(mirrorWarning(label, err), err); return { vps, mirrored: false, mirrorError: err }; }
    throw err;
  }
  if (vps === "unreachable") console.warn(`${label}: saved in Firebase; the new servers could not be reached, so they keep the old value until the next sync.`);
  return { vps, mirrored: true };
}
