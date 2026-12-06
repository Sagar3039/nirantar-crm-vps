/**
 * WhatsApp Cloud API, Facebook Messenger / Instagram DMs and the shared Meta webhook on a real PostgreSQL, with a fake
 * Graph API (never Meta itself): app config (secret sealed), webhook verification + X-Hub-Signature-256 on the raw
 * body, Facebook Login connect flow (Page tokens sealed into lead_ads_pages), inbound messages -> contacts +
 * activities (outbox message.created), dedupe, lead ads through the same webhook, replies within / outside Meta's
 * 24-hour rule, WhatsApp manual connect, inbound / STOP / statuses, free-form sends routed through Meta, templates,
 * metering, the workflow steps send_whatsapp_template and send_channel_message.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { whatsappTemplateAction, channelMessageAction } from "../src/meta/index.js";
import { insertAccount, newAccountDoc, agencyKey } from "../src/billing/accounts.js";

const KEY = "11".repeat(32);
const APP_SECRET = "abcdef0123456789abcdef0123456789";
const VERIFY = "verify-token-123";
const API = "https://api.example.test/api";
const APP = "https://app.example.test";

/* ---- fake Graph API ------------------------------------------------------------------------------------------------ */

const calls = [];
const routes = [];
const on = (method, re, fn) => routes.push({ method, re, fn });
function graphFetch(url, init = {}) {
  const u = new URL(url);
  const method = init.method || "GET";
  const body = init.body ? JSON.parse(init.body) : null;
  calls.push({ method, path: u.pathname.replace(/^\/v\d+\.\d+\//, ""), query: Object.fromEntries(u.searchParams), body, auth: init.headers?.Authorization || null });
  const r = routes.find((x) => x.method === method && x.re.test(u.pathname));
  const out = r ? r.fn({ u, body }) : { status: 404, json: { error: { message: "no route", code: 100 } } };
  const status = out.status || 200;
  return Promise.resolve({ ok: status < 300, status, text: async () => JSON.stringify(out.json ?? out) });
}
const callsTo = (re) => calls.filter((c) => re.test(c.path));

on("GET", /oauth\/access_token$/, ({ u }) => (u.searchParams.get("code") ? { access_token: "SHORT" } : u.searchParams.get("fb_exchange_token") ? { access_token: "LONGUSER" } : { access_token: "APPTOKEN" }));
on("GET", /me\/permissions$/, () => ({ data: [{ permission: "pages_messaging", status: "granted" }, { permission: "instagram_manage_messages", status: "granted" }] }));
on("GET", /me\/accounts$/, () => ({ data: [{ id: "PAGE1", name: "Shop Page", access_token: "PAGETOKEN1", tasks: ["MANAGE", "MESSAGING"], instagram_business_account: { id: "IG1", username: "shop_ig" } }] }));
on("POST", /PAGE1\/subscribed_apps$/, () => ({ success: true }));
on("GET", /\/(PSID1|IGSID1)$/, () => ({ first_name: "Asha", last_name: "Rao", name: "Asha Rao", username: "asha" }));
on("POST", /me\/messages$/, () => ({ message_id: `m_${calls.length}` }));
on("GET", /debug_token$/, () => ({ data: { app_id: "1234567", is_valid: true, expires_at: 0, scopes: ["whatsapp_business_messaging", "whatsapp_business_management"], granular_scopes: [{ scope: "whatsapp_business_messaging", target_ids: ["9990001"] }] } }));
on("GET", /9990001\/phone_numbers$/, () => ({ data: [{ id: "5550001", display_phone_number: "+1 555 000 1111", verified_name: "Shop", quality_rating: "GREEN" }] }));
on("POST", /9990001\/subscribed_apps$/, () => ({ success: true }));
on("GET", /9990001\/message_templates$/, () => ({ data: [{ id: "T1", name: "order_update", language: "en", status: "APPROVED", category: "UTILITY", components: [{ type: "BODY", text: "Hi {{1}}, your order is ready." }] }] }));
// inbound WhatsApp media: Graph media info, then the file from Meta's CDN (metaMediaFetch)
const MEDIA_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 3)]);
let cdnUp = true;
on("GET", /\/MEDIA_IMG$/, () => ({ id: "MEDIA_IMG", url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=MEDIA_IMG", mime_type: "image/jpeg", file_size: MEDIA_BYTES.length }));
const mediaCalls = [];
const mediaFetch = async (url, init = {}) => {
  mediaCalls.push({ url, auth: init.headers?.Authorization || null });
  if (!cdnUp) return { ok: false, status: 503, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
  return { ok: true, status: 200, headers: { get: (h) => (h === "content-length" ? String(MEDIA_BYTES.length) : "image/jpeg") }, arrayBuffer: async () => MEDIA_BYTES };
};
let waSent = 0;
on("POST", /5550001\/messages$/, () => ({ messages: [{ id: `wamid.OUT${++waSent}` }], contacts: [{ wa_id: "919876543210" }] }));

/* ---- app -------------------------------------------------------------------------------------------------------- */

let now = Date.now();
const filesDir = mkdtempSync(path.join(tmpdir(), "nf-meta-files-"));
const config = {
  files: { dir: filesDir, secureCookie: false, publicApiUrl: API, secret: "files-secret" }, metaMediaFetch: mediaFetch,
  logger: false, streamSecret: "stream-secret", corsOrigins: [APP], publicBaseUrl: APP, publicApiUrl: API, emailTransport: null, credentialsKey: KEY,
  metaFetch: graphFetch, metaSleep: async () => {},
  metaEnv: { APP_ORIGIN: APP },
  leadAds: { enabled: true, appSecret: APP_SECRET, verifyToken: VERIFY, graphVersion: "v21.0", credentialsKey: KEY },
  leadAdsGraph: {
    getLead: async (id) => ({ id, created_time: "2026-11-29T10:00:00+0000", form_id: "F1", field_data: [{ name: "email", values: ["lead@example.test"] }, { name: "full_name", values: ["Lead Person"] }] }),
    getForm: async () => ({ id: "F1", name: "Spring form", questions: [] }),
  },
};
let db;
let app;
before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  await db.pool.query("INSERT INTO contacts (id, sub_account_id, agency_id, first_name, last_name, phone) VALUES ('known', 'S1', 'A1', 'Kiran', 'Shah', '+91 98765 43210')");
  const acc = newAccountDoc(agencyKey("A1"), { agencyId: "A1" });
  await insertAccount(db.pool, { ...acc, status: "active", plan_id: "unlimited", current_period_end: Date.now() + 20 * 86400000 });
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => { await app?.close(); await db?.stop(); rmSync(filesDir, { recursive: true, force: true }); });

const call = (name, uid, payload, headers = {}) => app.inject({ method: "POST", url: `/v1/callables/${name}`, headers: { ...auth(uid), origin: APP, ...headers }, payload });
const sign = (raw, secret = APP_SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
const hook = (path, obj, { signature } = {}) => {
  const raw = JSON.stringify(obj);
  return app.inject({ method: "POST", url: path, headers: { "content-type": "application/json", "x-hub-signature-256": signature ?? sign(raw) }, payload: raw });
};
const one = async (sql, p = []) => (await db.pool.query(sql, p)).rows[0];

/* ---- Meta app config ------------------------------------------------------------------------------------------- */

test("platform admin saves the Meta app; the secret is sealed, never returned; others are refused", async () => {
  assert.equal((await call("metaSaveAppConfig", "staff", { app_id: "1234567", app_secret: APP_SECRET, verify_token: VERIFY })).statusCode, 403);
  const r = await call("metaSaveAppConfig", "platform", { app_id: "1234567", app_secret: APP_SECRET, verify_token: VERIFY, graph_version: "v21.0" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().configured, true);
  assert.equal(r.json().has_secret, true);
  assert.ok(!r.body.includes(APP_SECRET));
  assert.equal(r.json().webhook_url, `${API}/hooks/meta`);
  assert.equal(r.json().oauth_redirect_uri, `${API}/hooks/meta/oauth`);
  const row = await one("SELECT doc FROM app_platform_secrets WHERE id = 'meta'");
  assert.match(row.doc.app_secret, /^sealed:v1\./);
  assert.ok(!JSON.stringify(row.doc).includes(APP_SECRET));
  assert.equal((await call("metaAppStatus", "platform", {})).json().verify_token, VERIFY);
});

test("webhook: GET challenge only with the verify token; POST needs a valid X-Hub-Signature-256 of the raw body", async () => {
  const ok = await app.inject({ method: "GET", url: `/hooks/meta?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=4242` });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body, "4242");
  assert.equal((await app.inject({ method: "GET", url: "/hooks/meta?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1" })).statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: `/hooks/whatsapp?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=7` })).body, "7");
  const body = { object: "page", entry: [] };
  assert.equal((await hook("/hooks/meta", body, { signature: "sha256=" + "0".repeat(64) })).statusCode, 403);
  assert.equal((await hook("/hooks/meta", body, { signature: sign(JSON.stringify(body), "other-secret-000000000000000000") })).statusCode, 403);
  const raw = JSON.stringify(body);
  const reordered = await app.inject({ method: "POST", url: "/hooks/meta", headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw) }, payload: `${raw} ` });
  assert.equal(reordered.statusCode, 403); // the signature covers the exact bytes
  assert.equal((await hook("/hooks/meta", body)).statusCode, 200);
  assert.equal((await hook("/hooks/whatsapp", { object: "whatsapp_business_account", entry: [] }, { signature: "sha256=" + "1".repeat(64) })).statusCode, 403);
});

