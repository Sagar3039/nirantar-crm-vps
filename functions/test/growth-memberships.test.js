/** Memberships: pure helpers, grant / revoke, portal session, purchase grants (in-memory Firestore + fake Auth). */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

// ---- fake Firebase Auth ----
const users = new Map(); // uid -> { uid, email, customClaims }
let uidSeq = 0;
const fakeAuth = {
  async getUserByEmail(email) {
    for (const u of users.values()) if (u.email === email) return { ...u };
    const e = new Error("no user"); e.code = "auth/user-not-found"; throw e;
  },
  async createUser({ email }) { const uid = `u${++uidSeq}`; users.set(uid, { uid, email, customClaims: {} }); return { uid, email }; },
  async getUser(uid) { return { ...users.get(uid) }; },
  async setCustomUserClaims(uid, claims) { users.get(uid).customClaims = claims; },
};

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: { auth: () => fakeAuth } });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });

const m = require("../src/growth/memberships");

// Welcome emails are captured instead of sent.
const welcomeSent = [];
m.welcomeDeps.send = async (msg) => { welcomeSent.push(msg); return { success: true }; };
m.welcomeDeps.loginLink = async (email, portalUrl) => `${portalUrl}?signin=${encodeURIComponent(email)}`;

const reset = () => {
  store.clear();
  users.clear();
  store.set("SubAccount/s1", { agency_id: "ag1", business_name: "Acme" });
  store.set("SubAccount/s2", { agency_id: "ag1" });
  store.set("Course/c1", { sub_account_id: "s1", title: "Course 1", status: "published" });
  store.set("Course/c2", { sub_account_id: "s1", title: "Draft", status: "draft" });
  store.set("CourseModule/m1", { sub_account_id: "s1", course_id: "c1", title: "Intro", order: 0 });
  store.set("Lesson/l1", { sub_account_id: "s1", course_id: "c1", module_id: "m1", title: "Welcome", order: 0, type: "video", video_url: "https://youtu.be/x" });
  store.set("Lesson/l2", { sub_account_id: "s1", course_id: "c1", module_id: "m1", title: "Later", order: 1, type: "text", body: "secret", drip_days: 7 });
  store.set("Offer/o1", { sub_account_id: "s1", name: "Starter", course_ids: ["c1", "c2"], price_type: "paid", pay_link_id: "pl1", status: "active" });
  store.set("Offer/o2", { sub_account_id: "s1", name: "Free", course_ids: ["c1"], price_type: "free", status: "active" });
  store.set("Offer/x", { sub_account_id: "s2", name: "Other", course_ids: [], price_type: "free", status: "active" });
};
const sub = async (id) => ({ id, ...store.get(`SubAccount/${id}`) });
const offer = (id) => ({ id, ...store.get(`Offer/${id}`) });
const docs = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.split("/")[1], ...v }));

test("helpers: access, progress, drip, claims, offer match", () => {
  assert.deepStrictEqual([...m.accessibleCourseIds([{ course_ids: ["a", "b"] }, { course_ids: ["c"], revoked_at: "x" }])], ["a", "b"]);
  assert.strictEqual(m.progressPercent(["a", "b", "c"], ["a"]), 33);
  assert.strictEqual(m.progressPercent([], ["a"]), 0);
  const granted = Date.parse("2026-01-01T00:00:00Z");
  assert.strictEqual(m.lessonUnlocked({}, NaN), true);
  assert.strictEqual(m.lessonUnlocked({ drip_days: 3 }, granted, granted + 2 * 86400000), false);
  assert.strictEqual(m.lessonUnlocked({ drip_days: 3 }, granted, granted + 3 * 86400000), true);
  assert.deepStrictEqual(m.mergeMemberClaims({ role: "staff", member_of: ["s9"] }, "s1", true), { role: "staff", member_of: ["s9", "s1"] });
  assert.deepStrictEqual(m.mergeMemberClaims({ role: "staff", member_of: ["s1"] }, "s1", false), { role: "staff" });
  assert.strictEqual(m.offerMatchesTransaction({ sub_account_id: "s1", price_type: "paid", pay_link_id: "pl1" }, { source: "link", source_id: "pl1", account_id: "s1" }), true);
  assert.strictEqual(m.offerMatchesTransaction({ sub_account_id: "s1", price_type: "paid", pay_link_id: "pl1" }, { source: "link", source_id: "pl1", account_id: "s2" }), false);
});

test("grant creates one Member + Auth user, merges claims, is idempotent; other claims kept", async () => {
  reset();
  users.set("staff1", { uid: "staff1", email: "jo@x.com", customClaims: { admin: true } });
  const r1 = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: " Jo@X.com ", name: "Jo" });
  const r2 = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "jo@x.com" });
  assert.strictEqual(r1.created, true);
  assert.strictEqual(r2.created, false);
  assert.strictEqual(docs("Member").length, 1);
  assert.strictEqual(docs("MemberAccess").length, 1);
  assert.deepStrictEqual(users.get("staff1").customClaims, { admin: true, member_of: ["s1"] });
  assert.ok(!docs("Users").length, "staff profiles are never written");
});

test("grant rejects offers of another account and bad emails", async () => {
  reset();
  await assert.rejects(m.grantAccess({ subAccount: await sub("s1"), offer: offer("x"), email: "a@b.com" }));
  await assert.rejects(m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "nope" }));
});

