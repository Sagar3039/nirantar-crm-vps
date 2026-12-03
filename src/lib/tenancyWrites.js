/**
 * Tenancy reads / edits from the browser, VPS only (no Firestore; rules in src/lib/tenancyWritesModel.js):
 *
 *   readSubAccount(accountId)            SubAccount/{id} (GET /v1/accounts/:a)
 *   writeSubAccount(accountId, update)   updateDoc semantics (dotted paths, DELETE_FIELD, SERVER_TIMESTAMP):
 *                                        PATCH /v1/accounts/:a/settings (same checks as firestore.rules had, audited,
 *                                        SSE `sub_account` event). A refusal throws; nothing is written.
 *   watchSubAccount(accountId, onData)   the document now and again after each change (SSE)
 *   writeOwnProfile(uid, data)           Users/{uid} setDoc-merge of the signed-in person's own fields (PATCH /v1/me/profile)
 *   writeAgency(agencyId, data, {merge}) Agency/{id} (PATCH /v1/agencies/:id/settings)
 *   readAgency(agencyId)                 Agency/{id} (GET /v1/agencies/:id)
 */
import { vpsRequest } from "@/lib/vpsRecords";
import { subscribeAccount } from "@/lib/contactsApi";
import { toSettingsBody, mergeToPaths, withRecordingKept, writesWholeSettings } from "@/lib/tenancyWritesModel";

const enc = encodeURIComponent;
/** Sentinels for writes (no Firestore): `{ [k]: DELETE_FIELD }` removes a field, SERVER_TIMESTAMP = the server's now. */
export const DELETE_FIELD = Object.freeze({ _methodName: "deleteField" });
export const SERVER_TIMESTAMP = Object.freeze({ _methodName: "serverTimestamp" });
/** Firestore FieldValue sentinels (callers that still pass deleteField() / serverTimestamp()) and ours, by name. */
function kind(v) {
  if (!v || typeof v !== "object") return null;
  if (typeof v.toDate === "function" && typeof v.seconds === "number") return "timestamp";
  if (typeof v._methodName === "string") return v._methodName;
  return null;
}

/** Every sub-account is on the VPS (tenancy has no Firestore side any more). */
export const subAccountOnVps = (accountId) => Boolean(accountId);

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
  return vpsSubAccount(accountId);
}

/**
 * updateDoc(doc(db, "SubAccount", accountId), update) on the right side(s). -> { vps: subAccount | null, mirrored }.
 * `label` names the edit in the partial-failure warning ("Business information"); `quiet` logs it instead (background syncs).
 */
export async function writeSubAccount(accountId, update, { label: _label = "Your changes", quiet: _quiet = false } = {}) {
  if (!accountId) throw new Error("No sub-account is selected.");
  if (!update || !Object.keys(update).length) return { vps: null, mirrored: true }; // nothing changed
  // A whole `settings` map keeps the call-recording keys (only that screen changes them).
  let vpsUpdate = update;
  if (writesWholeSettings(update)) vpsUpdate = withRecordingKept(update, (await vpsSubAccount(accountId))?.settings);
  const saved = await vpsRequest("PATCH", `/v1/accounts/${enc(accountId)}/settings`, { body: toSettingsBody(vpsUpdate, { kind }) });
  return { vps: saved.subAccount || null, mirrored: true };
}

/** onSnapshot of SubAccount/{id}: onData(doc) now and after every change. -> unsubscribe */
export function watchSubAccount(accountId, onData, onError = () => {}) {
  if (!accountId) return () => {};
  let live = true;
  let pending = null;
  const load = () => readSubAccount(accountId).then((d) => { if (live) onData(d); }).catch((err) => { if (live) onError(err); });
  load();
  const off = subscribeAccount(accountId, (ev) => {
    if (ev?.type !== "resync" && ev?.entity_type !== "sub_account") return;
    clearTimeout(pending);
    pending = setTimeout(load, 300);
  });
  return () => { live = false; clearTimeout(pending); off(); };
}

/** Users/{uid} of the signed-in person (setDoc merge by default; `merge: false` = updateDoc semantics). */
export async function writeOwnProfile(_uid, data, { merge = true } = {}) {
  await vpsRequest("PATCH", "/v1/me/profile", { body: toSettingsBody(merge ? mergeToPaths(data) : data, { kind }) });
  return { vps: "saved", mirrored: true };
}

/** Agency/{id}: setDoc merge (default) or updateDoc (`merge: false`, dotted paths allowed). */
export async function writeAgency(agencyId, data, { merge = true } = {}) {
  if (!agencyId) throw new Error("No agency is selected. Pick an agency first.");
  await vpsRequest("PATCH", `/v1/agencies/${enc(agencyId)}/settings`, { body: toSettingsBody(merge ? mergeToPaths(data) : data, { kind }) });
  return { vps: "saved", mirrored: true };
}

/** Agency/{id} as stored, or null (GET /v1/agencies/:id). */
export async function readAgency(agencyId) {
  if (!agencyId) return null;
  try {
    return (await vpsRequest("GET", `/v1/agencies/${enc(agencyId)}`)).agency || null;
  } catch (err) {
    if (err.code === "not-found" || err.code === "permission-denied") return null;
    throw err;
  }
}
