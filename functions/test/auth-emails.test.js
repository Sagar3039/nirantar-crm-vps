// Run with: cd functions && node --test test/auth-emails.test.js
// Account emails: forgot password, confirm / change address, member-portal sign-in link, security notices. Each goes
// out through the platform sender with a link made on the server, else through Firebase Auth's own email; no link ever
// comes back in an answer, a log line or Firestore; public ones say the same for every address.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

const db = makeDb();
const { store } = db;
const authUsers = new Map();
const notFound = () => Object.assign(new Error("not found"), { code: "auth/user-not-found" });
const SECRET = "ONE-TIME-CODE";
const links = []; // every link the Admin SDK was asked for: [kind, email, settings, newEmail?]
const makeLink = (kind) => async (email, a, b) => {
  const [settings, newEmail] = kind === "change_email" ? [b, a] : [a, undefined];
  links.push({ kind, email, settings, newEmail });
  return `https://nirantarcrm.firebaseapp.com/__/auth/action?mode=${kind}&oobCode=${SECRET}`;
};
const adminAuth = {
  getUser: async (uid) => { if (!authUsers.has(uid)) throw notFound(); return authUsers.get(uid); },
  getUserByEmail: async (e) => { const u = [...authUsers.values()].find((x) => x.email === e); if (!u) throw notFound(); return u; },
  generatePasswordResetLink: makeLink("password"),
  generateEmailVerificationLink: makeLink("verify_email"),
  generateVerifyAndChangeEmailLink: makeLink("change_email"),
  generateSignInWithEmailLink: makeLink("sign_in"),
};
stubMod("src/lib/admin", { admin: { auth: () => adminAuth }, db });
const sentEmails = [];
let platformSender = { provider: "ses" };
let platformFails = false;
stubMod("src/email", {
  platformEmailSettings: async () => platformSender,
  sendEmailInternal: async (m) => {
    if (m.platformSender && platformFails) throw new Error("SES: The security token is invalid");
    sentEmails.push(m);
    return { success: true };
  },
});
stubMod("src/billing/hooks", { checkLimit: async () => {}, checkModule: async () => {}, requireModule: async () => {}, onUsageEvent: async () => {} });

const credentialMail = require("../src/lib/credentialMail");
credentialMail.deps.wait = async () => {};
const oobCalls = []; // Firebase Auth's own email service is recorded, never called
let oobError = null;
credentialMail.deps.fetch = async (url, init) => {
  oobCalls.push(JSON.parse(init.body));
  if (oobError) return { ok: false, status: 400, json: async () => ({ error: { message: oobError } }) };
  return { ok: true, status: 200, json: async () => ({}) };
};
const { requestPasswordReset, ensureUserProfile } = require("../src/auth");
const { authEmail } = require("../src/authEmail");
const { renderSpec: renderEmail } = require("../src/lib/emailLayout");

const realNow = Date.now;
let clock = realNow();
Date.now = () => clock;
test.after(() => { Date.now = realNow; });
const MIN = 60000;

const raw = (ip) => ({ headers: { "x-forwarded-for": ip } });
const signedIn = (uid, token = {}) => ({ uid, rawToken: `id-token-of-${uid}`, token: { email: authUsers.get(uid)?.email, auth_time: Math.floor(clock / 1000), ...token } });
const call = (uid, data, { ip = "1.1.1.1", token } = {}) => authEmail.run({ auth: uid ? signedIn(uid, token) : undefined, data, rawRequest: raw(ip) });
const forgot = (email, ip = "1.1.1.1") => requestPasswordReset.run({ data: { email }, rawRequest: raw(ip) });
const portal = (email, extra = {}, ip = "1.1.1.1") => call(null, { action: "member_link", accountId: "s1", email, ...extra }, { ip });
const addUser = (uid, email, login = {}, profile = {}) => {
  authUsers.set(uid, { uid, email, emailVerified: true, providerData: [{ providerId: "password" }], metadata: {}, ...login });
  store.set(`Users/${uid}`, { email, role: "staff", agency_id: "agA", status: "active", display_name: "Pat", ...profile });
};

/** Runs fn and asserts that the link reached nothing but the emails. */
async function keepsTheLink(fn) {
  const logged = [];
  const real = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  for (const k of Object.keys(real)) console[k] = (...a) => logged.push(a.map(String).join(" "));
  let out;
  try { out = await fn(); } finally { Object.assign(console, real); }
  assert.ok(!JSON.stringify(out ?? null).includes(SECRET), "not in the answer");
  assert.ok(!logged.join("\n").includes(SECRET), "not in the logs");
  assert.ok(!JSON.stringify([...store]).includes(SECRET), "not in Firestore");
  return out;
}

