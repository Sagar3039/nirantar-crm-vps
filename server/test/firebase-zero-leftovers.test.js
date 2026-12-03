/**
 * The last Firebase-zero ports (docs/vps/FIREBASE_ZERO.md): browser push with Web Push / VAPID, platformHealth,
 * agencyAffiliate, Media Storage zips, inbound e-mail (SES receiving, SendGrid Inbound Parse), SendGrid events, and
 * the connected Gmail / Outlook mailbox (sending, token refresh, inbox sync). Google, Microsoft, SNS, S3, SendGrid
 * and the push services are fakes.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createECDH, createDecipheriv, createPublicKey, createSign, generateKeyPairSync, hkdfSync, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { mailboxConfig } from "../src/email/mailbox.js";
import { createFakeTransport } from "../src/email/transport.js";
import { buildCanonicalString } from "../src/email/events.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { generateVapidKeys, encryptPayload, allowedEndpoint } from "../src/push/webPush.js";
import { createPushService } from "../src/push/index.js";
import { createMailboxSync } from "../src/email/mailboxSync.js";
import { createMailboxMail, withMailboxSender } from "../src/email/mailboxMail.js";
import { normalizeSendgridEvent } from "../src/email/sendgridEvents.js";
import { zipSize } from "../src/files/mediaZip.js";
import * as S from "../src/files/store.js";

const require = createRequire(import.meta.url);
const { readStoredZip } = require("../src/files/vendor/zipStream.cjs");
const H = require("../src/liveChat/vendor/helpers.cjs");

const KEY = "33".repeat(32);
const API = "https://crm.example.test/api";
const json = (status, body, headers = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[String(k).toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) });

/* ---- fakes ----------------------------------------------------------------------------------------------------- */

const VAPID = generateVapidKeys();
const pushCalls = [];
const pushAnswer = { status: 201 };
async function pushFetch(url, opts) {
  pushCalls.push({ url, opts });
  return { status: url.includes("/gone") ? 410 : pushAnswer.status, text: async () => "" };
}
const pushEnv = { VAPID_PUBLIC_KEY: VAPID.publicKey, VAPID_PRIVATE_KEY: VAPID.privateKey, VAPID_SUBJECT: "mailto:ops@example.test" };

const google = { sent: [], tokenAnswer: null, history: null, messages: {} };
const graph = { sent: [], delta: null };
const mailCalls = [];
async function mailboxFetch(url, opts = {}) {
  const u = String(url);
  mailCalls.push({ url: u, opts });
  if (u.includes("oauth2.googleapis.com/token") || u.includes("login.microsoftonline.com")) return json(google.tokenAnswer?.status || 200, google.tokenAnswer?.body || { access_token: "fresh-at", expires_in: 3600 });
  if (u.includes("/gmail/v1/users/me/messages/send") || u.includes("/upload/gmail/v1/users/me/messages/send")) {
    google.sent.push({ url: u, opts });
    return json(200, { id: `g-sent-${google.sent.length}`, threadId: "t1" });
  }
  if (u.endsWith("/gmail/v1/users/me/profile")) return json(200, { emailAddress: "me@gmail.test", historyId: "100" });
  if (u.includes("/gmail/v1/users/me/messages?q=")) return json(200, { messages: [{ id: "g1" }] });
  if (u.includes("/gmail/v1/users/me/history?")) return google.history ? json(google.history.status || 200, google.history.body) : json(200, { historyId: "100" });
  const m = /\/gmail\/v1\/users\/me\/messages\/([^?]+)\?format=full/.exec(u);
  if (m) return google.messages[m[1]] ? json(200, google.messages[m[1]]) : json(404, { error: { message: "gone" } });
  if (u === "https://graph.microsoft.com/v1.0/me/sendMail") {
    graph.sent.push({ url: u, opts });
    return { ok: true, status: 202, headers: { get: (k) => (k === "request-id" ? "req-1" : null) }, json: async () => ({}) };
  }
  if (u.includes("graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta")) return json(200, graph.delta);
  return json(404, {});
}
const gmailMessage = (id, from, subject, text, labelIds = ["INBOX"]) => ({
  id, labelIds, internalDate: String(Date.now()),
  payload: { mimeType: "multipart/alternative", headers: [{ name: "From", value: from }, { name: "Subject", value: subject }, { name: "Message-ID", value: `<${id}@mail.test>` }, { name: "To", value: "me@gmail.test" }],
    parts: [{ mimeType: "text/plain", body: { data: Buffer.from(text).toString("base64url") } }] },
});

// SNS (SES receiving): a test certificate key signs the notifications
const TOPIC_IN = "arn:aws:sns:ap-southeast-2:123456789012:ses-inbound";
const CERT_URL = "https://sns.ap-southeast-2.amazonaws.com/SimpleNotificationService-test123.pem";
const sns = generateKeyPairSync("rsa", { modulusLength: 2048 });
const snsGets = [];
const s3Gets = [];
const s3Objects = {};
const inboundDeps = {
  sns: { getCertificate: async () => sns.publicKey.export({ type: "spki", format: "pem" }), get: async (url) => { snsGets.push(url); return { status: 200, body: "" }; } },
  s3Get: async ({ bucket, key }) => {
    s3Gets.push(`${bucket}/${key}`);
    const body = s3Objects[key];
    return body ? { ok: true, status: 200, headers: { get: () => String(body.length) }, arrayBuffer: async () => body } : { ok: false, status: 404, headers: { get: () => null } };
  },
};
const inbound = { domain: "in.example.test", topicArn: TOPIC_IN, bucket: "inbound-mail", region: "ap-southeast-2", routeSecret: "route-secret", webhookKey: "hook-key", credentials: async () => ({ accessKeyId: "AK", secretAccessKey: "SK" }) };
function snsPost(message, extra = {}) {
  const p = { Type: "Notification", MessageId: `m-${Math.random().toString(36).slice(2)}`, TopicArn: TOPIC_IN, Timestamp: new Date().toISOString(), SignatureVersion: "2", SigningCertURL: CERT_URL, Message: JSON.stringify(message), ...extra };
  p.Signature = createSign("RSA-SHA256").update(buildCanonicalString(p), "utf8").sign(sns.privateKey, "base64");
  return p;
}

