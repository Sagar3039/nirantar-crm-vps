/**
 * The VPS API for sites, funnels, forms and memberships (server/src/sites/routes.js, server/src/memberships/routes.js),
 * used only for sub-accounts the flags move (sitesApiModel.js). Same Firebase sign-in as the other modules.
 */
import { pgRequest as request } from "@/lib/contactsApi";
import { membershipCallRequest, membershipsBackendFor, sitesBackendFor } from "@/lib/sitesApiModel";
import { backendEnv } from "./backendEnv.js";

// One backend switch for every module (src/lib/backendEnv.js): the runtime list served by the API.
const env = backendEnv;
export const usesPgSites = (accountId) => sitesBackendFor(accountId, env) === "postgres";
export const usesPgMemberships = (accountId) => membershipsBackendFor(accountId, env) === "postgres";

const enc = encodeURIComponent;
const acc = (a) => `/v1/accounts/${enc(a)}`;

/* ---- sites ---- */
export const listSites = (a) => request("GET", `${acc(a)}/sites`);
export const getSite = (a, id) => request("GET", `${acc(a)}/sites/${enc(id)}`);
export const createSite = async (a, body) => (await request("POST", `${acc(a)}/sites`, { body })).site;
export const saveSite = async (a, id, body) => (await request("PATCH", `${acc(a)}/sites/${enc(id)}`, { body })).site;
export const deleteSite = (a, id) => request("DELETE", `${acc(a)}/sites/${enc(id)}`);
export const duplicateSite = async (a, id) => (await request("POST", `${acc(a)}/sites/${enc(id)}/duplicate`, { body: {} })).site;
export const publishSite = (a, id) => request("POST", `${acc(a)}/sites/${enc(id)}/publish`, { body: {} });
export const unpublishSite = (a, id) => request("POST", `${acc(a)}/sites/${enc(id)}/unpublish`, { body: {} });
export const sitePages = async (a, id) => (await request("GET", `${acc(a)}/sites/${enc(id)}/pages`)).pages || [];
export const siteDomain = async (a, domain) => (await request("GET", `${acc(a)}/site-domains/${enc(domain)}`)).domain;
/** { domain (claim or null), targets (this server's addresses for the DNS records) } */
export const siteDomainInfo = async (a, domain) => { const r = await request("GET", `${acc(a)}/site-domains/${enc(domain)}`); return { domain: r.domain || null, targets: r.targets || [] }; };
export const verifySiteDomain = (a, id) => request("POST", `${acc(a)}/sites/${enc(id)}/domain/verify`, { body: {} });
export const listVersions = async (a, id) => (await request("GET", `${acc(a)}/sites/${enc(id)}/versions`)).versions || [];
export const restoreVersion = async (a, id, v) => (await request("POST", `${acc(a)}/sites/${enc(id)}/versions/${enc(v)}/restore`, { body: {} })).site;

/* ---- forms ---- */
export const listForms = async (a) => (await request("GET", `${acc(a)}/forms`)).forms || [];
export const getForm = async (a, id) => (await request("GET", `${acc(a)}/forms/${enc(id)}`)).form;
export const createForm = async (a, body) => (await request("POST", `${acc(a)}/forms`, { body })).form;
export const saveForm = async (a, id, body) => (await request("PATCH", `${acc(a)}/forms/${enc(id)}`, { body })).form;
export const deleteForm = (a, id) => request("DELETE", `${acc(a)}/forms/${enc(id)}`);
export const formSubmissions = (a, id, { cursor = null, limit = 50 } = {}) => request("GET", `${acc(a)}/forms/${enc(id)}/submissions`, { query: { cursor, limit } });
export const customFields = async (a, objectType = null) => (await request("GET", `${acc(a)}/custom-fields`, { query: objectType ? { object_type: objectType } : {} })).fields || [];

/* ---- memberships ---- */
export const msRequest = request;
const ms = (a) => `${acc(a)}/memberships`;
export const msGetContent = async (a, kind, id) => (await request("GET", `${ms(a)}/content/${kind}/${enc(id)}`)).item;
export const msCreateContent = async (a, kind, body) => (await request("POST", `${ms(a)}/content/${kind}`, { body })).item;
export const msPatchContent = async (a, kind, id, body) => (await request("PATCH", `${ms(a)}/content/${kind}/${enc(id)}`, { body })).item;
export const msDeleteContent = (a, kind, id) => request("DELETE", `${ms(a)}/content/${kind}/${enc(id)}`);
export const msOrder = (a, kind, orders) => request("POST", `${ms(a)}/content/${kind}/order`, { body: { orders } });
export const msLessonCount = async (a, courseId) => (await request("GET", `${ms(a)}/courses/${enc(courseId)}/lesson-count`)).count;
export const msGetOffer = async (a, id) => (await request("GET", `${ms(a)}/offers/${enc(id)}`)).offer;
export const msDeleteOffer = (a, id) => request("DELETE", `${ms(a)}/offers/${enc(id)}`);
export const msMembers = (a, query) => request("GET", `${ms(a)}/members`, { query });
export const msMembersByIds = async (a, ids) => (await request("POST", `${ms(a)}/members/lookup`, { body: { ids } })).members || [];
export const msGrantsFor = async (a, memberIds) => (await request("POST", `${ms(a)}/members/grants`, { body: { memberIds } })).grants || [];

/** The membershipsStaff / memberGrantAccess / memberRevokeAccess callables on the VPS. */
export function msCall(name, data = {}) {
  const r = membershipCallRequest(name, data);
  if (!r) return Promise.reject(Object.assign(new Error(`${name}${data.action ? ` ${data.action}` : ""} is not available on the VPS yet.`), { code: "unimplemented" }));
  return request(r.method, r.path, r.body !== undefined ? { body: r.body } : {});
}

/** Members import job (start here; rows / commit / cancel through the generic job routes). */
export function membersImportTransport(a) {
  return {
    start: (start) => request("POST", `${acc(a)}/jobs/members-imports`, { body: start }),
    rows: (id, part, rows) => request("POST", `${acc(a)}/jobs/${enc(id)}/rows`, { body: { part, rows } }),
    commit: (id, parts) => request("POST", `${acc(a)}/jobs/${enc(id)}/commit`, { body: { parts } }),
    cancel: (id) => request("POST", `${acc(a)}/jobs/${enc(id)}/cancel`, { body: {} }),
  };
}
