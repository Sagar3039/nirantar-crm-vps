/**
 * Custom fields, custom values and custom field folders: VPS only (server/src/admin/customSchema.js). Firebase is used
 * for sign-in only; there is no Firestore or Cloud Functions path here.
 *
 *   POST /v1/callables/customSchema            save_field / save_value / save_folder / seed_defaults: the server checks
 *                                              the name and key against what the sub-account has at that moment, so a
 *                                              teammate's or another tab's record is never duplicated
 *   GET / PATCH / DELETE /v1/accounts/:a/custom-schema[/fields|/folders/:id]   reads, folder moves, other settings, deletes
 *   GET / DELETE /v1/accounts/:a/custom-values[/:id]
 *
 * A duplicate rejects with an error isDuplicateError() recognises; its message is the sentence to show under the name.
 */
import { isInstalledApp } from "@/lib/auditStamp";
import { callTenancyOnVps, tenancyRequest } from "@/lib/tenancyApi";

const call = async (payload) => (await callTenancyOnVps("customSchema", { ...payload, source: isInstalledApp() ? "mobile" : "web" })).data || {};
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

const enc = encodeURIComponent;
const schemaPath = (accountId, rest = "") => `/v1/accounts/${enc(accountId)}/custom-schema${rest}`;

/** -> { fields, folders, anyFolder } */
export async function listSchemaRecords(accountId) {
  const r = await tenancyRequest("GET", schemaPath(accountId));
  return { fields: r.fields || [], folders: r.folders || [], anyFolder: Boolean(r.anyFolder) };
}
export const updateFieldRecord = async (accountId, id, patch) => (await tenancyRequest("PATCH", schemaPath(accountId, `/fields/${enc(id)}`), patch)).record;
export const deleteFieldRecord = (accountId, id) => tenancyRequest("DELETE", schemaPath(accountId, `/fields/${enc(id)}`));
export const deleteFolderRecord = (accountId, id) => tenancyRequest("DELETE", schemaPath(accountId, `/folders/${enc(id)}`));

/** Custom values: GET / DELETE /v1/accounts/:a/custom-values. */
export const listValueRecords = async (accountId) => (await tenancyRequest("GET", `/v1/accounts/${enc(accountId)}/custom-values`)).values || [];
export const deleteValueRecord = (accountId, id) => tenancyRequest("DELETE", `/v1/accounts/${enc(accountId)}/custom-values/${enc(id)}`);