// SendGrid Signed Event Webhook key
const sg = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const SG_PUBLIC = sg.publicKey.export({ type: "spki", format: "der" }).toString("base64");

const mailboxEnv = {
  GOOGLE_OAUTH_CLIENT_ID: "gid", GOOGLE_OAUTH_CLIENT_SECRET: "gsecret", MICROSOFT_OAUTH_CLIENT_ID: "mid", MICROSOFT_OAUTH_CLIENT_SECRET: "msecret",
  CREDENTIALS_KEY: KEY, PUBLIC_API_URL: API, CORS_ORIGINS: "https://crm.example.test",
};
const mbCfg = mailboxConfig(mailboxEnv);
const transport = createFakeTransport();
let db;
let app;
let filesDir;
let files;
const contacts = {};

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  filesDir = mkdtempSync(join(tmpdir(), "fz2-files-"));
  files = { dir: filesDir, secret: "files-secret", publicApiUrl: API, signTtlS: 900 };
  app = buildApp({
    pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null,
    config: {
      logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: "https://crm.example.test", publicApiUrl: API,
      mailbox: mbCfg, mailboxFetch, emailTransport: transport, files, inbound, inboundDeps,
      emailEnv: { EMAIL_MAX_RATE: "1000", SENDGRID_WEBHOOK_PUBLIC_KEY: SG_PUBLIC }, pushEnv, pushFetch,
    },
  });
  await app.ready();
  for (const [k, who, acc, c] of [
    ["asha", "agencyOwner", "S1", { first_name: "Asha", email: "asha@example.test" }],
    ["ben", "agencyOwner", "S1", { first_name: "Ben", email: "ben@example.test" }],
    ["asha2", "otherOwner", "S2", { first_name: "Asha elsewhere", email: "asha@example.test" }],
  ]) {
    const r = await app.inject({ method: "POST", url: `/v1/accounts/${acc}/contacts`, headers: auth(who), payload: c });
    assert.equal(r.statusCode, 201, r.body);
    contacts[k] = r.json().contact.id;
  }
});
after(async () => {
  await app?.close();
  await db?.stop();
  rmSync(filesDir, { recursive: true, force: true });
});

const call = (name, uid, body = {}) => app.inject({ method: "POST", url: `/v1/callables/${name}`, headers: { ...auth(uid), "content-type": "application/json" }, payload: JSON.stringify(body) });
const activitiesOf = async (accountId, contactId, direction) => (await db.pool.query("SELECT * FROM activities WHERE sub_account_id = $1 AND contact_id = $2 AND type = 'email' AND direction = $3 ORDER BY created_at", [accountId, contactId, direction])).rows;

/* ---- push ------------------------------------------------------------------------------------------------------ */

