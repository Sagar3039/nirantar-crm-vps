import { getAuth, connectAuthEmulator } from 'firebase/auth';
import app, { firebaseConfig, useEmulator } from './firebaseApp.js';

/*
 * Firebase-zero (docs/vps/FIREBASE_ZERO.md): Firebase is used for Authentication only (sign-in and ID tokens).
 * Callables go to the VPS (src/lib/callable.js ignores `functions`), files to the VPS file store
 * (src/lib/storageUpload.js), browser push is Web Push from the VPS (src/lib/push/pushClient.js).
 */
export { firebaseConfig };
export const auth = getAuth(app);
// `functions` stays exported as a placeholder so the `httpsCallable(functions, name)` call sites keep their shape.
export const functions = null;
// Not set up here: the screens the Firestore port has not moved yet read `db` through this re-export
// (src/lib/firestoreLegacy.js, tests/firebase-zero-guard.test.js).
export { db } from './firestoreLegacy.js';

// Only connect to the emulator if explicitly requested via environment variable
if (useEmulator) {
  try {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  } catch (err) {
    console.warn("Could not connect to the Auth emulator:", err);
  }
}

export default app;
