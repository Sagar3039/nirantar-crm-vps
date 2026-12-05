/** Public intake on a real PostgreSQL: form / survey submissions, API keys and the public REST API, Meta lead ads. */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { upsertFormDoc, upsertCustomFieldDoc, upsertLeadAdsPageDoc, upsertLeadAdsFormDoc } from "../src/repo/intake.js";
import { validateSubmission, contactPatch, normalizePhoneNumber, publicFormView } from "../src/lib/formModel.js";
import { leadContactPatch, parseFieldData } from "../src/leadAds/fields.js";
import { GraphError, sweepLeads, parseLeadgenPayload } from "../src/leadAds/process.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { ensureDefaultPipelines } from "../src/repo/deals.js";

let db;
let app;
const TOKEN_KEY = "a".repeat(64);
const leadAds = { enabled: true, appSecret: "app-secret", verifyToken: "verify-me", graphVersion: "v21.0", credentialsKey: TOKEN_KEY };
const graphLeads = new Map();
const graphCalls = [];
const graph = {
  async getLead(id, token) {
    graphCalls.push(["lead", id, token]);
    const l = graphLeads.get(id);
    if (l instanceof Error) throw l;
    if (!l) throw new GraphError("Unsupported get request", { code: 100, retryable: false });
    return l;
  },
  async getForm(formId) {
    graphCalls.push(["form", formId]);
    return { id: formId, name: "Spring offer", status: "ACTIVE", questions: [{ key: "full_name", type: "FULL_NAME" }, { key: "email", type: "EMAIL" }, { key: "budget", label: "Budget?", type: "CUSTOM" }] };
  },
};
const config = { logger: false, streamSecret: "test-secret", corsOrigins: [], formLimits: { bodyBytes: 64 * 1024, perIpPerMinute: 4, perFormPerMinute: 120 }, publicApiRateLimit: 40, leadAds };

const FORM = {
  sub_account_id: "S1", agency_id: "A1", name: "Contact us", status: "active",
  steps: [{ id: "st1", fields: [
    { id: "f_name", type: "text", label: "Name", map_to: "full_name", required: true },
    { id: "f_email", type: "email", label: "Email" },
    { id: "f_phone", type: "phone", label: "Phone" },
    { id: "f_city", type: "text", label: "City", map_to: "city" },
    { id: "f_budget", type: "dropdown", label: "Budget", options: ["Low", "High"], map_to: "cf:cfBudget" },
    { id: "f_other", type: "text", label: "Other", map_to: "cf:cfForeign" },
    { id: "f_src", type: "hidden", label: "Src", default_value: "ads" },
  ] }],
  settings: { tags: ["Website", "lead"], notify_emails: ["team@x.test"], on_submit: { type: "message", message: "Thanks!" } },
};

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  await upsertFormDoc(db.pool, "form1", FORM);
  await upsertFormDoc(db.pool, "draft1", { ...FORM, status: "draft" });
  await upsertFormDoc(db.pool, "survey1", { ...FORM, kind: "survey", name: "NPS" });
  await upsertCustomFieldDoc(db.pool, "cfBudget", { sub_account_id: "S1", object_type: "contact", name: "Budget" });
  await upsertCustomFieldDoc(db.pool, "cfForeign", { sub_account_id: "S2", object_type: "contact", name: "Theirs" });
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config, leadAdsGraph: graph });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

