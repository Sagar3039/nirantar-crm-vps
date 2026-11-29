/**
 * Amazon SES request signing (Signature Version 4, node:crypto) and the credentials provider, without the AWS SDK.
 * Used by the one email transport (src/email/transport.js); the send service itself is src/email/service.js. Same
 * service and region the Firebase version uses (functions/src/lib/sesProvider.js); the Firebase version signs in with the keyless IAM role through a Google identity token, which only exists inside Google Cloud.
 * On the VPS the credentials come from the environment (never from git), in this order:
 *   AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY (+ AWS_SESSION_TOKEN)
 *   AWS_ROLE_ARN + AWS_WEB_IDENTITY_TOKEN_FILE   (STS AssumeRoleWithWebIdentity, refreshed before expiry)
 */
import { createHash, createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

/** SigV4 signing key (exported for the test against the AWS documentation example). */
export function signingKey(secret, date, region, service) {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), service), "aws4_request");
}

/**
 * Signs one request. -> headers to send (host, x-amz-date, [x-amz-security-token], authorization, content-type).
 * `now` is a Date (tests pass a fixed one).
 */
export function signRequest({ method, url, body = "", region, service, credentials, now = new Date(), contentType = "application/json" }) {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const headers = { "content-type": contentType, host: u.host, "x-amz-date": amzDate };
  if (credentials.sessionToken) headers["x-amz-security-token"] = credentials.sessionToken;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((k) => `${k}:${String(headers[k]).trim()}\n`).join("");
  const signedHeaders = names.join(";");
  const query = [...u.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  const canonical = [method, u.pathname || "/", query, canonicalHeaders, signedHeaders, sha256(body)].join("\n");
  const scope = `${date}/${region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(credentials.secretAccessKey, date, region, service)).update(toSign).digest("hex");
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return headers;
}

/** Credentials provider from the environment (see header). -> async () => { accessKeyId, secretAccessKey, sessionToken } | null */
export function envCredentials(env = process.env, { fetchImpl = fetch } = {}) {
  if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) {
    const c = { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN || null };
    return async () => c;
  }
  if (env.AWS_ROLE_ARN && env.AWS_WEB_IDENTITY_TOKEN_FILE) {
    let cached = null;
    return async () => {
      if (cached && cached.expires - Date.now() > 5 * 60 * 1000) return cached.creds;
      const token = (await readFile(env.AWS_WEB_IDENTITY_TOKEN_FILE, "utf8")).trim();
      const q = new URLSearchParams({ Action: "AssumeRoleWithWebIdentity", Version: "2011-06-15", RoleArn: env.AWS_ROLE_ARN, RoleSessionName: "nirantar-vps", WebIdentityToken: token, DurationSeconds: "3600" });
      const res = await fetchImpl(`https://sts.amazonaws.com/?${q}`, { method: "POST", signal: AbortSignal.timeout(10000) });
      const xml = await res.text();
      if (!res.ok) throw new Error(`AWS sign-in failed (HTTP ${res.status}).`);
      const tag = (t) => (new RegExp(`<${t}>([^<]+)</${t}>`).exec(xml) || [])[1] || "";
      const creds = { accessKeyId: tag("AccessKeyId"), secretAccessKey: tag("SecretAccessKey"), sessionToken: tag("SessionToken") };
      cached = { creds, expires: Date.parse(tag("Expiration")) || Date.now() + 3000 * 1000 };
      return creds;
    };
  }
  return null;
}
