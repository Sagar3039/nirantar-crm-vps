/**
 * Signed AWS requests (Signature Version 4) without an SDK: SNS, S3 and the older SES query API are only needed for
 * setup and inbound email, so they do not deserve a client library in every cold start.
 *
 *   awsFetch({ service, region, method, url, headers, body, credentials }) -> fetch Response
 *   awsQuery({ service, region, endpoint, params, credentials })           -> { ok, status, text } of a query-API call
 *   roleCredentials({ roleArn, region })  -> async () => temporary credentials of an IAM role, taken with the function's
 *                                            own Google identity (web identity federation): no AWS key exists anywhere
 */
const crypto = require("node:crypto");

/** Audience of the Google identity token; the role's trust policy asks for the same value. */
const ROLE_AUDIENCE = "nirantar-ses-sender";
const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]{1,128}$/;

const deps = {
  fetch: (...args) => globalThis.fetch(...args),
  now: () => new Date(),
};

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();
const encode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function canonicalPath(pathname, service) {
  const once = decodeURIComponent(pathname || "/").split("/").map(encode).join("/");
  return service === "s3" ? once : once.split("/").map(encode).join("/");
}

function canonicalQuery(searchParams) {
  return [...searchParams.entries()]
    .map(([k, v]) => `${encode(k)}=${encode(v)}`)
    .sort()
    .join("&");
}

function signedHeaders({ service, region, method, url, headers = {}, body = "", credentials, date }) {
  const u = new URL(url);
  const stamp = date.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const bodyHash = sha256(body);
  const all = {
    ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])),
    host: u.host,
    "x-amz-date": stamp,
    ...(service === "s3" ? { "x-amz-content-sha256": bodyHash } : {}),
    ...(credentials.sessionToken ? { "x-amz-security-token": credentials.sessionToken } : {}),
  };
  const names = Object.keys(all).sort();
  const canonical = [method, canonicalPath(u.pathname, service), canonicalQuery(u.searchParams), ...names.map((n) => `${n}:${all[n]}`), "", names.join(";"), bodyHash].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256(canonical)].join("\n");
  const key = [day, region, service, "aws4_request"].reduce((k, part) => hmac(k, part), `AWS4${credentials.secretAccessKey}`);
  const signature = crypto.createHmac("sha256", key).update(toSign).digest("hex");
  const { host: _host, ...out } = all;
  return { ...out, authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

async function awsFetch({ service, region, method = "GET", url, headers = {}, body = "", credentials, timeoutMs = 20000 }) {
  const creds = typeof credentials === "function" ? await credentials() : credentials;
  if (!creds?.accessKeyId || !creds?.secretAccessKey) throw new Error("No AWS credentials.");
  const signed = signedHeaders({ service, region, method, url, headers, body, credentials: creds, date: deps.now() });
  return deps.fetch(url, { method, headers: signed, ...(body && method !== "GET" ? { body } : {}), signal: AbortSignal.timeout(timeoutMs) });
}

/** One call of an AWS query API (SNS, classic SES): form-encoded POST, XML answer. */
async function awsQuery({ service, region, endpoint, params, credentials }) {
  const body = new URLSearchParams(params).toString();
  const res = await awsFetch({ service, region, method: "POST", url: endpoint, body, credentials, headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" } });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

/** The text of one XML element in a query-API answer ("" when absent). */
function xmlText(xml, tag) {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(String(xml || ""));
  return m ? m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&").trim() : "";
}

const METADATA = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";

/** An identity token of this function's service account for the role's audience (Google Cloud only). */
async function googleIdentityToken(audience = ROLE_AUDIENCE) {
  let res;
  try {
    res = await deps.fetch(`${METADATA}?audience=${encodeURIComponent(audience)}&format=full`, { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(5000) });
  } catch (err) {
    throw Object.assign(new Error(`Signing in to AWS with a role works only on Google Cloud (${err?.message || err}).`), { name: "RoleSignInError" });
  }
  if (!res.ok) throw Object.assign(new Error(`Google did not issue an identity token (HTTP ${res.status}).`), { name: "RoleSignInError" });
  return (await res.text()).trim();
}

/** What the role's trust policy must name: { audience, subject }. Null outside Google Cloud. */
async function roleTrust() {
  try {
    const payload = JSON.parse(Buffer.from((await googleIdentityToken()).split(".")[1], "base64url").toString("utf8"));
    return payload.sub ? { audience: ROLE_AUDIENCE, subject: String(payload.sub) } : null;
  } catch {
    return null;
  }
}

const roleCache = new Map();

/** Temporary credentials of the role, kept until 5 minutes before they expire. */
function roleCredentials({ roleArn, region }) {
  return async () => {
    const key = `${roleArn}|${region}`;
    const held = roleCache.get(key);
    if (held && held.until > deps.now().getTime()) return held.credentials;
    const token = await googleIdentityToken();
    const body = new URLSearchParams({
      Action: "AssumeRoleWithWebIdentity", Version: "2011-06-15", RoleArn: roleArn, RoleSessionName: "nirantar-crm", DurationSeconds: "3600", WebIdentityToken: token,
    }).toString();
    const res = await deps.fetch(`https://sts.${region}.amazonaws.com/`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" }, body, signal: AbortSignal.timeout(10000) });
    const xml = await res.text();
    if (!res.ok) throw Object.assign(new Error(`AWS did not let the role sign in: ${xmlText(xml, "Message") || `HTTP ${res.status}`}`), { name: "RoleSignInError" });
    const expires = Date.parse(xmlText(xml, "Expiration")) || deps.now().getTime() + 3600_000;
    const credentials = {
      accessKeyId: xmlText(xml, "AccessKeyId"), secretAccessKey: xmlText(xml, "SecretAccessKey"), sessionToken: xmlText(xml, "SessionToken"), expiration: new Date(expires),
    };
    if (!credentials.accessKeyId || !credentials.secretAccessKey || !credentials.sessionToken) throw Object.assign(new Error("AWS answered without credentials."), { name: "RoleSignInError" });
    roleCache.set(key, { credentials, until: expires - 5 * 60_000 });
    return credentials;
  };
}

module.exports = { awsFetch, awsQuery, xmlText, signedHeaders, roleCredentials, roleTrust, ROLE_AUDIENCE, ROLE_ARN, deps, _roleCache: roleCache };
