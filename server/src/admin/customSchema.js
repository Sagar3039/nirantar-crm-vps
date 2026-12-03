/**
 * customSchema on the VPS (functions/src/customSchema/api.js + service.js, the service vendored unchanged as
 * vendor/customSchemaService.cjs and run on the Firestore-shaped store of ./snapshotStore.js):
 *
 *   customSchema({ accountId, action, id?, data?, source? })
 *     save_field    { field_name, object_type, folder, field_type, options, placeholder, description, default_value,
 *                   required, currency, accept, max_files }                  -> { record }   (custom_field_defs)
 *     save_folder   { name, object_type }                                     -> { record }   (custom_field_folders)
 *     seed_defaults the default fields and folders, when the sub-account has none  -> { fields, folders }
 *     save_value    custom values (accounts.saveCustomValue, explicit audit entries)
 *   Duplicates refused with "already-exists" (details.existing), same texts. The sub-account's CustomSchemaLock is a
 *   transaction-scoped advisory lock (custom_schema:<accountId>), so two saves in one sub-account run one after the other.
 *
 * The direct Firestore writes of the page (firestore.rules) as REST:
 *   GET    /v1/accounts/:a/custom-schema                    { fields, folders, anyFolder }   (tenant read)
 *   PATCH  /v1/accounts/:a/custom-schema/fields/:id         not the identity keys; Account Tools edit + the box ticked
 *   DELETE /v1/accounts/:a/custom-schema/fields/:id         Account Tools delete + the box ticked
 *   PATCH  /v1/accounts/:a/custom-schema/folders/:id        not the identity keys / folder_type; admins
 *   DELETE /v1/accounts/:a/custom-schema/folders/:id        admins
 * Audit entries for these records come from the outbox triggers on custom_field_defs / custom_field_folders (if the
 * audit migration has them), as the Firestore CustomField trigger did.
 */
import { createRequire } from "node:module";
import * as tenancy from "../repo/tenancy.js";
import { hit } from "../lib/rateLimit.js";
import { withTx } from "../db/tx.js";
import { isId } from "../lib/ids.js";
import { snapshotStore } from "./snapshotStore.js";
import { fail, requireAccountAccess, isAdminOf, isPlatformAdmin, isAgencyOwnerOf, actorOf } from "./people.js";
import { checkPermission } from "../auth/permissions.js";
import { cleanFieldConfig } from "./vendor/customFieldTypes.js";

const require = createRequire(import.meta.url);
const { createCustomSchemaService, SchemaError } = require("./vendor/customSchemaService.cjs");
const model = require("./vendor/auditModel.cjs");
const N = require("./vendor/customFieldNames.cjs");

const ACTIONS = { save_field: "field", save_value: "value", save_folder: "folder", seed_defaults: "field" };
const NOT_ALLOWED = "You don't have permission to manage custom fields and custom values in this sub-account. Ask an admin to change your role.";
const IDENTITY = ["field_name", "name", "label", "object_type", "model", "unique_key", "field_key", "key", "deleted_at", "sub_account_id"];
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function moduleMap(profile, accountId, moduleId) {
  const scoped = profile?.subaccount_access?.[accountId]?.permissions;
  if (isObj(scoped) && Object.prototype.hasOwnProperty.call(scoped, moduleId)) return scoped[moduleId];
  return profile?.permissions?.[moduleId];
}
const moduleOff = (m) => m === false || (isObj(m) && m.enabled === false);
/** guard.staffBoxGranted: stored as ticked (never stored = no). */
const boxGranted = (profile, acc, mod, box) => { const m = moduleMap(profile, acc, mod); return !moduleOff(m) && isObj(m) && m[box] === true; };
/** guard.staffSubValue: not unticked (never stored = yes). */
const boxNotUnticked = (profile, acc, mod, box) => { const m = moduleMap(profile, acc, mod); if (moduleOff(m)) return false; return !(isObj(m) && m[box] === false); };