/* ---- Facebook Login connect flow ------------------------------------------------------------------------------ */

test("connect a Facebook Page (+ Instagram): signed state, Page token sealed in lead_ads_pages, admin only", async () => {
  assert.equal((await call("metaConnectUrl", "staff", { accountId: "S1" })).statusCode, 403);
  const u = await call("metaConnectUrl", "subAdmin", { accountId: "S1" });
  assert.equal(u.statusCode, 200, u.body);
  const loginUrl = new URL(u.json().url);
  assert.equal(loginUrl.searchParams.get("redirect_uri"), `${API}/hooks/meta/oauth`);
  const state = loginUrl.searchParams.get("state");
  const bad = await app.inject({ method: "GET", url: `/hooks/meta/oauth?code=abc&state=${encodeURIComponent(state.replace(/.$/, "x"))}` });
  assert.equal(bad.statusCode, 400);
  const cb = await app.inject({ method: "GET", url: `/hooks/meta/oauth?code=abc&state=${encodeURIComponent(state)}` });
  assert.equal(cb.statusCode, 302, cb.body);
  const back = new URL(cb.headers.location);
  assert.equal(back.origin, APP);
  const nonce = back.searchParams.get("meta");
  assert.ok(nonce);
  const pending = await one("SELECT doc FROM app_meta_pending WHERE id = $1", [nonce]);
  assert.match(pending.doc.pages, /^sealed:v1\./); // Page tokens of the offer are sealed too
  assert.ok(!JSON.stringify(pending.doc).includes("PAGETOKEN1"));
  const pages = await call("metaPendingPages", "subAdmin", { accountId: "S1", nonce });
  assert.equal(pages.statusCode, 200, pages.body);
  assert.deepEqual(pages.json().pages.map((p) => [p.id, p.ig_username, p.can_message]), [["PAGE1", "shop_ig", true]]);
  assert.ok(!pages.body.includes("PAGETOKEN1"));
  const done = await call("metaConnectPages", "subAdmin", { accountId: "S1", nonce, pageIds: ["PAGE1"] });
  assert.equal(done.statusCode, 200, done.body);
  assert.equal(done.json().connected.length, 1);
  const page = await one("SELECT * FROM lead_ads_pages WHERE page_id = 'PAGE1'");
  assert.equal(page.sub_account_id, "S1");
  assert.equal(page.page_token ?? null, null); // no clear-text column (310_lead_ads_token_sealed.sql)
  assert.match(page.page_token_enc, /^v1\./);
  assert.equal(page.data.ig_account_id, "IG1");
  assert.equal(callsTo(/PAGE1\/subscribed_apps/).length, 1);
  const list = await call("metaConnections", "staff", { accountId: "S1" });
  assert.equal(list.json().connections[0].page_name, "Shop Page");
  assert.equal(list.json().canManage, false);
  assert.ok(!list.body.includes("PAGETOKEN1"));
});

