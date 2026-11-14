/** Sites: public form submit (contact upsert, spam protection, tenancy) and publish / public page / tracking. */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

const mails = [];
let limitHits = {};
let limitMax = Infinity;
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
stub("../src/lib/rateLimit.js", {
  enforceRateLimit: async (bucket, key) => {
    const k = `${bucket}:${key}`;
    limitHits[k] = (limitHits[k] || 0) + 1;
    if (limitHits[k] > limitMax) { const e = new Error("slow down"); e.code = "resource-exhausted"; throw e; }
  },
});
stub("../src/email.js", { sendEmailInternal: async (m) => { mails.push(m); return { ok: true }; } });

const { _internal: api } = require("../src/sites/api");

const FORM = {
  sub_account_id: "s1",
  name: "Contact us",
  status: "active",
  steps: [{ id: "st1", fields: [
    { id: "name", type: "text", label: "Name", required: true, map_to: "full_name" },
    { id: "email", type: "email", label: "Email", required: true, map_to: "email" },
    { id: "budget", type: "dropdown", label: "Budget", options: ["Low", "High"], map_to: "cf:cf1" },
  ] }],
  settings: { tags: ["website lead"], notify_emails: ["staff@agency.com"], on_submit: { type: "message", message: "Thanks" } },
};

function seed() {
  store.clear();
  mails.length = 0;
  limitHits = {};
  limitMax = Infinity;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme" });
  store.set("SubAccount/s2", { agency_id: "ag2", name: "Other" });
  store.set("Users/owner", { status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Users/stranger", { status: "active", agency_id: "ag2", role: "agency_owner" });
  store.set("Form/f1", JSON.parse(JSON.stringify(FORM)));
  store.set("Form/draft", { ...JSON.parse(JSON.stringify(FORM)), status: "draft" });
  store.set("CustomField/cf1", { sub_account_id: "s1", field_name: "Budget" });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Old", email: "known@x.com", tags: ["Website Lead"] });
  store.set("Contact/c2", { sub_account_id: "s2", first_name: "Other tenant", email: "new@x.com", tags: [] });
}

const docs = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.split("/")[1], ...v }));

test("submitForm creates a contact in the form's sub-account, a submission and an activity", async () => {
  seed();
  const out = await api.submitFormHandler({
    accountId: "s1", formId: "f1", _t: 5000,
    answers: { name: "Grace Hopper", email: "new@x.com", budget: "High", injected: "x" },
    utm: { utm_source: "google", utm_campaign: "spring" },
    page: { url: "https://acme.com/landing", site_id: "site1", page_id: "p1" },
  }, { ip: "1.2.3.4" });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.deepEqual(out.body.on_submit, { type: "message", message: "Thanks" });
  const contacts = docs("Contact").filter((c) => c.sub_account_id === "s1" && c.email === "new@x.com");
  assert.equal(contacts.length, 1, "new contact created in s1 (the s2 contact with the same email is untouched)");
  const c = contacts[0];
  assert.equal(c.first_name, "Grace");
  assert.equal(c.last_name, "Hopper");
  assert.deepEqual(c.custom_fields, { cf1: "High" });
  assert.deepEqual(c.tags, ["website lead"]);
  assert.equal(c.attribution.utm_source, "google");
  const [sub] = docs("FormSubmission");
  assert.equal(sub.form_id, "f1");
  assert.equal(sub.contact_id, c.id);
  assert.equal(sub.sub_account_id, "s1");
  assert.equal(sub.agency_id, "ag1");
  assert.equal(sub.answers.injected, undefined);
  assert.deepEqual(sub.utm, { utm_source: "google", utm_campaign: "spring" });
  assert.equal(sub.page.url, "https://acme.com/landing");
  const [act] = docs("Activity");
  assert.equal(act.type, "form_submission");
  assert.equal(act.contact_id, c.id);
  assert.equal(store.get("Form/f1").submission_count, 1);
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, ["staff@agency.com"]);
  assert.equal(mails[0].subAccountId, "s1");
});

