/**
 * Memberships staff side: the membershipsStaff callable (saveOffer, deleteContent, resendLogin, importMembers,
 * memberDetail, stats), portal info for paid offers, the payments hooks (subscription cancelled, chargeback) and
 * SendGrid tracking switched off for membership emails.
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk, batchLog } = require("./helpers/fakeFirestore");

const users = new Map();
let uidSeq = 0;
const clone = (v) => JSON.parse(JSON.stringify(v));
const fakeAuth = {
  async getUserByEmail(email) { for (const u of users.values()) if (u.email === email) return clone(u); const e = new Error("no user"); e.code = "auth/user-not-found"; throw e; },
  async createUser({ email }) { const uid = `u${++uidSeq}`; users.set(uid, { uid, email, emailVerified: false, customClaims: {}, providerData: [] }); return clone(users.get(uid)); },
  async getUser(uid) { return clone(users.get(uid)); },
  async setCustomUserClaims(uid, claims) { users.get(uid).customClaims = claims; },
};

// SendGrid is captured (email.js is exercised for real in the tracking test).
const sgSent = [];
const sgKeys = [];
require.cache[require.resolve("@sendgrid/mail")] = { id: "sg", filename: "sg", loaded: true, exports: { setApiKey(k) { sgKeys.push(k); }, async send(msg) { sgSent.push(msg); return [{ headers: { "x-message-id": "m1" } }]; } } };
// Email settings by key: a sub-account's own (tenant) record, and the platform-level "agency_default" (key null).
const settingsAsked = [];
const tenantEmail = { sub_account_id: "s1", api_key: "SG.test", from_email: "hello@acme.test", sender_name: "Acme" };
let platformEmail = { sub_account_id: "agency_default", api_key: "SG.platform", from_email: "no-reply@platform.test", sender_name: "Platform" };
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: { auth: () => fakeAuth } });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", { getEmailSettingsDoc: async (key) => { settingsAsked.push(key ?? null); return key ? tenantEmail : platformEmail; }, loadEmailRecords: async (key) => { settingsAsked.push(key ?? null); return key ? { own: tenantEmail, agency: null, platform: null } : { own: null, agency: null, platform: platformEmail.agency_id ? null : platformEmail }; }, savePlatformEmailRecord: async () => {}, upsertEmailSettingsDoc: async () => {}, agencyIdForKey: () => null, getTwilioCredDoc: async () => ({}) });
stub("../src/mailbox.js", { MAILBOX_SECRETS: [], resolveSendingMailbox: async () => null, sendFromMailbox: async () => ({}) });

const m = require("../src/growth/memberships");
const welcomeSent = [];
const linksMinted = [];
m.welcomeDeps.send = async (msg) => { welcomeSent.push(msg); return { success: true }; };
m.welcomeDeps.loginLink = async (email, portalUrl) => { linksMinted.push(email); return `${portalUrl}?signin=${encodeURIComponent(email)}`; };

const reset = () => {
  store.clear();
  users.clear();
  welcomeSent.length = 0;
  linksMinted.length = 0;
  batchLog.length = 0;
  m.deps.checkPlan = async () => {};
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme Academy" });
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Other" });
  store.set("Users/owner1", { email: "owner@acme.test", status: "active", role: "agency_owner", agency_id: "ag1" });
  store.set("Users/viewer1", { email: "viewer@acme.test", status: "active", role: "viewer", agency_id: "ag1", assigned_subaccounts: ["s1"] });
  store.set("Course/c1", { sub_account_id: "s1", title: "Course 1", status: "published" });
  store.set("Course/c9", { sub_account_id: "s2", title: "Elsewhere", status: "published" });
  store.set("CourseModule/m1", { sub_account_id: "s1", course_id: "c1", title: "Intro" });
  store.set("CourseModule/m2", { sub_account_id: "s1", course_id: "c1", title: "Deep" });
  store.set("Lesson/l1", { sub_account_id: "s1", course_id: "c1", module_id: "m1", title: "One", order: 0 });
  store.set("Lesson/l2", { sub_account_id: "s1", course_id: "c1", module_id: "m2", title: "Two", order: 1 });
  store.set("Lesson/l3", { sub_account_id: "s1", course_id: "c1", module_id: "m2", title: "Three", order: 2 });
  store.set("PayLink/pl1", { account_id: "s1", name: "Pro", total_cents: 4900, currency: "usd", is_active: true, public_token: "tok_pro_123456" });
  store.set("PayLink/pl2", { account_id: "s1", name: "Old", total_cents: 1000, currency: "usd", is_active: false, public_token: "tok_old_123456" });
  store.set("PayLink/plx", { account_id: "s2", name: "Theirs", total_cents: 1000, is_active: true, public_token: "tok_x_1234567" });
  store.set("Offer/o1", { sub_account_id: "s1", name: "Starter", course_ids: ["c1"], price_type: "free", status: "active" });
  store.set("Offer/o2", { sub_account_id: "s1", name: "Bundle", course_ids: ["c1"], price_type: "paid", pay_link_id: "pl1", status: "active" });
};
const docs = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const staff = (data, uid = "owner1") => m.cloudFunctions.membershipsStaff.run({ auth: { uid, token: { email: `${uid}@acme.test` } }, data: { accountId: "s1", ...data } });
const grant = async (email, offerId = "o1", over = {}) => m.grantAccess({ subAccount: { id: "s1", ...store.get("SubAccount/s1") }, offer: { id: offerId, ...store.get(`Offer/${offerId}`) }, email, sendWelcome: false, ...over });

test("membershipsStaff: staff only (viewers and other agencies refused), plan checked, unknown actions rejected", async () => {
  reset();
  await assert.rejects(staff({ action: "stats" }, "viewer1"), /read-only/);
  await assert.rejects(m.cloudFunctions.membershipsStaff.run({ data: { accountId: "s1", action: "stats" } }), (e) => e.code === "unauthenticated");
  store.set("Users/stranger", { email: "s@b.test", status: "active", role: "agency_owner", agency_id: "agB" });
  await assert.rejects(staff({ action: "stats" }, "stranger"), /do not have access/);
  await assert.rejects(staff({ action: "dropDatabase" }), (e) => e.code === "invalid-argument");
  m.deps.checkPlan = async () => { throw Object.assign(new Error("Memberships is not included in this account's plan."), { code: "permission-denied" }); };
  await assert.rejects(staff({ action: "stats" }), /not included/);
});

test("saveOffer: validates, keeps courses and payment links in the account, creates then updates", async () => {
  reset();
  const input = { name: "Pro", description: "All of it", course_ids: ["c1"], price_type: "paid", pay_link_id: "pl1", status: "active", welcome_subject: "Welcome to {{membership.offer_name}}", welcome_body: "Hi!\nStart at https://acme.test/start", welcome_email_enabled: true };
  const { id } = await staff({ action: "saveOffer", offer: input });
  const saved = store.get(`Offer/${id}`);
  assert.deepStrictEqual([saved.sub_account_id, saved.agency_id, saved.name, saved.pay_link_id, saved.welcome_body, saved.created_by], ["s1", "ag1", "Pro", "pl1", "Hi!\nStart at https://acme.test/start", "owner1"]);
  assert.strictEqual(saved.grant_on_test_payments, false);
  await staff({ action: "saveOffer", offer: { ...input, id, name: "Pro 2", price_type: "free" } });
  assert.strictEqual(store.get(`Offer/${id}`).name, "Pro 2");
  assert.strictEqual(store.get(`Offer/${id}`).pay_link_id, null);
  await assert.rejects(staff({ action: "saveOffer", offer: { ...input, welcome_body: "Click {{membership.login_link}}" } }), /Unknown merge tag/);
  await assert.rejects(staff({ action: "saveOffer", offer: { ...input, welcome_body: "javascript:alert(1)" } }), /https/);
  await assert.rejects(staff({ action: "saveOffer", offer: { ...input, course_ids: ["c9"] } }), /courses of this account/);
  await assert.rejects(staff({ action: "saveOffer", offer: { ...input, pay_link_id: "plx" } }), /payment link of this account/);
  await assert.rejects(staff({ action: "saveOffer", offer: { ...input, id: "o_missing" } }), /not found/i);
  store.set("Offer/theirs", { sub_account_id: "s2", name: "T" });
  await assert.rejects(staff({ action: "saveOffer", offer: { ...input, id: "theirs" } }), /not found/i);
  assert.strictEqual(store.get("Offer/theirs").name, "T");
});

test("deleteContent: a course takes its modules, lessons and progress, and leaves every offer / grant (batched)", async () => {
  reset();
  const { memberId } = await grant("del@x.com");
  for (let i = 0; i < 500; i++) store.set(`LessonProgress/p${i}`, { sub_account_id: "s1", member_id: `mm${i}`, course_id: "c1", lesson_id: "l1" });
  store.set("LessonProgress/keep", { sub_account_id: "s1", member_id: memberId, course_id: "cX", lesson_id: "lX" });
  store.set("Offer/o3", { sub_account_id: "s1", name: "Mixed", course_ids: ["c1", "cX"], status: "active" });
  const out = await staff({ action: "deleteContent", kind: "course", id: "c1" });
  assert.deepStrictEqual(out, { courses: 1, modules: 2, lessons: 3, progress: 500, offers_updated: 3, grants_updated: 1, batches: 2 });
  assert.ok(batchLog.every((n) => n <= 450), `batches ${batchLog}`);
  assert.ok(!store.has("Course/c1") && !docs("CourseModule").length && !docs("Lesson").length);
  assert.deepStrictEqual(docs("LessonProgress").map((p) => p.id), ["keep"]);
  assert.deepStrictEqual(store.get("Offer/o3").course_ids, ["cX"]);
  assert.deepStrictEqual(store.get("Offer/o1").course_ids, []);
  assert.deepStrictEqual(store.get(`MemberAccess/${memberId}_o1`).course_ids, []);
  await assert.rejects(staff({ action: "deleteContent", kind: "course", id: "c9" }), /not found/i, "other account's course");
  assert.ok(store.has("Course/c9"));
  await assert.rejects(staff({ action: "deleteContent", kind: "offer", id: "o1" }), (e) => e.code === "invalid-argument");
});

test("deleteContent: a module takes its lessons and their progress; a lesson only itself", async () => {
  reset();
  store.set("LessonProgress/a", { sub_account_id: "s1", member_id: "x", course_id: "c1", lesson_id: "l1" });
  store.set("LessonProgress/b", { sub_account_id: "s1", member_id: "x", course_id: "c1", lesson_id: "l2" });
  store.set("LessonProgress/c", { sub_account_id: "s1", member_id: "y", course_id: "c1", lesson_id: "l3" });
  assert.deepStrictEqual(await staff({ action: "deleteContent", kind: "module", id: "m2" }), { courses: 0, modules: 1, lessons: 2, progress: 2, offers_updated: 0, grants_updated: 0, batches: 1 });
  assert.deepStrictEqual(docs("Lesson").map((l) => l.id), ["l1"]);
  assert.deepStrictEqual(docs("LessonProgress").map((p) => p.id), ["a"]);
  assert.ok(store.has("CourseModule/m1") && !store.has("CourseModule/m2"));
  const r = await staff({ action: "deleteContent", kind: "lesson", id: "l1" });
  assert.deepStrictEqual([r.lessons, r.progress], [1, 1]);
  assert.strictEqual(docs("LessonProgress").length, 0);
  assert.ok(store.has("Course/c1"));
});

test("resendLogin: plain members get a sign-in link, staff the portal URL; limited per member", async () => {
  reset();
  const { memberId } = await grant("plain@x.com");
  const r = await staff({ action: "resendLogin", memberId });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.email.link, "sign_in");
  assert.strictEqual(welcomeSent[0].subject, "Sign in to your courses");
  assert.strictEqual(welcomeSent[0].disableTracking, true);
  assert.ok(welcomeSent[0].text.includes("/portal/s1?signin=plain%40x.com"));
  await staff({ action: "resendLogin", memberId });
  await staff({ action: "resendLogin", memberId });
  await assert.rejects(staff({ action: "resendLogin", memberId }), (e) => e.code === "resource-exhausted");

  users.set("st", { uid: "st", email: "staffer@x.com", emailVerified: true, customClaims: {}, providerData: [] });
  store.set("Users/st", { email: "staffer@x.com", status: "active", role: "staff" });
  const s = await grant("staffer@x.com");
  linksMinted.length = 0;
  const out = await staff({ action: "resendLogin", memberId: s.memberId });
  assert.strictEqual(out.email.link, "portal");
  assert.deepStrictEqual(linksMinted, []);
  await assert.rejects(staff({ action: "resendLogin", memberId: "nope" }), /not found/i);
});

test("importMembers: grants valid rows, reports bad / duplicate / existing ones, caps the batch", async () => {
  reset();
  await grant("old@x.com");
  users.set("sq", { uid: "sq", email: "squat@x.com", emailVerified: false, customClaims: {}, providerData: [{ providerId: "password" }] });
  const out = await staff({ action: "importMembers", offerId: "o1", sendWelcome: false, rows: [
    { email: "A@x.com", name: "Ann" }, { email: "b@x.com" }, { email: "a@x.com" }, { email: "bad" }, { email: "" }, { email: "old@x.com" }, { email: "squat@x.com" },
  ] });
  assert.strictEqual(out.granted, 2);
  const reasons = Object.fromEntries(out.skipped.map((s) => [s.email, s.reason]));
  assert.deepStrictEqual(Object.keys(reasons).sort(), ["", "a@x.com", "bad", "old@x.com", "squat@x.com"]);
  assert.strictEqual(reasons.bad, "invalid_email");
  assert.strictEqual(reasons["a@x.com"], "duplicate");
  assert.strictEqual(reasons["old@x.com"], "already_has_access");
  assert.match(reasons["squat@x.com"], /already registered/);
  assert.strictEqual(welcomeSent.length, 0, "sendWelcome false");
  assert.strictEqual(docs("MemberAccess").find((g) => g.member_email === "a@x.com").source, "import");
  await assert.rejects(staff({ action: "importMembers", offerId: "o1", rows: Array.from({ length: 201 }, (_, i) => ({ email: `x${i}@x.com` })) }), /at most 200/);
  await assert.rejects(staff({ action: "importMembers", offerId: "nope", rows: [{ email: "z@x.com" }] }), /not found/i);
});

test("grantAccess from the members import job: a new grant names the job and its chunk; a repeat grant is not new", async () => {
  reset();
  const first = await grant("job@x.com", "o1", { source: "import", bulkAction: { id: "ba1", chunk: "ba1_000_00" } });
  assert.strictEqual(first.newGrant, true);
  const g = docs("MemberAccess").find((x) => x.member_email === "job@x.com");
  assert.strictEqual(g.bulk_action_id, "ba1");
  assert.strictEqual(g.bulk_action_chunk, "ba1_000_00");
  const again = await grant("job@x.com", "o1", { source: "import", bulkAction: { id: "ba2", chunk: "ba2_000_00" } });
  assert.strictEqual(again.newGrant, false);
  await grant("plain@x.com");
  assert.strictEqual(docs("MemberAccess").find((x) => x.member_email === "plain@x.com").bulk_action_id, undefined);
});

test("memberDetail and stats", async () => {
  reset();
  const { memberId } = await grant("d@x.com");
  await grant("d@x.com", "o2");
  await grant("e@x.com");
  const e = docs("Member").find((x) => x.email === "e@x.com");
  await m.revokeAccess({ accountId: "s1", memberId: e.id });
  store.set(`LessonProgress/${memberId}_l1`, { sub_account_id: "s1", member_id: memberId, course_id: "c1", lesson_id: "l1", completed_at: "2026-11-01T10:00:00.000Z" });
  store.set(`LessonProgress/${memberId}_l2`, { sub_account_id: "s1", member_id: memberId, course_id: "c1", lesson_id: "l2", completed_at: "2026-11-02T10:00:00.000Z" });
  const d = await staff({ action: "memberDetail", memberId });
  assert.deepStrictEqual(Object.keys(d.member).sort(), ["contact_id", "created_at", "email", "id", "last_login_at", "name", "status"]);
  assert.strictEqual(d.member.email, "d@x.com");
  assert.ok(d.member.contact_id);
  assert.deepStrictEqual(d.grants.map((g) => [g.offer_id, g.offer_name, g.source, g.status]).sort(), [["o1", "Starter", "manual", "active"], ["o2", "Bundle", "manual", "active"]]);
  assert.deepStrictEqual(d.progress, { c1: { title: "Course 1", done: 2, total: 3, pct: 67 } });
  assert.deepStrictEqual(d.last_lesson, { course_id: "c1", lesson_id: "l2", title: "Two", completed_at: "2026-11-02T10:00:00.000Z" });
  await assert.rejects(staff({ action: "memberDetail", memberId: "zzz" }), /not found/i);
  const s = await staff({ action: "stats" });
  assert.deepStrictEqual(s, { members: 2, active_members: 1, enrollments_by_offer: { o1: 1, o2: 1 }, completions: 2 });
});

test("portal info lists active paid offers with an active payment link (path-only pay_url, price label)", async () => {
  reset();
  store.set("Offer/o4", { sub_account_id: "s1", name: "Retired", price_type: "paid", pay_link_id: "pl2", status: "active" });
  store.set("Offer/o5", { sub_account_id: "s1", name: "Hidden", price_type: "paid", pay_link_id: "pl1", status: "inactive" });
  store.set("Offer/o6", { sub_account_id: "s1", name: "Foreign link", price_type: "paid", pay_link_id: "plx", status: "active" });
  const info = await m.cloudFunctions.memberPortalInfo.run({ data: { accountId: "s1" } });
  assert.deepStrictEqual(info.free_offers.map((o) => o.id), ["o1"]);
  assert.deepStrictEqual(info.paid_offers, [{ id: "o2", name: "Bundle", description: "", pay_url: "/pay/link/tok_pro_123456", price_label: "$49.00", price: 4900, currency: "usd" }]);
});

test("payments: a cancelled subscription and a chargeback reach memberships", async () => {
  reset();
  const { createPaymentsService } = require("../src/billing/payments");
  const calls = [];
  const hook = {
    subscriptionWritten: async (id, before, after) => { calls.push(["sub", id, before?.status, after?.status]); return m.onSubscriptionWrite(id, before, after); },
    paymentDisputed: async (txId, tx) => { calls.push(["dispute", txId]); return m.onPaymentDisputed(txId, tx); },
  };
  const pay = createPaymentsService({ db: fakeDb, provider: {}, billing: {}, automation: null, memberships: hook });
  // subscription bought through the link
  store.set("PaySubscription/sb1", { account_id: "s1", first_transaction_id: "tx_s", status: "active", mode: "test", product_name: "Gold" });
  await m.handlePaymentWrite(null, { account_id: "s1", source: "link", source_id: "pl1", status: "succeeded", customer_email: "sub@x.com", mode: "stripe" }, "tx_s");
  await pay.cancelSubscription("s1", "sb1");
  assert.deepStrictEqual(calls[0], ["sub", "sb1", "active", "canceled"]);
  assert.strictEqual(docs("MemberAccess").find((g) => g.member_email === "sub@x.com").revoked_reason, "subscription_canceled");
  // chargeback on a Stripe payment
  store.set("PaySettings/s1", { stripe: { account_id: "acct_1", connected: true } });
  await m.handlePaymentWrite(null, { account_id: "s1", source: "link", source_id: "pl1", status: "succeeded", customer_email: "cb@x.com", mode: "stripe" }, "tx_cb");
  store.set("PayTransaction/tx_cb", { account_id: "s1", source: "link", source_id: "pl1", status: "succeeded", provider_payment_intent: "pi_1", amount_cents: 4900 });
  const ev = (id, account) => ({ id, type: "charge.dispute.created", account, data: { object: { id: "dp_1", charge: "ch_1", payment_intent: "pi_1" } } });
  assert.deepStrictEqual(await pay.handleStripeEvent(ev("evt_other", "acct_2")), { ignored: "account mismatch" });
  assert.strictEqual(docs("MemberAccess").find((g) => g.member_email === "cb@x.com").status, "active");
  assert.deepStrictEqual(await pay.handleStripeEvent(ev("evt_1", "acct_1")), { ok: true });
  assert.deepStrictEqual(calls[calls.length - 1], ["dispute", "tx_cb"]);
  assert.strictEqual(docs("MemberAccess").find((g) => g.member_email === "cb@x.com").revoked_reason, "disputed");
  assert.deepStrictEqual(await pay.handleStripeEvent(ev("evt_1", "acct_1")), { duplicate: true });
  // outside Cloud Functions the default hook does nothing (and never loads firebase-admin)
  const plain = createPaymentsService({ db: fakeDb, provider: {}, billing: {}, automation: null });
  store.set("PaySubscription/sb2", { account_id: "s1", status: "active", mode: "test", product_name: "Gold" });
  await plain.cancelSubscription("s1", "sb2");
});

test("membership emails go out with click / open tracking off; other emails unchanged", async () => {
  reset();
  sgSent.length = 0;
  const { sendEmailInternal } = require("../src/email");
  await sendEmailInternal({ to: "m@x.com", subject: "Welcome", text: "hi", disableTracking: true });
  await sendEmailInternal({ to: "m@x.com", subject: "Other", text: "hi" });
  assert.deepStrictEqual(sgSent[0].trackingSettings, { clickTracking: { enable: false, enableText: false }, openTracking: { enable: false }, ganalytics: { enable: false } });
  assert.strictEqual(sgSent[1].trackingSettings, undefined);
  // and the memberships sender asks for it
  const orig = m.welcomeDeps.send;
  const got = [];
  m.welcomeDeps.send = async (msg) => { got.push(msg); return { success: true }; };
  await grant("tracked@x.com", "o1", { sendWelcome: true });
  m.welcomeDeps.send = orig;
  assert.strictEqual(got[0].disableTracking, true);
});

test("platformSender: credential emails use the platform's SendGrid account, never the sub-account's / agency's", async () => {
  sgSent.length = 0; sgKeys.length = 0; settingsAsked.length = 0;
  const { sendEmailInternal } = require("../src/email");
  // a tenant send (no subAccountId here, so billing stays out of it) vs. a platform send naming a sub-account
  const { clearSenderCache } = require("../src/lib/emailSender");
  clearSenderCache();
  await sendEmailInternal({ to: "m@x.com", subject: "Plain", text: "hi" });
  await sendEmailInternal({ to: "m@x.com", subject: "Set your password", text: "link", subAccountId: "s1", from: "evil@acme.test", senderName: "Acme Academy", platformSender: true, disableTracking: true });
  assert.deepStrictEqual(settingsAsked, [null], "the sub-account's settings are never even loaded");
  assert.strictEqual(sgKeys[1], "SG.platform");
  assert.deepStrictEqual(sgSent[1].from, { email: "no-reply@platform.test", name: "Acme Academy" }, "platform address, caller's display name, no custom from");
  assert.deepStrictEqual(sgSent[1].trackingSettings, { clickTracking: { enable: false, enableText: false }, openTracking: { enable: false }, ganalytics: { enable: false } });
  // a platform-level record an agency once owned is not the platform's: the environment key is used, or nothing
  const saved = platformEmail;
  const envKey = process.env.SENDGRID_API_KEY;
  platformEmail = { ...saved, agency_id: "agX", api_key: "SG.agency" };
  clearSenderCache();
  try {
    delete process.env.SENDGRID_API_KEY;
    await assert.rejects(sendEmailInternal({ to: "m@x.com", subject: "s", text: "t", platformSender: true }), /isn't set up yet/);
  } finally {
    platformEmail = saved;
    if (envKey === undefined) delete process.env.SENDGRID_API_KEY; else process.env.SENDGRID_API_KEY = envKey;
  }
});