test.beforeEach(() => {
  store.clear(); authUsers.clear(); sentEmails.length = 0; links.length = 0; oobCalls.length = 0;
  platformSender = { provider: "ses" }; platformFails = false; oobError = null;
  clock += 24 * 60 * MIN;
  store.set("Agency/agA", { name: "Agency A" });
  store.set("SubAccount/s1", { name: "Acme Academy", agency_id: "agA" });
  store.set("Member/m1", { sub_account_id: "s1", email: "jo@x.com", status: "active" });
  store.set("Member/m2", { sub_account_id: "s1", email: "gone@x.com", status: "revoked" });
});

const assertOursWithLink = (m, { to, category, senderName }) => {
  assert.equal(m.to, to);
  assert.equal(m.platformSender, true);
  assert.equal(m.disableTracking, true);
  assert.equal(m.category, category);
  assert.equal(m.senderName, senderName);
  assert.equal(m.subAccountId, undefined, "never a tenant's sender");
  assert.ok(m.html.includes(SECRET) && m.text.includes(SECRET));
  assert.ok(!m.subject.includes(SECRET));
};

// ------------------------------------------------------------------ forgot password

test("forgot password: our email through the platform sender, the link made on the server", async () => {
  addUser("u1", "pat@a.com");
  const r = await keepsTheLink(() => forgot(" Pat@A.com "));
  assert.deepEqual(r, { ok: true, sent: true });
  assertOursWithLink(sentEmails[0], { to: "pat@a.com", category: "password_reset", senderName: "Agency A" });
  assert.deepEqual(links, [{ kind: "password", email: "pat@a.com", settings: { url: "https://nirantarcrm.web.app/login" }, newEmail: undefined }]);
  assert.equal(oobCalls.length, 0);
});

test("forgot password: Firebase's own email when there is no platform sender, or it fails", async () => {
  addUser("u1", "pat@a.com");
  platformFails = true;
  assert.deepEqual(await keepsTheLink(() => forgot("pat@a.com")), { ok: true, sent: true });
  platformSender = null;
  clock += MIN;
  assert.deepEqual(await forgot("pat@a.com"), { ok: true, sent: true });
  assert.deepEqual(oobCalls, [1, 2].map(() => ({ requestType: "PASSWORD_RESET", email: "pat@a.com", continueUrl: "https://nirantarcrm.web.app/login" })));
  assert.equal(sentEmails.length, 0);
});

test("forgot password: the same answer for an unknown address, also while nothing can be sent", async () => {
  addUser("u1", "pat@a.com");
  addUser("off", "off@a.com", { disabled: true });
  assert.deepEqual(await forgot("nobody@a.com"), { ok: true, sent: true });
  assert.deepEqual(await forgot("off@a.com"), { ok: true, sent: true });
  assert.equal(sentEmails.length + oobCalls.length, 0);
  platformFails = true;
  oobError = "QUOTA_EXCEEDED";
  assert.deepEqual(await forgot("pat@a.com"), { ok: true, sent: false }, "said so: nothing went out");
  assert.deepEqual(await forgot("nobody2@a.com"), { ok: true, sent: false });
  // a lookup that fails is not "no such account": the page falls back to Firebase's own email
  const real = adminAuth.getUserByEmail;
  adminAuth.getUserByEmail = async () => { throw Object.assign(new Error("quota"), { code: "auth/internal-error" }); };
  try { await assert.rejects(forgot("pat2@a.com"), (e) => e.code === "unavailable"); } finally { adminAuth.getUserByEmail = real; }
});

test("forgot password: 30 s between links, 5 in 15 minutes per address, 20 per network", async () => {
  addUser("u1", "pat@a.com");
  await forgot("pat@a.com");
  await assert.rejects(forgot("pat@a.com", "2.2.2.2"), (e) => e.code === "resource-exhausted" && /Please wait 30s before asking for another reset link/.test(e.message));
  for (let i = 0; i < 4; i++) { clock += 31000; await forgot("pat@a.com"); }
  clock += 31000;
  await assert.rejects(forgot("pat@a.com", "2.2.2.2"), /Too many requests for this email address/);
  assert.equal(sentEmails.length, 5);
  for (let i = 0; i < 20; i++) await forgot(`x${i}@a.com`, "3.3.3.3");
  await assert.rejects(forgot("x99@a.com", "3.3.3.3"), /from this network/);
  assert.ok([...store.keys()].every((k) => !k.includes("@")), "addresses are never document ids");
});