/* ---- Messenger / Instagram inbound ------------------------------------------------------------------------------ */

const fbMessage = (mid, text, { sender = "PSID1", time = now } = {}) => ({ object: "page", entry: [{ id: "PAGE1", time, messaging: [{ sender: { id: sender }, recipient: { id: "PAGE1" }, timestamp: time, message: { mid, text } }] }] });

test("inbound Messenger + Instagram messages -> contact + activity (outbox message.created), duplicates once", async () => {
  const r = await hook("/hooks/meta", fbMessage("mid.1", "Hi, do you deliver?"));
  assert.equal(r.statusCode, 200);
  assert.equal(r.body, "EVENT_RECEIVED");
  const contact = await one("SELECT * FROM contacts WHERE sub_account_id = 'S1' AND extra @> '{\"facebook_psid\": \"PSID1\"}'");
  assert.ok(contact);
  assert.equal(contact.first_name, "Asha");
  assert.equal(contact.extra.facebook_page_id, "PAGE1");
  assert.equal(contact.extra.facebook_page_name, "Shop Page");
  const acts = (await db.pool.query("SELECT * FROM activities WHERE contact_id = $1", [contact.id])).rows;
  assert.equal(acts.length, 1);
  assert.equal(acts[0].type, "facebook");
  assert.equal(acts[0].direction, "inbound");
  assert.equal(acts[0].body, "Hi, do you deliver?");
  const ev = await one("SELECT topic FROM outbox WHERE entity_id = $1", [acts[0].id]);
  assert.equal(ev.topic, "message.created");
  await hook("/hooks/meta", fbMessage("mid.1", "Hi, do you deliver?"));
  assert.equal((await one("SELECT count(*)::int AS n FROM activities WHERE contact_id = $1", [contact.id])).n, 1);
  const thread = await one("SELECT doc FROM app_meta_threads WHERE id = 'fb_PAGE1_PSID1'");
  assert.equal(thread.doc.contact_id, contact.id);

  const ig = await hook("/hooks/meta", { object: "instagram", entry: [{ id: "IG1", time: now, messaging: [{ sender: { id: "IGSID1" }, recipient: { id: "IG1" }, timestamp: now, message: { mid: "ig.1", text: "price?" } }] }] });
  assert.equal(ig.statusCode, 200);
  const igc = await one("SELECT * FROM contacts WHERE sub_account_id = 'S1' AND extra @> '{\"instagram_igsid\": \"IGSID1\"}'");
  assert.ok(igc);
  assert.equal((await one("SELECT type FROM activities WHERE contact_id = $1", [igc.id])).type, "instagram");
  // echoes of our own messages are skipped
  await hook("/hooks/meta", { object: "page", entry: [{ id: "PAGE1", messaging: [{ sender: { id: "PAGE1" }, recipient: { id: "PSID1" }, timestamp: now, message: { mid: "echo1", text: "x", is_echo: true } }] }] });
  assert.equal((await one("SELECT count(*)::int AS n FROM activities WHERE provider_sid IS NULL AND body = 'x'")).n, 0);
});