test("portal session: only published accessible courses, drip lessons hide content", async () => {
  reset();
  const { memberId } = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "a@b.com" });
  const member = { id: memberId, ...store.get(`Member/${memberId}`) };
  const session = await m.buildPortalSession("s1", member);
  assert.deepStrictEqual(session.courses.map((c) => c.id), ["c1"]);
  const [welcome, later] = session.courses[0].modules[0].lessons;
  assert.strictEqual(welcome.video_url, "https://youtu.be/x");
  assert.strictEqual(later.unlocked, false);
  assert.strictEqual(later.body, undefined);
});

test("activeMemberFor needs the claim, the uid and an active member", async () => {
  reset();
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "a@b.com" });
  const uid = [...users.values()][0].uid;
  await assert.rejects(m.activeMemberFor("s1", { uid, token: {} }), /refresh_token/);
  await assert.rejects(m.activeMemberFor("s1", { uid: "someone", token: { member_of: ["s1"] } }), /No membership/);
  const member = await m.activeMemberFor("s1", { uid, token: { member_of: ["s1"] } });
  await m.revokeAccess({ accountId: "s1", memberId: member.id });
  assert.deepStrictEqual(users.get(uid).customClaims, {});
  await assert.rejects(m.activeMemberFor("s1", { uid, token: { member_of: ["s1"] } }), /No membership/);
  await assert.rejects(m.revokeAccess({ accountId: "s2", memberId: member.id }), /not found/);
});

test("revoking one offer keeps the others", async () => {
  reset();
  const { memberId } = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "a@b.com" });
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "a@b.com" });
  await m.revokeAccess({ accountId: "s1", memberId, offerId: "o1" });
  const access = docs("MemberAccess");
  assert.ok(access.find((a) => a.offer_id === "o1").revoked_at);
  assert.strictEqual(access.find((a) => a.offer_id === "o2").revoked_at, null);
  assert.strictEqual(store.get(`Member/${memberId}`).status, "active");
});

test("successful payment-link transaction grants the linked offer once", async () => {
  reset();
  const tx = { account_id: "s1", source: "link", source_id: "pl1", status: "succeeded", customer_email: "buyer@x.com", customer_name: "Buyer" };
  assert.strictEqual(await m.handlePaymentWrite(null, tx), 1);
  assert.strictEqual(await m.handlePaymentWrite(tx, tx), 0, "no re-grant on later writes");
  assert.strictEqual(await m.handlePaymentWrite(null, { ...tx, status: "failed" }), 0);
  assert.strictEqual(await m.handlePaymentWrite(null, { ...tx, account_id: "s2" }), 0);
  const access = docs("MemberAccess");
  assert.strictEqual(access.length, 1);
  assert.strictEqual(access[0].source, "purchase");
});

test("a new grant sends one welcome email with the login link; re-granting sends nothing", async () => {
  reset();
  welcomeSent.length = 0;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme Academy", business_name: "Acme" });
  store.set("Contact/k1", { sub_account_id: "s1", email: "jo@x.com", first_name: "Jo" });
  const r = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "jo@x.com", name: "Jo Doe" });
  assert.strictEqual(r.welcome_email.status, "sent");
  assert.strictEqual(welcomeSent.length, 1);
  const msg = welcomeSent[0];
  assert.strictEqual(msg.to, "jo@x.com");
  assert.strictEqual(msg.subAccountId, "s1");
  assert.strictEqual(msg.subject, "Your access to Starter");
  assert.match(msg.text, /^Hi Jo,/);
  assert.ok(msg.text.includes("from Acme Academy."));
  assert.ok(msg.text.includes("/portal/s1?signin=jo%40x.com"));
  assert.match(msg.html, /<a href="https?:\/\/[^"]+\/portal\/s1\?signin=jo%40x\.com">/);
  assert.ok(!(msg.text + msg.subject).includes("{{"), "no merge tag left");
  assert.strictEqual(docs("MemberAccess")[0].welcome_email.status, "sent");

  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "jo@x.com" });
  assert.strictEqual(welcomeSent.length, 1, "existing grant: no second email");

  // custom offer text with merge tags; staff can opt out; a failing send never breaks the grant
  store.set("Offer/o2", { ...store.get("Offer/o2"), welcome_subject: "Welcome {{contact.first_name}}", welcome_body: "Go: {{membership.login_link}} {{nope}}" });
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "new@x.com", name: "Nia" });
  assert.strictEqual(welcomeSent[1].subject, "Welcome Nia");
  assert.match(welcomeSent[1].text, /^Go: \S+\/portal\/s1\?signin=new%40x\.com $/);
  await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o1"), email: "quiet@x.com", sendWelcome: false });
  assert.strictEqual(welcomeSent.length, 2);
  const orig = m.welcomeDeps.send;
  m.welcomeDeps.send = async () => { throw new Error("SendGrid down"); };
  const failed = await m.grantAccess({ subAccount: await sub("s1"), offer: offer("o2"), email: "fail@x.com" });
  m.welcomeDeps.send = orig;
  assert.strictEqual(failed.welcome_email.status, "failed");
  assert.ok(failed.memberId);
});
