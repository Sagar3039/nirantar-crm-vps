/**
 * The VPS replacement of a Firebase callable for tenancy, users, admin and the sign-in helpers: POST
 * <VITE_CRM_API_URL>/v1/callables/<name> with the signed-in person's Firebase ID token (when there is one).
 *
 *   vpsCallable(name)(data)  -> { data }      same shape as httpsCallable(functions, name)(data)
 *   callVps(name, data)      -> data
 * Errors carry `code` (no "functions/" prefix), `status` and `details` (e.g. details.reason), like the SDK's.
 * Nothing here loads firebase/functions or firebase/firestore (tests/firebase-zero-guard.test.js).
 */
import { auth } from "@/lib/firebase";
import { apiError, apiUrl } from "@/lib/contactsApiModel";
import { backendEnv } from "@/lib/backendEnv";

export async function callVps(name, data = {}) {
  const headers = { "content-type": "application/json" };
  const user = auth.currentUser;
  if (user) headers.authorization = `Bearer ${await user.getIdToken()}`;
  const base = backendEnv.VITE_CRM_API_URL || import.meta.env?.VITE_CRM_API_URL || "";
  let res;
  try {
    res = await fetch(apiUrl(base, `/v1/callables/${name}`), { method: "POST", headers, body: JSON.stringify(data || {}) });
  } catch {
    const e = new Error("The server could not be reached. Check your connection and try again.");
    e.code = "unavailable";
    throw e;
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, body);
  return body;
}

export const vpsCallable = (name) => async (data) => ({ data: await callVps(name, data) });

/** "functions/unavailable" and "unavailable" alike. */
export const errorCode = (err) => String(err?.code || "").replace(/^functions\//, "");
