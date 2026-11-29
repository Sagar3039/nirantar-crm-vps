/**
 * Amazon SES (v2 API, SendEmail) for workflow email, without the AWS SDK: one signed HTTPS POST (Signature Version 4,
 * node:crypto). Same service and region the Firebase version uses (functions/src/lib/sesProvider.js); the Firebase
 * version signs in with the keyless IAM role through a Google identity token, which only exists inside Google Cloud.
 * On the VPS the credentials come from the environment (never from git), in this order:
 *   AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY (+ AWS_SESSION_TOKEN)
 *   AWS_ROLE_ARN + AWS_WEB_IDENTITY_TOKEN_FILE   (STS AssumeRoleWithWebIdentity, refreshed before expiry)
 * Settings: SES_REGION (default ap-southeast-2), WORKFLOW_EMAIL_FROM (verified sender, e.g. no-reply@<verified domain>),
 * WORKFLOW_EMAIL_FROM_NAME, SES_CONFIGURATION_SET (optional, SES events -> SNS).
 * Not set up -> createSesEmailService() returns null and the email step fails with a clear message.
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

const encodeWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);
const address = ({ email, name }) => (name ? `${encodeWord(String(name).replace(/["\r\n]/g, ""))} <${email}>` : email);

/** SES answers that mean "try again later" (throttling, AWS side trouble). */
const RETRYABLE = /throttl|too many|rate exceeded|service ?unavailable|internal ?failure|timeout/i;

/**
 * The workflow email service backed by SES: { idempotent: false, send({ to, subject, text, html, fromName, from, headers, tags }) }
 * -> { id, from, provider: "ses" }. Errors carry .retryable (throttling / 5xx) like the Firebase emailStepError.
 */
export function createSesEmailService(env = process.env, { fetchImpl = fetch, credentials = envCredentials(env, { fetchImpl }) } = {}) {
  const from = String(env.WORKFLOW_EMAIL_FROM || "").trim();
  if (!credentials || !from) return null;
  const region = env.SES_REGION || "ap-southeast-2";
  const endpoint = `https://email.${region}.amazonaws.com/v2/email/outbound-emails`;
  return {
    idempotent: false,
    provider: "ses",
    async send({ to, subject, text, html, fromName, from: stepFrom, headers = {}, tags = {}, replyTo = null }) {
      const sender = address({ email: stepFrom || from, name: fromName || env.WORKFLOW_EMAIL_FROM_NAME || "" });
      const content = {
        Simple: {
          Subject: { Data: subject, Charset: "UTF-8" },
          Body: { ...(text ? { Text: { Data: text, Charset: "UTF-8" } } : {}), ...(html ? { Html: { Data: html, Charset: "UTF-8" } } : {}) },
          ...(Object.keys(headers).length ? { Headers: Object.entries(headers).map(([Name, Value]) => ({ Name, Value: String(Value) })) } : {}),
        },
      };
      const body = JSON.stringify({
        FromEmailAddress: sender,
        Destination: { ToAddresses: [to] },
        ...(replyTo ? { ReplyToAddresses: [replyTo] } : {}),
        Content: content,
        ...(env.SES_CONFIGURATION_SET ? { ConfigurationSetName: env.SES_CONFIGURATION_SET } : {}),
        EmailTags: Object.entries(tags).filter(([, v]) => v).map(([Name, Value]) => ({ Name, Value: String(Value).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256) })),
      });
      const creds = await credentials();
      const signed = signRequest({ method: "POST", url: endpoint, body, region, service: "ses", credentials: creds });
      let res;
      try {
        res = await fetchImpl(endpoint, { method: "POST", headers: signed, body, signal: AbortSignal.timeout(15000) });
      } catch (err) {
        const e = new Error(`Email not sent: could not reach Amazon SES (${err?.message || "network error"}).`);
        e.retryable = true;
        e.uncertain = true;
        throw e;
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = String(json?.message || json?.Message || `HTTP ${res.status}`);
        const e = new Error(`Email not sent: ${msg.replace(/\.$/, "")}.`);
        e.retryable = res.status === 429 || res.status >= 500 || RETRYABLE.test(msg);
        throw e;
      }
      return { id: json.MessageId || null, from: stepFrom || from, provider: "ses" };
    },
  };
}
