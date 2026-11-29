// Firebase Auth "modified scrypt" password check, so the VPS auth server can accept passwords of users exported
// from Firebase Auth (auth:export) without them resetting. Reference algorithm: github.com/firebase/scrypt.
//
//   derivedKey = scrypt(password, salt || saltSeparator, N = 2^memCost, r = rounds, p = 1, dkLen = 32)
//   hash       = AES-256-CTR(key = derivedKey, iv = 16 zero bytes).encrypt(signerKey)
//   valid      = hash == user.passwordHash
//
// Inputs are base64 strings exactly as Firebase gives them: per-user `passwordHash` + `salt` from auth:export, and the
// project-wide `signerKey`, `saltSeparator`, `rounds`, `memoryCost` from Identity Toolkit config signIn.hashConfig
// (the captured copy lives outside git in C:\nirantar-migration-data\auth\<ts>\hash-config.json). Standard and
// URL-safe base64 are both accepted.
//
// After a successful check the server should immediately re-hash the password with argon2id and drop the Firebase
// hash for that user (see docs/vps/AUTH_STORAGE.md).

import { scrypt as scryptCb, createCipheriv, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);

export function b64(s) {
  if (Buffer.isBuffer(s)) return s;
  if (typeof s !== 'string') throw new TypeError('expected base64 string');
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/** Normalise a hashConfig ({ signerKey, saltSeparator, rounds, memoryCost } or memCost) into buffers/numbers. */
export function normaliseParams(p) {
  const memCost = Number(p.memoryCost ?? p.memCost ?? p.mem_cost);
  const rounds = Number(p.rounds);
  if (!p.signerKey || !Number.isInteger(memCost) || !Number.isInteger(rounds)) throw new Error('incomplete Firebase scrypt params');
  if (memCost < 1 || memCost > 20 || rounds < 1 || rounds > 16) throw new Error('Firebase scrypt params out of range');
  return { signerKey: b64(p.signerKey), saltSeparator: b64(p.saltSeparator ?? ''), rounds, memCost };
}

/** Compute the Firebase modified-scrypt hash (Buffer) for a password and a base64 user salt. */
export async function firebaseScryptHash(password, saltB64, params) {
  const { signerKey, saltSeparator, rounds, memCost } = normaliseParams(params);
  const N = 2 ** memCost;
  const salt = Buffer.concat([b64(saltB64), saltSeparator]);
  const key = await scrypt(Buffer.from(String(password), 'utf8'), salt, 32, {
    N, r: rounds, p: 1, maxmem: 256 * N * rounds + 1024 * 1024,
  });
  const cipher = createCipheriv('aes-256-ctr', key, Buffer.alloc(16, 0));
  return Buffer.concat([cipher.update(signerKey), cipher.final()]);
}

/**
 * true if `password` matches the exported Firebase user. `user` is an auth:export record ({ passwordHash, salt })
 * and `params` the project hashConfig. Never throws on a wrong password; throws only on missing/invalid params.
 */
export async function verifyFirebaseScrypt(password, user, params) {
  if (!user?.passwordHash || !user?.salt || typeof password !== 'string' || password.length === 0) return false;
  const expected = b64(user.passwordHash);
  const actual = await firebaseScryptHash(password, user.salt, params);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
