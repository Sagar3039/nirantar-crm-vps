/* VPS replacement for functions/src/lib/functionUrl.js: public URLs of the API's own endpoints (trigger links).
 * PUBLIC_API_URL = the API's public origin + prefix, e.g. https://srv2214325.hstgr.cloud/api (DECISIONS.md #3). */
const PATHS = { trackLink: "/v1/hooks/links" };
function directFunctionUrl(funcName, query) {
  const base = `${String(process.env.PUBLIC_API_URL || "").replace(/\/+$/, "")}${PATHS[funcName] || `/v1/hooks/${funcName}`}`;
  if (!query) return base;
  const qs = typeof query === "string" ? query : new URLSearchParams(query).toString();
  return qs ? `${base}?${qs}` : base;
}
module.exports = { directFunctionUrl };