/** The browser side of RFC 8291: decrypts an aes128gcm push body. */
function decryptPush(body, ua, authSecret) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, "last-record delimiter");
  return JSON.parse(plain.subarray(0, -1).toString("utf8"));
}
const browser = () => {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const authSecret = Buffer.from("0123456789abcdef");
  return { ua, authSecret, keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") } };
};

test("web push: aes128gcm round trip, VAPID JWT signed with the server key, only push-service endpoints", () => {
  const b = browser();
  const body = encryptPayload(b.keys, Buffer.from(JSON.stringify({ data: { title: "Hi" } })));
  assert.equal(body.readUInt32BE(16), 4096);
  assert.deepEqual(decryptPush(body, b.ua, b.authSecret), { data: { title: "Hi" } });
  assert.equal(allowedEndpoint("https://fcm.googleapis.com/fcm/send/abc"), true);
  assert.equal(allowedEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x"), true);
  assert.equal(allowedEndpoint("https://web.push.apple.com/x"), true);
  for (const bad of ["http://fcm.googleapis.com/x", "https://127.0.0.1/x", "https://localhost/x", "https://evil.test/x", "https://fcm.googleapis.com:8443/x"]) assert.equal(allowedEndpoint(bad), false, bad);
});

test("pushDevice: config, register (refuses internal hosts), status, test push decrypts, unregister", async () => {
  const cfg = await call("pushDevice", "staff", { action: "config" });
  assert.equal(cfg.statusCode, 200, cfg.body);
  assert.deepEqual(cfg.json(), { configured: true, publicKey: VAPID.publicKey });
  const b = browser();
  const endpoint = "https://fcm.googleapis.com/fcm/send/device-1";
  assert.equal((await call("pushDevice", "staff", { action: "register", subscription: { endpoint: "https://10.0.0.5/push", keys: b.keys } })).statusCode, 400);
  const reg = await call("pushDevice", "staff", { action: "register", subscription: { endpoint, keys: b.keys }, label: "Chrome on Windows", platform: "desktop" });
  assert.equal(reg.statusCode, 200, reg.body);
  assert.equal(reg.json().moved, false);
  assert.deepEqual((await call("pushDevice", "staff", { action: "status", endpoint })).json(), { registered: true });
  assert.deepEqual((await call("pushDevice", "subAdmin", { action: "status", endpoint })).json(), { registered: false });

  pushCalls.length = 0;
  const t = await call("pushDevice", "staff", { action: "test", endpoint, link: "/account/S1/conversations" });
  assert.equal(t.statusCode, 200, t.body);
  assert.equal(pushCalls.length, 1);
  const { url, opts } = pushCalls[0];
  assert.equal(url, endpoint);
  assert.equal(opts.headers["content-encoding"], "aes128gcm");
  assert.equal(opts.headers.ttl, "86400");
  const msg = decryptPush(opts.body, b.ua, b.authSecret);
  assert.equal(msg.data.test, "1");
  assert.equal(msg.data.link, "/account/S1/conversations");
  // VAPID: "vapid t=<JWT>, k=<public key>", ES256 by the server key, aud = the push service origin
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(opts.headers.authorization);
  assert.ok(m);
  assert.equal(m[2], VAPID.publicKey);
  const [h, c, s] = m[1].split(".");
  const pub = Buffer.from(VAPID.publicKey, "base64url");
  const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
  assert.ok(cryptoVerify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")));
  const claims = JSON.parse(Buffer.from(c, "base64url").toString());
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.sub, "mailto:ops@example.test");

  // another person switching push on in the same browser takes it over
  const moved = await call("pushDevice", "subAdmin", { action: "register", subscription: { endpoint, keys: b.keys } });
  assert.equal(moved.json().moved, true);
  assert.deepEqual((await call("pushDevice", "staff", { action: "status", endpoint })).json(), { registered: false });
  assert.deepEqual((await call("pushDevice", "subAdmin", { action: "unregister", endpoint })).json(), { ok: true, removed: true });
  assert.equal((await call("pushDevice", "staff", { action: "bogus" })).statusCode, 400);
  assert.equal((await call("pushDevice", "pending", { action: "config" })).statusCode, 403);
});

test("push worker: a new bell entry reaches the owner's browsers once; switches, dead browsers", async () => {
  const b = browser();
  const endpoint = "https://fcm.googleapis.com/fcm/send/device-2";
  assert.equal((await call("pushDevice", "staff", { action: "register", subscription: { endpoint, keys: b.keys } })).statusCode, 200);
  const svc = createPushService({ pool: db.pool, env: pushEnv, fetchImpl: pushFetch });
  const bell = (id, type = "client_reply", extra = "") => db.pool.query(
    `INSERT INTO staff_notifications (id, user_id, sub_account_id, sub_account_name, agency_id, type, title, body, link${extra ? ", created_at" : ""}) VALUES ($1, 'staff', 'S1', 'Sub One', 'A1', $2, 'Asha replied', 'Thanks!', '/account/S1/conversations'${extra ? `, ${extra}` : ""})`,
    [id, type],
  );
  await bell("n-old", "client_reply", "now() - interval '2 hours'"); // older than an hour: never pushed
  await bell("n1");
  pushCalls.length = 0;
  assert.equal(await svc.runOnce(), 1);
  assert.equal(await svc.runOnce(), 0, "pushed once");
  assert.equal(pushCalls.length, 1);
  const msg = decryptPush(pushCalls[0].opts.body, b.ua, b.authSecret);
  assert.equal(msg.data.title, "Asha replied");
  assert.equal(msg.data.body, "Sub One · Thanks!");
  assert.equal(msg.data.link, "/account/S1/conversations");
  assert.equal(msg.data.tag, "nirantar-n1");

  // the person's push switch for messages is off: nothing is sent
  await db.pool.query(`UPDATE users SET data = data || '{"notifications":{"push_messages":false}}'::jsonb WHERE id = 'staff'`);
  await bell("n2");
  pushCalls.length = 0;
  assert.equal(await svc.runOnce(), 1);
  assert.equal(pushCalls.length, 0);
  assert.equal((await svc.sendForNotification({ id: "x", user_id: "staff", type: "missed_call" })).skipped, "type_off");
  await db.pool.query(`UPDATE users SET data = data - 'notifications' WHERE id = 'staff'`);

  // the push service says the browser is gone: its subscription is removed
  const dead = browser();
  await call("pushDevice", "staff", { action: "register", subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/gone", keys: dead.keys } });
  await bell("n3", "new_lead");
  assert.equal(await svc.runOnce(), 1);
  const { rows } = await db.pool.query("SELECT endpoint FROM push_subscriptions WHERE user_id = 'staff' ORDER BY endpoint");
  assert.deepEqual(rows.map((r) => r.endpoint), [endpoint]);
  // without VAPID keys nothing is claimed
  const off = createPushService({ pool: db.pool, env: {}, fetchImpl: pushFetch });
  await bell("n4");
  assert.equal(await off.runOnce(), 0);
  assert.equal((await off.sendForNotification({ id: "n4", user_id: "staff", type: "new_lead" })).skipped, "not_configured");
});

/* ---- platformHealth, agencyAffiliate ---------------------------------------------------------------------------- */

test("platformHealth: platform admins only; every part answers", async () => {
  assert.equal((await call("platformHealth", "agencyOwner")).statusCode, 403);
  const r = await call("platformHealth", "platform");
  assert.equal(r.statusCode, 200, r.body);
  const h = r.json();
  for (const k of ["checked_at", "config", "email", "sms", "webhooks", "reconciliation", "apps", "gst", "trial", "payments", "ai"]) assert.ok(k in h, k);
  assert.deepEqual(h.config, { maintenance: false, signups_open: true });
  assert.equal(h.email.provider === "ses" || h.email.provider === null, true);
  assert.equal(typeof h.sms.platform_default, "boolean");
  assert.equal(h.webhooks.scanned, 0);
  assert.equal(h.reconciliation, null);
  assert.equal(h.apps.meta.configured, false);
  assert.ok(!JSON.stringify(h).includes(KEY));
});

test("agencyAffiliate: the owner's code (made once) and the agencies it brought in", async () => {
  const a = await call("agencyAffiliate", "agencyOwner", { action: "get" });
  assert.equal(a.statusCode, 200, a.body);
  assert.match(a.json().code, /^[A-HJ-NP-Z2-9]{8}$/);
  assert.equal(a.json().link, `/signup?ref=${a.json().code}`);
  assert.equal(a.json().total, 0);
  await db.pool.query(`UPDATE agencies SET data = data || '{"referred_by_agency_id":"A1"}'::jsonb WHERE id = 'A2'`);
  const b = (await call("agencyAffiliate", "agencyOwner", {})).json();
  assert.equal(b.code, a.json().code);
  assert.equal(b.total, 1);
  assert.equal(b.active, 1);
  assert.equal(b.signups[0].agency_name, "Agency Two");
  assert.equal((await call("agencyAffiliate", "otherOwner", { agencyId: "A1" })).statusCode, 403);
  assert.equal((await call("agencyAffiliate", "staff", {})).statusCode, 403);
  assert.equal((await call("agencyAffiliate", "platform", { agencyId: "A1" })).json().code, a.json().code);
  assert.equal((await call("agencyAffiliate", "agencyOwner", { action: "delete" })).statusCode, 400);
});

/* ---- Media Storage zip ------------------------------------------------------------------------------------------- */

test("mediaZip: a signed link streams the chosen files and folders as a zip", async () => {
  const put = async (id, name, folder, body, acc = "S1") => {
    const path = `accounts/${acc}/media/${folder}/${id}_${name.replace(/\s/g, "_")}`;
    await S.writeBuffer(files, path, Buffer.from(body));
    await db.pool.query("INSERT INTO media_files (id, sub_account_id, name, folder, storage_path, size) VALUES ($1, $2, $3, $4, $5, $6)", [id, acc, name, folder, path, body.length]);
  };
  await db.pool.query("INSERT INTO media_folders (id, sub_account_id, name, parent) VALUES ('fA', 'S1', 'Brochures', 'root'), ('fB', 'S1', 'Old', 'fA')");
  await put("m1", "logo.txt", "root", "LOGO");
  await put("m2", "logo.txt", "fA", "SECOND");
  await put("m3", "deep.txt", "fB", "DEEP");
  await db.pool.query("INSERT INTO media_files (id, sub_account_id, name, folder, storage_path, size) VALUES ('m4', 'S1', 'lost.txt', 'root', 'accounts/S1/media/root/lost.txt', 4)");
  await put("x1", "other.txt", "root", "NOPE", "S2");

  assert.equal((await call("mediaZip", "outsider", { accountId: "S1", fileIds: ["m1"] })).statusCode, 403);
  assert.equal((await call("mediaZip", "staff", { accountId: "S1" })).statusCode, 400);
  const r = await call("mediaZip", "staff", { accountId: "S1", fileIds: ["m1", "m4", "x1"], folderIds: ["fA"] });
  assert.equal(r.statusCode, 200, r.body);
  const z = r.json();
  assert.equal(z.files, 3);
  assert.deepEqual(z.missing, ["lost.txt"]);
  assert.match(z.file_name, /^Media-\d{4}-\d{2}-\d{2}\.zip$/);
  assert.ok(z.url.startsWith(`${API}/v1/media-zips/`));
  const path = z.url.slice(API.length);
  const dl = await app.inject({ method: "GET", url: path });
  assert.equal(dl.statusCode, 200, dl.body);
  assert.equal(dl.headers["content-type"], "application/zip");
  assert.equal(Number(dl.headers["content-length"]), dl.rawPayload.length);
  assert.equal(dl.rawPayload.length, z.size_bytes);
  const out = readStoredZip(dl.rawPayload);
  assert.deepEqual(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.toString()])), { "logo.txt": "LOGO", "Brochures/logo.txt": "SECOND", "Brochures/Old/deep.txt": "DEEP" });
  assert.equal((await app.inject({ method: "GET", url: path.replace(/sig=[^&]+/, "sig=AAAA") })).statusCode, 403);
  // one folder: the zip is named after it
  const one = (await call("mediaZip", "staff", { accountId: "S1", folderIds: ["fB"] })).json();
  assert.equal(one.file_name, "Old.zip");
  assert.equal(zipSize([{ name: "a", size: 3 }]), 30 + 1 + 3 + 16 + 46 + 1 + 22);
});

/* ---- inbound e-mail ---------------------------------------------------------------------------------------------- */

const rawMail = ({ from = "Asha <asha@example.test>", to, subject = "Re: Your visit", id = "<r1@example.test>", body = "Thanks, sounds good." }) => Buffer.from(
  `From: ${from}\r\nTo: ${to}\r\nSubject: ${subject}\r\nMessage-ID: ${id}\r\nDate: ${new Date().toUTCString()}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${body}\r\n`,
);

test("workspace e-mail carries a reply+ address; the answer comes back through SES receiving (SNS + S3)", async () => {
  const sent = await app.inject({ method: "POST", url: "/v1/accounts/S1/messages/email", headers: auth("staff"), payload: { to: "asha@example.test", subject: "Your visit", text: "See you", contactId: contacts.asha } });
  assert.equal(sent.statusCode, 201, sent.body);
  const replyTo = transport.sent.at(-1).replyTo;
  const token = H.replyRouteToken("S1", contacts.asha, "route-secret");
  assert.equal(replyTo, `reply+${token}@in.example.test`);
  assert.equal(sent.json().message.reply_to || sent.json().message.data?.reply_to || replyTo, replyTo);

  const hook = (payload) => app.inject({ method: "POST", url: "/hooks/ses-inbound", headers: { "content-type": "text/plain; charset=UTF-8" }, payload: JSON.stringify(payload) });
  const received = (extra = {}) => ({
    notificationType: "Received",
    mail: { messageId: "ses-1", source: "asha@example.test", destination: [replyTo], commonHeaders: { from: ["Asha <asha@example.test>"] }, timestamp: new Date().toISOString() },
    receipt: { recipients: [replyTo], spamVerdict: { status: "PASS" }, virusVerdict: { status: "PASS" }, dkimVerdict: { status: "PASS" }, action: { type: "S3", bucketName: "inbound-mail", objectKey: "mail/ses-1" } },
    ...extra,
  });
  s3Objects["mail/ses-1"] = rawMail({ to: replyTo });
  // wrong topic, bad signature
  assert.equal((await hook({ ...snsPost(received()), TopicArn: "arn:aws:sns:ap-southeast-2:123456789012:other" })).statusCode, 403);
  assert.equal((await hook({ ...snsPost(received()), Signature: "AAAA" })).statusCode, 403);
  const r = await hook(snsPost(received()));
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().status, "stored");
  assert.deepEqual(s3Gets, ["inbound-mail/mail/ses-1"]);
  const [a] = await activitiesOf("S1", contacts.asha, "inbound");
  assert.equal(a.title, "Re: Your visit");
  assert.equal(a.body, "Thanks, sounds good.");
  assert.equal(a.data.email_provider, "ses");
  assert.equal(a.data.from_email, "asha@example.test");
  assert.equal(a.id, H.stableId("email_in", "S1:<r1@example.test>"));
  // SNS delivers again: one copy
  assert.equal((await hook(snsPost(received()))).json().status, "duplicate");
  // a bucket that is not ours is refused for good
  const other = await hook(snsPost(received({ mail: { ...received().mail, messageId: "ses-2" }, receipt: { ...received().receipt, action: { type: "S3", bucketName: "someone-else", objectKey: "x" } } })));
  assert.equal(other.json().status, "refused");
  // spam is dropped; mail for another domain is ignored
  assert.equal((await hook(snsPost(received({ mail: { ...received().mail, messageId: "ses-3" }, receipt: { ...received().receipt, spamVerdict: { status: "FAIL" } } })))).json().status, "spam");
  assert.equal((await hook(snsPost(received({ mail: { ...received().mail, messageId: "ses-4", destination: ["x@else.test"] }, receipt: { ...received().receipt, recipients: ["x@else.test"] } })))).json().status, "not_our_domain");
  // subscription confirmation: only the SNS host of the topic's region
  const confirm = (url) => hook(snsPost(received(), { Type: "SubscriptionConfirmation", Token: "tok", SubscribeURL: url, Message: "confirm" }));
  assert.equal((await confirm(`https://sns.ap-southeast-2.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${TOPIC_IN}&Token=tok`)).json().status, "subscribed");
  assert.equal((await confirm("https://evil.test/?Action=ConfirmSubscription")).statusCode, 400);
});

