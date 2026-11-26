// Platform Settings (server side): legal links (normalised and handed out publicly), the Overview's platformHealth facts
// (never a secret), the Change History entries of platform documents, and New Agency Defaults (trial length and the
// founding-member offer through the billing callable, enforced when a trial starts).
// Mock payment provider, in-memory Firestore. No network.
// Run with: cd functions && node --test test/platform-settings.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

delete process.env.BILLING_PROVIDER;
delete process.env.GCLOUD_PROJECT;

const db = makeDb();
const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };
stubMod("src/lib/admin", { admin: { auth: () => ({ deleteUser: async () => {} }), storage: () => ({ bucket: () => ({}) }) }, db });
stubMod("src/lib/rateLimit", { enforceRateLimit: async () => {} });

const P = require("../src/agency/platform");
const H = require("../src/agency/health");
const T = require("../src/agency/auditTriggers");
const core = require("../src/billing/core");
const { billing } = require("../src/billing/api");
const { billingService } = require("../src/billing/hooks");

const as = (uid) => ({ auth: { uid, token: {} } });
const call = (fn, uid, data) => fn.run({ ...as(uid), data });
const put = (k, v) => db.store.set(k, JSON.parse(JSON.stringify(v)));
const audits = (id) => [...db.store.entries()].filter(([k, v]) => k.startsWith("AuditLog/") && v.document_id === id).map(([, v]) => v);
const GOOD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };

test.before(() => {
  put("Users/pa", { role: "platform_admin", status: "active", email: "admin@platform.test" });
  put("Users/ownerA", { role: "agency_owner", status: "active", agency_id: "A", email: "o@a.test" });
  put("Agency/A", { name: "Agency A", owner_email: "o@a.test", status: "active" });
});

// ------------------------------------------------------------------------------------------------- legal links --

test("legal links: https or a path on this site; the site's own pages when nothing is saved", () => {
  const ok = ["/terms", "/legal/refund-policy", "https://example.test/terms", "https://example.test/p?a=1#x"];
  const bad = ["http://example.test", "//evil.test", "javascript:alert(1)", "https://user:pw@example.test", "/a b", "data:text/html,x", `https://e.test/${"x".repeat(400)}`, "", null, 5];
  for (const v of ok) assert.equal(P.cleanLegalUrl(v), v, v);
  for (const v of bad) assert.equal(P.cleanLegalUrl(v), "", String(v));
  assert.deepEqual(P.normalizeLegal(null), { terms_url: "/terms", privacy_url: "/privacy", refund_url: "" });
  assert.deepEqual(P.normalizeLegal({ terms_url: "javascript:x", privacy_url: "https://p.test", refund_url: "/refunds" }), { terms_url: "/terms", privacy_url: "https://p.test", refund_url: "/refunds" });
  const cfg = P.normalizeConfig({ maintenanceMode: true, legal: { refund_url: "https://r.test" } });
  assert.equal(cfg.legal.refund_url, "https://r.test");
  assert.equal(cfg.maintenanceMode, true);
  // Sign-up and maintenance decisions are unchanged by the new field.
  assert.equal(P.platformAccessDecision({ allowSelfRegistration: false, legal: {} }, { creatingAgency: true }).allowed, false);
});

// ---------------------------------------------------------------------------------------------- platformHealth --

