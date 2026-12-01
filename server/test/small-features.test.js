/**
 * Smaller server features moved off Firebase, on a real PostgreSQL:
 *   contact scoring        the Contact trigger (outbox handler) and "Recompute scores" as a background job (src/scoring)
 *   lead ads settings      the leadAds callable: forms, form detail, saveForm (the mapping ingestion reads), import,
 *                          retry, status (src/leadAds/api.js), with a fake Graph API
 *   own email accounts     saveEmailSettings own_ses / own_sendgrid (keys sealed, never returned), validateSendGridKey,
 *                          validateSesCredentials, sends through the workspace's own account (src/email/ownProviders.js)
 *   bulk email recipients  GET /v1/accounts/:a/email/bulk/:id/recipients
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, SUBS } from "./helpers/fixtures.js";
import { seedTenancy, SUB_EXTRAS } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createFakeTransport } from "../src/email/transport.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { upsertSubAccountDoc } from "../src/repo/tenancy.js";
import { upsertLeadAdsPageDoc, upsertLeadAdsFormDoc, upsertLeadAdsLeadDoc } from "../src/repo/intake.js";
import { upsertEmailSettingsDoc } from "../src/email/identities.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { JOB_HANDLERS } from "../src/jobs/handlers.js";
import { createWorker } from "../src/events/worker.js";
import { scoreHandler, scoring } from "../src/scoring/index.js";

const KEY = "22".repeat(32);
const box = createSecretBox(KEY);
const APP_SECRET = "abcdef0123456789abcdef0123456789";
const SG_KEY = "SG.fixture-key-0123456789";
const AWS_ID = "AKIAFIXTUREKEY000001";
const AWS_SECRET = "fixtureSecretKey0123456789abcdefghijABCD";

/* ---- fakes ----------------------------------------------------------------------------------------------------- */

const graphRoutes = [];
const graphOn = (method, re, fn) => graphRoutes.unshift({ method, re, fn });
function graphFetch(url, init = {}) {
  const u = new URL(url);
  const method = init.method || "GET";
  const r = graphRoutes.find((x) => x.method === method && x.re.test(u.pathname));
  const out = r ? r.fn({ u }) : { status: 404, json: { error: { message: "no route", code: 100 } } };
  const status = out.status || 200;
  return Promise.resolve({ ok: status < 300, status, text: async () => JSON.stringify(out.json ?? out) });
}
const QUESTIONS = [{ key: "email", label: "Email", type: "EMAIL" }, { key: "full_name", label: "Full name", type: "FULL_NAME" }, { key: "budget", label: "Budget", type: "CUSTOM" }];
graphOn("GET", /PAGE9\/leadgen_forms$/, () => ({ data: [{ id: "F9", name: "Winter form", status: "ACTIVE", leads_count: 2, questions: QUESTIONS }] }));
graphOn("GET", /\/F9$/, () => ({ json: { id: "F9", name: "Winter form", status: "ACTIVE", questions: QUESTIONS } }));
graphOn("GET", /F9\/leads$/, () => ({ data: [{ id: "L1", created_time: new Date().toISOString() }, { id: "L2", created_time: new Date().toISOString() }] }));
graphOn("POST", /PAGE9\/subscribed_apps$/, () => ({ success: true }));
graphOn("GET", /oauth\/access_token$/, () => ({ access_token: "APPTOKEN" }));

const leads = {
  L1: { field_data: [{ name: "email", values: ["one@example.test"] }, { name: "full_name", values: ["Lead One"] }, { name: "budget", values: ["5000"] }] },
  L2: { field_data: [{ name: "email", values: ["two@example.test"] }, { name: "full_name", values: ["Lead Two"] }, { name: "budget", values: ["900"] }] },
  L3: { field_data: [{ name: "email", values: ["three@example.test"] }] },
};
let failLead = null;
const leadAdsGraph = {
  async getLead(id) {
    if (failLead === id) throw Object.assign(new Error("temporary"), { retryable: true });
    return { id, form_id: "F9", created_time: new Date().toISOString(), ...(leads[id] || { field_data: [] }) };
  },
  getForm: async () => ({ id: "F9", name: "Winter form", questions: QUESTIONS }),
};