test("SES receiving with the message in the notification; an old reply address (no route row) is found from the sender", async () => {
  // a reply to mail the Cloud Functions sent: the token was never stored on the VPS
  const token = H.replyRouteToken("S1", contacts.ben, "route-secret");
  const to = `reply+${token}@in.example.test`;
  const msg = {
    notificationType: "Received",
    mail: { messageId: "ses-10", source: "ben@example.test", destination: [to], commonHeaders: { from: ["ben@example.test"] }, timestamp: new Date().toISOString() },
    receipt: { recipients: [to], spamVerdict: { status: "PASS" }, virusVerdict: { status: "PASS" }, dmarcVerdict: { status: "FAIL" }, action: { type: "SNS", encoding: "BASE64" } },
    content: rawMail({ from: "ben@example.test", to, id: "<b1@example.test>", body: "Old thread answer" }).toString("base64"),
  };
  const r = await app.inject({ method: "POST", url: "/hooks/ses-inbound", headers: { "content-type": "text/plain" }, payload: JSON.stringify(snsPost(msg)) });
  assert.equal(r.json().status, "stored", r.body);
  const [a] = await activitiesOf("S1", contacts.ben, "inbound");
  assert.equal(a.body, "Old thread answer");
  assert.equal(a.data.sender_verified, false);
  assert.equal((await db.pool.query("SELECT contact_id FROM email_reply_routes WHERE token = $1", [token])).rows[0].contact_id, contacts.ben);
});

