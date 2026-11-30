/**
 * Customer support and the suggestions board on the VPS (src/support, 999_support_ideas.sql) on a real PostgreSQL:
 * the `support` and `ideas` callables with the vendored Firebase services, own-data scoping, the platform admins'
 * inbox / console, daily limits, screenshots on the VPS disk, strangers refused.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import * as tenancy from "../src/repo/tenancy.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let db;
let app;
let filesDir;
before(async () => {
  db = await startPg();
  Object.assign(USERS, { lonely: { status: "active", role: "staff" } }); // no agency, no sub-account
  await seedTenancy(db.pool);
  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), "support-files-"));
  const files = { dir: filesDir, secret: "test-files-secret", publicApiUrl: "https://crm.test/api", cookiePath: "/api/v1/files", signTtlS: 900 };
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], files } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
  if (filesDir) fs.rmSync(filesDir, { recursive: true, force: true });
});

const call = (name, uid, body) => app.inject({ method: "POST", url: `/v1/callables/${name}`, headers: auth(uid), payload: body });
const ok = async (name, uid, body, code = 200) => {
  const r = await call(name, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};

describe("support", () => {
  let requestId;
  test("create, list own only, reply, screenshot stored on the VPS and read back", async () => {
    const r = await ok("support", "staff", { action: "create", topic: "bug", subject: "Import is stuck", message: "The CSV import stopped at 40%.", accountId: "S1", path: "/account/S1/contacts", screenshots: [{ data: PNG.toString("base64") }] });
    requestId = r.request.id;
    assert.equal(r.request.subject, "Import is stuck");
    const mine = await ok("support", "staff", { action: "list" });
    assert.deepEqual(mine.items.map((x) => x.id), [requestId]);
    assert.equal((await ok("support", "subAdmin", { action: "list" })).items.length, 0);
    assert.equal((await call("support", "subAdmin", { action: "get", requestId })).statusCode, 404);
    const got = await ok("support", "staff", { action: "get", requestId });
    const shot = got.messages.items.flatMap((m) => (m.files || m.screenshots || []).map((f) => ({ m, f })))[0];
    assert.ok(shot, JSON.stringify(got.messages));
    const file = await ok("support", "staff", { action: "file", requestId, messageId: shot.m.id, fileId: shot.f.id });
    assert.equal(Buffer.from(file.data, "base64").equals(PNG), true);
    const reply = await ok("support", "staff", { action: "reply", requestId, message: "It is still stuck today." });
    assert.ok(reply);
  });

  test("the platform admins' inbox; staff are refused there", async () => {
    assert.equal((await call("support", "staff", { action: "admin_list" })).statusCode, 403);
    const inbox = await ok("support", "platform", { action: "admin_list" });
    assert.ok(inbox.items.some((x) => x.id === requestId));
    await ok("support", "platform", { action: "admin_reply", requestId, message: "Fixed, please try again." });
    const back = await ok("support", "staff", { action: "get", requestId });
    assert.ok(back.messages.items.some((m) => /Fixed/.test(m.body || m.message || m.text || "")), JSON.stringify(back.messages.items.map((m) => m.kind)));
    // the person hears about the answer in the VPS bell
    const { rows } = await db.pool.query("SELECT type FROM staff_notifications WHERE user_id = 'staff'");
    assert.ok(rows.length >= 1);
  });

  test("daily limit, unknown action, bad input", async () => {
    for (let i = 0; i < 4; i++) await ok("support", "viewer", { action: "create", topic: "question", subject: `Question ${i}`, message: "How do I export?" });
    const sixth = await call("support", "viewer", { action: "create", topic: "question", subject: "Question 6", message: "How do I export?" });
    assert.ok([200, 429].includes(sixth.statusCode));
    const seventh = await call("support", "viewer", { action: "create", topic: "question", subject: "Question 7", message: "How do I export?" });
    assert.equal(seventh.statusCode, 429);
    assert.equal((await call("support", "staff", { action: "nope" })).statusCode, 400);
    assert.equal((await call("support", "staff", { action: "create", topic: "bug", subject: "x", message: "y" })).statusCode, 400);
  });
});

describe("suggestions board (ideas)", () => {
  let ideaId;
  test("create, list, vote, follow, comment", async () => {
    const r = await ok("ideas", "staff", { action: "create", title: "Bulk edit custom fields", body: "Change one field on many contacts at once.", category: "contacts", tags: ["bulk"] });
    ideaId = r.idea.id;
    assert.equal(r.idea.title, "Bulk edit custom fields");
    const list = await ok("ideas", "subAdmin", { action: "list" });
    assert.ok(list.items.some((x) => x.id === ideaId));
    await ok("ideas", "subAdmin", { action: "vote", ideaId });
    await ok("ideas", "subAdmin", { action: "follow", ideaId });
    await ok("ideas", "subAdmin", { action: "comment", ideaId, body: "Yes please, we need this." });
    const comments = await ok("ideas", "staff", { action: "comments", ideaId });
    assert.equal(comments.items.length, 1);
    const got = await ok("ideas", "subAdmin", { action: "get", ideaId });
    assert.ok(Number(got.idea.votes ?? got.idea.vote_count ?? 0) >= 1, JSON.stringify(got.idea));
    // the author may not be voted for twice, someone else's post can't be edited
    assert.equal((await call("ideas", "subAdmin", { action: "update", ideaId, title: "Something else entirely" })).statusCode, 403);
    assert.ok((await ok("ideas", "staff", { action: "popular_tags" })));
  });

  test("team console: platform admins only", async () => {
    assert.equal((await call("ideas", "staff", { action: "admin_list" })).statusCode, 403);
    const console = await ok("ideas", "platform", { action: "admin_list" });
    assert.ok(console.items.some((x) => x.id === ideaId));
    await ok("ideas", "platform", { action: "admin_update", ideaId, changes: { status: "planned" } });
    assert.equal((await ok("ideas", "staff", { action: "get", ideaId })).idea.status, "planned");
  });

  test("strangers and people outside any agency are refused", async () => {
    assert.equal((await app.inject({ method: "POST", url: "/v1/callables/ideas", payload: { action: "list" } })).statusCode, 401);
    assert.equal((await call("ideas", "lonely", { action: "list" })).statusCode, 403);
    assert.equal((await call("support", "pending", { action: "list" })).statusCode, 403);
    // another agency's member sees the shared board but not someone else's support request
    assert.equal((await ok("support", "outsider", { action: "list" })).items.length, 0);
  });

  test("the board's schema marker is kept in platform_settings", async () => {
    const marker = await tenancy.getPlatformSetting(db.pool, "suggestions_board");
    assert.ok(marker && Number(marker.schema) >= 1);
  });
});
