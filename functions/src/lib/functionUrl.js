/**
 * Direct Cloud Functions URL for a Twilio callback.
 *
 * Firebase Hosting rewrites drop the POST body when they proxy to v2
 * functions, so anything Twilio POSTs to us (recording status, whisper
 * TwiML, ...) must hit the function URL itself - see voiceWebhooks.js.
 */
// The region a function is deployed to (functionRegions.json): the TARGET's region, not the caller's.
let EAST = null;
function regionOf(funcName) {
  if (!EAST) {
    try { EAST = new Set(require("../functionRegions.json")["us-east1"] || []); } catch { EAST = new Set(); }
  }
  return EAST.has(funcName) ? "us-east1" : "us-central1";
}

function directFunctionUrl(funcName, query) {
  const region = regionOf(funcName);
  const project =
    process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || process.env.PROJECT_ID || "nirantarcrm";
  const base = `https://${region}-${project}.cloudfunctions.net/${funcName}`;
  if (!query) return base;
  const qs =
    typeof query === "string"
      ? query
      : Object.entries(query)
          .filter(([, v]) => v !== undefined && v !== null && v !== "")
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join("&");
  return qs ? `${base}?${qs}` : base;
}

module.exports = { directFunctionUrl, regionOf };
