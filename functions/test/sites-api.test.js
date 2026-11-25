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
  assert.equal(c.last_activity_type, "form", "a form submission is the contact's last activity");
  assert.equal(c.last_activity_at, c.last_activity, "canonical field and the legacy one agree");
  assert.ok(Date.parse(c.last_activity_at) > 0);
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
  assert.equal(mails[0].to, "staff@agency.com");
  assert.equal(mails[0].subAccountId, "s1");
  assert.deepEqual([mails[0].replyTo, mails[0].category], ["new@x.com", "form"], "a reply goes to the visitor");
  assert.ok(mails[0].text.includes(`/account/s1/contacts/${c.id}`));
});

test("submitForm emails each person on the form's list on their own, escaped, and the submission survives a failed email", async () => {
  seed();
  const form = store.get("Form/f1");
  store.set("Form/f1", { ...form, settings: { ...form.settings, notify_emails: ["a@agency.com", "B@agency.com", "a@agency.com", "nonsense"] } });
  store.set("SubAccount/s1", { ...(store.get("SubAccount/s1") || {}), name: "Acme & Sons", logo_url: "https://cdn.test/l.png" });
  const out = await api.submitFormHandler({ accountId: "s1", formId: "f1", answers: { name: "<img src=x onerror=1>", email: "new@x.com", budget: "High" } }, { ip: "4.4.4.4" });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.deepEqual(mails.map((m) => m.to).sort(), ["a@agency.com", "b@agency.com"]);
  for (const m of mails) {
    assert.equal(m.senderName, "Acme & Sons");
    assert.ok(m.html.includes("Acme &amp; Sons") && m.html.includes("https://cdn.test/l.png") && !m.html.includes("<img src=x"));
  }
});