test("Page leadgen changes on the shared webhook go to lead ads", async () => {
  const r = await hook("/hooks/meta", { object: "page", entry: [{ id: "PAGE1", changes: [{ field: "leadgen", value: { leadgen_id: "LG1", page_id: "PAGE1", form_id: "F1", created_time: 1764400000 } }] }] });
  assert.equal(r.statusCode, 200);
  const lead = await one("SELECT * FROM lead_ads_leads WHERE leadgen_id = 'LG1'");
  assert.equal(lead.sub_account_id, "S1");
  assert.equal(lead.status, "saved");
  assert.ok(await one("SELECT id FROM contacts WHERE sub_account_id = 'S1' AND email = 'lead@example.test'"));
});

test("replies: inside 24 h (RESPONSE), refused for workflows after 24 h, HUMAN_AGENT for a person within 7 days", async () => {
  const c = await one("SELECT id FROM contacts WHERE extra @> '{\"facebook_psid\": \"PSID1\"}'");
  const r = await call("sendChannelMessage", "staff", { accountId: "S1", contactId: c.id, channel: "facebook", text: "Yes we do!" });
  assert.equal(r.statusCode, 200, r.body);
  const sent = callsTo(/me\/messages/).at(-1);
  assert.equal(sent.body.messaging_type, "RESPONSE");
  assert.equal(sent.body.recipient.id, "PSID1");
  assert.equal(sent.auth, "Bearer PAGETOKEN1");
  assert.ok(sent.query.appsecret_proof);
  const out = await one("SELECT * FROM activities WHERE id = $1", [r.json().activityId]);
  assert.equal(out.type, "facebook");
  assert.equal(out.direction, "outbound");
  assert.equal(out.body, "Yes we do!");
  assert.equal((await call("sendChannelMessage", "viewer", { accountId: "S1", contactId: c.id, channel: "facebook", text: "x" })).statusCode, 403);

  // the customer last wrote 3 days ago
  await db.pool.query("UPDATE app_meta_threads SET doc = doc || jsonb_build_object('last_inbound_ms', $1::bigint) WHERE id = 'fb_PAGE1_PSID1'", [Date.now() - 3 * 86400000]);
  const human = await call("sendChannelMessage", "staff", { accountId: "S1", contactId: c.id, channel: "facebook", text: "Following up" });
  assert.equal(human.statusCode, 200, human.body);
  assert.equal(callsTo(/me\/messages/).at(-1).body.tag, "HUMAN_AGENT");
  const contact = (await db.pool.query("SELECT * FROM contacts WHERE id = $1", [c.id])).rows[0];
  const step = channelMessageAction(db.pool, config, {});
  const x = { cfg: { channel: "facebook", text: "Hi {{contact.first_name}}" }, run: { automation: { id: "W1", name: "Flow", sub_account_id: "S1" }, contact: { ...contact.extra, ...contact, id: c.id }, runId: "R1", subAccount: { name: "Shop" } } };
  const plan = await step.prepare(x);
  assert.equal(plan.text, "Hi Asha");
  await assert.rejects(step.send(x, plan), (e) => e.isStepFailure && !e.retryable && /24 hours/.test(e.message));
  await assert.rejects(channelMessageAction(db.pool, config, { AUTOMATED_SENDS: "off" }).prepare(x), /AUTOMATED_SENDS=off/);
  await db.pool.query("UPDATE app_meta_threads SET doc = doc || jsonb_build_object('last_inbound_ms', $1::bigint) WHERE id = 'fb_PAGE1_PSID1'", [Date.now()]);
  const res = await step.send(x, plan);
  const auto = await one("SELECT * FROM activities WHERE id = $1", [res.id]);
  assert.equal(auto.data.automated, true);
  assert.equal(auto.data.automation_id, "W1");
  assert.equal((await step.preview({ ...x, cfg: { channel: "auto", text: "hello" } })).outcome, "would_run");
});

