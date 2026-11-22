/**
 * Social Planner connections and the client invite link (functions/src/social/connections.js, invite.js, api.js):
 *   - a network the platform admin hasn't set up can't start a sign-in
 *   - OAuth state: signed, one-time, expiring; PKCE for Google; tokens parked and stored encrypted, never in clear
 *   - choosing pages / profiles; Bluesky app-password connect; disconnect removes an unused sign-in
 *   - invite links: expiring, revocable, scoped to one sub-account, only connect / disconnect, audited
 */
const test = require("node:test");
const assert = require("node:assert");
const h = require("./helpers/socialHarness").setup({
  "SubAccount/S1": { name: "Chai Shop", agency_id: "A", timezone: "Asia/Kolkata" },
  "SubAccount/S2": { name: "Other Biz", agency_id: "A" },
});
const { fakeRes, seedAccount } = require("./helpers/socialHarness");

const config = require("../src/social/config");
const metaConfig = require("../src/conversations/meta/config");
const connections = require("../src/social/connections");
const invite = require("../src/social/invite");
const api = require("../src/social/api");

const who = { subAccountId: "S1", agencyId: "A", uid: "u1", name: "Asha" };
const ORIGIN = "http://localhost:5173";

async function enableMeta() {
  await h.db.collection("PlatformSecret").doc("meta").set({ app_id: "1234567", app_secret: "abcdefabcdefabcdef12", verify_token: "verifytoken1" });
  await config.writeSocialConfig({ meta: { enabled: true } });
  metaConfig.clearConfigCache();
  config.clearCache();
}

function metaLoginRoutes() {
  h.route("GET", /\/oauth\/access_token\?.*code=CODE1/, () => ({ body: { access_token: "short-user" } }));
  h.route("GET", /\/oauth\/access_token\?.*fb_exchange_token/, () => ({ body: { access_token: "long-user", expires_in: 5000000 } }));
  h.route("GET", /\/me\/permissions/, () => ({ body: { data: [{ permission: "pages_manage_posts", status: "granted" }] } }));
  h.route("GET", /\/me\/accounts/, () => ({ body: { data: [{ id: "111", name: "Chai Page", access_token: "PAGE-TOKEN-111", tasks: ["CREATE_CONTENT"], picture: { data: { url: "https://pic/1" } } }, { id: "222", name: "Second Page", access_token: "PAGE-TOKEN-222" }] } }));
}

const stateOf = (url) => new URL(url).searchParams.get("state");
const storeText = () => JSON.stringify([...h.db.store.entries()]);

test.beforeEach(async () => {
  for (const k of [...h.db.store.keys()]) if (!k.startsWith("SubAccount/")) h.db.store.delete(k);
  h.reset();
  config.clearCache();
  metaConfig.clearConfigCache();
});

