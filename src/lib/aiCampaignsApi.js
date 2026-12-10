/** AI campaigns on the VPS API (server/src/aiCampaigns/routes.js). */
import { appsRequest } from "@/lib/appsApi";

const base = (accountId, rest = "") => `/v1/accounts/${encodeURIComponent(accountId)}/ai-campaigns${rest}`;
const one = (accountId, id, rest = "") => base(accountId, `/${encodeURIComponent(id)}${rest}`);

export const listCampaigns = (accountId, after) => appsRequest("GET", base(accountId), undefined, after ? { after } : undefined);
export const getCampaign = (accountId, id) => appsRequest("GET", one(accountId, id)).then((r) => r.campaign);
export const campaignContacts = (accountId, id, { state, after } = {}) => appsRequest("GET", one(accountId, id, "/contacts"), undefined, { ...(state ? { state } : {}), ...(after ? { after } : {}) });
/** A new draft, or the changed one. */
export const saveCampaign = (accountId, body, id) => (id ? appsRequest("PATCH", one(accountId, id), body) : appsRequest("POST", base(accountId), body)).then((r) => r.campaign);
export const deleteCampaign = (accountId, id) => appsRequest("DELETE", one(accountId, id));
export const estimateCampaign = (accountId, body) => appsRequest("POST", base(accountId, "/estimate"), body);
export const previewCampaign = (accountId, body) => appsRequest("POST", base(accountId, "/preview"), body).then((r) => r.messages);
export const startCampaign = (accountId, id) => appsRequest("POST", one(accountId, id, "/start"), { consent: true }).then((r) => r.campaign);
export const controlCampaign = (accountId, id, op, extra = {}) => appsRequest("POST", one(accountId, id, "/control"), { op, ...extra }).then((r) => r.campaign);
