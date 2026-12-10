/** Custom dashboards (server/src/dashboards/routes.js). A save that came too late throws with `code` "conflict". */
import { pgRequest } from "@/lib/contactsApi";

const enc = encodeURIComponent;
const base = (accountId) => `/v1/accounts/${enc(accountId)}/dashboards`;
const one = (accountId, id) => `${base(accountId)}/${enc(id)}`;

/** -> { dashboards (without their widgets), can_create, can_set_default } */
export const listDashboards = (accountId) => pgRequest("GET", base(accountId));
export const getDashboard = async (accountId, id) => (await pgRequest("GET", one(accountId, id))).dashboard;
export const createDashboard = async (accountId, body) => (await pgRequest("POST", base(accountId), { body })).dashboard;
/** `patch`: { version, name?, visibility?, shared_with?, layout? } */
export const updateDashboard = async (accountId, id, patch) => (await pgRequest("PATCH", one(accountId, id), { body: patch })).dashboard;
export const duplicateDashboard = async (accountId, id, name) => (await pgRequest("POST", `${one(accountId, id)}/duplicate`, { body: { name } })).dashboard;
export const deleteDashboard = (accountId, id) => pgRequest("DELETE", one(accountId, id));
/** The dashboard everybody sees first; null = the built-in Overview. */
export const setDefaultDashboard = (accountId, id) => pgRequest("POST", `${base(accountId)}/default`, { body: { id } });
/** -> { results: [{ id, data } | { id, error: { code } }], currency } */
export const loadDashboardData = (accountId, { widgets, from, to, tz }) => pgRequest("POST", `${base(accountId)}/data`, { body: { widgets, from, to, tz } });
