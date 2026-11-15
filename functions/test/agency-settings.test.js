const test = require("node:test");
const assert = require("node:assert");
const { makeAgencyDb } = require("./helpers/agencyFakeDb");
const platform = require("../src/agency/platform");
const { renderSystemEmail, buildSystemEmail } = require("../src/agency/systemEmails");
const { computeContactScore, scoreUpdate } = require("../src/agency/scoring");
const { createIdeasService } = require("../src/agency/ideas");
const { createAffiliateService, generateReferralCode } = require("../src/agency/affiliate");
const { createStorageService, summarizeMediaFiles } = require("../src/agency/storage");

// ---- platform switches ----
test("platform: maintenance blocks everyone but platform admins", () => {
  const cfg = { maintenanceMode: true, maintenanceMessage: "Back at 5pm" };
  const d = platform.platformAccessDecision(cfg, { profile: { role: "agency_owner" } });
  assert.equal(d.allowed, false);
  assert.equal(d.code, "unavailable");
  assert.equal(d.message, "Back at 5pm");
  assert.equal(platform.platformAccessDecision(cfg, { profile: null }).allowed, false);
  assert.equal(platform.platformAccessDecision(cfg, { profile: { role: "platform_admin" } }).allowed, true);
  assert.equal(platform.platformAccessDecision({ maintenanceMode: true }, {}).message, platform.DEFAULT_MAINTENANCE_MESSAGE);
});

test("platform: closed self-registration refuses only new agencies", () => {
  const cfg = { allowSelfRegistration: false };
  assert.equal(platform.platformAccessDecision(cfg, { creatingAgency: true }).code, "permission-denied");
  assert.equal(platform.platformAccessDecision(cfg, { profile: { role: "staff" } }).allowed, true);
  assert.equal(platform.platformAccessDecision({}, { creatingAgency: true }).allowed, true); // default open
});

test("platform: config is read from SystemSettings/platform_config with defaults", async () => {
  const db = makeAgencyDb();
  platform._resetPlatformConfigCache();
  assert.deepEqual(await platform.getPlatformConfig(db, { fresh: true }), {
    maintenanceMode: false, maintenanceMessage: platform.DEFAULT_MAINTENANCE_MESSAGE, allowSelfRegistration: true,
  });
  db.store.set("SystemSettings/platform_config", { maintenanceMode: true, allowSelfRegistration: false, twilioAuthToken: "x" });
  const cfg = await platform.getPlatformConfig(db, { fresh: true });
  assert.equal(cfg.maintenanceMode, true);
  assert.equal(cfg.allowSelfRegistration, false);
  assert.equal(cfg.twilioAuthToken, undefined);
  platform._resetPlatformConfigCache();
});

test("platform: referral codes resolve to the owning agency, never itself", async () => {
  const db = makeAgencyDb();
  db.store.set("Agency/A1", { referral_code: "ABCD2345", status: "active" });
  db.store.set("Agency/A9", { referral_code: "ZZZZ9999", status: "suspended" });
  assert.deepEqual(await platform.resolveReferralCode(db, "abcd2345"), { agencyId: "A1", code: "ABCD2345" });
  assert.equal(await platform.resolveReferralCode(db, "ABCD2345", { excludeAgencyId: "A1" }), null);
  assert.equal(await platform.resolveReferralCode(db, "ZZZZ9999"), null);
  assert.equal(await platform.resolveReferralCode(db, "nope"), null);
  assert.equal(await platform.resolveReferralCode(db, { $gt: "" }), null);
});

// ---- system emails ----
test("system emails: agency template is rendered with escaped values", () => {
  const agency = {
    name: "Acme <Agency>",
    system_emails: { invite: { enabled: true, subject: "Join {{sub_account_name}}\nnow", html: "<p>Hi {{invitee_name}}, you are {{role}}. {{link}} {{unknown}}</p>" } },
  };
  const out = renderSystemEmail(agency, "invite", { invitee_name: "<b>Eve</b>", sub_account_name: "Shop", role: "Staff", link: "https://x/y?a=1&b=2", login_details: "<p>LOGIN</p>" }, { subject: "default", html: "d", text: "d" });
  assert.equal(out.custom, true);
  assert.equal(out.subject, "Join Shop now");
  assert.match(out.html, /&lt;b&gt;Eve&lt;\/b&gt;/);
  assert.match(out.html, /a=1&amp;b=2/);
  assert.match(out.html, /\{\{unknown\}\}/);
  assert.ok(!out.html.includes("LOGIN")); // template has {{link}}, so no auto-appended login block
  assert.match(out.text, /Hi <b>Eve<\/b>/);
});