/* ---- WhatsApp Cloud API ----------------------------------------------------------------------------------------- */

const WA_TOKEN = "EAAG" + "x".repeat(60);

test("WhatsApp manual connect: token sealed with CREDENTIALS_KEY, templates synced, provider meta", async () => {
  assert.equal((await call("whatsapp", "staff", { op: "connect_manual", accountId: "S1", phone_number_id: "5550001", waba_id: "9990001", access_token: WA_TOKEN })).statusCode, 403);
  const r = await call("whatsapp", "subAdmin", { op: "connect_manual", accountId: "S1", phone_number_id: "5550001", waba_id: "9990001", access_token: WA_TOKEN });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().templates, 1);
  assert.ok(!r.body.includes(WA_TOKEN));
  const conn = await one("SELECT doc FROM app_whatsapp_connections WHERE id = 'S1'");
  assert.equal(conn.doc.provider, "meta");
  assert.match(conn.doc.token_enc, /^v1\./);
  assert.ok(!JSON.stringify(conn.doc).includes(WA_TOKEN));
  const st = await call("whatsapp", "staff", { op: "status", accountId: "S1" });
  assert.equal(st.json().provider, "meta");
  assert.equal(st.json().connection.phone_number_id, "5550001");
  const t = await call("whatsapp", "staff", { op: "templates", accountId: "S1" });
  assert.equal(t.json().templates[0].name, "order_update");
  assert.equal(t.json().templates[0].sendable, true);
});

const waInbound = (id, text, extra = {}) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "9990001", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550001111", phone_number_id: "5550001" }, contacts: [{ wa_id: "919876543210", profile: { name: "Kiran Shah" } }], messages: [{ from: "919876543210", id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text }, ...extra }] } }] }],
});