test("submitForm updates an existing contact by email and merges tags case-insensitively", async () => {
  seed();
  const out = await api.submitFormHandler({ accountId: "s1", formId: "f1", answers: { name: "Known Person", email: "KNOWN@x.com" } }, { ip: "1.1.1.1" });
  assert.equal(out.status, 200);
  const c = store.get("Contact/c1");
  assert.equal(c.first_name, "Known");
  assert.deepEqual(c.tags, ["Website Lead"]);
  assert.equal(docs("Contact").length, 2, "no duplicate contact");
});

test("submitForm rejects invalid answers, wrong tenant and drafts", async () => {
  seed();
  const bad = await api.submitFormHandler({ accountId: "s1", formId: "f1", answers: { email: "x" } }, { ip: "1" });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.errors.name && bad.body.errors.email);
  assert.equal((await api.submitFormHandler({ accountId: "s2", formId: "f1", answers: {} }, { ip: "1" })).status, 404);
  assert.equal((await api.submitFormHandler({ accountId: "s1", formId: "draft", answers: {} }, { ip: "1" })).status, 403);
  assert.equal((await api.submitFormHandler({ accountId: "../x", formId: "f1" }, { ip: "1" })).status, 400);
  assert.equal(docs("FormSubmission").length, 0);
});

test("submitForm: honeypot and too-fast submissions are accepted quietly and store nothing", async () => {
  seed();
  const hp = await api.submitFormHandler({ accountId: "s1", formId: "f1", _hp: "http://spam", answers: { name: "Bot", email: "bot@x.com" } }, { ip: "9" });
  assert.equal(hp.status, 200);
  const fast = await api.submitFormHandler({ accountId: "s1", formId: "f1", _t: 100, answers: { name: "Bot", email: "bot@x.com" } }, { ip: "9" });
  assert.equal(fast.status, 200);
  assert.equal(docs("FormSubmission").length, 0);
  assert.equal(docs("Contact").length, 2);
});

test("submitForm: per-IP rate limit answers 429", async () => {
  seed();
  limitMax = 1;
  const a = await api.submitFormHandler({ accountId: "s1", formId: "f1", answers: { name: "A", email: "a@x.com" } }, { ip: "5" });
  const b = await api.submitFormHandler({ accountId: "s1", formId: "f1", answers: { name: "B", email: "b@x.com" } }, { ip: "5" });
  assert.equal(a.status, 200);
  assert.equal(b.status, 429);
});

test("getPublicForm hides notification emails and refuses other tenants", async () => {
  seed();
  const ok = await api.getPublicForm({ accountId: "s1", formId: "f1" });
  assert.equal(ok.status, 200);
  assert.equal(JSON.stringify(ok.body).includes("staff@agency.com"), false);
  assert.equal((await api.getPublicForm({ accountId: "s2", formId: "f1" })).status, 404);
});

const SITE = {
  sub_account_id: "s1",
  type: "funnel",
  name: "Webinar",
  slug: "webinar",
  theme: { primary: "#ff0000" },
  pages: [
    { id: "p1", name: "Register", slug: "register", seo: { title: "Join" }, sections: [{ id: "h", type: "hero", props: { heading: "Hi", button_link: "next" } }] },
    { id: "p2", name: "Thank you", slug: "thanks", sections: [{ id: "x", type: "script", props: {} }] },
  ],
};