test("system emails: login details are appended when the template omits them; disabled -> default", async () => {
  const agency = { name: "A", system_emails: { invite: { enabled: true, subject: "Hi", html: "<p>Welcome {{invitee_name}}</p>" } } };
  const out = renderSystemEmail(agency, "invite", { invitee_name: "Al", login_details: "<p>LOGIN</p>" }, { subject: "d", html: "d", text: "d" });
  assert.match(out.html, /LOGIN/);
  const fallback = { subject: "default", html: "<p>default</p>", text: "default" };
  assert.deepEqual(renderSystemEmail({ system_emails: { invite: { enabled: false, subject: "x", html: "y" } } }, "invite", {}, fallback), { ...fallback, custom: false });
  assert.deepEqual(renderSystemEmail({ system_emails: { invite: { enabled: true, subject: "", html: "y" } } }, "invite", {}, fallback), { ...fallback, custom: false });
  const db = makeAgencyDb();
  db.store.set("Agency/A1", agency);
  assert.equal((await buildSystemEmail(db, "A1", "invite", { invitee_name: "Al" }, fallback)).custom, true);
  assert.equal((await buildSystemEmail(db, "missing", "invite", {}, fallback)).custom, false);
  assert.equal((await buildSystemEmail(db, "A1", "bogus", {}, fallback)).custom, false);
});

// ---- scoring ----
test("scoring: rules add up, negatives subtract, disabled and unknown rules are skipped", () => {
  const contact = { tags: ["Hot-Lead", "vip"], email: "a@b.c", phone: "", source: "Facebook Ads", company: "Acme", custom_fields: { plan: "Pro" } };
  const rules = [
    { type: "has_tag", tag: "hot-lead", points: 20 },
    { type: "email_present", points: 5 },
    { type: "phone_present", points: 5 },
    { type: "source_equals", value: "facebook ads", points: 10 },
    { type: "field_equals", field: "plan", value: "pro", points: 7 },
    { type: "field_present", field: "company", points: 3 },
    { type: "has_tag", tag: "spam", points: -50 },
    { type: "has_tag", tag: "vip", points: 100, enabled: false },
    { type: "bogus", points: 999 },
    { type: "email_present", points: "abc" },
  ];
  assert.equal(computeContactScore(contact, rules), 45);
  assert.equal(computeContactScore({ ...contact, tags: ["spam"] }, rules), 25 - 50);
});

test("scoring: update only when the score changes (no trigger loop)", () => {
  const rules = [{ type: "email_present", points: 5 }];
  assert.deepEqual(scoreUpdate({ email: "a@b.c" }, rules), { score: 5, lead_score: 5 });
  assert.equal(scoreUpdate({ email: "a@b.c", score: 5, lead_score: 5 }, rules), null);
  // The trigger only reacts to a changed score (no loop); the explicit recompute backfills lead_score, which the UI reads.
  assert.equal(scoreUpdate({ email: "a@b.c", score: 5 }, rules), null);
  assert.deepEqual(scoreUpdate({ email: "a@b.c", score: 5 }, rules, { clearWhenNoRules: true }), { score: 5, lead_score: 5 });
  assert.equal(scoreUpdate({ email: "a@b.c", score: 5, lead_score: 5 }, rules, { clearWhenNoRules: true }), null);
  assert.equal(scoreUpdate({ email: "a@b.c", score: 12 }, []), null);
  assert.deepEqual(scoreUpdate({ email: "a@b.c", score: 12 }, [], { clearWhenNoRules: true }), { score: 0, lead_score: 0 });
  assert.deepEqual(scoreUpdate({ email: "a@b.c", lead_score: 12 }, [], { clearWhenNoRules: true }), { score: 0, lead_score: 0 });
  assert.equal(scoreUpdate({ email: "a@b.c" }, [], { clearWhenNoRules: true }), null);
});

