/**
 * VPS stand-in for functions/src/lib/tokenCrypto.js. Tokens are sealed with the VPS CREDENTIALS_KEY secret box
 * (src/lib/secretBox.js, "v1.<iv>.<tag>.<data>"), whatever key string the caller passes (Firebase passes
 * MAILBOX_TOKEN_ENCRYPTION_KEY, which does not exist here). Firebase ciphertexts ("v1:<iv>:<tag>:<data>", from the
 * export) cannot be opened on the VPS: they fail like a changed key, and the connection asks to be reconnected.
 */
"use strict";
const crypto = require("node:crypto");
const { rt } = require("./runtime.cjs");

function box() {
  const b = rt.box();
  if (!b || !b.configured) throw new Error("CREDENTIALS_KEY is not set: tokens cannot be stored or read on the VPS.");
  return b;
}

function encryptToken(plaintext) {
  if (plaintext === undefined || plaintext === null || plaintext === "") return null;
  return box().seal(String(plaintext));
}

function decryptToken(payload) {
  if (!payload) return null;
  if (/^v1:/.test(String(payload))) throw new Error("This token was saved by the Firebase version and can't be read here. Please reconnect.");
  return box().open(String(payload));
}

const randomUrlSafe = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");
const pkceChallenge = (verifier) => crypto.createHash("sha256").update(verifier).digest("base64url");

module.exports = { encryptToken, decryptToken, randomUrlSafe, pkceChallenge };
