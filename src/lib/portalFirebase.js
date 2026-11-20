/**
 * The member portal's own Firebase app. Members sign in here; staff sign in to the default app (src/lib/firebase.js).
 * A separate app name means a separate Auth instance with its own persisted session, so signing in to a member
 * portal never replaces the staff CRM session in the same browser, and the portal's Sign Out never signs staff out.
 * Callables made through portalCall carry the member's ID token, never the staff one.
 */
import { initializeApp, getApps } from "firebase/app";
import { getAuth, connectAuthEmulator } from "firebase/auth";
import { getFunctions, connectFunctionsEmulator, httpsCallable } from "firebase/functions";
import { firebaseConfig } from "@/lib/firebase";
import { startAppCheck } from "@/lib/appCheck";
import { regionFor } from "@/lib/callable";
import { portalErrorFrom, errorCode, shouldRefreshToken, isTransientError } from "@/pages/portal/portalModel";

const APP_NAME = "member-portal";
const useEmulator = import.meta.env?.VITE_USE_FIREBASE_EMULATOR === "true";

// getApps(): a hot reload re-runs this module, and initializeApp throws for a name that already exists.
const app = getApps().find((a) => a.name === APP_NAME) || initializeApp(firebaseConfig, APP_NAME);
startAppCheck(app); // this app's callables need their own App Check tokens (no site key: does nothing)

export const portalAuth = getAuth(app);
if (useEmulator && !portalAuth.emulatorConfig) {
  try { connectAuthEmulator(portalAuth, "http://127.0.0.1:9099", { disableWarnings: true }); } catch (err) { console.warn("Could not connect the portal to the Auth emulator:", err); }
}

const functionsByRegion = new Map();
function functionsFor(name) {
  const region = regionFor(name);
  if (!functionsByRegion.has(region)) {
    const f = getFunctions(app, region);
    if (useEmulator) {
      try { connectFunctionsEmulator(f, "127.0.0.1", 5001); } catch (err) { console.warn("Could not connect the portal to the Functions emulator:", err); }
    }
    functionsByRegion.set(region, f);
  }
  return functionsByRegion.get(region);
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Call a member-portal callable as the signed-in member and return its data.
 * - An "unauthenticated" / "failed-precondition" answer while signed in means the ID token is stale (a member_of
 *   claim granted after sign-in, say): refresh it once and try again. No forced refresh otherwise.
 * - `retryTransient`: retry once after a network blip. Only for calls that are safe to run twice.
 * Errors come back with a readable `message` and a bare `code` ("permission-denied", ...).
 */
export async function portalCall(name, data, { retryTransient = false } = {}) {
  const run = async () => (await httpsCallable(functionsFor(name), name)(data)).data;
  try {
    return await run();
  } catch (err) {
    const code = errorCode(err);
    const user = portalAuth.currentUser;
    try {
      if (shouldRefreshToken(code) && user) {
        await user.getIdToken(true);
        return await run();
      }
      if (retryTransient && isTransientError(code)) {
        await wait(800);
        return await run();
      }
    } catch (retryErr) {
      throw portalErrorFrom(retryErr);
    }
    throw portalErrorFrom(err);
  }
}
