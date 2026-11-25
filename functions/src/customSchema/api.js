/**
 * customSchema (callable, us-west1): the only way a browser creates or renames custom fields, custom values and custom
 * field folders, so none of them can be duplicated (how: service.js; what counts as a duplicate: lib/customFieldNames.js).
 *
 *   customSchema({ accountId, action, id?, data?, source? })
 *     save_field    data { field_name, object_type, folder, field_type, options }     -> { record }
 *     save_value    data { name, value, folder }                                      -> { record }
 *     save_folder   data { name, object_type }                                        -> { record }
 *     seed_defaults the default fields and folders, when the sub-account has none      -> { fields: n, folders: n }
 *   With `id` a save edits that record, else it creates one. `record` holds the id and the properties written.
 *   A duplicate is refused with "already-exists" and a sentence to show under the name; details.existing is the record
 *   in the way ({ id, name, folder, object }).
 *
 * Who may (the same people firestore.rules let edit these records' other properties):
 *   fields   admins, or staff with My Staff > Account Tools > "Manage custom fields and custom values" ticked
 *   values   the Contacts create / edit permission, and that box not unticked
 *   folders  admins (the default folders too)
 * Like the rules, nothing is written in maintenance mode or while the account is locked.
 *
 * Deletes, moves to a folder and a value's text stay direct Firestore writes (firestore.rules).
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const guard = require("../lib/guard");
const { enforceRateLimit } = require("../lib/rateLimit");
const auditContext = require("../audit/context");
const { stampFields } = require("../audit/model");
const { getPlatformConfig } = require("../agency/platform");
const { createCustomSchemaService, SchemaError } = require("./service");

const ACTIONS = { save_field: "field", save_value: "value", save_folder: "folder", seed_defaults: "field" };
const CALLS_PER_MINUTE = 120;
const NOT_ALLOWED = "You don't have permission to manage custom fields and custom values in this sub-account. Ask an admin to change your role.";

/** Mirrors firestore.rules writesAllowed / lockedForAll / lockedForUsers. */
async function assertWritable(db, profile, subAccount, accountId) {
  if (guard.isPlatformAdmin(profile)) return;
  const [config, all, users] = await Promise.all([
    getPlatformConfig(db),
    db.collection("TenantLock").doc(`${accountId}__all`).get(),
    db.collection("TenantLock").doc(accountId).get(),
  ]);
  if (config.maintenanceMode) throw new HttpsError("unavailable", config.maintenanceMessage);
  if (all.exists || (users.exists && !guard.isAgencyOwnerOf(profile, subAccount))) {
    throw new HttpsError("permission-denied", "This account is paused or locked, so nothing can be changed right now.");
  }
}

/** The caller, allowed to create (or edit) records of this kind. */
async function contextFor(request, kind, { isNew, db }) {
  const data = request.data || {};
  let caller;
  if (kind === "folder") caller = await guard.requireSubAccountAdmin(request, data.accountId);
  else caller = await guard.requirePermission(request, data.accountId, kind === "field" ? "account_tools" : "contacts", isNew ? "create" : "edit");
  const accountId = caller.accountId;
  if (guard.isAgencyDefaultKey(accountId) || accountId === "validate") throw new HttpsError("invalid-argument", "Open a sub-account first.");
  const subAccount = await guard.loadSubAccountFor(request, accountId);
  if (!subAccount) throw new HttpsError("not-found", "Sub-account not found.");
  const profile = { ...caller.profile, uid: caller.uid };
  const admin = guard.isAdminOf(profile, accountId, subAccount);
  const boxOk = kind === "field"
    ? guard.staffBoxGranted(profile, accountId, "account_tools", "custom_fields")
    : guard.staffSubValue(profile, accountId, "account_tools", "custom_fields");
  if (kind !== "folder" && !admin && !boxOk) throw new HttpsError("permission-denied", NOT_ALLOWED);
  await assertWritable(db, profile, subAccount, accountId);
  return { accountId, subAccount, admin, caller };
}

async function handleCustomSchema(request, { db = require("../lib/admin").db, service = null, now = () => new Date() } = {}) {
  const data = request.data || {};
  const action = String(data.action || "");
  if (!Object.hasOwn(ACTIONS, action)) throw new HttpsError("invalid-argument", "Unknown action.");
  const id = data.id === undefined || data.id === null || data.id === "" ? null : data.id;
  if (id !== null && (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id))) throw new HttpsError("invalid-argument", "Unknown record.");

  const { accountId, subAccount, admin, caller } = await contextFor(request, ACTIONS[action], { isNew: !id, db });
  await enforceRateLimit("custom_schema", accountId, CALLS_PER_MINUTE);

  const svc = service || createCustomSchemaService({ db, clock: now });
  const actor = auditContext.callerActor(caller, { source: data.source === "mobile" ? "mobile" : "web", tenantAgencyId: subAccount.agency_id || null });
  const stamp = actor ? stampFields(actor, now()) : {};
  try {
    switch (action) {
      case "save_field": return { record: await svc.saveField({ accountId, id, input: data.data, stamp }) };
      case "save_value": return { record: await svc.saveValue({ accountId, id, input: data.data, stamp }) };
      case "save_folder": return { record: await svc.saveFolder({ accountId, id, input: data.data }) };
      default: return await svc.seedDefaults({ accountId, folders: admin, stamp });
    }
  } catch (err) {
    if (err instanceof SchemaError) throw new HttpsError(err.code, err.message, err.details || undefined);
    if (err instanceof HttpsError) throw err;
    console.error(`[customSchema] ${action} failed for ${accountId}:`, err);
    throw new HttpsError("internal", "This could not be saved. Try again in a moment.");
  }
}

const customSchema = onCall((request) => handleCustomSchema(request));

module.exports = { customSchema, handleCustomSchema };