test("WhatsApp inbound: matched by phone, activity + window, dedupe; also accepted on /hooks/meta", async () => {
  const r = await hook("/hooks/whatsapp", waInbound("wamid.IN1", "Is my order ready?"));
  assert.equal(r.statusCode, 200, r.body);
  const acts = (await db.pool.query("SELECT * FROM activities WHERE contact_id = 'known' AND type = 'whatsapp'")).rows;
  assert.equal(acts.length, 1);
  assert.equal(acts[0].direction, "inbound");
  assert.equal(acts[0].provider_sid, "wamid.IN1");
  assert.equal(acts[0].data.provider, "meta");
  const contact = await one("SELECT extra FROM contacts WHERE id = 'known'");
  assert.equal(contact.extra.whatsapp_wa_id, "919876543210");
  const thread = await one("SELECT doc FROM app_whatsapp_threads WHERE id = 'S1_919876543210'");
  assert.ok(thread.doc.last_inbound_ms > 0);
  await hook("/hooks/whatsapp", waInbound("wamid.IN1", "Is my order ready?"));
  assert.equal((await one("SELECT count(*)::int AS n FROM activities WHERE provider_sid = 'wamid.IN1'")).n, 1);
  assert.equal((await hook("/hooks/meta", waInbound("wamid.IN2", "Thanks"))).statusCode, 200);
  assert.ok(await one("SELECT id FROM activities WHERE provider_sid = 'wamid.IN2'"));
  const usage = await one("SELECT category, direction, billed, provider_ref FROM usage_events WHERE provider_ref = 'wamid.IN1'");
  assert.equal(usage.category, "whatsapp"); // metered at 0: the customer's own WhatsApp Business account pays Meta
  assert.equal(usage.direction, "inbound");
  assert.equal(usage.billed, false);
});

test("WhatsApp media: stored on the VPS for the sub-account; a failed download keeps the media id and is fetched again later", async () => {
  const pic = { type: "image", image: { id: "MEDIA_IMG", mime_type: "image/jpeg", caption: "the dent" } };
  assert.equal((await hook("/hooks/whatsapp", waInbound("wamid.IMG1", "", pic))).statusCode, 200);
  const row = await one("SELECT id, data FROM activities WHERE provider_sid = 'wamid.IMG1'");
  const [a] = row.data.attachments;
  assert.match(a.path, /^accounts\/S1\/conversations\/inbound\/whatsapp\/known\//);
  assert.equal(a.url, `/api/v1/files/${a.path}`);
  assert.equal(a.content_type, "image/jpeg");
  assert.deepEqual(readFileSync(path.join(filesDir, ...a.path.split("/"))), MEDIA_BYTES);
  assert.equal(mediaCalls.at(-1).auth, `Bearer ${WA_TOKEN}`);
  const file = await app.inject({ method: "GET", url: a.url.replace(/^\/api/, ""), headers: auth("staff") });
  assert.equal(file.statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: a.url.replace(/^\/api/, ""), headers: auth("outsider") })).statusCode, 403);

  cdnUp = false;
  await hook("/hooks/whatsapp", waInbound("wamid.IMG2", "", pic));
  cdnUp = true;
  const failed = await one("SELECT id, data FROM activities WHERE provider_sid = 'wamid.IMG2'");
  assert.equal(failed.data.attachments[0].wa_media_id, "MEDIA_IMG");
  assert.equal(failed.data.attachments[0].url, undefined);
  // opening the conversation fetches it again through the Graph API with the sub-account's own token
  const r = await app.inject({ method: "POST", url: `/v1/accounts/S1/messages/${failed.id}/media/fetch`, headers: auth("staff"), payload: {} });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().stored, 1);
  const again = (await one("SELECT data FROM activities WHERE id = $1", [failed.id])).data.attachments[0];
  assert.match(again.url, /^\/api\/v1\/files\/accounts\/S1\/conversations\/inbound\/whatsapp\//);
  assert.equal(again.wa_media_id, "MEDIA_IMG");
});

