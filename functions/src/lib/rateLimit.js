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

module.exports = { enforceRateLimit };
