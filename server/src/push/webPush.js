/**
 * Standard Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291 / RFC 8188), on
 * node:crypto only. Replaces Firebase Cloud Messaging for the bell's browser notifications (src/push/index.js).
 *
 *   vapidConfig(env)                      { configured, publicKey, subject, problem } from VAPID_PUBLIC_KEY /
 *                                         VAPID_PRIVATE_KEY / VAPID_SUBJECT (base64url keys, P-256)
 *   generateVapidKeys()                   { publicKey, privateKey } (base64url): `npm run vapid:keys` prints them
 *   encryptPayload(sub, plaintext, opts)  the aes128gcm body for one browser subscription
 *   vapidAuthorization(cfg, endpoint)     the "vapid t=<JWT>, k=<public key>" header for that push service
 *   sendWebPush(cfg, sub, payload, opts)  -> { ok, status, gone } (gone: 404 / 410, the subscription is dead)
 *   allowedEndpoint(url, extraHosts)      only https URLs of the browsers' push services (never an internal host)
 */
import { createECDH, createPrivateKey, createCipheriv, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const unb64u = (s) => Buffer.from(String(s || "").replace(/=+$/, ""), "base64url");

/** Push services of the browsers (Chrome / Edge / Opera = FCM, Firefox = Mozilla autopush, Safari = Apple, Windows = WNS). */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];

export function allowedEndpoint(url, extraHosts = []) {
  let u;
  try { u = new URL(String(url || "")); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || u.port || String(url).length > 2000) return false;
  const host = u.hostname.toLowerCase();
  return PUSH_HOSTS.some((re) => re.test(host)) || extraHosts.includes(host);
}

export function generateVapidKeys() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)]);
  return { publicKey: b64u(pub), privateKey: jwk.d };
}

/** The VAPID key pair as a node KeyObject (throws when the two halves do not belong together). */
function vapidKey(publicKey, privateKey) {
  const pub = unb64u(publicKey);
  const d = unb64u(privateKey);
  if (pub.length !== 65 || pub[0] !== 4 || d.length !== 32) throw new Error("VAPID keys must be a P-256 key pair in base64url (public 65 bytes, private 32 bytes).");
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)), d: b64u(d) } });
  const check = createECDH("prime256v1");
  check.setPrivateKey(d);
  if (!check.getPublicKey().equals(pub)) throw new Error("VAPID_PUBLIC_KEY does not belong to VAPID_PRIVATE_KEY.");
  return key;
}

export function vapidConfig(env = process.env) {
  const publicKey = String(env.VAPID_PUBLIC_KEY || "").trim().replace(/=+$/, "");
  const privateKey = String(env.VAPID_PRIVATE_KEY || "").trim().replace(/=+$/, "");
  const subject = String(env.VAPID_SUBJECT || "").trim();
  const extraHosts = String(env.WEB_PUSH_EXTRA_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!publicKey || !privateKey) return { configured: false, publicKey: "", subject, extraHosts, problem: "VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set." };
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) return { configured: false, publicKey: "", subject, extraHosts, problem: "VAPID_SUBJECT must be a mailto: address or an https: URL." };
  try {
    return { configured: true, publicKey, subject, extraHosts, key: vapidKey(publicKey, privateKey), problem: null };
  } catch (err) {
    return { configured: false, publicKey: "", subject, extraHosts, problem: err.message };
  }
}

/** "vapid t=<JWT ES256>, k=<public key>" for the endpoint's push service (aud = its origin, 12 h). */
export function vapidAuthorization(cfg, endpoint, { now = Date.now() } = {}) {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: cfg.subject }));
  const sig = sign("sha256", Buffer.from(`${header}.${claims}`), { key: cfg.key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${cfg.publicKey}`;
}

/**
 * RFC 8291 aes128gcm: one record, the payload followed by the 0x02 delimiter. sub = { p256dh, auth } (base64url).
 * opts.salt / opts.ecdh let tests pin the random parts.
 */
export function encryptPayload(sub, plaintext, { salt = randomBytes(16), ecdh = null, recordSize = 4096 } = {}) {
  const uaPublic = unb64u(sub.p256dh);
  const authSecret = unb64u(sub.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length < 16) throw new Error("This browser's push keys are not valid.");
  const as = ecdh || createECDH("prime256v1");
  if (!ecdh) as.generateKeys();
  const asPublic = as.getPublicKey();
  const shared = as.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const data = Buffer.concat([Buffer.from(plaintext), Buffer.from([2])]);
  if (data.length + 16 > recordSize) throw new Error("The push message is too large.");
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(recordSize, 16);
  head.writeUInt8(asPublic.length, 20);
  return Buffer.concat([head, asPublic, body]);
}

/** One push. Never throws for an answer of the push service; network errors throw. */
export async function sendWebPush(cfg, sub, payload, { ttl = 24 * 3600, urgency = "high", topic = null, fetchImpl = fetch, now = Date.now() } = {}) {
  if (!allowedEndpoint(sub.endpoint, cfg.extraHosts)) return { ok: false, status: 0, gone: true, error: "not a push service address" };
  const body = encryptPayload(sub, Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload)));
  const headers = {
    authorization: vapidAuthorization(cfg, sub.endpoint, { now }),
    "content-encoding": "aes128gcm",
    "content-type": "application/octet-stream",
    ttl: String(ttl),
    urgency,
    ...(topic && /^[A-Za-z0-9_-]{1,32}$/.test(topic) ? { topic } : {}),
  };
  const res = await fetchImpl(sub.endpoint, { method: "POST", headers, body, signal: AbortSignal.timeout(15000) });
  const status = res.status;
  const text = status >= 300 ? await res.text().catch(() => "") : "";
  return { ok: status >= 200 && status < 300, status, gone: status === 404 || status === 410, error: status >= 300 ? `HTTP ${status}${text ? `: ${String(text).slice(0, 200)}` : ""}` : null };
}
