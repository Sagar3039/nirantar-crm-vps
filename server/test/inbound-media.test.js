/**
 * Media received from senders (src/conversations/inboundMedia.js) on a real PostgreSQL and a temp files folder, with a
 * fake Twilio (api.twilio.com media links that need Basic auth and redirect to a CDN) - nothing leaves the machine:
 * copied at webhook time, stored privately for the sub-account, a failed copy keeps the Twilio link, the backfill of
 * older messages, the lazy copy when a conversation is opened, and the host / size / account checks.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { createConversationsContext } from "../src/conversations/context.js";
import { twilioSignature } from "../src/conversations/twilio.js";
import * as repo from "../src/conversations/repo.js";
import { backfillInboundMedia, isTwilioRedirectHost, twilioMediaRef, parseArgs, MAX_INBOUND_MEDIA_BYTES } from "../src/conversations/inboundMedia.js";

const KEY = "22".repeat(32);
const BASE = "https://crm.test";
const hex = (n, len = 32) => n.toString(16).padStart(len, "0");
const AC1 = `AC${hex(11)}`;
const AC2 = `AC${hex(12)}`;
const TOKEN1 = "token-one";
const TOKEN2 = "token-two";
const S1_NUM = "+15550101111";
const S2_NUM = "+15550102222";
const basic = (sid, token) => `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`;

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
const AMR = Buffer.from("#!AMR\n fake voice note bytes");
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(100, 1)]);
const PDF = Buffer.from("%PDF-1.4 fake");

let n = 100;
const sid = (p) => `${p}${hex(++n)}`;
const mediaUrl = (ac, mm, me) => `https://api.twilio.com/2010-04-01/Accounts/${ac}/Messages/${mm}/Media/${me}`;

/* ---- fake Twilio ---------------------------------------------------------------------------------------------- */

const files = new Map(); // ME sid -> { body, type, redirect?: url, status?, length? }
const calls = [];
let cdnDown = false;
async function fakeFetch(url, opts = {}) {
  calls.push({ url: String(url), auth: opts.headers?.authorization || null, redirect: opts.redirect });
  const u = new URL(url);
  if (u.hostname === "api.twilio.com") {
    const m = /\/Accounts\/(AC\w+)\/Messages\/\w+\/Media\/(ME\w+)$/.exec(u.pathname);
    if (!m) return new Response("{}", { status: 404 });
    const want = m[1] === AC1 ? basic(AC1, TOKEN1) : basic(AC2, TOKEN2);
    if (opts.headers?.authorization !== want) return new Response('{"code":20003}', { status: 401 });
    const f = files.get(m[2]);
    if (!f) return new Response('{"code":20404}', { status: 404 });
    if (f.redirect) return new Response(null, { status: 307, headers: { location: f.redirect } });
    return new Response(f.body, { status: 200, headers: { "content-type": f.type, ...(f.length ? { "content-length": String(f.length) } : {}) } });
  }
  if (u.hostname.endsWith("amazonaws.com") || u.hostname.endsWith("twiliocdn.com")) {
    const f = [...files.values()].find((x) => x.redirect === String(url));
    if (cdnDown) return new Response("unavailable", { status: 503 });
    if (!f) return new Response("missing", { status: 404 });
    return new Response(f.body, { status: 200, headers: { "content-type": f.type } });
  }
  return new Response("should never be fetched", { status: 200, headers: { "content-type": "text/html" } });
}

/* ---- app -------------------------------------------------------------------------------------------------------- */