test("SendGrid Inbound Parse: ?key= required; stored in the reply route's conversation", async () => {
  const token = H.replyRouteToken("S1", contacts.asha, "route-secret");
  const boundary = "XyZ";
  const part = (name, value) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const body = Buffer.from(
    part("from", "Asha <asha@example.test>") + part("to", `reply+${token}@in.example.test`) + part("subject", "Parse reply") + part("text", "Via parse")
    + part("headers", "Message-ID: <p1@example.test>\nDate: x") + part("envelope", JSON.stringify({ to: [`reply+${token}@in.example.test`], from: "asha@example.test" }))
    + `--${boundary}\r\nContent-Disposition: form-data; name="attachment1"; filename="note.txt"\r\nContent-Type: text/plain\r\n\r\nfile body\r\n--${boundary}--\r\n`,
  );
  const post = (key) => app.inject({ method: "POST", url: `/hooks/email-inbound${key ? `?key=${key}` : ""}`, headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, payload: body });
  assert.equal((await post("wrong")).statusCode, 403);
  const r = await post("hook-key");
  assert.equal(r.statusCode, 200, r.body);
  const a = (await activitiesOf("S1", contacts.asha, "inbound")).find((x) => x.title === "Parse reply");
  assert.ok(a);
  assert.equal(a.data.email_provider, "inbound_parse");
  assert.equal(a.data.attachments.length, 1);
  assert.match(a.data.attachments[0].path, /^accounts\/S1\/conversations\/inbound\//);
  assert.equal((await S.readBuffer(files, a.data.attachments[0].path)).toString(), "file body");
  assert.equal((await post("hook-key")).body, "ok", "a second delivery stores nothing new");
  assert.equal((await activitiesOf("S1", contacts.asha, "inbound")).filter((x) => x.title === "Parse reply").length, 1);
});

/* ---- SendGrid events ---------------------------------------------------------------------------------------------- */

test("SendGrid events: signed batches only; mapped onto the e-mail they concern", async () => {
  const sent = await app.inject({ method: "POST", url: "/v1/accounts/S1/messages/email", headers: auth("staff"), payload: { to: "ben@example.test", subject: "Hello", text: "x", contactId: contacts.ben } });
  const providerId = sent.json().id;
  const events = JSON.stringify([
    { event: "delivered", email: "ben@example.test", sg_event_id: "e1", sg_message_id: `${providerId}.filter0001`, timestamp: Math.floor(Date.now() / 1000) },
    { event: "processed", email: "ben@example.test", sg_event_id: "e0", sg_message_id: `${providerId}.filter0001`, timestamp: Math.floor(Date.now() / 1000) },
  ]);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = cryptoSign("sha256", Buffer.concat([Buffer.from(ts), Buffer.from(events)]), { key: sg.privateKey, dsaEncoding: "der" }).toString("base64");
  const post = (headers) => app.inject({ method: "POST", url: "/hooks/sendgrid-events", headers: { "content-type": "application/json", ...headers }, payload: events });
  assert.equal((await post({})).statusCode, 403);
  assert.equal((await post({ "x-twilio-email-event-webhook-signature": sig, "x-twilio-email-event-webhook-timestamp": String(Number(ts) - 3600) })).statusCode, 403);
  const r = await post({ "x-twilio-email-event-webhook-signature": sig, "x-twilio-email-event-webhook-timestamp": ts });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().received, 2);
  assert.equal(r.json().ignored, 1);
  const { rows } = await db.pool.query("SELECT provider, kind, outcome FROM email_events WHERE provider = 'sendgrid'");
  assert.deepEqual(rows.map((x) => [x.kind, x.outcome]), [["delivered", "applied"]]);
  // a block is not a dead address; a drop of a bounced address is
  assert.equal(normalizeSendgridEvent({ event: "bounce", type: "blocked", sg_event_id: "b" }).permanent, false);
  assert.equal(normalizeSendgridEvent({ event: "dropped", reason: "Bounced Address", sg_event_id: "d" }).permanent, true);
  assert.equal(normalizeSendgridEvent({ event: "spamreport", sg_event_id: "s", sub_account_id: "S1" }).kind, "complaint");
});

