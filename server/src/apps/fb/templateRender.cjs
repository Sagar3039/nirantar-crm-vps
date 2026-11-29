/**
 * VPS stand-in for functions/src/lib/templateRender.js as the WhatsApp sends use it: renderTemplate (vendored, the same
 * merge tags) and loadMergeContext({ subAccountId, contact, fallbackUser, texts }) built from PostgreSQL like the
 * workflow engine's mergeContextFor (contact, user, location; custom values / custom fields are not on the VPS yet).
 */
"use strict";
const render = require("../../workflows/vendor/templateRender.cjs");
const { rt } = require("./runtime.cjs");

async function loadMergeContext({ subAccountId, contact = {}, fallbackUser = null } = {}) {
  const sub = rt.impl.subAccountDoc ? await rt.impl.subAccountDoc(String(subAccountId || "")).catch(() => null) : null;
  return {
    contact: contact || {},
    user: fallbackUser || {},
    location: sub ? { id: subAccountId, ...sub } : { id: subAccountId },
    customValues: {},
    customFieldKeys: null,
    triggerLinks: null,
    extra: {},
    opportunity: {},
    trigger: {},
  };
}

module.exports = { ...render, loadMergeContext };
