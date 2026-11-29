/**
 * VPS stand-in for the parts of functions/src/smsWebhooks.js the WhatsApp webhook uses: STOP / START keywords (the
 * VPS rules of src/conversations/model.js, applied by src/meta/index.js) and the bulk-message counters (bulk SMS /
 * WhatsApp sending is still on Firebase, so there is no VPS bulk recipient to update: no-ops).
 */
"use strict";
const { rt } = require("./runtime.cjs");

async function resolveOptKeyword(text, loadSub) {
  if (!rt.impl.optKeyword) return null;
  return rt.impl.optKeyword.resolve(text, loadSub);
}

async function handleOptKeyword(args) {
  if (!rt.impl.optKeyword) return null;
  return rt.impl.optKeyword.handle(args);
}

const recordBulkDelivery = async () => null;
const recordBulkReply = async () => null;

module.exports = { resolveOptKeyword, handleOptKeyword, recordBulkDelivery, recordBulkReply };
