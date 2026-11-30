import { db, auth } from "../lib/firebase.js";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { stripServerContactFields } from "../lib/lastActivity.js";
import { accountBackend } from "../lib/backendFlagsModel.js";
import { backendEnv } from "../lib/backendEnv.js";

// A sub-account on the VPS keeps its version snapshots there (account records, server/src/records/routes.js). The VPS
// client is loaded only for such a sub-account (this file is also loaded by Node tests without the "@/" aliases).
const snapshotsOnVps = (accountId) => Boolean(accountId) && accountBackend(accountId, backendEnv) === "postgres";
const vps = () => import("../lib/vpsRecords.js");

const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};
const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

/**
 * `reason` of a capture the signed-in user isn't allowed to make. Only account admins (and the agency owner / platform
 * admins) may create VersionSnapshot docs (firestore.rules: canFullyWriteTenantDoc), so for staff this is expected.
 */
export const SNAPSHOT_DENIED = "permission-denied";

/** True for a Firestore "Missing or insufficient permissions" refusal. */
export function isPermissionDenied(e) {
  const code = String(e?.code || "");
  return code === "permission-denied" || code.endsWith("/permission-denied");
}

/**
 * Milliseconds for a snapshot's `created_date` (ISO string, millis, Firestore Timestamp or { seconds }).
 * null when it is missing or unreadable (older snapshots were saved without one).
 */
