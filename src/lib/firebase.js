import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';
import { startAppCheck } from './appCheck.js';

const useEmulator = typeof import.meta !== 'undefined' && import.meta.env?.VITE_USE_FIREBASE_EMULATOR === 'true';

// Exported so the member portal can start its own, separately signed-in app (src/lib/portalFirebase.js).
export const firebaseConfig = {
  apiKey: "AIzaSyBmFgASt1Oiv1MIRoja3FTrH6tSZBqW2Uo",
  authDomain: "nirantarcrm.firebaseapp.com",
  // Emulator runs can use a "demo-" project id so nothing can ever reach the live project.
  projectId: (useEmulator && import.meta.env?.VITE_FIREBASE_PROJECT_ID) || "nirantarcrm",
  storageBucket: "nirantarcrm.firebasestorage.app",
  messagingSenderId: "845224610581",
  appId: "1:845224610581:web:1a63d45388bafa57db371c",
  measurementId: "G-J9LMF5MLVZ"
};

const app = initializeApp(firebaseConfig);
startAppCheck(app); // does nothing unless the build has VITE_APPCHECK_SITE_KEY

export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app); // us-central1 (default)
// Callables are spread over regions (each has its own Cloud Run CPU quota); src/lib/callable.js picks the right one.
const regionalFunctions = new Map([['us-central1', functions]]);
export function functionsInRegion(region = 'us-central1') {
  if (!regionalFunctions.has(region)) {
    const f = getFunctions(app, region);
    if (useEmulator) {
      try { connectFunctionsEmulator(f, '127.0.0.1', 5001); } catch (err) { console.warn("Could not connect to the Functions emulator:", err); }
    }
    regionalFunctions.set(region, f);
  }
  return regionalFunctions.get(region);
}
export const functionsEast = functionsInRegion('us-east1');

// Firebase Storage (~130 KB) is only needed when someone attaches a file, so it is loaded on first use
// instead of on every page load.
let storagePromise = null;
export function getStorageInstance() {
  if (!storagePromise) {
    storagePromise = import('firebase/storage').then(({ getStorage, connectStorageEmulator }) => {
      const storage = getStorage(app);
      if (useEmulator) {
        try { connectStorageEmulator(storage, '127.0.0.1', 9199); } catch (err) { console.warn("Could not connect to the Storage emulator:", err); }
      }
      return storage;
    });
  }
  return storagePromise;
}

// Only connect to emulators if explicitly requested via environment variable
if (useEmulator) {
  try {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
    connectFunctionsEmulator(functions, '127.0.0.1', 5001);
  } catch (err) {
    console.warn("Could not connect to Firebase emulators:", err);
  }
}

export default app;
