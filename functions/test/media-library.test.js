/**
 * Media Storage server side (functions/src/media): stock proxy, link import (SSRF + size / type checks), zip download,
 * replace under the same link, "used in", Google Drive and Canva OAuth + import, AI images with wallet prepay, and the
 * fail-closed configuration. Everything runs against fakes: memoryDb, an in-memory bucket, a fake fetch.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { PassThrough, Readable } = require("node:stream");
const { makeDb } = require("./helpers/memoryDb");
const M = require("../src/media/model");
const { mediaConfig, missingSetup, declaredSecretNames } = require("../src/media/config");
const { createMediaService } = require("../src/media/service");
const { fetchPublicUrl, fetchTrusted, nameFromResponse, MediaError } = require("../src/media/remote");
const { createZipWriter, readStoredZip } = require("../src/media/zipStream");
const { encryptToken, decryptToken } = require("../src/lib/tokenCrypto");

// ------------------------------------------------------------------------------------------------ fakes --

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from([0, 0, 2, 0x80, 0, 0, 1, 0xe0]), Buffer.alloc(40)]); // 640 x 480
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x03, 0x20, 0x04, 0xb0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0, 0, 0]); // 1200 x 800

function makeBucket({ canSign = true } = {}) {
  const objects = new Map(); // name -> { data, metadata }
  const calls = { signed: [], deleted: [] };
  const bucket = {
    name: "test-bucket",
    objects,
    calls,
    file(name) {
      const f = {
        name,
        save: async (data, opts = {}) => {
          const m = opts.metadata || {};
          objects.set(name, { data: Buffer.from(data), metadata: { size: String(Buffer.byteLength(data)), contentType: m.contentType || opts.contentType || null, metadata: { ...(m.metadata || {}) }, timeCreated: new Date().toISOString() } });
        },
        exists: async () => [objects.has(name)],
        delete: async () => { calls.deleted.push(name); objects.delete(name); },
        download: async () => [objects.get(name).data],
        getMetadata: async () => {
          if (!objects.has(name)) throw Object.assign(new Error("No such object"), { code: 404 });
          return [objects.get(name).metadata];
        },
        setMetadata: async (m) => {
          const o = objects.get(name);
          o.metadata = { ...o.metadata, ...(m.contentType ? { contentType: m.contentType } : {}), metadata: { ...(o.metadata.metadata || {}), ...(m.metadata || {}) } };
        },
        copy: async (dest) => {
          const src = objects.get(name);
          objects.set(dest.name, { data: Buffer.from(src.data), metadata: JSON.parse(JSON.stringify(src.metadata)) });
        },
        createReadStream: () => Readable.from([objects.get(name).data]),
        createWriteStream: (opts = {}) => {
          const chunks = [];
          const out = new PassThrough();
          out.on("data", (c) => chunks.push(c));
          out.on("finish", () => objects.set(name, { data: Buffer.concat(chunks), metadata: { size: String(Buffer.concat(chunks).length), contentType: opts.contentType || null, metadata: {} } }));
          return out;
        },
        getSignedUrl: async (opts) => {
          if (!canSign) throw new Error("Permission 'iam.serviceAccounts.signBlob' denied");
          calls.signed.push({ name, ...opts });
          return [`https://storage.example/signed/${encodeURIComponent(name)}`];
        },
      };
      return f;
    },
    getFiles: async ({ prefix }) => [[...objects.keys()].filter((k) => k.startsWith(prefix)).map((k) => bucket.file(k))],
  };
  return bucket;
}

/** fetch fake: routes is [[match(url, opts) -> bool, handler(url, opts) -> Response]] */
function makeFetch(routes) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    for (const [match, handler] of routes) if (match(String(url), opts)) return handler(String(url), opts);
    throw new Error(`unexpected fetch ${url}`);
  };
  fn.calls = calls;
  return fn;
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bytes = (buf, type, status = 200) => new Response(buf, { status, headers: { "content-type": type, "content-length": String(buf.length) } });

const ENC = "test-encryption-key-0123456789abcdef";
const tokens = { encrypt: encryptToken, decrypt: decryptToken, random: (n) => `r${n}x${Math.random().toString(36).slice(2, 10)}`, challenge: (v) => `ch_${v}` };

function config(over = {}) {
  return mediaConfig({
    env: { PEXELS_API_KEY: "pexels-secret", OPENAI_API_KEY: "openai-secret", CANVA_CLIENT_ID: "canva-id", CANVA_CLIENT_SECRET: "canva-secret", GOOGLE_PICKER_API_KEY: "picker-key", ...over.env },
    google: { clientId: "123456789-abc.apps.googleusercontent.com", clientSecret: "g-secret", ...over.google },
    encKey: over.encKey ?? ENC,
  });
}

const CTX = { accountId: "acc1", agencyId: "ag1", uid: "u1", userName: "Asha" };
const OTHER = { accountId: "acc2", agencyId: "ag2", uid: "u9", userName: "Eve" };

