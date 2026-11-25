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