test("WhatsApp free-form send from the inbox goes through Meta (24-hour window), statuses move forward only", async () => {
  const r = await app.inject({ method: "POST", url: "/v1/accounts/S1/messages/sms", headers: auth("staff"), payload: { to: "whatsapp:+919876543210", message: "Ready for pickup", contactId: "known" } });
  assert.equal(r.statusCode, 200, r.body);
  const sent = callsTo(/5550001\/messages/).at(-1);
  assert.equal(sent.body.to, "919876543210");
  assert.equal(sent.body.text.body, "Ready for pickup");
  const act = await one("SELECT * FROM activities WHERE id = $1", [r.json().activityId]);
  assert.equal(act.type, "whatsapp");
  assert.equal(act.provider_sid, sent && "wamid.OUT1");
  assert.equal(act.data.provider, "meta");
  assert.equal((await one("SELECT category FROM usage_events WHERE provider_ref = 'wamid.OUT1'")).category, "whatsapp");
  const status = (s, extra = {}) => ({ object: "whatsapp_business_account", entry: [{ id: "9990001", changes: [{ field: "messages", value: { metadata: { phone_number_id: "5550001" }, statuses: [{ id: "wamid.OUT1", status: s, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: "919876543210", ...extra }] } }] }] });
  assert.equal((await hook("/hooks/whatsapp", status("delivered"))).statusCode, 200);
  let a = await one("SELECT status, data FROM activities WHERE provider_sid = 'wamid.OUT1'");
  assert.equal(a.status, "delivered");
  assert.ok(a.data.delivered_at);
  await hook("/hooks/whatsapp", status("sent"));
  a = await one("SELECT status FROM activities WHERE provider_sid = 'wamid.OUT1'");
  assert.equal(a.status, "delivered"); // never backwards
  assert.equal((await one("SELECT count(*)::int AS n FROM activities WHERE provider_sid = 'wamid.OUT1'")).n, 1);

  // window closed: free-form refused with Meta's rule, Twilio is not tried
  await db.pool.query("UPDATE app_whatsapp_threads SET doc = doc || jsonb_build_object('last_inbound_ms', $1::bigint) WHERE id = 'S1_919876543210'", [Date.now() - 2 * 86400000]);
  const closed = await app.inject({ method: "POST", url: "/v1/accounts/S1/messages/sms", headers: auth("staff"), payload: { to: "whatsapp:+919876543210", message: "hello?", contactId: "known" } });
  assert.equal(closed.statusCode, 412, closed.body);
  assert.match(closed.json().error.message, /24 hours/);
});