// ------------------------------------------------------------------ confirm address

test("confirm address: our email, landing on the page it was asked from", async () => {
  addUser("u1", "pat@a.com", { emailVerified: false });
  const r = await keepsTheLink(() => call("u1", { action: "verify_email", continueUrl: "https://nirantarcrm.web.app/join/inv_1" }));
  assert.deepEqual(r, { ok: true, sent: true });
  assertOursWithLink(sentEmails[0], { to: "pat@a.com", category: "verify_email", senderName: "Agency A" });
  assert.deepEqual(links[0].settings, { url: "https://nirantarcrm.web.app/join/inv_1" });
  await assert.rejects(call("u1", { action: "verify_email" }), /Please wait 30s/);
  // already confirmed: nothing to send
  addUser("u2", "ok@a.com");
  assert.deepEqual(await call("u2", { action: "verify_email" }), { ok: true, sent: false, already_verified: true });
  await assert.rejects(call(null, { action: "verify_email" }), (e) => e.code === "unauthenticated");
});

test("confirm address: a link never lands on somebody else's site", async () => {
  for (const [i, bad] of ["https://evil.example/join", "https://nirantarcrm.web.app.evil.example/", "javascript:alert(1)", "https://u:p@nirantarcrm.web.app/", "http://localhost:5173/", ""].entries()) {
    addUser(`c${i}`, `c${i}@a.com`, { emailVerified: false });
    await call(`c${i}`, { action: "verify_email", continueUrl: bad });
    assert.equal(links.at(-1).settings.url, "https://nirantarcrm.web.app/login", bad);
  }
});

test("a link still goes out when our own address is not an authorized domain yet", async () => {
  addUser("u1", "pat@a.com");
  const real = adminAuth.generatePasswordResetLink;
  adminAuth.generatePasswordResetLink = async (email, settings) => {
    if (settings) throw Object.assign(new Error("Domain not allowlisted"), { code: "auth/unauthorized-continue-uri" });
    return real(email, settings);
  };
  try { assert.deepEqual(await forgot("pat@a.com"), { ok: true, sent: true }); } finally { adminAuth.generatePasswordResetLink = real; }
  assertOursWithLink(sentEmails[0], { to: "pat@a.com", category: "password_reset", senderName: "Agency A" });
  assert.equal(oobCalls.length, 0);
});

test("confirm address: Firebase's own email for the person who is signed in", async () => {
  addUser("u1", "pat@a.com", { emailVerified: false });
  platformSender = null;
  assert.deepEqual(await call("u1", { action: "verify_email" }), { ok: true, sent: true });
  assert.deepEqual(oobCalls, [{ requestType: "VERIFY_EMAIL", idToken: "id-token-of-u1", continueUrl: "https://nirantarcrm.web.app/login" }]);
  oobError = "TOO_MANY_ATTEMPTS_TRY_LATER";
  clock += MIN;
  assert.deepEqual(await call("u1", { action: "verify_email" }), { ok: true, sent: false });
});

// ------------------------------------------------------------------ change address

test("change address: link to the new address, notice to the old one, the profile follows once it is confirmed", async () => {
  addUser("u1", "old@a.com");
  const r = await keepsTheLink(() => call("u1", { action: "change_email", newEmail: " New@B.com " }));
  assert.deepEqual(r, { ok: true, sent: true });
  assertOursWithLink(sentEmails[0], { to: "new@b.com", category: "change_email", senderName: "Agency A" });
  assert.deepEqual([links[0].email, links[0].newEmail], ["old@a.com", "new@b.com"]);
  const notice = sentEmails[1];
  assert.deepEqual([notice.to, notice.category, notice.platformSender], ["old@a.com", "security_notice", true]);
  assert.ok(notice.text.includes("n**@b.com") && !notice.text.includes("new@b.com"), "the new address is masked");
  assert.ok(!notice.html.includes(SECRET));
  assert.equal(store.get("Users/u1").email, "old@a.com", "nothing changes yet");

  // opened: Firebase moves the login, and the next sign-in brings the profile along
  authUsers.set("u1", { ...authUsers.get("u1"), email: "new@b.com" });
  await ensureUserProfile.run({ auth: { uid: "u1", token: { email: "new@b.com", email_verified: true } }, data: {} });
  assert.deepEqual([store.get("Users/u1").email, store.get("Users/u1").pending_email], ["new@b.com", null]);
  assert.deepEqual([sentEmails[2].to, sentEmails[2].subject], ["old@a.com", "Your sign-in email was changed"]);
  await ensureUserProfile.run({ auth: { uid: "u1", token: { email: "new@b.com", email_verified: true } }, data: {} });
  assert.equal(sentEmails.length, 3, "told once");
});

