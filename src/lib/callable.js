/**
 * Drop-in replacement for `httpsCallable` from "firebase/functions": every callable is answered by the VPS API
 * (Firebase-zero, docs/vps/FIREBASE_ZERO.md). Same signature (the Functions instance argument is ignored) and the
 * same result shape ({ data }); errors keep `code`, `status` and `details`.
 *
 * Routing (src/lib/callableRoutesModel.js): tenancy callables through src/lib/tenancyApi.js; callables with a REST
 * counterpart to that route; everything else POST <VITE_CRM_API_URL>/v1/callables/<name> with the callable's payload.
 * The few callables the VPS does not answer yet (FIREBASE_LEFTOVERS, owned by other ports) go through
 * src/lib/firebaseLeftovers.js, loaded on first use.
 */
import { auth } from "@/lib/firebase";
import { tenancyCallable } from "@/lib/tenancyApi";
import { apiError, apiUrl } from "@/lib/contactsApiModel";
import { backendEnv } from "@/lib/backendEnv";
import { isFirebaseLeftover, vpsCallableRoute } from "@/lib/callableRoutesModel";

/** One VPS request; the ID token goes with it whenever someone is signed in (required unless `auth` is false). */
export async function vpsCall(route) {
  const headers = {};
  const user = auth.currentUser;
  if (user) headers.authorization = `Bearer ${await user.getIdToken()}`;
  else if (route.auth) throw apiError(401, { error: { message: "You must be signed in." } });
  const hasBody = route.method !== "GET" && route.method !== "DELETE" && route.body !== undefined;
  if (hasBody) headers["content-type"] = "application/json";
  let res;
  try {
    res = await fetch(apiUrl(backendEnv.VITE_CRM_API_URL || "", route.path, route.query), { method: route.method, headers, ...(hasBody ? { body: JSON.stringify(route.body) } : {}) });
  } catch {
    throw Object.assign(new Error("Could not reach the server. Check your connection and try again."), { code: "unavailable" });
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, body);
  return body;
}

export function httpsCallable(_functions, name, options) {
  const tenancy = tenancyCallable(name);
  if (tenancy) return tenancy;
  return async (data) => {
    if (isFirebaseLeftover(name)) {
      const { callFirebaseLeftover } = await import("@/lib/firebaseLeftovers");
      return callFirebaseLeftover(name, data, options);
    }
    return { data: await vpsCall(vpsCallableRoute(name, data || {})) };
  };
}