let ipSeq = 0;
const freshIp = () => `10.0.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
const submit = (body, ip = freshIp()) => app.inject({ method: "POST", url: "/submitForm", headers: { "x-forwarded-for": ip }, payload: { accountId: "S1", formId: "form1", _t: 5000, ...body } });
const contactsByEmail = (email) => db.pool.query("SELECT * FROM contacts WHERE sub_account_id = 'S1' AND email_key = $1", [email]).then((r) => r.rows);
const topics = (entityId) => db.pool.query("SELECT topic FROM outbox WHERE entity_id = $1 ORDER BY id", [entityId]).then((r) => r.rows.map((x) => x.topic));

describe("pure form helpers (ported from functions/src/sites/forms.js)", () => {
  test("validation, mapping, phone normalisation, public view hides tags and staff emails", () => {
    const v = validateSubmission(FORM, { f_name: "  Asha Rao ", f_email: "ASHA@X.TEST", f_budget: "Mid", unknown: "x" });
    assert.equal(v.ok, false);
    assert.equal(v.errors.f_budget, "Choose one of the options.");
    const ok = validateSubmission(FORM, { f_name: "Asha Rao", f_email: "ASHA@X.TEST", f_budget: "High" });
    assert.deepEqual(ok.answers, { f_name: "Asha Rao", f_email: "asha@x.test", f_budget: "High", f_src: "ads" });
    const p = contactPatch(FORM, ok.answers, new Set(["cfBudget"]));
    assert.deepEqual(p.fields, { first_name: "Asha", last_name: "Rao", email: "asha@x.test" });
    assert.deepEqual(p.custom, { cfBudget: "High" });
    assert.equal(normalizePhoneNumber("98765 43210"), "+919876543210");
    assert.equal(normalizePhoneNumber("+1 (555) 234-5678"), "+15552345678");
    const view = publicFormView(FORM, "form1");
    assert.ok(!JSON.stringify(view).includes("team@x.test") && !JSON.stringify(view).includes("Website"));
  });
});

describe("form submissions", () => {
  test("warm-up, method, bad body, unknown / draft form", async () => {
    assert.equal((await app.inject({ method: "GET", url: "/submitForm?warmup=1" })).statusCode, 204);
    assert.equal((await app.inject({ method: "GET", url: "/submitForm" })).statusCode, 405);
    const bad = await app.inject({ method: "POST", url: "/submitForm", headers: { "content-type": "application/json", "x-forwarded-for": freshIp() }, payload: "{nope" });
    assert.equal(bad.statusCode, 400);
    assert.deepEqual(bad.json(), { error: "Invalid request." });
    assert.equal((await submit({ formId: "x y" })).statusCode, 400);
    assert.equal((await submit({ formId: "missing" })).json().error, "This form does not exist.");
    assert.equal((await submit({ accountId: "S2" })).statusCode, 404, "a form of another sub-account");
    assert.equal((await submit({ formId: "draft1" })).statusCode, 403);
  });

  test("spam: honeypot and too-fast fills are accepted silently; per-IP limit", async () => {
    const hp = await submit({ answers: { f_name: "Bot", f_email: "bot@x.test" }, _hp: "http://spam" });
    assert.deepEqual(hp.json(), { ok: true, on_submit: { type: "message", message: "Thanks!" } });
    const fast = await submit({ answers: { f_name: "Bot", f_email: "bot@x.test" }, _t: 200 });
    assert.equal(fast.statusCode, 200);
    assert.equal((await contactsByEmail("bot@x.test")).length, 0, "nothing stored");
    const ip = freshIp();
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await submit({ answers: {} }, ip)).statusCode);
    assert.deepEqual(codes, [400, 400, 400, 400, 429]);
  });

  test("a submission creates the contact (outbox), the submission, the activity; the next one updates it", async () => {
    const r = await submit({ answers: { f_name: "Asha Rao", f_email: "Asha@X.test", f_phone: "98765 43210", f_city: "Pune", f_budget: "High", f_other: "nope" }, utm: { utm_source: "google", bogus: "x" }, page: { url: "https://site.test/p", referrer: "javascript:alert(1)" } });
    assert.equal(r.statusCode, 200, r.body);
    const body = r.json();
    assert.ok(body.submission_id);
    const [c] = await contactsByEmail("asha@x.test");
    assert.deepEqual([c.first_name, c.last_name, c.phone, c.status, c.source, c.created_source, c.address.city], ["Asha", "Rao", "+919876543210", "lead", "Form: Contact us", "form", "Pune"]);
    assert.deepEqual(c.tags, ["Website", "lead"]);
    assert.deepEqual(c.custom_fields, { cfBudget: "High" }, "a custom field of another sub-account is ignored");
    assert.equal(c.extra.attribution.utm_source, "google");
    const s = (await db.pool.query("SELECT * FROM form_submissions WHERE id = $1", [body.submission_id])).rows[0];
    assert.deepEqual([s.contact_id, s.contact_created, s.form_kind, s.notification, s.page.referrer, s.utm.bogus], [c.id, true, "form", "pending", undefined, undefined]);
    assert.ok(s.ip_hash && !s.ip_hash.includes("10.0"));
    assert.deepEqual(await topics(c.id), ["contact.created"]);
    assert.deepEqual(await topics(body.submission_id), ["form_submission.created"]);
    const act = (await db.pool.query("SELECT * FROM contact_activities WHERE contact_id = $1", [c.id])).rows;
    assert.equal(act[0].type, "form_submission");
    assert.match(act[0].body, /City: Pune/);
    assert.equal((await db.pool.query("SELECT submission_count FROM forms WHERE id = 'form1'")).rows[0].submission_count, 1);

    await db.pool.query("UPDATE contacts SET tags = '{LEAD,Old}', status = 'customer' WHERE id = $1", [c.id]);
    const again = await submit({ answers: { f_name: "Asha R", f_email: "asha@x.test", f_phone: "11111 22222", f_city: "Mumbai" }, utm: { utm_source: "bing" } });
    assert.equal(again.statusCode, 200);
    const list = await contactsByEmail("asha@x.test");
    assert.equal(list.length, 1, "matched by email");
    const u = list[0];
    assert.deepEqual([u.last_name, u.address.city, u.phone, u.additional_phones, u.status, u.extra.attribution.utm_source], ["R", "Mumbai", "+911111122222", ["+919876543210"], "customer", "google"],
      "email match: overwrite mapped fields, the new phone replaces the old one (kept in additional_phones), keep status / first-touch attribution");
    assert.deepEqual(u.tags, ["LEAD", "Old", "Website"]);
    const byPhone = await submit({ answers: { f_name: "Phone Only", f_email: "phone.only@x.test", f_phone: "+91 11111-22222", f_city: "Goa" } });
    assert.equal(byPhone.statusCode, 200);
    const phoneRows = (await db.pool.query("SELECT id, first_name, email, address, version FROM contacts WHERE sub_account_id = 'S1' AND phone_tail = '1111122222'")).rows;
    assert.deepEqual(phoneRows.map((x) => [x.id, x.first_name, x.email, x.address.city, x.version]), [[u.id, "Asha", "asha@x.test", "Mumbai", u.version]],
      "matched by phone only (new email): the contact stays as it is (duplicate rule), no new contact");
    assert.equal((await contactsByEmail("phone.only@x.test")).length, 0);
  });

  test("survey kind; no email / phone = no contact; public form view; validation errors", async () => {
    const s = await app.inject({ method: "POST", url: "/submitForm", headers: { "x-forwarded-for": freshIp() }, payload: { accountId: "S1", formId: "survey1", answers: { f_name: "Anon" } } });
    assert.equal(s.statusCode, 200);
    const row = (await db.pool.query("SELECT * FROM form_submissions WHERE id = $1", [s.json().submission_id])).rows[0];
    assert.deepEqual([row.form_kind, row.contact_id], ["survey", null]);
    const e = await submit({ answers: { f_email: "not-an-email" } });
    assert.equal(e.statusCode, 400);
    assert.deepEqual(e.json().errors, { f_name: "Name is required.", f_email: "Enter a valid email address." });
    const view = await app.inject({ method: "GET", url: "/sitesPublic/form?accountId=S1&formId=form1", headers: { origin: "https://customer.test" } });
    assert.equal(view.statusCode, 200);
    assert.equal(view.headers["access-control-allow-origin"], "*");
    assert.equal(view.json().form.steps[0].fields.length, 7);
    assert.equal((await app.inject({ method: "GET", url: "/sitesPublic/form?accountId=S1&formId=draft1" })).statusCode, 404);
    const pre = await app.inject({ method: "OPTIONS", url: "/submitForm", headers: { origin: "https://customer.test", "access-control-request-method": "POST" } });
    assert.equal(pre.statusCode, 204);
    assert.equal(pre.headers["access-control-allow-origin"], "*");
  });
});

describe("API keys and the public REST API", () => {
  let key;
  let readKey;
  const api = (method, url, k = key, body, headers = {}) => app.inject({ method, url, headers: { authorization: `Bearer ${k}`, "x-sub-account-id": "S1", ...headers }, ...(body !== undefined ? { payload: body } : {}) });

  test("agency owners create, list and revoke keys; the key is shown once", async () => {
    assert.equal((await app.inject({ method: "POST", url: "/v1/agencies/A1/api-keys", headers: auth("staff"), payload: {} })).statusCode, 403);
    assert.equal((await app.inject({ method: "POST", url: "/v1/agencies/A1/api-keys", headers: auth("otherOwner"), payload: {} })).statusCode, 403);
    const r = await app.inject({ method: "POST", url: "/v1/agencies/A1/api-keys", headers: auth("agencyOwner"), payload: { name: "Zapier" } });
    assert.equal(r.statusCode, 201, r.body);
    key = r.json().key.key;
    assert.match(key, /^nnt_live_[0-9a-f]{48}$/);
    readKey = (await app.inject({ method: "POST", url: "/v1/agencies/A1/api-keys", headers: auth("agencyOwner"), payload: { name: "Read", permissions: ["contacts.read"] } })).json().key.key;
    assert.equal((await app.inject({ method: "POST", url: "/v1/agencies/A1/api-keys", headers: auth("agencyOwner"), payload: { permissions: ["everything"] } })).statusCode, 400);
    const list = (await app.inject({ method: "GET", url: "/v1/agencies/A1/api-keys", headers: auth("agencyOwner") })).json().keys;
    assert.equal(list.length, 2);
    assert.ok(!JSON.stringify(list).includes(key.slice(12, 40)), "never the key itself");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM api_keys WHERE key_hash = $1", [key])).rows[0].n, 0, "only the hash is stored");
  });

  test("auth errors and the sub-account check", async () => {
    assert.equal((await app.inject({ method: "GET", url: "/v1/contacts", headers: { "x-sub-account-id": "S1" } })).json().error.code, "missing_api_key");
    assert.equal((await api("GET", "/v1/contacts", "nnt_live_0000000000000000000000000000")).json().error.code, "invalid_api_key");
    assert.equal((await api("GET", "/v1/contacts", key, undefined, { "x-sub-account-id": "" })).json().error.code, "missing_sub_account");
    assert.equal((await api("GET", "/v1/contacts", key, undefined, { "x-sub-account-id": "S2" })).json().error.code, "sub_account_not_found", "another agency's sub-account");
    assert.equal((await api("POST", "/v1/contacts", readKey, { first_name: "x" })).json().error.code, "insufficient_scope");
    assert.equal((await api("GET", "/v1/contacts", readKey)).statusCode, 200);
  });

  test("contacts: create, duplicate, validation, list by email / cursor, get, patch", async () => {
    const r = await api("POST", "/v1/contacts", key, { first_name: "Api", last_name: "Person", email: "API@x.test", phone: "+91 (98) 1111-2222", tags: ["a", "A", "b"], custom_fields: { score: 5 } });
    assert.equal(r.statusCode, 201, r.body);
    const c = r.json().data;
    assert.deepEqual([c.email, c.phone, c.tags, c.source, c.full_name, c.created_via, c.custom_fields.score], ["api@x.test", "+919811112222", ["a", "b"], "API", "Api Person", "api", 5]);
    const ev = (await db.pool.query("SELECT topic, actor FROM outbox WHERE entity_id = $1", [c.id])).rows[0];
    assert.deepEqual([ev.topic, ev.actor.type, ev.actor.name], ["contact.created", "api_key", "Zapier"]);
    const dup = await api("POST", "/v1/contacts", key, { email: "api@x.test" });
    assert.equal(dup.statusCode, 200, "same email: the existing contact (duplicate rule), not a new one");
    assert.deepEqual([dup.json().matched, dup.json().data.id], ["email", c.id]);
    assert.equal((await api("POST", "/v1/contacts", key, { nickname: "x" })).json().error.code, "unknown_fields");
    assert.equal((await api("POST", "/v1/contacts", key, { company: "x" })).json().error.code, "missing_identity");
    assert.equal((await api("POST", "/v1/contacts", key, { email: "nope" })).json().error.code, "invalid_email");
    const byEmail = (await api("GET", "/v1/contacts?email=API@x.test")).json();
    assert.deepEqual(byEmail.data.map((x) => x.id), [c.id]);
    for (let i = 0; i < 3; i++) await api("POST", "/v1/contacts", key, { first_name: `Page${i}` });
    const p1 = (await api("GET", "/v1/contacts?limit=2")).json();
    assert.equal(p1.data.length, 2);
    const p2 = (await api("GET", `/v1/contacts?limit=2&cursor=${p1.next_cursor}`)).json();
    assert.ok(p2.data[0].id > p1.data[1].id);
    assert.equal((await api("GET", "/v1/contacts/nope")).statusCode, 404);
    const u = (await api("PATCH", `/v1/contacts/${c.id}`, key, { last_name: "Changed", custom_fields: { other: "y" } })).json().data;
    assert.deepEqual([u.last_name, u.full_name, u.custom_fields], ["Changed", "Api Changed", { score: 5, other: "y" }]);
    assert.equal((await api("PATCH", `/v1/contacts/${c.id}`, key, {})).json().error.code, "empty_patch");
  });

  test("opportunities and pipelines", async () => {
    assert.equal((await api("POST", "/v1/opportunities", key, { value: 5 })).json().error.code, "missing_title");
    const bad = (await api("POST", "/v1/opportunities", key, { title: "x", stage: "Nope" })).json();
    assert.equal(bad.error.code, "invalid_stage");
    assert.match(bad.error.message, /New Lead/);
    assert.equal((await api("POST", "/v1/opportunities", key, { title: "x", contact_email: "ghost@x.test" })).json().error.code, "contact_not_found");
    assert.equal((await api("POST", "/v1/opportunities", key, { title: "x", owner_id: "outsider" })).json().error.code, "invalid_owner");
    const r = await api("POST", "/v1/opportunities", key, { title: "API deal", value: 250, stage: "contacted", contact_email: "api@x.test", owner_id: "staff" });
    assert.equal(r.statusCode, 201, r.body);
    const d = r.json().data;
    const pipes = (await api("GET", "/v1/pipelines")).json().data;
    assert.deepEqual(pipes.map((x) => [x.id, x.is_default]), [["S1_cold", true], ["S1_hot", false], ["S1_warm", false]], "created with the first opportunity; default first");
    assert.deepEqual([d.pipeline_id, d.stage_id, d.source, d.created_via, d.contact_name, d.owner_id], ["S1_cold", "cold_contacted", "API", "api", "Api Changed", "staff"]);
    const p = (await api("PATCH", `/v1/opportunities/${d.id}`, key, { status: "won", stage_id: "cold_closed" })).json().data;
    assert.deepEqual([p.status, p.stage, Boolean(p.won_at)], ["won", "Closed", true]);
    assert.equal((await api("PATCH", `/v1/opportunities/${d.id}`, key, { colour: "x" })).json().error.code, "unknown_fields");
    assert.equal((await api("PATCH", `/v1/opportunities/${d.id}`, key, { pipeline_id: "" })).json().error.code, "invalid_pipeline");
    const topicsOf = await topics(d.id);
    assert.ok(topicsOf.includes("deal.status_changed") && topicsOf.includes("deal.stage_changed"));
    assert.equal((await api("GET", "/v1/opportunities?status=maybe")).json().error.code, "invalid_status");
    assert.deepEqual((await api("GET", "/v1/opportunities?status=won&owner_id=staff")).json().data.map((x) => x.id), [d.id]);
    assert.equal((await api("GET", "/v1/opportunities", readKey)).json().error.code, "insufficient_scope");
    assert.deepEqual((await api("DELETE", `/v1/opportunities/${d.id}`)).json(), { data: { id: d.id, deleted: true } });
    assert.equal((await api("GET", `/v1/opportunities/${d.id}`)).statusCode, 404);
    assert.deepEqual((await api("GET", "/v1/appointments")).json(), { data: [], next_cursor: null }, "served by the calendars module now");
    const pre = await app.inject({ method: "OPTIONS", url: "/v1/contacts", headers: { origin: "https://zapier.test" } });
    assert.equal(pre.headers["access-control-allow-origin"], "*");
  });

  test("rate limit per key, revoked keys, suspended agencies", async () => {
    const r = await app.inject({ method: "POST", url: "/v1/agencies/A1/api-keys", headers: auth("agencyOwner"), payload: { name: "Burst" } });
    const burst = r.json().key;
    let last;
    for (let i = 0; i < 41; i++) last = await api("GET", "/v1/pipelines", burst.key);
    assert.equal(last.statusCode, 429);
    assert.ok(Number(last.headers["retry-after"]) >= 1);
    await app.inject({ method: "POST", url: `/v1/agencies/A1/api-keys/${burst.id}/revoke`, headers: auth("agencyOwner") });
    assert.equal((await api("GET", "/v1/pipelines", burst.key)).json().error.code, "revoked_api_key");
    await db.pool.query("UPDATE agencies SET status = 'suspended' WHERE id = 'A1'");
    assert.equal((await api("GET", "/v1/pipelines")).json().error.code, "agency_suspended");
    await db.pool.query("UPDATE agencies SET status = 'active' WHERE id = 'A1'");
  });
});

describe("Meta lead ads", () => {
  const sign = (raw) => `sha256=${createHmac("sha256", leadAds.appSecret).update(raw).digest("hex")}`;
  const post = (payload, signature) => {
    const raw = JSON.stringify(payload);
    return app.inject({ method: "POST", url: "/hooks/meta/leadgen", headers: { "content-type": "application/json", "x-hub-signature-256": signature ?? sign(raw) }, payload: raw });
  };
  const leadPayload = (leadgenId, pageId = "page1", formId = "lf1") => ({ object: "page", entry: [{ id: pageId, changes: [{ field: "leadgen", value: { leadgen_id: leadgenId, page_id: pageId, form_id: formId, ad_id: "ad1", created_time: 1764400000 } }] }] });
  const lead = (id) => db.pool.query("SELECT * FROM lead_ads_leads WHERE leadgen_id = $1", [id]).then((r) => r.rows[0]);

  before(async () => {
    await ensureDefaultPipelines(db.pool, "S1", "A1");
    await assert.rejects(upsertLeadAdsPageDoc(db.pool, "page1", { sub_account_id: "S1", page_token: "PAGE_TOKEN" }), /CREDENTIALS_KEY/, "never stored in clear");
    await upsertLeadAdsPageDoc(db.pool, "page1", { sub_account_id: "S1", agency_id: "A1", page_name: "Acme Page", page_token: "PAGE_TOKEN" }, { box: createSecretBox(TOKEN_KEY) });
    await upsertCustomFieldDoc(db.pool, "cfLeadBudget", { sub_account_id: "S1", name: "Budget" });
    await upsertLeadAdsFormDoc(db.pool, "page1_lf2", { sub_account_id: "S1", page_id: "page1", form_id: "lf2", form_name: "Deals form", mapping: { budget: "custom:cfLeadBudget", interest: "tag" }, tags: ["FB"], pipeline_id: "S1_hot", stage_id: "hot_contacted" });
    await upsertLeadAdsFormDoc(db.pool, "page1_lf3", { sub_account_id: "S1", page_id: "page1", form_id: "lf3", enabled: false });
  });

  test("pure mapping: defaults by key, custom fields, tags, test leads", () => {
    const rows = parseFieldData([{ name: "full_name", values: ["Meera  Shah"] }, { name: "email", values: ["MEERA@x.test"] }, { name: "phone_number", values: ["09876500000"] }, { name: "budget", values: ["10k"] }, { name: "interest", values: ["Solar", "Wind"] }]);
    const p = leadContactPatch(rows, { mapping: { budget: "custom:cfB", interest: "tag" }, customFieldIds: new Set(["cfB"]) });
    assert.deepEqual([p.fields.first_name, p.fields.last_name, p.email, p.phone, p.custom.cfB, p.tags], ["Meera", "Shah", "meera@x.test", "09876500000", "10k", ["Solar", "Wind"]]);
    // (Kept as typed here; saving the contact gives it the sub-account's code - repo/intake.js, lib/phoneDefault.js.)
    const t = leadContactPatch(parseFieldData([{ name: "full_name", values: ["<test lead: dummy data for full_name>"] }]));
    assert.deepEqual([t.isTest, t.fields.first_name], [true, "Test"]);
    assert.equal(parseLeadgenPayload({ entry: [{ changes: [{ field: "feed", value: {} }] }] }).length, 0);
  });

  test("Page tokens are sealed at rest and opened only with CREDENTIALS_KEY", async () => {
    const row = (await db.pool.query("SELECT * FROM lead_ads_pages WHERE page_id = 'page1'")).rows[0];
    assert.equal("page_token" in row, false);
    assert.match(row.page_token_enc, /^v1\./);
    assert.ok(!row.page_token_enc.includes("PAGE_TOKEN"));
    assert.equal(createSecretBox(TOKEN_KEY).open(row.page_token_enc), "PAGE_TOKEN");
    await assert.rejects(db.pool.query("UPDATE lead_ads_pages SET page_token_enc = 'PAGE_TOKEN' WHERE page_id = 'page1'"), /lead_ads_pages_token_sealed/);
  });

  test("verification and signatures", async () => {
    const ok = await app.inject({ method: "GET", url: "/hooks/meta/leadgen?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345" });
    assert.deepEqual([ok.statusCode, ok.body], [200, "12345"]);
    assert.equal((await app.inject({ method: "GET", url: "/hooks/meta/leadgen?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1" })).statusCode, 403);
    assert.equal((await post(leadPayload("L0"), "sha256=" + "0".repeat(64))).statusCode, 403);
    assert.equal(await lead("L0"), undefined);
  });

  test("a lead becomes a contact (first form: settings created from Graph), once; lead_ad.saved event", async () => {
    graphLeads.set("L1", { id: "L1", form_id: "lf1", platform: "ig", created_time: "2026-11-29T08:00:00+0000", ad_name: "Ad 1", campaign_name: "Spring", field_data: [{ name: "full_name", values: ["Meera Shah"] }, { name: "email", values: ["meera@x.test"] }, { name: "budget", values: ["High"] }] });
    const r = await post(leadPayload("L1"));
    assert.deepEqual([r.statusCode, r.body], [200, "EVENT_RECEIVED"]);
    const l = await lead("L1");
    assert.equal(l.status, "saved", l.error);
    assert.deepEqual([l.platform, l.form_name, l.contact_created, l.campaign_name], ["instagram", "Spring offer", true, "Spring"]);
    const [c] = await contactsByEmail("meera@x.test");
    assert.deepEqual([c.first_name, c.source, c.created_source, c.tags, c.extra.attribution.platform], ["Meera", "Instagram Lead Ad", "facebook_lead_ads", ["Spring offer"], "instagram"]);
    assert.ok(graphCalls.some((g) => g[0] === "lead" && g[2] === "PAGE_TOKEN"));
    assert.deepEqual(await topics("L1"), ["lead_ad.saved"]);
    assert.deepEqual(await topics(c.id), ["contact.created"]);
    const act = (await db.pool.query("SELECT * FROM contact_activities WHERE id = 'leadads_L1'")).rows[0];
    assert.equal(act.type, "lead_ad");
    assert.match(act.body, /Budget\?: High/);
    await post(leadPayload("L1"));
    assert.equal((await contactsByEmail("meera@x.test")).length, 1);
    assert.deepEqual(await topics("L1"), ["lead_ad.saved"], "a second delivery changes nothing");
  });

  test("a form with a pipeline also creates the opportunity; existing contact updated; disabled forms skip", async () => {
    graphLeads.set("L2", { id: "L2", form_id: "lf2", field_data: [{ name: "full_name", values: ["Meera S"] }, { name: "email", values: ["MEERA@x.test"] }, { name: "budget", values: ["50k"] }, { name: "interest", values: ["Solar"] }] });
    await post(leadPayload("L2", "page1", "lf2"));
    const l = await lead("L2");
    assert.equal(l.status, "saved", l.error);
    assert.equal(l.contact_created, false);
    assert.equal(l.opportunity_id, "leadads_L2");
    const d = (await db.pool.query("SELECT * FROM deals WHERE id = 'leadads_L2'")).rows[0];
    assert.deepEqual([d.pipeline_id, d.stage_id, d.source, d.created_via, d.contact_id], ["S1_hot", "hot_contacted", "Facebook Lead Ad", "facebook_lead_ads", l.contact_id]);
    const [c] = await contactsByEmail("meera@x.test");
    assert.deepEqual([c.last_name, c.custom_fields.cfLeadBudget, c.tags], ["S", "50k", ["Spring offer", "FB", "Solar"]]);
    graphLeads.set("L3", { id: "L3", form_id: "lf3", field_data: [{ name: "email", values: ["skip@x.test"] }] });
    await post(leadPayload("L3", "page1", "lf3"));
    assert.equal((await lead("L3")).status, "skipped");
    await post(leadPayload("L4", "unknownPage"));
    assert.equal(await lead("L4"), undefined, "no connection: nothing recorded");
  });

  test("Graph errors: retryable ones back off and the sweep retries; others stop", async () => {
    graphLeads.set("L5", new GraphError("Temporary", { code: 2, retryable: true }));
    await post(leadPayload("L5"));
    let l = await lead("L5");
    assert.deepEqual([l.status, l.attempts, l.error_code], ["error", 1, "2"]);
    assert.ok(l.next_retry_at > new Date(Date.now() + 60 * 1000), "2 minutes later");
    graphLeads.set("L5", { id: "L5", form_id: "lf1", field_data: [{ name: "email", values: ["late@x.test"] }] });
    await db.pool.query("UPDATE lead_ads_leads SET next_retry_at = now() - interval '1 second' WHERE leadgen_id = 'L5'");
    const s = await sweepLeads(db.pool, { config: leadAds, graph });
    assert.equal(s.processed, 1);
    l = await lead("L5");
    assert.deepEqual([l.status, l.attempts, l.next_retry_at], ["saved", 2, null]);
    graphLeads.set("L6", new GraphError("Invalid token", { code: 190, retryable: false }));
    await post(leadPayload("L6"));
    l = await lead("L6");
    assert.deepEqual([l.status, l.next_retry_at], ["error", null]);
    assert.match((await db.pool.query("SELECT leads_error FROM lead_ads_pages WHERE page_id = 'page1'")).rows[0].leads_error, /Reconnect/);
  });
});
