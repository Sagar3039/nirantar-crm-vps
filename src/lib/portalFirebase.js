/**
 * The member portal's own Firebase app. Members sign in here; staff sign in to the default app (src/lib/firebase.js).
 * A separate app name means a separate Auth instance with its own persisted session, so signing in to a member
 * portal never replaces the staff CRM session in the same browser, and the portal's Sign Out never signs staff out.
 * Callables made through portalCall carry the member's ID token, never the staff one.
 */
import { initializeApp, getApps } from "firebase/app";
import { getAuth, connectAuthEmulator } from "firebase/auth";
import { firebaseConfig } from "@/lib/firebase";
import { startAppCheck } from "@/lib/appCheck";
import { portalErrorFrom, errorCode, shouldRefreshToken, isTransientError } from "@/pages/portal/portalModel";
import { portalCallRequest } from "@/lib/sitesApiModel";
import { apiError, apiUrl } from "@/lib/contactsApiModel";

const APP_NAME = "member-portal";
const useEmulator = import.meta.env?.VITE_USE_FIREBASE_EMULATOR === "true";

// getApps(): a hot reload re-runs this module, and initializeApp throws for a name that already exists.
const app = getApps().find((a) => a.name === APP_NAME) || initializeApp(firebaseConfig, APP_NAME);
startAppCheck(app); // this app's callables need their own App Check tokens (no site key: does nothing)

export const portalAuth = getAuth(app);
if (useEmulator && !portalAuth.emulatorConfig) {
  try { connectAuthEmulator(portalAuth, "http://127.0.0.1:9099", { disableWarnings: true }); } catch (err) { console.warn("Could not connect the portal to the Auth emulator:", err); }
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Call a member-portal callable as the signed-in member and return its data.
 * - An "unauthenticated" / "failed-precondition" answer while signed in means the ID token is stale (a member_of
 *   claim granted after sign-in, say): refresh it once and try again. No forced refresh otherwise.
 * - `retryTransient`: retry once after a network blip. Only for calls that are safe to run twice.
 * Errors come back with a readable `message` and a bare `code` ("permission-denied", ...).
 */
/**
 * Every portal call goes to the VPS API (server/src/memberships/routes.js) with the member's ID token (Firebase-zero:
 * no Cloud Functions). "authEmail" (member_link) goes to POST /membersPublic/:a/sign-in-link: the VPS mints the
 * Firebase sign-in link with the Admin SDK and emails it with our own sender. Only when the server cannot be reached
 * (or cannot mint links) does the portal fall back to Firebase Auth emailing its own link.
 */
async function vpsCall(name, data) {
  const r = portalCallRequest(name, data);
  if (!r) throw Object.assign(new Error(`${name} is not available on the VPS.`), { code: "unimplemented" });
  const headers = r.body !== undefined ? { "content-type": "application/json" } : {};
  if (r.auth) {
    const user = portalAuth.currentUser;
    if (!user) throw Object.assign(new Error("Sign in to open your courses."), { code: "unauthenticated" });
    headers.authorization = `Bearer ${await user.getIdToken()}`;
  }
  let res;
  try {
    res = await fetch(apiUrl(import.meta.env.VITE_CRM_API_URL, r.path), { method: r.method, headers, body: r.body !== undefined ? JSON.stringify(r.body) : undefined });
  } catch {
    throw Object.assign(new Error("unavailable"), { code: "unavailable" });
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, body);
  return body;
}

export async function portalCall(name, data, { retryTransient = false } = {}) {
  const run = () => vpsCall(name, data);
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
