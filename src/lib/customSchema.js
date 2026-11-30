/**
 * Creating and editing custom fields, custom values and custom field folders. The customSchema callable
 * (functions/src/customSchema) checks the name and key against what the sub-account has at that moment, so a teammate's
 * or another tab's record is never duplicated; firestore.rules refuse creating or renaming one directly. Deleting, and
 * changing the folder or a value's text, stay direct writes.
 *
 * A duplicate rejects with an error isDuplicateError() recognises; its message is the sentence to show under the name.
 */
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { isInstalledApp } from "@/lib/auditStamp";
import { _listDocs, _updateDoc, _deleteDoc } from "@/lib/firestoreCrud";
import { tenancyBackendIsPostgres, tenancyRequest } from "@/lib/tenancyApi";
import { accountOnVps } from "@/lib/vpsRecords";

// A sub-account on the VPS keeps its custom fields / folders / values there (the workflow engine and merge tags read
// them), whatever the platform-wide tenancy switch says; src/lib/callable.js routes its customSchema callable too.
const onVps = (accountId) => tenancyBackendIsPostgres() || accountOnVps(accountId);

const call = async (payload) => {
  const res = await httpsCallable(functions, "customSchema")({ ...payload, source: isInstalledApp() ? "mobile" : "web" });
  return res.data || {};
};
const save = (action) => async ({ accountId, id = null, data }) => (await call({ accountId, action, id, data })).record;

/** Each takes { accountId, id? (to edit), data } and returns { id, ...the properties written }. */
export const saveCustomField = save("save_field");
export const saveCustomValue = save("save_value");
export const saveFieldFolder = save("save_folder");

/** The default fields and folders, when the sub-account has none -> { fields: n, folders: n } created. */
export const seedFieldDefaults = (accountId) => call({ accountId, action: "seed_defaults" });

const codeOf = (err) => String(err?.code || "").replace(/^functions\//, "");
export const isDuplicateError = (err) => codeOf(err) === "already-exists";
export const isGoneError = (err) => codeOf(err) === "not-found";
export const isDeniedError = (err) => codeOf(err) === "permission-denied";

/*
 * The records themselves (reads, folder moves, deletes). Firestore: direct reads / writes (firestore.rules). Tenancy on
 * the VPS (VITE_TENANCY_BACKEND=postgres): /v1/accounts/:a/custom-schema (same rules, server/src/admin/customSchema.js).
 */
const schemaPath = (accountId, rest = "") => `/v1/accounts/${encodeURIComponent(accountId)}/custom-schema${rest}`;

/** -> { fields, folders: every Folder doc of the sub-account (workflow folders included on Firestore) } */
export async function listSchemaRecords(accountId) {
  if (onVps(accountId)) {
    const r = await tenancyRequest("GET", schemaPath(accountId));
    return { fields: r.fields || [], folders: r.folders || [], anyFolder: Boolean(r.anyFolder) };
  }
  const [fields, folders] = await Promise.all([_listDocs("CustomField"), _listDocs("Folder")]);
  return { fields, folders, anyFolder: null };
}
export async function updateFieldRecord(accountId, id, patch) {
  if (onVps(accountId)) return (await tenancyRequest("PATCH", schemaPath(accountId, `/fields/${encodeURIComponent(id)}`), patch)).record;
  return _updateDoc("CustomField", id, patch);
}
export async function deleteFieldRecord(accountId, id) {
  if (onVps(accountId)) return tenancyRequest("DELETE", schemaPath(accountId, `/fields/${encodeURIComponent(id)}`));
  return _deleteDoc("CustomField", id);
}
export async function deleteFolderRecord(accountId, id) {
  if (onVps(accountId)) return tenancyRequest("DELETE", schemaPath(accountId, `/folders/${encodeURIComponent(id)}`));
  return _deleteDoc("Folder", id);
}

/** Custom values: GET / DELETE /v1/accounts/:a/custom-values on the VPS, direct Firestore otherwise. */
export async function listValueRecords(accountId) {
  if (onVps(accountId)) return (await tenancyRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/custom-values`)).values || [];
  return (await _listDocs("CustomValue")) || [];
}
export async function deleteValueRecord(accountId, id) {
  if (onVps(accountId)) return tenancyRequest("DELETE", `/v1/accounts/${encodeURIComponent(accountId)}/custom-values/${encodeURIComponent(id)}`);
  return _deleteDoc("CustomValue", id);
}
