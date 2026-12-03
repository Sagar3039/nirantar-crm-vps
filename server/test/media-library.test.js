/**
 * Media Storage outside sources on the VPS (src/files/mediaLibrary.js): the mediaLibrary callable with fake Pexels,
 * OpenAI, Google (OAuth, Drive) and Canva, the SSRF-checked link import (fake DNS + transport, and the real pinned GET
 * against a local server for the size cap), "used in" over PostgreSQL, status from env, Platform Settings apps.
 */
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { mediaLibraryConfig, missingSetup } from "../src/files/mediaLibrary.js";
import * as S from "../src/files/store.js";

const require = createRequire(import.meta.url);
const { fetchPublicUrl, pinnedGet, MediaError } = require("../src/files/vendor/mediaRemote.cjs");

const KEY = "44".repeat(32);
const API = "https://crm.example.test/api";
const APP = "https://crm.example.test";

/* ---- fake bytes ---------------------------------------------------------------------------------------------- */

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const png = (w = 640, h = 480, pad = 64) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), u32(13), Buffer.from("IHDR"), u32(w), u32(h), Buffer.from([8, 6, 0, 0, 0]), Buffer.alloc(4), Buffer.alloc(pad, 7)]);
const PDF = Buffer.from("%PDF-1.4\n% fake pdf for the test\n%%EOF\n");

/* ---- fake providers (Pexels, OpenAI, Google, Drive, Canva) ---------------------------------------------------- */