const mailCalls = [];
let sesValid = true;
async function emailFetch(url, init = {}) {
  mailCalls.push({ url, method: init.method || "GET", headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
  const res = (status, json, headers = {}) => ({ ok: status < 300, status, json: async () => json, headers: { get: (k) => headers[k.toLowerCase()] || null } });
  if (url.endsWith("/v3/user/account")) return init.headers.authorization === `Bearer ${SG_KEY}` ? res(200, { type: "paid" }) : res(401, { errors: [{ message: "bad key" }] });
  if (url.endsWith("/v3/mail/send")) return res(202, {}, { "x-message-id": "sg-msg-1" });
  if (url.endsWith("/v2/email/account")) return sesValid ? res(200, { SendingEnabled: true, ProductionAccessEnabled: false, SendQuota: { Max24HourSend: 200, MaxSendRate: 1 } }) : res(403, { message: "The security token included in the request is invalid." });
  if (url.endsWith("/v2/email/outbound-emails")) return res(200, { MessageId: "ses-own-1" });
  return res(404, {});
}

/* ---- app ------------------------------------------------------------------------------------------------------- */

const transport = createFakeTransport();
const config = {
  logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: KEY, publicApiUrl: "https://api.example.test/api",
  emailTransport: transport, emailFetch, metaFetch: graphFetch, leadAdsGraph,
  leadAds: { enabled: true, appSecret: APP_SECRET, verifyToken: "v", graphVersion: "v21.0", credentialsKey: KEY },
};
let db;
let app;
const one = async (sql, p = []) => (await db.pool.query(sql, p)).rows[0];
const req = (method, url, uid, payload) => app.inject({ method, url, headers: auth(uid), ...(payload !== undefined ? { payload } : {}) });
const callable = (name, uid, payload) => req("POST", `/v1/callables/${name}`, uid, payload);

before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => { await app?.close(); await db?.stop(); });

/* ---- contact scoring --------------------------------------------------------------------------------------------- */

describe("contact scoring", () => {
  const RULES = [
    { id: "r1", type: "has_tag", tag: "VIP", points: 10 },
    { id: "r2", type: "email_present", points: 5 },
    { id: "r3", type: "field_equals", field: "status", value: "customer", points: 20 },
    { id: "r4", type: "source_equals", value: "ads", points: -3, enabled: false },
  ];
  const setRules = (rules) => upsertSubAccountDoc(db.pool, "S1", { ...SUB_EXTRAS.S1, ...SUBS.S1, scoring_rules: rules });
  const score = async (id) => (await one("SELECT extra FROM contacts WHERE id = $1", [id])).extra;

  test("the vendored rules are Firebase's", () => {
    assert.equal(scoring.computeContactScore({ tags: ["vip"], email: "a@b.c" }, RULES), 15);
    assert.equal(scoring.scoreUpdate({ score: 15 }, []), null);
    assert.deepEqual(scoring.scoreUpdate({ score: 3 }, [], { clearWhenNoRules: true }), { score: 0, lead_score: 0 });
  });

  test("trigger: a contact write gets its score; the score write does not loop and keeps version", async () => {
    await setRules(RULES);
    const r = await req("POST", "/v1/accounts/S1/contacts", "subAdmin", { first_name: "Asha", email: "asha@example.test", tags: ["VIP"] });
    assert.equal(r.statusCode, 201, r.body);
    const id = r.json().id || r.json().contact?.id;
    const worker = createWorker({ pool: db.pool, handlers: [scoreHandler()] });
    await worker.runOnce();
    const before = await one("SELECT version FROM contacts WHERE id = $1", [id]);
    assert.equal((await score(id)).score, 15);
    assert.equal((await score(id)).lead_score, 15);
    await worker.runOnce(); // the score write's own event: skipped
    await worker.runOnce();
    assert.equal((await one("SELECT version FROM contacts WHERE id = $1", [id])).version, before.version);
    assert.equal((await one("SELECT count(*)::int AS n FROM outbox WHERE entity_id = $1 AND processed_at IS NULL", [id])).n, 0);
    // the contact changes: the score follows
    const p = await req("PATCH", `/v1/accounts/S1/contacts/${id}`, "subAdmin", { status: "customer" });
    assert.equal(p.statusCode, 200, p.body);
    await worker.runOnce();
    assert.equal((await score(id)).score, 35);
  });

  test("recompute: sub-account admins only; a background job in chunks; no outbox events; rules snapshot; audit", async () => {
    await setRules(RULES);
    await db.pool.query("SELECT set_config('crm.suppress_outbox', 'on', false)");
    const ins = [];
    for (let i = 0; i < 2500; i++) ins.push(`('sc${String(i).padStart(5, "0")}', 'S1', 'A1', 'P${i}', ${i % 2 ? "'p@example.test'" : "NULL"}, ${i % 5 ? "'{}'" : "'{VIP}'"})`);
    await db.pool.query(`INSERT INTO contacts (id, sub_account_id, agency_id, first_name, email, tags) VALUES ${ins.join(",")}`);
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, agency_id, first_name, deleted_at) VALUES ('scgone', 'S1', 'A1', 'Gone', now())");
    await db.pool.query("SELECT set_config('crm.suppress_outbox', '', false)");
    assert.equal((await req("POST", "/v1/accounts/S1/contacts/scores/recompute", "staff", {})).statusCode, 403);
    assert.equal((await req("POST", "/v1/accounts/S1/contacts/scores/recompute", "outsider", {})).statusCode, 403);
    const r = await req("POST", "/v1/accounts/S1/contacts/scores/recompute", "subAdmin", {});
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().queued, true);
    assert.ok(r.json().total >= 2500);
    // a second press while it runs returns the same job
    const again = await req("POST", "/v1/accounts/S1/contacts/scores/recompute", "subAdmin", {});
    assert.equal(again.json().job.id, r.json().job.id);
    assert.equal(again.json().already_running, true);
    await setRules([]); // changed after the start: the job keeps its snapshot
    const outboxBefore = (await one("SELECT count(*)::int AS n FROM outbox WHERE entity_type = 'contact'")).n;
    await createJobRunner({ pool: db.pool, handlers: JOB_HANDLERS }).drain();
    const job = await one("SELECT * FROM jobs WHERE id = $1", [r.json().job.id]);
    assert.equal(job.status, "completed", job.last_error || "");
    assert.equal(job.stats.processed, r.json().total);
    assert.equal((await score("sc00000")).score, 10); // VIP, no email
    assert.equal((await score("sc00001")).score, 5); // email
    assert.equal((await score("sc00005")).score, 15); // VIP + email
    assert.equal((await score("scgone")).score, undefined);
    assert.equal((await one("SELECT count(*)::int AS n FROM outbox WHERE entity_type = 'contact'")).n, outboxBefore, "no contact events for a recompute");
    assert.ok((await one("SELECT count(*)::int AS n FROM outbox WHERE entity_type = 'job'")).n > 0, "progress events still go out");
    const audit = await one("SELECT * FROM audit_entries WHERE action = 'settings.scores_recomputed' AND sub_account_id = 'S1'");
    assert.ok(audit, "audit entry");
    // with no rules a new recompute resets the scores to 0 (clearWhenNoRules)
    await db.pool.query("DELETE FROM rate_limits");
    const z = await req("POST", "/v1/accounts/S1/contacts/scores/recompute", "subAdmin", {});
    await createJobRunner({ pool: db.pool, handlers: JOB_HANDLERS }).drain();
    assert.equal((await one("SELECT status FROM jobs WHERE id = $1", [z.json().job.id])).status, "completed");
    assert.equal((await score("sc00000")).score, 0);
  });
});

