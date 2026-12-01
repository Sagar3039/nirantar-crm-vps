/**
 * Files / storage pieces that still pointed at Firebase (docs/vps/FIRESTORE_LEFTOVERS.md): conversation attachments in
 * the VPS file store (accepted by the send routes, signed for Twilio, mailed as real attachments), upload areas for
 * site images / per-contact conversation folders, storage usage numbers and the public countdown timer embed. Real
 * PostgreSQL, a temp files folder, fake Twilio and SES.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createFakeTransport } from "../src/email/transport.js";
import * as S from "../src/files/store.js";
import { providerMediaUrl, MEDIA_LINK_TTL_S } from "../src/conversations/context.js";
import { summarize, combine, kindOf } from "../src/files/usage.js";
import { timerConfig, safeHttpUrl } from "../src/records/countdownTimer.js";
import { upsertRecordDoc } from "../src/records/routes.js";

let db;
let app;
let dir;
const API = "https://crm.example.test/api";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000030000000208060000009d74981b0000000049454e44ae426082", "hex");
const transport = createFakeTransport();

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  dir = mkdtempSync(path.join(tmpdir(), "nf-storage-"));
  const config = { logger: false, streamSecret: "test-secret", corsOrigins: [], publicApiUrl: API, files: { dir, secureCookie: false }, emailTransport: transport };
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const call = (method, url, who = "agencyOwner", body) => app.inject({ method, url, headers: auth(who), ...(body !== undefined ? { payload: body } : {}) });
const upload = (url, body, type, who = "staff") => app.inject({ method: "POST", url, payload: body, headers: { ...auth(who), "content-type": type } });
const cfg = () => ({ ...S.filesConfig({}, { publicApiUrl: API, streamSecret: "test-secret" }), dir });

describe("upload areas", () => {
  test("conversations/<contact folder> and sites/<site folder>; bad folders refused", async () => {
    const c = await upload("/v1/accounts/S1/uploads?area=conversations/cnt123&name=a.png", PNG, "image/png");
    assert.equal(c.statusCode, 201, c.body);
    assert.match(c.json().path, /^accounts\/S1\/conversations\/cnt123\/\d+_[0-9a-f]+_a\.png$/);
    assert.ok(c.json().url.startsWith(`${API}/v1/files/accounts/S1/conversations/cnt123/`));
    const s = await upload("/v1/accounts/S1/uploads?area=sites/site_1&name=hero.png", PNG, "image/png");
    assert.equal(s.statusCode, 201, s.body);
    assert.equal(s.json().signed_url, undefined, "site images are public links");
    assert.equal((await app.inject({ method: "GET", url: new URL(s.json().url).pathname.replace(/^\/api/, "") })).statusCode, 200);
    assert.equal((await upload("/v1/accounts/S1/uploads?area=sites&name=a.pdf", "%PDF-1.4", "application/pdf")).statusCode, 400, "sites: images only");
    for (const area of ["conversations/", "conversations/a/b", "conversations/..", "documents/x", "constructor", "toString"]) {
      assert.equal((await upload(`/v1/accounts/S1/uploads?area=${encodeURIComponent(area)}&name=a.png`, PNG, "image/png")).statusCode, 400, area);
    }
  });
});

describe("conversation attachments on the VPS file store", () => {
  let file;
  before(async () => {
    file = (await upload("/v1/accounts/S1/uploads?area=conversations/c1&name=menu.png", PNG, "image/png")).json();
  });

  test("providerMediaUrl signs this sub-account's private files only", () => {
    const c = cfg();
    const signed = providerMediaUrl(c, "S1", file.url);
    const u = new URL(signed);
    assert.ok(signed.startsWith(`${API}/v1/files/${S.encodePath(file.path)}?exp=`));
    assert.equal(S.verifySig(c, file.path, u.searchParams.get("exp"), u.searchParams.get("sig")), true);
    assert.ok(Number(u.searchParams.get("exp")) - Date.now() / 1000 > MEDIA_LINK_TTL_S - 60);
    assert.equal(providerMediaUrl(c, "S2", file.url), file.url, "another sub-account's file is never signed");
    const media = `${API}/v1/files/accounts/S1/media/root/x.png`;
    assert.equal(providerMediaUrl(c, "S1", media), media, "Media Storage links are public already");
    const fb = "https://firebasestorage.googleapis.com/v0/b/x/o/accounts%2FS1%2Fconversations%2Fa.png?alt=media";
    assert.equal(providerMediaUrl(c, "S1", fb), fb);
    assert.equal(providerMediaUrl({ ...c, secret: "" }, "S1", file.url), file.url);
  });

  test("the signed link opens without sign-in (what Twilio fetches)", async () => {
    const signed = new URL(providerMediaUrl(cfg(), "S1", file.url));
    const r = await app.inject({ method: "GET", url: `${signed.pathname.replace(/^\/api/, "")}${signed.search}` });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.rawPayload, PNG);
    assert.equal((await app.inject({ method: "GET", url: new URL(file.url).pathname.replace(/^\/api/, "") })).statusCode, 401, "the stored link itself needs sign-in");
  });

  test("composer e-mail mails the VPS file as a real attachment; other tenants' files are refused", async () => {
    const before = transport.sent.length;
    const att = { path: file.path, url: file.url, name: "menu.png", content_type: "image/png", size: file.size };
    const r = await call("POST", "/v1/accounts/S1/messages/email", "agencyOwner", { to: "eva@example.test", subject: "Menu", text: "Attached", attachments: [att] });
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(transport.sent.length, before + 1);
    const sent = transport.sent.at(-1);
    assert.equal(sent.attachments.length, 1);
    assert.equal(sent.attachments[0].filename, "menu.png");
    assert.deepEqual(Buffer.from(sent.attachments[0].content), PNG);
    const { rows } = await db.pool.query("SELECT data FROM activities WHERE id = $1", [r.json().activityId]);
    assert.equal(rows[0].data.attachments[0].url, file.url, "the message keeps the stable link");
    const other = await call("POST", "/v1/accounts/S2/messages/email", "otherOwner", { to: "eva@example.test", subject: "x", text: "y", attachments: [att] });
    assert.equal(other.statusCode, 400);
    const missing = await call("POST", "/v1/accounts/S1/messages/email", "agencyOwner", { to: "eva@example.test", subject: "x", text: "y", attachments: [{ ...att, path: "accounts/S1/conversations/c1/gone.png", url: `${API}/v1/files/accounts/S1/conversations/c1/gone.png` }] });
    assert.equal(missing.statusCode, 400);
    assert.match(missing.json().error.message, /could not be read/);
  });
});

describe("storage usage", () => {
  test("pure: kinds, areas, agency totals", () => {
    assert.equal(kindOf("image/png"), "image");
    assert.equal(kindOf("application/pdf"), "document");
    const m = summarize([
      { sub_account_id: "S1", area: "media", content_type: "image/png", files: 2, bytes: 300 },
      { sub_account_id: "S1", area: "conversations", content_type: "video/mp4", files: 1, bytes: 1000 },
      { sub_account_id: "S2", area: "media", content_type: "audio/mpeg", files: 1, bytes: 5 },
    ]);
    assert.deepEqual(m.get("S1").byType.image, { bytes: 300, files: 2 });
    assert.deepEqual(m.get("S1").byArea, { media: { bytes: 300, files: 2 }, conversations: { bytes: 1000, files: 1 } });
    const t = combine([...m.values()]);
    assert.equal(t.totalBytes, 1305);
    assert.equal(t.fileCount, 4);
    assert.deepEqual(t.byArea.media, { bytes: 305, files: 3 });
  });

  test("sub-account: every stored file of it, by type and area; members only", async () => {
    const r = await call("GET", "/v1/accounts/S1/storage-usage", "staff");
    assert.equal(r.statusCode, 200, r.body);
    const u = r.json();
    const { rows } = await db.pool.query("SELECT count(*)::int AS n, coalesce(sum(size), 0)::int AS b FROM stored_files WHERE sub_account_id = 'S1'");
    assert.equal(u.fileCount, rows[0].n);
    assert.equal(u.totalBytes, rows[0].b);
    assert.ok(u.byType.image.files >= 3);
    assert.ok(u.byArea.conversations.files >= 2);
    assert.ok(u.byArea.sites.files >= 1);
    assert.equal(u.backend, "postgres");
    assert.equal((await call("GET", "/v1/accounts/S1/storage-usage", "outsider")).statusCode, 403);
    assert.equal((await call("GET", "/v1/accounts/S2/storage-usage", "otherOwner")).json().fileCount, 0);
  });

  test("agency: per sub-account list; the agency owner or a platform admin only", async () => {
    const r = await call("GET", "/v1/agencies/A1/storage-usage", "agencyOwner");
    assert.equal(r.statusCode, 200, r.body);
    const s1 = r.json().subAccounts.find((s) => s.id === "S1");
    assert.equal(s1.bytes, (await call("GET", "/v1/accounts/S1/storage-usage", "staff")).json().totalBytes);
    assert.ok(r.json().subAccounts.every((s) => s.id !== "S2"), "another agency's sub-accounts are not listed");
    assert.equal(r.json().totalBytes, r.json().subAccounts.reduce((n, s) => n + s.bytes, 0));
    assert.equal((await call("GET", "/v1/agencies/A1/storage-usage", "otherOwner")).statusCode, 403);
    assert.equal((await call("GET", "/v1/agencies/A1/storage-usage", "staff")).statusCode, 403);
    assert.equal((await call("GET", "/v1/agencies/A1/storage-usage", "platform")).statusCode, 200);
  });
});

describe("countdown timer embed", () => {
  before(async () => {
    await upsertRecordDoc(db.pool, "CountdownTimer", "timer_fixed_1", { sub_account_id: "S1", agency_id: "A1", title: "Sale <ends>", type: "fixed", endDate: "2030-01-01T00:00:00.000Z", status: "active", theme: "light", redirectUrl: "https://shop.example.test/next" });
    await upsertRecordDoc(db.pool, "CountdownTimer", "timer_off_1", { sub_account_id: "S1", title: "Old", type: "fixed", endDate: "2020-01-01T00:00:00.000Z", status: "paused" });
  });

  test("config: clamps, only http(s) redirects", () => {
    assert.equal(safeHttpUrl("javascript:alert(1)"), "");
    assert.equal(safeHttpUrl('https://x.test/"a'), "https://x.test/%22a");
    const c = timerConfig({ id: "t", type: "evergreen", duration_minutes: 10 ** 9, redirectUrl: "data:text/html,x" });
    assert.deepEqual(c, { type: "evergreen", end: null, minutes: 60 * 24 * 90, redirect: "", id: "t" });
  });

  test("public page: frameable, escaped title, nonce'd script; inactive / unknown timers 404", async () => {
    const r = await app.inject({ method: "GET", url: "/v1/public/countdown-timers/timer_fixed_1" });
    assert.equal(r.statusCode, 200);
    assert.match(r.headers["content-type"], /^text\/html/);
    assert.match(r.headers["content-security-policy"], /frame-ancestors \*/);
    const nonce = /script-src 'nonce-([^']+)'/.exec(r.headers["content-security-policy"])[1];
    assert.ok(r.body.includes(`<script nonce="${nonce}">`));
    assert.ok(r.body.includes("Sale &lt;ends&gt;"));
    assert.ok(r.body.includes('"end":"2030-01-01T00:00:00.000Z"'));
    assert.ok(r.body.includes('"redirect":"https://shop.example.test/next"'));
    assert.ok(r.body.includes("background:#ffffff"));
    assert.equal(r.headers["cache-control"], "public, max-age=60");
    assert.equal((await app.inject({ method: "GET", url: "/v1/public/countdown-timers/timer_off_1" })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: "/v1/public/countdown-timers/nope" })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: "/v1/public/countdown-timers/a%20b" })).statusCode, 404);
  });
});
