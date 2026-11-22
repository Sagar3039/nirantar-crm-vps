/**
 * Facebook & Instagram Lead Ads (functions/src/leadAds): field mapping, the leadgen webhook (signature, idempotency,
 * dedupe, attribution, activity, opportunity, workflow trigger), failures and the retry sweep, the import of past
 * leads, the leadAds callable (permissions, no tokens to the browser, validation) and the connect-flow changes
 * (extra permissions + `leadgen` subscription only when the platform turned Lead Ads on).
 * In-memory Firestore (helpers/memoryDb); every Graph call goes through the stubbed transport of meta/graph.js;
 * workflow events are caught with automation/emit.setSink.
 * Run: cd functions && node --test test/lead-ads.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const crypto = require("node:crypto");
const { makeDb } = require("./helpers/memoryDb");

const db = makeDb();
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
const F = require("../src/leadAds/fields");
const P = require("../src/leadAds/process");
const LW = require("../src/leadAds/webhook");
const importer = require("../src/leadAds/importer");
const api = require("../src/leadAds/api");
const engine = require("../src/automation/engine");
const emit = require("../src/automation/emit");

// ---- Graph stub ---------------------------------------------------------------------------------
const calls = [];
let routes = [];
graph.setTransport(async (url, init) => {
  const u = new URL(url);
  const call = { url: u, method: init.method || "GET", headers: init.headers || {} };
  calls.push(call);
  const r = routes.find((x) => x.match(call));
  const { status = 200, body = {} } = r ? r.reply(call) : { status: 404, body: { error: { message: "no route", code: 803 } } };
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
});
const route = (method, pathRe, reply) => routes.push({ match: (c) => c.method === method && pathRe.test(c.url.pathname), reply: typeof reply === "function" ? reply : () => reply });
const graphCalls = (re) => calls.filter((c) => re.test(c.url.pathname));

// ---- workflow events ----------------------------------------------------------------------------
const emitted = [];
emit.setSink((events, id) => { emitted.push({ events, id }); return []; });

// ---- fixtures -----------------------------------------------------------------------------------
const SECRET = "0123456789abcdef0123456789abcdef";
const PAGE = "111222333";
const FORM = "900100200";
const LEAD = "5550001";

const get = (p) => db.store.get(p);
const docs = (coll) => [...db.store.entries()].filter(([k]) => k.startsWith(`${coll}/`) && k.split("/").length === 2).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));

function seed({ leadAds = true } = {}) {
  db.store.clear();
  calls.length = 0;
  routes = [];
  emitted.length = 0;
  config.clearConfigCache();
  db.store.set("PlatformSecret/meta", { app_id: "123456789", app_secret: SECRET, verify_token: "verify-token-123", graph_version: "v21.0", lead_ads_enabled: leadAds });
  db.store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme", business_currency: "INR" });
  db.store.set("SubAccount/s2", { agency_id: "ag1", name: "Other" });
  db.store.set("Users/admin1", { role: "sub_account_admin", agency_id: "ag1", assigned_subaccounts: ["s1"], status: "active" });
  db.store.set("Users/staff1", { role: "staff", agency_id: "ag1", assigned_subaccounts: ["s1"], status: "active" });
  db.store.set("Users/admin2", { role: "sub_account_admin", agency_id: "ag1", assigned_subaccounts: ["s2"], status: "active" });
  db.store.set("Users/pa", { role: "platform_admin", status: "active" });
  db.store.set(`MetaConnection/${PAGE}`, {
    sub_account_id: "s1", agency_id: "ag1", page_id: PAGE, page_name: "Acme Page", page_token: "PAGE_TOKEN_SECRET",
    status: "connected", leads_subscribed: true, leads_permission: true, can_advertise: true,
  });
  db.store.set("CustomField/cfBudget", { sub_account_id: "s1", field_name: "Budget", field_type: "text" });
  db.store.set("CustomField/cfOther", { sub_account_id: "s2", field_name: "Not yours", field_type: "text" });
  db.store.set("Pipeline/p1", { sub_account_id: "s1", name: "Sales", stages: [{ id: "st1", name: "New lead" }, { id: "st2", name: "Contacted" }] });
}

const QUESTIONS = [
  { key: "full_name", label: "Full name", type: "FULL_NAME" },
  { key: "email", label: "Email", type: "EMAIL" },
  { key: "phone_number", label: "Phone number", type: "PHONE" },
  { key: "city", label: "City", type: "CITY" },
  { key: "what_is_your_budget?", label: "What is your budget?", type: "CUSTOM", options: [{ key: "a", value: "Under 1 lakh" }] },
  { key: "which_service?", label: "Which service?", type: "CUSTOM" },
];
function leadBody(id = LEAD, overrides = {}) {
  return {
    id,
    created_time: "2026-11-20T10:00:00+0000",
    form_id: FORM,
    ad_id: "777",
    ad_name: "Diwali offer",
    adset_id: "666",
    adset_name: "Mumbai 25-40",
    campaign_id: "555",
    campaign_name: "Festive leads",
    platform: "fb",
    is_organic: false,
    field_data: [
      { name: "full_name", values: ["Priya Sharma"] },
      { name: "email", values: ["Priya.Sharma@Example.com"] },
      { name: "phone_number", values: ["+91 98765 43210"] },
      { name: "city", values: ["Mumbai"] },
      { name: "what_is_your_budget?", values: ["Under 1 lakh"] },
      { name: "which_service?", values: ["SEO"] },
    ],
    ...overrides,
  };
}
function graphLead(body = leadBody()) {
  route("GET", new RegExp(`/v21\\.0/${body.id}$`), (c) => {
    assert.equal(c.headers.Authorization, "Bearer PAGE_TOKEN_SECRET");
    assert.ok(c.url.searchParams.get("appsecret_proof"), "appsecret_proof sent");
    return { body };
  });
}
function graphForm(questions = QUESTIONS, name = "Diwali enquiry") {
  route("GET", new RegExp(`/v21\\.0/${FORM}$`), { body: { id: FORM, name, status: "ACTIVE", questions } });
}
function graphFormList(forms = [{ id: FORM, name: "Diwali enquiry", status: "ACTIVE", leads_count: 3, questions: QUESTIONS }]) {
  route("GET", new RegExp(`/${PAGE}/leadgen_forms$`), { body: { data: forms } });
}

function fakeRes() {
  const res = { statusCode: 200, body: undefined, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.type = () => res;
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.redirect = (c, u) => { res.statusCode = c; res.redirectedTo = u; return res; };
  return res;
}
const leadgenPayload = (leadgenId = LEAD, extra = {}) => ({
  object: "page",
  entry: [{ id: PAGE, time: Math.floor(Date.now() / 1000), changes: [{ field: "leadgen", value: { leadgen_id: leadgenId, page_id: PAGE, form_id: FORM, ad_id: "777", adgroup_id: "666", created_time: 1763632800, ...extra } }] }],
});
function signed(payload, secret = SECRET) {
  const raw = Buffer.from(JSON.stringify(payload));
  const sig = `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;
  return { method: "POST", rawBody: raw, headers: { "x-hub-signature-256": sig }, get: (h) => (h.toLowerCase() === "x-hub-signature-256" ? sig : undefined), query: {} };
}
async function post(payload, secret) {
  const res = fakeRes();
  await webhook.handleWebhookRequest(signed(payload, secret), res);
  return res;
}
const callApi = (uid, data) => api.leadAds.run({ auth: { uid, token: {} }, data });

// ================================================================= field mapping (pure)

test("fields: standard questions map themselves; custom questions are not saved unless mapped", () => {
  assert.equal(F.defaultTarget({ key: "full_name", type: "FULL_NAME" }), "full_name");
  assert.equal(F.defaultTarget({ key: "phone_number" }), "phone");
  assert.equal(F.defaultTarget({ key: "work_email", type: "WORK_EMAIL" }), "email");
  assert.equal(F.defaultTarget({ key: "zip_code" }), "postal_code");
  assert.equal(F.defaultTarget({ key: "what_is_your_budget?", type: "CUSTOM" }), "");
  assert.equal(F.targetFor("email", { email: "" }, { key: "email", type: "EMAIL" }), "", "an explicit 'don't save' wins");
  assert.equal(F.targetFor("email", { email: "bogus" }, { key: "email", type: "EMAIL" }), "email", "an invalid target falls back to the default");
  assert.ok(F.isValidTarget("custom:cfBudget") && F.isValidTarget("tag") && F.isValidTarget(""));
  assert.ok(!F.isValidTarget("custom:../x") && !F.isValidTarget("owner_uid") && !F.isValidTarget("sub_account_id"));
});

test("fields: contactPatch maps names, email, phone, city, custom fields, tags and keeps every answer", () => {
  const rows = F.parseFieldData(leadBody().field_data);
  const patch = F.contactPatch(rows, {
    mapping: { "what_is_your_budget?": "custom:cfBudget", "which_service?": "tag" },
    questions: F.normalizeQuestions(QUESTIONS),
    customFieldIds: new Set(["cfBudget"]),
  });
  assert.deepStrictEqual(patch.fields, { first_name: "Priya", last_name: "Sharma", city: "Mumbai" });
  assert.equal(patch.email, "priya.sharma@example.com");
  assert.equal(patch.phone, "+919876543210");
  assert.deepStrictEqual(patch.custom, { cfBudget: "Under 1 lakh" });
  assert.deepStrictEqual(patch.tags, ["SEO"]);
  assert.equal(patch.isTest, false);
  assert.equal(patch.answers["which_service?"], "SEO");
  assert.deepStrictEqual(patch.labelled.map((r) => r.label), ["Full name", "Email", "Phone number", "City", "What is your budget?", "Which service?"]);

  // a custom field of another sub-account is ignored, even when mapped
  const other = F.contactPatch(rows, { mapping: { "what_is_your_budget?": "custom:cfOther" }, customFieldIds: new Set(["cfBudget"]) });
  assert.deepStrictEqual(other.custom, {});
  // explicit first / last name beat the split full name; bad email and phone are dropped; MM/DD/YYYY birthday -> ISO
  const p2 = F.contactPatch(F.parseFieldData([
    { name: "full_name", values: ["A B C"] }, { name: "first_name", values: ["Asha"] }, { name: "email", values: ["not-an-email"] },
    { name: "phone_number", values: ["12"] }, { name: "date_of_birth", values: ["02/29/1992"] }, { name: "dob2", values: ["02/30/1992"] },
  ]), { mapping: { dob2: "date_of_birth" } });
  assert.equal(p2.fields.first_name, "Asha");
  assert.equal(p2.fields.last_name, "B C");
  assert.equal(p2.email, "");
  assert.equal(p2.phone, "");
  assert.equal(p2.fields.date_of_birth, "1992-02-29");
});

test("fields: Lead Ads Testing Tool placeholders flag the lead as a test and are not written to fields", () => {
  const patch = F.contactPatch(F.parseFieldData([
    { name: "full_name", values: ["<test lead: dummy data for full_name>"] },
    { name: "email", values: ["test@meta.com"] },
    { name: "phone_number", values: ["<test lead: dummy data for phone_number>"] },
    { name: "city", values: ["<test lead: dummy data for city>"] },
  ]));
  assert.equal(patch.isTest, true);
  assert.equal(patch.fields.first_name, "Test");
  assert.equal(patch.fields.last_name, "lead");
  assert.equal(patch.email, "test@meta.com");
  assert.equal(patch.phone, "");
  assert.equal(patch.fields.city, undefined);
  assert.match(patch.answers.city, /dummy data/, "the raw answer is still kept for the activity");
});

test("fields: cleanMapping keeps known questions and valid targets only; helpers", () => {
  const qs = F.normalizeQuestions(QUESTIONS);
  const m = F.cleanMapping({ email: "email", "which_service?": "tag", city: "custom:cfOther", nope: "email", full_name: "owner_uid", "what_is_your_budget?": "custom:cfBudget" }, { questions: qs, customFieldIds: new Set(["cfBudget"]) });
  assert.deepStrictEqual(m, { email: "email", "which_service?": "tag", "what_is_your_budget?": "custom:cfBudget" });
  assert.deepStrictEqual(F.customIdsIn({ a: "custom:x1", b: "tag", c: "custom:x1" }), ["x1"]);
  assert.equal(F.platformOf({ platform: "ig" }), "instagram");
  assert.equal(F.platformOf({}), "facebook");
  assert.equal(F.leadTimeIso("2026-11-20T10:00:00+0000"), "2026-11-20T10:00:00.000Z");
  assert.equal(F.leadTimeIso(1763632800), "2025-11-20T10:00:00.000Z");
  assert.equal(F.leadTimeIso("garbage"), null);
  assert.match(F.activityText([{ label: "City", value: "Pune" }], { form_name: "F1", campaign_name: "C1", ad_id: "9" }), /^City: Pune\n\nForm: F1 · Campaign: C1 · Ad ID: 9$/);
});

// ================================================================= webhook

test("webhook: a leadgen change with a bad signature is refused and writes nothing", async () => {
  seed();
  const res = await post(leadgenPayload(), "wrong-secret-wrong-secret-wrong-1");
  assert.equal(res.statusCode, 403);
  assert.equal(docs("LeadAdsLead").length, 0);
  assert.equal(docs("Contact").length, 0);
  assert.equal(calls.length, 0);
});

test("webhook: a new lead becomes a contact with mapped fields, form tag, attribution, activity and the workflow trigger", async () => {
  seed();
  graphLead();
  graphForm();
  const res = await post(leadgenPayload());
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, "EVENT_RECEIVED");

  const [contact] = docs("Contact");
  assert.ok(contact, "contact created");
  assert.equal(contact.sub_account_id, "s1");
  assert.equal(contact.agency_id, "ag1");
  assert.equal(contact.first_name, "Priya");
  assert.equal(contact.last_name, "Sharma");
  assert.equal(contact.email, "priya.sharma@example.com");
  assert.equal(contact.phone, "+919876543210");
  assert.equal(contact.city, "Mumbai");
  assert.equal(contact.source, "Facebook Lead Ad");
  assert.equal(contact.created_source, "facebook_lead_ads");
  assert.equal(contact.last_activity_type, "lead_ad");
  assert.ok(Date.parse(contact.last_activity_at) > 0);
  assert.deepStrictEqual(contact.tags, ["Diwali enquiry"], "tagged with the form name by default");
  assert.deepStrictEqual(
    [contact.attribution.form_id, contact.attribution.ad_id, contact.attribution.campaign_id, contact.attribution.campaign_name, contact.attribution.leadgen_id],
    [FORM, "777", "555", "Festive leads", LEAD],
  );
  assert.equal(contact.skip_automation, undefined, "live leads start workflows");

  const act = get(`Activity/leadads_${LEAD}`);
  assert.equal(act.type, "lead_ad");
  assert.equal(act.contact_id, contact.id);
  assert.equal(act.title, "Facebook lead: Diwali enquiry");
  assert.match(act.description, /What is your budget\?: Under 1 lakh/);
  assert.match(act.description, /Campaign: Festive leads/);
  assert.equal(act.created_date, "2026-11-20T10:00:00.000Z");

  const lead = get(`LeadAdsLead/${LEAD}`);
  assert.equal(lead.status, "saved");
  assert.equal(lead.contact_id, contact.id);
  assert.equal(lead.contact_created, true);
  assert.equal(lead.form_name, "Diwali enquiry");
  assert.equal(lead.next_retry_ms, null);
  assert.ok(!JSON.stringify(lead).includes("Priya.Sharma@"), "the lead log holds no answers");

  const form = get(`LeadAdsForm/${PAGE}_${FORM}`);
  assert.equal(form.sub_account_id, "s1");
  assert.equal(form.questions.length, 6);
  assert.ok(form.last_lead_at);
  assert.ok(get(`MetaConnection/${PAGE}`).leads_last_at);

  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].id, `facebook_lead_${LEAD}`);
  const ev = emitted[0].events[0];
  assert.deepStrictEqual([ev.type, ev.subAccountId, ev.contactId, ev.recordId], ["facebook_lead_form_submitted", "s1", contact.id, LEAD]);
  assert.equal(ev.payload.form_id, FORM);
  assert.equal(ev.payload.page_id, PAGE);
  assert.equal(ev.payload.platform, "facebook");
  assert.equal(ev.payload.answers["which_service?"], "SEO");
});

test("webhook: idempotent per leadgen_id - a redelivered lead is saved once and fires the trigger once", async () => {
  seed();
  graphLead();
  graphForm();
  await post(leadgenPayload());
  await post(leadgenPayload());
  await post(leadgenPayload());
  assert.equal(docs("Contact").length, 1);
  assert.equal(docs("Activity").length, 1);
  assert.equal(emitted.length, 1);
  assert.equal(graphCalls(new RegExp(`/${LEAD}$`)).length, 1, "the lead is read from Facebook once");
  // two deliveries racing: one claims, the other sees it in progress
  seed();
  graphLead();
  graphForm();
  const outcomes = await Promise.all([post(leadgenPayload()), post(leadgenPayload())]);
  assert.ok(outcomes.every((r) => r.statusCode === 200));
  assert.equal(docs("Contact").length, 1);
  assert.equal(emitted.length, 1);
});

test("dedupe: an existing contact with the same email (any case) or phone (any stored spelling) is updated, not duplicated", async () => {
  seed();
  db.store.set("Contact/old1", { sub_account_id: "s1", first_name: "P", email: "priya.sharma@example.com", phone: "+91 11111 11111", tags: ["VIP"], attribution: { source: "website" } });
  db.store.set("Contact/other", { sub_account_id: "s2", first_name: "Same email elsewhere", email: "priya.sharma@example.com" });
  graphLead();
  graphForm();
  await post(leadgenPayload());
  assert.equal(docs("Contact").length, 2, "no new contact");
  const c = get("Contact/old1");
  assert.equal(c.first_name, "Priya");
  assert.equal(c.phone, "+91 11111 11111", "identity fields are never overwritten");
  assert.deepStrictEqual(c.tags, ["VIP", "Diwali enquiry"]);
  assert.deepStrictEqual(c.attribution, { source: "website" }, "first-touch attribution kept");
  assert.equal(c.last_activity_type, "lead_ad", "an existing contact's last activity moves to the lead");
  assert.equal(get("Contact/other").first_name, "Same email elsewhere", "other sub-accounts untouched");
  assert.equal(get("Contact/other").last_activity_at, undefined);
  assert.equal(get(`LeadAdsLead/${LEAD}`).contact_created, false);

  // matched by phone: stored as a 10-digit national number, or exactly as the lead typed it
  for (const stored of ["9876543210", "+91 98765 43210", "+91 9876543210"]) {
    seed();
    db.store.set("Contact/byPhone", { sub_account_id: "s1", first_name: "Old", email: "", phone: stored });
    graphLead(leadBody(LEAD, { field_data: [{ name: "full_name", values: ["Ravi K"] }, { name: "phone_number", values: ["+91 98765 43210"] }] }));
    graphForm();
    await post(leadgenPayload());
    assert.equal(docs("Contact").length, 1, stored);
    assert.equal(get("Contact/byPhone").first_name, "Ravi", stored);
  }

  // an email stored exactly as the lead typed it (mixed case); existing tags are kept as they are
  seed();
  const longTag = "A tag written by hand that is longer than sixty characters, kept as it is";
  db.store.set("Contact/mixed", { sub_account_id: "s1", first_name: "P", email: "Priya.Sharma@Example.com", tags: [longTag, "diwali ENQUIRY"] });
  graphLead();
  graphForm();
  await post(leadgenPayload());
  assert.equal(docs("Contact").length, 1);
  assert.equal(get("Contact/mixed").first_name, "Priya");
  assert.deepStrictEqual(get("Contact/mixed").tags, [longTag, "diwali ENQUIRY"], "no case-duplicate, nothing truncated");
});

test("form settings: custom field + tag mapping, extra tags and an opportunity in the chosen stage (once per contact)", async () => {
  seed();
  db.store.set(`LeadAdsForm/${PAGE}_${FORM}`, {
    sub_account_id: "s1", page_id: PAGE, form_id: FORM, form_name: "Diwali enquiry", questions: F.normalizeQuestions(QUESTIONS),
    mapping: { "what_is_your_budget?": "custom:cfBudget", "which_service?": "tag", city: "" }, tags: ["Facebook", "Diwali"],
    pipeline_id: "p1", stage_id: "st2", enabled: true, configured: true,
  });
  graphLead();
  await post(leadgenPayload());
  const [c] = docs("Contact");
  assert.deepStrictEqual(c.custom_fields, { cfBudget: "Under 1 lakh" });
  assert.deepStrictEqual(c.tags, ["Facebook", "Diwali", "SEO"]);
  assert.equal(c.city, undefined, "a question mapped to 'don't save' is not saved");
  const deal = get(`Deal/leadads_${LEAD}`);
  assert.ok(deal, "opportunity created");
  assert.deepStrictEqual([deal.pipeline_id, deal.stage_id, deal.stage, deal.status, deal.contact_id, deal.currency], ["p1", "st2", "Contacted", "open", c.id, "INR"]);
  assert.equal(deal.title, "Priya Sharma");
  assert.equal(get(`LeadAdsLead/${LEAD}`).opportunity_id, `leadads_${LEAD}`);
  assert.equal(graphCalls(new RegExp(`/${FORM}$`)).length, 0, "saved questions are reused");

  // a second lead from the same person: no second open opportunity in that pipeline
  graphLead(leadBody("5550002"));
  await post(leadgenPayload("5550002"));
  assert.equal(docs("Deal").length, 1);
  assert.match(get("Activity/leadads_5550002").description, /already has an open opportunity/);
});

test("a form turned off: its leads are logged as skipped and create nothing", async () => {
  seed();
  db.store.set(`LeadAdsForm/${PAGE}_${FORM}`, { sub_account_id: "s1", page_id: PAGE, form_id: FORM, form_name: "Old form", questions: F.normalizeQuestions(QUESTIONS), mapping: {}, tags: [], enabled: false });
  graphLead();
  await post(leadgenPayload());
  assert.equal(docs("Contact").length, 0);
  assert.equal(get(`LeadAdsLead/${LEAD}`).status, "skipped");
  assert.equal(emitted.length, 0);
});

test("fail closed: Lead Ads off for the platform, unknown Pages and bad ids are ignored", async () => {
  seed({ leadAds: false });
  graphLead();
  graphForm();
  const out = await webhook.processPayload(leadgenPayload(), await config.loadAppConfig({ fresh: true }));
  assert.equal(out.lead_ads_off, 1);
  assert.equal(docs("LeadAdsLead").length, 0);
  assert.equal(calls.length, 0);

  seed();
  const cfg = await config.loadAppConfig({ fresh: true });
  const unknown = await webhook.processPayload({ object: "page", entry: [{ id: "999", changes: [{ field: "leadgen", value: { leadgen_id: "1", page_id: "999" } }] }] }, cfg);
  assert.equal(unknown.lead_no_connection, 1);
  const bad = await webhook.processPayload({ object: "page", entry: [{ id: PAGE, changes: [{ field: "leadgen", value: { leadgen_id: "../x", page_id: PAGE } }] }] }, cfg);
  assert.equal(bad.lead_invalid, 1);
  assert.equal(docs("LeadAdsLead").length, 0);
  // Messenger events in the same body still work (the leadgen part is additive)
  assert.deepStrictEqual(LW.leadgenChanges({ object: "instagram", entry: [{ changes: [{ field: "leadgen", value: {} }] }] }), []);
});

test("failures: a Graph timeout is retried by the sweep; an expired token waits for a reconnect", async () => {
  seed();
  route("GET", new RegExp(`/${LEAD}$`), { status: 500, body: { error: { message: "Service temporarily unavailable", code: 2 } } });
  await post(leadgenPayload());
  let lead = get(`LeadAdsLead/${LEAD}`);
  assert.equal(lead.status, "error");
  assert.equal(lead.attempts, 1);
  assert.ok(typeof lead.next_retry_ms === "number", "a retry is scheduled");
  assert.equal(docs("Contact").length, 0);

  // the sweep picks it up once it is due
  routes = [];
  graphLead();
  graphForm();
  db.store.set(`LeadAdsLead/${LEAD}`, { ...lead, next_retry_ms: Date.now() - 1000 });
  const out = await importer.sweep({ budgetMs: 10000 });
  assert.equal(out.leads.lead_saved_new_contact, 1);
  lead = get(`LeadAdsLead/${LEAD}`);
  assert.equal(lead.status, "saved");
  assert.equal(lead.attempts, 2);
  assert.equal(docs("Contact").length, 1);

  // token expired: no automatic retry, the Page shows what to do
  seed();
  route("GET", new RegExp(`/${LEAD}$`), { status: 400, body: { error: { message: "Session has expired", code: 190 } } });
  await post(leadgenPayload());
  lead = get(`LeadAdsLead/${LEAD}`);
  assert.equal(lead.status, "error");
  assert.equal(lead.next_retry_ms, null);
  assert.match(lead.error, /Reconnect/);
  assert.match(get(`MetaConnection/${PAGE}`).leads_error, /expired/);

  // after a reconnect, Retry (admins only) saves it
  routes = [];
  graphLead();
  graphForm();
  await assert.rejects(callApi("staff1", { action: "retry", accountId: "s1" }), /sub-account admin/);
  const r = await callApi("admin1", { action: "retry", accountId: "s1" });
  assert.deepStrictEqual([r.retried, r.saved, r.failed], [1, 1, 0]);
  assert.equal(get(`LeadAdsLead/${LEAD}`).status, "saved");
});

test("a retry after the contact was written but before the lead was marked saved reuses that contact", async () => {
  seed();
  graphLead(leadBody(LEAD, { field_data: [{ name: "which_service?", values: ["Ads"] }] })); // no email / phone to dedupe on
  graphForm();
  const conn = { id: PAGE, ...get(`MetaConnection/${PAGE}`) };
  const cfg = await config.loadAppConfig({ fresh: true });
  let boom = true;
  const flakyEmit = async () => { if (boom) { boom = false; throw new Error("emit crashed"); } };
  assert.equal(await P.processLead({ conn, cfg, leadgenId: LEAD, emit: flakyEmit }), "lead_error");
  assert.equal(docs("Contact").length, 1);
  assert.equal(typeof get(`LeadAdsLead/${LEAD}`).next_retry_ms, "number", "an unexpected error is retried by the sweep");
  assert.equal(await P.processLead({ conn, cfg, leadgenId: LEAD, emit: flakyEmit }), "lead_saved");
  assert.equal(docs("Contact").length, 1, "the checkpointed contact is reused");
  assert.equal(get(`LeadAdsLead/${LEAD}`).contact_created, true);
});

test("out of time: the webhook only records the lead and the sweep finishes it", async () => {
  seed();
  graphLead();
  graphForm();
  const cfg = await config.loadAppConfig({ fresh: true });
  const out = await LW.processLeadgen(leadgenPayload(), cfg, { stopAt: Date.now() - 1 });
  assert.equal(out.lead_queued, 1);
  const rec = get(`LeadAdsLead/${LEAD}`);
  assert.equal(rec.status, "received");
  assert.equal(rec.form_id, FORM);
  db.store.set(`LeadAdsLead/${LEAD}`, { ...rec, next_retry_ms: Date.now() - 1 });
  await importer.sweep({ budgetMs: 10000 });
  assert.equal(get(`LeadAdsLead/${LEAD}`).status, "saved");
  assert.equal(docs("Contact").length, 1);
  assert.equal(emitted.length, 1);
});

test("Lead Ads Testing Tool leads flow end to end and are flagged as tests", async () => {
  seed();
  graphLead(leadBody(LEAD, {
    ad_id: undefined, campaign_id: undefined, campaign_name: undefined, ad_name: undefined, adset_name: undefined, adset_id: undefined,
    field_data: [{ name: "full_name", values: ["<test lead: dummy data for full_name>"] }, { name: "email", values: ["test@meta.com"] }, { name: "phone_number", values: ["<test lead: dummy data for phone_number>"] }],
  }));
  graphForm();
  await post(leadgenPayload(LEAD, { ad_id: undefined, adgroup_id: undefined }));
  const [c] = docs("Contact");
  assert.equal(c.email, "test@meta.com");
  assert.equal(c.first_name, "Test");
  assert.equal(c.phone, "");
  assert.equal(get(`LeadAdsLead/${LEAD}`).is_test, true);
  assert.match(get(`Activity/leadads_${LEAD}`).title, /^Test lead: /);
  assert.equal(emitted.length, 1, "test leads start workflows, so a workflow can be tested too");
  assert.equal(emitted[0].events[0].payload.is_test, true);
});

// ================================================================= workflow trigger

test("engine: 'Facebook lead form submitted' is a backend trigger filtered by page, form and platform", () => {
  assert.ok(engine.VALID_TRIGGERS.has("facebook_lead_form_submitted"));
  assert.equal(P.TRIGGER_TYPE, engine.TRIGGER_TYPES.FACEBOOK_LEAD_FORM_SUBMITTED);
  const ev = { type: "facebook_lead_form_submitted", payload: { page_id: PAGE, form_id: FORM, platform: "instagram" } };
  assert.ok(engine.triggerMatches({ type: "facebook_lead_form_submitted", config: {} }, ev));
  assert.ok(engine.triggerMatches({ type: "facebook_lead_form_submitted", config: { page_id: PAGE, form_id: FORM, platform: "instagram" } }, ev));
  assert.ok(!engine.triggerMatches({ type: "facebook_lead_form_submitted", config: { form_id: "other" } }, ev));
  assert.ok(!engine.triggerMatches({ type: "facebook_lead_form_submitted", config: { page_id: "other" } }, ev));
  assert.ok(!engine.triggerMatches({ type: "facebook_lead_form_submitted", config: { platform: "facebook" } }, ev));
  assert.ok(!engine.triggerMatches({ type: "form_submitted", config: {} }, ev));
  // {{trigger.*}} merge tags reach the answers
  const tags = engine.flattenTriggerPayload({ form_name: "Diwali enquiry", answers: { "which_service?": "SEO" } }, "facebook_lead_form_submitted");
  assert.equal(tags["trigger.form_name"], "Diwali enquiry");
  assert.equal(tags["trigger.answers.which_service?"], "SEO");
});

// ================================================================= import (backfill)

test("import: last N days, paged, stops at older leads, idempotent, no workflows unless asked", async () => {
  seed();
  graphForm();
  const now = Date.now();
  const iso = (daysAgo) => new Date(now - daysAgo * 86400000).toISOString().replace(/\.\d{3}Z$/, "+0000");
  const page1 = [leadBody("6001", { created_time: iso(1) }), leadBody("6002", { created_time: iso(2), field_data: [{ name: "email", values: ["second@example.com"] }] })];
  const page2 = [leadBody("6003", { created_time: iso(5), field_data: [{ name: "email", values: ["third@example.com"] }] }), leadBody("6004", { created_time: iso(40), field_data: [{ name: "email", values: ["old@example.com"] }] })];
  route("GET", new RegExp(`/${FORM}/leads$`), (c) => {
    assert.ok(JSON.parse(c.url.searchParams.get("filtering"))[0].field === "time_created");
    return c.url.searchParams.get("after") === "CUR2"
      ? { body: { data: page2 } }
      : { body: { data: page1, paging: { cursors: { after: "CUR2" }, next: "https://graph.facebook.com/next" } } };
  });
  await assert.rejects(callApi("staff1", { action: "import", accountId: "s1", pageId: PAGE, formId: FORM, days: 30 }), /sub-account admin/);
  const r = await callApi("admin1", { action: "import", accountId: "s1", pageId: PAGE, formId: FORM, days: 30 });
  assert.equal(r.import.status, "done");
  assert.deepStrictEqual([r.import.imported, r.import.already, r.import.failed], [3, 0, 0]);
  assert.equal(docs("Contact").length, 3, "the 40-day-old lead is outside the window");
  for (const c of docs("Contact")) {
    assert.equal(c.created_source, "import");
    assert.equal(c.skip_automation, true);
    assert.deepStrictEqual(c.tags, ["Diwali enquiry"], "an import before any lead still tags with the form name");
  }
  assert.equal(emitted.length, 0, "no workflows for imported leads by default");
  assert.equal(get(`LeadAdsLead/6001`).source, "import");
  assert.equal(graphCalls(/\/6001$/).length, 0, "the import has the lead data already");
  const form = get(`LeadAdsForm/${PAGE}_${FORM}`);
  assert.equal(form.import_next_ms, null);
  assert.equal(form.import.lease_until_ms, 0);

  // run it again: nothing new, nothing doubled
  const again = await callApi("admin1", { action: "import", accountId: "s1", pageId: PAGE, formId: FORM, days: 30, runWorkflows: true });
  assert.deepStrictEqual([again.import.imported, again.import.already], [0, 3]);
  assert.equal(docs("Contact").length, 3);
  assert.equal(emitted.length, 0);
});

test("import with workflows: imported leads fire the trigger; days are capped at 90", async () => {
  seed();
  graphForm();
  route("GET", new RegExp(`/${FORM}/leads$`), { body: { data: [leadBody("7001", { created_time: new Date().toISOString() })] } });
  const state = await importer.startImport({ conn: { id: PAGE, ...get(`MetaConnection/${PAGE}`) }, formId: FORM, days: 365, runWorkflows: true, uid: "admin1" });
  assert.equal(state.days, 90);
  const r = await callApi("admin1", { action: "import", accountId: "s1", pageId: PAGE, formId: FORM, continue: true });
  assert.equal(r.import.imported, 1);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].events[0].payload.source, "import");
  assert.equal(docs("Contact")[0].skip_automation, undefined);
});

// ================================================================= callable

test("callable: status shows Pages, forms and recent leads - names only, never tokens", async () => {
  seed();
  graphLead();
  graphForm();
  await post(leadgenPayload());
  db.store.set("MetaConnection/444", { sub_account_id: "s1", page_id: "444", page_name: "Old Page", page_token: "OLD_PAGE_TOKEN_SECRET", status: "connected" });
  const s = await callApi("staff1", { action: "status", accountId: "s1" });
  assert.equal(s.appConfigured, true);
  assert.equal(s.leadAdsEnabled, true);
  assert.equal(s.canManage, false);
  const byId = Object.fromEntries(s.pages.map((p) => [p.page_id, p]));
  assert.equal(byId[PAGE].lead_state, "receiving");
  assert.ok(byId[PAGE].last_lead_at);
  assert.equal(byId["444"].lead_state, "not_subscribed", "a Page connected before Lead Ads were turned on");
  assert.equal(s.recent.length, 1);
  assert.equal(s.recent[0].contact_name, "Priya Sharma");
  assert.equal(s.recent[0].status, "saved");
  assert.equal(s.forms[0].form_name, "Diwali enquiry");
  assert.ok(!JSON.stringify(s).includes("PAGE_TOKEN_SECRET") && !JSON.stringify(s).includes("OLD_PAGE_TOKEN_SECRET")); // not "T2": ISO times between 20:00 and 23:59 UTC contain it
  assert.equal((await callApi("admin1", { action: "status", accountId: "s1" })).canManage, true);
  await assert.rejects(callApi("admin2", { action: "status", accountId: "s1" }), /permission|access/i);
});

test("callable: forms + saveForm validate the form, the mapping, custom fields and the pipeline", async () => {
  seed();
  graphFormList();
  graphForm();
  const list = await callApi("staff1", { action: "forms", accountId: "s1" });
  assert.equal(list.pages[0].forms[0].form_id, FORM);
  assert.equal(list.pages[0].forms[0].leads_count, 3);
  assert.equal(list.pages[0].forms[0].settings, null);
  const detail = await callApi("staff1", { action: "form", accountId: "s1", pageId: PAGE, formId: FORM });
  assert.equal(detail.targets.email, "email");
  assert.equal(detail.targets["which_service?"], "");
  assert.deepStrictEqual(detail.settings.tags, ["Diwali enquiry"]);

  const base = { action: "saveForm", accountId: "s1", pageId: PAGE, formId: FORM, mapping: { "which_service?": "tag", "what_is_your_budget?": "custom:cfBudget" }, tags: ["FB"], pipeline_id: "p1", stage_id: "st1" };
  await assert.rejects(callApi("staff1", base), /sub-account admin/);
  await assert.rejects(callApi("admin1", { ...base, mapping: { "what_is_your_budget?": "custom:cfOther" } }), /no longer exists/);
  await assert.rejects(callApi("admin1", { ...base, formId: "123123" }), /isn't on this Facebook Page/);
  await assert.rejects(callApi("admin1", { ...base, pipeline_id: "nope" }), /pipeline wasn't found/);
  await assert.rejects(callApi("admin1", { ...base, stage_id: "zz" }), /stage isn't in/);
  await assert.rejects(callApi("admin2", { ...base, accountId: "s2" }), /isn't connected to this sub-account/);
  const saved = await callApi("admin1", { ...base, mapping: { ...base.mapping, unknown_q: "email", email: "owner_uid" } });
  assert.deepStrictEqual(saved.settings.mapping, { "which_service?": "tag", "what_is_your_budget?": "custom:cfBudget" });
  assert.equal(saved.settings.configured, true);
  // clearing a mapping really clears it
  const cleared = await callApi("admin1", { ...base, mapping: { "which_service?": "tag" }, pipeline_id: "" });
  assert.deepStrictEqual(cleared.settings.mapping, { "which_service?": "tag" });
  assert.equal(get(`LeadAdsForm/${PAGE}_${FORM}`).pipeline_id, "");
});

test("callable: enablePage subscribes the Page to leadgen (messages kept); platform settings are platform-admin only", async () => {
  seed();
  db.store.set(`MetaConnection/${PAGE}`, { ...get(`MetaConnection/${PAGE}`), leads_subscribed: false, leads_permission: null });
  route("POST", new RegExp(`/${PAGE}/subscribed_apps$`), (c) => {
    assert.equal(c.url.searchParams.get("subscribed_fields"), "messages,messaging_postbacks,leadgen");
    return { body: { success: true } };
  });
  const r = await callApi("admin1", { action: "enablePage", accountId: "s1", pageId: PAGE });
  assert.equal(r.page.lead_state, "receiving");
  assert.equal(get(`MetaConnection/${PAGE}`).leads_subscribed, true);

  await assert.rejects(callApi("admin1", { action: "saveAppSettings", enabled: false }), /platform admin/);
  const off = await callApi("pa", { action: "saveAppSettings", enabled: false });
  assert.equal(off.lead_ads_enabled, false);
  assert.deepStrictEqual(off.permissions, ["leads_retrieval", "pages_read_engagement", "pages_manage_ads", "ads_management"]);
  assert.equal(get("PlatformSecret/meta").app_secret, SECRET, "the rest of the Meta app config is kept");
  await assert.rejects(callApi("admin1", { action: "forms", accountId: "s1" }), /aren't turned on/);
  const on = await callApi("pa", { action: "saveAppSettings", enabled: true });
  assert.equal(on.lead_ads_enabled, true);
});

// ================================================================= connect flow

test("connect flow: lead permissions requested and leadgen subscribed only when Lead Ads are on; a refusal keeps messages", async () => {
  seed({ leadAds: false });
  db.store.delete(`MetaConnection/${PAGE}`);
  const call = (fn, uid, data) => connect.cloudFunctions[fn].run({ auth: { uid, token: {} }, data, rawRequest: { headers: { origin: "http://localhost:5173" } } });
  let { url } = await call("metaConnectUrl", "admin1", { accountId: "s1" });
  assert.ok(!new URL(url).searchParams.get("scope").includes("leads_retrieval"), "off: Messenger-only scopes");

  seed({ leadAds: true });
  db.store.delete(`MetaConnection/${PAGE}`);
  ({ url } = await call("metaConnectUrl", "admin1", { accountId: "s1" }));
  const scope = new URL(url).searchParams.get("scope").split(",");
  for (const p of ["pages_messaging", "leads_retrieval", "pages_read_engagement", "pages_manage_ads", "ads_management", "pages_manage_metadata"]) assert.ok(scope.includes(p), p);
  const state = new URL(url).searchParams.get("state");

  route("GET", /\/oauth\/access_token$/, (c) => ({ body: { access_token: c.url.searchParams.get("grant_type") === "fb_exchange_token" ? "LONG" : "SHORT" } }));
  route("GET", /\/me\/permissions$/, { body: { data: ["pages_messaging", "leads_retrieval", "pages_read_engagement", "pages_manage_ads", "ads_management"].map((permission) => ({ permission, status: "granted" })) } });
  route("GET", /\/me\/accounts$/, { body: { data: [{ id: PAGE, name: "Acme Page", access_token: "PT1", tasks: ["MANAGE", "ADVERTISE", "MESSAGING"] }] } });
  const res = fakeRes();
  await connect.handleOAuthCallback({ query: { code: "CODE", state } }, res);
  const nonce = new URL(res.redirectedTo).searchParams.get("meta");
  assert.equal(get(`MetaPendingConnect/${nonce}`).leads_permission, true);

  const fields = [];
  route("POST", new RegExp(`/${PAGE}/subscribed_apps$`), (c) => {
    fields.push(c.url.searchParams.get("subscribed_fields"));
    return fields.length === 1 ? { status: 400, body: { error: { message: "Requires leads_retrieval", code: 200 } } } : { body: { success: true } };
  });
  const done = await call("metaConnectPages", "admin1", { accountId: "s1", nonce, pageIds: [PAGE] });
  assert.equal(done.connected.length, 1, "Messenger still connected");
  assert.deepStrictEqual(fields, ["messages,messaging_postbacks,leadgen", "messages,messaging_postbacks"]);
  const conn = get(`MetaConnection/${PAGE}`);
  assert.equal(conn.leads_subscribed, false);
  assert.match(conn.leads_error, /allow every permission/);
  assert.equal(conn.leads_permission, true);
  assert.equal(conn.can_advertise, true);
  assert.equal(api.pageLeadStatus({ id: PAGE, ...conn }).state, "not_subscribed");
});