/* ---- lead ads settings ------------------------------------------------------------------------------------------- */

describe("lead ads callable", () => {
  before(async () => {
    const cfg = await callable("metaSaveAppConfig", "platform", { app_id: "1234567", app_secret: APP_SECRET, verify_token: "verify-token-1", graph_version: "v21.0" });
    assert.equal(cfg.statusCode, 200, cfg.body);
    await upsertLeadAdsPageDoc(db.pool, "PAGE9", { sub_account_id: "S1", agency_id: "A1", page_name: "Shop", page_token: "PAGETOKEN9", status: "connected", leads_subscribed: true }, { box });
    await db.pool.query("INSERT INTO custom_field_defs (id, sub_account_id, name) VALUES ('cfBudget', 'S1', 'Budget') ON CONFLICT DO NOTHING");
  });

  test("platform admin turns Lead Ads on; others cannot", async () => {
    assert.equal((await callable("leadAds", "subAdmin", { action: "saveAppSettings", enabled: true })).statusCode, 403);
    const before = await callable("leadAds", "subAdmin", { action: "forms", accountId: "S1" });
    assert.equal(before.statusCode, 412);
    const r = await callable("leadAds", "platform", { action: "saveAppSettings", enabled: true });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().lead_ads_enabled, true);
    assert.equal((await callable("leadAds", "platform", { action: "appSettings" })).json().webhook_url, "https://api.example.test/api/hooks/meta");
  });

  test("forms / form: live from Facebook, never the Page token; strangers refused", async () => {
    const f = await callable("leadAds", "staff", { action: "forms", accountId: "S1" });
    assert.equal(f.statusCode, 200, f.body);
    assert.equal(f.json().pages[0].forms[0].form_id, "F9");
    assert.ok(!f.body.includes("PAGETOKEN9"));
    assert.equal((await callable("leadAds", "outsider", { action: "forms", accountId: "S1" })).statusCode, 403);
    const d = await callable("leadAds", "staff", { action: "form", accountId: "S1", pageId: "PAGE9", formId: "F9" });
    assert.equal(d.statusCode, 200, d.body);
    assert.equal(d.json().settings.configured, false);
    assert.equal(d.json().targets.email, "email");
  });

  test("saveForm: admins only; mapping checked and stored where ingestion reads it; a lead then follows it", async () => {
    const payload = { action: "saveForm", accountId: "S1", pageId: "PAGE9", formId: "F9", mapping: { budget: "custom:cfBudget", full_name: "full_name" }, tags: ["Winter"], enabled: true };
    assert.equal((await callable("leadAds", "staff", payload)).statusCode, 403);
    assert.equal((await callable("leadAds", "subAdmin", { ...payload, mapping: { budget: "custom:nope" } })).statusCode, 400);
    assert.equal((await callable("leadAds", "subAdmin", { ...payload, pipeline_id: "nope" })).statusCode, 400);
    const r = await callable("leadAds", "subAdmin", payload);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().settings.mapping.budget, "custom:cfBudget");
    const row = await one("SELECT * FROM lead_ads_forms WHERE id = 'PAGE9_F9'");
    assert.equal(row.configured, true);
    assert.deepEqual(row.tags, ["Winter"]);
    // a re-save that clears a question replaces the whole mapping
    const r2 = await callable("leadAds", "subAdmin", { ...payload, mapping: { budget: "custom:cfBudget" } });
    assert.equal(r2.statusCode, 200);
    assert.equal((await one("SELECT mapping FROM lead_ads_forms WHERE id = 'PAGE9_F9'")).mapping.full_name, undefined);
  });

  test("import past leads: each lead through ingestion with the saved mapping; a second import counts them as already there", async () => {
    const r = await callable("leadAds", "subAdmin", { action: "import", accountId: "S1", pageId: "PAGE9", formId: "F9", days: 30, runWorkflows: false });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().import.status, "done");
    assert.equal(r.json().import.imported, 2);
    const c = await one("SELECT * FROM contacts WHERE sub_account_id = 'S1' AND email = 'one@example.test'");
    assert.equal(c.custom_fields.cfBudget, "5000");
    assert.ok(c.tags.includes("Winter"));
    assert.equal((await one("SELECT run_workflows, source FROM lead_ads_leads WHERE leadgen_id = 'L1'")).run_workflows, false);
    const again = await callable("leadAds", "subAdmin", { action: "import", accountId: "S1", pageId: "PAGE9", formId: "F9", days: 30 });
    assert.equal(again.json().import.already, 2);
    assert.equal(again.json().import.imported, 0);
  });

  test("status + retry: failed leads listed and tried again", async () => {
    await db.pool.query("INSERT INTO lead_ads_leads (leadgen_id, sub_account_id, agency_id, page_id, form_id, status, attempts, error) VALUES ('L3', 'S1', 'A1', 'PAGE9', 'F9', 'error', 6, 'old failure')");
    const s = await callable("leadAds", "staff", { action: "status", accountId: "S1" });
    assert.equal(s.statusCode, 200, s.body);
    assert.equal(s.json().failed_count, 1);
    assert.equal(s.json().canManage, false);
    assert.equal(s.json().forms[0].form_id, "F9");
    assert.ok(s.json().recent.some((l) => l.leadgen_id === "L1" && l.status === "saved"));
    assert.equal((await callable("leadAds", "staff", { action: "retry", accountId: "S1" })).statusCode, 403);
    const r = await callable("leadAds", "subAdmin", { action: "retry", accountId: "S1" });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { retried: 1, saved: 1, failed: 0, remaining: 0 });
    assert.equal((await one("SELECT status FROM lead_ads_leads WHERE leadgen_id = 'L3'")).status, "saved");
  });

  test("enablePage subscribes leadgen; unknown action refused", async () => {
    await db.pool.query("UPDATE lead_ads_pages SET leads_subscribed = false WHERE page_id = 'PAGE9'");
    const r = await callable("leadAds", "subAdmin", { action: "enablePage", accountId: "S1", pageId: "PAGE9" });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().page.lead_state, "receiving");
    assert.equal((await one("SELECT leads_subscribed FROM lead_ads_pages WHERE page_id = 'PAGE9'")).leads_subscribed, true);
    assert.equal((await callable("leadAds", "subAdmin", { action: "nope", accountId: "S1" })).statusCode, 400);
  });

  test("importer upserts: a newer VPS save is kept; lead log rows never replace VPS rows and are never queued", async () => {
    await upsertLeadAdsFormDoc(db.pool, "PAGE9_F9", { sub_account_id: "S1", page_id: "PAGE9", form_id: "F9", mapping: { budget: "tag" }, configured: true, updated_at: "2026-01-01T00:00:00Z" });
    assert.equal((await one("SELECT mapping FROM lead_ads_forms WHERE id = 'PAGE9_F9'")).mapping.budget, "custom:cfBudget");
    await upsertLeadAdsFormDoc(db.pool, "PAGE9_F10", { sub_account_id: "S1", page_id: "PAGE9", form_id: "F10", mapping: { q: "tag" }, configured: true, updated_at: "2026-01-01T00:00:00Z" });
    assert.equal((await one("SELECT mapping FROM lead_ads_forms WHERE id = 'PAGE9_F10'")).mapping.q, "tag");
    await upsertLeadAdsLeadDoc(db.pool, "L1", { sub_account_id: "S1", page_id: "PAGE9", status: "error" });
    assert.equal((await one("SELECT status FROM lead_ads_leads WHERE leadgen_id = 'L1'")).status, "saved");
    await upsertLeadAdsLeadDoc(db.pool, "LX", { sub_account_id: "S1", page_id: "PAGE9", status: "processing", received_at: 1764000000000 });
    const lx = await one("SELECT * FROM lead_ads_leads WHERE leadgen_id = 'LX'");
    assert.equal(lx.status, "error");
    assert.equal(lx.next_retry_at, null);
  });
});

