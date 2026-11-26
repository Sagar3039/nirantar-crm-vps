/**
 * Shared settings for the browser smoke suite (npm run test:e2e).
 * The emulator ports have one source of truth: firebase.e2e.json in the repo root. They are deliberately not the
 * Firebase defaults, so the suite can run next to a developer's own emulators and dev server.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(E2E_DIR, '../..');
export const FIREBASE_CONFIG = 'firebase.e2e.json';
// A "demo-" project id only ever exists inside the emulators: nothing can reach a live Firebase project.
export const PROJECT_ID = 'demo-nirantar-e2e';

const { emulators } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, FIREBASE_CONFIG), 'utf8'));
export const HOST = '127.0.0.1';
export const PORTS = Object.freeze({
  auth: emulators.auth.port,
  firestore: emulators.firestore.port,
  functions: emulators.functions.port,
  // --inspect-functions: one shared Functions worker (see run.mjs). Node's own default, 9229, is left alone.
  functionsInspector: 9329,
  app: 5175,
});
/** Every port the run binds (the emulators' helper services included), for the "is it free?" check. */
export const ALL_PORTS = Object.freeze([
  ...Object.values(emulators).map((e) => e && e.port).filter(Boolean),
  emulators.firestore.websocketPort,
  PORTS.functionsInspector,
  PORTS.app,
]);
/** Ports the app is hard-wired to in emulator mode (src/lib/firebase.js); other work on the machine may own them. */
export const DEFAULT_EMULATOR_PORTS = Object.freeze({ auth: 9099, firestore: 8080, functions: 5001 });

export const APP_URL = `http://${HOST}:${PORTS.app}`;
export const CACHE_DIR = path.join(E2E_DIR, '.cache');
export const DIST_DIR = path.join(CACHE_DIR, 'dist');
/** Copy of functions/ the Functions emulator runs (firebase.e2e.json "source"), made by run.mjs. */
export const FUNCTIONS_SNAPSHOT = path.join(CACHE_DIR, 'functions');
export const AUTH_STATE_DIR = path.join(CACHE_DIR, 'auth');

// Seeded by seed.mjs. These logins exist only in the Auth emulator of the demo project.
const PASSWORD = 'e2e-only-Pw-4tK9';
export const ACCOUNT_ID = 'acc1';
export const AGENCY_ID = 'ag1';
export const SUB_ACCOUNT_NAME = 'Emu Clinic';
export const USERS = Object.freeze({
  owner: { email: 'owner@emu.test', password: PASSWORD, name: 'Olivia Owner', state: path.join(AUTH_STATE_DIR, 'owner.json') },
  staff: { email: 'staff@emu.test', password: PASSWORD, name: 'Sam Staff', state: path.join(AUTH_STATE_DIR, 'staff.json') },
  // password-reset.spec.js changes this one's password (codes come from the emulator-only DevOutbox).
  reset: { email: 'reset@emu.test', password: PASSWORD, phone: '+919000012345', name: 'Riya Reset' },
  // contact-verification.spec.js: an older login with an unconfirmed email and no phone, verified there.
  unverified: { email: 'verify@emu.test', password: PASSWORD, name: 'Vik Verify', newPhone: '+919000056789', unverified: true },
});
