/**
 * Which SNS topics may report AWS SES events to us, and whose emails each one may touch.
 *
 * Anybody with an AWS account can create a topic, point it at our endpoint and publish correctly signed messages, so a
 * signature is not enough. A topic is accepted only when it is
 *   - the platform's: `ses.events_topic_arn` of the platform's EmailSettings record (sub_account_id "agency_default",
 *     no agency_id). While that field is empty, the topic this platform has always used (PLATFORM_TOPIC, in the AWS
 *     account of the platform's saved role or keys when there are any) is accepted once and its ARN recorded there;
 *   - a customer's: `ses.events_topic_arn` of the EmailSettings record of a sub-account (or an agency) that sends with
 *     its own AWS keys. Its events may only touch that sub-account's (that agency's sub-accounts') emails.
 */
const { db } = require("../lib/admin");
const { parseTopicArn } = require("./snsVerify");

const SETTINGS = "EmailSettings";
const PLATFORM_KEY = "agency_default";
const PLATFORM_TOPIC = Object.freeze({ name: "nirantar-ses-events", region: "ap-southeast-2" });
const CACHE_MS = 60 * 1000;
const REFRESH_MS = 5 * 1000; // an unknown topic re-reads the list at most this often
const TOUCH_MS = 60 * 1000;

let cache = null;
let touchedAt = 0;
const reset = () => { cache = null; touchedAt = 0; };

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** The AWS account an access key id belongs to (it is encoded in it), or null for the old key format. */
function awsAccountOfKey(accessKeyId) {
  const m = /^(?:AKIA|ASIA)([Q-Z2-7][A-Z2-7]{15})$/.exec(String(accessKeyId || "").trim());
  if (!m) return null;
  let bits = 0n;
  for (const c of m[1].slice(0, 10)) bits = (bits << 5n) | BigInt(BASE32.indexOf(c));
  return String(((bits >> 2n) & 0x7fffffffff80n) >> 7n).padStart(12, "0");
}

/** The AWS account the platform signs in to: the one in its IAM role, else the one its access key carries. */
function awsAccountOf(ses) {
  const role = /^arn:aws[a-z-]*:iam::([0-9]{12}):role\//.exec(String(ses?.role_arn || ""));
  return role && (ses.auth_mode === "role" || !ses.access_key_id) ? role[1] : awsAccountOfKey(ses?.access_key_id);
}

async function load() {
  const [platformDocs, topicDocs] = await Promise.all([
    db.collection(SETTINGS).where("sub_account_id", "==", PLATFORM_KEY).limit(5).get(),
    db.collection(SETTINGS).where("ses.events_topic_arn", ">", "").limit(1000).get(),
  ]);
  const doc = platformDocs.docs.find((d) => !d.data().agency_id);
  const ses = doc?.data().ses || {};
  const platform = doc ? { id: doc.id, arn: String(ses.events_topic_arn || ""), accountId: awsAccountOf(ses) } : null;
  const customers = new Map();
  for (const d of topicDocs.docs) {
    const s = d.data();
    const key = String(s.sub_account_id || "");
    if (!key || key === PLATFORM_KEY || !s.ses?.access_key_id) continue; // only who sends with keys of its own
    const arn = String(s.ses.events_topic_arn);
    const entry = customers.get(arn) || { subAccounts: new Set(), agencies: new Set() };
    if (key.startsWith(`${PLATFORM_KEY}:`)) entry.agencies.add(key.slice(PLATFORM_KEY.length + 1));
    else entry.subAccounts.add(key);
    customers.set(arn, entry);
  }
  return { platform, customers, at: Date.now() };
}

async function list({ fresh = false } = {}) {
  const age = cache ? Date.now() - cache.at : Infinity;
  if (age > CACHE_MS || (fresh && age > REFRESH_MS)) cache = await load();
  return cache;
}

function match(topics, topic) {
  const { platform, customers } = topics;
  if (platform?.arn && platform.arn === topic.arn) return { kind: "platform", platform };
  if (customers.has(topic.arn)) return { kind: "customer", ...customers.get(topic.arn) };
  const usual = topic.name === PLATFORM_TOPIC.name && topic.region === PLATFORM_TOPIC.region;
  if (platform && !platform.arn && usual && (!platform.accountId || platform.accountId === topic.accountId)) return { kind: "first", platform };
  return null;
}

/** Who a topic belongs to: { kind: "platform" | "customer" | "first", ... }, or null for a topic we do not listen to. */
async function ownerOfTopic(arn) {
  const topic = parseTopicArn(arn);
  if (!topic) return null;
  return match(await list(), topic) || match(await list({ fresh: true }), topic);
}

/** Records the first topic of the platform (its signature was checked). False when another one got there before. */
async function claimPlatformTopic(arn, platform) {
  const ref = db.collection(SETTINGS).doc(platform.id);
  const won = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().agency_id) return false;
    const current = String(snap.data().ses?.events_topic_arn || "");
    if (current) return current === arn;
    tx.update(ref, { "ses.events_topic_arn": arn, "ses.events_topic_recorded_at": new Date().toISOString() });
    return true;
  });
  cache = null;
  return won;
}

/** May events of this topic touch that sub-account's records? */
async function ownerAllows(owner, subAccountId) {
  if (owner.kind === "platform" || owner.kind === "first") return true;
  if (!subAccountId) return false;
  if (owner.subAccounts.has(subAccountId)) return true;
  if (!owner.agencies.size) return false;
  const snap = await db.collection("SubAccount").doc(subAccountId).get();
  return snap.exists && owner.agencies.has(snap.data().agency_id);
}

/** "Last event received" of the platform's email service, written at most once a minute. Never throws. */
async function touchPlatform(owner, now = Date.now()) {
  if (owner.kind === "customer" || now - touchedAt < TOUCH_MS) return;
  touchedAt = now;
  const ref = db.collection(SETTINGS).doc(owner.platform.id);
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const last = snap.exists ? Date.parse(snap.data().ses?.last_event_at || "") : NaN;
      if (!snap.exists || now - last < TOUCH_MS) return;
      tx.update(ref, { "ses.last_event_at": new Date(now).toISOString() });
    });
  } catch (err) {
    console.warn("[sesEvents] last event time not saved:", err?.message);
  }
}

module.exports = { ownerOfTopic, claimPlatformTopic, ownerAllows, touchPlatform, awsAccountOfKey, reset, PLATFORM_TOPIC };