test("platformHealth facts: what is set up, modes and failures; never a secret value", async () => {
  const SECRETS = ["APPSECRET0123456789abcdef", "twilio-token-zzz", "sk-ant-secret", "AKIASECRETKEY", "wa-secret", "li-secret-enc", "rzp-secret-value"];
  put("SystemSettings/platform_config", { maintenanceMode: true, allowSelfRegistration: false });
  put("PlatformSecret/meta", { app_id: "1234567", app_secret: SECRETS[0], verify_token: "verify-me-123", lead_ads_enabled: true });
  put("PlatformSecret/whatsapp", { embedded_signup_config_id: "999" });
  put("PlatformSecret/social", { linkedin: { client_id: "abcdefgh12", client_secret_enc: SECRETS[5] }, google: { client_id: "g", client_secret_enc: "x" } });
  put("BillingConfig/tax_profile", { enabled: true, registration: "regular", gstin: "29ABCDE1234F1Z5" });
  put("BillingConfig/trial_policy", { trial_days: 21 });
  put("BillingConfig/founding", { seats: 10, claimed: 4, enabled: true });
  put("BillingWebhookEvent/razorpay_1", { status: "processed", raw_type: "payment.captured", received_at: "2026-11-26T08:00:00.000Z" });
  put("BillingWebhookEvent/razorpay_2", { status: "failed", raw_type: "refund.processed", last_error: `Signature for ${SECRETS[6]}? no: Account missing`, received_at: "2026-11-26T09:00:00.000Z" });
  put("BillingReconciliation/2026-11-25", { findings: [{ a: 1 }, { b: 2 }], by_severity: { high: 1 }, complete: true });
  put("BillingReconciliation/2026-11-24", { findings: [], complete: true });
  put("SmsInboundHealth/AC1", { checked_at: "2026-11-26T07:00:00.000Z", error: "keys_refused" });
  const credentials = {
    getPlatformEmailRecord: async () => ({ provider: "ses", from_email: "no-reply@frannest.test", ses: { auth_mode: "role", role_arn: "arn:aws:iam::762399037917:role/nirantar-ses-sender", region: "ap-southeast-2", events_topic_arn: "arn:topic", access_key_id: SECRETS[3] }, account: { production_access: false, sending_enabled: true, checked_at: "2026-11-26T06:00:00.000Z" } }),
    getTwilioCredDocExact: async (id) => (id === "agency_default" ? { account_sid: "AC1", auth_token: SECRETS[1], verify_service_sid: "VA1", default_number: "+15550001111" } : null),
  };
  const env = { BILLING_PROVIDER: "razorpay", RAZORPAY_KEY_ID: "rzp_test_abc", RAZORPAY_KEY_SECRET: SECRETS[6], ANTHROPIC_API_KEY: SECRETS[2] };
  const h = await H.gatherHealth({ db, env, credentials, now: Date.parse("2026-11-26T10:00:00.000Z") });

  assert.deepEqual(h.config, { maintenance: true, signups_open: false });
  assert.equal(h.email.provider, "ses");
  assert.equal(h.email.auth_mode, "role");
  assert.equal(h.email.sandbox, true);
  assert.equal(h.email.from_domain, "frannest.test");
  assert.equal(h.email.events_on, true);
  assert.deepEqual([h.sms.platform_default, h.sms.verify, h.sms.default_number, h.sms.inbound_error], [true, true, true, "keys_refused"]);
  assert.deepEqual([h.webhooks.scanned, h.webhooks.failed, h.webhooks.last_failure.type], [2, 1, "refund.processed"]);
  assert.equal(h.webhooks.last_received_at, "2026-11-26T09:00:00.000Z");
  assert.deepEqual(h.reconciliation, { date: "2026-11-25", findings: 2, high: 1, complete: true });
  assert.deepEqual(h.apps.meta, { configured: true, lead_ads: true, graph_version: null });
  assert.equal(h.apps.whatsapp.embedded_signup, true);
  assert.equal(h.apps.social.linkedin, true);
  assert.equal(h.apps.social.google, false, "Google needs YouTube or Business Profile switched on");
  assert.deepEqual(h.gst, { enabled: true, registration: "regular", gstin_set: true });
  assert.deepEqual(h.trial, { trial_days: 21, founding_enabled: true, founding_left: 6 });
  assert.deepEqual(h.payments, { provider: "razorpay", key_mode: "test", key_set: true });
  assert.equal(h.ai.anthropic, true);
  const text = JSON.stringify(h);
  for (const s of SECRETS.filter((x) => x !== SECRETS[6])) assert.ok(!text.includes(s), `leaked ${s}`);
  assert.ok(!text.includes("verify-me-123") && !text.includes("29ABCDE1234F1Z5"), "no tokens or GSTIN in the overview");
});

test("platformHealth: a part that fails is reported alone; the rest still answer", async () => {
  const credentials = { getPlatformEmailRecord: async () => { throw new Error("boom"); }, getTwilioCredDocExact: async () => null };
  const h = await H.gatherHealth({ db, env: {}, credentials });
  assert.ok(h.email.error);
  assert.equal(h.sms.platform_default, false);
  assert.deepEqual(h.payments, { provider: "mock", key_mode: null, key_set: false });
  assert.equal(H.keyMode("rzp_live_x"), "live");
  assert.equal(H.keyMode("nope"), null);
  assert.equal(H.webhookFacts([]).failed, 0);
  assert.equal(H.reconciliationFacts(null), null);
  // Reports are named by their India date: 23:00 UTC on the 25th is already the 26th in IST.
  assert.deepEqual(H.recentIstDates(Date.parse("2026-11-25T23:00:00.000Z"), 3), ["2026-11-26", "2026-11-25", "2026-11-24"]);
});

// ----------------------------------------------------------------------------------------------- change history --

test("Change History: platform settings list each changed field; old plain-text keys only as 'Credentials'", () => {
  const e = T.platformEntry("platform_config",
    { maintenanceMode: false, support_contact: { email: "a@x.test" }, twilioAuthToken: "tok" },
    { maintenanceMode: true, support_contact: { email: "b@x.test" }, legal: { refund_url: "https://r.test" } });
  const byField = Object.fromEntries(e.changes.map((c) => [c.field, c]));
  assert.equal(byField.maintenanceMode.label, "Maintenance mode");
  assert.deepEqual([byField["support_contact.email"].before, byField["support_contact.email"].after], ["a@x.test", "b@x.test"]);
  assert.equal(byField["legal.refund_url"].label, "Refund policy link");
  assert.equal(byField.credentials.after, "[hidden]");
  assert.ok(!JSON.stringify(e).includes("twilioAuthToken") && !JSON.stringify(e).includes("tok\""));
});