export function snapshotTime(value) {
  if (value === null || value === undefined || value === "") return null;
  let ms;
  if (typeof value?.toMillis === "function") ms = value.toMillis();
  else if (typeof value?.seconds === "number") ms = value.seconds * 1000;
  else ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

// uid -> name from the Users doc, so the profile is read at most once per person per session.
const profileNames = new Map();

/** Who is taking the snapshot: Auth display name, then the Users profile name, then e-mail, else "System". */
async function currentAuthorName() {
  const u = auth.currentUser;
  if (!u) return "System";
  if (u.displayName) return u.displayName;
  if (!profileNames.has(u.uid)) {
    try {
      const snap = await getDoc(doc(db, "Users", u.uid));
      const data = snap.exists() ? snap.data() : null;
      const name = [data?.display_name, data?.full_name].find(v => typeof v === "string" && v.trim());
      profileNames.set(u.uid, name ? name.trim() : null);
    } catch (e) {
      console.debug("captureSnapshot: could not read the author's profile:", e);
    }
  }
  return profileNames.get(u.uid) || u.email || u.phoneNumber || "System";
}

/**
 * Captures a version snapshot for a sub-account and says why when nothing was saved.
 * @param {object} opts
 * @param {string} opts.subAccountId
 * @param {"settings"|"contacts"} opts.scope
 * @param {object} opts.payload
 * @param {string} [opts.summary]
 * @returns {Promise<{ snapshot: object|null, reason: null|"invalid"|"not-found"|"permission-denied"|"error" }>}
 */
export async function captureSnapshotResult({ subAccountId, scope, payload, summary = "" } = {}) {
  if (!subAccountId || !scope || !payload) return { snapshot: null, reason: "invalid" };
  const data = {
    sub_account_id: subAccountId,
    scope,
    payload,
    summary,
    created_by_name: await currentAuthorName(),
    created_date: new Date().toISOString()
  };
  try {
    if (snapshotsOnVps(subAccountId)) return { snapshot: await (await vps()).vpsAdd(subAccountId, "VersionSnapshot", data), reason: null };
    return { snapshot: await _addDoc("VersionSnapshot", data), reason: null };
  } catch (e) {
    if (isPermissionDenied(e)) {
      // Expected for staff and viewers: they can't record snapshots, and the change they are making still goes ahead.
      console.debug("Version snapshot not recorded: this user can't create snapshots in", subAccountId);
      return { snapshot: null, reason: SNAPSHOT_DENIED };
    }
    console.warn("captureSnapshot failed:", e);
    return { snapshot: null, reason: "error" };
  }
}

/**
 * Captures a version snapshot for a sub-account. Never throws; returns the saved snapshot or null.
 * @param {object} opts
 * @param {string} opts.subAccountId
 * @param {"settings"|"contacts"} opts.scope
 * @param {object} opts.payload
 * @param {string} [opts.summary]
 */
export async function captureSnapshot(opts) {
  return (await captureSnapshotResult(opts)).snapshot;
}

/**
 * Lists snapshots for a sub-account, optionally filtered by scope. Newest first; undated ones last.
 */
export async function listSnapshots(subAccountId, scope = null) {
  if (!subAccountId) return [];
  try {
    const filter = { sub_account_id: subAccountId };
    if (scope) filter.scope = scope;
    const res = snapshotsOnVps(subAccountId)
      ? await (await vps()).vpsList(subAccountId, "VersionSnapshot", scope ? { scope } : {})
      : await _getDocs("VersionSnapshot", filter);
    return (res || []).sort(
      (a, b) => (snapshotTime(b.created_date) ?? 0) - (snapshotTime(a.created_date) ?? 0)
    );
  } catch (e) {
    console.error("listSnapshots failed:", e);
    return [];
  }
}

// SubAccount fields a restore must never write back: the doc id, the tenant/ownership keys and the server-owned plan,
// lifecycle and billing fields (firestore.rules refuses browser changes to them, and rolling them back would undo a
// plan change, a pause or a billing lock).
const NON_RESTORABLE_ACCOUNT_FIELDS = [
  "id", "agency_id", "owner_uid", "owner_email", "email", "phone", "saas_plan_id", "created_via", "plan_kind", "lifecycle_status",
  "paused_at", "paused_by", "pause_reason", "purge_at", "deletion_requested_at", "deletion_requested_by",
  "previous_lifecycle_status", "stripe_connect", "billing_locked", "billing_locked_at"
];

/**
 * SubAccount `settings` keys of the call-recording policy. Only the saveRecordingSettings callable changes them:
 * firestore.rules refuses any browser write whose `settings` map differs from the stored one in these keys.
 */
export const RECORDING_SETTING_KEYS = Object.freeze([
  "call_recording_mode", "call_recording_notice", "call_recording_notice_text", "call_recording_retention_days",
]);

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/**
 * `nextSettings` with the call-recording keys exactly as they are in `currentSettings` (the stored doc): copied when
 * present there, removed when not. Writing the result as the whole `settings` map leaves the recording policy as is.
 */
export function keepRecordingSettings(nextSettings, currentSettings) {
  const current = isPlainObject(currentSettings) ? currentSettings : {};
  const stored = RECORDING_SETTING_KEYS.filter((key) => hasOwn(current, key));
  // Not a map and nothing to keep: written as given (a non-map can't hold the recording keys anyway).
  if (!isPlainObject(nextSettings) && stored.length === 0) return nextSettings;
  const next = isPlainObject(nextSettings) ? { ...nextSettings } : {};
  for (const key of RECORDING_SETTING_KEYS) {
    if (hasOwn(current, key)) next[key] = current[key];
    else delete next[key];
  }
  return next;
}

/**
 * A SubAccount update whose `settings` map (when it has one) carries the call-recording keys as stored right now,
 * read fresh, so the write never touches them (and isn't refused because the policy changed since the data was read).
 */
export async function withCurrentRecordingSettings(accountId, data) {
  if (!accountId || !isPlainObject(data) || !hasOwn(data, "settings")) return data;
  const snap = await getDoc(doc(db, "SubAccount", accountId));
  const currentSettings = snap.exists() ? snap.data()?.settings : undefined;
  return { ...data, settings: keepRecordingSettings(data.settings, currentSettings) };
}

/**
 * Restores account settings from a snapshot by applying its payload to the SubAccount. The call-recording policy is
 * not rolled back (only the saveRecordingSettings callable may change it): it stays as it is now.
 * Returns false when the snapshot holds nothing that can be restored.
 */
export async function restoreSettingsSnapshot(accountId, snapshot) {
  if (!accountId || !snapshot?.payload) return false;
  const data = { ...snapshot.payload };
  for (const key of NON_RESTORABLE_ACCOUNT_FIELDS) delete data[key];
  if (Object.keys(data).length === 0) return false;
  await _updateDoc("SubAccount", accountId, await withCurrentRecordingSettings(accountId, data));
  return true;
}

/**
 * Restores contacts from a snapshot and says how it went. Upserts each contact: updates if the id still exists,
 * recreates (with a new id) if it was deleted. A refusal for one contact doesn't stop the others (the Contact rule can
 * allow one write and refuse the next, e.g. an update but not a re-create), so every contact is tried. Only when EVERY
 * contact was refused is the permission error thrown: then the user may not write contacts here at all.
 * `writer` ({ get(id), update(id, data), create(data) }) replaces the Firestore writes: a sub-account on PostgreSQL
 * passes src/lib/contactsWrite.js's (VersionHistory.jsx).
 * @returns {Promise<{ restored: number, refused: number, failed: number, total: number }>}
 */
export async function restoreContactsSnapshotResult(snapshot, writer = null) {
  const w = writer || {
    get: (id) => _getDoc("Contact", id),
    update: (id, data) => _updateDoc("Contact", id, data),
    create: (data) => _addDoc("Contact", data),
  };
  const contacts = snapshot?.payload?.contacts || [];
  const subAccountId = snapshot?.sub_account_id;
  let restored = 0;
  let refused = 0;
  let failed = 0;
  let firstRefusal = null;
  for (const c of contacts) {
    try {
      // The server-kept last activity is never restored: it would move it back (and the rules refuse it).
      const { id, created_date: _createdDate, updated_date: _updatedDate, created_by_id: _createdById, ...data } = stripServerContactFields(c);
      let existing = null;
      if (id) {
        try {
          existing = await w.get(id);
        } catch { existing = null; } // a deleted contact can't be read either
      }
      if (existing) {
        await w.update(id, data);
      } else {
        await w.create({
          ...data,
          sub_account_id: subAccountId || data.sub_account_id
        });
      }
      restored++;
    } catch (e) {
      if (isPermissionDenied(e)) {
        // Counted, not logged per contact: the caller reports "Restored n of m".
        refused++;
        if (!firstRefusal) firstRefusal = e;
        continue;
      }
      failed++;
      console.error("restoreContactsSnapshot: contact failed:", e);
    }
  }
  if (contacts.length > 0 && refused === contacts.length) throw firstRefusal;
  if (refused > 0) console.debug(`restoreContactsSnapshot: ${refused} of ${contacts.length} contacts were refused (permission-denied)`);
  return { restored, refused, failed, total: contacts.length };
}

/**
 * Restores contacts from a snapshot (see restoreContactsSnapshotResult). Returns the count restored; compare it with
 * the snapshot's contact count for "Restored n of m". Throws the permission error only when every contact was refused.
 */
export async function restoreContactsSnapshot(snapshot, writer = null) {
  return (await restoreContactsSnapshotResult(snapshot, writer)).restored;
}

/**
 * Captures a snapshot of the current SubAccount settings state, saying why when nothing was saved.
 */
export async function captureSettingsSnapshotResult(subAccountId, summary = "Settings snapshot") {
  if (!subAccountId) return { snapshot: null, reason: "invalid" };
  let account;
  try {
    // Read the doc by id: the SubAccount rule grants reads per document (assigned / owner / agency), and the docs have
    // no `id` field, so a where("id", "==", ...) query was refused or came back empty.
    const snap = await getDoc(doc(db, "SubAccount", subAccountId));
    if (!snap.exists()) return { snapshot: null, reason: "not-found" };
    account = snap.data();
  } catch (e) {
    if (isPermissionDenied(e)) {
      console.debug("captureSettingsSnapshot: this user can't read sub-account", subAccountId);
      return { snapshot: null, reason: SNAPSHOT_DENIED };
    }
    console.warn("captureSettingsSnapshot failed:", e);
    return { snapshot: null, reason: "error" };
  }
  return captureSnapshotResult({ subAccountId, scope: "settings", payload: account, summary });
}

/**
 * Captures a snapshot of the current SubAccount settings state. Returns the saved snapshot or null.
 */
export async function captureSettingsSnapshot(subAccountId, summary = "Settings snapshot") {
  return (await captureSettingsSnapshotResult(subAccountId, summary)).snapshot;
}

/**
 * Captures a snapshot of the current contacts list for a sub-account, saying why when nothing was saved.
 */
export async function captureContactsSnapshotResult(subAccountId, contacts, summary = "Contacts snapshot") {
  if (!subAccountId || !Array.isArray(contacts)) return { snapshot: null, reason: "invalid" };
  return captureSnapshotResult({
    subAccountId,
    scope: "contacts",
    payload: { contacts },
    summary
  });
}

/**
 * Captures a snapshot of the current contacts list for a sub-account. Returns the saved snapshot or null.
 */
export async function captureContactsSnapshot(subAccountId, contacts, summary = "Contacts snapshot") {
  return (await captureContactsSnapshotResult(subAccountId, contacts, summary)).snapshot;
}