const res = (status, body, { type = "application/json", url = "" } = {}) => {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  const headers = { "content-type": type, "content-length": String(buf.length) };
  return { ok: status >= 200 && status < 300, status, url, headers: { get: (k) => headers[String(k).toLowerCase()] ?? null }, text: async () => buf.toString(), json: async () => JSON.parse(buf.toString()), arrayBuffer: async () => buf };
};
const calls = [];
const fake = { openaiStatus: 200, googleRefresh: 200, canvaExportStatus: "success" };
async function providerFetch(url, opts = {}) {
  const u = String(url);
  calls.push({ url: u, opts });
  const photo = (id) => ({ id: Number(id), width: 800, height: 600, alt: "Red bicycle", photographer: "Ana Lens", photographer_url: "https://www.pexels.com/@ana", url: `https://www.pexels.com/photo/${id}/`, avg_color: "#aa0000",
    src: { original: `https://images.pexels.com/photos/${id}/original.png`, large: `https://images.pexels.com/photos/${id}/large.png`, medium: `https://images.pexels.com/photos/${id}/m.png` } });
  if (u.startsWith("https://api.pexels.com/v1/search")) return res(200, { page: 1, total_results: 1, photos: [photo(77)] });
  if (u === "https://api.pexels.com/v1/photos/77" || u === "https://api.pexels.com/v1/photos/78") return res(200, photo(u.split("/").pop()));
  if (u === "https://api.pexels.com/v1/photos/404") return res(404, { error: "Not found" });
  if (u.startsWith("https://images.pexels.com/")) return res(200, png(800, 600), { type: "image/png", url: u });
  if (u === "https://api.openai.com/v1/images/generations") {
    if (fake.openaiStatus !== 200) return res(fake.openaiStatus, { error: { message: "Your prompt was refused" } });
    return res(200, { data: [{ b64_json: png(1024, 1024).toString("base64"), revised_prompt: "a cat in a hat, watercolor" }] });
  }
  if (u === "https://oauth2.googleapis.com/token") {
    const p = new URLSearchParams(opts.body);
    if (p.get("grant_type") === "refresh_token" && fake.googleRefresh !== 200) return res(400, { error: "invalid_grant" });
    return res(200, { access_token: `g-at-${p.get("grant_type")}`, refresh_token: p.get("grant_type") === "authorization_code" ? "g-rt" : undefined, expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/drive.file" });
  }
  if (u === "https://oauth2.googleapis.com/revoke") return res(200, {});
  if (u === "https://openidconnect.googleapis.com/v1/userinfo") return res(200, { email: "Me@Gmail.test", name: "Me" });
  const drive = /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([\w-]+)(\/export)?\?(.*)$/.exec(u);
  if (drive) {
    const [, id, exp, q] = drive;
    if (id === "folder000001") return res(200, { id, name: "Stuff", mimeType: "application/vnd.google-apps.folder" });
    if (id === "doc0000000001") return exp ? res(200, PDF, { type: "application/pdf" }) : res(200, { id, name: "Brochure", mimeType: "application/vnd.google-apps.document" });
    if (id === "img0000000001") return q.includes("alt=media") ? res(200, png(300, 200), { type: "image/png" }) : res(200, { id, name: "photo.png", mimeType: "image/png", size: "200", imageMediaMetadata: { width: 300, height: 200 } });
    return res(404, { error: { message: "File not found" } });
  }
  if (u === "https://api.canva.com/rest/v1/oauth/token") return res(200, { access_token: "c-at", refresh_token: "c-rt", expires_in: 3600 });
  if (u === "https://api.canva.com/rest/v1/oauth/revoke") return res(200, {});
  if (u === "https://api.canva.com/rest/v1/users/me/profile") return res(200, { profile: { display_name: "Canva Me" } });
  if (u.startsWith("https://api.canva.com/rest/v1/designs?")) return res(200, { items: [{ id: "DAF1234", title: "Poster", thumbnail: { url: "https://document-export.canva.com/t.png", width: 10, height: 10 }, page_count: 1, updated_at: 1764800000 }], continuation: null });
  if (u === "https://api.canva.com/rest/v1/designs/DAF1234") return res(200, { design: { title: "Poster" } });
  if (u === "https://api.canva.com/rest/v1/exports") return res(200, { job: { id: "job1", status: "in_progress" } });
  if (u === "https://api.canva.com/rest/v1/exports/job1") return res(200, { job: { id: "job1", status: fake.canvaExportStatus, urls: ["https://export-download.canva.com/poster.png"] } });
  if (u === "https://export-download.canva.com/poster.png") return res(200, png(1080, 1350), { type: "image/png", url: u });
  return res(404, { error: { message: `no fake for ${u}` } });
}

/* ---- link import: fake DNS + transport (the real fetchPublicUrl in between) ----------------------------------- */

const DNS = {
  "files.example.test": [{ address: "93.184.216.34", family: 4 }],
  "cdn.example.test": [{ address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 }],
  "evil.example.test": [{ address: "10.0.0.5", family: 4 }],
  "rebind.example.test": [{ address: "93.184.216.34", family: 4 }, { address: "127.0.0.1", family: 4 }],
  "linklocal.example.test": [{ address: "fe80::1", family: 6 }],
  "mapped.example.test": [{ address: "::ffff:169.254.169.254", family: 6 }],
};
const lookup = async (host) => {
  if (!DNS[host]) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
  return DNS[host];
};
const transportCalls = [];
async function transport({ url, address }) {
  transportCalls.push({ url: url.toString(), address });
  const p = url.pathname;
  const body = (status, buf, type, extra = {}) => ({ status, headers: { "content-type": type, ...extra }, body: buf });
  if (p === "/cat.png") return body(200, png(120, 90), "image/png");
  if (p === "/report") return body(200, PDF, "application/pdf", { "content-disposition": 'attachment; filename="Q3 report.pdf"' });
  if (p === "/page") return body(200, Buffer.from("<!doctype html><html><body>hi</body></html>"), "text/html; charset=utf-8");
  if (p === "/fake.png") return body(200, Buffer.from("<html><script>alert(1)</script></html>        padding padding"), "image/png");
  if (p === "/script.js") return body(200, Buffer.from("alert(1)"), "application/javascript");
  if (p === "/to-metadata") return body(302, Buffer.alloc(0), "text/plain", { location: "http://169.254.169.254/latest/meta-data/" });
  if (p === "/to-evil") return body(301, Buffer.alloc(0), "text/plain", { location: "https://evil.example.test/x.png" });
  if (p === "/to-cat") return body(302, Buffer.alloc(0), "text/plain", { location: "/cat.png" });
  if (p === "/loop") return body(302, Buffer.alloc(0), "text/plain", { location: "/loop" });
  return body(404, Buffer.alloc(0), "text/plain");
}
const publicFetch = (url, opts) => fetchPublicUrl(url, { ...opts, lookup, transport });

/* ---- the app --------------------------------------------------------------------------------------------------- */

const billingCalls = [];
const billing = {
  authorizeAiImage: async (accountId, ref, meta) => { billingCalls.push(["authorize", accountId, ref, meta]); return { ref }; },
  recordAiImage: async (accountId, ref) => { billingCalls.push(["record", accountId, ref]); },
  releaseAiImage: async (accountId, ref) => { billingCalls.push(["release", accountId, ref]); },
};
const moduleState = { off: false };
const ENV = {
  PEXELS_API_KEY: "pexels-key", OPENAI_API_KEY: "openai-key", CREDENTIALS_KEY: KEY, PUBLIC_API_URL: API, CORS_ORIGINS: APP,
  GOOGLE_OAUTH_CLIENT_ID: "123456789-abc.apps.googleusercontent.com", GOOGLE_OAUTH_CLIENT_SECRET: "g-secret", GOOGLE_PICKER_API_KEY: `AIza${"x".repeat(35)}`,
  CANVA_CLIENT_ID: "OC-abcdefgh", CANVA_CLIENT_SECRET: "canva-secret",
};

let db;
let app;
let bare; // a second app with no keys at all (status "not set up")
let filesDir;
let files;

const call = (who, payload, target = app) => target.inject({ method: "POST", url: "/v1/callables/mediaLibrary", headers: auth(who), payload });
const ok = async (who, payload) => {
  const r = await call(who, payload);
  assert.equal(r.statusCode, 200, `${payload.action}: ${r.body}`);
  return r.json();
};

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  filesDir = mkdtempSync(join(tmpdir(), "media-lib-"));
  files = { dir: filesDir, secret: "files-secret", publicApiUrl: API, signTtlS: 900 };
  const base = { logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: APP, publicApiUrl: API, files };
  app = buildApp({
    pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null,
    config: { ...base, mediaLibrary: { env: ENV, fetchImpl: providerFetch, publicFetch, billing, limitBytes: async () => 50 * 1024 * 1024, sleep: async () => {},
      checkModule: async () => { if (moduleState.off) throw Object.assign(new MediaError("permission-denied", "Media Storage is not part of your agency's current plan.")); } } },
  });
  await app.ready();
  bare = buildApp({
    pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null,
    config: { ...base, mediaLibrary: { env: { PUBLIC_API_URL: API }, fetchImpl: providerFetch, publicFetch, billing: null, limitBytes: async () => null, checkModule: async () => {} } },
  });
  await bare.ready();
});
after(async () => {
  await app?.close();
  await bare?.close();
  await db?.stop();
  rmSync(filesDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await db.pool.query("DELETE FROM rate_limits");
  calls.length = 0;
  transportCalls.length = 0;
  billingCalls.length = 0;
  moduleState.off = false;
  fake.openaiStatus = 200;
  fake.googleRefresh = 200;
});

const row = async (id) => (await db.pool.query("SELECT * FROM media_files WHERE id = $1", [id])).rows[0];
const count = async (acc = "S1") => Number((await db.pool.query("SELECT count(*) FROM media_files WHERE sub_account_id = $1", [acc])).rows[0].count);

/* ---- status ------------------------------------------------------------------------------------------------------ */

test("status: what is configured comes from env; nothing set up = the same 'not set up' state with the missing names", async () => {
  const r = await bare.inject({ method: "GET", url: "/v1/accounts/S1/media/status", headers: auth("staff") });
  assert.equal(r.statusCode, 200, r.body);
  const s = r.json();
  assert.equal(s.stock.configured, false);
  assert.deepEqual(s.stock.missing, ["PEXELS_API_KEY"]);
  assert.deepEqual(s.ai.missing, ["OPENAI_API_KEY"]);
  assert.deepEqual(s.drive.missing, ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_PICKER_API_KEY", "CREDENTIALS_KEY"]);
  assert.deepEqual(s.canva.missing, ["CANVA_CLIENT_ID", "CANVA_CLIENT_SECRET", "CREDENTIALS_KEY"]);
  assert.ok(!JSON.stringify(s).includes("not on the VPS"), "no 'not on the new server' state any more");
  // every unconfigured source refuses with failed-precondition, naming what is missing
  const stock = await call("staff", { accountId: "S1", action: "stock_search", query: "x" }, bare);
  assert.equal(stock.statusCode, 412);
  assert.equal(stock.json().error.code, "failed-precondition");
  assert.match(stock.json().error.message, /Stock images is not set up on this server \(PEXELS_API_KEY\)/);
  assert.match((await call("staff", { accountId: "S1", action: "ai_generate", prompt: "a cat" }, bare)).json().error.message, /AI images is not set up.*OPENAI_API_KEY/);
  assert.match((await call("staff", { accountId: "S1", action: "drive_start" }, bare)).json().error.message, /Google Drive is not set up.*GOOGLE_PICKER_API_KEY/);
  assert.match((await call("staff", { accountId: "S1", action: "canva_designs" }, bare)).json().error.message, /Canva is not set up/);
  assert.equal(calls.length, 0, "nothing reached a provider");

  const full = (await app.inject({ method: "GET", url: "/v1/accounts/S1/media/status", headers: auth("staff") })).json();
  assert.equal(full.limitBytes, 50 * 1024 * 1024);
  for (const k of ["stock", "ai", "drive", "canva"]) assert.equal(full[k].configured, true, k);
  assert.equal(full.drive.connected, false);
  assert.equal(full.ai.model, "gpt-image-1");
  assert.ok(!JSON.stringify(full).includes("pexels-key") && !JSON.stringify(full).includes("canva-secret"), "no key is ever sent");
  // the callable answers the same
  assert.equal((await ok("staff", { accountId: "S1", action: "status" })).stock.provider, "Pexels");
  assert.equal((await app.inject({ method: "GET", url: "/v1/accounts/S1/media/status", headers: auth("outsider") })).statusCode, 403);
});

test("config: env names per provider; the Canva id + secret are a pair; Platform Settings values fill in", () => {
  const c = mediaLibraryConfig({ CREDENTIALS_KEY: KEY, PUBLIC_API_URL: API, GOOGLE_OAUTH_CLIENT_ID: "99-x", GOOGLE_OAUTH_CLIENT_SECRET: "s" }, { canvaClientId: "OC-saved123", canvaClientSecret: "saved-secret", pickerKey: "AIzaSaved" });
  assert.equal(c.redirectUri, `${API}/hooks/media/callback`);
  assert.equal(c.canva.clientId, "OC-saved123");
  assert.equal(c.drive.pickerKey, "AIzaSaved");
  assert.equal(c.drive.appId, "99");
  assert.equal(c.canva.configured && c.drive.configured, true);
  const envWins = mediaLibraryConfig({ CANVA_CLIENT_ID: "OC-env12345", CREDENTIALS_KEY: KEY, PUBLIC_API_URL: API }, { canvaClientId: "OC-saved123", canvaClientSecret: "saved-secret" });
  assert.equal(envWins.canva.clientSecret, "", "an env id never meets a saved secret of another app");
  assert.deepEqual(missingSetup(envWins).canva, ["CANVA_CLIENT_SECRET"]);
  assert.deepEqual(missingSetup(mediaLibraryConfig({ PEXELS_API_KEY: "k" })).drive, ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_PICKER_API_KEY", "CREDENTIALS_KEY", "MEDIA_OAUTH_REDIRECT_URI (or PUBLIC_API_URL)"]);
  assert.equal(mediaLibraryConfig({ OPENAI_API_KEY: "k", MEDIA_AI_IMAGE_MODEL: "dall-e-3" }).ai.model, "dall-e-3");
});

/* ---- permissions ----------------------------------------------------------------------------------------------- */

test("permissions: members read, Media write for imports, the plan's module, no sub-account = refused", async () => {
  assert.equal((await call("outsider", { accountId: "S1", action: "stock_search", query: "x" })).statusCode, 403);
  assert.equal((await call("viewer", { accountId: "S1", action: "stock_search", query: "x" })).statusCode, 200, "reading is for every member");
  const viewerImport = await call("viewer", { accountId: "S1", action: "stock_import", ids: ["77"] });
  assert.equal(viewerImport.statusCode, 403, viewerImport.body);
  assert.equal((await call("staff", { action: "stock_search" })).statusCode, 400);
  assert.equal((await call("staff", { accountId: "S1", action: "nope" })).statusCode, 400);
  moduleState.off = true;
  const off = await call("staff", { accountId: "S1", action: "import_url", url: "https://files.example.test/cat.png" });
  assert.equal(off.statusCode, 403);
  assert.match(off.json().error.message, /not part of/);
  assert.equal(transportCalls.length, 0);
  assert.equal((await app.inject({ method: "POST", url: "/v1/callables/mediaLibrary", payload: { accountId: "S1", action: "status" } })).statusCode, 401);
});

/* ---- stock --------------------------------------------------------------------------------------------------------- */

test("stock: Pexels search through the server; import downloads, stores in the VPS file store + media_files with attribution", async () => {
  const s = await ok("staff", { accountId: "S1", action: "stock_search", query: "bicycle", page: 1, perPage: 30 });
  assert.equal(s.items[0].id, "77");
  assert.equal(s.items[0].author, "Ana Lens");
  const search = calls.find((c) => c.url.startsWith("https://api.pexels.com/v1/search"));
  assert.equal(search.opts.headers.Authorization, "pexels-key", "the key stays on the server");
  assert.match(search.url, /query=bicycle/);

  await db.pool.query("INSERT INTO media_folders (id, sub_account_id, name, parent) VALUES ('fStock', 'S1', 'Stock', 'root')");
  const out = await ok("staff", { accountId: "S1", action: "stock_import", ids: ["77", "404"], folder: "fStock" });
  assert.equal(out.files.length, 1);
  assert.equal(out.failed.length, 1);
  assert.match(out.failed[0].error, /no longer available/);
  const f = out.files[0];
  assert.equal(f.name, "Red bicycle.png");
  assert.equal(f.folder, "fStock");
  assert.equal(f.source, "stock");
  assert.deepEqual(f.tags, ["stock"]);
  assert.equal(f.width, 800);
  assert.equal(f.attribution.author, "Ana Lens");
  assert.equal(f.attribution.license, "Pexels License");
  assert.ok(f.url.startsWith(`${API}/v1/files/accounts/S1/media/fStock/`), f.url);
  const r = await row(f.id);
  assert.equal(r.content_type, "image/png");
  assert.equal(Number(r.size), png(800, 600).length);
  assert.ok((await S.readBuffer(files, r.storage_path)).equals(png(800, 600)));
  assert.equal((await db.pool.query("SELECT content_type FROM stored_files WHERE path = $1", [r.storage_path])).rows[0].content_type, "image/png");
  // a second import of the same photo gets a unique name
  const again = await ok("staff", { accountId: "S1", action: "stock_import", ids: ["77"], folder: "fStock" });
  assert.equal(again.files[0].name, "Red bicycle (1).png");
  // an unknown folder of another account is refused
  await db.pool.query("INSERT INTO media_folders (id, sub_account_id, name, parent) VALUES ('fOther', 'S2', 'Theirs', 'root')");
  assert.equal((await call("staff", { accountId: "S1", action: "stock_import", ids: ["77"], folder: "fOther" })).statusCode, 404);
  assert.equal((await call("staff", { accountId: "S1", action: "stock_import", ids: [] })).statusCode, 400);
  assert.equal((await call("staff", { accountId: "S1", action: "stock_import", ids: Array.from({ length: 21 }, (_, i) => String(i)) })).statusCode, 400);
});

/* ---- link import + SSRF --------------------------------------------------------------------------------------- */

test("import_url: a public file is fetched through the pinned address and stored; names from the link / header", async () => {
  const a = await ok("staff", { accountId: "S1", action: "import_url", url: "https://files.example.test/cat.png?token=secret" });
  assert.equal(a.file.name, "cat.png");
  assert.equal(a.file.source, "url");
  assert.equal(a.file.imported_from, "https://files.example.test/cat.png", "no query string is kept");
  assert.equal(a.file.width, 120);
  assert.equal(transportCalls[0].address, "93.184.216.34", "connects to the checked address");
  const b = await ok("staff", { accountId: "S1", action: "import_url", url: "https://cdn.example.test/report" });
  assert.equal(b.file.name, "Q3 report.pdf");
  assert.equal(b.file.content_type, "application/pdf");
  const c = await ok("staff", { accountId: "S1", action: "import_url", url: "https://files.example.test/to-cat", name: "Kitty" });
  assert.equal(c.file.name, "Kitty.png", "a redirect to a public address is followed");
  assert.equal(c.file.imported_from, "https://files.example.test/cat.png");
});

test("import_url SSRF: private, loopback, link-local, metadata and mapped addresses are refused, before and after redirects", async () => {
  const before = await count();
  const refused = [
    "http://127.0.0.1/cat.png", "http://localhost/cat.png", "http://10.1.2.3/cat.png", "http://192.168.1.10/cat.png", "http://172.16.0.1/cat.png",
    "http://169.254.169.254/latest/meta-data/", "http://metadata.google.internal/computeMetadata/v1/", "http://[::1]/cat.png", "http://[fe80::1]/cat.png",
    "http://[::ffff:127.0.0.1]/cat.png", "http://0.0.0.0/cat.png", "http://100.64.0.1/cat.png",
    "https://evil.example.test/cat.png", "https://rebind.example.test/cat.png", "https://linklocal.example.test/cat.png", "https://mapped.example.test/cat.png",
  ];
  for (const url of refused) {
    const r = await call("staff", { accountId: "S1", action: "import_url", url });
    assert.equal(r.statusCode, 400, `${url}: ${r.body}`);
    assert.match(r.json().error.message, /private or internal address|not allowed/, url);
  }
  assert.equal(transportCalls.length, 0, "no request ever left for a refused address");
  for (const url of ["file:///etc/passwd", "ftp://files.example.test/a.png", "gopher://files.example.test/", "not a url", "javascript:alert(1)"]) {
    const r = await call("staff", { accountId: "S1", action: "import_url", url });
    assert.equal(r.statusCode, 400, url);
  }
  await db.pool.query("DELETE FROM rate_limits");
  // redirects are checked again: to the metadata server, to a name that resolves privately; and at most 3 of them
  const meta = await call("staff", { accountId: "S1", action: "import_url", url: "https://files.example.test/to-metadata" });
  assert.equal(meta.statusCode, 400, meta.body);
  assert.match(meta.json().error.message, /private or internal/);
  const evil = await call("staff", { accountId: "S1", action: "import_url", url: "https://files.example.test/to-evil" });
  assert.equal(evil.statusCode, 400, evil.body);
  assert.deepEqual(transportCalls.map((t) => t.address), ["93.184.216.34", "93.184.216.34"], "the redirect target was never contacted");
  const loop = await call("staff", { accountId: "S1", action: "import_url", url: "https://files.example.test/loop" });
  assert.equal(loop.statusCode, 412);
  assert.match(loop.json().error.message, /redirected too many times/);
  assert.equal(await count(), before, "nothing was stored");
});

test("import_url type limits: web pages, scripts and contents that are not what they claim are refused", async () => {
  const page = await call("staff", { accountId: "S1", action: "import_url", url: "https://files.example.test/page" });
  assert.equal(page.statusCode, 400);
  assert.match(page.json().error.message, /opens a web page, not a file/);
  const js = await call("staff", { accountId: "S1", action: "import_url", url: "https://files.example.test/script.js" });
  assert.equal(js.statusCode, 400);
  assert.match(js.json().error.message, /can't be stored in Media Storage/);
  const disguised = await call("staff", { accountId: "S1", action: "import_url", url: "https://files.example.test/fake.png" });
  assert.equal(disguised.statusCode, 400);
  assert.match(disguised.json().error.message, /do not match its type/);
  const missing = await call("staff", { accountId: "S1", action: "import_url", url: "https://files.example.test/nothing.png" });
  assert.equal(missing.statusCode, 412);
  assert.match(missing.json().error.message, /HTTP 404/);
  assert.equal((await call("staff", { accountId: "S1", action: "import_url", url: "" })).statusCode, 400);
  assert.equal((await call("staff", { accountId: "S1", action: "import_url", url: `https://files.example.test/${"a".repeat(2100)}` })).statusCode, 400);
});

test("import_url size limits: Content-Length and the counted body are capped (the real pinned GET against a local server)", async () => {
  const big = Buffer.alloc(4096, 1);
  const srv = createServer((req, reply) => {
    if (req.url === "/declared") { reply.writeHead(200, { "content-type": "image/png", "content-length": String(big.length) }); reply.end(big); return; }
    reply.writeHead(200, { "content-type": "image/png" }); // chunked: no length up front
    reply.write(big.subarray(0, 2048));
    reply.end(big.subarray(2048));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  try {
    const get = (path, maxBytes) => pinnedGet({ url: new URL(`http://files.example.test:${port}${path}`), address: "127.0.0.1", family: 4, timeoutMs: 5000, maxBytes });
    await assert.rejects(get("/declared", 1024), (e) => e instanceof MediaError && /larger than/.test(e.message));
    await assert.rejects(get("/streamed", 1024), (e) => e instanceof MediaError && /larger than/.test(e.message));
    const fine = await get("/streamed", 8192);
    assert.equal(fine.status, 200);
    assert.equal(fine.body.length, 4096);
  } finally {
    srv.close();
  }
  // the transport limit fetchPublicUrl passes is the server import cap (100 MB)
  let seen = 0;
  await fetchPublicUrl("https://files.example.test/cat.png", { maxBytes: 123, lookup, transport: async (o) => { seen = o.maxBytes; return transport(o); } });
  assert.equal(seen, 123);
});

/* ---- AI images ----------------------------------------------------------------------------------------------- */

test("ai_generate: OpenAI through the server, stored, metered as ai_image (released when no image comes back)", async () => {
  const out = await ok("staff", { accountId: "S1", action: "ai_generate", prompt: "  a cat   in a hat ", shape: "landscape" });
  assert.equal(out.charged, true);
  assert.equal(out.file.source, "ai");
  assert.equal(out.file.name, "a cat in a hat.png");
  assert.equal(out.file.width, 1536);
  assert.equal(out.file.ai.revised_prompt, "a cat in a hat, watercolor");
  assert.deepEqual(out.file.tags, ["ai"]);
  const req = calls.find((c) => c.url === "https://api.openai.com/v1/images/generations");
  assert.equal(req.opts.headers.Authorization, "Bearer openai-key");
  assert.deepEqual(JSON.parse(req.opts.body), { model: "gpt-image-1", prompt: "a cat in a hat", n: 1, size: "1536x1024" });
  assert.deepEqual(billingCalls.map((b) => b[0]), ["authorize", "record"]);
  assert.equal(billingCalls[0][2], billingCalls[1][2], "the prepaid charge is captured with the same ref");
  assert.match(billingCalls[0][2], /^aiimg:/);

  billingCalls.length = 0;
  fake.openaiStatus = 400;
  const refused = await call("staff", { accountId: "S1", action: "ai_generate", prompt: "something refused" });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json().error.message, /could not be made/);
  assert.deepEqual(billingCalls.map((b) => b[0]), ["authorize", "release"]);
  assert.equal((await call("staff", { accountId: "S1", action: "ai_generate", prompt: "x" })).statusCode, 400);
  assert.equal((await call("viewer", { accountId: "S1", action: "ai_generate", prompt: "a dog" })).statusCode, 403);
});

test("ai_image is on the rate card and the billing hooks meter it", async () => {
  const { core } = await import("../src/billing/core.js");
  assert.equal(core.RATE_CARD.ai_image.unit, "image");
  const { createBillingHooks } = await import("../src/billing/hooks.js");
  const hooks = createBillingHooks(db.pool, { log: () => {} });
  for (const k of ["authorizeAiImage", "recordAiImage", "releaseAiImage"]) assert.equal(typeof hooks[k], "function", k);
});

/* ---- Google Drive ------------------------------------------------------------------------------------------------ */

test("Drive: consent with PKCE, tokens sealed per person, Picker token, import of picked files, disconnect", async () => {
  assert.match((await call("staff", { accountId: "S1", action: "drive_token" })).json().error.message, /Connect Google Drive first/);
  const bad = await call("staff", { accountId: "S1", action: "drive_start", returnUrl: "https://evil.example/steal" });
  assert.equal(bad.statusCode, 400, "no open redirect");
  const start = await ok("staff", { accountId: "S1", action: "drive_start", returnUrl: `${APP}/account/S1/media-storage?x=1` });
  const u = new URL(start.url);
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("redirect_uri"), `${API}/hooks/media/callback`);
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.match(u.searchParams.get("scope"), /drive\.file/);
  const state = u.searchParams.get("state");

  const cb = await app.inject({ method: "GET", url: `/hooks/media/callback?state=${encodeURIComponent(state)}&code=abc` });
  assert.equal(cb.statusCode, 200, cb.body);
  assert.match(cb.body, /MEDIA_OAUTH_SUCCESS/);
  assert.match(cb.body, /Google Drive connected/);
  assert.match(cb.headers["content-security-policy"], /script-src 'nonce-/);
  assert.ok(cb.body.includes(JSON.stringify(APP)), "postMessage only to the app's origin");
  const tokenReq = calls.find((c) => c.url === "https://oauth2.googleapis.com/token");
  assert.ok(new URLSearchParams(tokenReq.opts.body).get("code_verifier"), "PKCE verifier sent");
  const conn = (await db.pool.query("SELECT * FROM media_connections WHERE id = 'staff_S1_drive'")).rows[0];
  assert.equal(conn.email, "me@gmail.test");
  assert.ok(conn.refresh_token_enc.startsWith("v1.") && !conn.refresh_token_enc.includes("g-rt"), "sealed");
  const again = await app.inject({ method: "GET", url: `/hooks/media/callback?state=${encodeURIComponent(state)}&code=abc` });
  assert.match(again.body, /expired or was already used/, "a state works once");

  const st = (await app.inject({ method: "GET", url: "/v1/accounts/S1/media/status", headers: auth("staff") })).json();
  assert.equal(st.drive.connected, true);
  assert.equal(st.drive.email, "me@gmail.test");
  const other = (await app.inject({ method: "GET", url: "/v1/accounts/S1/media/status", headers: auth("subAdmin") })).json();
  assert.equal(other.drive.connected, false, "a connection is the person's own");

  const tok = await ok("staff", { accountId: "S1", action: "drive_token" });
  assert.equal(tok.accessToken, "g-at-authorization_code");
  assert.equal(tok.apiKey, ENV.GOOGLE_PICKER_API_KEY);
  assert.equal(tok.appId, "123456789");

  const imp = await ok("staff", { accountId: "S1", action: "drive_import", fileIds: ["img0000000001", "doc0000000001", "folder000001"] });
  assert.deepEqual(imp.files.map((f) => f.name).sort(), ["Brochure.pdf", "photo.png"]);
  assert.equal(imp.failed.length, 1);
  assert.match(imp.failed[0].error, /is a folder/);
  const photo = imp.files.find((f) => f.name === "photo.png");
  assert.equal(photo.drive_file_id, "img0000000001");
  assert.equal(photo.source, "drive");
  const driveCall = calls.find((c) => c.url.includes("/drive/v3/files/img0000000001?alt=media"));
  assert.equal(driveCall.opts.headers.Authorization, "Bearer g-at-authorization_code", "the person's own token");

  // an expired access token is refreshed; a revoked grant marks the connection for reconnecting
  await db.pool.query("UPDATE media_connections SET access_token_expires_at = now() - interval '1 hour' WHERE id = 'staff_S1_drive'");
  assert.equal((await ok("staff", { accountId: "S1", action: "drive_token" })).accessToken, "g-at-refresh_token");
  await db.pool.query("UPDATE media_connections SET access_token_expires_at = now() - interval '1 hour' WHERE id = 'staff_S1_drive'");
  fake.googleRefresh = 400;
  const gone = await call("staff", { accountId: "S1", action: "drive_token" });
  assert.equal(gone.statusCode, 409);
  assert.equal(gone.json().error.code, "unauthenticated");
  assert.equal((await db.pool.query("SELECT status FROM media_connections WHERE id = 'staff_S1_drive'")).rows[0].status, "needs_reauth");

  assert.deepEqual(await ok("staff", { accountId: "S1", action: "drive_disconnect" }), { ok: true });
  assert.ok(calls.some((c) => c.url === "https://oauth2.googleapis.com/revoke"));
  assert.equal((await db.pool.query("SELECT count(*) FROM media_connections WHERE id = 'staff_S1_drive'")).rows[0].count, "0");
  const err = await app.inject({ method: "GET", url: "/hooks/media/callback?state=nope&error=access_denied" });
  assert.equal(err.statusCode, 400);
  assert.match(err.body, /MEDIA_OAUTH_ERROR/);
});

/* ---- Canva ----------------------------------------------------------------------------------------------------- */

test("Canva: connect, list designs, export + import, disconnect", async () => {
  const start = await ok("staff", { accountId: "S1", action: "canva_start", returnUrl: `${APP}/account/S1/media-storage` });
  const u = new URL(start.url);
  assert.equal(u.origin + u.pathname, "https://www.canva.com/api/oauth/authorize");
  assert.equal(u.searchParams.get("client_id"), "OC-abcdefgh");
  const cb = await app.inject({ method: "GET", url: `/hooks/media/callback?state=${encodeURIComponent(u.searchParams.get("state"))}&code=c1` });
  assert.match(cb.body, /Canva connected/);
  const tokenReq = calls.find((c) => c.url === "https://api.canva.com/rest/v1/oauth/token");
  assert.equal(tokenReq.opts.headers.Authorization, `Basic ${Buffer.from("OC-abcdefgh:canva-secret").toString("base64")}`);
  assert.equal((await ok("staff", { accountId: "S1", action: "status" })).canva.display_name, "Canva Me");

  const list = await ok("staff", { accountId: "S1", action: "canva_designs", query: "poster" });
  assert.equal(list.items[0].id, "DAF1234");
  const imp = await ok("staff", { accountId: "S1", action: "canva_import", designIds: ["DAF1234"], format: "png" });
  assert.equal(imp.files[0].name, "Poster.png");
  assert.equal(imp.files[0].canva_design_id, "DAF1234");
  assert.equal(imp.files[0].width, 1080);
  fake.canvaExportStatus = "failed";
  const failed = await call("staff", { accountId: "S1", action: "canva_import", designIds: ["DAF1234"] });
  assert.equal(failed.statusCode, 503);
  fake.canvaExportStatus = "success";
  assert.deepEqual(await ok("staff", { accountId: "S1", action: "canva_disconnect" }), { ok: true });
  assert.ok(calls.some((c) => c.url === "https://api.canva.com/rest/v1/oauth/revoke"));
});

/* ---- used in --------------------------------------------------------------------------------------------------- */

test("used_in: e-mail templates, campaigns, sites, workflows and documents that hold the file's link or id", async () => {
  const path = "accounts/S1/media/root/1764800000000_abc_logo.png";
  await S.writeBuffer(files, path, png());
  await db.pool.query("INSERT INTO media_files (id, sub_account_id, name, folder, storage_path, url, content_type, size) VALUES ('mUsed', 'S1', 'logo.png', 'root', $1, $2, 'image/png', 10)", [path, S.stableUrl(files, path)]);
  const abs = `${API}/v1/files/${path}`;
  await db.pool.query("INSERT INTO email_templates (id, sub_account_id, name, body, body_format) VALUES ('et1', 'S1', 'Welcome', $1, 'html'), ('et2', 'S1', 'Other', '<p>no image</p>', 'html'), ('et3', 'S2', 'Theirs', $1, 'html')", [`<img src="${abs}">`]);
  await db.pool.query("INSERT INTO campaigns (id, sub_account_id, name, content) VALUES ('c1', 'S1', 'Diwali sale', $1)", [`<img src="/api/v1/files/${path}">`]);
  await db.pool.query("INSERT INTO sites (id, sub_account_id, name, pages) VALUES ('site1', 'S1', 'Main site', $1)", [JSON.stringify([{ id: "home", sections: [{ image: abs }] }])]);
  await db.pool.query("INSERT INTO automations (id, sub_account_id, name, doc) VALUES ('wf1', 'S1', 'Send brochure', $1)", [JSON.stringify({ steps: [{ type: "email", attachments: [{ media_id: "mUsed" }] }] })]);
  await db.pool.query("INSERT INTO app_documents (id, sub_account_id, doc) VALUES ('d1', 'S1', $1)", [JSON.stringify({ title: "Proposal", blocks: [{ type: "image", url: `https://firebasestorage.googleapis.com/v0/b/x/o/${encodeURIComponent(path)}?alt=media` }] })]);
  const out = await ok("viewer", { accountId: "S1", action: "used_in", fileId: "mUsed" });
  const got = out.places.map((p) => `${p.collection}:${p.id}:${p.name}`).sort();
  assert.deepEqual(got, ["Automation:wf1:Send brochure", "Campaign:c1:Diwali sale", "Document:d1:Proposal", "EmailTemplate:et1:Welcome", "Site:site1:Main site"]);
  assert.equal(out.truncated, false);
  assert.equal(out.places.find((p) => p.id === "wf1").label, "Workflow");
  assert.equal((await call("staff", { accountId: "S1", action: "used_in", fileId: "missing" })).statusCode, 404);
  assert.equal((await call("otherOwner", { accountId: "S2", action: "used_in", fileId: "mUsed" })).statusCode, 404, "another account's file is not found");
  // download_link: signed, with the display name
  const dl = await ok("staff", { accountId: "S1", action: "download_link", fileId: "mUsed" });
  assert.equal(dl.signed, true);
  assert.match(dl.url, /sig=.*&download=logo\.png$/);
});

/* ---- storage limit + platform apps --------------------------------------------------------------------------- */

test("the plan's storage limit stops imports when the library is full", async () => {
  await db.pool.query("INSERT INTO media_files (id, sub_account_id, name, folder, size) VALUES ('huge', 'S1', 'huge.bin', 'root', $1)", [50 * 1024 * 1024]);
  try {
    const r = await call("staff", { accountId: "S1", action: "import_url", url: "https://files.example.test/cat.png" });
    assert.equal(r.statusCode, 429);
    assert.match(r.json().error.message, /Media Storage is full/);
  } finally {
    await db.pool.query("DELETE FROM media_files WHERE id = 'huge'");
  }
});

test("Platform Settings > Media Storage apps: platform admin only, the Canva secret sealed, never sent back", async () => {
  assert.equal((await call("staff", { action: "platform_apps" }, bare)).statusCode, 403);
  const view = (await call("platform", { action: "platform_apps" }, bare)).json();
  assert.equal(view.redirect_uri, `${API}/hooks/media/callback`);
  assert.equal(view.canva.source, null);
  assert.equal((await call("platform", { action: "platform_apps_save", app: "drive", picker_api_key: "nope" }, bare)).statusCode, 400);
  assert.equal((await call("platform", { action: "platform_apps_save", app: "drive", picker_api_key: `AIza${"k".repeat(35)}` }, bare)).json().drive.source, "saved");
  // `bare` has no CREDENTIALS_KEY: the Canva secret cannot be stored
  const noKey = await call("platform", { action: "platform_apps_save", app: "canva", client_id: "OC-saved1234", client_secret: "super-secret-1" }, bare);
  assert.equal(noKey.statusCode, 400);
  assert.match(noKey.json().error.message, /CREDENTIALS_KEY/);
  const saved = (await call("platform", { action: "platform_apps_save", app: "canva", client_id: "OC-saved1234", client_secret: "super-secret-1" })).json();
  assert.equal(saved.canva.has_secret, true);
  assert.equal(saved.canva.source, "env", "the env app wins on this server");
  assert.ok(!JSON.stringify(saved).includes("super-secret-1"));
  const doc = (await db.pool.query("SELECT doc FROM app_platform_secrets WHERE parent_id = '' AND id = 'media'")).rows[0].doc;
  assert.ok(doc.canva.client_secret_enc.startsWith("v1.") && !JSON.stringify(doc).includes("super-secret-1"));
  // the saved Picker key now sets Drive's picker up on the server without the env key
  const st = (await bare.inject({ method: "GET", url: "/v1/accounts/S1/media/status", headers: auth("staff") })).json();
  assert.ok(!st.drive.missing.includes("GOOGLE_PICKER_API_KEY"));
  await call("platform", { action: "platform_apps_save", app: "remove", target: "drive" }, bare);
  assert.equal((await call("platform", { action: "platform_apps" }, bare)).json().drive.source, null);
});
