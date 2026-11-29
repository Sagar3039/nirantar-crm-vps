/**
 * Social Planner on a real PostgreSQL with a fake network (never a real social account): status / permissions,
 * Bluesky connect (tokens + app password sealed with CREDENTIALS_KEY), drafts and scheduled posts, the browser lists,
 * the publishing sweep (and AUTOMATED_SENDS=off), connect invites through the public route, platform app settings.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { socialPublishPass } from "../src/social/index.js";

const KEY = "22".repeat(32);
const APP = "https://app.example.test";
const jwt = (expS) => `h.${Buffer.from(JSON.stringify({ exp: expS })).toString("base64url")}.s`;

const calls = [];
function net(url, init = {}) {
  const u = new URL(url);
  calls.push({ method: init.method || "GET", host: u.host, path: u.pathname, body: init.body ? JSON.parse(init.body) : null, auth: init.headers?.Authorization || null });
  const json = (status, j) => Promise.resolve({ status, ok: status < 300, headers: { "content-type": "application/json" }, text: async () => JSON.stringify(j) });
  if (u.pathname.endsWith("com.atproto.identity.resolveHandle")) return json(400, { error: "InvalidRequest" });
  if (u.pathname.endsWith("com.atproto.server.createSession")) {
    return json(200, { accessJwt: jwt(Math.floor(Date.now() / 1000) + 7200), refreshJwt: jwt(Math.floor(Date.now() / 1000) + 86400 * 30), did: "did:plc:shop", handle: "shop.bsky.social" });
  }
  if (u.pathname.endsWith("app.bsky.actor.getProfile")) return json(200, { displayName: "Shop" });
  if (u.pathname.endsWith("com.atproto.repo.createRecord")) return json(200, { uri: "at://did:plc:shop/app.bsky.feed.post/1", cid: "c1" });
  return json(404, { error: "NotFound" });
}

const config = { logger: false, streamSecret: "stream-secret", corsOrigins: [APP], publicBaseUrl: APP, publicApiUrl: "https://api.example.test/api", emailTransport: null, credentialsKey: KEY, socialFetch: net, metaEnv: { APP_ORIGIN: APP } };
let db;
let app;
before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => { await app?.close(); await db?.stop(); });

const plan = (uid, op, data = {}) => app.inject({ method: "POST", url: "/v1/callables/socialPlanner", headers: { ...auth(uid), origin: APP }, payload: { op, accountId: "S1", ...data } });
const one = async (sql, p = []) => (await db.pool.query(sql, p)).rows[0];
let accountId;

test("status: networks with set-up state, permissions; outsiders refused", async () => {
  const r = await plan("staff", "status");
  assert.equal(r.statusCode, 200, r.body);
  const bsky = r.json().networks.find((n) => n.id === "bluesky");
  assert.equal(bsky.configured, true);
  assert.equal(r.json().networks.find((n) => n.id === "linkedin").configured, false);
  assert.equal(r.json().can_create, true);
  assert.equal((await plan("viewer", "status")).json().can_create, false);
  assert.equal((await plan("outsider", "status")).statusCode, 403);
});

test("Bluesky connect: credential sealed (tokens and app password never in clear), account listed", async () => {
  const r = await plan("staff", "connect_bluesky", { handle: "shop.bsky.social", appPassword: "abcd-efgh-ijkl-mnop" });
  assert.equal(r.statusCode, 200, r.body);
  accountId = r.json().connected[0].id;
  const cred = await one("SELECT doc FROM app_social_credentials WHERE sub_account_id = 'S1'");
  assert.match(cred.doc.access_token_enc, /^v1\./);
  assert.match(cred.doc.secret_enc, /^v1\./);
  assert.ok(!JSON.stringify(cred.doc).includes("abcd-efgh-ijkl-mnop"));
  const list = await app.inject({ method: "GET", url: "/v1/accounts/S1/social/accounts", headers: auth("staff") });
  assert.equal(list.statusCode, 200, list.body);
  assert.equal(list.json().items[0].network, "bluesky");
  assert.equal(list.json().items[0].name, "Shop");
  assert.equal((await app.inject({ method: "GET", url: "/v1/accounts/S1/social/credentials", headers: auth("staff") })).statusCode, 404);
});

test("posts: draft, scheduled; viewers cannot create; the sweep publishes what is due (never with AUTOMATED_SENDS=off)", async () => {
  const d = await plan("staff", "save_post", { mode: "draft", post: { text: "Draft idea" }, account_ids: [accountId] });
  assert.equal(d.statusCode, 200, d.body);
  assert.equal(d.json().status, "draft");
  assert.equal((await plan("viewer", "save_post", { mode: "draft", post: { text: "x" } })).statusCode, 403);
  const when = new Date(Date.now() + 10 * 60 * 1000);
  const date = when.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const time = when.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });
  const s = await plan("staff", "save_post", { mode: "schedule", post: { text: "Big sale this Friday" }, account_ids: [accountId], date, time });
  assert.equal(s.statusCode, 200, s.body);
  assert.equal(s.json().status, "scheduled");
  const posts = await app.inject({ method: "GET", url: "/v1/accounts/S1/social/posts", headers: auth("staff") });
  assert.equal(posts.json().items.length, 2);
  assert.ok(!("lease_owner" in posts.json().items[0]));

  // it is due now (the post and its target)
  const due = (await one("SELECT doc FROM app_social_posts WHERE id = $1", [s.json().id])).doc;
  for (const t of Object.values(due.targets)) t.next_ms = Date.now() - 1000;
  await db.pool.query("UPDATE app_social_posts SET doc = $2 WHERE id = $1", [s.json().id, { ...due, due_ms: Date.now() - 1000 }]);
  assert.deepEqual(await socialPublishPass(db.pool, config, { env: { AUTOMATED_SENDS: "off" } }), { skipped: "AUTOMATED_SENDS=off" });
  assert.equal(calls.filter((c) => c.path.endsWith("createRecord")).length, 0);
  await socialPublishPass(db.pool, config, { env: {} });
  const sent = calls.filter((c) => c.path.endsWith("createRecord"));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.record.text, "Big sale this Friday");
  const post = await one("SELECT doc FROM app_social_posts WHERE id = $1", [s.json().id]);
  assert.equal(post.doc.status, "published");
});

test("connect invite: link for the client, public invite route scoped to the token", async () => {
  const r = await plan("staff", "create_invite", { email: "client@example.test", days: 7 });
  assert.equal(r.statusCode, 200, r.body);
  const token = new URL(r.json().url).pathname.split("/").pop();
  const info = await app.inject({ method: "POST", url: "/v1/public/social/invite", headers: { origin: APP }, payload: { op: "info", token } });
  assert.equal(info.statusCode, 200, info.body);
  assert.equal(info.json().accounts.length, 1);
  const bad = await app.inject({ method: "POST", url: "/v1/public/social/invite", headers: { origin: APP }, payload: { op: "info", token: "x".repeat(48) } });
  assert.equal(bad.statusCode, 412);
  const stored = await one("SELECT id FROM app_social_invites");
  assert.notEqual(stored.id, token); // stored by hash only
});

test("platform app settings: platform admin only, client secret sealed", async () => {
  assert.equal((await plan("staff", "app_status")).statusCode, 403);
  const r = await plan("platform", "save_app", { app: "linkedin", client_id: "78abcdef", client_secret: "WPL_AP1.secretvalue1234" });
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(!r.body.includes("secretvalue1234"));
  const doc = (await one("SELECT doc FROM app_platform_secrets WHERE id = 'social'")).doc;
  assert.match(doc.linkedin.client_secret_enc, /^v1\./);
  assert.equal((await plan("staff", "status")).json().networks.find((n) => n.id === "linkedin").configured, true);
});