/* ---- connected mailboxes ------------------------------------------------------------------------------------------ */

const box = createSecretBox(KEY);
async function connect(uid, provider, email, token = {}) {
  const id = `mb_${uid}_${provider}`;
  const sealed = box.seal(JSON.stringify({ refresh_token: "rt-1", access_token: "at-1", expires_at: Date.now() + 3600e3, ...token }));
  const scopes = provider === "google" ? ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/gmail.send"] : ["Mail.ReadWrite", "Mail.Send"];
  await db.pool.query(
    `INSERT INTO email_mailboxes (id, user_id, provider, email, status, token_enc, scopes, is_default) VALUES ($1, $2, $3, $4, 'connected', $5, $6, true)
     ON CONFLICT (id) DO UPDATE SET status = 'connected', token_enc = EXCLUDED.token_enc, last_error = NULL, sync_cursor = NULL, last_synced_at = NULL`,
    [id, uid, provider, email, sealed, scopes],
  );
  return id;
}

test("composer: a connected Gmail sends the e-mail (From = the mailbox, no reply+ address); transport workspace keeps SES", async () => {
  await connect("subAdmin", "google", "me@gmail.test");
  const r = await app.inject({ method: "POST", url: "/v1/accounts/S1/messages/email", headers: auth("subAdmin"), payload: { to: "asha@example.test", subject: "From my Gmail", html: "<p>Hello</p>", contactId: contacts.asha, senderName: "Sam" } });
  assert.equal(r.statusCode, 201, r.body);
  assert.equal(r.json().provider, "google");
  assert.equal(r.json().from, "me@gmail.test");
  const raw = Buffer.from(JSON.parse(google.sent.at(-1).opts.body).raw, "base64url").toString();
  assert.match(raw, /^From: "Sam" <me@gmail\.test>\r\n/);
  assert.match(raw, /To: asha@example\.test/);
  assert.doesNotMatch(raw, /reply\+/);
  assert.equal(google.sent.at(-1).opts.headers.authorization, "Bearer at-1");
  const out = (await activitiesOf("S1", contacts.asha, "outbound")).at(-1);
  assert.equal(out.data.email_provider, "google");
  assert.equal(out.data.mailbox_id, "mb_subAdmin_google");

  const before = transport.sent.length;
  const ws = await app.inject({ method: "POST", url: "/v1/accounts/S1/messages/email", headers: auth("subAdmin"), payload: { to: "asha@example.test", subject: "Workspace", text: "x", contactId: contacts.asha, transport: "workspace" } });
  assert.equal(ws.json().provider, "ses");
  assert.equal(transport.sent.length, before + 1);
  // a chosen provider that is not connected is refused
  const no = await app.inject({ method: "POST", url: "/v1/accounts/S1/messages/email", headers: auth("subAdmin"), payload: { to: "asha@example.test", subject: "x", text: "x", mailboxProvider: "microsoft" } });
  assert.equal(no.statusCode, 412, no.body);
});