test("change address: the profile only follows an address that was asked for and is confirmed", async () => {
  addUser("u1", "old@a.com", {}, { pending_email: "new@b.com" });
  await ensureUserProfile.run({ auth: { uid: "u1", token: { email: "new@b.com", email_verified: false } }, data: {} });
  await ensureUserProfile.run({ auth: { uid: "u1", token: { email: "other@b.com", email_verified: true } }, data: {} });
  assert.equal(store.get("Users/u1").email, "old@a.com");
  assert.equal(sentEmails.length, 0);
});

test("change address: refused without a recent sign-in or a password; silent about addresses in use", async () => {
  addUser("u1", "old@a.com");
  addUser("u2", "taken@b.com");
  addUser("goog", "g@a.com", { providerData: [{ providerId: "google.com", email: "g@a.com" }] });
  const change = (uid, newEmail, token) => call(uid, { action: "change_email", newEmail }, { token });
  await assert.rejects(change("u1", "new@b.com", { auth_time: Math.floor(clock / 1000) - 3600 }), (e) => e.details?.reason === "recent_login_required");
  await assert.rejects(change("goog", "new@b.com"), /email and password/);
  await assert.rejects(change("u1", "old@a.com"), /already your sign-in email/);
  await assert.rejects(change("u1", "not an email"), /valid email/);
  assert.deepEqual(await change("u1", "taken@b.com"), { ok: true, sent: true });
  assert.equal(sentEmails.length + links.length, 0, "the owner of that address hears nothing");
  assert.equal(store.get("Users/u1").pending_email, undefined);
  addUser("sus", "sus@a.com", {}, { status: "suspended" });
  await assert.rejects(change("sus", "new@b.com"), (e) => e.code === "permission-denied");
});

// ------------------------------------------------------------------ member portal

test("member portal link: our email to the member, back to the page they were on", async () => {
  const url = "https://nirantarcrm.web.app/portal/s1?course=c1&lesson=l2";
  assert.deepEqual(await keepsTheLink(() => portal(" Jo@X.com ", { url })), { ok: true, sent: true });
  assertOursWithLink(sentEmails[0], { to: "jo@x.com", category: "portal_sign_in", senderName: "Acme Academy" });
  assert.deepEqual(links[0], { kind: "sign_in", email: "jo@x.com", settings: { url, handleCodeInApp: true }, newEmail: undefined });
});

test("member portal link: only this portal's pages on our own hosts are accepted as the way back", async () => {
  for (const [i, bad] of ["https://evil.example/portal/s1", "https://nirantarcrm.web.app/portal/s2", "https://nirantarcrm.web.app/login?next=/portal/s1", "nonsense"].entries()) {
    store.set(`Member/b${i}`, { sub_account_id: "s1", email: `b${i}@x.com`, status: "active" });
    await portal(`b${i}@x.com`, { url: bad });
    assert.equal(links.at(-1).settings.url, "https://nirantarcrm.web.app/portal/s1", bad);
  }
});

test("member portal link: the same answer for strangers and revoked members, and no email", async () => {
  addUser("staff", "staff@a.com");
  for (const email of ["nobody@x.com", "gone@x.com", "staff@a.com"]) assert.deepEqual(await portal(email), { ok: true, sent: true });
  assert.equal(sentEmails.length + oobCalls.length + links.length, 0);
  await assert.rejects(portal("nobody@x.com"), /Please wait 30s before asking for another sign-in link/);
  await assert.rejects(call(null, { action: "member_link", accountId: "nope", email: "jo@x.com" }), (e) => e.code === "not-found");
  // nothing can be sent: both hear it
  platformFails = true;
  oobError = "OPERATION_NOT_ALLOWED";
  assert.deepEqual(await portal("jo@x.com"), { ok: true, sent: false });
  assert.deepEqual(await portal("nobody2@x.com"), { ok: true, sent: false });
});

