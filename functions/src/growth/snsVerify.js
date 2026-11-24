/**
 * Amazon SNS Message Signature Verification.
 * Validates X.509 certificates and RSA signatures on incoming SNS HTTPS notifications.
 */
const crypto = require("node:crypto");
const https = require("node:https");

// Cache certificates in memory for 1 hour to prevent redundant HTTP requests
const certCache = new Map();
const CERT_CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * Validates that the certificate URL is legitimate and originates from Amazon SNS.
 * Prevents SSRF attacks.
 */
function isValidSigningCertUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:") return false;
    // Host must match sns.<region>.amazonaws.com or sns.<region>.amazonaws.com.cn
    const hostPattern = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;
    return hostPattern.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Fetch the X.509 certificate PEM from AWS.
 */
function fetchCertificate(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { timeout: 5000 }, (res) => {
      if (res.statusCode !== 200) {
        return reject(new Error(`Failed to fetch SNS certificate (HTTP ${res.statusCode})`));
      }
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve(data));
    }).on("error", reject);
  });
}

/**
 * Retrieve cached certificate or fetch from AWS.
 */
async function getCertificate(url) {
  const cached = certCache.get(url);
  if (cached && Date.now() - cached.fetchedAt < CERT_CACHE_TTL_MS) {
    return cached.pem;
  }
  const pem = await fetchCertificate(url);
  certCache.set(url, { pem, fetchedAt: Date.now() });
  return pem;
}

/**
 * Builds the canonical string according to AWS SNS specification.
 */
function buildCanonicalString(payload) {
  const type = payload.Type;
  const lines = [];

  if (type === "Notification") {
    lines.push("Message", payload.Message);
    lines.push("MessageId", payload.MessageId);
    if (payload.Subject !== undefined && payload.Subject !== null) {
      lines.push("Subject", payload.Subject);
    }
    lines.push("Timestamp", payload.Timestamp);
    lines.push("TopicArn", payload.TopicArn);
    lines.push("Type", payload.Type);
  } else if (type === "SubscriptionConfirmation" || type === "UnsubscribeConfirmation") {
    lines.push("Message", payload.Message);
    lines.push("MessageId", payload.MessageId);
    lines.push("SubscribeURL", payload.SubscribeURL);
    lines.push("Timestamp", payload.Timestamp);
    lines.push("Token", payload.Token);
    lines.push("TopicArn", payload.TopicArn);
    lines.push("Type", payload.Type);
  } else {
    return null;
  }

  return lines.join("\n") + "\n";
}

/**
 * Verifies the signature of an incoming SNS payload.
 *
 * @param {Object} payload - The parsed SNS JSON body
 * @returns {Promise<boolean>}
 */
async function verifySnsSignature(payload) {
  if (!payload || typeof payload !== "object") return false;
  const { SigningCertURL, Signature, SignatureVersion = "1" } = payload;
  if (!SigningCertURL || !Signature) return false;

  if (!isValidSigningCertUrl(SigningCertURL)) {
    return false;
  }

  const canonicalString = buildCanonicalString(payload);
  if (!canonicalString) return false;

  try {
    const certPem = await getCertificate(SigningCertURL);
    const algorithm = SignatureVersion === "2" ? "RSA-SHA256" : "RSA-SHA1";
    const verifier = crypto.createVerify(algorithm);
    verifier.update(canonicalString, "utf8");
    return verifier.verify(certPem, Signature, "base64");
  } catch (err) {
    console.error("[snsVerify] Signature verification failed:", err.message);
    return false;
  }
}

module.exports = {
  isValidSigningCertUrl,
  buildCanonicalString,
  verifySnsSignature,
  certCache,
};
