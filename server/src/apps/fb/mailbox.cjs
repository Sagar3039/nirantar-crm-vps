/**
 * VPS stand-in for functions/src/mailbox.js: Gmail / Outlook sending is not on the VPS yet (src/email/mailbox.js is a
 * skeleton), so no person has a synchronized mailbox here. Callers that need one report "connect a mailbox".
 */
"use strict";
module.exports = {
  MAILBOX_SECRETS: [],
  // Token key of the vendored WhatsApp / social code: tokens are sealed with CREDENTIALS_KEY instead (./tokenCrypto.cjs
  // ignores the key string); "" when CREDENTIALS_KEY is not set, so those features say "not set up".
  encKey: () => (require("./runtime.cjs").rt.box()?.configured ? "vps-credentials-key-in-use" : ""),
  resolveSendingMailbox: async () => null,
  sendFromMailbox: async () => { throw new Error("Sending from a connected mailbox is not available on the VPS yet."); },
};
