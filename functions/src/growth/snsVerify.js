/**
 * Amazon SNS messages: is this one really from SNS, and how is a subscription confirmed.
 *
 * A valid signature only proves that SOME AWS account published the message: whether the topic is one we listen to is
 * decided in sesTopics.js. Nothing here follows a redirect or opens an address taken as-is from the message: the
 * certificate must be on sns.<the topic's region>.amazonaws.com under SNS's own file name, and the confirmation
 * address is built from the topic and token.
 */
const crypto = require("node:crypto");
const https = require("node:https");

const CERT_TTL_MS = 60 * 60 * 1000;
const MAX_CERTS = 50;
const MAX_BODY = 64 * 1024;
const certCache = new Map();

const REGION = "[a-z]{2,5}(?:-[a-z]{2,12}){1,2}-[0-9]{1,2}";
const TOPIC_ARN = new RegExp(`^arn:aws(?:-cn|-us-gov)?:sns:(${REGION}):([0-9]{12}):([A-Za-z0-9_-]{1,256})$`);
const SNS_HOST = new RegExp(`^sns\\.(${REGION})\\.amazonaws\\.com(\\.cn)?$`);
const CERT_PATH = /^\/SimpleNotificationService-[A-Za-z0-9]{1,128}\.pem$/;

/** { arn, region, accountId, name } of a standard SNS topic ARN, or null. */
function parseTopicArn(arn) {
  const m = TOPIC_ARN.exec(String(arn || ""));
  return m ? { arn: m[0], region: m[1], accountId: m[2], name: m[3] } : null;
}

/** An https address on SNS itself (no port, no credentials, no fragment); with `region`, of that region only. */
function snsUrl(value, region = null) {
  let u;
  try {
    u = new URL(String(value || ""));
  } catch {
    return null;
  }
  const host = SNS_HOST.exec(u.hostname);
  if (!host || u.protocol !== "https:" || u.port || u.username || u.password || u.hash) return null;
  if (Boolean(host[2]) !== host[1].startsWith("cn-")) return null;
  if (region && host[1] !== region) return null;
  return u;
}

/** Is this where SNS publishes its signing certificates? */
function isValidSigningCertUrl(value, region = null) {
  const u = snsUrl(value, region);
  return Boolean(u) && !u.search && CERT_PATH.test(u.pathname);
}

const deps = {
  /** GET without following redirects: { status, body }. */
  get: (url, { timeoutMs = 5000 } = {}) => new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
        if (body.length > MAX_BODY) req.destroy(new Error("Answer too large"));
      });
      res.on("end", () => resolve({ status: res.statusCode, body }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("Timed out")));
    req.on("error", reject);
  }),
};

async function getCertificate(url) {
  const cached = certCache.get(url);
  if (cached && Date.now() - cached.fetchedAt < CERT_TTL_MS) return cached.pem;
  const { status, body } = await deps.get(url);
  if (status !== 200) throw new Error(`SNS certificate not available (HTTP ${status})`);
  const cert = new crypto.X509Certificate(body);
  const now = Date.now();
  if (now < Date.parse(cert.validFrom) || now > Date.parse(cert.validTo)) throw new Error("SNS certificate is out of date");
  if (certCache.size >= MAX_CERTS) certCache.clear();
  certCache.set(url, { pem: body, fetchedAt: now });
  return body;
}

/** The text SNS signs. Null for a message type SNS does not send, or one with a signed field missing. */
function buildCanonicalString(payload) {
  const type = payload?.Type;
  const fields = type === "Notification"
    ? ["Message", "MessageId", ...(payload.Subject !== undefined && payload.Subject !== null ? ["Subject"] : []), "Timestamp", "TopicArn", "Type"]
    : type === "SubscriptionConfirmation" || type === "UnsubscribeConfirmation"
      ? ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"]
      : null;
  if (!fields || fields.some((f) => typeof payload[f] !== "string")) return null;
  return `${fields.map((f) => `${f}\n${payload[f]}`).join("\n")}\n`;
}

const ALGORITHMS = { 1: "RSA-SHA1", 2: "RSA-SHA256" };

/** True when the message carries SNS's own signature (SignatureVersion 1 or 2) for its topic's region. */
async function verifySnsSignature(payload) {
  if (!payload || typeof payload !== "object") return false;
  const topic = parseTopicArn(payload.TopicArn);
  const algorithm = Object.prototype.hasOwnProperty.call(ALGORITHMS, String(payload.SignatureVersion)) ? ALGORITHMS[payload.SignatureVersion] : null;
  if (!topic || !algorithm || typeof payload.Signature !== "string" || !payload.Signature) return false;
  if (!isValidSigningCertUrl(payload.SigningCertURL, topic.region)) return false;
  const text = buildCanonicalString(payload);
  if (!text) return false;
  try {
    return crypto.createVerify(algorithm).update(text, "utf8").verify(await getCertificate(payload.SigningCertURL), payload.Signature, "base64");
  } catch (err) {
    console.error("[snsVerify] signature not verified:", err.message);
    return false;
  }
}

/** The address that confirms this subscription (null when the message's own address is not exactly that). */
function confirmationUrl(payload) {
  const topic = parseTopicArn(payload?.TopicArn);
  const token = String(payload?.Token || "");
  const given = topic ? snsUrl(payload.SubscribeURL, topic.region) : null;
  if (!given || given.pathname !== "/" || !/^[A-Za-z0-9]{1,1024}$/.test(token)) return null;
  const q = given.searchParams;
  if (q.get("Action") !== "ConfirmSubscription" || q.get("TopicArn") !== topic.arn || q.get("Token") !== token) return null;
  return `https://${given.hostname}/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(topic.arn)}&Token=${token}`;
}

/** Confirms the subscription of an allowed topic. Throws when SNS does not accept it. */
async function confirmSubscription(payload) {
  const url = confirmationUrl(payload);
  if (!url) throw new Error("not an SNS confirmation address");
  const { status } = await deps.get(url, { timeoutMs: 10000 });
  if (status !== 200) throw new Error(`SNS answered HTTP ${status}`);
  return true;
}

module.exports = { parseTopicArn, isValidSigningCertUrl, buildCanonicalString, verifySnsSignature, confirmationUrl, confirmSubscription, certCache, deps };
