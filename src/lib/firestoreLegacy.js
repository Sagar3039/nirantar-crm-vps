/**
 * NOT Firebase-zero yet: the Firestore handle of the screens the Firestore port has not moved to the VPS API
 * (tests/firebase-zero-guard.test.js FIRESTORE_PORT lists them; the list may only shrink). src/lib/firebase.js
 * re-exports `db` from here so those call sites keep working while it sets up Authentication only. Delete this file
 * when the last of them is gone.
 */
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import app, { useEmulator } from './firebaseApp.js';

export const db = getFirestore(app);

if (useEmulator) {
  try {
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  } catch (err) {
    console.warn("Could not connect to the Firestore emulator:", err);
  }
}