function setup({ seed = {}, fetchRoutes = [], cfg = config(), billing = {}, publicFetch, canSign = true } = {}) {
  const db = makeDb({
    "MediaFolder/f1": { sub_account_id: "acc1", agency_id: "ag1", name: "Brand", parent: "root" },
    "MediaFolder/f2": { sub_account_id: "acc1", agency_id: "ag1", name: "Logos", parent: "f1" },
    "MediaFolder/fx": { sub_account_id: "acc2", agency_id: "ag2", name: "Theirs", parent: "root" },
    ...seed,
  });
  const bucket = makeBucket({ canSign });
  const fetchImpl = makeFetch(fetchRoutes);
  let t = Date.parse("2026-11-22T10:00:00Z");
  let n = 0;
  const svc = createMediaService({
    db, bucket, fetchImpl, now: () => (t += 1000), uuid: () => `uuid-${++n}-0000`, config: () => cfg, missingSetup, billing, tokens,
    publicFetch, sleep: async () => {}, redirectUri: () => "https://us-central1-demo.cloudfunctions.net/mediaOAuthCallback", storageEmulatorHost: "",
  });
  return { db, bucket, fetchImpl, svc };
}

const filesOf = (db, acc = "acc1") => [...db.store.entries()].filter(([k, v]) => k.startsWith("MediaFile/") && v.sub_account_id === acc).map(([k, v]) => ({ id: k.slice(10), ...v }));

// ------------------------------------------------------------------------------------------------ model --

test("model: names, types and image sizes", () => {
  assert.equal(M.uniqueName("photo.jpg", ["photo.jpg", "Photo (1).jpg"]), "photo (2).jpg");
  assert.equal(M.uniqueName("a/b.png", []), "a-b.png");
  assert.equal(M.withExtension("Sunset", "image/png"), "Sunset.png");
  assert.equal(M.withExtension("Sunset.jpeg", "image/jpeg"), "Sunset.jpeg");
  assert.equal(M.normalizeContentType("application/octet-stream", "deck.pptx"), "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  assert.equal(M.normalizeContentType("image/PNG; charset=binary"), "image/png");
  assert.ok(M.isAllowedContentType("video/mp4") && M.isAllowedContentType("application/x-zip-compressed"));
  assert.ok(!M.isAllowedContentType("text/html") && !M.isAllowedContentType("application/javascript"));
  assert.equal(M.fileType("image/gif"), "gif");
  assert.deepEqual(M.imageSize(PNG), { width: 640, height: 480 });
  assert.deepEqual(M.imageSize(JPEG), { width: 1200, height: 800 });
  const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([0x40, 0x01, 0xf0, 0x00]), Buffer.alloc(20)]);
  assert.deepEqual(M.imageSize(gif), { width: 320, height: 240 });
  const webp = Buffer.alloc(32);
  webp.write("RIFF", 0); webp.write("WEBP", 8); webp.write("VP8X", 12); webp.writeUIntLE(99, 24, 3); webp.writeUIntLE(49, 27, 3);
  assert.deepEqual(M.imageSize(webp), { width: 100, height: 50 });
  assert.equal(M.imageSize(Buffer.from("not an image at all, sorry")), null);
});

// ----------------------------------------------------------------------------------------------- config --

test("config: secrets are declared only when listed in MEDIA_SECRETS; every integration fails closed without keys", () => {
  assert.deepEqual(declaredSecretNames("PEXELS_API_KEY, OPENAI_API_KEY bogus PEXELS_API_KEY"), ["PEXELS_API_KEY", "OPENAI_API_KEY"]);
  assert.deepEqual(declaredSecretNames(""), []);
  const empty = mediaConfig({ env: {}, google: { clientId: "", clientSecret: "" }, encKey: "" });
  assert.equal(empty.stock.configured, false);
  assert.equal(empty.ai.configured, false);
  assert.equal(empty.drive.configured, false);
  assert.equal(empty.canva.configured, false);
  const miss = missingSetup(empty);
  assert.deepEqual(miss.stock, ["PEXELS_API_KEY"]);
  assert.ok(miss.drive.includes("GOOGLE_PICKER_API_KEY") && miss.canva.includes("CANVA_CLIENT_SECRET"));
  const full = config();
  assert.equal(full.drive.appId, "123456789", "the Picker app id is the project number at the start of the OAuth client id");
  assert.equal(full.ai.model, "gpt-image-1");
  assert.ok(full.stock.configured && full.ai.configured && full.drive.configured && full.canva.configured);
});

test("config: status reports what is set up without ever returning a key", async () => {
  const { svc } = setup({ cfg: mediaConfig({ env: { PEXELS_API_KEY: "pexels-secret" }, google: { clientId: "", clientSecret: "" }, encKey: "" }), billing: { limitBytes: async () => 5 * 1073741824 } });
  const s = await svc.status(CTX);
  assert.equal(s.stock.configured, true);
  assert.equal(s.ai.configured, false);
  assert.deepEqual(s.ai.missing, ["OPENAI_API_KEY"]);
  assert.equal(s.drive.connected, false);
  assert.equal(s.limitBytes, 5 * 1073741824);
  assert.ok(!JSON.stringify(s).includes("pexels-secret"));
  await assert.rejects(svc.aiGenerate(CTX, { prompt: "a cat" }), (e) => e instanceof MediaError && e.code === "failed-precondition" && /not set up/.test(e.message));
  await assert.rejects(svc.startOAuth(CTX, "canva", "https://app.example/x"), /Canva is not set up/);
});

// ------------------------------------------------------------------------------------------------ stock --

const PHOTO = { id: 2014422, width: 3024, height: 3024, url: "https://www.pexels.com/photo/2014422/", photographer: "Joey Farina", photographer_url: "https://www.pexels.com/@joey", avg_color: "#978E82", alt: "Brown rocks during golden hour", src: { original: "https://images.pexels.com/photos/2014422/a.jpeg", large: "https://images.pexels.com/photos/2014422/a.jpeg?h=650", medium: "https://images.pexels.com/photos/2014422/a.jpeg?h=350" } };

