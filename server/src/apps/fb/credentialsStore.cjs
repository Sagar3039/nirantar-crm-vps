/** VPS stand-in for functions/src/lib/credentialsStore.js getTwilioCredDoc: the sub-account's Twilio settings without secrets. */
"use strict";
const { rt } = require("./runtime.cjs");

async function getTwilioCredDoc(accountId) {
  if (!rt.impl.twilioCred) return null;
  return rt.impl.twilioCred(String(accountId || ""));
}

module.exports = { getTwilioCredDoc };
