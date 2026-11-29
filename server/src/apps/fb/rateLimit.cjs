/** VPS stand-in for functions/src/lib/rateLimit.js: the API's rate_limits table (src/lib/rateLimit.js hit()). */
"use strict";
const { HttpsError } = require("./https.cjs");
const { need } = require("./runtime.cjs");

async function enforceRateLimit(bucket, key, perMinute) {
  const r = await need("rateLimit")(String(bucket), String(key || "-"), Number(perMinute) || 60);
  if (!r?.ok) throw new HttpsError("resource-exhausted", "Too many requests. Please wait a minute and try again.");
}

module.exports = { enforceRateLimit };
