import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { startAppCheck } from './appCheck.js';

const useEmulator = typeof import.meta !== 'undefined' && import.meta.env?.VITE_USE_FIREBASE_EMULATOR === 'true';

// Exported so the member portal can start its own, separately signed-in app (src/lib/portalFirebase.js).
export const firebaseConfig = {
  apiKey: "AIzaSyBmFgASt1Oiv1MIRoja3FTrH6tSZBqW2Uo",
  authDomain: "nirantarcrm.firebaseapp.com",
  // Emulator runs can use a "demo-" project id so nothing can ever reach the live project.
  projectId: (useEmulator && import.meta.env?.VITE_FIREBASE_PROJECT_ID) || "nirantarcrm",
  messagingSenderId: "845224610581",
  appId: "1:845224610581:web:1a63d45388bafa57db371c",
  measurementId: "G-J9LMF5MLVZ"
};

const app = initializeApp(firebaseConfig);
startAppCheck(app); // does nothing unless the build has VITE_APPCHECK_SITE_KEY

export const auth = getAuth(app);
export const db = getFirestore(app);
// Firebase-zero (docs/vps/FIREBASE_ZERO.md): Firebase is used for Authentication only. Callables go to the VPS
// (src/lib/callable.js ignores this argument), files to the VPS file store (src/lib/storageUpload.js). `functions` stays
// exported as a placeholder so the many `httpsCallable(functions, name)` call sites keep their shape.
export const functions = null;

// Only connect to emulators if explicitly requested via environment variable
if (useEmulator) {
  try {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  } catch (err) {
    console.warn("Could not connect to Firebase emulators:", err);
  }
}

export default app;