/* ---- own email accounts ------------------------------------------------------------------------------------------ */

describe("own email accounts", () => {
  test("own SendGrid: key checked, sealed, never returned; sends go through it, not the platform", async () => {
    assert.equal((await callable("validateSendGridKey", "subAdmin", { subAccountId: "S1", api_key: "SG.wrong" })).statusCode, 412);
    assert.equal((await callable("validateSendGridKey", "subAdmin", { subAccountId: "S1" })).statusCode, 400, "nothing saved yet");
    assert.deepEqual((await callable("validateSendGridKey", "subAdmin", { subAccountId: "S1", api_key: SG_KEY })).json(), { valid: true });
    assert.equal((await callable("validateSendGridKey", "outsider", { subAccountId: "S1", api_key: SG_KEY })).statusCode, 403);
    assert.equal((await callable("saveEmailSettings", "staff", { subAccountId: "S1", mode: "own_sendgrid", api_key: SG_KEY })).statusCode, 403);
    const r = await callable("saveEmailSettings", "subAdmin", { subAccountId: "S1", mode: "own_sendgrid", provider: "sendgrid", api_key: SG_KEY, from_email: "hello@shop.example" });
    assert.equal(r.statusCode, 200, r.body);
    assert.ok(!r.body.includes(SG_KEY));
    assert.equal(r.json().mode, "own_sendgrid");
    assert.equal(r.json().has_sendgrid_key, true);
    assert.equal(r.json().effective_from, "hello@shop.example");
    const row = await one("SELECT * FROM email_sender_settings WHERE sub_account_id = 'S1'");
    assert.match(row.sendgrid_key_enc, /^v1\./);
    assert.ok(!JSON.stringify(row).includes(SG_KEY));
    // the saved key is tested when none is typed
    assert.deepEqual((await callable("validateSendGridKey", "subAdmin", { subAccountId: "S1" })).json(), { valid: true });
    const before = transport.sent.length;
    const t = await req("POST", "/v1/accounts/S1/email/test", "subAdmin", { to: "me@example.org" });
    assert.equal(t.statusCode, 200, t.body);
    assert.equal(t.json().provider, "sendgrid");
    assert.equal(transport.sent.length, before, "the platform transport was not used");
    const sg = mailCalls.filter((c) => c.url.endsWith("/v3/mail/send")).at(-1);
    assert.equal(sg.headers.authorization, `Bearer ${SG_KEY}`);
    assert.equal(sg.body.from.email, "hello@shop.example");
    assert.equal((await one("SELECT carrier, provider FROM email_messages ORDER BY created_at DESC LIMIT 1")).carrier, "own");
    // the audit entry never carries the key
    const a = await one("SELECT * FROM audit_entries WHERE action = 'settings.email_settings_updated' ORDER BY created_at DESC LIMIT 1");
    assert.ok(!JSON.stringify(a).includes(SG_KEY));
  });

  test("own SES: keys checked (sandbox state), sealed; sends signed with them; back to platform keeps keys unused", async () => {
    assert.equal((await callable("validateSesCredentials", "staff", { subAccountId: "S1", access_key_id: AWS_ID, secret_access_key: AWS_SECRET })).statusCode, 403);
    assert.equal((await callable("validateSesCredentials", "subAdmin", { subAccountId: "S1", access_key_id: "short", secret_access_key: AWS_SECRET })).statusCode, 400);
    sesValid = false;
    assert.equal((await callable("validateSesCredentials", "subAdmin", { subAccountId: "S1", access_key_id: AWS_ID, secret_access_key: AWS_SECRET, region: "ap-south-1" })).statusCode, 412);
    sesValid = true;
    const v = await callable("validateSesCredentials", "subAdmin", { subAccountId: "S1", access_key_id: AWS_ID, secret_access_key: AWS_SECRET, region: "ap-south-1" });
    assert.equal(v.statusCode, 200, v.body);
    assert.equal(v.json().productionAccess, false);
    assert.ok(mailCalls.at(-1).url.startsWith("https://email.ap-south-1.amazonaws.com/"));
    const r = await callable("saveEmailSettings", "subAdmin", { subAccountId: "S1", mode: "own_ses", provider: "ses", from_email: "hello@shop.example", ses: { auth_mode: "byo_keys", region: "ap-south-1", access_key_id: AWS_ID, secret_access_key: AWS_SECRET } });
    assert.equal(r.statusCode, 200, r.body);
    assert.ok(!r.body.includes(AWS_SECRET) && !r.body.includes(AWS_ID));
    assert.equal(r.json().mode, "own_ses");
    assert.equal(r.json().ses.has_custom_keys, true);
    assert.equal(r.json().ses.region, "ap-south-1");
    const t = await req("POST", "/v1/accounts/S1/email/test", "subAdmin", { to: "me@example.org" });
    assert.equal(t.statusCode, 200, t.body);
    const send = mailCalls.filter((c) => c.url.endsWith("/v2/email/outbound-emails")).at(-1);
    assert.ok(send.url.startsWith("https://email.ap-south-1.amazonaws.com/"));
    assert.match(String(send.headers.authorization || send.headers.Authorization), new RegExp(`Credential=${AWS_ID}/`));
    // back to the platform: keys stay saved, the platform transport carries the mail again
    const p = await callable("saveEmailSettings", "subAdmin", { subAccountId: "S1", mode: "platform" });
    assert.equal(p.json().mode, "platform");
    assert.equal(p.json().ses.has_custom_keys, true);
    const before = transport.sent.length;
    await req("POST", "/v1/accounts/S1/email/test", "subAdmin", { to: "me@example.org" });
    assert.equal(transport.sent.length, before + 1);
  });

  test("importer: Firestore keys are sealed; an own-mode document becomes mode own", async () => {
    await upsertEmailSettingsDoc(db.pool, { sub_account_id: "S2", agency_id: "A2", provider: "sendgrid", api_key: SG_KEY, from_email: "a@b.example" }, { box });
    const row = await one("SELECT * FROM email_sender_settings WHERE sub_account_id = 'S2'");
    assert.equal(row.mode, "own");
    assert.equal(row.provider, "sendgrid");
    assert.equal(box.open(row.sendgrid_key_enc), SG_KEY);
    await assert.rejects(upsertEmailSettingsDoc(db.pool, { sub_account_id: "S2", api_key: SG_KEY }), /CREDENTIALS_KEY/);
  });
});

