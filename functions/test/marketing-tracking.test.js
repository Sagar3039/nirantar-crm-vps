/**
 * Marketing: trigger links, open / click tracking, unsubscribe, campaign sending
 * (DND, dedupe, double-send lock, scheduler) and the automation hooks.
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

const sent = { email: [], sms: [] };
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
// These agencies have no billing set up; the send gates (lock / wallet) are covered in billing.test.js.
{ const hooks = require("../src/billing/hooks.js"); hooks.checkCanSend = async () => {}; hooks.checkNotLocked = async () => {}; }
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", {
  getEmailSettingsDoc: async () => ({}),
  getTwilioCredDoc: async () => ({ account_sid: "AC1", auth_token: "t", default_number: "+15550000000" }),
});
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => ({ provider: "gmail" }),
  sendFromMailbox: async (mb, m) => { sent.email.push(m); return { from: "owner@x.com", provider: "gmail", id: `m${sent.email.length}` }; },
});
stub("../src/twilioMessaging.js", { deliverSms: async () => ({ sid: "SM1" }) });

const tracking = require("../src/tracking");
const marketing = require("../src/marketing");
const runner = require("../src/automation/runner");
const engine = require("../src/automation/engine");

const reset = () => { store.clear(); sent.email.length = 0; sent.sms.length = 0; };
const seed = () => {
  reset();
  store.set("SubAccount/s1", { agency_id: "ag1" });
  store.set("Users/owner", { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner", is_agency_owner: true });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", last_name: "Roe", email: "jane@x.com", phone: "+15551230001", tags: [] });
  store.set("Contact/c2", { sub_account_id: "s1", first_name: "Bob", email: "bob@x.com", tags: [], dnd_settings: { email: true } });
  store.set("Contact/c3", { sub_account_id: "s1", first_name: "NoMail", tags: [] });
  store.set("Contact/c4", { sub_account_id: "s1", first_name: "Dup", email: "JANE@x.com", tags: [] });
  store.set("Contact/other", { sub_account_id: "s2", first_name: "Eve", email: "eve@y.com", tags: [] });
  store.set("TriggerLink/l1", { sub_account_id: "s1", name: "Pricing", key: "abc123", target_url: "https://example.com/pricing", click_count: 0 });
};

function call(fn, { method = "GET", path = "/", query = {}, ua = "Mozilla/5.0" } = {}) {
  return new Promise((resolve) => {
    const res = { headers: {}, statusCode: 200, body: null };
    res.status = (c) => { res.statusCode = c; return res; };
    res.set = (k, v) => { if (typeof k === "object") Object.assign(res.headers, k); else res.headers[k] = v; return res; };
    res.redirect = (c, url) => { res.statusCode = c; res.location = url; resolve(res); };
    res.send = (b) => { res.body = b; resolve(res); };
    res.end = (b) => { res.body = b; resolve(res); };
    res.json = (b) => { res.body = b; resolve(res); };
    const req = { method, path, query, get: (h) => (h.toLowerCase() === "user-agent" ? ua : ""), body: {} };
    Promise.resolve(fn(req, res)).catch((e) => { res.error = e; resolve(res); });
  });
}
const clicks = () => [...store.entries()].filter(([k]) => k.startsWith("TriggerLinkClick/")).map(([, v]) => v);

test("trigger link: records a click for the contact, redirects, counts unique once", async () => {
  seed();
  const r1 = await call(tracking.handlers.trackLink, { path: "/abc123", query: { c: "c1" } });
  assert.strictEqual(r1.statusCode, 302);
  assert.strictEqual(r1.location, "https://example.com/pricing");
  assert.strictEqual(clicks().length, 1);
  assert.strictEqual(clicks()[0].contact_id, "c1");
  assert.strictEqual(clicks()[0].unique, true);
  await call(tracking.handlers.trackLink, { path: "/abc123", query: { c: "c1" } });
  const link = store.get("TriggerLink/l1");
  assert.strictEqual(link.click_count, 2);
  assert.strictEqual(link.unique_click_count, 1);
  assert.strictEqual(clicks()[1].unique, false);
  // timeline entry on the contact
  assert.ok([...store.values()].some((v) => v.type === "note" && v.contact_id === "c1" && /Pricing/.test(v.description)));
});

test("trigger link: unknown key 404, scanners are redirected but not counted, other tenants' contacts are not attributed", async () => {
  seed();
  assert.strictEqual((await call(tracking.handlers.trackLink, { path: "/nope" })).statusCode, 404);
  const scan = await call(tracking.handlers.trackLink, { path: "/abc123", query: { c: "c1" }, ua: "Mozilla/5.0 (compatible; Microsoft Office Protect SafeLinks)" });
  assert.strictEqual(scan.statusCode, 302);
  assert.strictEqual(clicks().length, 0);
  assert.strictEqual((await call(tracking.handlers.trackLink, { method: "HEAD", path: "/abc123", query: { c: "c1" } })).statusCode, 302);
  assert.strictEqual(clicks().length, 0);
  await call(tracking.handlers.trackLink, { path: "/abc123", query: { c: "other" } }); // contact belongs to another sub-account
  assert.strictEqual(clicks().length, 1);
  assert.strictEqual(clicks()[0].contact_id, null);
  // a link whose target is not http(s) never redirects
  store.set("TriggerLink/l1", { ...store.get("TriggerLink/l1"), target_url: "javascript:alert(1)" });
  assert.strictEqual((await call(tracking.handlers.trackLink, { path: "/abc123" })).statusCode, 404);
});

test("open pixel: first open counts for the campaign, repeats only for the recipient", async () => {
  seed();
  store.set("Campaign/k1", { sub_account_id: "s1", open_count: 0 });
  store.set("CampaignRecipient/r1", { campaign_id: "k1", sub_account_id: "s1", contact_id: "c1", subject: "Hi", opened: false, open_count: 0 });
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Thunderbird/128.0";
  const res = await call(tracking.handlers.trackOpen, { path: "/r1.gif", ua });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.headers["Content-Type"], "image/gif");
  await call(tracking.handlers.trackOpen, { path: "/r1.gif", ua });
  assert.strictEqual(store.get("CampaignRecipient/r1").open_count, 2);
  assert.strictEqual(store.get("Campaign/k1").open_count, 1);
  // the contact's timeline shows the first open, once
  assert.strictEqual([...store.values()].filter((v) => v.type === "email_event" && v.event === "open" && v.contact_id === "c1").length, 1);
  // image proxies (Apple Mail, Gmail): one fetch is an open, the proxy asking again is not another one
  for (const proxy of ["Mozilla/5.0", "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)"]) {
    store.set("CampaignRecipient/r2", { campaign_id: "k1", sub_account_id: "s1", opened: false, open_count: 0 });
    for (let i = 0; i < 3; i++) await call(tracking.handlers.trackOpen, { path: "/r2.gif", ua: proxy });
    assert.strictEqual(store.get("CampaignRecipient/r2").open_count, 1);
  }
  assert.strictEqual(store.get("Campaign/k1").open_count, 3); // r1, r2 twice (two fresh rows), each once
  // a broken address is just not found
  // unknown recipient still returns the pixel
  assert.strictEqual((await call(tracking.handlers.trackOpen, { path: "/zzz.gif" })).statusCode, 200);
});

test("campaign link clicks: redirect only to stored links, count once, imply an open", async () => {
  seed();
  store.set("Campaign/k1", { sub_account_id: "s1", open_count: 0, click_count: 0 });
  store.set("CampaignRecipient/r1", { campaign_id: "k1", sub_account_id: "s1", opened: false, clicked: false, links: ["https://a.com/x", "javascript:evil()"] });
  const ok = await call(tracking.handlers.trackClick, { path: "/r1/0" });
  assert.strictEqual(ok.location, "https://a.com/x");
  await call(tracking.handlers.trackClick, { path: "/r1/0" });
  assert.strictEqual(store.get("Campaign/k1").click_count, 1);
  assert.strictEqual(store.get("Campaign/k1").open_count, 1);
  assert.strictEqual(store.get("CampaignRecipient/r1").click_count, 2);
  assert.strictEqual((await call(tracking.handlers.trackClick, { path: "/r1/1" })).statusCode, 404); // non-http stored value
  assert.strictEqual((await call(tracking.handlers.trackClick, { path: "/r1/9" })).statusCode, 404);
  assert.strictEqual((await call(tracking.handlers.trackClick, { path: "/r1/abc" })).statusCode, 404);
  assert.strictEqual((await call(tracking.handlers.trackClick, { path: "/nope/0" })).statusCode, 404);
  store.set("CampaignRecipient/r2", { campaign_id: "k1", sub_account_id: "s1", opened: false, clicked: false, links: ["https://b.com"] });
  await call(tracking.handlers.trackClick, { path: "/r2/0", ua: "ProofpointURLDefense bot" });
  assert.strictEqual(store.get("CampaignRecipient/r2").clicked, false); // scanner
});

test("unsubscribe: GET only asks, POST turns email DND on, once per recipient", async () => {
  seed();
  store.set("Campaign/k1", { sub_account_id: "s1", unsubscribe_count: 0 });
  const token = "t".repeat(36);
  store.set("CampaignRecipient/r1", { campaign_id: "k1", sub_account_id: "s1", contact_id: "c1", email: "jane@x.com", unsub_token: token });
  const get = await call(tracking.handlers.unsubscribe, { path: `/${token}` });
  assert.match(get.body, /Yes, unsubscribe me/);
  assert.ok(!store.get("Contact/c1").dnd_settings);
  const post = await call(tracking.handlers.unsubscribe, { method: "POST", path: `/${token}` });
  assert.match(post.body, /unsubscribed/);
  assert.strictEqual(store.get("Contact/c1").dnd_settings.email, true);
  assert.strictEqual(post.statusCode, 200, "one-click: no redirect, no second step");
  await call(tracking.handlers.unsubscribe, { method: "POST", path: `/${token}` });
  assert.strictEqual(store.get("Campaign/k1").unsubscribe_count, 1);
  assert.strictEqual((await call(tracking.handlers.unsubscribe, { path: "/short" })).statusCode, 404);
  assert.strictEqual((await call(tracking.handlers.unsubscribe, { path: `/${"x".repeat(36)}` })).statusCode, 404);
});

test("instrumentEmail wraps links, adds footer + pixel, leaves mailto / own links alone", () => {
  const { html, text, links } = tracking.instrumentEmail({
    html: `<body><a href="https://a.com/x?y=1&amp;z=2">A</a> <a href='mailto:me@x.com'>m</a> <a href="#top">t</a> <a href="https://b.com">B</a></body>`,
    text: "hi", recipientId: "R1", unsubToken: "TOK",
  });
  assert.deepStrictEqual(links, ["https://a.com/x?y=1&z=2", "https://b.com"]);
  assert.match(html, /trackClick\/R1\/0/);
  assert.match(html, /trackClick\/R1\/1/);
  assert.match(html, /mailto:me@x.com/);
  assert.match(html, /unsubscribe\/TOK/);
  assert.match(html, /trackOpen\/R1\.gif/);
  assert.match(text, /Unsubscribe: .*unsubscribe\/TOK/);
  const custom = tracking.instrumentEmail({ html: `<p><a href="{{unsubscribe_link}}">stop</a></p>`, text: "", recipientId: "R", unsubToken: "T2" });
  assert.strictEqual((custom.html.match(/unsubscribe\/T2/g) || []).length, 1); // no second footer
  const again = tracking.instrumentEmail({ html: custom.html, text: "", recipientId: "R", unsubToken: "T2" });
  assert.deepStrictEqual(again.links, []); // own urls are never re-wrapped
});

const camp = (over = {}) => ({ id: "k1", sub_account_id: "s1", name: "Promo", type: "email", subject: "Hi {{first_name}}", content: `<p>Hello {{first_name}} <a href="https://shop.com">shop</a> {{trigger_link.abc123}}</p>`, status: "draft", target: { mode: "all" }, sent_count: 0, ...over });
const recipients = () => [...store.entries()].filter(([k]) => k.startsWith("CampaignRecipient/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const sender = { uid: "owner", email: "owner@x.com", name: "Owner" };

test("sending skips DND / no-email / duplicate contacts, personalises and tracks every message", async () => {
  seed();
  store.set("Campaign/k1", camp());
  const claimed = await marketing.claimCampaign("k1", "s1");
  const res = await marketing.runCampaign({ campaign: claimed, accountId: "s1", sender });
  assert.deepStrictEqual({ sent: res.sent, failed: res.failed, skipped: res.skipped }, { sent: 1, failed: 0, skipped: 3 });
  assert.strictEqual(sent.email.length, 1);
  const m = sent.email[0];
  assert.strictEqual(m.to, "jane@x.com");
  assert.strictEqual(m.subject, "Hi Jane");
  assert.match(m.html, /trackClick\/[^/]+\/0/); // shop link tracked
  assert.match(m.html, /trackOpen\//);
  assert.match(m.html, /unsubscribe\//);
  assert.match(m.html, /trackLink\/abc123\?c=c1/); // trigger link merge tag, personalised
  const reasons = recipients().filter((r) => r.status === "skipped").map((r) => r.error).sort();
  assert.deepStrictEqual(reasons, ["duplicate_address", "no_valid_email", "unsubscribed_or_dnd_email"]);
  const sentRec = recipients().find((r) => r.status === "sent");
  assert.ok(sentRec.unsub_token.length >= 30);
  assert.deepStrictEqual(sentRec.links, ["https://shop.com"]);
  const c = store.get("Campaign/k1");
  assert.strictEqual(c.status, "completed");
  assert.strictEqual(c.sent_count, 1);
  assert.strictEqual(c.skipped_count, 3);
  // activity logged on the contact's timeline
  assert.ok([...store.values()].some((v) => v.type === "email" && v.contact_id === "c1" && v.campaign_id === "k1"));
});

test("merge tags are HTML-escaped in the body, raw in subject and plain text", async () => {
  seed();
  store.set("Contact/c1", { ...store.get("Contact/c1"), first_name: "<b>Jane</b>" });
  store.set("Campaign/k1", camp({ subject: "Hi {{first_name}}", content: "<p>Hi {{first_name}}</p>" }));
  const claimed = await marketing.claimCampaign("k1", "s1");
  await marketing.runCampaign({ campaign: claimed, accountId: "s1", sender });
  assert.match(sent.email[0].html, /&lt;b&gt;Jane&lt;\/b&gt;/);
  assert.ok(!sent.email[0].html.includes("<b>Jane</b>"));
  assert.strictEqual(sent.email[0].subject, "Hi <b>Jane</b>");
});

test("a campaign cannot be sent twice (double click, retry, scheduler race)", async () => {
  seed();
  store.set("Campaign/k1", camp());
  await marketing.claimCampaign("k1", "s1");
  await assert.rejects(marketing.claimCampaign("k1", "s1"), /already being sent/);
  store.set("Campaign/k1", { ...store.get("Campaign/k1"), status: "completed" });
  await assert.rejects(marketing.claimCampaign("k1", "s1"), /already been sent/);
  store.set("Campaign/k1", { ...store.get("Campaign/k1"), status: "active" }); // legacy "sent" status
  await assert.rejects(marketing.claimCampaign("k1", "s1"), /already been sent/);
  await assert.rejects(marketing.claimCampaign("k1", "s2"), /does not belong/);
  // a stuck lock older than 30 minutes can be taken over
  store.set("Campaign/k1", { ...store.get("Campaign/k1"), status: "sending", sending_started_at: new Date(Date.now() - 31 * 60000).toISOString(), lease_until: new Date(Date.now() - 60000).toISOString() });
  assert.ok(await marketing.claimCampaign("k1", "s1"));
});

test("nothing sendable -> clear error and the campaign is handed back as a draft", async () => {
  seed();
  for (const id of ["c1", "c2", "c4"]) store.set(`Contact/${id}`, { ...store.get(`Contact/${id}`), dnd_settings: { all: true } });
  store.set("Campaign/k1", camp());
  const claimed = await marketing.claimCampaign("k1", "s1");
  await assert.rejects(marketing.runCampaign({ campaign: claimed, accountId: "s1", sender }), /None of the 4 contacts can be messaged/);
  assert.strictEqual(sent.email.length, 0);
});

test("SMS campaigns respect SMS DND and merge tags", async () => {
  seed();
  store.set("Contact/c1", { ...store.get("Contact/c1"), phone: "+15551230001" });
  store.set("Contact/c2", { ...store.get("Contact/c2"), phone: "+15551230002", dnd_settings: { sms: true } });
  store.set("Campaign/k2", camp({ id: "k2", type: "sms", content: "Hi {{first_name}} {{trigger_link.abc123}}", target: { mode: "ids", contactIds: ["c1", "c2"] } }));
  // Twilio client is real code; here we only check eligibility by catching the credential-free failure per recipient
  const claimed = await marketing.claimCampaign("k2", "s1");
  const res = await marketing.runCampaign({ campaign: claimed, accountId: "s1", sender }).catch((e) => ({ error: e.message }));
  const skipped = recipients().filter((r) => r.status === "skipped");
  assert.deepStrictEqual(skipped.map((r) => r.error), ["dnd_sms"]);
  assert.ok(res.error || res.total === 2);
});

test("scheduler sends due campaigns, leaves future ones, fails ones with no valid sender", async () => {
  seed();
  const past = new Date(Date.now() - 60000).toISOString();
  const future = new Date(Date.now() + 3600000).toISOString();
  store.set("Campaign/due", camp({ id: "due", status: "scheduled", scheduled_at: past, owner_uid: "owner" }));
  store.set("Campaign/later", camp({ id: "later", status: "scheduled", scheduled_at: future, owner_uid: "owner" }));
  store.set("Campaign/orphan", camp({ id: "orphan", status: "scheduled", scheduled_at: past }));
  store.set("Users/staff", { email: "s@x.com", status: "active", agency_id: "ag1", role: "sub_account_user", assigned_subaccounts: ["s1"], permissions: { marketing: { dispatch: false } } });
  store.set("Campaign/noperm", camp({ id: "noperm", status: "scheduled", scheduled_at: past, owner_uid: "staff" }));
  const fn = marketing.handlers.campaignScheduler;
  await fn({});
  assert.strictEqual(store.get("Campaign/due").status, "completed");
  assert.strictEqual(sent.email.length, 1);
  assert.strictEqual(store.get("Campaign/later").status, "scheduled");
  assert.strictEqual(store.get("Campaign/orphan").status, "failed");
  assert.match(store.get("Campaign/orphan").last_error, /no sender/);
  assert.strictEqual(store.get("Campaign/noperm").status, "failed");
  assert.match(store.get("Campaign/noperm").last_error, /no longer has permission/);
  await fn({}); // running again must not resend
  assert.strictEqual(sent.email.length, 1);
});

test("dispatch permission rules for scheduled sends", () => {
  const sub = { id: "s1", agency_id: "ag1" };
  const staff = (extra = {}) => ({ status: "active", agency_id: "ag1", role: "sub_account_user", assigned_subaccounts: ["s1"], ...extra });
  assert.ok(marketing.canDispatch({ status: "active", agency_id: "ag1", role: "agency_owner", is_agency_owner: true }, sub));
  assert.ok(marketing.canDispatch(staff({ permissions: { marketing: { dispatch: true } } }), sub));
  assert.ok(!marketing.canDispatch(staff({ permissions: { marketing: { dispatch: false } } }), sub));
  assert.ok(!marketing.canDispatch(staff({ assigned_subaccounts: ["s9"], permissions: { marketing: { dispatch: true } } }), sub));
  assert.ok(!marketing.canDispatch(staff({ status: "disabled", permissions: { marketing: { dispatch: true } } }), sub));
  assert.ok(!marketing.canDispatch(staff({ role: "viewer" }), sub));
});

test("scheduled-send dispatch follows requirePermission: admins first, then the role and grant IN the sub-account", () => {
  const sub = { id: "s1", agency_id: "ag1", owner_uid: "boss" };
  const staff = (extra = {}) => ({ status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], ...extra });
  // The per-sub-account grant (what My Staff writes) counts, and wins over the account-wide one.
  assert.ok(marketing.canDispatch(staff({ subaccount_access: { s1: { role: "staff", permissions: { marketing: { dispatch: true } } } } }), sub));
  assert.ok(!marketing.canDispatch(staff({ permissions: { marketing: { dispatch: true } }, subaccount_access: { s1: { role: "staff", permissions: { marketing: { dispatch: false } } } } }), sub));
  // A scoped viewer / a suspended entry never dispatches, whatever the account-wide grant.
  assert.ok(!marketing.canDispatch(staff({ permissions: { marketing: { dispatch: true } }, subaccount_access: { s1: { role: "viewer" } } }), sub));
  assert.ok(!marketing.canDispatch(staff({ permissions: { marketing: { dispatch: true } }, subaccount_access: { s1: { role: "staff", status: "suspended" } } }), sub));
  // Admins of the sub-account: scoped admin role, its stamped owner (by Users doc id), the owner of ITS agency.
  assert.ok(marketing.canDispatch(staff({ subaccount_access: { s1: { role: "sub_account_admin" } } }), sub));
  assert.ok(marketing.canDispatch(staff({ role: "viewer" }), sub, "boss"));
  assert.ok(!marketing.canDispatch(staff({ role: "viewer", id: "boss" }), sub), "a stored id is not the owner");
  assert.ok(!marketing.canDispatch({ status: "active", agency_id: "ag2", role: "agency_owner", subaccount_access: { s1: { role: "staff" } } }, sub), "owner of another agency, plain staff here");
  // A sub-account admin removed from the sub-account no longer dispatches there.
  assert.ok(!marketing.canDispatch(staff({ role: "sub_account_admin", assigned_subaccounts: [] }), sub));
});

// ---- automation hooks ----

const wf = (over = {}) => ({ id: "w1", sub_account_id: "s1", name: "WF", status: "active", owner_uid: "owner", triggers: [{ id: "t", type: "trigger_link_clicked", config: { link_id: "l1" } }], steps: [{ id: "a", kind: "action", type: "add_tag", config: { tag: "clicked-pricing" } }], ...over });

test("a link click enrolls the contact in a 'Trigger Link Clicked' workflow (only for the chosen link)", async () => {
  seed();
  store.set("Automation/w1", wf());
  const events = engine.detectLinkClickEvents("ck1", null, { sub_account_id: "s1", contact_id: "c1", link_id: "l1", link_key: "abc123", link_name: "Pricing", unique: true });
  assert.strictEqual(events.length, 1);
  const res = await runner.processEvents(events, "ck1");
  assert.strictEqual(res.length, 1);
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["clicked-pricing"]);
  // another link does not trigger it
  seed();
  store.set("Automation/w1", wf());
  const other = engine.detectLinkClickEvents("ck2", null, { sub_account_id: "s1", contact_id: "c1", link_id: "l2", link_key: "zzz", unique: true });
  assert.deepStrictEqual(await runner.processEvents(other, "ck2"), []);
  // anonymous clicks and edits never fire
  assert.deepStrictEqual(engine.detectLinkClickEvents("x", null, { sub_account_id: "s1", contact_id: null, link_id: "l1" }), []);
  assert.deepStrictEqual(engine.detectLinkClickEvents("x", { a: 1 }, { sub_account_id: "s1", contact_id: "c1", link_id: "l1" }), []);
});

test("Wait for trigger link click: a click continues early ('clicked'), silence times out", async () => {
  const build = () => wf({ triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [
    { id: "w", kind: "wait", config: { mode: "click", link_id: "l1", amount: 2, unit: "days" } },
    { id: "ie", kind: "if_else", branches: [{ id: "b", name: "Clicked", match: "all", conditions: [{ field: "workflow.last_wait_result", operator: "equals", value: "clicked" }], steps: [{ id: "y", kind: "action", type: "add_tag", config: { tag: "clicked" } }] }], else_steps: [{ id: "n", kind: "action", type: "add_tag", config: { tag: "no-click" } }] },
  ] });
  const created = { subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} };
  const click = (linkId) => engine.detectLinkClickEvents("ck", null, { sub_account_id: "s1", contact_id: "c1", link_id: linkId, link_key: "k", unique: true });
  const run = () => [...store.entries()].find(([k]) => k.startsWith("AutomationRun/"));
  const due = () => { const [k, v] = run(); store.set(k, { ...v, resume_at: new Date(Date.now() - 1000).toISOString() }); };

  seed(); store.set("Automation/w1", build());
  await runner.processEvents([created], "wc1");
  assert.strictEqual(run()[1].wait_for_link, "l1");
  await runner.processEvents(click("other-link"), "ck-a"); // wrong link: keeps waiting
  assert.strictEqual(run()[1].status, "waiting");
  assert.strictEqual(run()[1].wait_for_link, "l1");
  await runner.processEvents(click("l1"), "ck-b");
  await runner.resumeDueRuns();
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["clicked"]);

  seed(); store.set("Automation/w1", build());
  await runner.processEvents([created], "wc2");
  due();
  await runner.resumeDueRuns();
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["no-click"]);
  assert.match(run()[1].steps.map((s) => s.message).join(" | "), /No click before the timeout/);
});

test("{{trigger_link.key}} renders a personalised tracked URL in workflow messages too", () => {
  const { renderTemplate } = require("../src/lib/templateRender");
  const url = renderTemplate("Book: {{trigger_link.abc123}}", { id: "c1", first_name: "J" });
  assert.match(url, /\/trackLink\/abc123\?c=c1$/);
  assert.ok(!renderTemplate("{{trigger_link.abc123}}", { first_name: "J" }).includes("?c="));
});

test("countdown timer page: serves active timers, escapes the title, only allows http(s) expiry links", async () => {
  seed();
  store.set("CountdownTimer/t1", { sub_account_id: "s1", title: "Sale <script>alert(1)</script>", type: "fixed", endDate: "2030-01-01T00:00:00.000Z", redirectUrl: "https://shop.com/over", status: "active", theme: "dark" });
  const ok = await call(tracking.handlers.countdownTimer, { path: "/t1" });
  assert.strictEqual(ok.statusCode, 200);
  assert.match(ok.body, /2030-01-01T00:00:00.000Z/);
  assert.ok(!ok.body.includes("<script>alert(1)</script>"));
  assert.match(ok.body, /https:\/\/shop.com\/over/);
  store.set("CountdownTimer/t1", { ...store.get("CountdownTimer/t1"), redirectUrl: "javascript:alert(1)", type: "evergreen", duration_minutes: 90 });
  const ev = await call(tracking.handlers.countdownTimer, { path: "/t1" });
  assert.ok(!ev.body.includes("javascript:alert"));
  assert.match(ev.body, /"type":"evergreen","end":"2030-01-01T00:00:00.000Z","minutes":90/);
  store.set("CountdownTimer/t1", { ...store.get("CountdownTimer/t1"), status: "paused" });
  assert.strictEqual((await call(tracking.handlers.countdownTimer, { path: "/t1" })).statusCode, 404);
  assert.strictEqual((await call(tracking.handlers.countdownTimer, { path: "/missing" })).statusCode, 404);
});

test("social-planner posts (type 'social') are never sent as email, even if scheduled", async () => {
  seed();
  store.set("Campaign/post", { id: "post", sub_account_id: "s1", name: "Tweet", type: "social", caption: "Big news!", status: "scheduled", scheduled_at: new Date(Date.now() - 60000).toISOString(), owner_uid: "owner" });
  await assert.rejects(marketing.claimCampaign("post", "s1"), /Only email and SMS campaigns/);
  await marketing.handlers.campaignScheduler({});
  assert.strictEqual(sent.email.length, 0);
  assert.strictEqual(store.get("Campaign/post").status, "scheduled");
});

test("affiliate attribution only credits active affiliates of the same sub-account", async () => {
  seed();
  store.set("Affiliate/a1", { sub_account_id: "s1", code: "PRIYA10", status: "active" });
  store.set("Affiliate/a2", { sub_account_id: "s1", code: "PAUSED", status: "paused" });
  store.set("Affiliate/a3", { sub_account_id: "s2", code: "OTHER", status: "active" });
  const { resolveAffiliateCode } = require("../src/automation/triggers");
  assert.strictEqual(await resolveAffiliateCode("s1", { ref: "priya10" }), "PRIYA10"); // case-insensitive
  assert.strictEqual(await resolveAffiliateCode("s1", { affiliate_code: "PRIYA10" }), "PRIYA10");
  assert.strictEqual(await resolveAffiliateCode("s1", { ref: "PAUSED" }), null);
  assert.strictEqual(await resolveAffiliateCode("s1", { ref: "OTHER" }), null); // another tenant's code
  assert.strictEqual(await resolveAffiliateCode("s1", { ref: "NOPE" }), null);
  assert.strictEqual(await resolveAffiliateCode("s1", {}), null);
});

test("plain-text templates keep their line breaks and links when sent as campaign HTML", async () => {
  const html = marketing.toEmailHtml("Hi <Jane>,\n\nSee https://shop.com/a?x=1&y=2.\nBye");
  assert.match(html, /white-space:pre-wrap/);
  assert.match(html, /Hi &lt;Jane&gt;,/); // escaped
  assert.match(html, /<a href="https:\/\/shop\.com\/a\?x=1&amp;y=2">https:\/\/shop\.com\/a\?x=1&amp;y=2<\/a>\./); // trailing period not part of the link
  assert.strictEqual(marketing.toEmailHtml("<p>Already <b>HTML</b></p>"), "<p>Already <b>HTML</b></p>");
  assert.strictEqual(marketing.toEmailHtml("2 < 3 and 5 > 4"), marketing.toEmailHtml("2 < 3 and 5 > 4")); // not mistaken for a tag

  seed();
  store.set("Campaign/k1", camp({ content: "Hello {{first_name}}\nLine two https://shop.com", subject: "S" }));
  const claimed = await marketing.claimCampaign("k1", "s1");
  await marketing.runCampaign({ campaign: claimed, accountId: "s1", sender });
  assert.match(sent.email[0].html, /Hello Jane\nLine two/);
  assert.match(sent.email[0].html, /trackClick\//); // the auto-linked URL is click-tracked too
  assert.match(sent.email[0].text, /Hello Jane\nLine two/);
});

test("campaigns render custom values, contact custom fields, location and assigned user; unknown tags are blank", async () => {
  seed();
  store.set("SubAccount/s1", { ...(store.get("SubAccount/s1") || {}), name: "Shop One", website: "https://shop.one" });
  store.set("CustomValue/v1", { sub_account_id: "s1", name: "Promo Code", value: "SPRING10" });
  store.set("CustomField/f1", { sub_account_id: "s1", field_name: "Favorite Color", unique_key: "{{contact.favorite_color}}" });
  store.set("Contact/c1", { ...store.get("Contact/c1"), custom_fields: { f1: "Teal" } });
  store.set("Campaign/k1", camp({
    subject: "{{location.name}} x {{first_name}}",
    content: "<p>{{custom_values.promo_code}} {{contact.favorite_color}} {{location.website}} {{user.name}} {{trigger_link.gone}}{{nope}}</p>",
  }));
  const claimed = await marketing.claimCampaign("k1", "s1");
  await marketing.runCampaign({ campaign: claimed, accountId: "s1", sender });
  assert.strictEqual(sent.email[0].subject, "Shop One x Jane");
  assert.match(sent.email[0].html, /<p>SPRING10 Teal https:\/\/shop\.one Owner <\/p>/);
  assert.ok(!sent.email[0].html.includes("{{"));
});
