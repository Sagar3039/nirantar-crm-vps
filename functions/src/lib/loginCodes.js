/**
 * One-time codes we make ourselves: signing in by email (LoginCode/{hash of "login_code|address"}), resetting a
 * password by email (or by text inside the emulators) and texted codes inside the emulators (lib/devOutbox).
 * One document per purpose and subject holds one code at a time: a salted scrypt hash (never the code, never the
 * address), 10 minutes, one use. Wrong tries are counted in the same transaction that compares, and carry over to
 * the next code: 5 within 15 minutes lock that purpose and subject for 15 minutes.
 * Server-only (firestore.rules); a TTL policy on expires_at clears what nobody used.
 */
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { db } = require("./admin");
const { hashKey } = require("./rateLimit");

const COLLECTION = "LoginCode";
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_TRIES = 5;
const LOCK_MS = 15 * 60 * 1000;

const scrypt = promisify(crypto.scrypt);
/** key: "<purpose>|<subject>", e.g. "login_code|pat@corp.com" or "pw_reset|<uid>|email". Only its hash is the id. */
const refForKey = (key) => db.collection(COLLECTION).doc(hashKey(key));
const codeRef = (email) => refForKey(`login_code|${email}`);
const hashCode = async (code, salt) => (await scrypt(code, salt, 32)).toString("hex");
const sameHash = (a, b) => {
  const x = Buffer.from(String(a), "hex");
  const y = Buffer.from(String(b), "hex");
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};
const recentFails = (data, now) => ((data && data.fails) || []).filter((ts) => now - ts < LOCK_MS);
const minutesLeft = (until, now) => Math.max(1, Math.ceil((until - now) / 60000));

/** A new code for `key`, replacing the one before. { code } or { lockedMinutes } while the key is locked. */
async function issueCode(key, now = Date.now()) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = await hashCode(code, salt);
  const ref = refForKey(key);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prev = snap.exists ? snap.data() : null;
    if ((prev?.locked_until || 0) > now) return { lockedMinutes: minutesLeft(prev.locked_until, now) };
    tx.set(ref, { salt, hash, expires_ms: now + CODE_TTL_MS, expires_at: new Date(now + CODE_TTL_MS + LOCK_MS), fails: recentFails(prev, now), locked_until: 0 });
    return { code };
  });
}

/**
 * Tries a code for `key`: { ok: true } (the code is gone then), { ok: false } (wrong, expired, used or never asked
 * for) or { ok: false, lockedMinutes }.
 */
async function redeemCode(key, code, now = Date.now()) {
  const ref = refForKey(key);
  const before = await ref.get();
  const salt = (before.exists && before.data().salt) || "";
  const guess = await hashCode(String(code), salt || "none"); // also without a code: the answer takes as long either way
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : null;
    if (!data) return { ok: false };
    if ((data.locked_until || 0) > now) return { ok: false, lockedMinutes: minutesLeft(data.locked_until, now) };
    if (data.hash && data.salt === salt && data.expires_ms > now && sameHash(guess, data.hash)) {
      tx.delete(ref);
      return { ok: true };
    }
    const fails = [...recentFails(data, now), now];
    const locked = fails.length >= MAX_TRIES;
    const lockedUntil = locked ? now + LOCK_MS : 0;
    tx.set(ref, {
      ...data, fails, locked_until: lockedUntil, expires_at: new Date(Math.max(data.expires_ms, now) + LOCK_MS),
      ...(locked ? { hash: "", salt: "" } : {}), // a locked key needs a new code afterwards
    });
    return locked ? { ok: false, lockedMinutes: minutesLeft(lockedUntil, now) } : { ok: false };
  });
}

/** Email sign-in codes. */
const issueLoginCode = (email, now = Date.now()) => issueCode(`login_code|${email}`, now);
const redeemLoginCode = (email, code, now = Date.now()) => redeemCode(`login_code|${email}`, code, now);

module.exports = { issueLoginCode, redeemLoginCode, issueCode, redeemCode, codeRef, refForKey, COLLECTION, CODE_TTL_MS, MAX_TRIES, LOCK_MS };