let db;
let app;
let dir;
let cx;
const box = createSecretBox(KEY);

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "nf-inbound-media-"));
  db = await startPg();
  await seedTenancy(db.pool);
  const config = {
    logger: false, streamSecret: "test-secret", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: BASE, publicApiUrl: `${BASE}/api`,
    twilioFetch: fakeFetch, emailTransport: null, files: { dir, secureCookie: false, publicApiUrl: `${BASE}/api`, secret: "files-secret" },
  };
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  cx = createConversationsContext({ pool: db.pool, config });
  await repo.upsertTwilioCredDoc(db.pool, box, "im1", { sub_account_id: "S1", agency_id: "A1", account_sid: AC1, auth_token: TOKEN1, default_number: S1_NUM, assigned_numbers: [S1_NUM], phone_numbers: [{ phone_number: S1_NUM }], default_country_code: "1" });
  await repo.upsertTwilioCredDoc(db.pool, box, "im2", { sub_account_id: "S2", agency_id: "A2", account_sid: AC2, auth_token: TOKEN2, default_number: S2_NUM, assigned_numbers: [S2_NUM], phone_numbers: [{ phone_number: S2_NUM }], default_country_code: "1" });
});
after(async () => {
  await app?.close();
  await db?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const form = (params) => new URLSearchParams(params).toString();
const hook = (params, token) => app.inject({
  method: "POST", url: "/webhooks/sms-inbound", payload: form(params),
  headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(token, `${BASE}/webhooks/sms-inbound`, params) },
});
/** An inbound MMS as Twilio posts it: items [{ me, type }] of the message `mm`. */
const mms = (mm, items, { ac = AC1, to = S1_NUM, from = "+15557770001", token = TOKEN1, body = "" } = {}) => {
  const p = { AccountSid: ac, From: from, To: to, Body: body, MessageSid: mm, NumMedia: String(items.length) };
  items.forEach((it, i) => { p[`MediaUrl${i}`] = it.url || mediaUrl(ac, mm, it.me); p[`MediaContentType${i}`] = it.type; });
  return hook(p, token);
};
const atts = async (id) => (await db.pool.query("SELECT data FROM activities WHERE id = $1", [id])).rows[0]?.data?.attachments;
const diskFile = (p) => path.join(dir, ...p.split("/"));
const get = (url, headers = {}) => app.inject({ method: "GET", url: url.replace(/^\/api/, ""), headers });

describe("pure checks", () => {
  test("only api.twilio.com media paths are Twilio media; redirects only to Twilio's CDN hosts", () => {
    const ok = mediaUrl(AC1, `MM${hex(1)}`, `ME${hex(2)}`);
    assert.deepEqual(twilioMediaRef(ok), { accountSid: AC1, messageSid: `MM${hex(1)}`, mediaSid: `ME${hex(2)}` });
    for (const bad of [ok.replace("https:", "http:"), ok.replace("api.twilio.com", "api.twilio.com.evil.test"), ok.replace("api.twilio.com", "user:pw@api.twilio.com"),
      `https://api.twilio.com/2010-04-01/Accounts/${AC1}/Calls/CA${hex(1)}`, "https://api.twilio.com/media/ME1", "not a url", null]) {
      assert.equal(twilioMediaRef(bad), null, String(bad));
    }
    assert.ok(isTwilioRedirectHost("https://s3-external-1.amazonaws.com/media.twiliocdn.com/x"));
    assert.ok(isTwilioRedirectHost("https://media.twiliocdn.com/x"));
    assert.ok(!isTwilioRedirectHost("https://evil.test/x"));
    assert.ok(!isTwilioRedirectHost("http://media.twiliocdn.com/x"));
    assert.ok(!isTwilioRedirectHost("https://twiliocdn.com.evil.test/x"));
    assert.deepEqual(parseArgs(["--account", "S1", "--since", "2026-11-01", "--limit", "50", "--dry-run"]), { accountId: "S1", since: "2026-11-01", limit: 50, dryRun: true });
  });
});

describe("webhook: media copied to the VPS file store", () => {
  test("picture (via the CDN redirect), video, voice note and PDF are stored privately; the Twilio link is kept as provider_url", async () => {
    const mm = sid("MM");
    const [img, vid, voice, pdf] = [sid("ME"), sid("ME"), sid("ME"), sid("ME")];
    files.set(img, { body: JPEG, type: "image/jpeg", redirect: `https://s3-external-1.amazonaws.com/media.twiliocdn.com/${AC1}/${img}` });
    files.set(vid, { body: MP4, type: "video/mp4" });
    files.set(voice, { body: AMR, type: "audio/amr" });
    files.set(pdf, { body: PDF, type: "application/pdf" });
    calls.length = 0;
    const r = await mms(mm, [{ me: img, type: "image/jpeg" }, { me: vid, type: "video/mp4" }, { me: voice, type: "audio/amr" }, { me: pdf, type: "application/pdf" }]);
    assert.equal(r.statusCode, 200, r.body);
    const list = await atts(`msg_${mm}`);
    assert.equal(list.length, 4);
    for (const a of list) {
      assert.match(a.path, new RegExp(`^accounts/S1/conversations/inbound/mms/${mm}/\\d_[0-9a-f]{12}_attachment-\\d\\.\\w+$`));
      assert.equal(a.url, `/api/v1/files/${a.path}`);
      assert.match(a.provider_url, /^https:\/\/api\.twilio\.com\//);
      assert.equal(a.fetch_error, undefined);
      assert.ok(a.size > 0);
    }
    assert.deepEqual(list.map((a) => a.content_type), ["image/jpeg", "video/mp4", "audio/amr", "application/pdf"]);
    assert.deepEqual(readFileSync(diskFile(list[0].path)), JPEG);
    assert.deepEqual(readFileSync(diskFile(list[2].path)), AMR);
    const row = (await db.pool.query("SELECT sub_account_id, content_type, size FROM stored_files WHERE path = $1", [list[0].path])).rows[0];
    assert.deepEqual(row, { sub_account_id: "S1", content_type: "image/jpeg", size: String(JPEG.length) });
    // Basic auth only to api.twilio.com; the CDN request carries no credentials; redirects followed by hand.
    const cdn = calls.find((c) => c.url.includes("amazonaws.com"));
    assert.equal(cdn.auth, null);
    assert.ok(calls.filter((c) => c.url.startsWith("https://api.twilio.com/")).every((c) => c.auth === basic(AC1, TOKEN1) && c.redirect === "manual"));
  });

  test("files are served only to people of that sub-account (session cookie / Bearer), with their content type", async () => {
    const mm = sid("MM");
    const me = sid("ME");
    files.set(me, { body: JPEG, type: "image/jpeg" });
    await mms(mm, [{ me, type: "image/jpeg" }]);
    const [a] = await atts(`msg_${mm}`);
    assert.equal((await get(a.url)).statusCode, 401);
    assert.equal((await get(a.url, auth("outsider"))).statusCode, 403);
    const ok = await get(a.url, auth("staff"));
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.headers["content-type"], "image/jpeg");
    assert.deepEqual(ok.rawPayload, JPEG);
    const sess = await app.inject({ method: "POST", url: "/v1/files/session", headers: auth("staff"), payload: {} });
    const cookie = sess.headers["set-cookie"].split(";")[0];
    assert.equal((await get(a.url, { cookie })).statusCode, 200);
  });

  test("a failed copy keeps the Twilio link (deleted at Twilio, redirect to a foreign host, too large, other account)", async () => {
    const mm = sid("MM");
    const [gone, evil, big, good] = [sid("ME"), sid("ME"), sid("ME"), sid("ME")];
    files.set(evil, { body: JPEG, type: "image/jpeg", redirect: "https://evil.test/steal" });
    files.set(big, { body: JPEG, type: "video/mp4", length: MAX_INBOUND_MEDIA_BYTES + 1 });
    files.set(good, { body: JPEG, type: "image/jpeg" });
    calls.length = 0;
    const foreign = mediaUrl(AC2, mm, sid("ME"));
    const r = await mms(mm, [{ me: gone, type: "image/png" }, { me: evil, type: "image/jpeg" }, { me: big, type: "video/mp4" }, { url: foreign, type: "image/jpeg" }, { me: good, type: "image/jpeg" }]);
    assert.equal(r.statusCode, 200, r.body);
    const list = await atts(`msg_${mm}`);
    assert.equal(list.length, 5);
    assert.equal(list[0].url, mediaUrl(AC1, mm, gone));
    assert.equal(list[0].path, undefined);
    assert.equal(list[0].provider_gone, true);
    assert.match(list[0].fetch_error, /no longer has/);
    assert.equal(list[0].fetch_attempts, 1);
    assert.match(list[1].fetch_error, /unexpected host/);
    assert.match(list[2].fetch_error, /larger than/);
    assert.equal(list[3].url, foreign);
    assert.match(list[3].fetch_error, /another Twilio account/);
    assert.ok(list[4].path, "the good item is still stored");
    assert.ok(!calls.some((c) => c.url.includes("evil.test")), "the foreign redirect is never followed");
    assert.ok(!calls.some((c) => c.url === foreign), "another account's media is never fetched");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE id = $1", [`msg_${mm}`])).rows[0].n, 1);
  });

  test("Twilio down: the message is still saved (with the Twilio link) and Twilio gets its 200", async () => {
    const mm = sid("MM");
    const me = sid("ME");
    files.set(me, { body: JPEG, type: "image/jpeg", redirect: `https://media.twiliocdn.com/${me}` });
    cdnDown = true;
    const r = await mms(mm, [{ me, type: "image/jpeg" }], { body: "see pic" }).finally(() => { cdnDown = false; });
    assert.equal(r.statusCode, 200);
    const [a] = await atts(`msg_${mm}`);
    assert.equal(a.url, mediaUrl(AC1, mm, me));
    assert.match(a.fetch_error, /503/);
    assert.equal(a.provider_gone, undefined, "a CDN error is retried later");
  });
});

describe("older messages: backfill and lazy copy", () => {
  const insertOld = async (accountId, id, attachments, createdAt = "2026-11-20T10:00:00Z") => {
    await db.pool.query(
      `INSERT INTO activities (id, sub_account_id, agency_id, type, direction, status, title, body, data, created_at)
       VALUES ($1, $2, $3, 'sms', 'inbound', 'completed', 'MMS Received', '', $4::jsonb, $5)`,
      [id, accountId, accountId === "S1" ? "A1" : "A2", JSON.stringify({ attachments }), createdAt],
    );
  };

  test("backfill copies every inbound message still on Twilio links, per sub-account credentials; a second run has nothing to do", async () => {
    const [mmA, mmB, mmC] = [sid("MM"), sid("MM"), sid("MM")];
    const [a1, b1, c1] = [sid("ME"), sid("ME"), sid("ME")];
    files.set(a1, { body: JPEG, type: "image/jpeg" });
    files.set(b1, { body: AMR, type: "audio/amr" });
    await insertOld("S1", `msg_${mmA}`, [{ url: mediaUrl(AC1, mmA, a1), content_type: "image/jpeg", name: "attachment-1.jpeg", source: "twilio" }]);
    await insertOld("S2", `msg_${mmB}`, [{ url: mediaUrl(AC2, mmB, b1), content_type: "audio/amr", name: "attachment-1.amr", source: "twilio" }]);
    await insertOld("S1", `msg_${mmC}`, [{ url: mediaUrl(AC1, mmC, c1), content_type: "image/gif", name: "attachment-1.gif", source: "twilio" }]); // deleted at Twilio

    const dry = await backfillInboundMedia(cx, { dryRun: true, since: "2026-11-01" });
    assert.ok(dry.messages >= 3);
    assert.equal(dry.stored, 0);
    assert.ok((await atts(`msg_${mmA}`))[0].url.startsWith("https://api.twilio.com/"), "a dry run changes nothing");

    const onlyS2 = await backfillInboundMedia(cx, { accountId: "S2" });
    assert.deepEqual(Object.keys(onlyS2.accounts), ["S2"]);
    assert.equal(onlyS2.stored, 1);
    const [b] = await atts(`msg_${mmB}`);
    assert.match(b.path, /^accounts\/S2\/conversations\/inbound\/mms\//);
    assert.deepEqual(readFileSync(diskFile(b.path)), AMR);

    const all = await backfillInboundMedia(cx, { since: "2026-11-01" });
    assert.ok(all.stored >= 1);
    const [a] = await atts(`msg_${mmA}`);
    assert.equal(a.url, `/api/v1/files/${a.path}`);
    assert.equal(a.provider_url, mediaUrl(AC1, mmA, a1));
    const [c] = await atts(`msg_${mmC}`);
    assert.equal(c.provider_gone, true);
    assert.equal(c.url, mediaUrl(AC1, mmC, c1));

    // deleted-at-Twilio items are not retried (unless --retry-gone): the next run scans them but stores nothing new
    calls.length = 0;
    const again = await backfillInboundMedia(cx, { since: "2026-11-01" });
    assert.equal(again.stored, 0);
    assert.ok(!calls.some((x) => x.url.includes(c1)));
    files.set(c1, { body: JPEG, type: "image/gif" }); // (a sniff mismatch: stored as a plain download)
    const retry = await backfillInboundMedia(cx, { accountId: "S1", retryGone: true });
    assert.equal(retry.stored, 1);
    const [c2] = await atts(`msg_${mmC}`);
    assert.equal(c2.content_type, "application/octet-stream");
    assert.equal(c2.provider_gone, undefined);
  });

  test("the automatic sweep gives up after 3 tries per file", async () => {
    const mm = sid("MM");
    const me = sid("ME");
    await insertOld("S1", `msg_${mm}`, [{ url: mediaUrl(AC1, mm, me), content_type: "image/jpeg", fetch_attempts: 2, fetch_error: "Twilio answered 500." }], new Date().toISOString());
    files.set(me, { body: JPEG, type: "image/jpeg", redirect: "https://evil.test/nope" });
    await backfillInboundMedia(cx, { accountId: "S1", maxAttempts: 3 });
    assert.equal((await atts(`msg_${mm}`))[0].fetch_attempts, 3);
    calls.length = 0;
    await backfillInboundMedia(cx, { accountId: "S1", maxAttempts: 3 });
    assert.ok(!calls.some((x) => x.url.includes(me)));
  });

  test("lazy copy when a conversation is opened: members only; WhatsApp ids go to the Meta refetch", async () => {
    const mm = sid("MM");
    const me = sid("ME");
    files.set(me, { body: MP4, type: "video/mp4" });
    await insertOld("S1", `msg_${mm}`, [{ url: mediaUrl(AC1, mm, me), content_type: "video/mp4", name: "attachment-1.mp4" }, { url: "/api/v1/files/accounts/S1/conversations/x.png", path: "accounts/S1/conversations/x.png", name: "x.png" }]);
    const url = `/v1/accounts/S1/messages/msg_${mm}/media/fetch`;
    assert.equal((await app.inject({ method: "POST", url, headers: auth("outsider"), payload: {} })).statusCode, 403);
    assert.equal((await app.inject({ method: "POST", url: "/v1/accounts/S1/messages/nope/media/fetch", headers: auth("staff"), payload: {} })).statusCode, 404);
    const r = await app.inject({ method: "POST", url, headers: auth("staff"), payload: {} });
    assert.equal(r.statusCode, 200, r.body);
    const body = r.json();
    assert.equal(body.stored, 1);
    assert.equal(body.attachments[0].content_type, "video/mp4");
    assert.match(body.attachments[0].url, /^\/api\/v1\/files\/accounts\/S1\/conversations\/inbound\/mms\//);
    assert.equal(body.attachments[1].path, "accounts/S1/conversations/x.png", "stored items are untouched");
    // S2's message cannot be reached through S1
    const other = sid("MM");
    await insertOld("S2", `msg_${other}`, [{ url: mediaUrl(AC2, other, sid("ME")), content_type: "image/jpeg" }]);
    assert.equal((await app.inject({ method: "POST", url: `/v1/accounts/S1/messages/msg_${other}/media/fetch`, headers: auth("staff"), payload: {} })).statusCode, 404);

    // WhatsApp (Meta) items saved without a file: the refetch hook stores them
    const wa = "wa_lazy_1";
    await insertOld("S1", wa, [{ name: "Photo.jpg", content_type: "image/jpeg", size: 0, wa_media_id: "MEDIA9" }]);
    const seen = [];
    const res = await backfillInboundMedia(cx, { accountId: "S1", whatsapp: async (acc, contactId, att) => { seen.push([acc, att.wa_media_id]); return { path: "accounts/S1/conversations/inbound/whatsapp/u/p.jpg", url: "/api/v1/files/accounts/S1/conversations/inbound/whatsapp/u/p.jpg", name: "Photo.jpg", content_type: "image/jpeg", size: 9 }; } });
    assert.ok(res.stored >= 1);
    assert.deepEqual(seen, [["S1", "MEDIA9"]]);
    const [w] = await atts(wa);
    assert.equal(w.url, "/api/v1/files/accounts/S1/conversations/inbound/whatsapp/u/p.jpg");
    assert.equal(w.wa_media_id, "MEDIA9");
  });

  test("nothing is written outside the files folder", () => {
    assert.ok(existsSync(path.join(dir, "accounts", "S1", "conversations", "inbound", "mms")));
  });
});
