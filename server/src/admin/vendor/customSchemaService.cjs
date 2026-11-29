/* Vendored unchanged from functions/src/customSchema/service.js (only require paths differ). Re-copy when the Firebase file changes. */
/**
 * Custom fields, custom values and custom field folders: every create and rename goes through here, so a sub-account
 * can't get two of the same (what "the same" means: lib/customFieldNames.js).
 *
 * The guarantee. firestore.rules refuse browser creates of CustomField / CustomValue / field Folder documents, and
 * browser changes of the properties a name or key is made of. Cloud Functions write them in a transaction that
 *   1. reads the sub-account's lock document (CustomSchemaLock/{sub_account_id}) and its existing records,
 *   2. checks the new name and key against those records,
 *   3. writes the record and the lock document.
 * Two such transactions in one sub-account both read and write the lock, so Firestore runs one after the other and the
 * second one sees the first one's record (two tabs, two people, a snapshot being deployed).
 *
 * Why a lock and not one claim document per name: the records themselves stay the only truth. Deleting one is a plain
 * delete (nothing to release, so nothing can be left behind), and accounts that already have duplicates need no
 * migration: those records are read, edited and deleted as before, because only a new or changed name is checked.
 *
 *   createCustomSchemaService({ db, clock }) ->
 *     saveField / saveValue / saveFolder({ accountId, id?, input, stamp? })   one record from the settings pages
 *     seedDefaults({ accountId, folders, stamp? })                            first visit of Custom Fields
 *     applyCopies(kind, { accountId, items })                                 snapshot deploys: a copy of a record that
 *                                                                            already exists is skipped, never an error
 * Errors are SchemaError(code, message, details): code as in HttpsError ("already-exists" for a duplicate).
 */
const N = require("./customFieldNames.cjs") /* VPS: was ../lib/customFieldNames */;
const { DEFAULT_FIELDS, DEFAULT_FOLDERS } = require("./customSchemaDefaults.cjs") /* VPS: was ./defaults */;

const LOCKS = "CustomSchemaLock";
const MAX_VALUE_LENGTH = 20000;
const MAX_OPTIONS = 500;

class SchemaError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "SchemaError";
    this.code = code;
    this.details = details;
  }
}

/**
 * kind -> its collection, the properties its identity is made of (the ones firestore.rules protect, apart from
 * sub_account_id / deleted_at), and the duplicate check of a record `data`.
 */
const KINDS = Object.freeze({
  field: {
    coll: "CustomField",
    identity: ["field_name", "name", "label", "object_type", "model", "unique_key", "field_key", "key"],
    nameOf: N.fieldName,
    keyOf: N.fieldKeyOf,
    find: (docs, id, data, { previous = null, standard = true } = {}) => N.findFieldDuplicate({
      fields: docs, id, name: N.fieldName(data), object: N.objectOf(data), key: N.fieldKeyOf(data), previous, standard,
    }),
  },
  value: {
    coll: "CustomValue",
    identity: ["name", "unique_key", "key"],
    nameOf: N.valueName,
    keyOf: N.valueKeyOf,
    find: (docs, id, data, { previous = null } = {}) => N.findValueDuplicate({
      values: docs, id, name: N.valueName(data), key: N.valueKeyOf(data), previous,
    }),
  },
  folder: {
    coll: "Folder",
    identity: ["name", "object_type", "model", "folder_type"],
    nameOf: (f) => String(f?.name || ""),
    keyOf: () => "",
    find: (docs, id, data, { previous = null } = {}) => N.findFolderDuplicate({
      folders: docs, id, name: data.name, object: N.objectOf(data), previous,
    }),
  },
});

const GONE = {
  field: "This custom field no longer exists. Refresh the page.",
  value: "This custom value no longer exists. Refresh the page.",
  folder: "This folder no longer exists. Refresh the page.",
};

// ------------------------------------------------------------------------------------------------ input ----

const invalid = (message) => new SchemaError("invalid-argument", message);

function requireName(raw, what) {
  const name = N.cleanName(raw);
  if (!N.normalizeName(name)) throw invalid(`${what} is required.`);
  if (name.length > N.MAX_NAME_LENGTH) throw invalid(`${what} can have at most ${N.MAX_NAME_LENGTH} characters.`);
  return name;
}

function requireObject(raw) {
  const object = N.objectOf({ object_type: raw });
  if (!N.FIELD_OBJECTS.includes(object)) throw invalid("Choose Contact, Opportunity or Business.");
  return object;
}

