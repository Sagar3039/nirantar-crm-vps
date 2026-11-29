/**
 * Identity during the migration: Firebase Auth stays the identity provider, profiles and sub-accounts stay in Firestore.
 * This module only READS: verifyIdToken (checks the signature against Google's public keys) and five document gets.
 * Nothing here can write to Firebase; the service account should only hold "Cloud Datastore Viewer".
 *
 * createFirebaseIdentity(config) -> { verifyToken(idToken) -> decoded token, loadAccess(uid, accountId) -> { profile, subAccount, locks, maintenance } }
 * Reads are cached for config.profileTtlMs (default 30 s), so a role change applies within that time.
 */
import { initializeApp, applicationDefault, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

export function ttlCache(ttlMs, max = 5000) {
  const map = new Map();
  return async (key, load) => {
    const hit = map.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = load();
    map.set(key, { at: Date.now(), value });
    value.catch(() => map.delete(key));
    if (map.size > max) map.delete(map.keys().next().value);
    return value;
  };
}

export function createFirebaseIdentity(config) {
  const app = getApps()[0] || initializeApp({ projectId: config.firebaseProjectId, credential: applicationDefault() });
  const auth = getAuth(app);
  const fs = getFirestore(app);
  const cached = ttlCache(config.profileTtlMs);
  const read = (path) => cached(path, () => fs.doc(path).get().then((s) => (s.exists ? { id: s.id, ...s.data() } : null)));
  const exists = (path) => cached(`exists:${path}`, () => fs.doc(path).get().then((s) => s.exists));

  return {
    async verifyToken(idToken) {
      return auth.verifyIdToken(idToken);
    },
    async loadAccess(uid, accountId) {
      const [profile, subAccount, users, all, platform] = await Promise.all([
        read(`Users/${uid}`),
        accountId ? read(`SubAccount/${accountId}`) : null,
        accountId ? exists(`TenantLock/${accountId}`) : false,
        accountId ? exists(`TenantLock/${accountId}__all`) : false,
        read("SystemSettings/platform_config"),
      ]);
      return { profile, subAccount, locks: { users, all }, maintenance: platform?.maintenanceMode === true };
    },
  };
}
