import { randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** A 20-character id like Firestore's auto ids, so new rows look like migrated ones. */
export function newId(length = 20) {
  let out = "";
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < 248) out += ALPHABET[b % 62]; // 248 = 4 * 62: no modulo bias
      if (out.length === length) break;
    }
  }
  return out;
}

export const isId = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
