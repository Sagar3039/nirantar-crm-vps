/**
 * "Import from HubSpot" in the browser: the calls of server/src/hubspot/routes.js and the choices the dialog starts
 * with. Pure besides the calls.
 */
import { pgRequest } from "@/lib/contactsApi";

const path = (accountId, rest = "") => `/v1/accounts/${encodeURIComponent(accountId)}/hubspot${rest}`;

export const hubspotStatus = (accountId) => pgRequest("GET", path(accountId));
export const connectHubspot = (accountId, token) => pgRequest("POST", path(accountId, "/connect"), { body: { token } });
export const disconnectHubspot = (accountId) => pgRequest("DELETE", path(accountId));
export const hubspotOverview = (accountId) => pgRequest("GET", path(accountId, "/overview"));
export const startHubspotImport = (accountId, body) => pgRequest("POST", path(accountId, "/imports"), { body });

const same = (s) => String(s || "").trim().toLowerCase();

/** "<HubSpot pipeline>:<stage>" -> our stage id: the stage of the same name, else the one in the same place. */
export function defaultStages(hubspotPipelines, stages) {
  const out = {};
  for (const p of hubspotPipelines || []) {
    (p.stages || []).forEach((s, i) => {
      const to = stages.find((x) => same(x.name) === same(s.label)) || stages[Math.min(i, stages.length - 1)];
      if (to) out[`${p.id}:${s.id}`] = to.id;
    });
  }
  return out;
}

/** The custom field type that holds a HubSpot property's values. */
export function customFieldTypeFor(property) {
  if (property.options?.length) return property.multi ? "multiselect" : "dropdown";
  if (property.type === "number") return "number";
  if (property.type === "date" || property.type === "datetime") return "date";
  return "text";
}

/** The properties the mapping step lists: the mapped ones first, then the ones matching the search, at most `max`. */
export function listedProperties(properties, mapping, query, max = 40) {
  const q = same(query);
  const hit = (p) => !q || same(p.label).includes(q) || same(p.name).includes(q);
  const mapped = properties.filter((p) => mapping[p.name] && hit(p));
  const rest = properties.filter((p) => !mapping[p.name] && hit(p));
  return { rows: [...mapped, ...rest.slice(0, Math.max(0, max - mapped.length))], more: Math.max(0, mapped.length + rest.length - Math.max(max, mapped.length)) };
}
