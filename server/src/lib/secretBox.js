/**
 * Secrets at rest (Twilio auth tokens, API key secrets): AES-256-GCM with a key that lives only in the server's
 * environment (CREDENTIALS_KEY in /etc/nirantar/api.env: 32 random bytes, base64 or hex). Never in git, never in the
 * database. Ciphertext format: "v1.<iv>.<tag>.<data>" (base64url), so a future scheme can sit next to it.
 *
 *   const box = createSecretBox(process.env.CREDENTIALS_KEY, { oldKeys: [process.env.CREDENTIALS_KEY_OLD] })
 *   box.seal("secret") -> "v1...."      box.open("v1....") -> "secret"   (oldKeys: decrypt during a key rotation)
 *
 * Rotation: put the new key in CREDENTIALS_KEY and the previous one in CREDENTIALS_KEY_OLD, run
 * `node src/conversations/rotateCredentials.js` (re-seals every row), then drop CREDENTIALS_KEY_OLD.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";

export function parseKey(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const buf = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, "hex") : Buffer.from(s, "base64");
  if (buf.length !== 32) throw new Error("CREDENTIALS_KEY must be 32 bytes (64 hex characters or base64).");
  return buf;
}

export function createSecretBox(rawKey, { oldKeys = [] } = {}) {
  const key = parseKey(rawKey);
  const all = [key, ...oldKeys.map(parseKey)].filter(Boolean);
  return {
    configured: Boolean(key),
    seal(plain) {
      if (plain === null || plain === undefined || plain === "") return null;
      if (!key) throw new Error("CREDENTIALS_KEY is not set: secrets cannot be stored.");
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
      return [VERSION, iv.toString("base64url"), c.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
    },
    open(sealed) {
      if (!sealed) return null;
      const [v, iv, tag, data] = String(sealed).split(".");
      if (v !== VERSION || !iv || !tag || data === undefined) throw new Error("Unknown secret format.");
      let lastErr = null;
      for (const k of all) {
        try {
          const d = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64url"));
          d.setAuthTag(Buffer.from(tag, "base64url"));
          return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
        } catch (err) {
          lastErr = err;
        }
      }
      throw new Error(`A stored secret could not be decrypted (wrong CREDENTIALS_KEY?): ${lastErr?.message || "no key"}`);
    },
    /** True when `sealed` was made with the current key (rotation check). */
    isCurrent(sealed) {
      if (!sealed || !key) return false;
      const [, iv, tag, data] = String(sealed).split(".");
      try {
        const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
        d.setAuthTag(Buffer.from(tag, "base64url"));
        Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]);
        return true;
      } catch {
        return false;
      }
    },
  };
}
