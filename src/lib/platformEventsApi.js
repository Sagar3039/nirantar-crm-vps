/**
 * Platform events on the VPS (server/src/platformEvents/routes.js): System workflows, broadcasts and the delivery log
 * (platform admins), the signed-in person's pop-ups / highlights and notification preferences, and the public
 * maintenance notices (no sign-in: the banner shows on the sign-in page too).
 */
import { vpsRequest } from "@/lib/vpsRecords";
import { backendEnv } from "@/lib/backendEnv";
import { apiUrl } from "@/lib/contactsApiModel";

const enc = encodeURIComponent;

export const getCatalogue = () => vpsRequest("GET", "/v1/platform/events/catalogue");
export const listRecentEvents = (type) => vpsRequest("GET", "/v1/platform/events", { query: { type, limit: 50 } });

export const listRules = () => vpsRequest("GET", "/v1/platform/system-workflows");
export const createRule = (rule) => vpsRequest("POST", "/v1/platform/system-workflows", { body: rule });
export const updateRule = (id, rule) => vpsRequest("PUT", `/v1/platform/system-workflows/${enc(id)}`, { body: rule });
export const setRuleEnabled = (id, enabled) => vpsRequest("POST", `/v1/platform/system-workflows/${enc(id)}/enabled`, { body: { enabled } });
export const restoreRule = (id) => vpsRequest("POST", `/v1/platform/system-workflows/${enc(id)}/restore`, { body: {} });
export const testRule = (id) => vpsRequest("POST", `/v1/platform/system-workflows/${enc(id)}/test`, { body: {} });
export const deleteRule = (id) => vpsRequest("DELETE", `/v1/platform/system-workflows/${enc(id)}`);

export const listBroadcasts = () => vpsRequest("GET", "/v1/platform/broadcasts");
export const createBroadcast = (b) => vpsRequest("POST", "/v1/platform/broadcasts", { body: b });
export const updateBroadcast = (id, b) => vpsRequest("PUT", `/v1/platform/broadcasts/${enc(id)}`, { body: b });
export const previewAudience = (audience) => vpsRequest("POST", "/v1/platform/broadcasts/audience", { body: { audience } });
export const testBroadcast = (id) => vpsRequest("POST", `/v1/platform/broadcasts/${enc(id)}/test`, { body: {} });
export const sendBroadcast = (id) => vpsRequest("POST", `/v1/platform/broadcasts/${enc(id)}/send`, { body: {} });
export const cancelBroadcast = (id) => vpsRequest("POST", `/v1/platform/broadcasts/${enc(id)}/cancel`, { body: {} });
export const broadcastStats = (id) => vpsRequest("GET", `/v1/platform/broadcasts/${enc(id)}/stats`);
export const deleteBroadcast = (id) => vpsRequest("DELETE", `/v1/platform/broadcasts/${enc(id)}`);

export const deliveryLog = (query = {}) => vpsRequest("GET", "/v1/platform/delivery-log", { query });

export const myPlatformMessages = () => vpsRequest("GET", "/v1/me/platform-messages");
export const markPlatformMessage = (id, what) => vpsRequest("POST", `/v1/me/platform-messages/${enc(id)}/${what}`, { body: {} });
export const getNotificationPrefs = () => vpsRequest("GET", "/v1/me/notification-preferences");
export const saveNotificationPrefs = (prefs) => vpsRequest("PUT", "/v1/me/notification-preferences", { body: { prefs } });

/** Public: scheduled / running maintenance ({ maintenance: [...] }); never throws (no banner on failure). */
export async function platformNotices() {
  if (!backendEnv.VITE_CRM_API_URL) return { maintenance: [] };
  try {
    const res = await fetch(apiUrl(backendEnv.VITE_CRM_API_URL, "/v1/platform-notices"));
    if (!res.ok) return { maintenance: [] };
    const body = await res.json();
    return { maintenance: Array.isArray(body?.maintenance) ? body.maintenance : [] };
  } catch {
    return { maintenance: [] };
  }
}

/** The in-app messages are VPS-only: no API configured, nothing to fetch. */
export const platformMessagesOn = () => Boolean(backendEnv.VITE_CRM_API_URL);