test("mailbox tokens: refreshed when expired (rotated refresh token kept); a revoked grant asks to reconnect", async () => {
  await connect("subAdmin", "google", "me@gmail.test", { access_token: "old", expires_at: Date.now() - 1000 });
  google.tokenAnswer = { status: 200, body: { access_token: "new-at", refresh_token: "rt-2", expires_in: 3600 } };
  const r = await app.inject({ method: "POST", url: "/v1/accounts/S1/messages/email", headers: auth("subAdmin"), payload: { to: "asha@example.test", subject: "Refreshed", text: "x" } });
  assert.equal(r.statusCode, 201, r.body);
  assert.equal(google.sent.at(-1).opts.headers.authorization, "Bearer new-at");
  const tokenCall = mailCalls.filter((c) => c.url.includes("oauth2.googleapis.com/token")).at(-1);
  assert.equal(new URLSearchParams(String(tokenCall.opts.body)).get("refresh_token"), "rt-1");
  const stored = JSON.parse(box.open((await db.pool.query("SELECT token_enc FROM email_mailboxes WHERE id = 'mb_subAdmin_google'")).rows[0].token_enc));
  assert.equal(stored.refresh_token, "rt-2");

  await connect("subAdmin", "google", "me@gmail.test", { access_token: "old", expires_at: Date.now() - 1000 });
  google.tokenAnswer = { status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } };
  const bad = await app.inject({ method: "POST", url: "/v1/accounts/S1/messages/email", headers: auth("subAdmin"), payload: { to: "asha@example.test", subject: "x", text: "x", mailboxProvider: "google" } });
  assert.equal(bad.statusCode, 412, bad.body);
  assert.match(bad.json().error.message, /Reconnect it from My Profile/);
  const row = (await db.pool.query("SELECT status, last_error FROM email_mailboxes WHERE id = 'mb_subAdmin_google'")).rows[0];
  assert.equal(row.status, "error");
  const list = (await call("listMailboxConnections", "subAdmin")).json().connections.find((c) => c.provider === "google");
  assert.equal(list.status, "needs_reauth");
  google.tokenAnswer = null;
});

test("Outlook: sendMail with saveToSentItems; attachments over 3 MB refused", async () => {
  await connect("staff", "microsoft", "me@outlook.test");
  const mail = createMailboxMail({ pool: db.pool, cfg: mbCfg, fetchImpl: mailboxFetch });
  const row = await mail.resolve("staff");
  assert.equal(row.provider, "microsoft");
  const r = await mail.send(row, { to: "asha@example.test", subject: "Hi", text: "Hello", headers: { "X-Campaign": "c1", "List-Unsubscribe": "<x>" } });
  assert.deepEqual([r.provider, r.from, r.id], ["microsoft", "me@outlook.test", "req-1"]);
  const payload = JSON.parse(graph.sent.at(-1).opts.body);
  assert.equal(payload.saveToSentItems, true);
  assert.deepEqual(payload.message.toRecipients, [{ emailAddress: { address: "asha@example.test" } }]);
  assert.deepEqual(payload.message.internetMessageHeaders, [{ name: "X-Campaign", value: "c1" }]);
  await assert.rejects(mail.send(row, { to: "a@b.test", subject: "x", text: "x", attachments: [{ filename: "big.bin", data: Buffer.alloc(3 * 1024 * 1024 + 1) }] }), /3 MB/);
  await db.pool.query("UPDATE email_mailboxes SET status = 'disconnected' WHERE id = 'mb_staff_microsoft'");
});

test("workflow e-mail: the owner's mailbox when they have one, else the e-mail service", async () => {
  const calls = [];
  const email = { idempotent: true, send: async (m) => { calls.push(["service", m]); return { id: "s1", from: "ws@x.test", provider: "ses" }; } };
  const mail = { resolve: async (uid, p) => { if (p === "microsoft") throw new Error("not connected"); return uid === "u1" ? { id: "mb", provider: "google", email: "u1@g.test" } : null; }, send: async (row, m) => { calls.push(["mailbox", m]); return { id: "g1", from: row.email, provider: "google" }; } };
  const svc = withMailboxSender(email, mail);
  assert.equal(svc.idempotent, true);
  assert.equal((await svc.send({ to: "a@x.test", subject: "s", text: "t", mailboxOwner: "u1" })).provider, "google");
  assert.equal((await svc.send({ to: "a@x.test", subject: "s", text: "t", mailboxOwner: "u2" })).provider, "ses");
  assert.equal((await svc.send({ to: "a@x.test", subject: "s", text: "t", mailboxOwner: "u1", transport: "ses" })).provider, "ses");
  assert.equal((await svc.send({ to: "a@x.test", subject: "s", text: "t", mailboxOwner: "u1", mailboxProvider: "microsoft" })).provider, "ses", "a chosen mailbox that is gone falls back");
  assert.equal(calls.filter(([k]) => k === "service").every(([, m]) => !("mailboxOwner" in m)), true);
});

