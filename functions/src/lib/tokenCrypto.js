const crypto = require("crypto");

/**
 * AES-256-GCM encryption for OAuth tokens at rest.
 *
 * OAuth refresh tokens are long-lived bearer credentials for a user's real
 * mailbox, so they are never stored in plaintext - even inside the
 * deny-all OAuthConnections collection. The key comes from the
 * MAILBOX_TOKEN_ENCRYPTION_KEY Cloud Functions secret (any high-entropy
 * string; it is stretched to 32 bytes with SHA-256).
 *
 * Format: "v1:<iv b64>:<auth tag b64>:<ciphertext b64>"
 */
const VERSION = "v1";

function deriveKey(secret) {
  if (!secret || typeof secret !== "string" || secret.length < 16) {
    throw new Error(
      "MAILBOX_TOKEN_ENCRYPTION_KEY is not configured (or is shorter than 16 characters). " +
        "Set it with: firebase functions:secrets:set MAILBOX_TOKEN_ENCRYPTION_KEY"
    );
  }
  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

function encryptToken(plaintext, secret) {
  if (plaintext === undefined || plaintext === null || plaintext === "") return null;
  const key = deriveKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), enc.toString("base64")].join(":");
}

function decryptToken(payload, secret) {
  if (!payload) return null;
  const parts = String(payload).split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error("Stored mailbox token has an unknown format. Please reconnect the mailbox.");
  }
  const key = deriveKey(secret);
  const [, ivB64, tagB64, dataB64] = parts;
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]);
  return dec.toString("utf8");
}

/** URL-safe random string (OAuth state / PKCE verifier). */
function randomUrlSafe(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

/** PKCE S256 code challenge for a verifier. */
function pkceChallenge(verifier) {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

module.exports = { encryptToken, decryptToken, randomUrlSafe, pkceChallenge };
