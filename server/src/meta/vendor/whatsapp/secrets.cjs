/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/whatsapp/secrets.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Secrets the WhatsApp functions bind: only the platform's token encryption key (MAILBOX_TOKEN_ENCRYPTION_KEY, the
 * Secret Manager secret that already encrypts mailbox and calendar tokens; see store.js and DEPLOY.md "WhatsApp").
 * No new secret is declared, so deploying these functions needs nothing that a current deploy doesn't already have.
 */
const { MAILBOX_SECRETS } = require("../../../apps/fb/mailbox.cjs") /* VPS: was ../../mailbox */;

const TOKEN_KEY = MAILBOX_SECRETS.find((s) => s && s.name === "MAILBOX_TOKEN_ENCRYPTION_KEY");
const SECRETS = TOKEN_KEY ? [TOKEN_KEY] : [];

module.exports = { SECRETS, TOKEN_KEY };