test("Change History: the Meta app and WhatsApp settings are logged with who saved them; secrets hidden; Social skipped", () => {
  const m = T.platformSecretEntry("meta",
    { app_id: "1", app_secret: "OLDSECRET", verify_token: "v1", updated_at: "t1", updated_by: "x" },
    { app_id: "2", app_secret: "NEWSECRET", verify_token: "v1", updated_at: "t2", updated_by: "pa" });
  assert.equal(m.actorUid, "pa");
  assert.equal(m.action, "platform.settings_updated");
  const secret = m.changes.find((c) => c.field === "app_secret");
  assert.deepEqual([secret.label, secret.before, secret.after], ["App Secret", "[hidden]", "[hidden]"]);
  assert.ok(!JSON.stringify(m).includes("SECRET\""), "no secret value");
  assert.match(m.summary, /App ID, App Secret/);
  const l = T.platformSecretEntry("meta", { app_id: "2", lead_ads_enabled: false, updated_by: "pa", updated_at: "t2" }, { app_id: "2", lead_ads_enabled: true, updated_by: "pa", updated_at: "t2", lead_ads_updated_by: "pb", lead_ads_updated_at: "t3" });
  assert.equal(l.actorUid, "pb");
  assert.match(l.summary, /Lead Ads turned on/);
  assert.equal(T.platformSecretEntry("meta", { app_id: "2" }, { app_id: "2", updated_at: "t9" }), null, "nothing a person changed");
  assert.equal(T.platformSecretEntry("social", null, { linkedin: { client_id: "x" } }), null, "Social Planner logs itself");
  assert.equal(T.platformSecretEntry("whatsapp", null, { embedded_signup_config_id: "5", updated_by: "pa", updated_at: "t" }).changes[0].label, "Embedded Signup configuration ID");
});

// -------------------------------------------------------------------------------------------- new agency defaults --

test("trial length and founding places: checks", () => {
  assert.equal(core.trialDaysOf(30), 30);
  for (const v of [0, 61, 1.5, "x", null, undefined, -3]) assert.equal(core.trialDaysOf(v), core.TRIAL_DAYS, String(v));
  assert.equal(core.foundingSeatsProblem(5, 4), "");
  assert.match(core.foundingSeatsProblem(3, 4), /at least 4/);
  assert.match(core.foundingSeatsProblem(-1), /whole number/);
});

test("New Agency Defaults: platform admins only; saved, logged, and the next trial lasts that long", async () => {
  db.store.delete("BillingConfig/trial_policy");
  put("BillingConfig/founding", { seats: 10, claimed: 4, enabled: true });
  await assert.rejects(call(billing, "ownerA", { action: "trial_policy" }), (e) => e.code === "permission-denied");
  await assert.rejects(call(billing, "ownerA", { action: "trial_policy_save", trial_days: 30 }), (e) => e.code === "permission-denied");

  const read = await call(billing, "pa", { action: "trial_policy" });
  assert.equal(read.trial.trial_days, core.TRIAL_DAYS);
  assert.deepEqual([read.founding.seats, read.founding.claimed, read.founding.left], [10, 4, 6]);
  assert.equal(read.limits.max_days, 60);

  await assert.rejects(call(billing, "pa", { action: "trial_policy_save", trial_days: 90 }), (e) => e.code === "invalid-argument");
  await assert.rejects(call(billing, "pa", { action: "trial_policy_save", trial_days: 30, founding_seats: 3 }), (e) => e.code === "invalid-argument" && /at least 4/.test(e.message));
  assert.equal(db.store.get("BillingConfig/founding").seats, 10, "nothing saved when refused");

  const saved = await call(billing, "pa", { action: "trial_policy_save", trial_days: 30, founding_enabled: false, founding_seats: 12 });
  assert.equal(saved.trial.trial_days, 30);
  assert.deepEqual([saved.founding.enabled, saved.founding.seats, saved.founding.claimed], [false, 12, 4]);
  const log = audits("trial_policy");
  assert.equal(log.length, 1);
  assert.deepEqual(log[0].changes.map((c) => c.field).sort(), ["founding_enabled", "founding_seats", "trial_days"]);
  assert.equal(log[0].actor.id, "pa");

  // The catalog every agency reads, and the trial itself, follow it.
  const cat = await call(billing, "ownerA", { action: "catalog" });
  assert.equal(cat.trial_days, 30);
  const svc = billingService();
  await svc.addPaymentMethod("agency_A", GOOD);
  const before = Date.now();
  await svc.startTrial("agency_A", { planId: "starter" });
  const acc = db.store.get("BillingAccount/agency_A");
  const days = (acc.trial_end - before) / core.DAY;
  assert.ok(days > 29.9 && days < 30.1, `trial of ${days} days`);
});
