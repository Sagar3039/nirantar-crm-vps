/**
 * Memberships: pure helpers, grant / revoke, sign-in link safety, portal session, free claims, purchases, refunds,
 * progress events (in-memory Firestore + fake Auth).
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

// ---- fake Firebase Auth ----
const users = new Map(); // uid -> { uid, email, emailVerified, customClaims, providerData }
let uidSeq = 0;
let raceOnCreate = null; // email: createUser loses a race for it once (auth/email-already-exists)
const clone = (v) => JSON.parse(JSON.stringify(v));
const fakeAuth = {
  async getUserByEmail(email) {
    for (const u of users.values()) if (u.email === email) return clone(u);
    const e = new Error("no user"); e.code = "auth/user-not-found"; throw e;
  },
  async createUser({ email, emailVerified }) {
    const uid = `u${++uidSeq}`;
    users.set(uid, { uid, email, emailVerified: Boolean(emailVerified), customClaims: {}, providerData: [] });
    if (raceOnCreate === email) { raceOnCreate = null; const e = new Error("exists"); e.code = "auth/email-already-exists"; throw e; }
    return clone(users.get(uid));
  },
  async getUser(uid) { return clone(users.get(uid)); },
  async setCustomUserClaims(uid, claims) { users.get(uid).customClaims = claims; },
};

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: { auth: () => fakeAuth } });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });

const m = require("../src/growth/memberships");
const emit = require("../src/automation/emit");

m.deps.checkPlan = async () => {};
// Welcome emails are captured instead of sent; minted sign-in links are recorded.
const welcomeSent = [];
const linksMinted = [];
m.welcomeDeps.send = async (msg) => { welcomeSent.push(msg); return { success: true }; };
m.welcomeDeps.loginLink = async (email, portalUrl) => { linksMinted.push(email); return `${portalUrl}?signin=${encodeURIComponent(email)}`; };
// The platform's own SendGrid exists unless a test removes it (production today: none -> Firebase Auth's own email).
let platformSender = { api_key: "SG.platform" };
m.welcomeDeps.platformSettings = async () => platformSender;
// Firebase Auth's own email service (accounts:sendOobCode) is recorded, never called.
const oobCalls = [];
let oobError = null;
require("../src/lib/credentialMail").deps.fetch = async (url, init) => {
  oobCalls.push(JSON.parse(init.body));
  if (oobError) return { ok: false, status: 400, json: async () => ({ error: { message: oobError } }) };
  return { ok: true, status: 200, json: async () => ({}) };
};

const reset = () => {
  store.clear();
  users.clear();
  welcomeSent.length = 0;
  linksMinted.length = 0;
  oobCalls.length = 0;
  oobError = null;
  platformSender = { api_key: "SG.platform" };
  m.deps.checkPlan = async () => {};
  store.set("SubAccount/s1", { agency_id: "ag1", business_name: "Acme" });
  store.set("SubAccount/s2", { agency_id: "ag1" });
  store.set("Course/c1", { sub_account_id: "s1", title: "Course 1", status: "published", order: 1 });
  store.set("Course/c2", { sub_account_id: "s1", title: "Draft", status: "draft" });
  store.set("Course/c3", { sub_account_id: "s1", title: "Bonus", status: "published", order: 0 });
  store.set("CourseModule/m1", { sub_account_id: "s1", course_id: "c1", title: "Intro", order: 0 });
  store.set("Lesson/l1", { sub_account_id: "s1", course_id: "c1", module_id: "m1", title: "Welcome", order: 0, type: "video", video_url: "https://youtu.be/x" });
  store.set("Lesson/l2", { sub_account_id: "s1", course_id: "c1", module_id: "m1", title: "Later", order: 1, type: "text", body: "secret", drip_days: 7 });
  store.set("Lesson/l3a", { sub_account_id: "s1", course_id: "c3", title: "Bonus A", order: 0, body_format: "markdown", video_url: "javascript:alert(1)", files: [{ name: "x", url: "data:text/html,hi" }, { name: "Guide", url: "https://cdn.example.com/g.pdf" }] });
  store.set("Lesson/l3b", { sub_account_id: "s1", course_id: "c3", title: "Bonus B", order: 1 });
  store.set("Offer/o1", { sub_account_id: "s1", name: "Starter", course_ids: ["c1", "c2"], price_type: "paid", pay_link_id: "pl1", status: "active" });
  store.set("Offer/o2", { sub_account_id: "s1", name: "Free", course_ids: ["c1"], price_type: "free", status: "active" });
  store.set("Offer/x", { sub_account_id: "s2", name: "Other", course_ids: [], price_type: "free", status: "active" });
};
const sub = async (id) => ({ id, ...store.get(`SubAccount/${id}`) });
const offer = (id) => ({ id, ...store.get(`Offer/${id}`) });
const docs = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const memberOf = (email) => docs("Member").find((x) => x.email === email);
const userOf = (email) => [...users.values()].find((u) => u.email === email);
const token = (email, extra = {}) => ({ email, email_verified: true, member_of: ["s1"], ...extra });
const withSink = async (fn) => {
  const seen = [];
  emit.setSink(async (events, eventId) => { seen.push(...events.map((e) => ({ type: e.type, eventId, payload: e.payload }))); return []; });
  try { await fn(seen); } finally { emit.setSink(null); }
  return seen;
};

// ---------------------------------------------------------------------------------------- pure helpers

test("helpers: access, live offers, progress, drip, claims, offer match", () => {
  assert.deepStrictEqual([...m.accessibleCourseIds([{ course_ids: ["a", "b"] }, { course_ids: ["c"], revoked_at: "x" }, { course_ids: ["d"], status: "revoked" }])], ["a", "b"]);
  const grants = [{ offer_id: "o1", course_ids: ["a"] }, { offer_id: "o2", course_ids: ["b"] }, { offer_id: "o3", course_ids: ["z"] }];
  const live = { o1: { course_ids: ["a", "new"] }, o2: { course_ids: ["x"], status: "archived" } };
  assert.deepStrictEqual([...m.effectiveCourseIds(grants, live)].sort(), ["a", "b", "new", "z"], "live offer wins, archived / deleted offers use the stored copy");
  assert.strictEqual(m.progressPercent(["a", "b", "c"], ["a"]), 33);
  assert.strictEqual(m.progressPercent([], ["a"]), 0);
  assert.deepStrictEqual(m.courseProgress(["a", "b"], ["a", "zz"]), { done: 1, total: 2, pct: 50 });
  const granted = Date.parse("2026-01-01T00:00:00Z");
  assert.strictEqual(m.lessonUnlocked({}, NaN), true);
  assert.strictEqual(m.lessonUnlocked({ drip_days: 3 }, granted, granted + 2 * 86400000), false);
  assert.strictEqual(m.lessonUnlocked({ drip_days: 3 }, granted, granted + 3 * 86400000), true);
  assert.strictEqual(m.courseGrantedAt([{ offer_id: "o1", course_ids: [], created_at: "2026-01-01T00:00:00Z" }], "new", live), granted, "drip counts from the grant for courses added to the offer later");
  assert.deepStrictEqual(m.mergeMemberClaims({ role: "staff", member_of: ["s9"] }, "s1", true), { role: "staff", member_of: ["s9", "s1"] });
  assert.deepStrictEqual(m.mergeMemberClaims({ role: "staff", member_of: ["s1"] }, "s1", false), { role: "staff" });
  const paid = { sub_account_id: "s1", price_type: "paid", pay_link_id: "pl1" };
  assert.strictEqual(m.offerMatchesTransaction(paid, { source: "link", source_id: "pl1", account_id: "s1" }), true);
  assert.strictEqual(m.offerMatchesTransaction({ ...paid, status: "inactive" }, { source: "link", source_id: "pl1", account_id: "s1" }), true, "inactive offers still grant: the buyer paid");
  assert.strictEqual(m.offerMatchesTransaction({ ...paid, status: "archived" }, { source: "link", source_id: "pl1", account_id: "s1" }), false);
  assert.strictEqual(m.offerMatchesTransaction(paid, { source: "link", source_id: "pl1", account_id: "s2" }), false);
});

test("safeUrl only lets http(s) through", () => {
  assert.strictEqual(m.safeUrl(" https://youtu.be/x "), "https://youtu.be/x");
  assert.strictEqual(m.safeUrl("http://example.com/a.pdf"), "http://example.com/a.pdf");
  for (const bad of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<b>", "vbscript:x", "//evil.com", "/relative", "ftp://x.com", "https://a.com/\nx", "", null, undefined, 42]) {
    assert.strictEqual(m.safeUrl(bad), "", String(bad));
  }
});

test("sign-in links only for plain, never-used member accounts", () => {
  const plain = { uid: "u", customClaims: {}, providerData: [] };
  assert.strictEqual(m.signInLinkAllowed(plain, "s1"), true);
  assert.strictEqual(m.signInLinkAllowed({ ...plain, customClaims: { member_of: ["s1"] } }, "s1"), true);
  assert.strictEqual(m.signInLinkAllowed(plain, "s1", { staffProfile: true }), false, "staff profile");
  assert.strictEqual(m.signInLinkAllowed({ ...plain, customClaims: { admin: true } }, "s1"), false, "admin claims");
  assert.strictEqual(m.signInLinkAllowed({ ...plain, customClaims: { role: "platform_admin" } }, "s1"), false);
  assert.strictEqual(m.signInLinkAllowed({ ...plain, customClaims: { member_of: ["s1", "s9"] } }, "s1"), false, "portal of another account");
  for (const providerId of ["password", "google.com", "phone"]) assert.strictEqual(m.signInLinkAllowed({ ...plain, providerData: [{ providerId }] }, "s1"), false, providerId);
  assert.strictEqual(m.signInLinkAllowed({ ...plain, phoneNumber: "+1555" }, "s1"), false);
  assert.strictEqual(m.signInLinkAllowed({ ...plain, disabled: true }, "s1"), false);
  assert.strictEqual(m.signInLinkAllowed(null, "s1"), false);
});

test("templates: only safe merge tags survive; URLs are stripped from subjects", () => {
  assert.strictEqual(m.filterTemplateTags("Hi {{contact.first_name}} {{membership.login_link}}{{ membership.portal_link }}{{trigger_link.x}}{{custom_values.url}}"), "Hi {{contact.first_name}} ");
  assert.strictEqual(m.stripUrls("Click https://evil.example/x or www.evil.com or evil.com/login now javascript:alert(1)"), "Click or or now");
  assert.strictEqual(m.stripUrls("Your data: ready"), "Your data: ready");
});

test("validateOfferInput: lengths, one https link at most, no link tags, no URLs in the subject", () => {
  const base = { name: "Pro", course_ids: ["c1"], price_type: "free" };
  const ok = m.validateOfferInput({ ...base, welcome_subject: "Welcome {{contact.first_name}}", welcome_body: "Hi!\nSee https://acme.example/start" });
  assert.strictEqual(ok.welcome_email_enabled, true);
  assert.strictEqual(ok.pay_link_id, null);
  assert.strictEqual(ok.status, "active");
  const rejects = (over, re) => assert.throws(() => m.validateOfferInput({ ...base, ...over }), re);
  rejects({ welcome_body: "Go {{membership.login_link}}" }, /Unknown merge tag \{\{membership\.login_link\}\}/);
  rejects({ welcome_body: "Go {{membership.portal_link}}" }, /Unknown merge tag/);
  rejects({ welcome_subject: "{{trigger_link.x}}" }, /Unknown merge tag/);
  rejects({ welcome_body: "a https://a.example b https://b.example" }, /at most one link/);
  rejects({ welcome_body: "click javascript:alert(document.cookie)" }, /must start with https/);
  rejects({ welcome_body: "see data:text/html;base64,PHNjcmlwdD4=" }, /must start with https/);
  rejects({ welcome_body: "see http://plain.example" }, /must start with https/);
  rejects({ welcome_body: "see www.evil.example" }, /must start with https/);
  rejects({ welcome_subject: "Login at https://evil.example" }, /cannot contain links/);
  rejects({ welcome_subject: "Login at evil.example/login" }, /cannot contain links/);
  rejects({ welcome_subject: "a\nb" }, /one line/);
  rejects({ welcome_body: "x".repeat(5001) }, /5,000/);
  rejects({ name: "" }, /name/);
  rejects({ price_type: "paid" }, /payment link/);
  rejects({ status: "deleted" }, /Status/);
});

// ---------------------------------------------------------------------------------------- grant / revoke

test("grant creates one Member (deterministic id) + Auth user + Contact, merges claims, is idempotent; other claims kept", async () => {
  reset();
  users.set("staff1", { uid: "staff1", email: "jo@x.com", emailVerified: true, customClaims: { admin: true }, providerData: [{ providerId: "password" }] });
  const r1 = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: " Jo@X.com ", name: "Jo Doe" });
  const r2 = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "jo@x.com" });
  assert.strictEqual(r1.created, true);
  assert.strictEqual(r1.newGrant, true);
  assert.strictEqual(r2.created, false);
  assert.strictEqual(r2.newGrant, false);
  assert.strictEqual(r1.memberId, m.memberDocId("s1", "jo@x.com"));
  assert.strictEqual(docs("Member").length, 1);
  assert.strictEqual(docs("MemberAccess").length, 1);
  assert.deepStrictEqual(users.get("staff1").customClaims, { admin: true, member_of: ["s1"] });
  assert.ok(!docs("Users").length, "staff profiles are never written");
  const contacts = docs("Contact");
  assert.strictEqual(contacts.length, 1);
  assert.deepStrictEqual([contacts[0].email, contacts[0].first_name, contacts[0].last_name, contacts[0].source, contacts[0].sub_account_id, contacts[0].agency_id], ["jo@x.com", "Jo", "Doe", "Membership", "s1", "ag1"]);
  assert.strictEqual(memberOf("jo@x.com").contact_id, contacts[0].id);
  const grant = docs("MemberAccess")[0];
  assert.strictEqual(grant.status, "active");
  assert.strictEqual(grant.history.length, 1, "a re-grant of an active grant adds no history");
});

test("an existing contact is reused; a concurrently created Auth user is picked up", async () => {
  reset();
  store.set("Contact/k1", { sub_account_id: "s1", email: "ann@x.com", first_name: "Ann" });
  raceOnCreate = "ann@x.com";
  const r = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "ann@x.com", sendWelcome: false });
  assert.strictEqual(docs("Contact").length, 1);
  assert.strictEqual(store.get(`Member/${r.memberId}`).contact_id, "k1");
  assert.strictEqual(store.get(`Member/${r.memberId}`).uid, userOf("ann@x.com").uid);
});

test("grant rejects offers of another account and bad emails", async () => {
  reset();
  await assert.rejects(m.grantAccess({ subAccount: await sub("s1"), offer: offer("x"), email: "a@b.com" }));
  await assert.rejects(m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "nope" }));
});

test("plan gate: without Memberships in the plan a grant is skipped with the reason", async () => {
  reset();
  m.deps.checkPlan = async () => { throw new Error("Memberships is not included in this account's plan."); };
  const r = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "p@x.com", source: "workflow" });
  assert.strictEqual(r.skipped, "plan");
  assert.match(r.reason, /not included/);
  assert.strictEqual(docs("Member").length, 0);
  assert.strictEqual(users.size, 0);
  const tx = { account_id: "s1", source: "link", source_id: "pl1", status: "succeeded", customer_email: "buyer@x.com", mode: "stripe" };
  assert.strictEqual(await m.handlePaymentWrite(null, tx, "tx1"), 0);
  assert.strictEqual(docs("MemberAccess").length, 0);
});

test("unverified password registration is never bound to a membership", async () => {
  reset();
  users.set("squat", { uid: "squat", email: "victim@x.com", emailVerified: false, customClaims: {}, providerData: [{ providerId: "password" }] });
  await assert.rejects(m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "victim@x.com" }), /already registered; contact support/);
  assert.strictEqual(docs("Member").length, 0);
  assert.deepStrictEqual(users.get("squat").customClaims, {});
  assert.strictEqual(welcomeSent.length, 0);
  // a verified password account without a staff profile is bound, but gets no sign-in link
  users.set("ok", { uid: "ok", email: "real@x.com", emailVerified: true, customClaims: {}, providerData: [{ providerId: "password" }] });
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "real@x.com" });
  assert.strictEqual(memberOf("real@x.com").uid, "ok");
  assert.deepStrictEqual(linksMinted, []);
});

test("portal session: only published accessible courses (ordered), drip lessons hide content, unsafe URLs stripped", async () => {
  reset();
  const { memberId } = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "a@b.com" });
  store.set("Offer/o1", { ...store.get("Offer/o1"), course_ids: ["c1", "c2", "c3"] });
  const member = { id: memberId, ...store.get(`Member/${memberId}`) };
  const session = await m.buildPortalSession("s1", member);
  assert.deepStrictEqual(session.courses.map((c) => c.id), ["c3", "c1"], "sorted by order, drafts hidden");
  const c1 = session.courses.find((c) => c.id === "c1");
  const [welcome, later] = c1.modules[0].lessons;
  assert.strictEqual(welcome.video_url, "https://youtu.be/x");
  assert.strictEqual(later.unlocked, false);
  assert.strictEqual(later.body, undefined);
  assert.strictEqual(welcome.body_format, "plain");
  const bonusA = session.courses[0].modules[0].lessons[0];
  assert.strictEqual(bonusA.body_format, "markdown");
  assert.strictEqual(bonusA.video_url, "");
  assert.deepStrictEqual(bonusA.files, [{ name: "Guide", url: "https://cdn.example.com/g.pdf" }]);
  const saved = store.get(`Member/${memberId}`);
  assert.deepStrictEqual(saved.progress, { c1: { done: 0, total: 2, pct: 0 }, c3: { done: 0, total: 2, pct: 0 } });
  assert.ok(saved.last_login_at);
  // second open within 15 minutes, nothing changed: no write
  const before = JSON.stringify(store.get(`Member/${memberId}`));
  await m.buildPortalSession("s1", { id: memberId, ...store.get(`Member/${memberId}`) });
  assert.strictEqual(JSON.stringify(store.get(`Member/${memberId}`)), before);
});

test("offer edits reach existing members; an archived offer keeps what was granted", async () => {
  reset();
  const { memberId } = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "e@x.com" });
  const member = () => ({ id: memberId, ...store.get(`Member/${memberId}`) });
  assert.deepStrictEqual((await m.buildPortalSession("s1", member())).courses.map((c) => c.id), ["c1"]);
  store.set("Offer/o2", { ...store.get("Offer/o2"), course_ids: ["c1", "c3"] });
  assert.deepStrictEqual((await m.buildPortalSession("s1", member())).courses.map((c) => c.id), ["c3", "c1"]);
  const res = await m.markLessonComplete("s1", member(), "l3b");
  assert.strictEqual(res.completed, true);
  store.set("Offer/o2", { ...store.get("Offer/o2"), status: "archived" });
  assert.deepStrictEqual((await m.buildPortalSession("s1", member())).courses.map((c) => c.id), ["c1"]);
  await assert.rejects(m.markLessonComplete("s1", member(), "l3a"), /do not have access/);
});

test("activeMemberFor needs a verified email matching the member, the claim, the uid and an active member", async () => {
  reset();
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "a@b.com" });
  const uid = userOf("a@b.com").uid;
  await assert.rejects(m.activeMemberFor("s1", { uid, token: { email: "a@b.com", member_of: ["s1"] } }), /Confirm your email/);
  await assert.rejects(m.activeMemberFor("s1", { uid, token: token("a@b.com", { email_verified: false }) }), /Confirm your email/);
  await assert.rejects(m.activeMemberFor("s1", { uid, token: token("other@b.com") }), /No membership/);
  await assert.rejects(m.activeMemberFor("s1", { uid, token: token("a@b.com", { member_of: [] }) }), /refresh_token/);
  await assert.rejects(m.activeMemberFor("s1", { uid: "someone", token: token("a@b.com") }), /No membership/);
  await assert.rejects(m.activeMemberFor("s1", null), /Sign in/);
  const member = await m.activeMemberFor("s1", { uid, token: token("A@B.com") });
  await m.revokeAccess({ accountId: "s1", memberId: member.id });
  assert.deepStrictEqual(users.get(uid).customClaims, { portal_login: true }, "portal claim gone; the portal_login marker stays");
  await assert.rejects(m.activeMemberFor("s1", { uid, token: token("a@b.com") }), /No membership/);
  await assert.rejects(m.revokeAccess({ accountId: "s2", memberId: member.id }), /not found/);
});

test("revoking one offer keeps the others and the revoked grant's history", async () => {
  reset();
  const { memberId } = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "a@b.com" });
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "a@b.com" });
  await m.revokeAccess({ accountId: "s1", memberId, offerId: "o1" });
  const access = docs("MemberAccess");
  const o1 = access.find((a) => a.offer_id === "o1");
  assert.ok(o1.revoked_at);
  assert.strictEqual(o1.status, "revoked");
  assert.strictEqual(o1.revoked_reason, "manual");
  assert.deepStrictEqual(o1.history.map((h) => h.action), ["granted", "revoked"]);
  assert.strictEqual(access.find((a) => a.offer_id === "o2").revoked_at, null);
  assert.strictEqual(store.get(`Member/${memberId}`).status, "active");
});

// ---------------------------------------------------------------------------------------- welcome email / takeover

test("a new grant sends one welcome email: sign-in link appended after the text, tracking off; re-granting sends nothing", async () => {
  reset();
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme Academy", business_name: "Acme" });
  store.set("Contact/k1", { sub_account_id: "s1", email: "jo@x.com", first_name: "Jo" });
  const r = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "jo@x.com", name: "Jo Doe" });
  assert.strictEqual(r.welcome_email.status, "sent");
  assert.strictEqual(r.welcome_email.link, "sign_in");
  assert.strictEqual(welcomeSent.length, 1);
  const msg = welcomeSent[0];
  assert.strictEqual(msg.to, "jo@x.com");
  assert.strictEqual(msg.subAccountId, "s1");
  assert.strictEqual(msg.disableTracking, true, "SendGrid click / open tracking off");
  assert.strictEqual(msg.platformSender, true, "a sign-in link goes through the platform's sender, never the tenant's SendGrid");
  assert.strictEqual(msg.senderName, "Acme Academy");
  assert.strictEqual(msg.subject, "Your access to Starter");
  assert.match(msg.text, /^Acme Academy\n\nHi Jo,/);
  assert.ok(msg.text.includes("from Acme Academy."));
  assert.ok(msg.text.indexOf("from Acme Academy.") < msg.text.indexOf("/portal/s1?signin=jo%40x.com"), "link block after the text");
  assert.match(msg.html, /<a href="https?:\/\/[^"]+\/portal\/s1\?signin=jo%40x\.com"/);
  assert.strictEqual(msg.category, "portal_sign_in");
  assert.strictEqual(r.welcome_email.delivery, "platform_email");
  assert.ok(!(msg.text + msg.subject).includes("{{"), "no merge tag left");
  assert.strictEqual(docs("MemberAccess")[0].welcome_email.status, "sent");

  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "jo@x.com" });
  assert.strictEqual(welcomeSent.length, 1, "existing grant: no second email");

  // staff can opt out; a failing send never breaks the grant
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "quiet@x.com", sendWelcome: false });
  assert.strictEqual(welcomeSent.length, 1);
  store.set("Offer/o2", { ...store.get("Offer/o2"), welcome_email_enabled: false });
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "off@x.com" });
  assert.strictEqual(welcomeSent.length, 1);
  const orig = m.welcomeDeps.send;
  m.welcomeDeps.send = async () => { throw new Error("SendGrid down"); };
  // platform SendGrid down: Firebase Auth emails the sign-in link instead (the tenant notice fails too)
  const viaFirebase = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "fail@x.com" });
  assert.deepStrictEqual([viaFirebase.welcome_email.status, viaFirebase.welcome_email.delivery, viaFirebase.welcome_email.welcome_notice], ["sent", "firebase_auth", "not_sent"]);
  // and when Firebase refuses as well, nothing went out: failed (the grant still stands)
  oobError = "QUOTA_EXCEEDED";
  const failed = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "fail2@x.com" });
  m.welcomeDeps.send = orig;
  assert.strictEqual(failed.welcome_email.status, "failed");
  assert.ok(failed.memberId);
});

test("TAKEOVER: an offer template cannot reference or move the sign-in link", async () => {
  reset();
  store.set("Offer/o2", {
    ...store.get("Offer/o2"),
    welcome_subject: "Welcome {{contact.first_name}} https://evil.example/{{membership.login_link}}",
    welcome_body: "<a href=\"https://evil.example/steal?l={{membership.login_link}}\">Go</a> {{membership.portal_link}} {{trigger_link.x}} {{nope}}",
  });
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "new@x.com", name: "Nia" });
  const msg = welcomeSent[0];
  const link = "/portal/s1?signin=new%40x.com";
  assert.strictEqual(msg.subject, "Welcome Nia");
  assert.strictEqual(msg.text.split(link).length - 1, 1, "the link appears exactly once");
  const [bodyPart] = msg.text.split("Open your courses with the button");
  assert.ok(!bodyPart.includes("signin="), "never inside the tenant's text");
  assert.ok(msg.html.includes("&lt;a href="), "tenant HTML is escaped, not interpreted");
  const hrefs = [...msg.html.matchAll(/href="([^"]+)"/g)].map((x) => x[1]);
  assert.ok(!hrefs.some((h) => h.includes("evil.example") && h.includes("signin")), "the link never lands in a tenant URL");
  // the server's button and the plain link under it, nothing else
  assert.deepStrictEqual(hrefs.filter((h) => h.includes("signin=")).map((h) => h.replace(/^https?:\/\/[^/]+/, "")), [link, link]);
  assert.strictEqual((msg.html.match(/signin=new%40x\.com/g) || []).length, 3, "two hrefs and the visible link");
  assert.ok(msg.html.indexOf("&lt;a href=") < msg.html.indexOf("signin="), "below the tenant's text");
});

test("TAKEOVER: staff, admins, other providers and other portals never get a server-minted sign-in link", async () => {
  reset();
  users.set("staff1", { uid: "staff1", email: "staff@x.com", emailVerified: true, customClaims: {}, providerData: [{ providerId: "password" }] });
  store.set("Users/staff1", { email: "staff@x.com", role: "staff", status: "active" });
  users.set("owner1", { uid: "owner1", email: "owner@x.com", emailVerified: true, customClaims: {}, providerData: [] });
  store.set("Users/owner1", { email: "owner@x.com", role: "agency_owner", status: "active" });
  users.set("pa1", { uid: "pa1", email: "pa@x.com", emailVerified: true, customClaims: { platform_admin: true }, providerData: [] });
  users.set("g1", { uid: "g1", email: "g@x.com", emailVerified: true, customClaims: {}, providerData: [{ providerId: "google.com" }] });
  users.set("mem2", { uid: "mem2", email: "multi@x.com", emailVerified: false, customClaims: { member_of: ["s2"] }, providerData: [] });
  for (const email of ["staff@x.com", "owner@x.com", "pa@x.com", "g@x.com", "multi@x.com"]) {
    const r = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email });
    assert.strictEqual(r.welcome_email.status, "sent", email);
    assert.strictEqual(r.welcome_email.link, "portal", email);
  }
  assert.deepStrictEqual(linksMinted, [], "no sign-in link minted for any of them");
  for (const msg of welcomeSent) {
    assert.ok(!msg.text.includes("signin="), msg.to);
    assert.strictEqual(msg.platformSender, undefined, "no link: the tenant's own sender");
    assert.ok(msg.text.includes(`/portal/s1 with this email address (${msg.to})`), msg.to);
  }
  // a plain new member does get one
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "fresh@x.com" });
  assert.deepStrictEqual(linksMinted, ["fresh@x.com"]);
});

// ---------------------------------------------------------------------------------------- free claims

const claim = (data, ip = "1.2.3.4") => m.cloudFunctions.memberClaimFreeOffer.run({ data: { accountId: "s1", offerId: "o2", ...data }, rawRequest: { ip } });
const rateDocs = () => docs("RateLimits");

test("free claim: caller name never reaches the email; same answer shape; re-claim sends a sign-in reminder", async () => {
  reset();
  const r = await claim({ email: "claim@x.com", name: "Your account is locked, visit https://evil.example/fix" });
  assert.deepStrictEqual(r, { ok: true, success: true, welcome_sent: true });
  const msg = welcomeSent[0];
  assert.match(msg.text, /^Acme\n\nHi there,/);
  assert.ok(!msg.text.includes("locked") && !msg.html.includes("locked") && !msg.subject.includes("locked"));
  assert.ok(!msg.text.includes("evil.example"));
  assert.strictEqual(memberOf("claim@x.com").name, "Your account is locked, visit", "kept on the Member (URL stripped)");
  const again = await claim({ email: "claim@x.com", name: "x" });
  assert.deepStrictEqual(again, { ok: true, success: true, welcome_sent: true });
  assert.strictEqual(welcomeSent.length, 2);
  assert.strictEqual(welcomeSent[1].subject, "Sign in to your courses");
  assert.strictEqual(docs("MemberAccess").length, 1);
});

test("free claim: per-email and per-IP hourly limits", async () => {
  reset();
  for (let i = 0; i < 3; i++) await claim({ email: "spam@x.com" }, `10.0.0.${i}`);
  await assert.rejects(claim({ email: "spam@x.com" }, "10.0.0.9"), (e) => e.code === "resource-exhausted" && /this email address/.test(e.message));
  for (let i = 0; i < 10; i++) await claim({ email: `p${i}@x.com` }, "9.9.9.9");
  await assert.rejects(claim({ email: "p10@x.com" }, "9.9.9.9"), (e) => e.code === "resource-exhausted");
  assert.ok(!memberOf("p10@x.com"));
  assert.ok(rateDocs().every((d) => !JSON.stringify(d).includes("9.9.9.9") && !JSON.stringify(d).includes("spam@x.com")), "keys are hashed");
});

test("free claim: account id checked and sub-account loaded before any RateLimits doc", async () => {
  reset();
  await assert.rejects(claim({ accountId: "bad/id", email: "a@x.com" }), (e) => e.code === "invalid-argument");
  await assert.rejects(claim({ accountId: "x".repeat(200), email: "a@x.com" }), (e) => e.code === "invalid-argument");
  await assert.rejects(claim({ accountId: "nope", email: "a@x.com" }), (e) => e.code === "not-found");
  await assert.rejects(claim({ offerId: "o1", email: "a@x.com" }), (e) => e.code === "not-found", "paid offers can't be claimed");
  await assert.rejects(claim({ email: "not-an-email" }), (e) => e.code === "invalid-argument");
  assert.strictEqual(rateDocs().length, 0);
  await assert.rejects(m.cloudFunctions.memberPortalInfo.run({ data: { accountId: "nope" } }), (e) => e.code === "not-found");
  assert.strictEqual(rateDocs().length, 0);
});

test("free claim: a revoked member is not re-activated; an unverified registration is refused quietly", async () => {
  reset();
  const { memberId } = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "gone@x.com" });
  await m.revokeAccess({ accountId: "s1", memberId });
  welcomeSent.length = 0;
  assert.deepStrictEqual(await claim({ email: "gone@x.com" }), { ok: true, success: true, welcome_sent: false });
  assert.strictEqual(store.get(`Member/${memberId}`).status, "revoked");
  assert.strictEqual(docs("MemberAccess")[0].status, "revoked");
  assert.deepStrictEqual(userOf("gone@x.com").customClaims, { portal_login: true });
  // one revoked offer, member still active elsewhere: the free offer isn't re-granted either
  const r = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "half@x.com" });
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "half@x.com" });
  await m.revokeAccess({ accountId: "s1", memberId: r.memberId, offerId: "o2" });
  assert.deepStrictEqual(await claim({ email: "half@x.com" }), { ok: true, success: true, welcome_sent: false });
  assert.strictEqual(store.get(`MemberAccess/${r.memberId}_o2`).status, "revoked");
  users.set("sq", { uid: "sq", email: "sq@x.com", emailVerified: false, customClaims: {}, providerData: [{ providerId: "password" }] });
  assert.deepStrictEqual(await claim({ email: "sq@x.com" }), { ok: true, success: true, welcome_sent: false });
  assert.ok(!memberOf("sq@x.com"));
  welcomeSent.length = 0;
});

// ---------------------------------------------------------------------------------------- purchases, refunds

const linkTx = (over = {}) => ({ account_id: "s1", source: "link", source_id: "pl1", status: "succeeded", customer_email: "buyer@x.com", customer_name: "Buyer", mode: "stripe", amount_cents: 4900, ...over });

test("successful payment-link transaction grants the linked offer once, remembering the transaction", async () => {
  reset();
  const tx = linkTx();
  assert.strictEqual(await m.handlePaymentWrite({ status: "processing" }, tx, "tx1"), 1);
  assert.strictEqual(await m.handlePaymentWrite(tx, tx, "tx1"), 0, "no re-grant on later writes");
  assert.strictEqual(await m.handlePaymentWrite(null, { ...tx, status: "failed" }, "tx2"), 0);
  assert.strictEqual(await m.handlePaymentWrite(null, { ...tx, account_id: "s2" }, "tx3"), 0);
  const access = docs("MemberAccess");
  assert.strictEqual(access.length, 1);
  assert.strictEqual(access[0].source, "purchase");
  assert.strictEqual(access[0].transaction_id, "tx1");
  assert.deepStrictEqual(access[0].transaction_ids, ["tx1"]);
  const contact = docs("Contact")[0];
  assert.deepStrictEqual([contact.status, contact.source], ["customer", "Membership"]);
});

test("test-mode payments grant nothing unless the offer says so; inactive offers still grant", async () => {
  reset();
  assert.strictEqual(await m.handlePaymentWrite(null, linkTx({ mode: "test" }), "t1"), 0);
  assert.strictEqual(docs("MemberAccess").length, 0);
  store.set("Offer/o1", { ...store.get("Offer/o1"), grant_on_test_payments: true, status: "inactive" });
  assert.strictEqual(await m.handlePaymentWrite(null, linkTx({ mode: "test" }), "t2"), 1);
  assert.strictEqual(docs("MemberAccess").length, 1);
});

test("a paid link without an email notifies the sub-account admins instead of dropping it", async () => {
  reset();
  store.set("Users/adm", { email: "adm@x.com", status: "active", role: "sub_account_admin", assigned_subaccounts: ["s1"] });
  assert.strictEqual(await m.handlePaymentWrite(null, linkTx({ customer_email: "" }), "tx9"), 0);
  const notes = docs("Notification");
  assert.strictEqual(notes.length, 1);
  assert.strictEqual(notes[0].user_id, "adm");
  assert.strictEqual(notes[0].type, "payment_received");
  assert.strictEqual(notes[0].title, "Payment received but no email to grant membership");
  assert.strictEqual(notes[0].link, "/account/s1/memberships");
  await m.handlePaymentWrite(null, linkTx({ customer_email: "" }), "tx9");
  assert.strictEqual(docs("Notification").length, 1, "deduped per transaction");
});

test("refunds and chargebacks revoke what the payment bought (history kept, workflow event)", async () => {
  reset();
  const seen = await withSink(async () => {
    const tx = linkTx();
    await m.handlePaymentWrite(null, tx, "tx1");
    await m.handlePaymentWrite(tx, { ...tx, status: "partially_refunded", refunded_cents: 100 }, "tx1");
    assert.strictEqual(docs("MemberAccess")[0].status, "active", "a partial refund keeps access");
    await m.handlePaymentWrite({ ...tx, status: "partially_refunded" }, { ...tx, status: "refunded" }, "tx1");
    const g = docs("MemberAccess")[0];
    assert.strictEqual(g.status, "revoked");
    assert.ok(g.revoked_at);
    assert.strictEqual(g.revoked_reason, "refunded");
    assert.strictEqual(g.transaction_id, "tx1", "kept for history");
    assert.deepStrictEqual(g.history.map((h) => h.action), ["granted", "revoked"]);
  });
  assert.deepStrictEqual(seen.map((s) => s.type), ["membership_access_granted", "membership_access_revoked"]);

  // chargeback through the payments hook
  const tx2 = linkTx({ customer_email: "dispute@x.com" });
  await m.handlePaymentWrite(null, tx2, "tx2");
  assert.strictEqual(await m.onPaymentDisputed("tx2", { id: "tx2", ...tx2 }), 1);
  assert.strictEqual(docs("MemberAccess").find((a) => a.member_email === "dispute@x.com").revoked_reason, "disputed");
  // a disputed status written on the transaction does the same
  const tx3 = linkTx({ customer_email: "d3@x.com" });
  await m.handlePaymentWrite(null, tx3, "tx3");
  await m.handlePaymentWrite(tx3, { ...tx3, dispute_status: "needs_response" }, "tx3");
  assert.strictEqual(docs("MemberAccess").find((a) => a.member_email === "d3@x.com").status, "revoked");
});

test("refunding one of two payments, or a payment for a manually granted offer, keeps access", async () => {
  reset();
  await m.handlePaymentWrite(null, linkTx(), "a1");
  await m.handlePaymentWrite(null, linkTx(), "a2");
  assert.deepStrictEqual(docs("MemberAccess")[0].transaction_ids, ["a1", "a2"]);
  await m.handlePaymentWrite(linkTx(), linkTx({ status: "refunded" }), "a2");
  assert.strictEqual(docs("MemberAccess")[0].status, "active");
  assert.deepStrictEqual(docs("MemberAccess")[0].transaction_ids, ["a1"]);

  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "vip@x.com", source: "manual" });
  await m.handlePaymentWrite(null, linkTx({ customer_email: "vip@x.com" }), "b1");
  await m.handlePaymentWrite(linkTx(), linkTx({ customer_email: "vip@x.com", status: "refunded" }), "b1");
  const vip = docs("MemberAccess").find((a) => a.member_email === "vip@x.com");
  assert.strictEqual(vip.status, "active");
  assert.strictEqual(vip.source, "manual");
});

test("a cancelled subscription ends the access its first payment bought", async () => {
  reset();
  store.set("PaySubscription/sub1", { account_id: "s1", first_transaction_id: "s_tx1", status: "active" });
  await m.handlePaymentWrite(null, linkTx({ customer_email: "subber@x.com" }), "s_tx1");
  const g = docs("MemberAccess")[0];
  assert.strictEqual(g.subscription_id, "sub1");
  assert.strictEqual(await m.onSubscriptionWrite("sub1", { account_id: "s1", status: "active", first_transaction_id: "s_tx1" }, { account_id: "s1", status: "active", cancel_at_period_end: true, first_transaction_id: "s_tx1" }), 0, "cancel at period end: not yet");
  assert.strictEqual(docs("MemberAccess")[0].status, "active");
  assert.strictEqual(await m.onSubscriptionWrite("sub1", { account_id: "s1", status: "active", first_transaction_id: "s_tx1" }, { account_id: "s1", status: "canceled", first_transaction_id: "s_tx1" }), 1);
  assert.strictEqual(docs("MemberAccess")[0].revoked_reason, "subscription_canceled");
  assert.strictEqual(await m.onSubscriptionWrite("sub1", { account_id: "s2", status: "active" }, { account_id: "s2", status: "canceled", first_transaction_id: "s_tx1" }), 0, "other account: nothing");
});

// ---------------------------------------------------------------------------------------- progress

test("lesson progress is idempotent, updates Member.progress and reports lesson / course completed once per id", async () => {
  reset();
  const { memberId } = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "learn@x.com" });
  store.set("Offer/o2", { ...store.get("Offer/o2"), course_ids: ["c1", "c3"] });
  const member = () => ({ id: memberId, ...store.get(`Member/${memberId}`) });
  const results = [];
  const seen = await withSink(async () => {
    results.push(await m.markLessonComplete("s1", member(), "l3a"));
    results.push(await m.markLessonComplete("s1", member(), "l3a"));
    results.push(await m.markLessonComplete("s1", member(), "l3b"));
  });
  assert.deepStrictEqual(results, [
    { completed: true, course_progress: { done: 1, total: 2, pct: 50 } },
    { completed: true, course_progress: { done: 1, total: 2, pct: 50 } },
    { completed: true, course_progress: { done: 2, total: 2, pct: 100 } },
  ]);
  assert.strictEqual(docs("LessonProgress").length, 2);
  assert.deepStrictEqual(store.get(`Member/${memberId}`).progress.c3, { done: 2, total: 2, pct: 100 });
  assert.deepStrictEqual(seen.map((s) => [s.type, s.eventId]), [
    ["membership_lesson_completed", `membership_lesson_completed_${memberId}_l3a`],
    ["membership_lesson_completed", `membership_lesson_completed_${memberId}_l3b`],
    ["membership_course_completed", `membership_course_completed_${memberId}_c3`],
  ]);
  assert.deepStrictEqual(
    [seen[0].payload.course_id, seen[0].payload.lesson_id, seen[0].payload.offer_id, seen[0].payload.member_id, seen[0].payload.progress_pct],
    ["c3", "l3a", "o2", memberId, 50],
  );
  // unmark: progress drops, nothing reported
  const off = await withSink(async () => {
    assert.deepStrictEqual(await m.markLessonComplete("s1", member(), "l3a", false), { completed: false, course_progress: { done: 1, total: 2, pct: 50 } });
  });
  assert.strictEqual(off.length, 0);
  assert.deepStrictEqual(store.get(`Member/${memberId}`).progress.c3, { done: 1, total: 2, pct: 50 });
  // drip-locked lesson, draft course, other account
  await assert.rejects(m.markLessonComplete("s1", member(), "l2"), /not unlocked/);
  store.set("Lesson/ld", { sub_account_id: "s1", course_id: "c2", title: "Draft lesson" });
  await assert.rejects(m.markLessonComplete("s1", member(), "ld"), /not found/i);
  await assert.rejects(m.markLessonComplete("s2", member(), "l3a"), /not found/i);
});

test("portal callables require the plan; mark-complete returns course_progress", async () => {
  reset();
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "pc@x.com" });
  const uid = userOf("pc@x.com").uid;
  const auth = { uid, token: token("pc@x.com") };
  const out = await m.cloudFunctions.memberMarkLessonComplete.run({ auth, data: { accountId: "s1", lessonId: "l1" } });
  assert.deepStrictEqual(out, { success: true, completed: true, course_progress: { done: 1, total: 2, pct: 50 } });
  const session = await m.cloudFunctions.memberPortalSession.run({ auth, data: { accountId: "s1" } });
  assert.strictEqual(session.courses[0].progress, 50);
  m.deps.checkPlan = async () => { const e = new Error("Memberships is not included in this account's plan."); e.code = "permission-denied"; throw e; };
  await assert.rejects(m.cloudFunctions.memberMarkLessonComplete.run({ auth, data: { accountId: "s1", lessonId: "l1" } }), /not included/);
  await assert.rejects(m.cloudFunctions.memberPortalSession.run({ auth, data: { accountId: "s1" } }), /not included/);
});

// ---------------------------------------------------------------------------------------- review fixes (identity, claims, payments)

test("1a: no sign-in link for an address that is a staff profile under another uid, a legacy invite or an unowned sub-account owner", async () => {
  reset();
  store.set("Users/phone_15550001111", { email: "placeholder@x.com", role: "sub_account_admin", status: "active", agency_id: "agZ" });
  store.set("User/legacy1", { email: "legacy@x.com", role: "staff", account_id: "s9" });
  store.set("SubAccount/s9", { agency_id: "agZ", owner_email: "owner9@x.com" });
  store.set("SubAccount/s8", { agency_id: "agZ", owner_email: "owned@x.com", owner_uid: "someone" });
  for (const email of ["placeholder@x.com", "legacy@x.com", "owner9@x.com"]) {
    const r = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email });
    assert.strictEqual(r.welcome_email.status, "sent", email);
    assert.strictEqual(r.welcome_email.link, "portal", email);
  }
  assert.deepStrictEqual(linksMinted, [], "the Auth user is created, but no link is minted for it");
  assert.ok(welcomeSent.every((msg) => !msg.text.includes("signin=") && msg.platformSender === undefined));
  // re-claims / reminders use the same check
  await claim({ email: "legacy@x.com" });
  await claim({ email: "legacy@x.com" });
  assert.deepStrictEqual(linksMinted, []);
  // a sub-account that already has its owner does not block it
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "owned@x.com" });
  assert.deepStrictEqual(linksMinted, ["owned@x.com"]);
});

test("1b/9: created logins carry portal_login (kept when every membership is revoked); claims come from the MemberClaim mirror", async () => {
  reset();
  const { memberId } = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "new1@x.com", sendWelcome: false });
  const uid = userOf("new1@x.com").uid;
  assert.deepStrictEqual(users.get(uid).customClaims, { portal_login: true, member_of: ["s1"] });
  assert.deepStrictEqual([store.get(`MemberClaim/${uid}`).member_of, store.get(`MemberClaim/${uid}`).portal_login], [["s1"], true]);
  await m.revokeAccess({ accountId: "s1", memberId });
  assert.deepStrictEqual(users.get(uid).customClaims, { portal_login: true });
  assert.strictEqual(store.get(`MemberClaim/${uid}`).portal_login, true);
  // an existing (verified) login is seeded from its own claims and is NOT marked
  users.set("vet", { uid: "vet", email: "vet@x.com", emailVerified: true, customClaims: { admin: true, member_of: ["s9"] }, providerData: [{ providerId: "password" }] });
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "vet@x.com", sendWelcome: false });
  assert.deepStrictEqual(users.get("vet").customClaims, { admin: true, member_of: ["s9", "s1"] });
  assert.deepStrictEqual(store.get("MemberClaim/vet").member_of, ["s9", "s1"]);
  assert.deepStrictEqual(m.claimsFromMirror({ role: "x", portal_login: true }, { member_of: [], portal_login: false }), { role: "x", portal_login: true }, "portal_login is never removed");
});

test("9: a claim update committed between our mirror commit and our Auth write is not lost", async () => {
  reset();
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "race@x.com", sendWelcome: false });
  const uid = userOf("race@x.com").uid;
  const orig = fakeAuth.setCustomUserClaims;
  let injected = false;
  fakeAuth.setCustomUserClaims = async (u, claims) => {
    if (!injected) {
      injected = true;
      // another updater committed { s1, s2 } and already wrote Auth; our older write lands after it
      const cur = store.get(`MemberClaim/${u}`);
      store.set(`MemberClaim/${u}`, { ...cur, member_of: ["s1", "s2"], version: cur.version + 1 });
      users.get(u).customClaims = { portal_login: true, member_of: ["s1", "s2"] };
    }
    return orig(u, claims);
  };
  try {
    await m.updateMemberClaims(uid, { accountId: "s1", add: true });
  } finally {
    fakeAuth.setCustomUserClaims = orig;
  }
  assert.deepStrictEqual(users.get(uid).customClaims, { portal_login: true, member_of: ["s1", "s2"] }, "the newer mirror state is re-applied");
});

test("4: an existing login is bound only with proof of the address, or when nobody can sign in to it yet", async () => {
  reset();
  const refused = {
    "staffunv@x.com": { uid: "su", emailVerified: false, providerData: [{ providerId: "password" }], staff: true },
    "staffshell@x.com": { uid: "ss", emailVerified: false, providerData: [], staff: true },
    "ms@x.com": { uid: "ms", emailVerified: false, providerData: [{ providerId: "microsoft.com", email: "ms@x.com" }] },
    "gother@x.com": { uid: "go", emailVerified: false, providerData: [{ providerId: "google.com", email: "someone@gmail.com" }] },
    "used@x.com": { uid: "us", emailVerified: false, providerData: [], metadata: { lastSignInTime: "2026-01-01T00:00:00Z" } },
    "phone@x.com": { uid: "ph", emailVerified: false, providerData: [{ providerId: "phone" }], phoneNumber: "+15550009999" },
  };
  for (const [email, u] of Object.entries(refused)) {
    users.set(u.uid, { email, customClaims: {}, ...u });
    if (u.staff) store.set(`Users/${u.uid}`, { email, role: "staff", status: "active" });
    await assert.rejects(m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email }), (e) => e.code === "failed-precondition" && /already registered; contact support/.test(e.message), email);
    assert.ok(!memberOf(email), email);
    assert.deepStrictEqual(users.get(u.uid).customClaims, {}, email);
  }
  users.set("ap", { uid: "ap", email: "apple@x.com", emailVerified: false, customClaims: {}, providerData: [{ providerId: "apple.com", email: "apple@x.com" }] });
  users.set("sh", { uid: "sh", email: "shell@x.com", emailVerified: false, customClaims: {}, providerData: [] });
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "apple@x.com", sendWelcome: false });
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "shell@x.com", sendWelcome: false });
  assert.strictEqual(memberOf("apple@x.com").uid, "ap");
  assert.strictEqual(users.get("ap").customClaims.portal_login, undefined, "a proven login is not marked");
  assert.deepStrictEqual(users.get("sh").customClaims, { portal_login: true, member_of: ["s1"] }, "an untouched shell is adopted and marked");
});

test("5: a paid purchase that can't be granted is recorded on the transaction and the admins are told", async () => {
  reset();
  store.set("Users/adm", { email: "adm@x.com", status: "active", role: "sub_account_admin", assigned_subaccounts: ["s1"] });
  users.set("pre", { uid: "pre", email: "buyer@x.com", emailVerified: false, customClaims: {}, providerData: [{ providerId: "password" }] });
  store.set("PayTransaction/tx5", linkTx());
  assert.strictEqual(await m.handlePaymentWrite(null, linkTx(), "tx5"), 0);
  const err = store.get("PayTransaction/tx5").membership_grant_error;
  assert.strictEqual(err.email, "buyer@x.com");
  assert.deepStrictEqual(err.offers.map((o) => [o.offer_id, o.code]), [["o1", "unverified_account"]]);
  assert.strictEqual(store.get("PayTransaction/tx5").status, "succeeded", "the rest of the transaction is untouched");
  let notes = docs("Notification");
  assert.strictEqual(notes.length, 1);
  assert.deepStrictEqual([notes[0].user_id, notes[0].type, notes[0].title, notes[0].record_id], ["adm", "payment_received", "Payment received but membership not granted", "tx5"]);
  assert.match(notes[0].body, /Buyer paid for Starter but did not get access: This email is already registered/);
  assert.strictEqual(docs("MemberAccess").length, 0);
  await m.handlePaymentWrite(null, linkTx(), "tx5");
  assert.strictEqual(docs("Notification").length, 1, "deduped per transaction");
  // plan gate: skipped, same report
  m.deps.checkPlan = async () => { throw new Error("Memberships is not included in this account's plan."); };
  store.set("PayTransaction/tx6", linkTx({ customer_email: "p2@x.com" }));
  await m.handlePaymentWrite(null, linkTx({ customer_email: "p2@x.com" }), "tx6");
  assert.strictEqual(store.get("PayTransaction/tx6").membership_grant_error.offers[0].code, "plan");
  notes = docs("Notification").filter((n) => n.record_id === "tx6");
  assert.strictEqual(notes.length, 1);
  assert.match(notes[0].body, /not included/);
});

test("6: staff granting an offer someone bought sets manual_override; refund, chargeback and cancellation then keep it", async () => {
  reset();
  store.set("PaySubscription/subC", { account_id: "s1", first_transaction_id: "pc", status: "active" });
  for (const [who, tx] of [["a", "pa"], ["b", "pb"], ["c", "pc"]]) {
    await m.handlePaymentWrite(null, linkTx({ customer_email: `${who}@x.com` }), tx);
    await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: `${who}@x.com`, source: "manual", grantedBy: "staffU" });
  }
  const grantOf = (who) => docs("MemberAccess").find((g) => g.member_email === `${who}@x.com`);
  assert.strictEqual(grantOf("a").manual_override, true);
  assert.strictEqual(grantOf("a").source, "purchase");
  assert.deepStrictEqual(grantOf("a").history.map((h) => h.action), ["granted", "manual_override"]);
  assert.strictEqual(await m.onPaymentDisputed("pa", { account_id: "s1" }), 0);
  await m.handlePaymentWrite(linkTx({ customer_email: "b@x.com" }), linkTx({ customer_email: "b@x.com", status: "refunded" }), "pb");
  assert.strictEqual(await m.onSubscriptionWrite("subC", { account_id: "s1", status: "active", first_transaction_id: "pc" }, { account_id: "s1", status: "canceled", first_transaction_id: "pc" }), 0);
  for (const who of ["a", "b", "c"]) assert.strictEqual(grantOf(who).status, "active", who);
  assert.deepStrictEqual(grantOf("b").transaction_ids, [], "the refunded payment is still dropped from the grant");
  // a later purchase keeps the flag; a grant without an override is still revoked
  await m.handlePaymentWrite(null, linkTx({ customer_email: "a@x.com" }), "pa2");
  assert.strictEqual(grantOf("a").manual_override, true);
  await m.handlePaymentWrite(null, linkTx({ customer_email: "plain@x.com" }), "pp");
  assert.strictEqual(await m.onPaymentDisputed("pp", { account_id: "s1" }), 1);
});

test("6: legacy grants that only carry transaction_id are matched by refunds", async () => {
  reset();
  const legacy = { sub_account_id: "s1", member_id: "mX", member_email: "old@x.com", offer_id: "o1", source: "purchase", status: "active", revoked_at: null, transaction_id: "oldtx", history: [] };
  store.set("MemberAccess/legacy1", legacy);
  assert.strictEqual(await m.revokeForTransactions("s1", ["oldtx"], "refunded"), 1);
  assert.strictEqual(store.get("MemberAccess/legacy1").status, "revoked");
  assert.deepStrictEqual(m.paidByTransactions({ transaction_id: "t" }), ["t"]);
  assert.deepStrictEqual(m.paidByTransactions({ transaction_id: "t", transaction_ids: [] }), [], "a modern grant's list wins");
  // a legacy grant renewed by a new payment keeps both; refunding the old one leaves access
  const { memberId } = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "renew@x.com", sendWelcome: false });
  store.set(`MemberAccess/${memberId}_o1`, { ...legacy, member_id: memberId, member_email: "renew@x.com" });
  await m.handlePaymentWrite(null, linkTx({ customer_email: "renew@x.com" }), "newtx");
  assert.deepStrictEqual(store.get(`MemberAccess/${memberId}_o1`).transaction_ids, ["oldtx", "newtx"]);
  assert.strictEqual(await m.revokeForTransactions("s1", ["oldtx"], "refunded"), 0);
  assert.strictEqual(store.get(`MemberAccess/${memberId}_o1`).status, "active");
});

test("7: a contact saved with other casing is reused, not duplicated", async () => {
  reset();
  store.set("Contact/kc", { sub_account_id: "s1", email: "Mixed.Case@X.com", first_name: "Mia" });
  const r = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: " Mixed.Case@X.com ", sendWelcome: false });
  assert.strictEqual(docs("Contact").length, 1);
  assert.strictEqual(store.get(`Member/${r.memberId}`).contact_id, "kc");
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "mixed.case@x.com", sendWelcome: false });
  assert.strictEqual(docs("Contact").length, 1, "the member's own contact is reused");
  assert.strictEqual(store.get(`Member/${r.memberId}`).contact_id, "kc");
});

test("no platform sender: Firebase Auth emails the member's sign-in link; the tenant's welcome carries no link", async () => {
  reset();
  platformSender = null;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme Academy" });
  const r = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "fbm@x.com" });
  assert.deepStrictEqual([r.welcome_email.status, r.welcome_email.link, r.welcome_email.delivery, r.welcome_email.welcome_notice], ["sent", "sign_in", "firebase_auth", "sent"]);
  assert.deepStrictEqual(linksMinted, [], "no link of ours is even created");
  assert.strictEqual(oobCalls.length, 1);
  assert.deepStrictEqual(oobCalls[0], { requestType: "EMAIL_SIGNIN", email: "fbm@x.com", continueUrl: oobCalls[0].continueUrl, canHandleCodeInApp: true });
  assert.match(oobCalls[0].continueUrl, /^https:\/\/[^/]+\/portal\/s1$/);
  assert.strictEqual(welcomeSent.length, 1);
  const msg = welcomeSent[0];
  assert.strictEqual(msg.subAccountId, "s1", "the tenant's own sender");
  assert.strictEqual(msg.platformSender, undefined);
  assert.strictEqual(msg.disableTracking, true);
  assert.match(msg.text, /separate email with a link that signs you in/);
  assert.ok(!/signin=|oobCode/.test(msg.text + msg.html));
  // re-claim reminder goes the same way
  await claim({ email: "fbm2@x.com" });
  await claim({ email: "fbm2@x.com" });
  assert.deepStrictEqual(oobCalls.map((c) => c.email), ["fbm@x.com", "fbm2@x.com", "fbm2@x.com"]);
  // Firebase refuses: the portal URL welcome still goes out
  oobError = "OPERATION_NOT_ALLOWED";
  const r2 = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "fbm3@x.com" });
  assert.deepStrictEqual([r2.welcome_email.status, r2.welcome_email.link, r2.welcome_email.delivery], ["sent", "portal", "tenant"]);
  assert.ok(welcomeSent.every((x) => x.platformSender || !/signin=|oobCode/.test(x.text + x.html)), "no link ever via the tenant sender");
});

test("firestore.rules: MemberClaim (claim mirror) is server-only", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const rules = fs.readFileSync(path.join(__dirname, "..", "..", "firestore.rules"), "utf8");
  assert.match(rules, /match \/MemberClaim\/\{[^}]+\}\s*\{\s*allow read, write: if false;\s*\}/);
});
