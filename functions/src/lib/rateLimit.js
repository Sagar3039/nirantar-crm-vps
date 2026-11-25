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

module.exports = { enforceRateLimit, enforceDailyLimit };
