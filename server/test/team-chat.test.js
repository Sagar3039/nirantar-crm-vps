/**
 * Team chat (src/conversations/teamChat.js) on a real PostgreSQL: direct messages and channels, unread / read state,
 * mentions and bell entries, own-message edit / delete, files, and who may NOT get in: another sub-account, a person of
 * the sub-account who is not in the chat, a removed member, someone whose access to the sub-account was taken away.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS, SUBS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import * as tenancy from "../src/repo/tenancy.js";
import { buildApp } from "../src/app.js";

const person = (full_name, extra = {}) => ({ status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], full_name, email: `${full_name.toLowerCase()}@example.test`, ...extra });
Object.assign(USERS, { ann: person("Ann"), ben: person("Ben"), cat: person("Cat"), bothSubs: person("Both", { assigned_subaccounts: ["S1", "S3"] }), noConv: person("Nora", { permissions: { conversations: { enabled: false } } }) });
Object.assign(SUBS, { S3: { id: "S3", agency_id: "A1" } });

let db;
let app;
let dir;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  dir = mkdtempSync(path.join(tmpdir(), "tc-files-"));
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "test-secret", corsOrigins: [], publicApiUrl: "https://crm.example.test/api", files: { dir, secureCookie: false } } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const call = (method, url, uid, body, acc = "S1") => app.inject({ method, url: `/v1/accounts/${acc}/team-chats${url}`, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, uid, body, code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, `${method} ${url} as ${uid}: ${r.body}`);
  return r.json();
};
const channel = async (uid, name, member_ids) => (await ok("POST", "", uid, { kind: "channel", name, member_ids }, 201)).chat;
const post = async (uid, chat, body, extra = {}) => (await ok("POST", `/${chat.id}/messages`, uid, { body, ...extra }, 201)).message;
const mine = async (uid) => ok("GET", "", uid);
const bell = async (uid) => (await db.pool.query("SELECT * FROM staff_notifications WHERE user_id = $1 AND type LIKE 'team_chat%' ORDER BY created_at", [uid])).rows;

describe("direct messages", () => {
  test("one chat per pair, whoever starts it; unread, read state and the bell", async () => {
    const { chat } = await ok("POST", "", "ann", { kind: "dm", user_id: "ben" }, 201);
    const again = await ok("POST", "", "ben", { kind: "dm", user_id: "ann" }, 201);
    assert.equal(again.chat.id, chat.id);
    assert.deepEqual(chat.members.map((m) => m.name).sort(), ["Ann", "Ben"]);

    await post("ann", chat, "hello");
    await post("ann", chat, "are you there?");
    assert.equal((await mine("ben")).unread, 2);
    assert.equal((await ok("GET", "/unread", "ben")).unread, 2);
    assert.equal((await mine("ann")).unread, 0, "own messages are not unread");
    const b = await bell("ben");
    assert.equal(b.length, 1, "one bell entry per chat, not one per message");
    assert.equal(b[0].body, "are you there?");
    assert.match(b[0].link, /\/account\/S1\/conversations\?teamChat=/);

    await ok("POST", `/${chat.id}/read`, "ben", { seq: 1 });
    assert.equal((await mine("ben")).unread, 1);
    await ok("POST", `/${chat.id}/read`, "ben", { seq: 999 });
    const seen = (await mine("ann")).chats.find((c) => c.id === chat.id);
    assert.equal(seen.members.find((m) => m.id === "ben").last_read_seq, 2, "never past the last message");
    assert.equal((await bell("ben"))[0].read, true, "reading the chat clears its bell entry");
    await ok("POST", `/${chat.id}/read`, "ben", { seq: 1 });
    assert.equal((await mine("ben")).unread, 0, "the read mark never moves back");
  });

  test("a direct message cannot be renamed, left or extended", async () => {
    const { chat } = await ok("POST", "", "ann", { kind: "dm", user_id: "ben" }, 201);
    assert.equal((await call("PATCH", `/${chat.id}`, "ann", { name: "x" })).statusCode, 412);
    assert.equal((await call("POST", `/${chat.id}/members`, "ann", { user_ids: ["cat"] })).statusCode, 412);
    assert.equal((await call("DELETE", `/${chat.id}/members/ann`, "ann")).statusCode, 412);
  });

  test("only with people of the sub-account", async () => {
    for (const user_id of ["outsider", "unassigned", "suspended", "nobody", "ann", ""]) {
      assert.equal((await call("POST", "", "ann", { kind: "dm", user_id })).statusCode, 400, user_id);
    }
  });
});

describe("channels", () => {
  test("create, rename, add, remove, leave", async () => {
    const c = await channel("ann", "  Front   desk ", ["ben"]);
    assert.equal(c.name, "Front desk");
    assert.equal((await ok("PATCH", `/${c.id}`, "ben", { name: "Sales" })).chat.name, "Sales");
    await post("ann", c, "before cat");
    const added = (await ok("POST", `/${c.id}/members`, "ben", { user_ids: ["cat"] })).chat;
    assert.equal(added.members.length, 3);
    assert.equal((await mine("cat")).chats.find((x) => x.id === c.id).unread, 0, "older messages are not unread for a new person");
    assert.equal((await call("POST", `/${c.id}/members`, "ann", { user_ids: ["outsider"] })).statusCode, 400);

    assert.equal((await call("DELETE", `/${c.id}/members/cat`, "ben")).statusCode, 403, "ben neither made it nor is an admin");
    assert.equal((await ok("DELETE", `/${c.id}/members/cat`, "ann")).chat.members.length, 2);
    await ok("DELETE", `/${c.id}/members/ben`, "ben");
    assert.equal((await call("GET", `/${c.id}/messages`, "ben")).statusCode, 404);
    assert.equal((await mine("ann")).chats.find((x) => x.id === c.id).members.length, 1);
  });

  test("validation", async () => {
    assert.equal((await call("POST", "", "ann", { kind: "channel", name: " ", member_ids: ["ben"] })).statusCode, 400);
    assert.equal((await call("POST", "", "ann", { kind: "channel", name: "x", member_ids: [] })).statusCode, 400);
    assert.equal((await call("POST", "", "ann", { kind: "other" })).statusCode, 400);
    const c = await channel("ann", "Rules", ["ben"]);
    assert.equal((await call("POST", `/${c.id}/messages`, "ann", { body: "  " })).statusCode, 400);
    assert.equal((await call("POST", `/${c.id}/messages`, "ann", { body: "x".repeat(5001) })).statusCode, 400);
  });

  test("pages of messages, newest first page, no gaps under concurrent posts", async () => {
    const c = await channel("ann", "Busy", ["ben", "cat"]);
    await Promise.all(Array.from({ length: 12 }, (_, i) => post(["ann", "ben", "cat"][i % 3], c, `m${i}`)));
    const p1 = await ok("GET", `/${c.id}/messages?limit=5`, "ann");
    assert.deepEqual(p1.messages.map((m) => m.seq), [8, 9, 10, 11, 12]);
    assert.equal(p1.hasMore, true);
    const p2 = await ok("GET", `/${c.id}/messages?limit=10&before=8`, "ann");
    assert.deepEqual(p2.messages.map((m) => m.seq), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(p2.hasMore, false);
  });

  test("mentions ring members only; edit and delete are for the author", async () => {
    const c = await channel("ann", "Mentions", ["ben"]);
    const m = await post("ann", c, "@Ben look", { mentions: ["ben", "cat", "ann"] });
    assert.deepEqual(m.mentions, ["ben"]);
    const b = (await bell("ben")).find((x) => x.record_id === c.id);
    assert.equal(b.type, "team_chat_mention");
    assert.equal((await bell("cat")).filter((x) => x.record_id === c.id).length, 0);

    assert.equal((await call("PATCH", `/${c.id}/messages/${m.id}`, "ben", { body: "hacked" })).statusCode, 403);
    assert.equal((await call("DELETE", `/${c.id}/messages/${m.id}`, "ben")).statusCode, 403);
    const e = (await ok("PATCH", `/${c.id}/messages/${m.id}`, "ann", { body: "look here" })).message;
    assert.equal(e.body, "look here");
    assert.ok(e.edited_at);
    const d = (await ok("DELETE", `/${c.id}/messages/${m.id}`, "ann")).message;
    assert.equal(d.deleted, true);
    assert.equal(d.body, "");
    assert.equal((await mine("ben")).chats.find((x) => x.id === c.id).unread, 0, "a deleted message is not unread");
    assert.equal((await call("PATCH", `/${c.id}/messages/${m.id}`, "ann", { body: "back" })).statusCode, 404);
  });

  test("the live stream gets the chat id and no text", async () => {
    const c = await channel("ann", "Secret", ["ben"]);
    await post("ann", c, "very private words");
    const { rows } = await db.pool.query("SELECT * FROM outbox WHERE entity_type = 'team_chat' AND entity_id = $1", [c.id]);
    assert.ok(rows.length >= 2);
    assert.ok(rows.every((r) => r.sub_account_id === "S1" && r.before === null && r.after === null));
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM outbox WHERE coalesce(after::text, '') LIKE '%very private words%'")).rows[0].n, 0);
  });
});

describe("who may not get in", () => {
  let c;
  let m;
  const attempts = (id, mid) => [
    ["GET", `/${id}/messages`], ["POST", `/${id}/messages`, { body: "x" }], ["POST", `/${id}/read`, { seq: 1 }], ["PATCH", `/${id}`, { name: "x" }],
    ["POST", `/${id}/members`, { user_ids: ["cat"] }], ["DELETE", `/${id}/members/ben`], ["PATCH", `/${id}/messages/${mid}`, { body: "x" }], ["DELETE", `/${id}/messages/${mid}`],
  ];
  before(async () => {
    c = await channel("ann", "Closed", ["ben", "bothSubs"]);
    m = await post("ann", c, "inside");
  });

  test("a person of the sub-account who is not in the chat, admins and the agency owner included", async () => {
    for (const uid of ["cat", "subAdmin", "agencyOwner", "platform"]) {
      for (const [method, url, body] of attempts(c.id, m.id)) assert.equal((await call(method, url, uid, body)).statusCode, 404, `${uid} ${method} ${url}`);
      assert.ok(!(await mine(uid)).chats.some((x) => x.id === c.id));
    }
  });

  test("another sub-account: strangers are refused, and a member cannot reach the chat through a second sub-account", async () => {
    for (const uid of ["outsider", "otherOwner", "unassigned", "pending", "suspended"]) {
      assert.equal((await call("GET", "", uid)).statusCode, 403, uid);
      for (const [method, url, body] of attempts(c.id, m.id)) assert.equal((await call(method, url, uid, body)).statusCode, 403, `${uid} ${method} ${url}`);
    }
    for (const [method, url, body] of attempts(c.id, m.id)) assert.equal((await call(method, url, "bothSubs", body, "S3")).statusCode, 404, `S3 ${method} ${url}`);
    assert.deepEqual((await call("GET", "", "bothSubs", undefined, "S3")).json().chats, []);
  });

  test("a removed member: no reading, posting, unread count or bell any more", async () => {
    const x = await channel("ann", "Removed", ["ben", "cat"]);
    await post("ann", x, "one");
    await ok("DELETE", `/${x.id}/members/cat`, "ann");
    for (const [method, url, body] of attempts(x.id, "none")) assert.equal((await call(method, url, "cat", body)).statusCode, 404, `${method} ${url}`);
    const before_ = (await ok("GET", "/unread", "cat")).unread;
    const bells = (await bell("cat")).length;
    await post("ann", x, "two");
    assert.equal((await ok("GET", "/unread", "cat")).unread, before_);
    assert.equal((await bell("cat")).length, bells);
  });

  test("a person taken out of the sub-account loses the chat and its notifications", async () => {
    const x = await channel("ann", "Gone", ["ben", "noConv"]);
    const was = USERS.ben;
    const gone = { ...was, assigned_subaccounts: [] };
    USERS.ben = gone;
    await tenancy.upsertUserDoc(db.pool, "ben", gone);
    try {
      for (const [method, url, body] of attempts(x.id, "none")) assert.equal((await call(method, url, "ben", body)).statusCode, 403, `${method} ${url}`);
      await post("ann", x, "ben is gone");
      assert.equal((await bell("ben")).filter((b) => b.record_id === x.id).length, 0);
      assert.equal((await mine("ann")).chats.find((k) => k.id === x.id).members.find((p) => p.id === "ben").active, false);
    } finally {
      USERS.ben = was;
      await tenancy.upsertUserDoc(db.pool, "ben", was);
    }
  });

  test("viewers and people without the Conversations permission cannot post", async () => {
    const x = await channel("ann", "Read only", ["viewer", "noConv"]);
    assert.equal((await call("GET", `/${x.id}/messages`, "viewer")).statusCode, 200);
    for (const uid of ["viewer", "noConv"]) {
      assert.equal((await call("POST", `/${x.id}/messages`, uid, { body: "hi" })).statusCode, 403, uid);
      assert.equal((await call("POST", "", uid, { kind: "dm", user_id: "ann" })).statusCode, 403, uid);
    }
    await ok("DELETE", `/${x.id}/members/viewer`, "viewer"); // leaving is always possible
  });
});

describe("files", () => {
  const upload = (chatId, uid, acc = "S1") => app.inject({ method: "POST", url: `/v1/accounts/${acc}/uploads?area=teamchat/${chatId}&name=notes.txt`, payload: "file text", headers: { ...auth(uid), "content-type": "text/plain" } });

  test("members upload, send and open a file; nobody else does", async () => {
    const c = await channel("ann", "Files", ["ben"]);
    const up = await upload(c.id, "ann");
    assert.equal(up.statusCode, 201, up.body);
    const f = up.json();
    assert.match(f.path, new RegExp(`^accounts/S1/teamchat/${c.id}/`));
    const m = await post("ann", c, "", { attachments: [{ path: f.path, name: "notes.txt" }] });
    assert.equal(m.attachments[0].content_type, "text/plain");
    assert.ok(m.attachments[0].url);

    const raw = (uid) => app.inject({ method: "GET", url: `/v1/files/${f.path}`, headers: auth(uid) });
    const sign = (uid) => app.inject({ method: "POST", url: "/v1/files/sign", headers: auth(uid), payload: { paths: [f.path] } });
    assert.equal((await raw("ben")).body, "file text");
    assert.equal((await sign("ben")).statusCode, 200);
    for (const uid of ["cat", "agencyOwner", "outsider"]) {
      assert.equal((await raw(uid)).statusCode, 403, uid);
      assert.equal((await sign(uid)).statusCode, 403, uid);
      assert.ok([403, 404].includes((await upload(c.id, uid)).statusCode), uid);
    }
  });

  test("a file of somewhere else cannot be attached", async () => {
    const a = await channel("ann", "A", ["ben"]);
    const b = await channel("ann", "B", ["cat"]);
    const f = (await upload(a.id, "ann")).json();
    for (const p of [f.path, `accounts/S1/teamchat/${b.id}/made-up.txt`, `accounts/S1/teamchat/${b.id}/../${a.id}/x`, "accounts/S2/teamchat/x/y.txt", "", null]) {
      assert.equal((await call("POST", `/${b.id}/messages`, "ann", { body: "x", attachments: [{ path: p }] })).statusCode, 400, String(p));
    }
  });
});