test("publishSite: tenancy, snapshots, slug reservation, public page + dedup tracking", async () => {
  seed();
  store.set("Site/site1", JSON.parse(JSON.stringify(SITE)));
  await assert.rejects(api.publishSiteHandler({ auth: { uid: "stranger" }, data: { accountId: "s1", siteId: "site1" } }), /access/);
  const res = await api.publishSiteHandler({ auth: { uid: "owner" }, data: { accountId: "s1", siteId: "site1" } });
  assert.equal(res.path, "/s/s1/webinar");
  assert.equal(store.get("Site/site1").status, "published");
  const p1 = store.get("SitePage/site1_p1");
  assert.equal(p1.published, true);
  assert.equal(p1.next_page_slug, "thanks");
  assert.equal(store.get("SitePage/site1_p2").sections.length, 0, "unknown section types are dropped");

  const page = await api.getPublicPage({ accountId: "s1", site: "webinar" });
  assert.equal(page.status, 200);
  assert.equal(page.body.page.slug, "register");
  assert.equal(page.body.site.theme.primary, "#ff0000");
  assert.equal((await api.getPublicPage({ accountId: "s1", site: "webinar", page: "thanks" })).body.page.id, "p2");
  assert.equal((await api.getPublicPage({ accountId: "s2", site: "webinar" })).status, 404);

  // A second site cannot take the same slug.
  store.set("Site/site2", { ...JSON.parse(JSON.stringify(SITE)), name: "Copy" });
  await assert.rejects(api.publishSiteHandler({ auth: { uid: "owner" }, data: { accountId: "s1", siteId: "site2" } }), /already uses/);

  // Views are counted once per session.
  assert.equal((await api.trackHandler({ accountId: "s1", siteId: "site1", pageId: "p1", sessionId: "sess1", event: "view" }, { ip: "1" })).body.counted, true);
  assert.equal((await api.trackHandler({ accountId: "s1", siteId: "site1", pageId: "p1", sessionId: "sess1", event: "view" }, { ip: "1" })).body.counted, false);
  assert.equal((await api.trackHandler({ accountId: "s2", siteId: "site1", pageId: "p1", sessionId: "sess2", event: "view" }, { ip: "1" })).body.counted, false);
  assert.equal(store.get("SitePage/site1_p1").views, 1);

  // A form submitted on the page counts as one conversion for that session.
  await api.submitFormHandler({ accountId: "s1", formId: "f1", sessionId: "sess1", answers: { name: "A", email: "a@x.com" }, page: { site_id: "site1", page_id: "p1" } }, { ip: "2" });
  assert.equal(store.get("SitePage/site1_p1").conversions, 1);

  // Unpublish takes it offline.
  await api.unpublishSiteHandler({ auth: { uid: "owner" }, data: { accountId: "s1", siteId: "site1" } });
  assert.equal((await api.getPublicPage({ accountId: "s1", site: "webinar" })).status, 404);
  assert.equal(store.get("Site/site1").status, "draft");
});

test("publishSite refuses legacy external links; custom domains are reserved but not served until verified", async () => {
  seed();
  store.set("Site/old", { sub_account_id: "s1", name: "Old", url: "https://x.com" });
  await assert.rejects(api.publishSiteHandler({ auth: { uid: "owner" }, data: { accountId: "s1", siteId: "old" } }), /External links/);
  store.set("Site/site1", { ...JSON.parse(JSON.stringify(SITE)), domain: { name: "www.acme.com" } });
  await api.publishSiteHandler({ auth: { uid: "owner" }, data: { accountId: "s1", siteId: "site1" } });
  assert.equal(store.get("SiteDomain/www.acme.com").verified, false);
  assert.equal((await api.getPublicPage({ host: "www.acme.com" })).status, 404);
  store.set("SiteDomain/www.acme.com", { ...store.get("SiteDomain/www.acme.com"), verified: true });
  assert.equal((await api.getPublicPage({ host: "www.acme.com" })).status, 200);
});

test("parseBody accepts JSON strings (sendBeacon) and rejects oversized bodies", () => {
  assert.deepEqual(api.parseBody({ body: '{"a":1}' }), { a: 1 });
  assert.equal(api.parseBody({ body: "x".repeat(70000) }), null);
  assert.equal(api.parseBody({ body: "[1]" }), null);
});
