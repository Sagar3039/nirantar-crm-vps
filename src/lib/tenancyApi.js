/**
 * Browser client for tenancy on the VPS (VITE_TENANCY_BACKEND=postgres, src/lib/tenancyApiModel.js): the callables
 * routed from src/lib/callable.js, the own profile (GET /v1/me, PATCH /v1/me/profile), sub-account / platform settings.
 */
import { auth } from "@/lib/firebase";
import { apiError, apiUrl } from "@/lib/contactsApiModel";
import { PROFILE_POLL_MS, profileChanged, tenancyCallableRoute, tenancyOnPostgres } from "@/lib/tenancyApiModel";

const env = import.meta.env || {};
export const tenancyBackendIsPostgres = () => tenancyOnPostgres(env);

async function request(method, path, body, { authRequired = true } = {}) {
  // Only with a body: Fastify answers a DELETE that says "application/json" but sends nothing with 400
  // (custom value / field / folder deletes all failed that way).
  const headers = body !== undefined ? { "content-type": "application/json" } : {};
  const user = auth.currentUser;
  if (user) headers.authorization = `Bearer ${await user.getIdToken()}`;
  else if (authRequired) throw apiError(401, { error: { message: "You must be signed in." } });
  const res = await fetch(apiUrl(env.VITE_CRM_API_URL || "", path), { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, data);
  return data;
}

/** The VPS route of a callable, or null (src/lib/callable.js falls back to Firebase). */
export function tenancyCallable(name) {
  const route = tenancyCallableRoute(name, env);
  if (!route) return null;
  return async (data) => {
    try {
      return { data: await request("POST", route.path, data || {}, { authRequired: route.auth }) };
    } catch (err) {
      // Same shape as a callable error (pages read err.code without the functions/ prefix too).
      const e = new Error(err.message);
      e.code = err.code;
      e.status = err.status;
      throw e;
    }
  };
}

/** POST /v1/callables/<name> as a callable result ({ data }), with err.code like the SDK. */
export async function callTenancyOnVps(name, data) {
  try {
    return { data: await request("POST", `/v1/callables/${name}`, data || {}) };
  } catch (err) {
    const e = new Error(err.message);
    e.code = err.code;
    e.status = err.status;
    throw e;
  }
}

export const getMe = ({ agencyId = null } = {}) => request("GET", agencyId ? `/v1/me?agency_id=${encodeURIComponent(agencyId)}` : "/v1/me");
export const readOwnProfile = async () => (await getMe()).profile || null;
export const patchOwnProfile = (patch) => request("PATCH", "/v1/me/profile", patch);
export const getSubAccountDoc = async (accountId) => (await request("GET", `/v1/accounts/${encodeURIComponent(accountId)}`)).subAccount || null;
export const patchSubAccountSettings = (accountId, patch) => request("PATCH", `/v1/accounts/${encodeURIComponent(accountId)}/settings`, patch);
export const getAgencyDoc = async (agencyId) => (await request("GET", `/v1/agencies/${encodeURIComponent(agencyId)}`)).agency || null;
export const patchAgencySettings = (agencyId, patch) => request("PATCH", `/v1/agencies/${encodeURIComponent(agencyId)}/settings`, patch);
/** Any other tenancy REST route of the VPS (brand settings, access requests, snapshots, data rights). */
export const tenancyRequest = (method, path, body) => request(method, path, body);
export const getPlatformSettings = async () => (await request("GET", "/v1/platform/settings")).settings || {};
export const savePlatformSettings = (patch) => request("PUT", "/v1/platform/settings", patch);

/** onSnapshot(doc(db, "Users", uid)) on the VPS: the profile now, then every PROFILE_POLL_MS and when the tab gets focus. */
export function watchOwnProfile(onData, onError = () => {}) {
  let last;
  let stopped = false;
  const tick = async () => {
    if (stopped || !auth.currentUser) return;
    try {
      const p = await readOwnProfile();
      if (!stopped && profileChanged(last, p)) { last = p; if (p) onData(p); }
    } catch (err) {
      if (!stopped) onError(err);
    }
  };
  tick();
  const timer = setInterval(tick, PROFILE_POLL_MS);
  const onFocus = () => tick();
  window.addEventListener("focus", onFocus);
  return () => { stopped = true; clearInterval(timer); window.removeEventListener("focus", onFocus); };
}

/** Lists the agency / platform pages read (server/src/admin/tenancyLists.js; same read rules as firestore.rules). */
const csv = (ids) => (Array.isArray(ids) && ids.length ? `ids=${ids.map(encodeURIComponent).join(",")}` : "");
const qs = (...parts) => { const q = parts.filter(Boolean).join("&"); return q ? `?${q}` : ""; };
export const listSubAccountDocs = async ({ agencyId = null, ids = null } = {}) =>
  (await request("GET", `/v1/tenancy/sub-accounts${qs(agencyId ? `agency_id=${encodeURIComponent(agencyId)}` : "", csv(ids))}`)).subAccounts || [];
export const listAgencyDocs = async ({ ids = null } = {}) => (await request("GET", `/v1/tenancy/agencies${qs(csv(ids))}`)).agencies || [];
export const listUserDocs = async ({ agencyId = null } = {}) =>
  (await request("GET", `/v1/tenancy/users${qs(agencyId ? `agency_id=${encodeURIComponent(agencyId)}` : "")}`)).users || [];
/** A list as a Firestore-query-snapshot look-alike ({ docs: [{ id, data() }] }), for pages that count / map snapshots. */
export const docsSnap = (list = []) => ({ docs: list.map((d) => ({ id: d.id, data: () => d, exists: () => true })), empty: !list.length, size: list.length });
