/**
 * Deliverability guard for email sent in volume through the PLATFORM's account (campaigns, bulk email, workflow
 * emails, review requests). One workspace with a bad list must not get the account everyone shares suspended, so
 * when its recent sends bounce or are reported as spam too often its campaigns and bulk email stop, its admins and
 * its agency are told, and one-to-one and transactional email go on.
 *
 * EmailDailyStats/<subAccountId>_<YYYY-MM-DD>   one small doc per workspace per day
 *   sent            accepted by the email service (counted once per chunk by the sending loop)
 *   hard_bounces, complaints   first permanent bounce / spam report of an email (growth/emailEvents.js)
 *   guard_notified_at          the workspace was told on this day
 *   expires_at      Firestore TTL
 * The rates are over the last WINDOW_DAYS days, so a block lifts by itself as the bad sends drop out.
 */
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");

const COLLECTION = "EmailDailyStats";
const WINDOW_DAYS = 7;
const MIN_SENDS = 200;
const MAX_HARD_BOUNCE_RATE = 0.08;
const MAX_COMPLAINT_RATE = 0.003;
const DAY_MS = 86400000;
const KEEP_MS = 60 * DAY_MS;

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const refOf = (subAccountId, day) => db.collection(COLLECTION).doc(`${subAccountId}_${day}`);
const baseOf = (subAccountId, now) => ({ sub_account_id: subAccountId, day: dayOf(now), updated_at: new Date(now).toISOString(), expires_at: new Date(now + KEEP_MS) });
const num = (v) => Number(v) || 0;
const percent = (rate, digits) => `${(rate * 100).toFixed(digits)}%`;

/** Adds to today's counters: { sent, hard_bounces, complaints }. Never throws: counting must not break a send. */
async function count(subAccountId, inc, { now = Date.now() } = {}) {
  const entries = Object.entries(inc || {}).filter(([, v]) => v);
  if (!subAccountId || !entries.length) return;
  try {
    await refOf(subAccountId, dayOf(now)).set(
      { ...baseOf(subAccountId, now), ...Object.fromEntries(entries.map(([k, v]) => [k, FieldValue.increment(v)])) },
      { merge: true }
    );
  } catch (err) {
    console.warn(`[emailGuard] counters of ${subAccountId} not updated:`, err?.message);
  }
}

/** What the counters say (pure): { blocked, reason, sent, bounceRate, complaintRate }. */
function verdict({ sent, hardBounces, complaints }) {
  const bounceRate = sent > 0 ? hardBounces / sent : 0;
  const complaintRate = sent > 0 ? complaints / sent : 0;
  const base = { blocked: false, reason: "", sent, bounceRate, complaintRate };
  if (sent < MIN_SENDS) return base;
  const tail = "One-to-one email keeps working. Clean the list, and sending opens again as these emails get older than 7 days.";
  if (complaintRate > MAX_COMPLAINT_RATE) {
    return { ...base, blocked: true, reason: `Bulk email is stopped for this workspace: ${percent(complaintRate, 2)} of its last ${sent.toLocaleString("en-US")} emails were reported as spam (the limit is ${percent(MAX_COMPLAINT_RATE, 1)}). ${tail}` };
  }
  if (bounceRate > MAX_HARD_BOUNCE_RATE) {
    return { ...base, blocked: true, reason: `Bulk email is stopped for this workspace: ${percent(bounceRate, 1)} of its last ${sent.toLocaleString("en-US")} emails went to addresses that don't exist (the limit is ${percent(MAX_HARD_BOUNCE_RATE, 0)}). ${tail}` };
  }
  return base;
}

async function health(subAccountId, { now = Date.now() } = {}) {
  const days = Array.from({ length: WINDOW_DAYS }, (_, i) => dayOf(now - i * DAY_MS));
  const docs = (await Promise.all(days.map((d) => refOf(subAccountId, d).get()))).map((s) => (s.exists ? s.data() : {}));
  const total = (field) => docs.reduce((n, d) => n + num(d[field]), 0);
  return {
    ...verdict({ sent: total("sent"), hardBounces: total("hard_bounces"), complaints: total("complaints") }),
    notified: docs.some((d) => d.guard_notified_at),
  };
}

/** Tells the workspace's admins and its agency, once per block. */
async function announce(subAccountId, reason, now) {
  const ref = refOf(subAccountId, dayOf(now));
  const first = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && snap.data().guard_notified_at) return false;
    tx.set(ref, { ...baseOf(subAccountId, now), guard_notified_at: new Date(now).toISOString() }, { merge: true });
    return true;
  });
  if (!first) return;
  require("firebase-functions/logger").warn(`[emailGuard] ${subAccountId}: ${reason}`);
  const notify = require("../lib/notify");
  const snap = await db.collection("SubAccount").doc(subAccountId).get();
  const sub = snap.exists ? snap.data() : null;
  const people = [...(await notify.subAccountAdmins(subAccountId, sub)), ...(await notify.agencyOwners(sub?.agency_id))];
  await notify.notifyMany(people, {
    type: "email_paused", title: `Bulk email is stopped${sub?.name ? ` for ${sub.name}` : ""}`, body: reason,
    link: `/account/${subAccountId}/marketing`, sub_account_id: subAccountId, sub_account_name: sub?.name || "", agency_id: sub?.agency_id || null,
  }, `email_paused_${subAccountId}_${dayOf(now)}`);
}

/**
 * May this workspace send in volume right now? Returns null, or the reason it may not. Only the platform's account
 * is guarded: a workspace on its own AWS SES / SendGrid account answers to that provider.
 */
async function volumeBlock(subAccountId, account, { now = Date.now() } = {}) {
  if (!subAccountId || account !== "platform") return null;
  let h;
  try {
    h = await health(subAccountId, { now });
  } catch (err) {
    console.warn(`[emailGuard] counters of ${subAccountId} not read:`, err?.message);
    return null;
  }
  if (!h.blocked) return null;
  if (!h.notified) await announce(subAccountId, h.reason, now).catch((err) => console.warn(`[emailGuard] ${subAccountId} not notified:`, err?.message));
  return h.reason;
}

module.exports = { count, verdict, health, volumeBlock, COLLECTION, WINDOW_DAYS, MIN_SENDS, MAX_HARD_BOUNCE_RATE, MAX_COMPLAINT_RATE };