test("Gmail inbox sync: first run (last day + historyId), then history from the cursor; only contacts the owner can open", async () => {
  const id = await connect("subAdmin", "google", "me@gmail.test");
  google.messages.g1 = gmailMessage("g1", "Asha <asha@example.test>", "Question", "Is it open on Sunday?");
  const sync = createMailboxSync({ pool: db.pool, cfg: mbCfg, fetchImpl: mailboxFetch });
  assert.equal(sync.enabled, true);
  assert.equal(await sync.runOnce(), 1);
  let row = (await db.pool.query("SELECT sync_cursor, last_synced_at, sync_lease_until FROM email_mailboxes WHERE id = $1", [id])).rows[0];
  assert.equal(row.sync_cursor, "100");
  assert.ok(row.last_synced_at);
  assert.equal(row.sync_lease_until, null);
  const a = (await activitiesOf("S1", contacts.asha, "inbound")).find((x) => x.title === "Question");
  assert.ok(a, "stored in S1");
  assert.equal(a.data.email_provider, "google");
  assert.equal(a.data.mailbox_id, id);
  assert.equal((await activitiesOf("S2", contacts.asha2, "inbound")).length, 0, "S2 is not the owner's");
  assert.equal(await sync.runOnce(), 0, "not due for 2 minutes");

  // second run: history from the cursor; own mail and strangers are skipped; a deleted message is fine
  google.messages.g2 = gmailMessage("g2", "ben@example.test", "Second", "Another one");
  google.messages.g3 = gmailMessage("g3", "stranger@nowhere.test", "Spam", "x");
  google.messages.g4 = gmailMessage("g4", "me@gmail.test", "Mine", "x");
  google.history = { body: { history: [{ id: "105", messagesAdded: [{ message: { id: "g2", labelIds: ["INBOX"] } }, { message: { id: "g3", labelIds: ["INBOX"] } }] }, { id: "106", messagesAdded: [{ message: { id: "g4", labelIds: ["INBOX"] } }, { message: { id: "g9", labelIds: ["INBOX"] } }, { message: { id: "g5", labelIds: ["SENT"] } }] }], historyId: "110" } };
  await db.pool.query("UPDATE email_mailboxes SET last_synced_at = now() - interval '5 minutes' WHERE id = $1", [id]);
  assert.equal(await sync.runOnce(), 1);
  row = (await db.pool.query("SELECT sync_cursor FROM email_mailboxes WHERE id = $1", [id])).rows[0];
  assert.equal(row.sync_cursor, "110");
  const historyCall = mailCalls.filter((c) => c.url.includes("/history?")).at(-1).url;
  assert.match(historyCall, /startHistoryId=100/);
  assert.ok((await activitiesOf("S1", contacts.ben, "inbound")).some((x) => x.title === "Second"));
  assert.equal(mailCalls.some((c) => c.url.includes("/messages/g5?")), false, "sent mail is not read");

  // an expired history id starts again like a first run
  google.history = { status: 404, body: { error: { message: "Requested entity was not found." } } };
  await db.pool.query("UPDATE email_mailboxes SET last_synced_at = now() - interval '5 minutes' WHERE id = $1", [id]);
  assert.equal(await sync.runOnce(), 1);
  assert.equal((await db.pool.query("SELECT sync_cursor FROM email_mailboxes WHERE id = $1", [id])).rows[0].sync_cursor, "100");
  assert.equal((await activitiesOf("S1", contacts.asha, "inbound")).filter((x) => x.title === "Question").length, 1, "deduped by Message-ID");
  google.history = null;
  // MAILBOX_SYNC_ENABLED=false switches the job off
  assert.equal(createMailboxSync({ pool: db.pool, cfg: mailboxConfig({ ...mailboxEnv, MAILBOX_SYNC_ENABLED: "false" }), fetchImpl: mailboxFetch }).enabled, false);
  await db.pool.query("UPDATE email_mailboxes SET status = 'disconnected' WHERE id = $1", [id]);
});

test("Outlook inbox sync: Graph delta link as the cursor", async () => {
  const id = await connect("agencyOwner", "microsoft", "boss@outlook.test");
  graph.delta = {
    value: [
      { id: "o1", internetMessageId: "<o1@x.test>", subject: "From Outlook", from: { emailAddress: { address: "Ben@Example.test" } }, toRecipients: [{ emailAddress: { address: "boss@outlook.test" } }], receivedDateTime: new Date().toISOString(), body: { contentType: "text", content: "Hello boss" } },
      { id: "o2", "@removed": { reason: "deleted" } },
    ],
    "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=abc",
  };
  const sync = createMailboxSync({ pool: db.pool, cfg: mbCfg, fetchImpl: mailboxFetch });
  assert.equal(await sync.runOnce(), 1);
  const row = (await db.pool.query("SELECT sync_cursor FROM email_mailboxes WHERE id = $1", [id])).rows[0];
  assert.equal(row.sync_cursor, graph.delta["@odata.deltaLink"]);
  const a = (await activitiesOf("S1", contacts.ben, "inbound")).find((x) => x.title === "From Outlook");
  assert.ok(a);
  assert.equal(a.body, "Hello boss");
  assert.equal(a.data.email_provider, "microsoft");
  const first = mailCalls.filter((c) => c.url.includes("/messages/delta")).at(-1);
  assert.match(decodeURIComponent(first.url), /\$filter=receivedDateTime ge /);
  assert.match(first.opts.headers.prefer, /outlook\.body-content-type="text"/);
  await db.pool.query("UPDATE email_mailboxes SET last_synced_at = now() - interval '5 minutes' WHERE id = $1", [id]);
  graph.delta = { value: [], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=def" };
  assert.equal(await sync.runOnce(), 1);
  assert.match(mailCalls.filter((c) => c.url.includes("/messages/delta")).at(-1).url, /deltatoken=abc/);
});

test("push switches: the same groups and rules as functions/src/push/prefs.js", async () => {
  const fb = require("../../functions/src/push/prefs.js");
  const { PUSH_GROUPS, pushBlockedReason, pushGroupOf } = await import("../src/push/index.js");
  assert.deepEqual(PUSH_GROUPS, fb.PUSH_GROUPS);
  for (const t of ["new_lead", "invoice_paid", "deal_won", "sms_in", "something_else", "task_due"]) assert.equal(pushGroupOf(t), fb.pushGroupOf(t), t);
  for (const u of [null, { status: "pending" }, { status: "active", notifications: { in_app: false } }, { status: "active", notifications: { push: false } }, { status: "active" }]) {
    assert.equal(pushBlockedReason(u, "new_lead"), fb.pushBlockedReason(u, "new_lead"));
  }
});
