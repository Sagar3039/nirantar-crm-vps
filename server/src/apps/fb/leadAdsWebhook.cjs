/**
 * VPS stand-in for functions/src/leadAds/webhook.js processLeadgen(payload, cfg, { stopAt }): the shared Meta webhook
 * hands Page `leadgen` changes to the VPS lead-ads ingestion (src/leadAds/process.js ingestLeadgen). Never throws.
 */
"use strict";
const { rt } = require("./runtime.cjs");

async function processLeadgen(payload, cfg, { stopAt = Date.now() + 15000 } = {}) {
  try {
    if (!rt.impl.processLeadgen) return {};
    return (await rt.impl.processLeadgen(payload, cfg, { stopAt })) || {};
  } catch (err) {
    console.error("[metaWebhook] leadgen failed:", String(err?.message || err).slice(0, 200));
    return { lead_error: 1 };
  }
}

module.exports = { processLeadgen };
