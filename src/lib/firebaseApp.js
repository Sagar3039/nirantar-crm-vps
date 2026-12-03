/**
 * The Firebase app of the web client: Firebase is Authentication only (Firebase-zero, docs/vps/FIREBASE_ZERO.md).
 * src/lib/firebase.js sets up Auth on it; nothing else of Firebase is started here.
 */
import { initializeApp } from 'firebase/app';
import { startAppCheck } from './appCheck.js';

export const useEmulator = typeof import.meta !== 'undefined' && import.meta.env?.VITE_USE_FIREBASE_EMULATOR === 'true';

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

export default app;
