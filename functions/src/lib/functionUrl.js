/**
 * Direct Cloud Functions URL for a Twilio callback.
 *
 * Firebase Hosting rewrites drop the POST body when they proxy to v2
 * functions, so anything Twilio POSTs to us (recording status, whisper
 * TwiML, ...) must hit the function URL itself - see voiceWebhooks.js.
 */
// The region a function is deployed to (functionRegions.json): the TARGET's region, not the caller's.
let REGION_OF = null;
function regionOf(funcName) {
  if (!REGION_OF) {
    REGION_OF = new Map();
    try {
      for (const [region, names] of Object.entries(require("../functionRegions.json"))) {
        if (!region.startsWith("_") && Array.isArray(names)) for (const n of names) REGION_OF.set(n, region);
      }
    } catch { /* default region only */ }
  }
  return REGION_OF.get(funcName) || "us-central1";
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