test("stock: search is proxied with the server's key; the browser gets photos, never the key", async () => {
  const { svc, fetchImpl } = setup({ fetchRoutes: [[(u) => u.startsWith("https://api.pexels.com/v1/search"), () => json({ page: 1, total_results: 1, next_page: "x", photos: [PHOTO] })]] });
  const res = await svc.stockSearch(CTX, { query: "  rocks  ", page: 1 });
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].author, "Joey Farina");
  assert.equal(res.hasMore, true);
  assert.match(fetchImpl.calls[0].url, /query=rocks/);
  assert.equal(fetchImpl.calls[0].opts.headers.Authorization, "pexels-secret");
  assert.ok(!JSON.stringify(res).includes("pexels-secret"));
});

test("stock: Add to my media downloads on the server, stores with attribution, unique name, dimensions", async () => {
  const { svc, db, bucket } = setup({
    seed: { "MediaFile/existing": { sub_account_id: "acc1", name: "Brown rocks during golden hour.jpg", folder: "f1", size: 10 } },
    fetchRoutes: [
      [(u) => u === "https://api.pexels.com/v1/photos/2014422", () => json(PHOTO)],
      [(u) => u.startsWith("https://images.pexels.com/"), () => bytes(JPEG, "image/jpeg")],
    ],
  });
  const res = await svc.stockImport(CTX, { ids: ["2014422"], folder: "f1" });
  assert.equal(res.files.length, 1);
  const f = res.files[0];
  assert.equal(f.name, "Brown rocks during golden hour (1).jpg", "duplicate names get a number");
  assert.equal(f.folder, "f1");
  assert.equal(f.source, "stock");
  assert.deepEqual(f.attribution, { provider: "pexels", author: "Joey Farina", author_url: "https://www.pexels.com/@joey", source_url: "https://www.pexels.com/photo/2014422/", photo_id: "2014422", license: "Pexels License" });
  assert.equal(f.width, 3024);
  assert.equal(f.uploaded_by_name, "Asha");
  assert.match(f.storage_path, /^accounts\/acc1\/media\/f1\/\d+_[\w-]+_Brown_rocks_during_golden_hour_1_.jpg$/);
  const obj = bucket.objects.get(f.storage_path);
  assert.equal(obj.metadata.contentType, "image/jpeg");
  const token = obj.metadata.metadata.firebaseStorageDownloadTokens;
  assert.equal(f.url, `https://firebasestorage.googleapis.com/v0/b/test-bucket/o/${encodeURIComponent(f.storage_path)}?alt=media&token=${token}`);
  assert.ok(db.store.has(`MediaFile/${f.id}`));
});

test("stock: another account's folder, an unknown photo id and a missing key are refused", async () => {
  const { svc } = setup({ fetchRoutes: [[() => true, () => json({}, 404)]] });
  await assert.rejects(svc.stockImport(CTX, { ids: ["1"], folder: "fx" }), /folder no longer exists/);
  await assert.rejects(svc.stockImport(CTX, { ids: ["../../x"] }), /Unknown stock photo/);
  await assert.rejects(svc.stockImport(CTX, { ids: [] }), /at least one/);
  const off = setup({ cfg: config({ env: { PEXELS_API_KEY: "" } }) });
  await assert.rejects(off.svc.stockSearch(CTX, {}), /Stock images is not set up/);
});

// ------------------------------------------------------------------------------------------ link import --

test("import from URL: SSRF checks (private address, redirect to metadata), size cap, web pages refused", async () => {
  const lookup = async (host) => (host === "internal.example.com" ? [{ address: "10.0.0.5", family: 4 }] : [{ address: "93.184.216.34", family: 4 }]);
  await assert.rejects(fetchPublicUrl("http://internal.example.com/a.png", { maxBytes: 100, lookup, transport: async () => assert.fail("must not connect") }), /private or internal/);
  await assert.rejects(fetchPublicUrl("http://169.254.169.254/computeMetadata/v1/", { maxBytes: 100, lookup }), /private or internal/);
  await assert.rejects(fetchPublicUrl("ftp://example.com/a.png", { maxBytes: 100, lookup }), /http/);
  // A public URL that redirects to an internal one: the redirect target is checked again.
  const hops = [];
  const transport = async ({ url, address }) => {
    hops.push(`${url.hostname}@${address}`);
    if (url.hostname === "cdn.example.com") return { status: 302, headers: { location: "http://internal.example.com/secret" }, body: Buffer.alloc(0) };
    return { status: 200, headers: { "content-type": "image/png" }, body: PNG };
  };
  await assert.rejects(fetchPublicUrl("https://cdn.example.com/a.png", { maxBytes: 1000, lookup, transport }), /private or internal/);
  assert.deepEqual(hops, ["cdn.example.com@93.184.216.34"], "the address checked is the address connected to");
  const ok = await fetchPublicUrl("https://img.example.com/a.png", { maxBytes: 1000, lookup, transport });
  assert.equal(ok.body.length, PNG.length);
  assert.equal(nameFromResponse({ disposition: "attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf", finalUrl: "" }), "résumé.pdf");
  assert.equal(nameFromResponse({ disposition: "", finalUrl: "https://x.example/files/Spring%20Banner.png?v=1" }), "Spring Banner.png");
});

