/**
 * Facebook Messenger + Instagram DMs (functions/src/conversations/meta*): webhook signature + verification,
 * inbound messages -> contacts + Activities (dedupe, echoes, Instagram, postbacks), send() and Meta's 24-hour rule,
 * Graph error mapping, the signed OAuth state, the connect flow and one-Page-one-sub-account.
 * In-memory Firestore; every Graph call goes through the stubbed transport of meta/graph.js.
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const crypto = require("node:crypto");

// ---- in-memory Firestore ------------------------------------------------------------------------
const store = new Map();
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
let auto = 0;
function ref(coll, id) {
  const key = `${coll}/${id}`;
  const self = {
    id,
    path: key,
    async get() { return { id, exists: store.has(key), data: () => clone(store.get(key)), ref: self }; },
    async set(data, opts = {}) { store.set(key, opts.merge ? { ...(store.get(key) || {}), ...clone(data) } : clone(data)); },
    async create(data) { if (store.has(key)) { const e = new Error("6 ALREADY_EXISTS: Document already exists"); e.code = 6; throw e; } store.set(key, clone(data)); },
    async delete() { store.delete(key); },
  };
  return self;
}
function q(coll, filters = [], lim = Infinity) {
  return {
    where: (f, op, v) => q(coll, [...filters, [f, op, v]], lim),
    limit: (n) => q(coll, filters, n),
    async get() {
      const docs = [];
      for (const [key, data] of store) {
        if (!key.startsWith(`${coll}/`) || key.slice(coll.length + 1).includes("/")) continue;
        if (filters.every(([f, op, v]) => op === "==" && data[f] === v)) {
          const id = key.slice(coll.length + 1);
          docs.push({ id, data: () => clone(data), ref: ref(coll, id) });
        }
      }
      const out = docs.slice(0, lim);
      return { docs: out, empty: !out.length, size: out.length };
    },
  };
}
const db = {
  collection: (coll) => ({
    doc: (id) => ref(coll, id === undefined ? `auto${++auto}` : id),
    where: (...a) => q(coll).where(...a),
    limit: (n) => q(coll).limit(n),
    get: () => q(coll).get(),
  }),
  async runTransaction(fn) {
    return fn({ get: (r) => r.get(), set: (r, d, o) => r.set(d, o), update: (r, d) => r.set(d, { merge: true }), delete: (r) => r.delete() });
  },
};
function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, "..", rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
stub("src/lib/admin.js", { db, admin: {} });
process.env.GCLOUD_PROJECT = "demo-nirantar";

const graph = require("../src/conversations/meta/graph");
const config = require("../src/conversations/meta/config");
const connect = require("../src/conversations/meta/connect");
const webhook = require("../src/conversations/meta/webhook");
const { send, buildMessages } = require("../src/conversations/meta/send");
const meta = require("../src/conversations/meta");

// ---- Graph stub ---------------------------------------------------------------------------------
const calls = [];
let routes = []; // [{ match: (url, init) => bool, reply: (url, init) => ({ status, body }) }]
graph.setTransport(async (url, init) => {
  const u = new URL(url);
  const call = { url: u, method: init.method || "GET", headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null };
  calls.push(call);
  const r = routes.find((x) => x.match(call));
  const { status = 200, body = {} } = r ? r.reply(call) : { status: 404, body: { error: { message: "no route", code: 803 } } };
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
});
const route = (method, pathRe, reply) => routes.push({ match: (c) => c.method === method && pathRe.test(c.url.pathname), reply: typeof reply === "function" ? reply : () => reply });

// ---- fixtures -----------------------------------------------------------------------------------
const SECRET = "0123456789abcdef0123456789abcdef";
const VERIFY = "verify-token-123";
const PAGE = "111222333";
const IG = "17841400000000001";
const PSID = "9001";
const IGSID = "7001";

function seed() {
  store.clear();
  calls.length = 0;
  routes = [];
  config.clearConfigCache();
  store.set("PlatformSecret/meta", { app_id: "123456789", app_secret: SECRET, verify_token: VERIFY, graph_version: "v21.0" });
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme" });
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Other" });
  store.set("Users/admin1", { role: "sub_account_admin", agency_id: "ag1", assigned_subaccounts: ["s1"], status: "active", display_name: "Ada Admin" });
  store.set("Users/staff1", { role: "staff", agency_id: "ag1", assigned_subaccounts: ["s1"], status: "active" });
  store.set("Users/pa", { role: "platform_admin", status: "active" });
  store.set(`MetaConnection/${PAGE}`, {
    sub_account_id: "s1", agency_id: "ag1", page_id: PAGE, page_name: "Acme Page", page_token: "PAGE_TOKEN_SECRET",
    ig_account_id: IG, ig_username: "acme", status: "connected",
  });
}

const activities = () => [...store.entries()].filter(([k]) => k.startsWith("Activity/")).map(([k, v]) => ({ id: k.slice(9), ...v }));
const contacts = () => [...store.entries()].filter(([k]) => k.startsWith("Contact/")).map(([k, v]) => ({ id: k.slice(8), ...v }));

function fakeRes() {
  const res = { statusCode: 200, body: undefined, headers: {}, redirectedTo: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.type = () => res;
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.redirect = (c, u) => { res.statusCode = c; res.redirectedTo = u; return res; };
  return res;
}
function signedPost(payload, secret = SECRET) {
  const raw = Buffer.from(JSON.stringify(payload));
  const sig = `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;
  return { method: "POST", rawBody: raw, headers: { "x-hub-signature-256": sig }, get: (h) => (h.toLowerCase() === "x-hub-signature-256" ? sig : undefined), query: {} };
}
async function post(payload, secret) {
  const res = fakeRes();
  await webhook.handleWebhookRequest(signedPost(payload, secret), res);
  return res;
}
const messengerPayload = (message, extra = {}) => ({
  object: "page",
  entry: [{ id: PAGE, time: Date.now(), messaging: [{ sender: { id: PSID }, recipient: { id: PAGE }, timestamp: Date.now(), message, ...extra }] }],
});

// ---- tests --------------------------------------------------------------------------------------

test("module wiring: send + every Cloud Function exported", () => {
  assert.equal(typeof meta.send, "function");
  for (const name of ["metaSaveAppConfig", "metaAppStatus", "metaConnectUrl", "metaOAuthCallback", "metaPendingPages", "metaConnectPages", "metaConnections", "metaDisconnect", "metaWebhook"]) {
    assert.ok(meta.cloudFunctions[name], name);
  }
  const regions = require("../src/functionRegions.json");
  for (const name of Object.keys(meta.cloudFunctions)) assert.ok(regions["us-east1"].includes(name), `${name} in us-east1`);
});

test("signature: exact HMAC of the raw body passes; wrong secret, edited body or missing header are refused (403)", async () => {
  seed();
  const raw = Buffer.from('{"object":"page","entry":[]}');
  const good = `sha256=${crypto.createHmac("sha256", SECRET).update(raw).digest("hex")}`;
  assert.equal(webhook.verifySignature(raw, good, SECRET), true);
  assert.equal(webhook.verifySignature(raw, good, "x".repeat(32)), false);
  assert.equal(webhook.verifySignature(Buffer.from('{"object":"page","entry":[1]}'), good, SECRET), false);
  assert.equal(webhook.verifySignature(raw, "sha1=abc", SECRET), false);
  assert.equal(webhook.verifySignature(raw, undefined, SECRET), false);

  const bad = await post(messengerPayload({ mid: "m.1", text: "hi" }), "wrongsecretwrongsecretwrongsecr1");
  assert.equal(bad.statusCode, 403);
  assert.equal(activities().length, 0);
  const ok = await post({ object: "page", entry: [] });
  assert.equal(ok.statusCode, 200);
});

test("GET verification echoes hub.challenge only for the right verify token", async () => {
  seed();
  const res = fakeRes();
  await webhook.handleWebhookRequest({ method: "GET", query: { "hub.mode": "subscribe", "hub.verify_token": VERIFY, "hub.challenge": "CH4LL" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, "CH4LL");
  const no = fakeRes();
  await webhook.handleWebhookRequest({ method: "GET", query: { "hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "CH4LL" } }, no);
  assert.equal(no.statusCode, 403);
});

test("Messenger message from a new sender: contact created from the profile, inbound Activity per contract, 24-hour clock started", async () => {
  seed();
  route("GET", new RegExp(`/v21.0/${PSID}$`), (c) => {
    assert.equal(c.headers.Authorization, "Bearer PAGE_TOKEN_SECRET");
    assert.ok(c.url.searchParams.get("appsecret_proof"), "appsecret_proof sent");
    assert.equal(c.url.searchParams.get("access_token"), null, "token never in the URL");
    return { body: { first_name: "Ann", last_name: "Lee", profile_pic: "https://x/p.jpg" } };
  });
  const res = await post(messengerPayload({ mid: "m.100", text: "Hello there", attachments: [{ type: "image", payload: { url: "https://cdn.fb.test/pic_n.jpg?x=1" } }] }));
  assert.equal(res.statusCode, 200);

  const [c] = contacts();
  assert.equal(c.first_name, "Ann");
  assert.equal(c.last_name, "Lee");
  assert.equal(c.source, "Facebook");
  assert.equal(c.sub_account_id, "s1");
  assert.equal(c.agency_id, "ag1");
  assert.equal(c.facebook_psid, PSID);
  assert.equal(c.facebook_page_id, PAGE);
  assert.equal(c.facebook_page_name, "Acme Page", "the Page the contact wrote to, for the conversation panel");

  const [a] = activities();
  assert.equal(a.type, "facebook");
  assert.equal(a.direction, "inbound");
  assert.equal(a.description, "Hello there");
  assert.equal(a.contact_id, c.id);
  assert.equal(a.contact_name, "Ann Lee");
  assert.equal(a.sub_account_id, "s1");
  assert.equal(a.status, "completed");
  assert.equal(a.provider_message_id, "m.100");
  assert.equal(a.channel_thread_id, `${PAGE}:${PSID}`);
  assert.equal(a.attachments[0].url, "https://cdn.fb.test/pic_n.jpg?x=1");
  assert.equal(a.attachments[0].content_type, "image/jpeg");
  assert.equal(a.attachments[0].name, "pic_n.jpg");

  const thread = store.get(`MetaThread/fb_${PAGE}_${PSID}`);
  assert.equal(thread.contact_id, c.id);
  assert.ok(thread.last_inbound_ms > Date.now() - 60000);

  // the next message from the same person lands on the same contact without another profile lookup
  const before = calls.length;
  await post(messengerPayload({ mid: "m.101", text: "Second" }));
  assert.equal(contacts().length, 1);
  assert.equal(activities().length, 2);
  assert.equal(calls.length, before, "no profile lookup for a known sender");
});

test("profile lookup failure still creates the contact as 'Facebook user'", async () => {
  seed();
  route("GET", new RegExp(`/${PSID}$`), { status: 400, body: { error: { message: "nope", code: 100 } } });
  await post(messengerPayload({ mid: "m.200", text: "hi" }));
  assert.equal(contacts()[0].first_name, "Facebook user");
  assert.equal(activities()[0].contact_name, "Facebook user");
});

test("dedupe: Meta redelivering the same mid writes one Activity", async () => {
  seed();
  route("GET", new RegExp(`/${PSID}$`), { body: { first_name: "Ann" } });
  const payload = messengerPayload({ mid: "m.dup", text: "once" });
  await post(payload);
  await post(payload);
  assert.equal(activities().length, 1);
  const outcomes = await webhook.processPayload(payload, await config.loadAppConfig());
  assert.deepEqual(outcomes, { duplicate: 1 });
});

test("echoes, reads, deliveries and unknown Pages are skipped; postbacks become text", async () => {
  seed();
  route("GET", new RegExp(`/${PSID}$`), { body: { first_name: "Ann" } });
  const cfg = await config.loadAppConfig();
  assert.deepEqual(await webhook.processPayload(messengerPayload({ mid: "m.e", text: "from us", is_echo: true }), cfg), { echo: 1 });
  assert.deepEqual(await webhook.processPayload({ object: "page", entry: [{ id: PAGE, messaging: [{ sender: { id: PSID }, recipient: { id: PAGE }, read: { watermark: 1 } }] }] }, cfg), { read: 1 });
  assert.deepEqual(await webhook.processPayload({ object: "page", entry: [{ id: PAGE, messaging: [{ sender: { id: PSID }, recipient: { id: PAGE }, delivery: { mids: [] } }] }] }, cfg), { delivery: 1 });
  assert.deepEqual(await webhook.processPayload({ object: "page", entry: [{ id: "999", messaging: [{ sender: { id: PSID }, recipient: { id: "999" }, message: { mid: "m.x", text: "?" } }] }] }, cfg), { no_connection: 1 });
  assert.equal(activities().length, 0);

  await webhook.processPayload({ object: "page", entry: [{ id: PAGE, messaging: [{ sender: { id: PSID }, recipient: { id: PAGE }, timestamp: Date.now(), postback: { title: "Book a call", payload: "BOOK", mid: "m.pb" } }] }] }, cfg);
  const [a] = activities();
  assert.equal(a.description, "Book a call");
  assert.equal(a.meta_event, "postback");

  // garbage bodies never 5xx
  const res = await post({ hello: "world" });
  assert.equal(res.statusCode, 200);
});

test("Instagram DM: connection found by Instagram account id, contact with igsid + username", async () => {
  seed();
  route("GET", new RegExp(`/${IGSID}$`), (c) => {
    assert.equal(c.url.searchParams.get("fields"), "name,username,profile_pic");
    return { body: { name: "Bo Diaz", username: "bo.d" } };
  });
  const payload = { object: "instagram", entry: [{ id: IG, time: Date.now(), messaging: [{ sender: { id: IGSID }, recipient: { id: IG }, timestamp: Date.now(), message: { mid: "ig.1", text: "Hi from IG" } }] }] };
  await post(payload);
  const [c] = contacts();
  assert.equal(c.source, "Instagram");
  assert.equal(c.first_name, "Bo");
  assert.equal(c.last_name, "Diaz");
  assert.equal(c.instagram_igsid, IGSID);
  assert.equal(c.instagram_account_id, IG);
  assert.equal(c.instagram_account_username, "acme", "our Instagram account, for the conversation panel");
  assert.equal(c.instagram_username, "bo.d");
  const [a] = activities();
  assert.equal(a.type, "instagram");
  assert.equal(a.channel_thread_id, `${IG}:${IGSID}`);
  assert.ok(store.get(`MetaThread/ig_${IG}_${IGSID}`).last_inbound_ms);

  // an echo from the business account itself is skipped
  const echo = { object: "instagram", entry: [{ id: IG, messaging: [{ sender: { id: IG }, recipient: { id: IGSID }, message: { mid: "ig.2", text: "reply", is_echo: true } }] }] };
  assert.deepEqual(await webhook.processPayload(echo, await config.loadAppConfig()), { echo: 1 });
});

// ---- send() -------------------------------------------------------------------------------------

const fbContact = { id: "c1", first_name: "Ann", sub_account_id: "s1", facebook_psid: PSID, facebook_page_id: PAGE };
const person = { uid: "admin1", email: "a@x.com" };
function setLastInbound(msAgo, channel = "facebook") {
  const id = channel === "facebook" ? `fb_${PAGE}_${PSID}` : `ig_${IG}_${IGSID}`;
  store.set(`MetaThread/${id}`, { last_inbound_ms: Date.now() - msAgo });
}
const H = 60 * 60 * 1000;

test("send: RESPONSE inside 24 hours, with text then attachments", async () => {
  seed();
  setLastInbound(2 * H);
  route("POST", /\/v21.0\/me\/messages$/, (c) => ({ body: { recipient_id: PSID, message_id: `mid.out.${calls.length}` } }));
  const r = await send({ accountId: "s1", contactId: "c1", contact: fbContact, channel: "facebook", text: "Hi Ann", attachments: [{ url: "https://storage.test/a.png", name: "a.png", content_type: "image/png" }, { url: "https://storage.test/q.pdf", name: "q.pdf", content_type: "application/pdf" }], sender: person });
  assert.equal(r.threadId, `${PAGE}:${PSID}`);
  assert.match(r.providerMessageId, /^mid\.out\./);
  const sent = calls.filter((c) => c.method === "POST");
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[0].body, { recipient: { id: PSID }, message: { text: "Hi Ann" }, messaging_type: "RESPONSE" });
  assert.deepEqual(sent[1].body.message, { attachment: { type: "image", payload: { url: "https://storage.test/a.png", is_reusable: true } } });
  assert.equal(sent[2].body.message.attachment.type, "file");
  assert.equal(sent[0].headers.Authorization, "Bearer PAGE_TOKEN_SECRET");
});

test("send: 1-7 days -> HUMAN_AGENT tag for a person, refused for automation; after 7 days refused", async () => {
  seed();
  route("POST", /\/me\/messages$/, { body: { message_id: "mid.ha" } });
  setLastInbound(3 * 24 * H);
  await send({ accountId: "s1", contact: fbContact, channel: "facebook", text: "Following up", sender: person });
  const body = calls.find((c) => c.method === "POST").body;
  assert.equal(body.messaging_type, "MESSAGE_TAG");
  assert.equal(body.tag, "HUMAN_AGENT");

  await assert.rejects(send({ accountId: "s1", contact: fbContact, channel: "facebook", text: "auto", sender: null }), (e) => e.code === "failed-precondition" && /automated .*24 hours/.test(e.message));

  setLastInbound(8 * 24 * H);
  await assert.rejects(send({ accountId: "s1", contact: fbContact, channel: "facebook", text: "late", sender: person }), (e) => e.code === "failed-precondition" && /24 hours/.test(e.message) && e.retryable === false);

  store.delete(`MetaThread/fb_${PAGE}_${PSID}`);
  await assert.rejects(send({ accountId: "s1", contact: fbContact, channel: "facebook", text: "never", sender: person }), /messaged them first/);
});

test("send: refuses contacts without a thread, Pages of another sub-account and connections needing reconnect", async () => {
  seed();
  setLastInbound(H);
  await assert.rejects(send({ accountId: "s1", contact: { first_name: "Zed" }, channel: "facebook", text: "x", sender: person }), /hasn't messaged you on Facebook/);
  await assert.rejects(send({ accountId: "s2", contact: fbContact, channel: "facebook", text: "x", sender: person }), /isn't connected to this sub-account/);
  store.set(`MetaConnection/${PAGE}`, { ...store.get(`MetaConnection/${PAGE}`), status: "needs_reconnect" });
  await assert.rejects(send({ accountId: "s1", contact: fbContact, channel: "facebook", text: "x", sender: person }), /Reconnect/);
  assert.equal(calls.length, 0, "nothing sent");
});

test("send: Graph errors map to friendly, correctly-retryable errors; 190 marks the connection needs_reconnect", async () => {
  seed();
  setLastInbound(H);
  const failWith = (status, error) => { routes = []; route("POST", /\/me\/messages$/, { status, body: { error } }); };
  const go = () => send({ accountId: "s1", contact: fbContact, channel: "facebook", text: "x", sender: person });

  failWith(400, { message: "Error validating access token", code: 190 });
  await assert.rejects(go(), (e) => e.code === "failed-precondition" && /Reconnect/.test(e.message) && !e.message.includes("TOKEN"));
  assert.equal(store.get(`MetaConnection/${PAGE}`).status, "needs_reconnect");
  store.set(`MetaConnection/${PAGE}`, { ...store.get(`MetaConnection/${PAGE}`), status: "connected" });

  failWith(400, { message: "Permissions error", code: 200 });
  await assert.rejects(go(), (e) => e.code === "failed-precondition" && /permission/.test(e.message));
  failWith(400, { message: "(#10) outside window", code: 10, error_subcode: 2018278 });
  await assert.rejects(go(), (e) => e.code === "failed-precondition" && /reply window/.test(e.message));
  failWith(400, { message: "This person isn't available right now.", code: 551, error_subcode: 1545041 });
  await assert.rejects(go(), (e) => e.code === "failed-precondition" && /can't receive Facebook messages/.test(e.message));
  failWith(400, { message: "No matching user", code: 100, error_subcode: 2018001 });
  await assert.rejects(go(), (e) => /can't receive/.test(e.message));
  failWith(429, { message: "Too many", code: 613 });
  await assert.rejects(go(), (e) => e.code === "resource-exhausted" && e.retryable === true);
  failWith(503, { message: "Service temporarily unavailable", code: 2 });
  await assert.rejects(go(), (e) => e.code === "unavailable" && e.retryable === true);

  // the workflow engine agrees on what is worth retrying
  const { isRetryableError } = require("../src/automation/engine");
  failWith(503, { message: "x", code: 2 });
  await assert.rejects(go(), (e) => isRetryableError(e) === true);
  failWith(400, { message: "x", code: 200 });
  await assert.rejects(go(), (e) => isRetryableError(e) === false);
});

test("send: Instagram uses the Page token, images as attachments, other files as links, long text split", async () => {
  seed();
  setLastInbound(H, "instagram");
  route("POST", /\/me\/messages$/, { body: { message_id: "ig.mid" } });
  const igContact = { first_name: "Bo", instagram_igsid: IGSID, instagram_account_id: IG };
  const r = await send({ accountId: "s1", contact: igContact, channel: "instagram", text: "Here", attachments: [{ url: "https://s.test/p.jpg", name: "p.jpg", content_type: "image/jpeg" }, { url: "https://s.test/q.pdf", name: "q.pdf", content_type: "application/pdf" }], sender: person });
  assert.equal(r.threadId, `${IG}:${IGSID}`);
  const sent = calls.filter((c) => c.method === "POST");
  assert.equal(sent[0].body.message.text, "Here\nq.pdf: https://s.test/q.pdf");
  assert.deepEqual(sent[1].body.message, { attachment: { type: "image", payload: { url: "https://s.test/p.jpg" } } });
  assert.equal(sent[0].headers.Authorization, "Bearer PAGE_TOKEN_SECRET");

  const parts = buildMessages("instagram", "word ".repeat(400), []);
  assert.ok(parts.length >= 2 && parts.every((p) => p.text.length <= 1000));
});

// ---- OAuth state + connect flow -----------------------------------------------------------------

test("state: signed with the app secret, tamper-proof, expires", () => {
  const s = config.signState({ accountId: "s1", uid: "admin1", nonce: "nonce12345", origin: "http://localhost:5173" }, SECRET);
  const v = config.verifyState(s, SECRET);
  assert.equal(v.accountId, "s1");
  assert.equal(v.uid, "admin1");
  assert.equal(v.nonce, "nonce12345");
  assert.throws(() => config.verifyState(s, "another-secret-another-secret-00"), /not valid/);
  const [p, sig] = s.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url").toString()), a: "s2" })).toString("base64url");
  assert.throws(() => config.verifyState(`${forged}.${sig}`, SECRET), /not valid/);
  const old = config.signState({ accountId: "s1", uid: "u", nonce: "n1234567", origin: "", now: Date.now() - 20 * 60 * 1000 }, SECRET);
  assert.throws(() => config.verifyState(old, SECRET), /expired/);
});

const call = (fn, uid, data, origin = "http://localhost:5173") => connect.cloudFunctions[fn].run({ auth: { uid, token: {} }, data, rawRequest: { headers: { origin } } });

test("connect flow: URL -> callback -> pending Pages (no tokens) -> connect + subscribe", async () => {
  seed();
  store.delete(`MetaConnection/${PAGE}`);
  await assert.rejects(call("metaConnectUrl", "staff1", { accountId: "s1" }), /sub-account admin/);
  const { url } = await call("metaConnectUrl", "admin1", { accountId: "s1" });
  const u = new URL(url);
  assert.equal(u.origin, "https://www.facebook.com");
  assert.equal(u.searchParams.get("client_id"), "123456789");
  assert.match(u.searchParams.get("redirect_uri"), /us-east1-demo-nirantar\.cloudfunctions\.net\/metaOAuthCallback$/);
  assert.match(u.searchParams.get("scope"), /pages_messaging.*instagram_manage_messages/);
  const state = u.searchParams.get("state");

  route("GET", /\/oauth\/access_token$/, (c) => ({ body: { access_token: c.url.searchParams.get("grant_type") === "fb_exchange_token" ? "LONG_USER" : "SHORT_USER" } }));
  route("GET", /\/me\/permissions$/, { body: { data: [{ permission: "pages_messaging", status: "granted" }, { permission: "instagram_manage_messages", status: "granted" }] } });
  route("GET", /\/me\/accounts$/, (c) => {
    assert.equal(c.headers.Authorization, "Bearer LONG_USER");
    return { body: { data: [
      { id: PAGE, name: "Acme Page", access_token: "PT1", tasks: ["MODERATE"], instagram_business_account: { id: IG, username: "acme" } },
      { id: "444555666", name: "Side Page", access_token: "PT2", tasks: ["ANALYZE"] },
    ] } };
  });
  const res = fakeRes();
  await connect.handleOAuthCallback({ query: { code: "CODE", state } }, res);
  assert.equal(res.statusCode, 302);
  const back = new URL(res.redirectedTo);
  assert.equal(back.origin, "http://localhost:5173");
  assert.equal(back.pathname, "/account/s1/settings-account");
  assert.equal(back.searchParams.get("tab"), "integrations");
  const nonce = back.searchParams.get("meta");
  assert.ok(nonce);
  assert.equal(store.get(`MetaPendingConnect/${nonce}`).pages[0].access_token, "PT1", "tokens kept server-side");

  // another admin can't read someone else's pending list
  store.set("Users/admin2", { role: "sub_account_admin", agency_id: "ag1", assigned_subaccounts: ["s1"], status: "active" });
  await assert.rejects(call("metaPendingPages", "admin2", { accountId: "s1", nonce }), /not found/);

  const pending = await call("metaPendingPages", "admin1", { accountId: "s1", nonce });
  assert.equal(pending.pages.length, 2);
  assert.ok(!JSON.stringify(pending).includes("PT1"), "no tokens to the browser");
  assert.equal(pending.pages[0].ig_username, "acme");
  assert.equal(pending.pages[1].can_message, false);

  route("POST", new RegExp(`/${PAGE}/subscribed_apps$`), (c) => {
    assert.equal(c.url.searchParams.get("subscribed_fields"), "messages,messaging_postbacks");
    assert.equal(c.headers.Authorization, "Bearer PT1");
    return { body: { success: true } };
  });
  const done = await call("metaConnectPages", "admin1", { accountId: "s1", nonce, pageIds: [PAGE] });
  assert.equal(done.connected.length, 1);
  assert.equal(done.failed.length, 0);
  const conn = store.get(`MetaConnection/${PAGE}`);
  assert.equal(conn.sub_account_id, "s1");
  assert.equal(conn.page_token, "PT1");
  assert.equal(conn.ig_account_id, IG);
  assert.equal(conn.status, "connected");
  assert.equal(conn.connected_by, "admin1");
  assert.equal(store.has(`MetaPendingConnect/${nonce}`), false, "pending list is single use");

  // anyone in the sub-account sees names / status, never the token
  const list = await call("metaConnections", "staff1", { accountId: "s1" });
  assert.equal(list.appConfigured, true);
  assert.equal(list.canManage, false);
  assert.equal(list.connections[0].page_name, "Acme Page");
  assert.ok(!JSON.stringify(list).includes("PT1"));
  assert.equal((await call("metaConnections", "admin1", { accountId: "s1" })).canManage, true);

  // disconnect: unsubscribe + delete
  route("DELETE", new RegExp(`/${PAGE}/subscribed_apps$`), { body: { success: true } });
  await assert.rejects(call("metaDisconnect", "staff1", { accountId: "s1", pageId: PAGE }), /sub-account admin/);
  await call("metaDisconnect", "admin1", { accountId: "s1", pageId: PAGE });
  assert.equal(store.has(`MetaConnection/${PAGE}`), false);
  assert.ok(calls.some((c) => c.method === "DELETE"));
});

test("callback: cancelled login and bad state", async () => {
  seed();
  const state = config.signState({ accountId: "s1", uid: "admin1", nonce: "nonceABCDEF", origin: "https://evil.example" }, SECRET);
  const res = fakeRes();
  await connect.handleOAuthCallback({ query: { error: "access_denied", error_reason: "user_denied", state } }, res);
  const back = new URL(res.redirectedTo);
  assert.equal(back.origin, "https://demo-nirantar.web.app", "untrusted origin replaced by the app's own");
  assert.match(back.searchParams.get("meta_error"), /cancelled/);

  const bad = fakeRes();
  await connect.handleOAuthCallback({ query: { code: "x", state: "garbage.sig" } }, bad);
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.redirectedTo, null);
});

test("a Page connected to another sub-account can't be connected again", async () => {
  seed(); // PAGE belongs to s1
  store.set("Users/admin2", { role: "sub_account_admin", agency_id: "ag1", assigned_subaccounts: ["s2"], status: "active" });
  store.set("MetaPendingConnect/nonceS2xxxx", {
    sub_account_id: "s2", uid: "admin2", expires_ms: Date.now() + 60000,
    pages: [{ id: PAGE, name: "Acme Page", access_token: "PTX", ig: { id: IG, username: "acme" } }],
  });
  const pending = await call("metaPendingPages", "admin2", { accountId: "s2", nonce: "nonceS2xxxx" });
  assert.equal(pending.pages[0].connected_elsewhere, true);
  await assert.rejects(call("metaConnectPages", "admin2", { accountId: "s2", nonce: "nonceS2xxxx", pageIds: [PAGE] }), (e) => e.code === "already-exists" && /another sub-account/.test(e.message));
  assert.equal(store.get(`MetaConnection/${PAGE}`).sub_account_id, "s1");
  assert.equal(store.get(`MetaConnection/${PAGE}`).page_token, "PAGE_TOKEN_SECRET");
  await assert.rejects(call("metaDisconnect", "admin2", { accountId: "s2", pageId: PAGE }), /isn't connected to this sub-account/);
});

test("platform app config: platform admin only, secret never returned, verify token generated", async () => {
  seed();
  store.delete("PlatformSecret/meta");
  config.clearConfigCache();
  await assert.rejects(call("metaSaveAppConfig", "admin1", { app_id: "123456789", app_secret: SECRET }), /platform admin/);
  route("GET", /\/oauth\/access_token$/, { body: { access_token: "APP|TOKEN" } });
  const r = await call("metaSaveAppConfig", "pa", { app_id: "123456789", app_secret: SECRET, verify_token: "" });
  assert.equal(r.configured, true);
  assert.equal(r.has_secret, true);
  assert.ok(r.verify_token.length >= 16);
  assert.match(r.webhook_url, /us-east1-demo-nirantar\.cloudfunctions\.net\/metaWebhook$/);
  assert.ok(!JSON.stringify(r).includes(SECRET));
  assert.equal(store.get("PlatformSecret/meta").app_secret, SECRET);

  // keep the saved secret + token when left blank
  const again = await call("metaSaveAppConfig", "pa", { app_id: "123456789", app_secret: "", graph_version: "v22.0" });
  assert.equal(again.verify_token, r.verify_token);
  assert.equal(store.get("PlatformSecret/meta").graph_version, "v22.0");

  routes = [];
  route("GET", /\/oauth\/access_token$/, { status: 400, body: { error: { message: "Error validating client secret.", code: 1 } } });
  await assert.rejects(call("metaSaveAppConfig", "pa", { app_id: "123456789", app_secret: "ffffffffffffffffffffffffffffffff" }), /didn't accept/);
  const status = await call("metaAppStatus", "pa", {});
  assert.equal(status.configured, true);
  assert.equal(status.app_secret, undefined);
});
