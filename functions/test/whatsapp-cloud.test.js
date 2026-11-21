/**
 * WhatsApp Business Platform (functions/src/conversations/whatsapp/*): webhook signature (platform app and a customer's
 * own app, no cross-tenant writes), webhook parsing (every message type, statuses, template events), idempotency,
 * the 24-hour window, template variables / send components / create payload, provider routing (Twilio vs Meta),
 * permissions of the `whatsapp` callable, the connect flows, bulk + workflow template sends, STOP keywords.
 * In-memory Firestore (helpers/memoryDb); every Graph call goes through the stubbed transport of meta/graph.js.
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const crypto = require("node:crypto");
const { makeDb } = require("./helpers/memoryDb");

const db = makeDb();
const store = db.store;
function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, "..", rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
stub("src/lib/admin.js", { db, admin: {} });
process.env.GCLOUD_PROJECT = "demo-nirantar";
process.env.MAILBOX_TOKEN_ENCRYPTION_KEY = "test-token-key-0123456789abcdef";

const billed = { out: [], in: [], checks: 0, refunds: [] };
const hooks = require("../src/billing/hooks");
hooks.checkCanSend = async (acc, opts) => { billed.checks++; assert.equal(opts.account, "customer"); assert.equal(opts.service, "whatsapp"); };
hooks.recordSms = async (acc, o) => { billed.out.push({ acc, ...o }); };
hooks.recordInboundSms = async (acc, o) => { billed.in.push({ acc, ...o }); };
hooks.refundFailedMessage = async (acc, sid, st) => { billed.refunds.push({ acc, sid, st }); };

const graph = require("../src/conversations/meta/graph");
const config = require("../src/conversations/meta/config");
const { decryptToken } = require("../src/lib/tokenCrypto");
const model = require("../src/conversations/whatsapp/model");
const tpl = require("../src/conversations/whatsapp/templates");
const wstore = require("../src/conversations/whatsapp/store");
const cloud = require("../src/conversations/whatsapp/cloud");
const send = require("../src/conversations/whatsapp/send");
const webhook = require("../src/conversations/whatsapp/webhook");
const api = require("../src/conversations/whatsapp/api");
const waAction = require("../src/automation/actions/whatsappTemplate");
const { whoPays } = require("../src/billing/whoPays");

// ---- Graph + media stubs ------------------------------------------------------------------------
const calls = [];
let routes = [];
graph.setTransport(async (url, init) => {
  const u = new URL(url);
  const c = { url: u, method: init.method || "GET", headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null };
  calls.push(c);
  const r = routes.find((x) => x.match(c));
  const { status = 200, body = {} } = r ? r.reply(c) : { status: 404, body: { error: { message: "no route", code: 803 } } };
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
});
const route = (method, pathRe, reply) => routes.unshift({ match: (c) => c.method === method && pathRe.test(c.url.pathname), reply: typeof reply === "function" ? reply : () => reply });
const sentMessages = () => calls.filter((c) => c.method === "POST" && /\/messages$/.test(c.url.pathname)).map((c) => c.body);
cloud.setMediaTransport(async (url) => ({ ok: true, status: 200, headers: { get: () => "5" }, arrayBuffer: async () => new TextEncoder().encode(`bytes:${url}`).buffer }));

const saved = [];
webhook.deps.saveFile = async (acc, folder, name, ct, data) => { saved.push({ acc, folder, name, ct, size: data.length }); return { path: `accounts/${acc}/conversations/inbound/${folder}/${name}`, url: `https://firebasestorage.googleapis.com/v0/b/x/o/${encodeURIComponent(name)}?alt=media&token=t`, name, content_type: ct, size: data.length }; };
const systemTexts = [];
webhook.deps.sendSystemText = async (acc, waId, text) => { systemTexts.push({ acc, waId, text }); return "wamid.sys"; };
webhook.deps.sleep = async () => {};

// ---- fixtures -----------------------------------------------------------------------------------
const SECRET = "0123456789abcdef0123456789abcdef";
const OWN_SECRET = "fedcba9876543210fedcba9876543210";
const VERIFY = "verify-token-123";
const PNID = "1060000000001"; // phone number id of s1
const WABA = "2020000000001";
const PNID2 = "1060000000002"; // s2: a customer's own Meta app
const WABA2 = "2020000000002";
const WA = "919876543210";
const TOKEN = "EAAG" + "a".repeat(60);

function seed() {
  store.clear();
  calls.length = 0;
  routes = [];
  saved.length = 0;
  systemTexts.length = 0;
  billed.out.length = 0; billed.in.length = 0; billed.checks = 0; billed.refunds.length = 0;
  config.clearConfigCache();
  store.set("PlatformSecret/meta", { app_id: "123456789", app_secret: SECRET, verify_token: VERIFY, graph_version: "v27.0" });
  store.set("PlatformSecret/whatsapp", { embedded_signup_config_id: "777888999" });
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme" });
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Other" });
  store.set("Users/admin1", { role: "sub_account_admin", agency_id: "ag1", assigned_subaccounts: ["s1"], status: "active", display_name: "Ada Admin" });
  store.set("Users/staff1", { role: "staff", agency_id: "ag1", assigned_subaccounts: ["s1"], status: "active", email: "staff@x.com" });
  store.set("Users/nosend", { role: "staff", agency_id: "ag1", assigned_subaccounts: ["s1"], status: "active", subaccount_access: { s1: { role: "staff", permissions: { conversations: { enabled: true, send_sms: false } } } } });
  store.set("Users/viewer", { role: "viewer", agency_id: "ag1", assigned_subaccounts: ["s1"], status: "active" });
  store.set("Users/outsider", { role: "sub_account_admin", agency_id: "ag2", assigned_subaccounts: ["s9"], status: "active" });
  store.set("Users/pa", { role: "platform_admin", status: "active" });
  store.set("WhatsAppConnection/s1", {
    sub_account_id: "s1", agency_id: "ag1", provider: "meta", waba_id: WABA, phone_number_id: PNID, display_phone_number: "+91 22 4000 0000",
    verified_name: "Acme", app_mode: "platform", app_id: "123456789", token_enc: wstore.encrypt(TOKEN), status: "connected",
  });
  store.set("WhatsAppConnection/s2", {
    sub_account_id: "s2", agency_id: "ag1", provider: "meta", waba_id: WABA2, phone_number_id: PNID2, display_phone_number: "+91 22 5000 0000",
    app_mode: "own", app_id: "555000555", token_enc: wstore.encrypt("OWN_TOKEN"), app_secret_enc: wstore.encrypt(OWN_SECRET), status: "connected",
  });
  store.set("Contact/c1", { sub_account_id: "s1", agency_id: "ag1", first_name: "Asha", last_name: "Rao", phone: "+91 98765 43210" });
}
const docs = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`) && k.split("/").length === 2).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const sign = (raw, secret = SECRET) => `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;
function fakeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.type = () => res;
  res.send = (b) => { res.body = b; return res; };
  return res;
}
const nowSec = () => String(Math.floor(Date.now() / 1000));
function payload({ pnid = PNID, waba = WABA, messages, statuses, contacts = [{ wa_id: WA, profile: { name: "Ravi Kumar" } }] } = {}) {
  return { object: "whatsapp_business_account", entry: [{ id: waba, changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "912240000000", phone_number_id: pnid }, contacts, ...(messages ? { messages } : {}), ...(statuses ? { statuses } : {}) } }] }] };
}
async function post(body, { secret = SECRET, header } = {}) {
  const raw = Buffer.from(JSON.stringify(body));
  const res = fakeRes();
  await webhook.handleWebhookRequest({ method: "POST", rawBody: raw, headers: { "x-hub-signature-256": header ?? sign(raw, secret) } }, res);
  return res;
}
const call = (uid, data) => api.cloudFunctions.whatsapp.run({ auth: { uid, token: {} }, data, rawRequest: { headers: {} } });

const TPL_ORDER = {
  id: "9001", name: "order_update", language: "en_US", status: "APPROVED", category: "UTILITY",
  components: [
    { type: "HEADER", format: "TEXT", text: "Order {{1}}" },
    { type: "BODY", text: "Hi {{1}}, your order {{2}} ships on {{3}}." },
    { type: "FOOTER", text: "Reply STOP to opt out" },
    { type: "BUTTONS", buttons: [{ type: "URL", text: "Track", url: "https://acme.in/t/{{1}}" }, { type: "QUICK_REPLY", text: "Thanks" }] },
  ],
};
const TPL_NAMED = { id: "9002", name: "welcome", language: "en", status: "APPROVED", category: "MARKETING", parameter_format: "NAMED", components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Welcome {{first_name}} to {{shop}}!" }] };
function putTemplate(t, acc = "s1") {
  const n = tpl.normalizeTemplate(t);
  store.set(`WhatsAppTemplate/${acc}_${n.template_id}`, { ...n, sub_account_id: acc, agency_id: "ag1", waba_id: WABA });
}

// ---- pure rules ---------------------------------------------------------------------------------

test("24-hour window: open for 24 hours after the customer's last message, closed with no message", () => {
  const now = Date.UTC(2026, 10, 21, 12);
  assert.deepEqual(model.windowState(0, now), { open: false, last_inbound_ms: 0, closes_at_ms: 0 });
  const w = model.windowState(now - 23 * 3600e3, now);
  assert.equal(w.open, true);
  assert.equal(w.closes_at_ms, now + 3600e3);
  assert.equal(model.windowState(now - 24 * 3600e3, now).open, false);
});

test("provider pick: Meta only when chosen AND a number is connected; Twilio otherwise", () => {
  assert.equal(model.pickProvider(null), "twilio");
  assert.equal(model.pickProvider({ provider: "twilio", phone_number_id: PNID }), "twilio");
  assert.equal(model.pickProvider({ provider: "meta" }), "twilio");
  assert.equal(model.pickProvider({ provider: "meta", phone_number_id: PNID }), "meta");
});

test("phone numbers -> Cloud API digits", () => {
  assert.equal(model.toWaDigits("+91 98765 43210"), WA);
  assert.equal(model.toWaDigits("whatsapp:+14155550123"), "14155550123");
  assert.equal(model.toWaDigits("098765 43210", "91"), WA);
  assert.equal(model.toWaDigits("9876543210", "91"), WA);
  assert.equal(model.toWaDigits("0044 20 7946 0958"), "442079460958");
  assert.equal(model.toWaDigits("12"), null);
});

test("webhook parsing: every message type", () => {
  const base = { from: WA, id: "wamid.1", timestamp: nowSec() };
  assert.equal(model.parseInbound({ ...base, type: "text", text: { body: "Hello" } }).text, "Hello");
  const img = model.parseInbound({ ...base, type: "image", image: { id: "m1", mime_type: "image/jpeg", caption: "Look" } });
  assert.deepEqual([img.kind, img.text, img.media.id, img.media.mime_type, img.keywordText], ["image", "Look", "m1", "image/jpeg", ""]);
  const doc = model.parseInbound({ ...base, type: "document", document: { id: "m2", mime_type: "application/pdf", filename: "quote.pdf" } });
  assert.equal(doc.mediaLabel, "quote.pdf");
  assert.equal(model.parseInbound({ ...base, type: "audio", audio: { id: "m3", mime_type: "audio/ogg", voice: true } }).mediaLabel, "Voice message");
  assert.equal(model.parseInbound({ ...base, type: "video", video: { id: "m4", mime_type: "video/mp4" } }).media.kind, "video");
  assert.equal(model.parseInbound({ ...base, type: "sticker", sticker: { id: "m5", mime_type: "image/webp" } }).mediaLabel, "Sticker");
  const loc = model.parseInbound({ ...base, type: "location", location: { latitude: 19.07, longitude: 72.87, name: "Office", address: "Mumbai" } });
  assert.match(loc.text, /Shared a location\nOffice, Mumbai\nhttps:\/\/www\.google\.com\/maps\?q=19\.07,72\.87/);
  assert.match(model.parseInbound({ ...base, type: "contacts", contacts: [{ name: { formatted_name: "Neha" }, phones: [{ phone: "+911234567890" }] }] }).text, /Shared a contact: Neha \(\+911234567890\)/);
  const br = model.parseInbound({ ...base, type: "interactive", interactive: { type: "button_reply", button_reply: { id: "yes", title: "Yes please" } } });
  assert.deepEqual([br.text, br.keywordText, br.interactive.id], ["Yes please", "Yes please", "yes"]);
  assert.equal(model.parseInbound({ ...base, type: "interactive", interactive: { type: "list_reply", list_reply: { id: "a", title: "Plan A", description: "Monthly" } } }).text, "Plan A\nMonthly");
  assert.equal(model.parseInbound({ ...base, type: "button", button: { text: "STOP", payload: "stop" } }).keywordText, "STOP");
  assert.match(model.parseInbound({ ...base, type: "order", order: { product_items: [{}, {}] } }).text, /2 items/);
  assert.equal(model.parseInbound({ ...base, type: "reaction", reaction: { emoji: "x" } }).skip, "reaction");
  assert.equal(model.parseInbound({ ...base, type: "system", system: {} }).skip, "system");
  assert.equal(model.parseInbound({ ...base, type: "unsupported" }).text, model.UNSUPPORTED_TEXT);
  assert.equal(model.parseInbound({ from: WA, type: "text", text: { body: "x" } }).skip, "invalid");
  assert.ok(Math.abs(model.parseInbound({ ...base, type: "text", text: { body: "x" } }).timeMs - Date.now()) < 2000, "seconds -> ms");
});

test("status order never goes backwards; error codes become plain words", () => {
  assert.ok(model.shouldApplyStatus("sent", "delivered"));
  assert.ok(model.shouldApplyStatus("delivered", "read"));
  assert.ok(!model.shouldApplyStatus("read", "delivered"));
  assert.ok(!model.shouldApplyStatus("delivered", "sent"));
  assert.ok(model.shouldApplyStatus("sent", "failed"));
  assert.ok(!model.shouldApplyStatus("read", "failed"));
  assert.ok(!model.shouldApplyStatus("sent", "deleted"));
  assert.match(model.errorInfo(131047, { name: "Asha" }).message, /24 hours.*Asha.*template/);
  assert.equal(model.errorInfo(130429).retryable, true);
  assert.equal(model.errorInfo(190).reconnect, true);
  assert.equal(model.errorInfo(131050).code, "failed-precondition");
});

test("templates: variables, send components (positional, named, media header, URL button), preview", () => {
  const t = tpl.normalizeTemplate(TPL_ORDER);
  assert.equal(t.parameter_format, "POSITIONAL");
  assert.deepEqual(tpl.templateVariables(t).map((v) => v.key), ["header.1", "body.1", "body.2", "body.3", "button.0"]);
  const params = { "header.1": "#42", "body.1": "Asha", "body.2": "#42", "body.3": "Monday\nmorning", "button.0": "42" };
  const comps = tpl.buildSendComponents(t, params);
  assert.deepEqual(comps, [
    { type: "header", parameters: [{ type: "text", text: "#42" }] },
    { type: "body", parameters: [{ type: "text", text: "Asha" }, { type: "text", text: "#42" }, { type: "text", text: "Monday morning" }] },
    { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "42" }] },
  ]);
  assert.throws(() => tpl.buildSendComponents(t, { ...params, "body.2": "  " }), /Fill in Body \{\{2\}\}/);
  assert.equal(tpl.renderPreview(t, params), "Order #42\n\nHi Asha, your order #42 ships on Monday\nmorning.\n\nReply STOP to opt out\n\n[Track] [Thanks]");

  const n = tpl.normalizeTemplate(TPL_NAMED);
  assert.equal(n.parameter_format, "NAMED");
  assert.ok(tpl.needsHeaderMedia(n));
  assert.throws(() => tpl.buildSendComponents(n, { "body.first_name": "A", "body.shop": "B" }), /https link/);
  assert.deepEqual(tpl.buildSendComponents(n, { "body.first_name": "A", "body.shop": "B" }, { headerMediaUrl: "https://cdn.acme.in/a.jpg" }), [
    { type: "header", parameters: [{ type: "image", image: { link: "https://cdn.acme.in/a.jpg" } }] },
    { type: "body", parameters: [{ type: "text", parameter_name: "first_name", text: "A" }, { type: "text", parameter_name: "shop", text: "B" }] },
  ]);
  assert.equal(tpl.sendability({ ...n, status: "PENDING" }).ok, false);
  assert.match(tpl.sendability({ ...n, category: "AUTHENTICATION" }).reason, /Authentication/);
});

test("templates: create payload validation", () => {
  const p = tpl.buildCreatePayload({
    name: "Order Shipped!", language: "en_US", category: "utility", header_text: "Order {{1}}", header_example: "#1",
    body: "Hi {{1}}, order {{2}} is on its way.", body_examples: ["Asha", "#42"], footer: "Acme",
    buttons: [{ type: "URL", text: "Track", url: "https://acme.in/t/{{1}}", url_example: "42" }, { type: "QUICK_REPLY", text: "Thanks" }, { type: "PHONE_NUMBER", text: "Call", phone_number: "+91 98765 43210" }],
  });
  assert.equal(p.name, "order_shipped");
  assert.equal(p.category, "UTILITY");
  assert.deepEqual(p.components[0], { type: "HEADER", format: "TEXT", text: "Order {{1}}", example: { header_text: ["#1"] } });
  assert.deepEqual(p.components[1].example, { body_text: [["Asha", "#42"]] });
  assert.deepEqual(p.components[3].buttons[0], { type: "URL", text: "Track", url: "https://acme.in/t/{{1}}", example: ["42"] });
  assert.equal(p.components[3].buttons[2].phone_number, "+919876543210");
  const bad = (d, re) => assert.throws(() => tpl.buildCreatePayload({ name: "x", language: "en", category: "MARKETING", body: "Hello there", ...d }), re);
  bad({ body: "{{1}} hello" }, /starts or ends/);
  bad({ body: "Hello {{1}} and {{3}}", body_examples: ["a", "b", "c"] }, /without gaps/);
  bad({ body: "Hello {{1}} there", body_examples: [] }, /sample value/);
  bad({ category: "AUTHENTICATION" }, /Marketing or Utility/);
  bad({ language: "english" }, /language/);
  bad({ buttons: [{ type: "URL", text: "Go", url: "http://insecure.in" }] }, /https/);
  bad({ footer: "Hi {{1}}" }, /footer can't have variables/);
});

// ---- webhook ------------------------------------------------------------------------------------

test("webhook verification: GET challenge, signatures, unsigned refused", async () => {
  seed();
  const res = fakeRes();
  await webhook.handleWebhookRequest({ method: "GET", query: { "hub.mode": "subscribe", "hub.verify_token": VERIFY, "hub.challenge": "42" } }, res);
  assert.equal(res.body, "42");
  const bad = fakeRes();
  await webhook.handleWebhookRequest({ method: "GET", query: { "hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "42" } }, bad);
  assert.equal(bad.statusCode, 403);
  const body = payload({ messages: [{ from: WA, id: "wamid.sig", timestamp: nowSec(), type: "text", text: { body: "hi" } }] });
  assert.equal((await post(body, { header: "sha256=" + "0".repeat(64) })).statusCode, 403);
  assert.equal((await post(body, { header: "" })).statusCode, 403);
  assert.equal(docs("Activity").length, 0);
  assert.equal((await post(body)).statusCode, 200);
  assert.equal(docs("Activity").length, 1);
});

test("a customer's own Meta app: its secret verifies only its own number; it can never write into another inbox", async () => {
  seed();
  // signed with s2's own app secret, about s2's number -> accepted
  const own = payload({ pnid: PNID2, waba: WABA2, messages: [{ from: WA, id: "wamid.own", timestamp: nowSec(), type: "text", text: { body: "hello own" } }] });
  assert.equal((await post(own, { secret: OWN_SECRET })).statusCode, 200);
  assert.equal(docs("Activity").filter((a) => a.sub_account_id === "s2").length, 1);
  // signed with s2's secret but naming s1's number too: the s1 event is ignored
  const forged = payload({ pnid: PNID2, waba: WABA2, messages: [{ from: WA, id: "wamid.f1", timestamp: nowSec(), type: "text", text: { body: "x" } }] });
  forged.entry.push({ id: WABA, changes: [{ field: "messages", value: { metadata: { phone_number_id: PNID }, messages: [{ from: WA, id: "wamid.f2", timestamp: nowSec(), type: "text", text: { body: "forged" } }] } }] });
  assert.equal((await post(forged, { secret: OWN_SECRET })).statusCode, 200);
  assert.equal(docs("Activity").filter((a) => a.sub_account_id === "s1").length, 0, "s1 untouched");
  // the platform secret can't write into the own-app connection either
  const viaPlatform = payload({ pnid: PNID2, waba: WABA2, messages: [{ from: WA, id: "wamid.p", timestamp: nowSec(), type: "text", text: { body: "x" } }] });
  await post(viaPlatform);
  assert.equal(docs("Activity").filter((a) => a.provider_sid === "wamid.p").length, 0);
});

test("inbound text: new contact from the WhatsApp profile, Activity in the WhatsApp channel, window, usage at charge 0, idempotent", async () => {
  seed();
  const other = "14155550123";
  const body = payload({ contacts: [{ wa_id: other, profile: { name: "Ravi Kumar" } }], messages: [{ from: other, id: "wamid.A", timestamp: nowSec(), type: "text", text: { body: "Price?" } }] });
  assert.equal((await post(body)).statusCode, 200);
  const contact = docs("Contact").find((c) => c.whatsapp_wa_id === other);
  assert.deepEqual([contact.first_name, contact.last_name, contact.phone, contact.source, contact.sub_account_id], ["Ravi", "Kumar", `+${other}`, "WhatsApp", "s1"]);
  const [a] = docs("Activity");
  assert.equal(a.type, "whatsapp");
  assert.equal(a.direction, "inbound");
  assert.equal(a.description, "Price?");
  assert.equal(a.contact_id, contact.id);
  assert.equal(a.provider_sid, "wamid.A");
  assert.equal(a.from_number, `whatsapp:+${other}`);
  assert.match(a.title, /Received/, "the inbox treats it as incoming");
  const thread = store.get(`WhatsAppThread/s1_${other}`);
  assert.equal(thread.contact_id, contact.id);
  assert.ok(Date.now() - thread.last_inbound_ms < 5000);
  assert.deepEqual(billed.in.map((b) => [b.acc, b.sid, b.isWhatsApp, b.account]), [["s1", "wamid.A", true, "customer"]]);
  assert.equal(whoPays("whatsapp", { account: "customer", policy: { platform_telephony: { whatsapp: true } } }).billed, false, "the customer's own WABA pays Meta");

  // Meta retries the same delivery: nothing new
  assert.equal((await post(body)).statusCode, 200);
  assert.equal(docs("Activity").length, 1);
  assert.equal(docs("Contact").length, 2);
  assert.equal(billed.in.length, 1);
});

test("inbound message matches an existing contact by phone; media is downloaded into Storage", async () => {
  seed();
  route("GET", /\/m1$/, (c) => {
    assert.equal(c.headers.Authorization, `Bearer ${TOKEN}`, "the decrypted token");
    return { body: { url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=m1", mime_type: "image/jpeg", file_size: 5 } };
  });
  const body = payload({ messages: [
    { from: WA, id: "wamid.img", timestamp: nowSec(), type: "image", image: { id: "m1", mime_type: "image/jpeg" } },
    { from: WA, id: "wamid.doc", timestamp: nowSec(), type: "document", document: { id: "m9", mime_type: "application/pdf", filename: "quote.pdf" } },
  ] });
  route("GET", /\/m9$/, { status: 404, body: { error: { message: "gone", code: 100 } } });
  assert.equal((await post(body)).statusCode, 200);
  const acts = docs("Activity");
  const img = acts.find((a) => a.provider_sid === "wamid.img");
  assert.equal(img.contact_id, "c1", "matched +91 98765 43210");
  assert.equal(img.description, "Photo");
  assert.match(img.attachments[0].url, /^https:\/\/firebasestorage\.googleapis\.com\//);
  assert.equal(saved[0].folder, "whatsapp/c1");
  const doc = acts.find((a) => a.provider_sid === "wamid.doc");
  assert.equal(doc.attachments[0].url, undefined);
  assert.match(doc.description, /quote\.pdf\n\(The file couldn't be saved here/);
  assert.equal(store.get("Contact/c1").whatsapp_wa_id, WA);
});

test("STOP / START keywords turn WhatsApp Do Not Disturb on / off and confirm, like SMS", async () => {
  seed();
  await post(payload({ messages: [{ from: WA, id: "wamid.stop", timestamp: nowSec(), type: "text", text: { body: "Stop" } }] }));
  assert.equal(store.get("Contact/c1").dnd_settings.whatsapp, true);
  const act = docs("Activity").find((a) => a.provider_sid === "wamid.stop");
  assert.equal(act.opt_keyword, "stop", "an opt-out never counts as a reply");
  assert.ok(docs("Activity").some((a) => a.type === "note" && a.dnd_event === "stop"));
  assert.match(systemTexts[0].text, /unsubscribed/);
  assert.equal(systemTexts[0].waId, WA);
  // free text and templates are refused now
  await assert.rejects(send.sendTemplateMessage({ accountId: "s1", contact: { id: "c1", ...store.get("Contact/c1") }, templateId: "9001", params: {} }), /Do Not Disturb/);
  await post(payload({ messages: [{ from: WA, id: "wamid.start", timestamp: nowSec(), type: "text", text: { body: "START" } }] }));
  assert.equal(store.get("Contact/c1").dnd_settings.whatsapp, false);
});

test("statuses: sent -> delivered -> read, late ones ignored, failed with a plain reason, bulk stats once", async () => {
  seed();
  store.set("Activity/out1", { sub_account_id: "s1", type: "whatsapp", direction: "outbound", status: "sent", provider_sid: "wamid.OUT", bulk_action_id: "b1", bulk_recipient_id: "r1" });
  store.set("BulkAction/b1", { sub_account_id: "s1", stats: { delivered: 0, undelivered: 0 } });
  store.set("CampaignRecipient/r1", { sub_account_id: "s1", campaign_id: "b1" });
  const st = (status, extra = {}) => payload({ statuses: [{ id: "wamid.OUT", status, timestamp: nowSec(), recipient_id: WA, ...extra }] });
  await post(st("delivered"));
  assert.equal(store.get("Activity/out1").status, "delivered");
  await post(st("read"));
  assert.equal(store.get("Activity/out1").status, "read");
  await post(st("delivered")); // late
  assert.equal(store.get("Activity/out1").status, "read");
  assert.equal(store.get("CampaignRecipient/r1").delivery_status, "delivered");

  store.set("Activity/out2", { sub_account_id: "s1", type: "whatsapp", direction: "outbound", status: "sent", provider_sid: "wamid.F", contact_name: "Asha" });
  await post(payload({ statuses: [{ id: "wamid.F", status: "failed", timestamp: nowSec(), errors: [{ code: 131047, title: "Re-engagement message" }] }] }));
  const f = store.get("Activity/out2");
  assert.equal(f.status, "failed");
  assert.equal(f.error_code, "131047");
  assert.match(f.error_message, /24 hours.*Asha/);
  assert.deepEqual(billed.refunds, [{ acc: "s1", sid: "wamid.F", st: "failed" }]);

  // another sub-account's message is never touched; unknown ids are ignored
  store.set("Activity/s2msg", { sub_account_id: "s2", status: "sent", provider_sid: "wamid.S2" });
  const out = await webhook.processPayload(payload({ statuses: [{ id: "wamid.S2", status: "read", timestamp: nowSec() }, { id: "wamid.none", status: "read", timestamp: nowSec() }] }), { app_secret: SECRET }, { mode: "platform" });
  assert.equal(store.get("Activity/s2msg").status, "sent");
  assert.equal(out.status_other_account, 1);
  assert.equal(out.status_unknown_message, 1);
});

test("template status events update the stored templates of every sub-account on that WhatsApp Business account", async () => {
  seed();
  putTemplate({ ...TPL_ORDER, status: "PENDING" });
  const body = { object: "whatsapp_business_account", entry: [{ id: WABA, changes: [
    { field: "message_template_status_update", value: { event: "REJECTED", message_template_id: 9001, message_template_name: "order_update", message_template_language: "en_US", reason: "INVALID_FORMAT" } },
    { field: "message_template_status_update", value: { event: "APPROVED", message_template_id: 9003, message_template_name: "new_one", message_template_language: "hi" } },
  ] }] };
  assert.equal((await post(body)).statusCode, 200);
  assert.deepEqual([store.get("WhatsAppTemplate/s1_9001").status, store.get("WhatsAppTemplate/s1_9001").rejected_reason], ["REJECTED", "INVALID_FORMAT"]);
  const fresh = store.get("WhatsAppTemplate/s1_9003");
  assert.deepEqual([fresh.status, fresh.name, fresh.language, fresh.needs_sync, fresh.sub_account_id], ["APPROVED", "new_one", "hi", true, "s1"]);
});

// ---- sending ------------------------------------------------------------------------------------

test("routing: Twilio sub-accounts are left to Twilio; Meta ones send free-form only inside the 24-hour window", async () => {
  seed();
  store.set("WhatsAppConnection/s1", { ...store.get("WhatsAppConnection/s1"), provider: "twilio" });
  assert.equal(await send.routeWhatsApp("s1", { to: `whatsapp:+${WA}`, message: "hi" }), null);
  assert.equal(await send.routeWhatsApp("s3", { to: `whatsapp:+${WA}`, message: "hi" }), null, "no connection doc: Twilio");
  assert.equal(calls.length, 0);

  seed();
  await assert.rejects(send.routeWhatsApp("s1", { to: `whatsapp:+${WA}`, message: "hi" }), (e) => e.code === "failed-precondition" && /hasn't messaged this WhatsApp number yet.*template/.test(e.message));
  store.set(`WhatsAppThread/s1_${WA}`, { sub_account_id: "s1", wa_id: WA, contact_id: "c1", last_inbound_ms: Date.now() - 25 * 3600e3 });
  await assert.rejects(send.routeWhatsApp("s1", { to: `whatsapp:+${WA}`, message: "hi" }), /within 24 hours/);
  assert.equal(sentMessages().length, 0, "nothing reached Meta");

  store.set(`WhatsAppThread/s1_${WA}`, { sub_account_id: "s1", wa_id: WA, contact_id: "c1", last_inbound_ms: Date.now() - 3600e3 });
  route("POST", new RegExp(`/${PNID}/messages$`), (c) => {
    assert.equal(c.headers.Authorization, `Bearer ${TOKEN}`);
    assert.match(c.url.searchParams.get("appsecret_proof"), /^[a-f0-9]{64}$/);
    return { body: { messages: [{ id: `wamid.${calls.length}` }], contacts: [{ wa_id: WA }] } };
  });
  const r = await send.routeWhatsApp("s1", { to: "whatsapp:+91 98765 43210", message: "Hi there", mediaUrls: ["https://firebasestorage.googleapis.com/v0/b/x/o/accounts%2Fs1%2Fconversations%2Fc1%2Fquote.pdf?alt=media&token=1"] });
  assert.equal(r.isWhatsApp, true);
  assert.equal(r.provider, "meta");
  assert.equal(r.formattedTo, `whatsapp:+${WA}`);
  assert.match(r.sid, /^wamid\./);
  const msgs = sentMessages();
  assert.equal(msgs.length, 1, "one document with the text as caption");
  assert.deepEqual(msgs[0].document, { link: msgs[0].document.link, caption: "Hi there", filename: "quote.pdf" });
  assert.equal(msgs[0].to, WA);
  assert.equal(billed.out[0].account, "customer");
  assert.equal(billed.checks, 1);

  // a number written differently on the contact still finds the window through the contact
  store.delete(`WhatsAppThread/s1_${WA}`);
  store.set("WhatsAppThread/s1_x", { sub_account_id: "s1", wa_id: "x", contact_id: "c1", last_inbound_ms: Date.now() - 60e3 });
  assert.ok(await send.routeWhatsApp("s1", { to: "whatsapp:+919876543210", message: "again", contactId: "c1" }));
});

test("deliverSms (every existing WhatsApp send path) follows the provider choice", async () => {
  seed();
  store.set(`WhatsAppThread/s1_${WA}`, { sub_account_id: "s1", wa_id: WA, contact_id: "c1", last_inbound_ms: Date.now() - 60e3 });
  route("POST", new RegExp(`/${PNID}/messages$`), { body: { messages: [{ id: "wamid.DS" }] } });
  const { deliverSms } = require("../src/twilioMessaging");
  const res = await deliverSms("s1", { to: `whatsapp:+${WA}`, message: "From the inbox", contactId: "c1" });
  assert.deepEqual([res.sid, res.isWhatsApp, res.provider], ["wamid.DS", true, "meta"]);
  assert.equal(sentMessages()[0].text.body, "From the inbox");
  // an SMS is never routed to Meta
  await assert.rejects(deliverSms("s1", { to: "+919876543210", message: "sms" }), /Twilio is not configured/);
  assert.equal(sentMessages().length, 1);
});

test("Meta errors map to plain messages; an expired token marks the connection for reconnecting", async () => {
  seed();
  store.set(`WhatsAppThread/s1_${WA}`, { sub_account_id: "s1", wa_id: WA, last_inbound_ms: Date.now() - 60e3 });
  route("POST", new RegExp(`/${PNID}/messages$`), { status: 400, body: { error: { message: "Error validating access token", code: 190 } } });
  await assert.rejects(send.routeWhatsApp("s1", { to: `whatsapp:+${WA}`, message: "x" }), /expired or was revoked/);
  assert.equal(store.get("WhatsAppConnection/s1").status, "needs_reconnect");
  await assert.rejects(send.routeWhatsApp("s1", { to: `whatsapp:+${WA}`, message: "x" }), /reconnect it in Settings/);

  seed();
  store.set(`WhatsAppThread/s1_${WA}`, { sub_account_id: "s1", wa_id: WA, last_inbound_ms: Date.now() - 60e3 });
  route("POST", new RegExp(`/${PNID}/messages$`), { status: 400, body: { error: { message: "Rate limit hit", code: 130429 } } });
  const err = await send.routeWhatsApp("s1", { to: `whatsapp:+${WA}`, message: "x" }).catch((e) => e);
  assert.equal(err.code, "resource-exhausted");
  assert.equal(err.details.status, 429, "the workflow runner retries it");
  assert.equal(err.retryable, true);
});

test("template send: components, Activity in the WhatsApp channel with the rendered text, DND and approval checks", async () => {
  seed();
  putTemplate(TPL_ORDER);
  putTemplate({ ...TPL_ORDER, id: "9100", name: "pending_one", status: "PENDING" });
  route("POST", new RegExp(`/${PNID}/messages$`), { body: { messages: [{ id: "wamid.T1" }] } });
  const contact = { id: "c1", ...store.get("Contact/c1") };
  const params = { "header.1": "#42", "body.1": "Asha", "body.2": "#42", "body.3": "Monday", "button.0": "42" };
  const res = await send.sendTemplateMessage({ accountId: "s1", contact, templateId: "9001", params, activity: { sender_id: "staff1" } });
  const body = sentMessages()[0];
  assert.equal(body.type, "template");
  assert.deepEqual(body.template.language, { code: "en_US" });
  assert.equal(body.template.name, "order_update");
  assert.equal(body.template.components.length, 3);
  const a = store.get(`Activity/${res.activityId}`);
  assert.deepEqual([a.type, a.direction, a.status, a.provider, a.provider_sid, a.sender_id], ["whatsapp", "outbound", "sent", "meta", "wamid.T1", "staff1"]);
  assert.match(a.description, /Hi Asha, your order #42 ships on Monday\./);
  assert.equal(a.whatsapp_template.name, "order_update");
  assert.doesNotMatch(a.title, /Received|Inbound/);
  const link = store.get(`WhatsAppThread/s1_${WA}`);
  assert.deepEqual([link.contact_id, link.last_inbound_ms], ["c1", undefined], "a reply lands on this contact; the window stays closed");

  await assert.rejects(send.sendTemplateMessage({ accountId: "s1", contact, templateId: "9100", params }), /hasn't approved/);
  await assert.rejects(send.sendTemplateMessage({ accountId: "s1", contact, templateId: "9001", params: { ...params, "body.3": "" } }), (e) => e.code === "invalid-argument" && /Body \{\{3\}\}/.test(e.message));
  await assert.rejects(send.sendTemplateMessage({ accountId: "s2", contact, templateId: "9001", params }), /Contact not found/, "another sub-account's contact");
  await assert.rejects(send.sendTemplateMessage({ accountId: "s1", contact: { ...contact, dnd_settings: { all: true } }, templateId: "9001", params }), /Do Not Disturb/);
  assert.equal(sentMessages().length, 1);
});

// ---- the callable: permissions, connect, templates ----------------------------------------------

test("permissions: admins connect and manage templates, people who may send messages send templates, nobody sees a token", async () => {
  seed();
  putTemplate(TPL_ORDER);
  const status = await call("staff1", { op: "status", accountId: "s1" });
  assert.equal(status.provider, "meta");
  assert.equal(status.canManage, false);
  assert.equal(status.connection.phone_number_id, PNID);
  assert.equal(status.embeddedSignup.config_id, "777888999");
  assert.ok(!JSON.stringify(status).includes(TOKEN) && !JSON.stringify(status).includes("token_enc"));
  assert.equal((await call("admin1", { op: "status", accountId: "s1" })).canManage, true);

  for (const op of ["set_provider", "connect_manual", "connect_embedded", "disconnect", "sync_templates", "create_template", "delete_template", "refresh"]) {
    await assert.rejects(call("staff1", { op, accountId: "s1", provider: "twilio" }), /sub-account admin/, op);
  }
  await assert.rejects(call("outsider", { op: "status", accountId: "s1" }), /access/);
  await assert.rejects(call("admin1", { op: "app_status" }), /platform admin|permission/i);

  route("POST", new RegExp(`/${PNID}/messages$`), { body: { messages: [{ id: "wamid.CALL" }] } });
  const data = { op: "send_template", accountId: "s1", contactId: "c1", templateId: "9001", values: { "header.1": "#7", "body.1": "{{contact.first_name}}", "body.2": "#7", "body.3": "today", "button.0": "7" } };
  await assert.rejects(call("nosend", data), /permission/);
  await assert.rejects(call("viewer", data), /permission/);
  const ok = await call("staff1", data);
  assert.equal(ok.wamid, "wamid.CALL");
  assert.match(ok.preview, /Hi Asha,/, "merge tags filled in for the contact");
  assert.equal(sentMessages()[0].template.components[1].parameters[0].text, "Asha");
  assert.equal(store.get(`Activity/${ok.activityId}`).sender_email, "staff@x.com");
  await assert.rejects(call("staff1", { ...data, contactId: "nope" }), /Contact not found/);

  const list = await call("staff1", { op: "templates", accountId: "s1" });
  assert.equal(list.templates[0].name, "order_update");
  assert.equal(list.templates[0].sendable, true);
  assert.equal(list.templates[0].variables.length, 5);
});

test("provider switch: back to Twilio any time; Meta only with a connected number", async () => {
  seed();
  assert.deepEqual(await call("admin1", { op: "set_provider", accountId: "s1", provider: "twilio" }), { provider: "twilio" });
  assert.equal((await wstore.resolveProvider("s1")).provider, "twilio");
  assert.equal(store.get("WhatsAppConnection/s1").phone_number_id, PNID, "the connection is kept");
  await call("admin1", { op: "set_provider", accountId: "s1", provider: "meta" });
  assert.equal((await wstore.resolveProvider("s1")).provider, "meta");
  store.delete("WhatsAppConnection/s1");
  await assert.rejects(call("admin1", { op: "set_provider", accountId: "s1", provider: "meta" }), /Connect a WhatsApp Business number first/);
});

test("Embedded Signup: code -> business token (encrypted), number checked, webhooks + registration, templates synced", async () => {
  seed();
  store.delete("WhatsAppConnection/s1");
  route("GET", /\/oauth\/access_token$/, (c) => {
    assert.equal(c.url.searchParams.get("code"), "ES_CODE");
    assert.equal(c.url.searchParams.get("client_secret"), SECRET);
    return { body: { access_token: "BIZ_TOKEN" } };
  });
  route("GET", /\/debug_token$/, { body: { data: { app_id: "123456789", is_valid: true, scopes: ["whatsapp_business_messaging", "whatsapp_business_management"], granular_scopes: [{ scope: "whatsapp_business_management", target_ids: [WABA] }] } } });
  route("GET", new RegExp(`/${WABA}/phone_numbers$`), { body: { data: [{ id: PNID, display_phone_number: "+91 22 4000 0000", verified_name: "Acme", quality_rating: "GREEN" }] } });
  route("POST", new RegExp(`/${WABA}/subscribed_apps$`), { body: { success: true } });
  route("POST", new RegExp(`/${PNID}/register$`), (c) => { assert.deepEqual(c.body, { messaging_product: "whatsapp", pin: "123456" }); return { body: { success: true } }; });
  route("GET", new RegExp(`/${WABA}/message_templates$`), { body: { data: [TPL_ORDER, TPL_NAMED] } });
  const out = await call("admin1", { op: "connect_embedded", accountId: "s1", code: "ES_CODE", waba_id: WABA, phone_number_id: PNID, pin: "123456" });
  assert.deepEqual(out.warnings, []);
  assert.equal(out.templates, 2);
  assert.equal(out.connection.verified_name, "Acme");
  const conn = store.get("WhatsAppConnection/s1");
  assert.deepEqual([conn.provider, conn.app_mode, conn.connected_via, conn.registered, conn.webhook_subscribed, conn.status], ["meta", "platform", "embedded_signup", true, true, "connected"]);
  assert.notEqual(conn.token_enc, "BIZ_TOKEN");
  assert.equal(decryptToken(conn.token_enc, process.env.MAILBOX_TOKEN_ENCRYPTION_KEY), "BIZ_TOKEN");
  assert.equal(store.get("WhatsAppTemplate/s1_9002").parameter_format, "NAMED");
  assert.ok(!JSON.stringify(out).includes("BIZ_TOKEN"));

  // the same number can't be connected to a second sub-account
  store.set("Users/admin3", { role: "sub_account_admin", agency_id: "ag1", assigned_subaccounts: ["s3"], status: "active" });
  store.set("SubAccount/s3", { agency_id: "ag1" });
  await assert.rejects(call("admin3", { op: "connect_embedded", accountId: "s3", code: "ES_CODE", waba_id: WABA, phone_number_id: PNID }), /already connected to another sub-account/);
  // a WABA that wasn't shared is refused
  await assert.rejects(call("admin1", { op: "connect_embedded", accountId: "s1", code: "ES_CODE", waba_id: "2020000000999" }), /wasn't shared/);
});

test("manual connection: permanent token checked; a token from the customer's own app needs that app's secret", async () => {
  seed();
  store.delete("WhatsAppConnection/s1");
  route("GET", /\/debug_token$/, { body: { data: { app_id: "555000555", is_valid: true, expires_at: 0, scopes: ["whatsapp_business_messaging", "whatsapp_business_management"], granular_scopes: [{ scope: "whatsapp_business_messaging", target_ids: [WABA] }] } } });
  route("GET", new RegExp(`/${WABA}/phone_numbers$`), (c) => {
    assert.equal(c.url.searchParams.get("appsecret_proof"), crypto.createHmac("sha256", OWN_SECRET).update(TOKEN).digest("hex"), "proof with the token's own app secret");
    return { body: { data: [{ id: PNID, display_phone_number: "+91 22 4000 0000", verified_name: "Acme" }] } };
  });
  route("POST", new RegExp(`/${WABA}/subscribed_apps$`), { body: { success: true } });
  route("GET", new RegExp(`/${WABA}/message_templates$`), { body: { data: [] } });
  const base = { op: "connect_manual", accountId: "s1", phone_number_id: PNID, access_token: TOKEN };
  await assert.rejects(call("admin1", { ...base, phone_number_id: "+919876543210" }), /phone number ID/);
  await assert.rejects(call("admin1", { ...base, access_token: "short" }), /permanent access token/);
  await assert.rejects(call("admin1", base), /own Meta app \(ID 555000555\)/);
  route("GET", /\/oauth\/access_token$/, (c) => (c.url.searchParams.get("client_secret") === OWN_SECRET ? { body: { access_token: "app|token" } } : { status: 400, body: { error: { message: "bad", code: 1 } } }));
  await assert.rejects(call("admin1", { ...base, app_secret: "wrongwrongwrongwrong" }), /didn't accept that App Secret/);
  const out = await call("admin1", { ...base, app_secret: OWN_SECRET });
  assert.equal(out.webhook.verify_token, VERIFY, "own app: instructions to point its webhook here");
  assert.match(out.webhook.url, /whatsappWebhook$/);
  const conn = store.get("WhatsAppConnection/s1");
  assert.deepEqual([conn.app_mode, conn.app_id, conn.connected_via, conn.waba_id], ["own", "555000555", "manual", WABA]);
  assert.equal(decryptToken(conn.app_secret_enc, process.env.MAILBOX_TOKEN_ENCRYPTION_KEY), OWN_SECRET);

  seed();
  store.delete("WhatsAppConnection/s1");
  route("GET", /\/debug_token$/, { body: { data: { app_id: "123456789", is_valid: true, expires_at: Math.floor(Date.now() / 1000) + 3600, scopes: ["whatsapp_business_messaging", "whatsapp_business_management"] } } });
  await assert.rejects(call("admin1", { op: "connect_manual", accountId: "s1", phone_number_id: PNID, waba_id: WABA, access_token: TOKEN }), /temporary token/);
  route("GET", /\/debug_token$/, { body: { data: { app_id: "123456789", is_valid: true, scopes: ["whatsapp_business_management"] } } });
  await assert.rejects(call("admin1", { op: "connect_manual", accountId: "s1", phone_number_id: PNID, waba_id: WABA, access_token: TOKEN }), /whatsapp_business_messaging permission/);
});

test("create / delete templates; disconnect returns the sub-account to Twilio and forgets the token", async () => {
  seed();
  route("POST", new RegExp(`/${WABA}/message_templates$`), (c) => {
    assert.equal(c.body.name, "diwali_offer");
    assert.equal(c.body.category, "MARKETING");
    return { body: { id: "9500", status: "PENDING", category: "MARKETING" } };
  });
  await assert.rejects(call("admin1", { op: "create_template", accountId: "s1", draft: { name: "x", language: "en", category: "MARKETING", body: "{{1}} hi" } }), /starts or ends/);
  const out = await call("admin1", { op: "create_template", accountId: "s1", draft: { name: "Diwali offer", language: "hi", category: "marketing", body: "Namaste {{1}}, 20% off today.", body_examples: ["Asha"] } });
  assert.equal(out.template.status, "PENDING");
  assert.equal(out.template.sendable, false);
  assert.equal(store.get("WhatsAppTemplate/s1_9500").name, "diwali_offer");
  route("DELETE", new RegExp(`/${WABA}/message_templates$`), (c) => { assert.equal(c.url.searchParams.get("hsm_id"), "9500"); return { body: { success: true } }; });
  await call("admin1", { op: "delete_template", accountId: "s1", templateId: "9500" });
  assert.equal(store.has("WhatsAppTemplate/s1_9500"), false);

  putTemplate(TPL_ORDER);
  route("DELETE", new RegExp(`/${WABA}/subscribed_apps$`), { body: { success: true } });
  await call("admin1", { op: "disconnect", accountId: "s1" });
  const conn = store.get("WhatsAppConnection/s1");
  assert.equal(conn.provider, "twilio");
  assert.equal(conn.token_enc, undefined);
  assert.equal(store.has("WhatsAppTemplate/s1_9001"), false);
  assert.equal(await send.routeWhatsApp("s1", { to: `whatsapp:+${WA}`, message: "x" }), null);
});

// ---- bulk + workflow ----------------------------------------------------------------------------

test("bulk WhatsApp on Meta needs an approved template with every variable; each contact gets it filled in", async () => {
  seed();
  putTemplate(TPL_ORDER);
  await assert.rejects(send.bulkTemplateContent("s1", { message: "free text" }), /Pick an approved WhatsApp template/);
  await assert.rejects(send.bulkTemplateContent("s1", { wa_template: { template_id: "9001", values: { "body.1": "x" } } }), /Fill in/);
  const values = { "header.1": "#1", "body.1": "{{contact.first_name}}", "body.2": "#1", "body.3": "Friday", "button.0": "1" };
  const content = await send.bulkTemplateContent("s1", { wa_template: { template_id: "9001", values } });
  assert.equal(content.wa_template.name, "order_update");
  assert.match(content.message, /Hi \{\{contact\.first_name\}\}/);
  assert.equal(await send.bulkTemplateContent("s3", { message: "x" }), null, "Twilio sub-accounts keep free text");

  route("POST", new RegExp(`/${PNID}/messages$`), { body: { messages: [{ id: "wamid.BULK" }] } });
  const action = { id: "b9", sub_account_id: "s1", channel: "whatsapp", created_by_uid: "admin1", content };
  const r = await send.sendBulkTemplate({ action, contact: { id: "c1", ...store.get("Contact/c1") }, recipientId: "r9", creator: { email: "a@x.com", display_name: "Ada" } });
  assert.deepEqual(r, { ok: true, messageId: "wamid.BULK" });
  assert.equal(sentMessages()[0].template.components[1].parameters[0].text, "Asha");
  const act = docs("Activity").find((a) => a.provider_sid === "wamid.BULK");
  assert.deepEqual([act.bulk_action_id, act.bulk_recipient_id, act.automated], ["b9", "r9", true]);
});

test("workflow step 'Send WhatsApp template': merge tags, DND, provider and preview", async () => {
  seed();
  putTemplate(TPL_ORDER);
  route("POST", new RegExp(`/${PNID}/messages$`), { body: { messages: [{ id: "wamid.WF" }] } });
  const H = {
    isDnd: (c, ch) => Boolean(c?.dnd_settings?.all || c?.dnd_settings?.[ch]),
    failStep: (m) => { const e = new Error(m); e.isStepFailure = true; throw e; },
    renderFor: async (run, raw) => String(raw).replace(/\{\{\s*first_name\s*\}\}/g, run.contact.first_name),
    providerError: (e) => e,
  };
  const cfg = { template_id: "9001", template_name: "order_update", values: { "header.1": "#5", "body.1": "{{first_name}}", "body.2": "#5", "body.3": "soon", "button.0": "5" } };
  const run = { automation: { id: "wf1", name: "Follow up", sub_account_id: "s1", owner_uid: "admin1" }, contact: { id: "c1", ...store.get("Contact/c1") }, runId: "run1" };
  const pv = await waAction.previewWhatsAppTemplate(cfg, run, H);
  assert.equal(pv.outcome, "would_run");
  assert.match(pv.detail, /Hi Asha, your order #5/);
  assert.equal(sentMessages().length, 0, "a preview sends nothing");
  const msg = await waAction.runWhatsAppTemplate(cfg, run, H);
  assert.match(msg, /sent to \+919876543210/);
  const act = docs("Activity").find((a) => a.provider_sid === "wamid.WF");
  assert.deepEqual([act.automation_id, act.automated, act.automation_run_id], ["wf1", true, "run1"]);
  await assert.rejects(waAction.runWhatsAppTemplate(cfg, { ...run, contact: { ...run.contact, dnd_settings: { whatsapp: true } } }, H), /Do Not Disturb/);
  await assert.rejects(waAction.runWhatsAppTemplate({ ...cfg, values: { ...cfg.values, "body.3": "" } }, run, H), (e) => e.isStepFailure && /Body \{\{3\}\}/.test(e.message));
  store.set("WhatsAppConnection/s1", { ...store.get("WhatsAppConnection/s1"), provider: "twilio" });
  await assert.rejects(waAction.runWhatsAppTemplate(cfg, run, H), /need the WhatsApp Business Platform/);
  assert.equal((await waAction.previewWhatsAppTemplate(cfg, run, H)).outcome, "would_fail");
});