test("import from URL: stores the file (no query string kept), refuses pages, unknown types and a full plan", async () => {
  const responses = {
    "https://img.example.com/banner.png?sig=secret": { contentType: "image/png", body: PNG, finalUrl: "https://img.example.com/banner.png?sig=secret" },
    "https://img.example.com/page": { contentType: "text/html; charset=utf-8", body: Buffer.from("<html>"), finalUrl: "https://img.example.com/page" },
    "https://img.example.com/app.exe": { contentType: "application/x-msdownload", body: Buffer.from("MZ"), finalUrl: "https://img.example.com/app.exe" },
  };
  const publicFetch = async (url) => ({ status: 200, disposition: "", ...responses[url] });
  const { svc, db } = setup({ publicFetch, billing: { limitBytes: async () => null } });
  const { file } = await svc.importUrl(CTX, { url: "https://img.example.com/banner.png?sig=secret" });
  assert.equal(file.name, "banner.png");
  assert.deepEqual([file.width, file.height], [640, 480], "dimensions read from the image header");
  assert.equal(file.imported_from, "https://img.example.com/banner.png");
  assert.equal(file.source, "url");
  await assert.rejects(svc.importUrl(CTX, { url: "https://img.example.com/page" }), /web page, not a file/);
  await assert.rejects(svc.importUrl(CTX, { url: "https://img.example.com/app.exe" }), /can't be stored/);
  // The plan's storage limit: 100 bytes used of 120 allowed, the PNG does not fit.
  const full = setup({ publicFetch, seed: { "MediaFile/big": { sub_account_id: "acc1", name: "big", size: 100 } }, billing: { limitBytes: async () => 120 } });
  await assert.rejects(full.svc.importUrl(CTX, { url: "https://img.example.com/banner.png?sig=secret" }), (e) => e.code === "resource-exhausted");
  assert.equal(filesOf(db).length, 1);
});

test("fetchTrusted: provider file links only on the provider's hosts, with the size cap", async () => {
  const fetchImpl = makeFetch([[() => true, () => bytes(Buffer.alloc(50), "image/jpeg")]]);
  await assert.rejects(fetchTrusted("https://evil.example.com/x.jpg", { fetchImpl, allowHosts: ["images.pexels.com"], maxBytes: 100 }), /unexpected host/);
  await assert.rejects(fetchTrusted("http://images.pexels.com/x.jpg", { fetchImpl, allowHosts: ["images.pexels.com"], maxBytes: 100 }), /unexpected host/);
  await assert.rejects(fetchTrusted("https://images.pexels.com/x.jpg", { fetchImpl, allowHosts: ["images.pexels.com"], maxBytes: 10 }), /larger than/);
  const ok = await fetchTrusted("https://images.pexels.com/x.jpg", { fetchImpl, allowHosts: ["images.pexels.com"], maxBytes: 100 });
  assert.equal(ok.body.length, 50);
});

// ------------------------------------------------------------------------------------------------- zip --

test("zip stream: stored entries with data descriptors read back intact", async () => {
  const out = new PassThrough();
  const chunks = [];
  out.on("data", (c) => chunks.push(c));
  const w = createZipWriter(out);
  await w.add("a.txt", Buffer.from("hello"));
  await w.add("Brand/Logos/ü.png", Readable.from([PNG.subarray(0, 10), PNG.subarray(10)]));
  const done = await w.finish();
  const zip = Buffer.concat(chunks);
  assert.equal(done.files, 2);
  assert.equal(done.bytes, zip.length);
  const files = readStoredZip(zip);
  assert.equal(files["a.txt"].toString(), "hello");
  assert.ok(files["Brand/Logos/ü.png"].equals(PNG));
});

test("zip download: folders keep their structure, other accounts' objects are never read, old zips are cleaned up", async () => {
  const seed = {
    "MediaFile/top": { sub_account_id: "acc1", name: "top.png", folder: "root", storage_path: "accounts/acc1/media/root/1_top.png", size: 3 },
    "MediaFile/b1": { sub_account_id: "acc1", name: "a.png", folder: "f1", storage_path: "accounts/acc1/media/f1/1_a.png", size: 3 },
    "MediaFile/b2": { sub_account_id: "acc1", name: "a.png", folder: "f2", storage_path: "accounts/acc1/media/f2/1_a.png", size: 3 },
    "MediaFile/evil": { sub_account_id: "acc1", name: "stolen.pdf", folder: "f1", storage_path: "accounts/acc2/media/root/1_secret.pdf", size: 3 },
    "MediaFile/theirs": { sub_account_id: "acc2", name: "theirs.png", folder: "fx", storage_path: "accounts/acc2/media/fx/1_t.png", size: 3 },
  };
  const { svc, bucket } = setup({ seed });
  for (const [, v] of Object.entries(seed)) bucket.objects.set(v.storage_path, { data: Buffer.from(v.name), metadata: { size: "3", metadata: {} } });
  bucket.objects.set("exports/acc1/media-zips/1000000000000_old.zip", { data: Buffer.from("old"), metadata: {} });
  const res = await svc.zip(CTX, { folderIds: ["f1"] });
  assert.equal(res.file_name, "Brand.zip");
  assert.equal(res.files, 2);
  assert.match(res.url, /^https:\/\/storage\.example\/signed\//);
  const zipPath = [...bucket.objects.keys()].find((k) => k.startsWith("exports/acc1/media-zips/") && !k.includes("old"));
  const files = readStoredZip(bucket.objects.get(zipPath).data);
  assert.deepEqual(Object.keys(files).sort(), ["Brand/Logos/a.png", "Brand/a.png"]);
  assert.ok(!Object.keys(files).some((n) => n.includes("stolen")), "a record pointing at another account's object is skipped");
  assert.ok(!bucket.objects.has("exports/acc1/media-zips/1000000000000_old.zip"), "zips older than a day are deleted");
  const signed = bucket.calls.signed.at(-1);
  assert.match(signed.responseDisposition, /attachment; filename="Brand.zip"/);
  // Several loose files + a folder; the same name twice in one place is numbered.
  const mixed = await svc.zip(CTX, { fileIds: ["top", "b2"], folderIds: ["f2"] });
  assert.equal(mixed.files, 2);
  await assert.rejects(svc.zip(CTX, {}), /Choose the files/);
  await assert.rejects(svc.zip(OTHER, { fileIds: ["top"] }), /no files to download/);
});

test("zip download: without signing rights the link is a download-token link", async () => {
  const { svc, bucket } = setup({ canSign: false, seed: { "MediaFile/top": { sub_account_id: "acc1", name: "top.png", folder: "root", storage_path: "accounts/acc1/media/root/1_top.png", size: 3 } } });
  bucket.objects.set("accounts/acc1/media/root/1_top.png", { data: Buffer.from("x"), metadata: { metadata: {} } });
  const res = await svc.zip(CTX, { fileIds: ["top"] });
  assert.match(res.url, /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/test-bucket\/o\/exports%2Facc1%2Fmedia-zips%2F.*\?alt=media&token=uuid-/);
});

// --------------------------------------------------------------------------------------------- replace --

test("replace: the new contents go under the SAME path and token, so the old link shows the new file", async () => {
  const oldPath = "accounts/acc1/media/f1/1_logo.png";
  const { svc, bucket, db } = setup({ seed: { "MediaFile/m1": { sub_account_id: "acc1", name: "logo.png", folder: "f1", storage_path: oldPath, url: `https://firebasestorage.googleapis.com/v0/b/test-bucket/o/${encodeURIComponent(oldPath)}?alt=media&token=tok-old`, content_type: "image/png", size: 10, width: 10, height: 10 } } });
  bucket.objects.set(oldPath, { data: Buffer.from("old"), metadata: { size: "3", contentType: "image/png", metadata: { firebaseStorageDownloadTokens: "tok-old" } } });
  const temp = "accounts/acc1/media/_replace/2_new.jpg";
  bucket.objects.set(temp, { data: JPEG, metadata: { size: String(JPEG.length), contentType: "image/jpeg", metadata: { firebaseStorageDownloadTokens: "tok-temp" } } });
  const { file } = await svc.replace(CTX, { fileId: "m1", tempPath: temp, width: 1200, height: 800 });
  assert.ok(bucket.objects.get(oldPath).data.equals(JPEG));
  assert.equal(bucket.objects.get(oldPath).metadata.metadata.firebaseStorageDownloadTokens, "tok-old");
  assert.equal(bucket.objects.get(oldPath).metadata.contentType, "image/jpeg");
  assert.ok(!bucket.objects.has(temp), "the waiting copy is removed");
  assert.match(file.url, /token=tok-old$/);
  const stored = db.store.get("MediaFile/m1");
  assert.equal(stored.size, JPEG.length);
  assert.equal(stored.content_type, "image/jpeg");
  assert.equal(stored.width, 1200);
  assert.equal(stored.name, "logo.png", "the display name stays");
  assert.ok(stored.replaced_at);
});

test("replace: refuses a temp file outside this account's _replace folder and records pointing elsewhere", async () => {
  const { svc, bucket } = setup({ seed: {
    "MediaFile/m1": { sub_account_id: "acc1", name: "a.png", storage_path: "accounts/acc1/media/root/1_a.png" },
    "MediaFile/bad": { sub_account_id: "acc1", name: "b.png", storage_path: "accounts/acc2/media/root/1_b.png" },
  } });
  await assert.rejects(svc.replace(CTX, { fileId: "m1", tempPath: "accounts/acc2/media/_replace/1.png" }), /Upload the new file first/);
  await assert.rejects(svc.replace(CTX, { fileId: "m1", tempPath: "accounts/acc1/media/_replace/../../x" }), /Upload the new file first/);
  await assert.rejects(svc.replace(OTHER, { fileId: "m1", tempPath: "accounts/acc2/media/_replace/1.png" }), /no longer in Media Storage/);
  bucket.objects.set("accounts/acc1/media/_replace/3.png", { data: PNG, metadata: { size: "10", contentType: "image/png", metadata: {} } });
  await assert.rejects(svc.replace(CTX, { fileId: "bad", tempPath: "accounts/acc1/media/_replace/3.png" }), /can't be replaced/);
  assert.ok(!bucket.objects.has("accounts/acc2/media/root/1_b.png"));
});

// ------------------------------------------------------------------------------------ download / used in --

test("download link: signed with the display name; never signed for a record pointing outside the library", async () => {
  const { svc, bucket } = setup({ seed: {
    "MediaFile/m1": { sub_account_id: "acc1", name: "Résumé final.pdf", storage_path: "accounts/acc1/media/root/1_resume.pdf", url: "https://x/1" },
    "MediaFile/bad": { sub_account_id: "acc1", name: "b.pdf", storage_path: "accounts/acc2/media/root/1_b.pdf", url: "https://x/2" },
  } });
  const res = await svc.downloadLink(CTX, { fileId: "m1" });
  assert.equal(res.signed, true);
  assert.match(bucket.calls.signed[0].responseDisposition, /filename="Resume final.pdf"; filename\*=UTF-8''R%C3%A9sum%C3%A9%20final.pdf/);
  const bad = await svc.downloadLink(CTX, { fileId: "bad" });
  assert.deepEqual([bad.signed, bad.url], [false, "https://x/2"]);
  assert.equal(bucket.calls.signed.length, 1);
});

test("used in: finds the emails, sites, workflows that use a file, only in this account", async () => {
  const url = "https://firebasestorage.googleapis.com/v0/b/b/o/accounts%2Facc1%2Fmedia%2Froot%2F1_hero.png?alt=media&token=t";
  const { svc } = setup({ seed: {
    "MediaFile/m1": { sub_account_id: "acc1", name: "hero.png", storage_path: "accounts/acc1/media/root/1_hero.png", url },
    "EmailTemplate/e1": { sub_account_id: "acc1", name: "Welcome", html: `<img src="${url}">` },
    "Site/s1": { sub_account_id: "acc1", name: "Home", pages: [{ blocks: [{ image: url }] }] },
    "Automation/w1": { sub_account_id: "acc1", name: "Follow up", steps: [{ attachments: [{ media_id: "m1" }] }] },
    "EmailTemplate/e2": { sub_account_id: "acc2", name: "Not mine", html: url },
    "EmailTemplate/e3": { sub_account_id: "acc1", name: "Unrelated", html: "<p>hi</p>" },
  } });
  const res = await svc.usedIn(CTX, { fileId: "m1" });
  assert.deepEqual(res.places.map((p) => `${p.label}: ${p.name}`).sort(), ["Email template: Welcome", "Site / funnel: Home", "Workflow: Follow up"]);
  assert.equal(res.truncated, false);
});

// ----------------------------------------------------------------------------------------- Google Drive --

const googleRoutes = (extra = []) => [
  [(u, o) => u === "https://oauth2.googleapis.com/token" && String(o.body).includes("grant_type=authorization_code"), () => json({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, scope: "openid https://www.googleapis.com/auth/drive.file email" })],
  [(u, o) => u === "https://oauth2.googleapis.com/token" && String(o.body).includes("grant_type=refresh_token"), () => json({ access_token: "at-2", expires_in: 3600 })],
  [(u) => u === "https://openidconnect.googleapis.com/v1/userinfo", () => json({ email: "Asha@Example.com", name: "Asha" })],
  [(u) => u === "https://oauth2.googleapis.com/revoke", () => json({})],
  ...extra,
];

test("Google Drive: connect (PKCE, drive.file only), tokens stored encrypted per person, Picker token, disconnect revokes", async () => {
  const { svc, db, fetchImpl } = setup({ fetchRoutes: googleRoutes() });
  const { url } = await svc.startOAuth(CTX, "drive", "https://app.example/account/acc1/media-storage");
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("scope"), "openid email profile https://www.googleapis.com/auth/drive.file");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("access_type"), "offline");
  const state = u.searchParams.get("state");
  assert.equal(db.store.get(`OAuthStates/${state}`).kind, "media");

  const out = await svc.oauthCallback({ state, code: "code-1" });
  assert.deepEqual([out.provider, out.email, out.returnUrl], ["drive", "asha@example.com", "https://app.example/account/acc1/media-storage"]);
  assert.ok(!db.store.has(`OAuthStates/${state}`), "a state works once");
  const conn = db.store.get("MediaConnection/u1_acc1_drive");
  assert.equal(conn.sub_account_id, "acc1");
  assert.ok(!JSON.stringify(conn).includes("rt-1") && !JSON.stringify(conn).includes("at-1"), "tokens are encrypted at rest");
  assert.equal(decryptToken(conn.refresh_token_enc, ENC), "rt-1");
  await assert.rejects(svc.oauthCallback({ state, code: "again" }), /expired or was already used/);

  const s = await svc.status(CTX);
  assert.deepEqual([s.drive.connected, s.drive.email], [true, "asha@example.com"]);
  assert.equal((await svc.status({ ...CTX, uid: "u2" })).drive.connected, false, "a teammate does not get my Drive");
  const tok = await svc.driveToken(CTX);
  assert.deepEqual([tok.accessToken, tok.apiKey, tok.appId], ["at-1", "picker-key", "123456789"]);
  await assert.rejects(svc.driveToken({ ...CTX, uid: "u2" }), /Connect Google Drive first/);

  await svc.disconnect(CTX, "drive");
  assert.ok(!db.store.has("MediaConnection/u1_acc1_drive"));
  assert.ok(fetchImpl.calls.some((c) => c.url === "https://oauth2.googleapis.com/revoke" && String(c.opts.body).includes("token=rt-1")));
});

test("Google Drive: a consent without the Drive permission is refused and revoked", async () => {
  const { svc, db } = setup({ fetchRoutes: [
    [(u) => u === "https://oauth2.googleapis.com/token", () => json({ access_token: "at", refresh_token: "rt", scope: "openid email" })],
    [(u) => u === "https://oauth2.googleapis.com/revoke", () => json({})],
  ] });
  const { url } = await svc.startOAuth(CTX, "drive", "https://app.example/x");
  const state = new URL(url).searchParams.get("state");
  await assert.rejects(svc.oauthCallback({ state, code: "c" }), (e) => /Drive permission was not granted/.test(e.message) && e.returnUrl === "https://app.example/x");
  assert.ok(!db.store.has("MediaConnection/u1_acc1_drive"));
});

test("Google Drive: picked files import (Docs exported to PDF), expired token refreshed, one bad file does not stop the rest", async () => {
  const { svc, db } = setup({
    seed: { "MediaConnection/u1_acc1_drive": { uid: "u1", sub_account_id: "acc1", provider: "drive", refresh_token_enc: encryptToken("rt-1", ENC), access_token_enc: encryptToken("stale", ENC), access_token_expires_at: 0 } },
    fetchRoutes: googleRoutes([
      [(u) => u.startsWith("https://www.googleapis.com/drive/v3/files/doc1234567?"), () => json({ id: "doc1234567", name: "Price list", mimeType: "application/vnd.google-apps.document" })],
      [(u) => u.startsWith("https://www.googleapis.com/drive/v3/files/doc1234567/export?mimeType=application%2Fpdf"), (_u, o) => (o.headers.Authorization === "Bearer at-2" ? bytes(Buffer.from("%PDF-1.4"), "application/pdf") : json({}, 401))],
      [(u) => u.startsWith("https://www.googleapis.com/drive/v3/files/img1234567?fields"), () => json({ id: "img1234567", name: "team.png", mimeType: "image/png", size: String(PNG.length), imageMediaMetadata: { width: 640, height: 480 } })],
      [(u) => u.startsWith("https://www.googleapis.com/drive/v3/files/img1234567?alt=media"), () => bytes(PNG, "image/png")],
      [(u) => u.startsWith("https://www.googleapis.com/drive/v3/files/gone123456?"), () => json({ error: { message: "File not found" } }, 404)],
    ]),
  });
  const res = await svc.driveImport(CTX, { fileIds: ["doc1234567", "img1234567", "gone123456"], folder: "f2" });
  assert.deepEqual(res.files.map((f) => f.name), ["Price list.pdf", "team.png"]);
  assert.equal(res.files[0].content_type, "application/pdf");
  assert.equal(res.files[1].width, 640);
  assert.equal(res.files[1].drive_file_id, "img1234567");
  assert.equal(res.failed.length, 1);
  assert.match(res.failed[0].error, /only open the files you choose/);
  assert.equal(decryptToken(db.store.get("MediaConnection/u1_acc1_drive").access_token_enc, ENC), "at-2", "the refreshed token is kept");
});

test("Google Drive: a revoked refresh token marks the connection for reconnecting", async () => {
  const { svc, db } = setup({
    seed: { "MediaConnection/u1_acc1_drive": { uid: "u1", sub_account_id: "acc1", provider: "drive", refresh_token_enc: encryptToken("rt-1", ENC), access_token_expires_at: 0 } },
    fetchRoutes: [[(u) => u === "https://oauth2.googleapis.com/token", () => json({ error: "invalid_grant" }, 400)]],
  });
  await assert.rejects(svc.driveToken(CTX), (e) => e.code === "unauthenticated" && /connected again/.test(e.message));
  assert.equal(db.store.get("MediaConnection/u1_acc1_drive").status, "needs_reauth");
});

// ----------------------------------------------------------------------------------------------- Canva --

test("Canva: connect with PKCE + client secret on the server, list designs, export and import, rotated refresh token kept", async () => {
  const basic = `Basic ${Buffer.from("canva-id:canva-secret").toString("base64")}`;
  let polls = 0;
  const { svc, db, fetchImpl } = setup({ fetchRoutes: [
    [(u, o) => u === "https://api.canva.com/rest/v1/oauth/token" && String(o.body).includes("authorization_code"), (_u, o) => (o.headers.Authorization === basic ? json({ access_token: "c-at", refresh_token: "c-rt", expires_in: 14400 }) : json({ error: "invalid_client" }, 401))],
    [(u, o) => u === "https://api.canva.com/rest/v1/oauth/token" && String(o.body).includes("refresh_token"), () => json({ access_token: "c-at2", refresh_token: "c-rt2", expires_in: 14400 })],
    [(u) => u === "https://api.canva.com/rest/v1/users/me/profile", () => json({ profile: { display_name: "Asha K" } })],
    [(u) => u.startsWith("https://api.canva.com/rest/v1/designs?"), () => json({ items: [{ id: "DAF1", title: "Sale poster", thumbnail: { url: "https://document-export.canva.com/t.png", width: 300, height: 400 }, page_count: 1 }], continuation: "next-1" })],
    [(u) => u === "https://api.canva.com/rest/v1/designs/DAF1", () => json({ design: { id: "DAF1", title: "Sale poster" } })],
    [(u, o) => u === "https://api.canva.com/rest/v1/exports" && o.method === "POST", (_u, o) => { assert.deepEqual(JSON.parse(o.body), { design_id: "DAF1", format: { type: "png" } }); return json({ job: { id: "ex1", status: "in_progress" } }); }],
    [(u) => u === "https://api.canva.com/rest/v1/exports/ex1", () => (++polls < 2 ? json({ job: { id: "ex1", status: "in_progress" } }) : json({ job: { id: "ex1", status: "success", urls: ["https://export-download.canva.com/abc/poster.png?X-Amz=1"] } }))],
    [(u) => u.startsWith("https://export-download.canva.com/"), () => bytes(PNG, "image/png")],
  ] });
  const { url } = await svc.startOAuth(CTX, "canva", "https://app.example/m");
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://www.canva.com/api/oauth/authorize");
  assert.equal(u.searchParams.get("code_challenge_method"), "s256");
  assert.equal(u.searchParams.get("scope"), "design:meta:read design:content:read profile:read");
  assert.ok(!url.includes("canva-secret"));
  const out = await svc.oauthCallback({ state: u.searchParams.get("state"), code: "cc" });
  assert.deepEqual([out.provider, out.email], ["canva", "Asha K"]);

  const designs = await svc.canvaDesigns(CTX, { query: "sale" });
  assert.deepEqual([designs.items[0].title, designs.continuation], ["Sale poster", "next-1"]);

  db.store.set("MediaConnection/u1_acc1_canva", { ...db.store.get("MediaConnection/u1_acc1_canva"), access_token_expires_at: 0 });
  const res = await svc.canvaImport(CTX, { designIds: ["DAF1"], format: "png", folder: "root" });
  assert.equal(res.files[0].name, "Sale poster.png");
  assert.equal(res.files[0].source, "canva");
  assert.equal(res.files[0].canva_design_id, "DAF1");
  assert.equal(decryptToken(db.store.get("MediaConnection/u1_acc1_canva").refresh_token_enc, ENC), "c-rt2", "Canva's rotated refresh token replaces the old one");
  assert.ok(fetchImpl.calls.filter((c) => c.url.startsWith("https://api.canva.com/rest/v1/exports/ex1")).length >= 2, "the export job is polled");
});

// -------------------------------------------------------------------------------------------------- AI --

test("AI images: prepaid before the model call, captured once stored; refunded when nothing comes back", async () => {
  const events = [];
  const billing = {
    limitBytes: async () => null,
    authorizeAiImage: async (acc, ref) => { events.push(["authorize", acc, ref.startsWith("aiimg:")]); return { ref }; },
    captureAiImage: async (acc) => { events.push(["capture", acc]); },
    releaseAiImage: async (acc) => { events.push(["release", acc]); },
  };
  const ok = setup({ billing, fetchRoutes: [[(u) => u === "https://api.openai.com/v1/images/generations", (_u, o) => {
    const body = JSON.parse(o.body);
    assert.deepEqual([body.model, body.size, body.n], ["gpt-image-1", "1536x1024", 1]);
    assert.equal(o.headers.Authorization, "Bearer openai-secret");
    return json({ data: [{ b64_json: PNG.toString("base64") }] });
  }]] });
  const res = await ok.svc.aiGenerate(CTX, { prompt: "  A bright   flat-lay of fruit  ", shape: "landscape", folder: "f1" });
  assert.equal(res.file.name, "A bright flat-lay of fruit.png");
  assert.equal(res.file.source, "ai");
  assert.equal(res.file.ai.prompt, "A bright flat-lay of fruit");
  assert.deepEqual([res.file.width, res.file.height], [1536, 1024]);
  assert.equal(res.charged, true);
  assert.deepEqual(events, [["authorize", "acc1", true], ["capture", "acc1"]]);

  events.length = 0;
  const bad = setup({ billing, fetchRoutes: [[() => true, () => json({ error: { message: "Your request was rejected by the safety system." } }, 400)]] });
  await assert.rejects(bad.svc.aiGenerate(CTX, { prompt: "something refused" }), /safety system/);
  assert.deepEqual(events.map((e) => e[0]), ["authorize", "release"]);
  assert.equal(filesOf(bad.db).length, 0);
  await assert.rejects(ok.svc.aiGenerate(CTX, { prompt: "x" }), /a few words/);
});

// ------------------------------------------------------------------------------------- billing + wiring --

test("billing: AI images are a platform service with a rate; every plan states its Media Storage limit", () => {
  const core = require("../src/billing/core");
  const { whoPays } = require("../src/billing/whoPays");
  assert.ok(core.RATE_CARD.ai_image.micros > 0);
  assert.deepEqual(whoPays("ai_image"), { payer: "platform", billed: true, reason: "platform_service" });
  for (const p of core.PLANS) assert.equal(p.limits.media_storage_gb, -1, `${p.id}: no Media Storage cap (GoHighLevel has none)`);
  const hooks = require("../src/billing/hooks");
  for (const fn of ["authorizeAiImage", "recordAiImage", "releaseAiImage"]) assert.equal(typeof hooks[fn], "function");
});

test("wiring: functions registered, callables placed in a region, the OAuth callback stays in us-central1, entry points current", () => {
  const root = path.join(__dirname, "..");
  const index = fs.readFileSync(path.join(root, "index.js"), "utf8");
  for (const name of ["mediaLibrary", "mediaZip", "mediaOAuthCallback"]) assert.match(index, new RegExp(`${name}: require\\("./src/media/api"\\)\\.${name}`));
  const regions = require("../src/functionRegions.json");
  assert.ok(regions["us-west1"].includes("mediaLibrary") && regions["us-west1"].includes("mediaZip"));
  assert.ok(!Object.entries(regions).some(([k, v]) => !k.startsWith("_") && v.includes("mediaOAuthCallback")));
  const entry = require("../src/entryPoints.json");
  assert.deepEqual(entry.mediaLibrary, ["src/media/api.js", "mediaLibrary"]);
  assert.deepEqual(entry.mediaZip, ["src/media/api.js", "mediaZip"]);
  const api = require("../src/media/api");
  assert.equal(api.WRITE_ACTIONS.ai_generate, "create");
  assert.equal(api.WRITE_ACTIONS.replace, "edit");
  assert.ok(api.READ_ACTIONS.has("stock_search") && !api.WRITE_ACTIONS.status);
  const { EXCLUDED_COLLECTIONS } = require("../src/dataRights/collections");
  const { TENANT_COLLECTIONS } = require("../src/billing/lifecycle");
  assert.ok(EXCLUDED_COLLECTIONS.MediaConnection && TENANT_COLLECTIONS.includes("MediaConnection"));
});