const folderText = (raw) => N.cleanName(typeof raw === "string" ? raw : "").slice(0, N.MAX_NAME_LENGTH);

/** Dropdown options: texts, or the { value, label } objects older fields and snapshots may hold. */
function cleanOptions(raw) {
  if (!Array.isArray(raw)) return [];
  if (raw.length > MAX_OPTIONS) throw invalid(`A field can have at most ${MAX_OPTIONS} options.`);
  const text = (v) => (v === null || v === undefined ? "" : String(v).trim().slice(0, 300));
  return raw
    .map((o) => (o && typeof o === "object"
      ? Object.fromEntries(["id", "value", "label", "name", "color"].filter((k) => text(o[k])).map((k) => [k, text(o[k])]))
      : text(o)))
    .filter((o) => (typeof o === "object" ? Object.keys(o).length > 0 : o !== ""));
}

const objectInput = (input) => (input && typeof input === "object" ? input : {});

function cleanFieldInput(input) {
  const d = objectInput(input);
  const type = String(d.field_type || "text").trim();
  if (!/^[A-Za-z_]{1,40}$/.test(type)) throw invalid("Choose a field type.");
  return {
    field_name: requireName(d.field_name, "Field name"),
    object_type: requireObject(d.object_type),
    folder: folderText(d.folder),
    field_type: type,
    options: cleanOptions(d.options),
  };
}

function cleanValueInput(input) {
  const d = objectInput(input);
  const value = d.value === null || d.value === undefined ? "" : String(d.value);
  if (value.length > MAX_VALUE_LENGTH) throw invalid(`The value can have at most ${MAX_VALUE_LENGTH} characters.`);
  return { name: requireName(d.name, "Name"), value, folder: folderText(d.folder) };
}

function cleanFolderInput(input) {
  const d = objectInput(input);
  return { name: requireName(d.name, "Folder name"), object_type: requireObject(d.object_type) };
}

// ---------------------------------------------------------------------------------------------- service ----

