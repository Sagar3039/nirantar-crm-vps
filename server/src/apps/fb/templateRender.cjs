/**
 * VPS stand-in for functions/src/lib/templateRender.js as the WhatsApp sends use it: renderTemplate (vendored, the same
 * merge tags) and loadMergeContext({ subAccountId, contact, fallbackUser, texts }) built from PostgreSQL like the
 * workflow engine's mergeContextFor (contact, user, location, custom values, custom fields, trigger links: src/lib/mergeData.js).
 */
"use strict";
const render = require("../../workflows/vendor/templateRender.cjs");
const { rt } = require("./runtime.cjs");

async function loadMergeContext({ subAccountId, contact = {}, fallbackUser = null, texts } = {}) {
  const sub = rt.impl.subAccountDoc ? await rt.impl.subAccountDoc(String(subAccountId || "")).catch(() => null) : null;
  const empty = { customValues: {}, customFieldKeys: null, triggerLinks: null };
  const acc = rt.pool && subAccountId
    ? await import("../../lib/mergeData.js").then((m) => m.loadAccountMergeData(rt.pool, String(subAccountId), texts)).catch(() => empty)
    : empty;
  return {
    contact: contact || {},
    user: fallbackUser || {},
    location: sub ? { id: subAccountId, ...sub } : { id: subAccountId },
    customValues: acc.customValues,
    customFieldKeys: acc.customFieldKeys,
    triggerLinks: acc.triggerLinks,
    extra: {},
    opportunity: {},
    trigger: {},
  };
}

module.exports = { ...render, loadMergeContext };
