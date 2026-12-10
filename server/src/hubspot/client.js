/**
 * HubSpot CRM v3 with a private app access token ("Import from HubSpot"). The host is fixed: no caller, setting or
 * HubSpot answer can send the token anywhere else (redirects are refused, only the paging cursor is read from an
 * answer). Errors carry our own words and a status, never the token or HubSpot's answer.
 *
 *   const hs = createHubspot({ token, fetchImpl });
 *   await hs.list("contacts", { after, properties, associations })  -> { results, after }
 */
export const HUBSPOT_HOST = "https://api.hubapi.com";
const TIMEOUT_MS = 30000;
const PAGE = 100;

/** kind: token (not accepted) | scope (missing permission) | rate (429) | unavailable (5xx, network) | request */
export class HubspotError extends Error {
  constructor(kind, { status = 0, retryAfterMs = null, daily = false } = {}) {
    super(`HubSpot request failed (${kind}${status ? ` ${status}` : ""})`);
    this.name = "HubspotError";
    Object.assign(this, { kind, status, retryAfterMs, daily });
  }
}

export const isToken = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{20,200}$/.test(v);

function kindOf(status) {
  if (status === 401) return "token";
  if (status === 403) return "scope";
  if (status === 429) return "rate";
  return status >= 500 || status === 408 ? "unavailable" : "request";
}

export function createHubspot({ token, fetchImpl = fetch }) {
  async function request(method, path, { query = {}, body } = {}) {
    const url = new URL(path, HUBSPOT_HOST);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    if (url.origin !== HUBSPOT_HOST) throw new HubspotError("request");
    let res;
    let data = null;
    try {
      res = await fetchImpl(url.href, {
        method, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      data = await res.json().catch(() => null);
    } catch {
      throw new HubspotError("unavailable");
    }
    if (!res.ok) {
      const after = Number(res.headers.get("retry-after"));
      throw new HubspotError(kindOf(res.status), { status: res.status, retryAfterMs: after > 0 ? after * 1000 : null, daily: data?.policyName === "DAILY" });
    }
    if (!data || typeof data !== "object") throw new HubspotError("unavailable", { status: res.status });
    return data;
  }

  return {
    /** The HubSpot account the token belongs to ("Hub ID"). */
    async portalId() {
      const id = String((await request("GET", "/account-info/v3/details")).portalId ?? "");
      if (!/^\d{1,20}$/.test(id)) throw new HubspotError("unavailable");
      return id;
    },
    async list(object, { after = null, limit = PAGE, properties = [], associations = [] } = {}) {
      const r = await request("GET", `/crm/v3/objects/${object}`, { query: { limit, after, properties: properties.join(","), associations: associations.join(","), archived: "false" } });
      const next = r.paging?.next?.after;
      return { results: Array.isArray(r.results) ? r.results : [], after: next === undefined || next === null ? null : String(next).slice(0, 200) };
    },
    /** How many there are (the search API's total; its 10,000 cap is on the results, which are not read here). */
    async count(object) {
      return Number((await request("POST", `/crm/v3/objects/${object}/search`, { body: { limit: 1, filterGroups: [] } })).total) || 0;
    },
    async properties(object) {
      return ((await request("GET", `/crm/v3/properties/${object}`)).results || []).filter((p) => p && typeof p.name === "string");
    },
    async pipelines() {
      return (await request("GET", "/crm/v3/pipelines/deals")).results || [];
    },
  };
}