export function createCustomSchema({ pool, accounts = null, now = () => Date.now() }) {
  async function writable(c) {
    if (isPlatformAdmin(c.profile)) return;
    const [platform, locks] = await Promise.all([tenancy.getPlatformSetting(pool, "platform_config"), tenancy.getLocks(pool, c.accountId)]);
    if (platform?.maintenanceMode === true) throw fail("unavailable", platform.maintenanceMessage || "The platform is in maintenance mode; changes are paused for a few minutes.");
    if (locks.all || (locks.users && !isAgencyOwnerOf(c.profile, c.subAccount))) throw fail("permission-denied", "This account is paused or locked, so nothing can be changed right now.");
  }

  /** api.js contextFor: folders = admins; fields = Account Tools create/edit + box ticked; values = Contacts + box not unticked. */
  async function contextFor(req, accountId, kind, { isNew, action = null }) {
    const c = await requireAccountAccess(pool, req, accountId);
    const admin = isAdminOf(c.profile, c.uid, c.accountId, c.subAccount);
    if (kind === "folder") {
      if (!admin) throw fail("permission-denied", "This action requires a sub-account admin.");
    } else {
      const r = checkPermission({ uid: c.uid, profile: c.profile, accountId: c.accountId, subAccount: c.subAccount }, kind === "field" ? "account_tools" : "contacts", action || (isNew ? "create" : "edit"));
      if (!r.ok) throw fail("permission-denied", r.message);
      const boxOk = kind === "field" ? boxGranted(c.profile, c.accountId, "account_tools", "custom_fields") : boxNotUnticked(c.profile, c.accountId, "account_tools", "custom_fields");
      if (!admin && !boxOk) throw fail("permission-denied", NOT_ALLOWED);
    }
    await writable(c);
    return { ...c, admin };
  }

  const serviceFor = (c) => createCustomSchemaService({ db: snapshotStore(pool, { actor: actorOf(c) }).db, clock: () => new Date(now()) });

  async function customSchema(req, data = {}) {
    const action = String(data.action || "");
    if (!Object.hasOwn(ACTIONS, action)) throw fail("invalid-argument", "Unknown action.");
    const id = data.id === undefined || data.id === null || data.id === "" ? null : data.id;
    if (id !== null && (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id))) throw fail("invalid-argument", "Unknown record.");
    const accountId = String(data.accountId || "");
    if (!accountId || accountId === "validate" || accountId.startsWith("agency_default")) throw fail("invalid-argument", "Open a sub-account first.");
    if (action === "save_value") {
      if (!accounts) throw fail("unavailable", "Custom values are not set up on this server.");
      return accounts.saveCustomValue(req, accountId, id, data.data || {});
    }
    const c = await contextFor(req, accountId, ACTIONS[action], { isNew: !id });
    const r = await hit(pool, "custom_schema", c.accountId, 120, { now: now() });
    if (!r.ok) throw fail("resource-exhausted", "Too many requests. Please wait a minute and try again.");
    const svc = serviceFor(c);
    const actor = model.userActor(c.uid, c.profile, { source: data.source === "mobile" ? "mobile" : "web", tenantAgencyId: c.subAccount?.agency_id || null, email: c.token?.email || null });
    const stamp = model.stampFields(actor, new Date(now()));
    try {
      switch (action) {
        // The field's other settings (placeholder, description, default value, required, currency, files) are saved in
        // the same transaction: the vendored service writes `stamp` with the record.
        case "save_field": return { record: await svc.saveField({ accountId: c.accountId, id, input: data.data, stamp: { ...stamp, ...cleanFieldConfig(isObj(data.data) ? data.data : {}) } }) };
        case "save_folder": return { record: await svc.saveFolder({ accountId: c.accountId, id, input: data.data }) };
        default: return await svc.seedDefaults({ accountId: c.accountId, folders: c.admin, stamp });
      }
    } catch (err) {
      if (err instanceof SchemaError || err?.name === "SchemaError") throw fail(err.code, err.message, err.details || undefined);
      throw err;
    }
  }

  /* ---- reads + the page's direct writes ---- */

  async function listSchema(req, accountId) {
    await requireAccountAccess(pool, req, accountId);
    const store = snapshotStore(pool).db;
    const [fields, folders] = await Promise.all([
      store.collection("CustomField").where("sub_account_id", "==", accountId).get(),
      store.collection("Folder").where("sub_account_id", "==", accountId).get(),
    ]);
    const shared = (await pool.query("SELECT * FROM custom_field_defs WHERE sub_account_id IS NULL OR sub_account_id = '' ORDER BY id LIMIT 500")).rows
      .map((r) => ({ ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id || null }));
    const folderDocs = folders.docs.map((d) => ({ ...d.data(), id: d.id }));
    return { fields: [...fields.docs.map((d) => ({ ...d.data(), id: d.id })), ...shared], folders: folderDocs.filter(N.isFieldFolder), anyFolder: folderDocs.length > 0 };
  }

  function cleanPatch(raw, extraForbidden = []) {
    if (!isObj(raw)) throw fail("invalid-argument", "The change must be an object.");
    const patch = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!FIELD_RE.test(k)) throw fail("invalid-argument", `${k} is not a valid field name.`);
      if (k === "id" || v === undefined) continue;
      if (IDENTITY.includes(k) || extraForbidden.includes(k)) throw fail("permission-denied", "Names and keys change through Edit (so they are never duplicated).");
      patch[k] = v;
    }
    if (Buffer.byteLength(JSON.stringify(patch)) > 100 * 1024) throw fail("invalid-argument", "The change is too large.");
    return patch;
  }

  async function updateRecord(req, accountId, coll, id, raw) {
    if (!isId(id)) throw fail("invalid-argument", "Unknown record.");
    const isField = coll === "CustomField";
    const patch = cleanPatch(raw, isField ? [] : ["folder_type"]);
    const c = isField ? await contextFor(req, accountId, "field", { isNew: false }) : await contextFor(req, accountId, "folder", { isNew: false });
    const db = snapshotStore(pool, { actor: actorOf(c) }).db;
    const ref = db.collection(coll).doc(id);
    const cur = await ref.get();
    if (!cur.exists || cur.data().sub_account_id !== c.accountId) throw fail("not-found", isField ? "This custom field no longer exists. Refresh the page." : "This folder no longer exists. Refresh the page.");
    const stamp = isField ? model.stampFields(model.userActor(c.uid, c.profile, { tenantAgencyId: c.subAccount?.agency_id || null }), new Date(now())) : {};
    await ref.set({ ...patch, ...stamp, updated_at: new Date(now()).toISOString() }, { merge: true });
    return { record: { ...(await ref.get()).data(), id } };
  }

  async function deleteRecord(req, accountId, coll, id) {
    if (!isId(id)) throw fail("invalid-argument", "Unknown record.");
    const isField = coll === "CustomField";
    const c = isField ? await contextFor(req, accountId, "field", { isNew: false, action: "delete" }) : await contextFor(req, accountId, "folder", { isNew: false });
    const table = isField ? "custom_field_defs" : "custom_field_folders";
    return withTx(pool, actorOf(c), async (db) => {
      const r = await db.query(`DELETE FROM ${table} WHERE id = $1 AND sub_account_id = $2`, [id, c.accountId]);
      return { ok: true, id, deleted: r.rowCount > 0 };
    });
  }

  return {
    customSchema, listSchema,
    updateField: (req, a, id, b) => updateRecord(req, a, "CustomField", id, b),
    deleteField: (req, a, id) => deleteRecord(req, a, "CustomField", id),
    updateFolder: (req, a, id, b) => updateRecord(req, a, "Folder", id, b),
    deleteFolder: (req, a, id) => deleteRecord(req, a, "Folder", id),
  };
}