/* ---- bulk email recipients --------------------------------------------------------------------------------------- */

describe("bulk email recipients", () => {
  test("one bulk email's rows with status / opens / bounces; filters; strangers refused", async () => {
    await db.pool.query("INSERT INTO jobs (id, sub_account_id, agency_id, type, title, status) VALUES ('job_be1', 'S1', 'A1', 'send_email', 'Promo', 'completed'), ('job_sms1', 'S1', 'A1', 'send_sms', 'SMS', 'completed')");
    await db.pool.query(`INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, contact_id, channel, email, contact_name, status, opened, bounced, error, created_at) VALUES
      ('rb1', 'job_be1', 'BulkAction', 'S1', 'c1', 'email', 'a@x.test', 'A', 'sent', true, false, NULL, now() - interval '3 min'),
      ('rb2', 'job_be1', 'BulkAction', 'S1', 'c2', 'email', 'b@x.test', 'B', 'sent', false, true, NULL, now() - interval '2 min'),
      ('rb3', 'job_be1', 'BulkAction', 'S1', 'c3', 'email', NULL, 'C', 'skipped', false, false, 'no_valid_email', now() - interval '1 min')`);
    const r = await req("GET", "/v1/accounts/S1/email/bulk/job_be1/recipients", "staff");
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().recipients.map((x) => x.id), ["rb1", "rb2", "rb3"]);
    assert.equal(r.json().recipients[0].opened, true);
    assert.equal(r.json().recipients[1].delivery_status, "bounced");
    assert.equal(r.json().counts.total, 3);
    assert.equal(r.json().counts.failed, 1);
    assert.deepEqual((await req("GET", "/v1/accounts/S1/email/bulk/job_be1/recipients?status=failed", "staff")).json().recipients.map((x) => x.id), ["rb2"]);
    assert.deepEqual((await req("GET", "/v1/accounts/S1/email/bulk/job_be1/recipients?status=skipped", "staff")).json().recipients.map((x) => x.id), ["rb3"]);
    assert.equal((await req("GET", "/v1/accounts/S1/email/bulk/job_be1/recipients?status=weird", "staff")).statusCode, 400);
    assert.equal((await req("GET", "/v1/accounts/S1/email/bulk/job_sms1/recipients", "staff")).statusCode, 404);
    assert.equal((await req("GET", "/v1/accounts/S1/email/bulk/job_be1/recipients", "outsider")).statusCode, 403);
  });
});
