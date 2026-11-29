/**
 * VPS stand-in for the parts of functions/src/smsWebhooks.js the WhatsApp webhook uses: STOP / START keywords (the
 * VPS rules of src/conversations/model.js, applied by src/meta/index.js) and the bulk-message counters
 * (src/conversations/bulkStats.js: delivered / undelivered once per recipient, replied within 7 days).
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

const stats = () => import("../../conversations/bulkStats.js");
const recordBulkDelivery = async (activity, status, code = null) => (rt.pool ? (await stats()).recordBulkDelivery(rt.pool, activity, status, code) : null);
const recordBulkReply = async ({ accountId, contactId, channel, now } = {}) => (rt.pool ? (await stats()).recordBulkReply(rt.pool, { accountId, contactId, channel, now: now instanceof Date ? now.getTime() : Number(now) || Date.now() }) : null);

module.exports = { resolveOptKeyword, handleOptKeyword, recordBulkDelivery, recordBulkReply };