test("submitForm updates an existing contact by email and merges tags case-insensitively", async () => {
  seed();
  const out = await api.submitFormHandler({ accountId: "s1", formId: "f1", answers: { name: "Known Person", email: "KNOWN@x.com" } }, { ip: "1.1.1.1" });
  assert.equal(out.status, 200);
  const c = store.get("Contact/c1");
  assert.equal(c.first_name, "Known");
  assert.deepEqual(c.tags, ["Website Lead"]);
  assert.equal(c.last_activity_type, "form");
  assert.ok(Date.parse(c.last_activity_at) > 0);

  // A contact whose last activity is already later (clock skew, a newer message) is not moved back.
  store.set("Contact/c1", { ...store.get("Contact/c1"), last_activity_at: "2099-01-01T00:00:00.000Z", last_activity_type: "sms_inbound" });
  await api.submitFormHandler({ accountId: "s1", formId: "f1", answers: { name: "Known Person", email: "known@x.com" } }, { ip: "1.1.1.2" });
  assert.deepEqual([store.get("Contact/c1").last_activity_at, store.get("Contact/c1").last_activity_type], ["2099-01-01T00:00:00.000Z", "sms_inbound"]);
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

test("custom domains answer URL redirects and carry the tracking code; app links do neither", async () => {
  seed();
  store.set("Site/site1", { ...JSON.parse(JSON.stringify(SITE)), domain: { name: "www.acme.com" } });
  await api.publishSiteHandler({ auth: { uid: "owner" }, data: { accountId: "s1", siteId: "site1" } });
  store.set("SiteDomain/www.acme.com", { ...store.get("SiteDomain/www.acme.com"), verified: true });
  store.set("SubAccount/s1", { ...store.get("SubAccount/s1"), external_tracking: { head_html: "<script>window.t=1</script>", body_html: "" } });
  store.set("UrlRedirect/r1", { sub_account_id: "s1", domain: null, path: "/old", target_url: "https://new.example.com/", code: 302, active: true });
  store.set("UrlRedirect/r2", { sub_account_id: "s1", domain: "www.acme.com", path: "/promo", target_url: "https://acme.com/sale", code: 301, active: true });
  store.set("UrlRedirect/r3", { sub_account_id: "s1", domain: "other.com", path: "/gone", target_url: "https://x.com", code: 301, active: true });
  store.set("UrlRedirect/r4", { sub_account_id: "s1", domain: null, path: "/off", target_url: "https://x.com", code: 301, active: false });
  store.set("UrlRedirect/r5", { sub_account_id: "s2", domain: null, path: "/theirs", target_url: "https://x.com", code: 301, active: true });

  assert.deepEqual((await api.getPublicPage({ host: "www.acme.com", page: "old" })).body.redirect, { url: "https://new.example.com/", code: 302 });
  assert.deepEqual((await api.getPublicPage({ host: "www.acme.com", page: "promo" })).body.redirect, { url: "https://acme.com/sale", code: 301 });
  for (const page of ["gone", "off", "theirs"]) assert.equal((await api.getPublicPage({ host: "www.acme.com", page })).body.redirect, undefined);
  const home = await api.getPublicPage({ host: "www.acme.com" });
  assert.equal(home.body.tracking.head_html, "<script>window.t=1</script>");
  const appLink = await api.getPublicPage({ accountId: "s1", site: home.body.site.slug });
  assert.equal(appLink.status, 200);
  assert.equal(appLink.body.tracking, undefined);
});

test("custom domains are released when the domain changes or is removed, or the site is deleted", async () => {
  seed();
  const pub = (id) => api.publishSiteHandler({ auth: { uid: "owner" }, data: { accountId: "s1", siteId: id } });
  store.set("Site/site1", { ...JSON.parse(JSON.stringify(SITE)), domain: { name: "www.acme.com" } });
  await pub("site1");
  assert.ok(store.get("SiteDomain/www.acme.com"));

  // Domain changed and republished: the old hostname is released, the new one claimed.
  store.set("Site/site1", { ...store.get("Site/site1"), domain: { name: "shop.acme.com" } });
  await pub("site1");
  assert.equal(store.has("SiteDomain/www.acme.com"), false);
  assert.equal(store.get("SiteDomain/shop.acme.com").site_id, "site1");

  // Domain removed in the editor: the trigger releases it without a republish.
  const before = store.get("Site/site1");
  const after = { ...before, domain: { name: "" } };
  store.set("Site/site1", after);
  assert.equal(await api.onSiteWritten("site1", before, after), "domain_changed");
  assert.equal(store.has("SiteDomain/shop.acme.com"), false);
  assert.equal(await api.onSiteWritten("site1", after, { ...after, name: "Renamed" }), "unchanged");

  // Site deleted: claim released, slug freed, pages no longer served.
  store.set("Site/site1", { ...after, domain: { name: "www.acme.com" } });
  await pub("site1");
  const live = store.get("Site/site1");
  assert.ok(store.get("SiteDomain/www.acme.com"));
  store.delete("Site/site1");
  assert.equal(await api.onSiteWritten("site1", live, null), "deleted");
  assert.equal(store.has("SiteDomain/www.acme.com"), false);
  assert.equal(store.has(`SiteSlug/s1__${live.published_slug}`), false);
  assert.equal((await api.getPublicPage({ accountId: "s1", site: live.published_slug })).status, 404);

  // A stale claim left by a deleted site (data from before releases existed) is taken over, unverified.
  store.set("SiteDomain/old.acme.com", { sub_account_id: "s2", site_id: "gone", site_slug: "x", domain: "old.acme.com", verified: true });
  store.set("Site/site3", { ...JSON.parse(JSON.stringify(SITE)), slug: "third", domain: { name: "old.acme.com" } });
  const res = await pub("site3");
  assert.equal(res.domain_warning, null);
  assert.equal(store.get("SiteDomain/old.acme.com").site_id, "site3");
  assert.equal(store.get("SiteDomain/old.acme.com").verified, false);

  // A live claim of another site is still refused.
  store.set("Site/site4", { ...JSON.parse(JSON.stringify(SITE)), slug: "fourth", domain: { name: "old.acme.com" } });
  assert.match((await pub("site4")).domain_warning, /already claimed/);
  assert.equal(store.get("SiteDomain/old.acme.com").site_id, "site3");
});

test("parseBody accepts JSON strings (sendBeacon) and rejects oversized bodies", () => {
  assert.deepEqual(api.parseBody({ body: '{"a":1}' }), { a: 1 });
  assert.equal(api.parseBody({ body: "x".repeat(70000) }), null);
  assert.equal(api.parseBody({ body: "[1]" }), null);
});
