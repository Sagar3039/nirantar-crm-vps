/**
 * VPS stand-in for functions/src/mailbox.js: Gmail / Outlook sending is not on the VPS yet (src/email/mailbox.js is a
 * skeleton), so no person has a synchronized mailbox here. Callers that need one report "connect a mailbox".
 */
"use strict";
module.exports = {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => null,
  sendFromMailbox: async () => { throw new Error("Sending from a connected mailbox is not available on the VPS yet."); },
};
