/**
 * HTTP client of the apps modules on the VPS (docs/vps/APPS.md; flags in src/lib/appsApiModel.js). Signed in with the
 * Firebase ID token like every VPS call.
 */
import { auth } from "@/lib/firebase";
import { apiError, apiUrl } from "@/lib/contactsApiModel";
import { backendEnv } from "./backendEnv.js";

// One backend switch for every module (src/lib/backendEnv.js).
const env = backendEnv;

export async function appsRequest(method, path, body, query) {
  const user = auth.currentUser;
  if (!user) throw apiError(401, { error: { message: "You must be signed in." } });
  const headers = { authorization: `Bearer ${await user.getIdToken()}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(apiUrl(env.VITE_CRM_API_URL || "", path, query), { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, data);
  return data;
}

/** A file from the VPS API (a CSV export) as a Blob to save. */
export async function appsDownload(path, query) {
  const user = auth.currentUser;
  if (!user) throw apiError(401, { error: { message: "You must be signed in." } });
  const res = await fetch(apiUrl(env.VITE_CRM_API_URL || "", path, query), { headers: { authorization: `Bearer ${await user.getIdToken()}` } });
  if (!res.ok) throw apiError(res.status, await res.json().catch(() => ({})));
  return res.blob();
}

/** A callable on the VPS (POST /v1/callables/<name>); resolves like the SDK: { data }. */
export async function callVpsCallable(path, payload) {
  return { data: await appsRequest("POST", path, payload || {}) };
}