test("WhatsApp template: inbox send_template + workflow step send_whatsapp_template (any time)", async () => {
  const r = await call("whatsapp", "staff", { op: "send_template", accountId: "S1", contactId: "known", templateId: "T1", values: { "body.1": "{{contact.first_name}}" } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().preview, "Hi Kiran, your order is ready.");
  const act = await one("SELECT * FROM activities WHERE id = $1", [r.json().activityId]);
  assert.equal(act.data.whatsapp_template.name, "order_update");
  const sent = callsTo(/5550001\/messages/).at(-1);
  assert.equal(sent.body.type, "template");
  assert.equal(sent.body.template.components[0].parameters[0].text, "Kiran");

  const contact = (await db.pool.query("SELECT * FROM contacts WHERE id = 'known'")).rows[0];
  const step = whatsappTemplateAction(db.pool, config, {});
  const x = { cfg: { template_id: "T1", template_name: "order_update", values: { "body.1": "{{contact.first_name}}" } }, run: { automation: { id: "W2", name: "Orders", sub_account_id: "S1" }, contact: { ...contact, id: "known" }, runId: "R2", subAccount: { name: "Shop" } } };
  assert.equal((await step.preview(x)).outcome, "would_run");
  const res = await step.send(x, await step.prepare(x));
  assert.match(res.message, /order_update/);
  const auto = await one("SELECT data FROM activities WHERE type = 'whatsapp' AND data @> '{\"automation_id\": \"W2\"}'");
  assert.equal(auto.data.automated, true);
  await assert.rejects(async () => whatsappTemplateAction(db.pool, config, { AUTOMATED_SENDS: "off" }).prepare(x), /AUTOMATED_SENDS=off/);
  await assert.rejects(step.send({ ...x, cfg: { template_id: "NOPE" } }, {}), (e) => e.isStepFailure);
});

test("WhatsApp STOP turns on WhatsApp Do Not Disturb before the message is saved", async () => {
  await db.pool.query("UPDATE app_whatsapp_threads SET doc = doc || jsonb_build_object('last_inbound_ms', $1::bigint) WHERE id = 'S1_919876543210'", [Date.now()]);
  await hook("/hooks/whatsapp", waInbound("wamid.STOP1", "STOP"));
  const c = await one("SELECT dnd_settings FROM contacts WHERE id = 'known'");
  assert.equal(c.dnd_settings.whatsapp, true);
  assert.ok(await one("SELECT 1 FROM messaging_opt_events WHERE contact_id = 'known' AND channel = 'whatsapp' AND keyword = 'stop'"));
  const refused = await call("whatsapp", "staff", { op: "send_template", accountId: "S1", contactId: "known", templateId: "T1", values: { "body.1": "x" } });
  assert.equal(refused.statusCode, 412, refused.body);
});

test("WhatsApp STOP on Meta blocks template sends (inbox + workflow) even with DND turned off by hand; START clears it", async () => {
  const WA_OPTED_OUT = "This contact replied STOP on WhatsApp. WhatsApp messages are blocked until they reply START.";
  const ev = await one("SELECT * FROM messaging_opt_events WHERE contact_id = 'known' AND channel = 'whatsapp' ORDER BY id DESC LIMIT 1");
  assert.equal(ev.keyword, "stop");
  assert.equal(ev.source, "keyword");
  assert.equal(ev.sender, "+15550001111", "our WhatsApp number");
  assert.equal(ev.phone_digits, "919876543210", "the number that wrote");
  await db.pool.query("UPDATE contacts SET dnd_settings = dnd_settings || '{\"whatsapp\": false}'::jsonb WHERE id = 'known'");
  const n = callsTo(/5550001\/messages/).length;
  const refused = await call("whatsapp", "staff", { op: "send_template", accountId: "S1", contactId: "known", templateId: "T1", values: { "body.1": "x" } });
  assert.equal(refused.statusCode, 412, refused.body);
  assert.match(refused.body, /replied STOP on WhatsApp/);
  const contact = (await db.pool.query("SELECT * FROM contacts WHERE id = 'known'")).rows[0];
  const step = whatsappTemplateAction(db.pool, config, {});
  const x = { cfg: { template_id: "T1", template_name: "order_update", values: { "body.1": "x" } }, run: { automation: { id: "W3", name: "Orders", sub_account_id: "S1" }, contact: { ...contact, id: "known" }, runId: "R3", subAccount: { name: "Shop" } } };
  await assert.rejects(step.send(x, await step.prepare(x)), (e) => e.isStepFailure && !e.retryable && e.message === WA_OPTED_OUT);
  assert.equal(callsTo(/5550001\/messages/).length, n, "nothing went to Meta");

  await db.pool.query("UPDATE app_whatsapp_threads SET doc = doc || jsonb_build_object('last_inbound_ms', $1::bigint) WHERE id = 'S1_919876543210'", [Date.now()]);
  await hook("/hooks/whatsapp", waInbound("wamid.START1", "START"));
  const back = await one("SELECT keyword, source, sender FROM messaging_opt_events WHERE contact_id = 'known' AND channel = 'whatsapp' ORDER BY id DESC LIMIT 1");
  assert.deepEqual(back, { keyword: "start", source: "keyword", sender: "+15550001111" });
  const ok = await call("whatsapp", "staff", { op: "send_template", accountId: "S1", contactId: "known", templateId: "T1", values: { "body.1": "x" } });
  assert.equal(ok.statusCode, 200, ok.body);
});

test("disconnect: back to Twilio, templates removed; Page disconnect removes the lead_ads_pages row", async () => {
  const r = await call("whatsapp", "subAdmin", { op: "disconnect", accountId: "S1" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await one("SELECT doc FROM app_whatsapp_connections WHERE id = 'S1'")).doc.provider, "twilio");
  assert.equal((await one("SELECT count(*)::int AS n FROM app_whatsapp_templates")).n, 0);
  routes.push({ method: "DELETE", re: /PAGE1\/subscribed_apps$/, fn: () => ({ success: true }) });
  assert.equal((await call("metaDisconnect", "subAdmin", { accountId: "S1", pageId: "PAGE1" })).statusCode, 200);
  assert.equal(await one("SELECT 1 FROM lead_ads_pages WHERE page_id = 'PAGE1'"), undefined);
});