test("connect: a network the platform admin hasn't set up can't start a sign-in, and says so", async () => {
  await assert.rejects(connections.connectUrl("facebook", who, { origin: ORIGIN }), /Facebook isn't set up by the platform admin/);
  await assert.rejects(connections.connectUrl("linkedin", who, { origin: ORIGIN }), /LinkedIn isn't set up by the platform admin/);
  const st = await config.networkStatuses(["bluesky", "tiktok"]);
  assert.deepStrictEqual(st.bluesky, { configured: true, reason: null }, "Bluesky needs no platform app");
  assert.strictEqual(st.tiktok.configured, false);
  // Meta app configured for Messenger only (publishing not switched on): still not set up for publishing
  await h.db.collection("PlatformSecret").doc("meta").set({ app_id: "1234567", app_secret: "abcdefabcdefabcdef12", verify_token: "verifytoken1" });
  metaConfig.clearConfigCache();
  assert.strictEqual((await config.networkStatuses(["instagram"])).instagram.configured, false);
});

test("connect: Facebook sign-in -> encrypted pending Pages -> choose -> accounts; the state works once", async () => {
  await enableMeta();
  const url = await connections.connectUrl("facebook", who, { origin: ORIGIN });
  const u = new URL(url);
  assert.strictEqual(u.origin + u.pathname, "https://www.facebook.com/v21.0/dialog/oauth");
  assert.strictEqual(u.searchParams.get("redirect_uri"), "https://us-east1-nirantarcrm.cloudfunctions.net/socialOAuthCallback");
  assert.deepStrictEqual(u.searchParams.get("scope").split(","), ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "business_management"]);
  const state = stateOf(url);
  metaLoginRoutes();
  const res = fakeRes();
  await connections.handleCallback({ query: { state, code: "CODE1" } }, res);
  assert.strictEqual(res.statusCode, 302);
  const back = new URL(res.redirectedTo);
  assert.strictEqual(back.origin + back.pathname, `${ORIGIN}/account/S1/marketing`);
  assert.strictEqual(back.searchParams.get("tab"), "social");
  const nonce = back.searchParams.get("social_pending");
  assert.ok(nonce);
  assert.ok(!storeText().includes("PAGE-TOKEN-111") && !storeText().includes("long-user"), "tokens are never stored in clear");
  // the same link again: refused
  const again = fakeRes();
  await connections.handleCallback({ query: { state, code: "CODE1" } }, again);
  assert.strictEqual(again.statusCode, 400);
  assert.match(again.body, /already used or has expired/);
  // someone else can't read or use the pending list
  await assert.rejects(connections.pendingTargets(nonce, { ...who, uid: "intruder" }), /not found/);
  await assert.rejects(connections.pendingTargets(nonce, { ...who, subAccountId: "S2" }), /not found/);
  const pending = await connections.pendingTargets(nonce, who);
  assert.deepStrictEqual(pending.targets.map((t) => [t.external_id, t.name, t.connected_here]), [["111", "Chai Page", false], ["222", "Second Page", false]]);
  const chosen = await connections.selectTargets(nonce, ["111"], who);
  assert.strictEqual(chosen.connected.length, 1);
  const acc = chosen.connected[0];
  assert.deepStrictEqual([acc.network, acc.name, acc.status, acc.connected_via], ["facebook", "Chai Page", "connected", "app"]);
  const accDoc = (await h.db.collection("SocialAccount").doc(acc.id).get()).data();
  assert.ok(!Object.keys(accDoc).some((k) => /token|secret/i.test(k)), "the browser-readable account has no secrets");
  const cred = (await h.db.collection("SocialCredential").doc(accDoc.credential_id).get()).data();
  assert.ok(cred.access_token_enc.startsWith("v1:"));
  assert.strictEqual(require("../src/social/credentials").open(cred).access_token, "PAGE-TOKEN-111", "the Page's own token");
  assert.strictEqual((await h.db.collection("SocialPending").doc(nonce).get()).exists, false, "the pending list is gone");
});

test("connect: a tampered or expired state is refused; a cancelled sign-in comes back with a message", async () => {
  await enableMeta();
  const state = stateOf(await connections.connectUrl("facebook", who, { origin: ORIGIN }));
  const [nonce] = state.split(".");
  const bad = fakeRes();
  await connections.handleCallback({ query: { state: `${nonce}.AAAA`, code: "x" } }, bad);
  assert.strictEqual(bad.statusCode, 400);
  const state2 = stateOf(await connections.connectUrl("facebook", who, { origin: ORIGIN }));
  await h.db.collection("SocialOAuthState").doc(state2.split(".")[0]).update({ expires_ms: Date.now() - 1 });
  const old = fakeRes();
  await connections.handleCallback({ query: { state: state2, code: "x" } }, old);
  assert.match(old.body, /expired/);
  const state3 = stateOf(await connections.connectUrl("facebook", who, { origin: "https://evil.example.com" }));
  const cancelled = fakeRes();
  await connections.handleCallback({ query: { state: state3, error: "access_denied", error_reason: "user_denied" } }, cancelled);
  const back = new URL(cancelled.redirectedTo);
  assert.notStrictEqual(back.origin, "https://evil.example.com", "never redirects to a foreign origin");
  assert.strictEqual(back.searchParams.get("social_error"), "Facebook connection was cancelled.");
});

test("connect: Google (YouTube) uses PKCE and offline access; the verifier never leaves the server", async () => {
  await config.writeSocialConfig({ google: { client_id: "abc123.apps.googleusercontent.com", client_secret_enc: config.encrypt("gsecretgsecret"), youtube: true, gbp: false } });
  config.clearCache();
  const url = new URL(await connections.connectUrl("youtube", who, { origin: ORIGIN }));
  assert.strictEqual(url.searchParams.get("code_challenge_method"), "S256");
  assert.strictEqual(url.searchParams.get("access_type"), "offline");
  assert.match(url.searchParams.get("scope"), /youtube\.upload/);
  await assert.rejects(connections.connectUrl("gbp", who, { origin: ORIGIN }), /Google Business Profile isn't set up/, "GBP needs its own switch");
  h.route("POST", /oauth2\.googleapis\.com\/token/, () => ({ body: { access_token: "ya29", refresh_token: "1//r", expires_in: 3599, scope: "openid https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly" } }));
  h.route("GET", /youtube\/v3\/channels/, () => ({ body: { items: [{ id: "UC1", snippet: { title: "Chai TV", customUrl: "@chaitv" } }] } }));
  const res = fakeRes();
  await connections.handleCallback({ query: { state: url.searchParams.get("state"), code: "G1" } }, res);
  const verifier = h.callsTo(/oauth2/)[0].body.code_verifier;
  assert.ok(verifier && verifier.length >= 43);
  assert.ok(!res.redirectedTo.includes(verifier));
  const nonce = new URL(res.redirectedTo).searchParams.get("social_pending");
  const { connected } = await connections.selectTargets(nonce, ["UC1"], who);
  assert.strictEqual(connected[0].profile_url, "https://www.youtube.com/@chaitv");
});

test("connect: Bluesky with an app password; disconnect removes the account and its now-unused sign-in", async () => {
  const jwt = (s) => `x.${Buffer.from(JSON.stringify({ exp: s })).toString("base64url")}.y`;
  h.route("GET", /resolveHandle/, () => ({ body: { did: "did:plc:abc" } }));
  h.route("GET", /plc\.directory/, () => ({ body: { service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.example.net" }] } }));
  h.route("POST", /createSession/, () => ({ body: { did: "did:plc:abc", handle: "chai.bsky.social", accessJwt: jwt(2000000000), refreshJwt: jwt(2100000000) } }));
  h.route("GET", /getProfile/, () => ({ body: { displayName: "Chai" } }));
  const r = await connections.connectBluesky("chai.bsky.social", "abcd-efgh-ijkl-mnop", who);
  const id = r.connected[0].id;
  const credId = (await h.db.collection("SocialAccount").doc(id).get()).data().credential_id;
  assert.ok(!storeText().includes("abcd-efgh-ijkl-mnop"), "the app password is stored encrypted");
  await assert.rejects(connections.disconnect(id, { ...who, subAccountId: "S2" }), /isn't connected to this sub-account/);
  await connections.disconnect(id, who);
  assert.strictEqual((await h.db.collection("SocialAccount").doc(id).get()).exists, false);
  assert.strictEqual((await h.db.collection("SocialCredential").doc(credId).get()).exists, false);
});

// ---- invites -----------------------------------------------------------------------------------

test("invite: a link scoped to one sub-account, expiring and revocable; only connect / disconnect; audited", async () => {
  await enableMeta();
  const created = await invite.createInvite({ ...who, actor: { uid: "u1", email: "asha@agency.example" } }, { email: "Owner@Chai.example", days: 3 }, { origin: ORIGIN });
  const token = created.url.split("/social-connect/")[1];
  assert.ok(invite.TOKEN_RE.test(token));
  assert.ok(!storeText().includes(token), "the token itself is never stored");
  const inv = await invite.resolveInvite(token);
  assert.strictEqual(inv.sub_account_id, "S1");
  assert.strictEqual(inv.email, "owner@chai.example");

  // info: the business name, set-up networks only, this sub-account's accounts only
  const mine = await seedAccount(h, { network: "bluesky", externalId: "did:plc:mine", name: "Chai" });
  const theirs = await seedAccount(h, { sub: "S2", network: "bluesky", externalId: "did:plc:theirs", name: "Not yours" });
  const info = await api.INVITE_OPS.info(inv);
  assert.strictEqual(info.business_name, "Chai Shop");
  assert.deepStrictEqual(info.accounts.map((a) => a.name), ["Chai"]);
  assert.ok(info.networks.every((n) => n.configured));
  assert.deepStrictEqual(info.networks.map((n) => n.id).sort(), ["bluesky", "facebook", "instagram"]);

  // connect through the link: OAuth comes back to the invite page, the account is marked "invite"
  const { url } = await api.INVITE_OPS.connect_url(inv, { network: "facebook" }, { rawRequest: { headers: { origin: ORIGIN } } }, token);
  metaLoginRoutes();
  const res = fakeRes();
  await connections.handleCallback({ query: { state: stateOf(url), code: "CODE1" } }, res);
  const back = new URL(res.redirectedTo);
  assert.strictEqual(back.pathname, `/social-connect/${token}`);
  const nonce = back.searchParams.get("social_pending");
  await assert.rejects(connections.pendingTargets(nonce, who), /not found/, "a team member's session can't take over the client's pending list");
  const sel = await api.INVITE_OPS.select_targets(inv, { nonce, ids: ["111"] });
  assert.strictEqual(sel.connected[0].connected_via, "invite");
  assert.match(sel.connected[0].connected_by_name, /owner@chai\.example/);

  // disconnect: only accounts of the invite's sub-account
  await assert.rejects(api.INVITE_OPS.disconnect(inv, { socialAccountId: theirs.accountId }), /isn't connected to this sub-account/);
  await api.INVITE_OPS.disconnect(inv, { socialAccountId: mine.accountId });
  assert.strictEqual((await h.db.collection("SocialAccount").doc(theirs.accountId).get()).exists, true);

  // nothing else is reachable through the link
  assert.deepStrictEqual(Object.keys(api.INVITE_OPS).sort(), ["connect_bluesky", "connect_url", "disconnect", "info", "pending_targets", "select_targets"]);

  const audit = (await h.db.collection("AuditLog").get()).docs.map((d) => d.data());
  const actions = audit.map((a) => a.action);
  assert.ok(actions.includes("social.invite_created"));
  assert.ok(actions.includes("social.account_connected"));
  assert.ok(actions.includes("social.account_disconnected"));
  assert.ok(audit.filter((a) => a.action !== "social.invite_created").every((a) => a.sub_account_id === "S1" && /invite/.test(a.actor_email)));
  const used = (await h.db.collection("SocialInvite").doc(inv.id).get()).data();
  assert.strictEqual(used.connections, 1);
  assert.strictEqual(used.uses, 2);

  // revoked and expired links stop working
  await invite.revokeInvite(who, inv.id);
  await assert.rejects(invite.resolveInvite(token), /cancelled/);
  const c2 = await invite.createInvite(who, { days: 1 }, { origin: ORIGIN, now: Date.now() - 2 * 86400000 });
  await assert.rejects(invite.resolveInvite(c2.url.split("/social-connect/")[1]), /expired/);
  await assert.rejects(invite.resolveInvite("short"), /isn't valid/);
  await assert.rejects(invite.resolveInvite("A".repeat(43)), /isn't valid/);
  const list = await invite.listInvites("S1");
  assert.strictEqual(list.length, 2);
  assert.ok(list.every((i) => !i.active));
  assert.ok(list.every((i) => !("token" in i)));
});

test("api: unknown operations and unauthenticated calls are refused", async () => {
  const run = (fn, data, auth = null) => fn.run({ data, auth, rawRequest: { headers: {} } });
  await assert.rejects(run(api.socialPlanner, { op: "nope" }), /Unknown Social Planner operation/);
  await assert.rejects(run(api.socialPlanner, { op: "status", accountId: "S1" }), (err) => /unauthenticated|sign in|signed in/i.test(`${err.code} ${err.message}`));
  await assert.rejects(run(api.socialInvite, { op: "info", token: "nope" }), /isn't valid/);
  await assert.rejects(run(api.socialInvite, { op: "save_post", token: "x".repeat(43) }), /Unknown operation/);
});