test("member portal link: Firebase's own sign-in email as the fallback; limits per network", async () => {
  platformSender = null;
  assert.deepEqual(await portal("jo@x.com"), { ok: true, sent: true });
  assert.deepEqual(oobCalls, [{ requestType: "EMAIL_SIGNIN", email: "jo@x.com", continueUrl: "https://nirantarcrm.web.app/portal/s1", canHandleCodeInApp: true }]);
  for (let i = 0; i < 30; i++) await portal(`y${i}@x.com`, {}, "8.8.8.8");
  await assert.rejects(portal("y99@x.com", {}, "8.8.8.8"), /from this network/);
});

// ------------------------------------------------------------------ security notices

test("security notices: to the login's own address, only for what Firebase Auth confirms", async () => {
  addUser("u1", "pat@a.com");
  const notice = (event) => call("u1", { action: "security_notice", event, to: "evil@x.com", email: "evil@x.com" });
  assert.deepEqual(await notice("password_changed"), { ok: true, sent: true });
  assert.deepEqual([sentEmails[0].to, sentEmails[0].subject, sentEmails[0].category, sentEmails[0].platformSender, sentEmails[0].disableTracking],
    ["pat@a.com", "Your password was changed", "security_notice", true, true]);
  await assert.rejects(notice("two_factor_on"), /not on/);
  await notice("two_factor_off");
  authUsers.get("u1").multiFactor = { enrolledFactors: [{ factorId: "totp" }] };
  await notice("two_factor_on");
  await assert.rejects(notice("two_factor_off"), /still on/);
  assert.deepEqual(sentEmails.map((m) => m.subject), ["Your password was changed", "Two-step verification was turned off", "Two-step verification is on"]);
  await assert.rejects(notice("email_changed"), /Unknown event/);
  for (let i = 0; i < 9; i++) await notice("password_changed");
  await assert.rejects(notice("password_changed"), /daily limit/);
  platformSender = null;
  authUsers.get("u1").multiFactor = null;
  assert.deepEqual(await notice("two_factor_off"), { ok: true, sent: false });
});

test("authEmail: unknown actions are refused", async () => {
  for (const action of [undefined, "", "constructor", "toString", "__proto__", "send"]) {
    await assert.rejects(authEmail.run({ data: { action }, rawRequest: raw("1.1.1.1") }), /Unknown action/);
  }
});

// ------------------------------------------------------------------ the layout

test("the layout escapes everything, links only http(s), and needs no style block", () => {
  const out = renderEmail({
    subject: "Hi\r\nBcc: x@y.z", heading: "<b>Head</b>", greeting: "Hi <img src=x onerror=1>,", intro: "\"quoted\" & more",
    rows: [["<i>k</i>", "<u>v</u>"], ["empty", ""]], code: "123456", paras: ["<script>1</script>"], after: ["<a href='//evil'>x</a>"],
    cta: { label: "<Go>", url: "https://app.test/a?b=\"><script>" }, footer: "</td></tr>",
  }, { brand: "<Acme>" });
  assert.equal(out.subject, "Hi Bcc: x@y.z");
  for (const raw1 of ["<b>Head", "<img", "<u>v", "<i>k", "<script>1", "<a href='//evil'", "<Go>", "<Acme>", "\"><script>"]) assert.ok(!out.html.includes(raw1), raw1);
  assert.ok(!out.html.includes("empty"));
  assert.ok(!out.html.includes("app.test"), "an address with quotes or brackets is no link at all");
  const linked = renderEmail({ subject: "s", cta: { label: "Go", url: "https://app.test/a?b=1" } }, { brand: "B" });
  assert.equal(linked.html.match(/href="https:\/\/app\.test[^"]*"/g).length, 2, "button and plain link");
  assert.match(out.html, /<meta name="color-scheme" content="light">/);
  assert.match(out.html, /style="background:#ffffff;border:1px solid #e5e7eb/, "the look is inline, no style block needed");
  assert.doesNotMatch(out.html, /<style/);
  assert.doesNotMatch(out.html, /<!--|<script|<img/);
  assert.ok(out.text.startsWith("<Acme>\n\n<b>Head</b>"));
  assert.match(out.text, /^123456$/m);
  const noLink = renderEmail({ subject: "s", cta: { label: "Go", url: "javascript:alert(1)" } }, { brand: "B" });
  assert.ok(!/javascript|Go/.test(noLink.html.replace(/<style>.*<\/style>/, "")) && !noLink.text.includes("Go"));
});