// ---- ideas ----
test("ideas: create, one vote per user, unvote, admin status, author delete", async () => {
  const db = makeAgencyDb();
  const svc = createIdeasService({ db, now: () => Date.UTC(2026, 0, 1) });
  const { idea } = await svc.create({ uid: "u1", profile: { display_name: "U1", agency_id: "A1" }, data: { title: "Dark mode please", body: "x", category: "nope" } });
  assert.equal(idea.votes, 1);
  assert.equal(idea.voted, true);
  assert.equal(idea.category, "general");
  await assert.rejects(svc.create({ uid: "u1", data: { title: "no" } }), /at least 4/);

  assert.equal((await svc.vote({ uid: "u2", ideaId: idea.id, up: true })).idea.votes, 2);
  assert.equal((await svc.vote({ uid: "u2", ideaId: idea.id, up: true })).idea.votes, 2);
  assert.equal((await svc.vote({ uid: "u2", ideaId: idea.id, up: false })).idea.votes, 1);
  const listed = await svc.list({ uid: "u2" });
  assert.equal(listed.items[0].voted, false);
  assert.equal(listed.items[0].voter_uids, undefined);

  await assert.rejects(svc.setStatus({ uid: "u1", isAdmin: false, ideaId: idea.id, status: "planned" }), /platform admins/);
  assert.equal((await svc.setStatus({ uid: "a", isAdmin: true, ideaId: idea.id, status: "planned" })).idea.status, "planned");
  await assert.rejects(svc.remove({ uid: "u2", isAdmin: false, ideaId: idea.id }), /your own/);
  await svc.remove({ uid: "u1", isAdmin: false, ideaId: idea.id });
  assert.equal((await svc.list({ uid: "u1" })).items.length, 0);
});

// ---- affiliate ----
test("affiliate: code is generated once and signups are attributed", async () => {
  const db = makeAgencyDb();
  db.store.set("Agency/A1", { name: "A1" });
  db.store.set("Agency/B1", { name: "B1", referred_by_agency_id: "A1", created_at: "2026-02-01", status: "active" });
  db.store.set("Agency/B2", { name: "B2", referred_by_agency_id: "A1", created_at: "2026-03-01", status: "suspended" });
  const svc = createAffiliateService({ db });
  const r = await svc.get("A1");
  assert.match(r.code, /^[A-HJ-NP-Z2-9]{8}$/);
  assert.equal(r.link, `/signup?ref=${r.code}`);
  assert.equal(r.total, 2);
  assert.equal(r.active, 1);
  assert.equal(r.signups[0].agency_name, "B2");
  assert.equal((await svc.get("A1")).code, r.code);
  assert.ok(platform.isReferralCode(generateReferralCode()));
});

// ---- storage ----
test("storage: sums MediaFile sizes by type and per sub-account", async () => {
  assert.deepEqual(summarizeMediaFiles([]).byType.image, { bytes: 0, files: 0 });
  const db = makeAgencyDb();
  db.store.set("SubAccount/S1", { name: "One", agency_id: "A1" });
  db.store.set("SubAccount/S2", { name: "Two", agency_id: "A1" });
  db.store.set("MediaFile/f1", { sub_account_id: "S1", size: 100, content_type: "image/png" });
  db.store.set("MediaFile/f2", { sub_account_id: "S1", size_bytes: 50, content_type: "application/pdf" });
  db.store.set("MediaFile/f3", { sub_account_id: "S2", size: 1000, content_type: "video/mp4" });
  db.store.set("MediaFile/f4", { sub_account_id: "S9", size: 7, content_type: "video/mp4" });
  const svc = createStorageService({ db });
  const one = await svc.forSubAccount("S1");
  assert.equal(one.totalBytes, 150);
  assert.equal(one.byType.document.bytes, 50);
  const ag = await svc.forAgency("A1");
  assert.equal(ag.totalBytes, 1150);
  assert.equal(ag.fileCount, 3);
  assert.deepEqual(ag.subAccounts.map((s) => s.name), ["Two", "One"]);
});