function createCustomSchemaService({ db, clock = () => new Date() }) {
  const col = (kind) => db.collection(KINDS[kind].coll);
  const nowIso = () => new Date(clock()).toISOString();

  /**
   * Runs fn(tx) under the sub-account's lock. fn does its reads first, then its writes; it returns
   * { result, wrote } and the lock document is only touched when something was written.
   */
  function underLock(accountId, fn) {
    const ref = db.collection(LOCKS).doc(accountId);
    return db.runTransaction(async (tx) => {
      const lock = await tx.get(ref);
      const { result, wrote } = await fn(tx);
      if (wrote) {
        const seq = Number((lock.exists && lock.data()?.seq) || 0) + 1;
        tx.set(ref, { sub_account_id: accountId, seq, updated_at: nowIso() });
      }
      return result;
    });
  }

  async function loadAll(tx, kind, accountId) {
    const snap = await tx.get(col(kind).where("sub_account_id", "==", accountId));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  }
  /** The sub-account's records of this kind (Folder also holds workflow folders, which are not custom field folders). */
  const load = async (tx, kind, accountId) => (await loadAll(tx, kind, accountId)).filter((d) => kind !== "folder" || N.isFieldFolder(d));

  /**
   * One record from a settings page. `keyFor(data)` makes the key of a new name (null for folders); a record whose name
   * and object don't change keeps the key it has.
   */
  function saveOne(kind, { accountId, id = null, data, keyFor, stamp = {} }) {
    const K = KINDS[kind];
    return underLock(accountId, async (tx) => {
      const docs = await load(tx, kind, accountId);
      const previous = id ? docs.find((d) => d.id === id) : null;
      if (id && !previous) throw new SchemaError("not-found", GONE[kind]);
      const renamed = !previous || !N.sameName(K.nameOf(previous), K.nameOf(data))
        || (kind !== "value" && N.objectOf(previous) !== N.objectOf(data));
      const next = { ...data };
      if (keyFor && renamed) next.unique_key = keyFor(data);
      // As before: editing an older field without a stored key gives it the key of its name. Not values: two older
      // values with one name would swap which of them a merge tag shows (one whose name makes no key at all can't).
      else if (keyFor && (!K.keyOf(previous) || (kind === "field" && !previous.unique_key && !previous.field_key))) next.unique_key = keyFor(data);
      const clash = renamed ? K.find(docs, id, next, { previous }) : null;
      if (clash) throw new SchemaError("already-exists", clash.message, { field: "name", reason: clash.code, existing: clash.existing });
      const at = nowIso();
      if (previous) {
        const patch = { ...next, updated_at: at, ...stamp };
        tx.update(col(kind).doc(id), patch);
        return { wrote: true, result: { id, ...patch } };
      }
      const ref = col(kind).doc();
      const created = { ...next, sub_account_id: accountId, created_date: at, ...stamp };
      tx.set(ref, created);
      return { wrote: true, result: { id: ref.id, ...created } };
    });
  }

  const saveField = async ({ input, ...rest }) => saveOne("field", { ...rest, data: cleanFieldInput(input), keyFor: (d) => N.customFieldKey(d.field_name, d.object_type) });
  const saveValue = async ({ input, ...rest }) => saveOne("value", { ...rest, data: cleanValueInput(input), keyFor: (d) => N.customValueKey(d.name) });
  const saveFolder = async ({ input, ...rest }) => saveOne("folder", { ...rest, data: cleanFolderInput(input), keyFor: null });

  /**
   * The default fields of a sub-account that has none (any existing field means it was set up before: a list that failed
   * to load, another tab, a snapshot). With `folders`, the default folders too: on that first visit when there is no
   * custom field folder, and later only when there is no folder of any kind (as the page always did).
   */
  function seedDefaults({ accountId, folders = true, stamp = {} }) {
    return underLock(accountId, async (tx) => {
      const fields = await load(tx, "field", accountId);
      const allFolders = folders ? await loadAll(tx, "folder", accountId) : [];
      const existingFolders = allFolders.filter(N.isFieldFolder);
      const firstVisit = fields.length === 0;
      const at = nowIso();
      const result = { fields: 0, folders: 0 };
      if (firstVisit) {
        for (const f of DEFAULT_FIELDS) {
          const data = { ...f, unique_key: N.customFieldKey(f.field_name, f.object_type) };
          if (KINDS.field.find(fields, null, data, { standard: false })) continue;
          fields.push(data);
          tx.set(col("field").doc(), { ...data, sub_account_id: accountId, created_date: at, ...stamp });
          result.fields++;
        }
      }
      if (folders && existingFolders.length === 0 && (firstVisit || allFolders.length === 0)) {
        for (const f of DEFAULT_FOLDERS) {
          if (KINDS.folder.find(existingFolders, null, f)) continue;
          existingFolders.push(f);
          tx.set(col("folder").doc(), { ...f, sub_account_id: accountId, created_date: at });
          result.folders++;
        }
      }
      return { wrote: result.fields + result.folders > 0, result };
    });
  }

  /**
   * Copies from a snapshot. items: [{ id, data, mode: "create" | "overwrite" }], all of one kind and at most a few
   * hundred (one transaction). Returns, per item, { id, outcome }:
   *   "created"      written under `id`
   *   "overwritten"  merged into the existing record `id`. When the copy's name or key belongs to another record of the
   *                  sub-account, the existing record keeps its own name, key and object.
   *   "skipped"      a record with this name or key exists: `id` is that record's id
   * Copies of seeded fields ("Email") are allowed: the snapshot's source account had them too.
   */
  function applyCopies(kind, { accountId, items = [] }) {
    const K = KINDS[kind];
    if (!items.length) return Promise.resolve([]);
    return underLock(accountId, async (tx) => {
      const docs = await load(tx, kind, accountId);
      const results = [];
      for (const { id, data, mode } of items) {
        const at = docs.findIndex((d) => d.id === id);
        if (mode === "overwrite" && at >= 0) {
          const current = docs[at];
          const next = { ...current, ...data, id };
          const clash = K.find(docs, id, next, { previous: K.keyOf(next) === K.keyOf(current) ? current : null, standard: false });
          const patch = { ...data };
          if (clash) for (const k of K.identity) delete patch[k];
          tx.set(col(kind).doc(id), patch, { merge: true });
          docs[at] = { ...current, ...patch, id };
          results.push({ id, outcome: "overwritten" });
          continue;
        }
        const clash = K.find(docs, null, data, { standard: false });
        if (clash) {
          results.push({ id: clash.existing.id, outcome: "skipped" });
          continue;
        }
        tx.set(col(kind).doc(id), data);
        docs.push({ ...data, id });
        results.push({ id, outcome: "created" });
      }
      return { wrote: results.some((r) => r.outcome !== "skipped"), result: results };
    });
  }

  return { saveField, saveValue, saveFolder, seedDefaults, applyCopies };
}

module.exports = { createCustomSchemaService, SchemaError, KINDS, LOCKS, cleanFieldInput, cleanValueInput, cleanFolderInput };
