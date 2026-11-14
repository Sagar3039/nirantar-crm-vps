import { db, auth } from "../lib/firebase.js";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";


/**
 * Captures a version snapshot for a sub-account.
 * @param {object} opts
 * @param {string} opts.subAccountId
 * @param {"settings"|"contacts"} opts.scope
 * @param {object} opts.payload
 * @param {string} [opts.summary]
 */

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

export async function captureSnapshot({ subAccountId, scope, payload, summary = "" }) {
  if (!subAccountId || !scope || !payload) return null;
  let createdByName = "System";
  try {
    const u = await auth.currentUser;
    if (u?.full_name) createdByName = u.full_name;
  } catch (e) {
    console.debug("captureSnapshot auth.currentUser lookup failed:", e);
  }
  try {
    return await _addDoc("VersionSnapshot", {
      sub_account_id: subAccountId,
      scope,
      payload,
      summary,
      created_by_name: createdByName
    });
  } catch (e) {
    console.error("captureSnapshot failed:", e);
    return null;
  }
}

/**
 * Lists snapshots for a sub-account, optionally filtered by scope.
 */
export async function listSnapshots(subAccountId, scope = null) {
  if (!subAccountId) return [];
  try {
    const filter = { sub_account_id: subAccountId };
    if (scope) filter.scope = scope;
    const res = await _getDocs("VersionSnapshot", filter);
    return (res || []).sort(
      (a, b) => new Date(b.created_date) - new Date(a.created_date)
    );
  } catch (e) {
    console.error("listSnapshots failed:", e);
    return [];
  }
}

/**
 * Restores account settings from a snapshot by applying its payload to the SubAccount.
 */
export async function restoreSettingsSnapshot(accountId, snapshot) {
  if (!accountId || !snapshot?.payload) return false;
  await _updateDoc("SubAccount", accountId, snapshot.payload);
  return true;
}

/**
 * Restores contacts from a snapshot. Upserts each contact: updates if the id still
 * exists, recreates (with a new id) if it was deleted. Returns the count restored.
 */
export async function restoreContactsSnapshot(snapshot) {
  const contacts = snapshot?.payload?.contacts || [];
  const subAccountId = snapshot?.sub_account_id;
  let restored = 0;
  for (const c of contacts) {
    try {
      const { id, created_date, updated_date, created_by_id, ...data } = c;
      let existing = null;
      if (id) {
        try {
          existing = await _getDoc("Contact", id);
        } catch (e) { existing = null; }
      }
      if (existing) {
        await _updateDoc("Contact", id, data);
      } else {
        await _addDoc("Contact", {
          ...data,
          sub_account_id: subAccountId || data.sub_account_id
        });
      }
      restored++;
    } catch (e) {
      console.error("restoreContactsSnapshot: contact failed:", e);
    }
  }
  return restored;
}

/**
 * Captures a snapshot of the current SubAccount settings state.
 */
export async function captureSettingsSnapshot(subAccountId, summary = "Settings snapshot") {
  try {
    const res = await _getDocs("SubAccount", { id: subAccountId });
    const account = res?.[0];
    if (!account) return null;
    return captureSnapshot({ subAccountId, scope: "settings", payload: account, summary });
  } catch (e) {
    console.error("captureSettingsSnapshot failed:", e);
    return null;
  }
}

/**
 * Captures a snapshot of the current contacts list for a sub-account.
 */
export async function captureContactsSnapshot(subAccountId, contacts, summary = "Contacts snapshot") {
  if (!subAccountId || !Array.isArray(contacts)) return null;
  return captureSnapshot({
    subAccountId,
    scope: "contacts",
    payload: { contacts },
    summary
  });
}