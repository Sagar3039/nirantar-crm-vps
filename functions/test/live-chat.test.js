/**
 * Website chat widget (functions/src/conversations/liveChat.js): config / start / message / identify / seen, the
 * domain and origin checks, token-claim checks, rate limits, contact matching + merging, and agent replies (send)
 * with the email fallback. In-memory Firestore with subcollections; auth, rate limits and email are stubs.
 * Run: cd functions && node --test test/live-chat.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const { HttpsError } = require("firebase-functions/v2/https");
const { createLiveChat } = require("../src/conversations/liveChat");
const H = require("../src/conversations/liveChatHelpers");
const { runMergeContacts } = require("../src/wave/crmModel");

// ---------------------------------------------------------------- in-memory Firestore (paths, subcollections)
function makeDb() {
  const store = new Map();
  let n = 0;
  const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
  const parentOf = (key) => key.slice(0, key.lastIndexOf("/"));
  function docRef(collPath, id) {
    const key = `${collPath}/${id}`;
    return {
      id,
      path: key,
      async get() { return { id, exists: store.has(key), data: () => clone(store.get(key)), ref: docRef(collPath, id) }; },
      async set(data, opts = {}) { store.set(key, opts.merge ? { ...(store.get(key) || {}), ...clone(data) } : clone(data)); },
      async create(data) { if (store.has(key)) throw Object.assign(new Error("exists"), { code: 6 }); store.set(key, clone(data)); },
      async update(data) { if (!store.has(key)) throw new Error(`not found: ${key}`); store.set(key, { ...store.get(key), ...clone(data) }); },
      async delete() { store.delete(key); },
      collection: (name) => collRef(`${key}/${name}`),
    };
  }
  function query(collPath, filters, lim) {
    return {
      where: (f, op, v) => query(collPath, [...filters, [f, op, v]], lim),
      limit: (k) => query(collPath, filters, k),
      async get() {
        const docs = [];
        for (const [key, data] of store) {
          if (parentOf(key) !== collPath) continue;
          if (!filters.every(([f, op, v]) => (op === "==" ? data[f] === v : op === "in" ? v.includes(data[f]) : false))) continue;
          const id = key.slice(collPath.length + 1);
          docs.push({ id, data: () => clone(data), ref: docRef(collPath, id) });
        }
        const out = docs.slice(0, lim);
        return { docs: out, empty: !out.length, size: out.length };
      },
    };
  }
  function collRef(path) {
    return {
      doc: (id) => docRef(path, id === undefined ? `auto${++n}` : id),
      where: (...a) => query(path, [], Infinity).where(...a),
      limit: (k) => query(path, [], k),
      async add(data) { const id = `auto${++n}`; store.set(`${path}/${id}`, clone(data)); return { id }; },
    };
  }
  const all = (path) => [...store.entries()].filter(([k]) => parentOf(k) === path).map(([k, v]) => ({ id: k.slice(path.length + 1), ...v }));
  return { store, db: { collection: (c) => collRef(c) }, all };
}

// ---------------------------------------------------------------- harness
const FRAME = "https://nirantarcrm.web.app";
const WIDGET = {
  sub_account_id: "s1",
  agency_id: "ag1",
  name: "Website chat",
  enabled: true,
  color: "#2563eb",
  title: "Chat with Acme",
  agent_name: "Priya",
  collect: { name: "optional", email: "optional", phone: "optional" },
  ask_mode: "after",
  allowed_domains: ["acme.com"],
  show_on_sites: true,
};

function setup({ widget = {}, limits = {} } = {}) {
  const f = makeDb();
  let clock = Date.parse("2026-11-17T12:00:00Z");
  const tokens = new Map();
  const mails = [];
  const hits = {};
  f.store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme Dental" });
  f.store.set("SubAccount/s2", { agency_id: "ag2", name: "Other" });
  f.store.set("ChatWidget/w1", { ...WIDGET, ...widget });
  f.store.set("ChatWidget/w2", { ...WIDGET, sub_account_id: "s2", agency_id: "ag2", allowed_domains: [] });
  f.store.set("ChatWidget/off", { ...WIDGET, enabled: false });
  const auth = {
    async createCustomToken(uid, claims) { const t = `tok_${uid}`; tokens.set(t, { uid, ...claims }); return t; },
    async verifyIdToken(t) { if (!tokens.has(t)) throw new Error("bad token"); return tokens.get(t); },
  };
  const chat = createLiveChat({
    db: f.db,
    auth,
    rateLimit: async (bucket, key, perMinute) => {
      const k = `${bucket}:${key}`;
      hits[k] = (hits[k] || 0) + 1;
      const max = limits[bucket] ?? perMinute;
      if (hits[k] > max) throw new HttpsError("resource-exhausted", "slow down");
    },
    sendEmail: async (m) => { mails.push(m); return { ok: true }; },
    inboundEmailDomain: () => "",
    mergeContacts: (args) => runMergeContacts(f.db, args),
    normalizePhone: (p) => { const d = String(p || "").replace(/\D/g, ""); return d.length >= 7 ? `+${d}` : null; },
    now: () => clock,
    env: { GCLOUD_PROJECT: "nirantarcrm" },
  });
  return { ...f, chat, tokens, mails, hits, tick: (ms) => { clock += ms; } };
}

function mkReq({ method = "GET", path = "/", query = {}, headers = {}, body } = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, path, query, headers: h, body, get: (k) => h[String(k).toLowerCase()] };
}
function mkRes() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    set(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = b; return this; },
  };
}
async function call(t, opts) {
  const res = mkRes();
  await t.chat.handle(mkReq(opts), res);
  return res;
}
const post = (t, path, body, { token, origin = FRAME, ip = "1.1.1.1" } = {}) =>
  call(t, { method: "POST", path, body, headers: { origin, "x-forwarded-for": ip, ...(token ? { authorization: `Bearer ${token}` } : {}) } });

const PAGE = { url: "https://www.acme.com/pricing?x=1", title: "Pricing", origin: "https://www.acme.com", referrer: "https://google.com/search?q=acme" };

async function startChat(t, body = {}) {
  const res = await post(t, "/start", { widgetId: "w1", page: PAGE, ...body });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  return res.body;
}

// ---------------------------------------------------------------- pure helpers

test("domain rules: empty list allows any site; a domain covers www and subdomains, not its parent", () => {
  assert.equal(H.domainAllowed([], "anything.io"), true);
  assert.equal(H.domainAllowed(["acme.com"], "www.acme.com"), true);
  assert.equal(H.domainAllowed(["https://acme.com/contact"], "shop.acme.com"), true);
  assert.equal(H.domainAllowed(["shop.acme.com"], "acme.com"), false);
  assert.equal(H.domainAllowed(["acme.com"], "evilacme.com"), false);
  assert.equal(H.domainAllowed(["acme.com"], ""), false);
});

test("frame origins: project hosting + preview channels + configured app URLs; localhost only in the emulator", () => {
  assert.equal(H.isFrameOrigin("https://nirantarcrm.web.app"), true);
  assert.equal(H.isFrameOrigin("https://nirantarcrm.firebaseapp.com"), true);
  assert.equal(H.isFrameOrigin("https://nirantarcrm--pr12-abcd.web.app"), true);
  assert.equal(H.isFrameOrigin("https://other.web.app"), false);
  assert.equal(H.isFrameOrigin("https://app.acme-crm.com", { extraOrigins: ["https://app.acme-crm.com/login"] }), true);
  assert.equal(H.isFrameOrigin("http://localhost:5173"), false);
  assert.equal(H.isFrameOrigin("http://localhost:5173", { emulator: true }), true);
  assert.equal(H.isFrameOrigin("https://nirantarcrm.web.app/path"), false);
});

test("business hours honour the time zone, closed days and overnight ranges", () => {
  const closed = { open: false, start: "09:00", end: "17:00" };
  const days = { sun: closed, mon: { open: true, start: "09:00", end: "17:00" }, tue: closed, wed: closed, thu: closed, fri: { open: true, start: "22:00", end: "02:00" }, sat: closed };
  const bh = { enabled: true, timezone: "America/New_York", days };
  assert.equal(H.isWithinBusinessHours(bh, new Date("2026-11-16T15:00:00Z")), true); // Mon 10:00 NY
  assert.equal(H.isWithinBusinessHours(bh, new Date("2026-11-16T23:00:00Z")), false); // Mon 18:00 NY
  assert.equal(H.isWithinBusinessHours(bh, new Date("2026-11-17T15:00:00Z")), false); // Tue: closed
  assert.equal(H.isWithinBusinessHours(bh, new Date("2026-11-21T06:00:00Z")), true); // Sat 01:00 NY, Friday's late shift
  assert.equal(H.isWithinBusinessHours({ ...bh, enabled: false }, new Date("2026-11-17T15:00:00Z")), true);
});

test("visitor validation follows the widget's collect settings", () => {
  const collect = { name: "required", email: "optional", phone: "off" };
  const a = H.validateVisitor({ email: "NOT-AN-EMAIL", phone: "+1 555 0100" }, collect, { enforceRequired: true });
  assert.equal(a.ok, false);
  assert.equal(a.errors.name, "Name is required.");
  assert.equal(a.errors.email, "Enter a valid email address.");
  assert.equal(a.visitor.phone, "", "fields the widget doesn't ask for are dropped");
  const b = H.validateVisitor({ name: " Ada  Lovelace ", email: "Ada@X.com" }, collect, { enforceRequired: true });
  assert.deepEqual(b, { ok: true, errors: {}, visitor: { name: "Ada Lovelace", email: "ada@x.com", phone: "" } });
});

test("the public widget view never exposes tenant ids, domains or hours", () => {
  const v = H.publicWidgetView({ ...WIDGET, color: "#fde047" }, "w1");
  assert.equal(v.id, "w1");
  assert.equal(v.text_color, "#111827", "dark text on a light colour");
  for (const k of ["sub_account_id", "agency_id", "allowed_domains", "business_hours", "show_on_sites"]) assert.ok(!(k in v), k);
});

test("reply email escapes the agent's text", () => {
  const m = H.replyEmail({ businessName: "Acme", agentName: "Priya", text: "<b>hi</b> & bye", pageUrl: "https://acme.com/" });
  assert.equal(m.subject, "New reply from Acme");
  assert.ok(m.html.includes("&lt;b&gt;hi&lt;/b&gt; &amp; bye"));
  assert.ok(!m.html.includes("<b>hi</b>"));
});

// ---------------------------------------------------------------- GET /config + CORS

test("config: CORS for the chat window and allowed websites only", async () => {
  const t = setup();
  const fromFrame = await call(t, { path: "/config", query: { w: "w1" }, headers: { origin: FRAME } });
  assert.equal(fromFrame.statusCode, 200);
  assert.equal(fromFrame.headers["access-control-allow-origin"], FRAME);
  assert.equal(fromFrame.body.widget.title, "Chat with Acme");
  assert.equal(fromFrame.body.widget.allowed_domains, undefined);

  const fromSite = await call(t, { path: "/config", query: { w: "w1" }, headers: { origin: "https://www.acme.com" } });
  assert.equal(fromSite.statusCode, 200);
  assert.equal(fromSite.headers["access-control-allow-origin"], "https://www.acme.com");

  const fromElsewhere = await call(t, { path: "/config", query: { w: "w1" }, headers: { origin: "https://evil.example" } });
  assert.equal(fromElsewhere.statusCode, 403);
  assert.equal(fromElsewhere.headers["access-control-allow-origin"], undefined);

  assert.equal((await call(t, { path: "/config", query: { w: "off" }, headers: { origin: FRAME } })).statusCode, 404);
  assert.equal((await call(t, { path: "/config", query: { w: "nope" } })).statusCode, 404);
});

test("config: a verified custom domain of the sub-account's sites counts when the widget is shown on sites", async () => {
  const t = setup();
  t.store.set("SiteDomain/book.acme-dental.io", { sub_account_id: "s1", verified: true });
  t.store.set("SiteDomain/other.io", { sub_account_id: "s2", verified: true });
  assert.equal((await call(t, { path: "/config", query: { w: "w1" }, headers: { origin: "https://book.acme-dental.io" } })).statusCode, 200);
  assert.equal((await call(t, { path: "/config", query: { w: "w1" }, headers: { origin: "https://other.io" } })).statusCode, 403);
});

test("site lookup returns the sub-account's widget shown on sites", async () => {
  const t = setup();
  const res = await call(t, { path: "/site", query: { account: "s1" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.widget_id, "w1");
  assert.equal((await call(t, { path: "/site", query: { account: "s3" } })).statusCode, 404);
});

test("preflight: only the chat window's origin may POST", async () => {
  const t = setup();
  const ok = await call(t, { method: "OPTIONS", path: "/message", headers: { origin: FRAME } });
  assert.equal(ok.statusCode, 204);
  assert.match(ok.headers["access-control-allow-headers"], /Authorization/);
  assert.equal((await call(t, { method: "OPTIONS", path: "/message", headers: { origin: "https://www.acme.com" } })).statusCode, 403);
  const direct = await post(t, "/start", { widgetId: "w1", page: PAGE }, { origin: "https://www.acme.com" });
  assert.equal(direct.statusCode, 403, "a website can't call /start itself; only the chat window can");
});

// ---------------------------------------------------------------- POST /start

test("start: creates the session and a custom token for uid chat_<id> with the session claims", async () => {
  const t = setup();
  const out = await startChat(t, { visitor: { name: "Ada Lovelace" } });
  const s = t.store.get(`ChatSession/${out.session_id}`);
  assert.equal(s.sub_account_id, "s1");
  assert.equal(s.agency_id, "ag1");
  assert.equal(s.widget_id, "w1");
  assert.equal(s.page_url, PAGE.url);
  assert.equal(s.page_title, "Pricing");
  assert.equal(s.referrer, PAGE.referrer);
  assert.equal(s.visitor_name, "Ada Lovelace");
  assert.equal(s.started_at, "2026-11-17T12:00:00.000Z");
  assert.equal(s.last_seen_at, s.started_at);
  assert.equal(s.resume_hash, H.sha256(out.resume_key));
  assert.ok(!JSON.stringify(s).includes(out.resume_key), "the resume key itself is never stored");
  assert.deepEqual(t.tokens.get(out.token), { uid: `chat_${out.session_id}`, chat_session: out.session_id, chat_account: "s1" });
  assert.equal(t.all("Contact").length, 0, "no contact until there is a message or an email / phone");
});

test("start: the page's website must be allowed; the CRM's own hosting always is", async () => {
  const t = setup();
  const res = await post(t, "/start", { widgetId: "w1", page: { url: "https://evil.example/", origin: "https://evil.example" } });
  assert.equal(res.statusCode, 403);
  const own = await post(t, "/start", { widgetId: "w1", page: { url: `${FRAME}/widget/frame.html?w=w1`, origin: FRAME } });
  assert.equal(own.statusCode, 200);
  assert.equal((await post(t, "/start", { widgetId: "off", page: PAGE })).statusCode, 404);
});

test("start: a pre-chat widget enforces required details; email / phone create the contact right away", async () => {
  const t = setup({ widget: { ask_mode: "before", collect: { name: "required", email: "required", phone: "off" } } });
  const bad = await post(t, "/start", { widgetId: "w1", page: PAGE, visitor: { name: "Ada" } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.errors.email, "Email is required.");
  const out = await startChat(t, { visitor: { name: "Ada Lovelace", email: "ada@x.com" } });
  const [c] = t.all("Contact");
  assert.equal(c.email, "ada@x.com");
  assert.equal(c.first_name, "Ada");
  assert.equal(c.source, "Website chat");
  assert.equal(c.last_activity_type, "chat_inbound");
  assert.equal(c.last_activity_at, c.last_activity);
  assert.equal(c.chat_session_id, out.session_id);
  assert.equal(t.store.get(`ChatSession/${out.session_id}`).contact_id, c.id);
});

test("start: resume needs the right key for the same widget", async () => {
  const t = setup();
  const out = await startChat(t);
  const again = await post(t, "/start", { widgetId: "w1", page: PAGE, resume: { sessionId: out.session_id, key: out.resume_key } });
  assert.equal(again.statusCode, 200);
  assert.equal(again.body.session_id, out.session_id);
  assert.equal(again.body.resumed, true);
  const wrong = await post(t, "/start", { widgetId: "w1", page: PAGE, resume: { sessionId: out.session_id, key: "guess" } });
  assert.equal(wrong.statusCode, 404);
  assert.equal(wrong.body.code, "resume_failed");
});

test("start: rate limited per IP", async () => {
  const t = setup({ limits: { chat_start_ip: 2 } });
  await startChat(t);
  await startChat(t);
  const res = await post(t, "/start", { widgetId: "w1", page: PAGE });
  assert.equal(res.statusCode, 429);
  assert.equal((await post(t, "/start", { widgetId: "w1", page: PAGE }, { ip: "2.2.2.2" })).statusCode, 200);
});

// ---------------------------------------------------------------- POST /message

test("message: needs the visitor's own token; claims must match the session", async () => {
  const t = setup();
  const out = await startChat(t);
  assert.equal((await post(t, "/message", { text: "hi" })).statusCode, 401);
  assert.equal((await post(t, "/message", { text: "hi" }, { token: "made-up" })).statusCode, 401);
  t.tokens.set("staff", { uid: "staff1", email: "staff@acme.com" });
  assert.equal((await post(t, "/message", { text: "hi" }, { token: "staff" })).statusCode, 403, "a CRM user's token is not a chat token");
  t.tokens.set("forged", { uid: "someone-else", chat_session: out.session_id, chat_account: "s1" });
  assert.equal((await post(t, "/message", { text: "hi" }, { token: "forged" })).statusCode, 403, "uid must be chat_<session>");
  t.tokens.set("cross", { uid: `chat_${out.session_id}`, chat_session: out.session_id, chat_account: "s2" });
  assert.equal((await post(t, "/message", { text: "hi" }, { token: "cross" })).statusCode, 403, "account claim must match the session");
});

test("message: writes the chat message and a live_chat Activity, creating a 'Website visitor' contact", async () => {
  const t = setup();
  const out = await startChat(t);
  const res = await post(t, "/message", { text: "  Do you open on Saturdays?\n", clientId: "abcdef123456" }, { token: out.token });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const sid = out.session_id;
  const [msg] = t.all(`ChatSession/${sid}/messages`);
  assert.equal(msg.id, "v_abcdef123456");
  assert.equal(msg.direction, "inbound");
  assert.equal(msg.text, "Do you open on Saturdays?");
  assert.equal(msg.sub_account_id, "s1");
  const [contact] = t.all("Contact");
  assert.equal(contact.first_name, "Website visitor");
  assert.equal(contact.source, "Website chat");
  assert.equal(contact.chat_session_id, sid);
  assert.equal(contact.sub_account_id, "s1");
  const [act] = t.all("Activity");
  assert.equal(act.id, `lc_${sid}_v_abcdef123456`);
  assert.equal(act.type, "live_chat");
  assert.equal(act.direction, "inbound");
  assert.equal(act.description, "Do you open on Saturdays?");
  assert.equal(act.contact_id, contact.id);
  assert.equal(act.contact_name, "Website visitor");
  assert.equal(act.sub_account_id, "s1");
  assert.equal(act.agency_id, "ag1");
  assert.equal(act.status, "completed");
  assert.equal(act.provider_message_id, msg.id);
  assert.equal(act.channel_thread_id, sid);
  const s = t.store.get(`ChatSession/${sid}`);
  assert.equal(s.contact_id, contact.id);
  assert.equal(s.message_count, 1);
  assert.equal(s.last_message_preview, "Do you open on Saturdays?");

  // Same clientId again (a retry): nothing duplicated. A second message reuses the contact.
  assert.equal((await post(t, "/message", { text: "Do you open on Saturdays?", clientId: "abcdef123456" }, { token: out.token })).body.duplicate, true);
  await post(t, "/message", { text: "Thanks!" }, { token: out.token });
  assert.equal(t.all("Contact").length, 1);
  assert.equal(t.all("Activity").length, 2);
  assert.equal(t.all(`ChatSession/${sid}/messages`).length, 2);
});

test("message: matches an existing contact by email without overwriting what the team stored", async () => {
  const t = setup();
  t.store.set("Contact/c1", { sub_account_id: "s1", first_name: "Grace", last_name: "Hopper", email: "grace@navy.mil", phone: "" });
  t.store.set("Contact/c2", { sub_account_id: "s2", first_name: "Other tenant", email: "grace@navy.mil" });
  const out = await startChat(t, { visitor: { name: "G", email: "Grace@Navy.mil", phone: "+1 202 555 0100" } });
  await post(t, "/message", { text: "Hello again" }, { token: out.token });
  const c1 = t.store.get("Contact/c1");
  assert.equal(c1.first_name, "Grace");
  assert.equal(c1.phone, "+12025550100", "a blank phone is filled");
  assert.equal(c1.chat_session_id, out.session_id);
  assert.equal(t.store.get("Contact/c2").chat_session_id, undefined, "another sub-account's contact is never touched");
  assert.equal(t.all("Activity")[0].contact_id, "c1");
  assert.equal(t.all("Contact").length, 2);
});

test("message: empty, too long, turned-off widget and rate limits are refused", async () => {
  const t = setup({ limits: { chat_msg_session: 1 } });
  const out = await startChat(t);
  assert.equal((await post(t, "/message", { text: "   " }, { token: out.token })).statusCode, 400);
  assert.equal((await post(t, "/message", { text: "x".repeat(2001) }, { token: out.token })).statusCode, 400);
  assert.equal((await post(t, "/message", { text: "one" }, { token: out.token })).statusCode, 200);
  const limited = await post(t, "/message", { text: "two" }, { token: out.token });
  assert.equal(limited.statusCode, 429);
  assert.match(limited.body.error, /too quickly/);

  const t2 = setup();
  const o2 = await startChat(t2);
  t2.store.set("ChatWidget/w1", { ...t2.store.get("ChatWidget/w1"), enabled: false });
  t2.tick(60 * 1000); // past the widget cache
  assert.equal((await post(t2, "/message", { text: "hi" }, { token: o2.token })).statusCode, 403);
});

test("message: rate limited per IP across sessions", async () => {
  const t = setup({ limits: { chat_msg_ip: 1 } });
  const a = await startChat(t);
  const b = await startChat(t, {});
  assert.equal((await post(t, "/message", { text: "a" }, { token: a.token })).statusCode, 200);
  assert.equal((await post(t, "/message", { text: "b" }, { token: b.token })).statusCode, 429);
});

// ---------------------------------------------------------------- POST /identify + /seen

test("identify: an anonymous chat that turns out to be a known contact is merged into it", async () => {
  const t = setup();
  t.store.set("Contact/known", { sub_account_id: "s1", first_name: "Grace", last_name: "Hopper", email: "grace@navy.mil", tags: ["vip"] });
  const out = await startChat(t);
  await post(t, "/message", { text: "First question" }, { token: out.token });
  const temp = t.all("Contact").find((c) => c.id !== "known");
  assert.equal(temp.chat_created_session, out.session_id);

  const res = await post(t, "/identify", { name: "Grace H", email: "grace@navy.mil" }, { token: out.token });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(t.store.has(`Contact/${temp.id}`), false, "the chat's anonymous contact is folded in");
  const known = t.store.get("Contact/known");
  assert.equal(known.first_name, "Grace", "the existing contact's details win");
  assert.equal(known.chat_session_id, out.session_id);
  assert.deepEqual(known.tags, ["vip"]);
  const s = t.store.get(`ChatSession/${out.session_id}`);
  assert.equal(s.contact_id, "known");
  assert.equal(s.visitor_email, "grace@navy.mil");
  assert.equal(t.all("Activity").filter((a) => a.type === "live_chat").every((a) => a.contact_id === "known"), true, "chat messages moved over");

  await post(t, "/message", { text: "Second question" }, { token: out.token });
  assert.equal(t.all("Activity").filter((a) => a.type === "live_chat").at(-1).contact_id, "known");
});

test("identify: new details fill the anonymous contact; a contact the team already had is never re-linked", async () => {
  const t = setup();
  const out = await startChat(t);
  await post(t, "/message", { text: "hi" }, { token: out.token });
  assert.equal((await post(t, "/identify", { email: "bad" }, { token: out.token })).statusCode, 400);
  assert.equal((await post(t, "/identify", {}, { token: out.token })).statusCode, 400);
  await post(t, "/identify", { name: "Ada Lovelace", email: "ada@x.com" }, { token: out.token });
  const [c] = t.all("Contact");
  assert.equal(c.first_name, "Ada");
  assert.equal(c.last_name, "Lovelace");
  assert.equal(c.email, "ada@x.com");

  // Session linked to a pre-existing contact (matched by email at start): claiming someone else's email changes nothing.
  const t2 = setup();
  t2.store.set("Contact/a", { sub_account_id: "s1", first_name: "Alice", email: "alice@x.com" });
  t2.store.set("Contact/b", { sub_account_id: "s1", first_name: "Bob", email: "bob@x.com" });
  const o2 = await startChat(t2, { visitor: { email: "alice@x.com" } });
  await post(t2, "/identify", { email: "bob@x.com" }, { token: o2.token });
  assert.equal(t2.store.get(`ChatSession/${o2.session_id}`).contact_id, "a");
  assert.equal(t2.store.get("Contact/a").email, "alice@x.com");
  assert.equal(t2.store.get("Contact/b").chat_session_id, undefined);
});

test("seen: records that the visitor has the chat open", async () => {
  const t = setup();
  const out = await startChat(t);
  t.tick(10 * 60 * 1000);
  assert.equal((await post(t, "/seen", {}, { token: out.token })).statusCode, 200);
  const s = t.store.get(`ChatSession/${out.session_id}`);
  assert.equal(s.last_seen_at, "2026-11-17T12:10:00.000Z");
  assert.equal(s.visitor_last_seen_at, s.last_seen_at);
});

// ---------------------------------------------------------------- send (agent replies)

async function chatWithContact(t, visitor) {
  const out = await startChat(t, { visitor });
  await post(t, "/message", { text: "hello" }, { token: out.token });
  const sid = out.session_id;
  const contact = t.all("Contact").find((c) => c.chat_session_id === sid);
  return { sid, contact };
}

test("send: writes the reply to the visitor's chat with the sender's name and returns the thread", async () => {
  const t = setup();
  const { sid, contact } = await chatWithContact(t, {});
  const out = await t.chat.send({ accountId: "s1", contactId: contact.id, contact, text: "Yes, 9 to 2!", sender: { uid: "u1", name: "Sam" } });
  assert.equal(out.threadId, sid);
  const reply = t.store.get(`ChatSession/${sid}/messages/${out.providerMessageId}`);
  assert.equal(reply.direction, "outbound");
  assert.equal(reply.agent_name, "Sam");
  assert.equal(reply.text, "Yes, 9 to 2!");
  assert.equal(reply.sub_account_id, "s1");
  assert.equal(t.mails.length, 0, "the visitor is still here: no email");
  // Workflows pass the sub-account name; no name at all falls back to the widget's agent name.
  const w = await t.chat.send({ accountId: "s1", contactId: contact.id, contact, text: "Auto", sender: { uid: null, name: "Acme Dental" } });
  assert.equal(t.store.get(`ChatSession/${sid}/messages/${w.providerMessageId}`).agent_name, "Acme Dental");
  const n = await t.chat.send({ accountId: "s1", contactId: contact.id, contact, text: "x", sender: null });
  assert.equal(t.store.get(`ChatSession/${sid}/messages/${n.providerMessageId}`).agent_name, "Priya");
});

test("send: refuses contacts without a chat, and chats of another sub-account", async () => {
  const t = setup();
  await assert.rejects(t.chat.send({ accountId: "s1", contactId: "x", contact: { sub_account_id: "s1" }, text: "hi" }), (e) => e.code === "failed-precondition");
  const { contact } = await chatWithContact(t, {});
  await assert.rejects(t.chat.send({ accountId: "s2", contactId: contact.id, contact, text: "hi" }), (e) => e.code === "failed-precondition");
  await assert.rejects(
    t.chat.send({ accountId: "s1", contactId: contact.id, contact, text: "hi", attachments: [{ path: "accounts/s2/conversations/x.png", url: "https://firebasestorage.googleapis.com/x" }] }),
    (e) => e.code === "invalid-argument"
  );
});

test("send: a visitor who has left also gets the reply by email (unless Do Not Disturb is on for everything)", async () => {
  const t = setup();
  const { contact } = await chatWithContact(t, { email: "ada@x.com" });
  t.tick(6 * 60 * 1000);
  await t.chat.send({ accountId: "s1", contactId: contact.id, contact, text: "Sorry for the wait <3", sender: { name: "Sam" } });
  assert.equal(t.mails.length, 1);
  assert.equal(t.mails[0].to, "ada@x.com");
  assert.equal(t.mails[0].subject, "New reply from Acme Dental");
  assert.equal(t.mails[0].subAccountId, "s1");
  assert.deepEqual([t.mails[0].senderName, t.mails[0].category], ["Acme Dental", "chat"]);
  assert.ok(t.mails[0].html.includes("Sorry for the wait &lt;3"));
  assert.ok(t.mails[0].text.includes("https://www.acme.com/pricing?x=1"));

  await t.chat.send({ accountId: "s1", contactId: contact.id, contact: { ...contact, dnd_settings: { email: true } }, text: "again" });
  assert.equal(t.mails.length, 2, "they asked the question: unsubscribing from emails does not stop the answer");
  await t.chat.send({ accountId: "s1", contactId: contact.id, contact: { ...contact, dnd_settings: { all: true } }, text: "and again" });
  assert.equal(t.mails.length, 2, "Do Not Disturb on all channels does");
});
