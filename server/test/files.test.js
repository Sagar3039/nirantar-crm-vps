/** Files and Media Storage on a real PostgreSQL and a temp files folder (src/files). */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import * as S from "../src/files/store.js";

let db;
let app;
let dir;
const API = "https://crm.example.test/api";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000030000000208060000009d74981b0000000049454e44ae426082", "hex"); // 3 x 2

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  dir = mkdtempSync(path.join(tmpdir(), "nf-files-"));
  // an object copied from the Firebase mirror (no stored_files row) and a private conversation attachment
  mkdirSync(path.join(dir, "accounts/S1/media/root"), { recursive: true });
  writeFileSync(path.join(dir, "accounts/S1/media/root/1700000000000_pic 1.png"), PNG);
  mkdirSync(path.join(dir, "accounts/S1/conversations/c1"), { recursive: true });
  writeFileSync(path.join(dir, "accounts/S1/conversations/c1/note.txt"), "hello private");
  mkdirSync(path.join(dir, "accounts/S1/branding"), { recursive: true });
  writeFileSync(path.join(dir, "accounts/S1/branding/logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
  mkdirSync(path.join(dir, "support/t1"), { recursive: true });
  writeFileSync(path.join(dir, "support/t1/shot.png"), PNG);
  const config = { logger: false, streamSecret: "test-secret", corsOrigins: [], publicApiUrl: API, files: { dir, secureCookie: false }, emailTransport: null };
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const get = (url, headers = {}) => app.inject({ method: "GET", url, headers });
const upload = (url, body, type, who = "owner1") => app.inject({ method: "POST", url, payload: body, headers: { ...auth(who), "content-type": type } });
const cfg = () => ({ ...S.filesConfig({}, { publicApiUrl: API, streamSecret: "test-secret" }), dir });

describe("pure path rules", () => {
  test("classify: public, link, private, platform; bad paths refused", () => {
    assert.equal(S.classify("accounts/S1/branding/logo.png").kind, "public");
    assert.equal(S.classify("users/u1/a.jpg").kind, "public");
    assert.equal(S.classify("accounts/S1/media/root/a.png").kind, "link");
    assert.equal(S.classify("accounts/S1/media/_replace/a.png").kind, "private");
    assert.deepEqual(S.classify("accounts/S1/conversations/c/a.png"), { path: "accounts/S1/conversations/c/a.png", kind: "private", accountId: "S1" });
    assert.equal(S.classify("exports/S1/x.zip").accountId, "S1");
    assert.equal(S.classify("support/t1/x.png").kind, "platform");
    for (const bad of ["", "../etc/passwd", "accounts/S1/../S2/x", "accounts//x", "accounts/S1", "a/\0b"]) assert.equal(S.classify(bad), null, bad);
    assert.throws(() => S.diskPath(cfg(), "../x"));
  });
  test("signatures expire and are bound to the path", () => {
    const c = cfg();
    const { url, exp } = S.signPath(c, "accounts/S1/conversations/c1/note.txt", { ttlS: 60 });
    const sig = new URL(url).searchParams.get("sig");
    assert.ok(url.startsWith(`${API}/v1/files/accounts/S1/conversations/c1/note.txt?exp=`));
    assert.equal(S.verifySig(c, "accounts/S1/conversations/c1/note.txt", exp, sig), true);
    assert.equal(S.verifySig(c, "accounts/S2/conversations/c1/note.txt", exp, sig), false);
    assert.equal(S.verifySig(c, "accounts/S1/conversations/c1/note.txt", exp, sig, (exp + 1) * 1000), false);
    assert.equal(S.verifySig(c, "accounts/S1/conversations/c1/note.txt", exp + 100, sig), false);
    const s = S.sessionCookie(c, "staff");
    assert.match(s.header, /^nf_files=.+; Path=\/api\/v1\/files; Max-Age=3600; HttpOnly; SameSite=Lax; Secure$/);
    assert.equal(S.readSession(c, `a=b; nf_files=${s.value}`).uid, "staff");
    assert.equal(S.readSession(c, `nf_files=${s.value}x`), null);
  });
});

describe("GET /v1/files/*", () => {
  test("media links work for anyone (Firebase token-URL parity), with nosniff and a sandbox CSP", async () => {
    const r = await get("/v1/files/accounts/S1/media/root/1700000000000_pic%201.png");
    assert.equal(r.statusCode, 200);
    assert.equal(r.headers["content-type"], "image/png");
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.match(r.headers["content-security-policy"], /sandbox/);
    assert.match(r.headers["content-disposition"], /^inline/);
    assert.deepEqual(r.rawPayload, PNG);
    const range = await get("/v1/files/accounts/S1/media/root/1700000000000_pic%201.png", { range: "bytes=0-7" });
    assert.equal(range.statusCode, 206);
    assert.equal(range.headers["content-range"], `bytes 0-7/${PNG.length}`);
    assert.equal(range.rawPayload.length, 8);
    assert.equal((await get("/v1/files/accounts/S1/media/root/missing.png")).statusCode, 404);
    assert.equal((await get("/v1/files/accounts/S1/..%2fS2/x")).statusCode, 404);
  });

  test("an SVG (could carry script) is a download, never inline", async () => {
    const r = await get("/v1/files/accounts/S1/branding/logo.svg");
    assert.equal(r.statusCode, 200);
    assert.match(r.headers["content-disposition"], /^attachment/);
  });

  test("private files: sign-in + access to the sub-account, a signed link, or the file-session cookie", async () => {
    const url = "/v1/files/accounts/S1/conversations/c1/note.txt";
    assert.equal((await get(url)).statusCode, 401);
    assert.equal((await get(url, auth("outsider"))).statusCode, 403);
    const ok = await get(url, auth("staff"));
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body, "hello private");
    assert.match(ok.headers["cache-control"], /^private/);

    const signed = await app.inject({ method: "POST", url: "/v1/files/sign", headers: auth("staff"), payload: { paths: ["/api/v1/files/accounts/S1/conversations/c1/note.txt"] } });
    assert.equal(signed.statusCode, 200);
    const link = new URL(Object.values(signed.json().urls)[0]);
    assert.equal((await get(`${link.pathname.replace(/^\/api/, "")}${link.search}`)).body, "hello private");
    assert.equal((await get(`${url}?exp=${link.searchParams.get("exp")}&sig=AAAA`)).statusCode, 403);
    const denied = await app.inject({ method: "POST", url: "/v1/files/sign", headers: auth("outsider"), payload: { paths: ["accounts/S1/conversations/c1/note.txt"] } });
    assert.equal(denied.statusCode, 403);

    const sess = await app.inject({ method: "POST", url: "/v1/files/session", headers: auth("staff"), payload: {} });
    const cookie = sess.headers["set-cookie"].split(";")[0];
    assert.equal((await get(url, { cookie })).statusCode, 200);
    const outsiderCookie = (await app.inject({ method: "POST", url: "/v1/files/session", headers: auth("outsider"), payload: {} })).headers["set-cookie"].split(";")[0];
    assert.equal((await get(url, { cookie: outsiderCookie })).statusCode, 403);
  });

  test("support / platform files: platform admins only", async () => {
    assert.equal((await get("/v1/files/support/t1/shot.png", auth("subAdmin"))).statusCode, 403);
    assert.equal((await get("/v1/files/support/t1/shot.png", auth("platform"))).statusCode, 200);
  });
});

describe("Media Storage", () => {
  let fileId;
  let folderId;
  test("upload: type and size limits, contents must match the type, unique names, dimensions read", async () => {
    const r = await upload("/v1/accounts/S1/media/files?name=Logo.png", PNG, "image/png");
    assert.equal(r.statusCode, 201, r.body);
    const f = r.json().file;
    fileId = f.id;
    assert.equal(f.name, "Logo.png");
    assert.equal(f.folder, "root");
    assert.equal(f.width, 3);
    assert.equal(f.height, 2);
    assert.equal(f.size, PNG.length);
    assert.match(f.storage_path, /^accounts\/S1\/media\/root\/\d+_[0-9a-f]{12}_Logo\.png$/);
    assert.equal(f.url, `https://crm.example.test/api/v1/files/${f.storage_path}`);
    assert.ok(existsSync(path.join(dir, f.storage_path)));
    const again = await upload("/v1/accounts/S1/media/files?name=logo.png", PNG, "image/png");
    assert.equal(again.json().file.name, "logo (1).png");
    const served = await get(new URL(f.url).pathname.replace(/^\/api/, ""));
    assert.equal(served.headers["content-type"], "image/png");

    assert.equal((await upload("/v1/accounts/S1/media/files?name=x.html", "<html></html>", "text/html")).statusCode, 400);
    assert.equal((await upload("/v1/accounts/S1/media/files?name=x.png", "<!doctype html><script>1</script>", "image/png")).statusCode, 400);
    assert.equal((await upload("/v1/accounts/S1/media/files?name=x.png", PNG, "image/png", "viewer")).statusCode, 403);
    assert.equal((await upload("/v1/accounts/S1/media/files?name=x.png", PNG, "image/png", "outsider")).statusCode, 403);
    const big = await app.inject({ method: "POST", url: "/v1/accounts/S1/media/files?name=big.pdf", payload: Buffer.alloc(51 * 1024 * 1024, 1), headers: { ...auth("owner1"), "content-type": "application/pdf" } });
    assert.equal(big.statusCode, 413);
    assert.equal((await upload("/v1/accounts/S1/media/files?name=t.txt", "plain words", "text/plain")).statusCode, 201, "text/plain is a file, not a JSON-ish body");
  });

  test("folders: unique names among siblings, never inside themselves; move / rename / tags; list", async () => {
    const mk = (name, parent) => app.inject({ method: "POST", url: "/v1/accounts/S1/media/folders", headers: auth("owner1"), payload: { name, parent } });
    const a = await mk("Brand", "root");
    assert.equal(a.statusCode, 201);
    folderId = a.json().folder.id;
    assert.equal((await mk("brand", "root")).statusCode, 409);
    const child = (await mk("Logos", folderId)).json().folder;
    const loop = await app.inject({ method: "PATCH", url: `/v1/accounts/S1/media/folders/${folderId}`, headers: auth("owner1"), payload: { parent: child.id } });
    assert.equal(loop.statusCode, 400);
    const mv = await app.inject({ method: "PATCH", url: `/v1/accounts/S1/media/files/${fileId}`, headers: auth("owner1"), payload: { folder: folderId, name: "Main logo.png", tags: ["Brand", "brand", " Logo "] } });
    assert.equal(mv.statusCode, 200, mv.body);
    assert.deepEqual(mv.json().file.tags, ["brand", "logo"]);
    assert.equal(mv.json().file.folder, folderId);
    const list = await get("/v1/accounts/S1/media", auth("viewer"));
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().folders.length, 2);
    assert.ok(list.json().files.some((f) => f.id === fileId && f.name === "Main logo.png"));
    assert.ok(list.json().usedBytes > 0);
    assert.equal((await get("/v1/accounts/S1/media", auth("outsider"))).statusCode, 403);
    const { rows } = await db.pool.query("SELECT topic FROM outbox WHERE entity_type = 'media_file' AND entity_id = $1 ORDER BY id", [fileId]);
    assert.deepEqual(rows.map((r) => r.topic), ["media_file.created", "media_file.updated"]);
  });

  test("replace keeps the link; poster; signed download; delete needs explicit delete and removes the object", async () => {
    const before = (await get("/v1/accounts/S1/media", auth("owner1"))).json().files.find((f) => f.id === fileId);
    const bigger = Buffer.from("89504e470d0a1a0a0000000d49484452000000080000000408060000009d74981b0000000049454e44ae426082", "hex");
    const rep = await upload(`/v1/accounts/S1/media/files/${fileId}/replace`, bigger, "image/png");
    assert.equal(rep.statusCode, 200, rep.body);
    assert.equal(rep.json().file.url, before.url);
    assert.equal(rep.json().file.width, 8);
    assert.equal((await upload(`/v1/accounts/S1/media/files/${fileId}/replace`, "%PDF-1.4", "application/pdf")).statusCode, 400);
    const poster = await upload(`/v1/accounts/S1/media/files/${fileId}/poster`, PNG, "image/png");
    assert.match(poster.json().file.poster_path, /^accounts\/S1\/media\/_posters\//);
    const dl = await get(`/v1/accounts/S1/media/files/${fileId}/download`, auth("viewer"));
    assert.match(dl.json().url, /\?exp=\d+&sig=[\w-]+&download=Main%20logo\.png$/);
    const viaLink = await get(`${new URL(dl.json().url).pathname.replace(/^\/api/, "")}${new URL(dl.json().url).search}`);
    assert.match(viaLink.headers["content-disposition"], /^attachment; filename="Main logo.png"/);

    assert.equal((await app.inject({ method: "DELETE", url: `/v1/accounts/S1/media/files/${fileId}`, headers: auth("staff") })).statusCode, 403);
    const del = await app.inject({ method: "DELETE", url: `/v1/accounts/S1/media/files/${fileId}`, headers: auth("staffDelete") });
    assert.equal(del.statusCode, 403, "staffDelete may delete contacts, not media (module general)");
    const ok = await app.inject({ method: "DELETE", url: `/v1/accounts/S1/media/files/${fileId}`, headers: auth("subAdmin") });
    assert.equal(ok.statusCode, 200);
    assert.equal(existsSync(path.join(dir, before.storage_path)), false);
    assert.equal(existsSync(path.join(dir, poster.json().file.poster_path)), false);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM stored_files WHERE path = $1", [before.storage_path])).rows[0].n, 0);
  });

  test("uploads outside Media Storage: area rules, private ones come back with a signed link", async () => {
    const r = await upload("/v1/accounts/S1/uploads?area=conversations&name=photo.png", PNG, "image/png", "staff");
    assert.equal(r.statusCode, 201, r.body);
    assert.match(r.json().path, /^accounts\/S1\/conversations\//);
    assert.ok(r.json().signed_url.includes("&sig="));
    assert.equal((await upload("/v1/accounts/S1/uploads?area=branding&name=l.png", PNG, "image/png", "staff")).statusCode, 403, "branding = admins");
    assert.equal((await upload("/v1/accounts/S1/uploads?area=branding&name=l.png", PNG, "image/png", "subAdmin")).statusCode, 201);
    assert.equal((await upload("/v1/accounts/S1/uploads?area=contacts&name=a.pdf", "%PDF", "application/pdf", "staff")).statusCode, 400);
    assert.equal((await upload("/v1/accounts/S1/uploads?area=../x&name=a.pdf", "%PDF", "application/pdf", "staff")).statusCode, 400);
  });
});
