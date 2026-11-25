const crypto = require("node:crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const { db } = require("./admin");

/**
 * Lightweight per-account, per-minute rate limit backed by a single
 * Firestore counter doc. Not a distributed rate limiter, but enough to
 * stop a runaway loop or misbehaving integration from burning through a
 * Twilio/SendGrid account in seconds - the actual providers rate-limit
 * far more aggressively than this catches, but their errors are cryptic;
 * this fails fast with a clear message instead.
 */
async function enforceRateLimit(bucket, accountId, limitPerMinute, cost = 1) {
  const minuteKey = Math.floor(Date.now() / 60000);
  const docId = `${bucket}_${accountId}_${minuteKey}`;
  const ref = db.collection("RateLimits").doc(docId);

  const count = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists ? snap.data().count || 0 : 0;
    const next = current + cost;
    tx.set(
      ref,
      { count: next, bucket, sub_account_id: accountId, updated_at: new Date().toISOString() },
      { merge: true }
    );
    return next;
  });

  if (count > limitPerMinute) {
    throw new HttpsError(
      "resource-exhausted",
      `Too many ${bucket} requests for this account (${limitPerMinute}/min limit). Please slow down and try again shortly.`
    );
  }
}

/**
 * The same counter over a UTC day: "at most `limitPerDay` of these per person". Nothing is counted when it is refused,
 * so trying again does not push the limit further away. `message` is what the person reads.
 */
async function enforceDailyLimit(bucket, key, limitPerDay, { cost = 1, message = null } = {}) {
  const day = new Date().toISOString().slice(0, 10);
  const ref = db.collection("RateLimits").doc(`${bucket}_${key}_${day}`);
  const ok = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const next = (snap.exists ? snap.data().count || 0 : 0) + cost;
    if (next > limitPerDay) return false;
    tx.set(ref, { count: next, bucket, day, updated_at: new Date().toISOString() }, { merge: true });
    return true;
  });
  if (!ok) throw new HttpsError("resource-exhausted", message || `The daily limit of ${limitPerDay} is reached. Try again tomorrow.`);
}

/** A stable key for an address: the address itself is never written in a document id or field. */
const hashKey = (value) => crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 32);

/**
 * Limits for something a stranger can make us send (a sign-in code, a reset link): a pause between two sends to the
 * same phone number or address, so many per window to it, and so many per window from one network. Checked and counted
 * in one transaction; a refused request is not counted.
 *   bucket, key      what is sent, to whom (key: already safe for a document id, e.g. hashKey(address))
 *   ip, ipBucket     the caller's network ("" = not checked)
 *   what, target     for the message: "code", "email address"
 */
async function enforceSendLimits({ bucket, key, cooldownMs = 0, max, windowMs, ip = "", ipBucket = "ip", ipMax = 15, what = "code", target = "email address" }) {
  const now = Date.now();
  const refs = [db.collection("RateLimits").doc(`${bucket}_${key}`)];
  if (ip) refs.push(db.collection("RateLimits").doc(`${ipBucket}_${String(ip).replace(/[^a-zA-Z0-9]/g, "_")}`));
  await db.runTransaction(async (tx) => {
    const snaps = await Promise.all(refs.map((r) => tx.get(r)));
    const [mine, network] = snaps.map((s) => ((s.exists && s.data().history) || []).filter((ts) => now - ts < windowMs));
    const since = now - (snaps[0].exists ? snaps[0].data().last_sent || 0 : 0);
    if (since < cooldownMs) {
      throw new HttpsError("resource-exhausted", `Please wait ${Math.ceil((cooldownMs - since) / 1000)}s before asking for another ${what}.`);
    }
    if (mine.length >= max) {
      throw new HttpsError("resource-exhausted", `Too many requests for this ${target}. Please try again in ${Math.ceil(windowMs / 60000)} minutes.`);
    }
    if (network && network.length >= ipMax) {
      throw new HttpsError("resource-exhausted", "Too many requests from this network. Please try again later.");
    }
    const updated_at = new Date(now).toISOString();
    tx.set(refs[0], { last_sent: now, history: [...mine, now], updated_at });
    if (network) tx.set(refs[1], { history: [...network, now], updated_at });
  });
}

module.exports = { enforceRateLimit, enforceDailyLimit, enforceSendLimits, hashKey };
