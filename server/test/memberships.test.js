/** Memberships on a real PostgreSQL: content, offers, grants, welcome e-mail, portal (Postgres access, drip, progress), free claims, payments, imports. */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createWorker } from "../src/events/worker.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { withTx } from "../src/db/tx.js";
import { membershipWelcomeHandler, membershipPaymentHandler } from "../src/memberships/handlers.js";
import { MEMBERSHIP_JOB_HANDLERS } from "../src/memberships/jobs.js";
import * as R from "../src/memberships/repo.js";
import * as M from "../src/memberships/model.js";
import { composeMemberEmail } from "../src/memberships/email.js";
import { fileUrl, createFilesUrlResolver } from "../src/lib/fileUrls.js";
import * as F from "../src/files/store.js";

const sites = { origin: "https://app.test", shellFile: "", shellUrl: "", domainTargets: [], appHosts: ["app.test"], trackPerIpPerMinute: 60 };
const sent = [];
const email = { idempotent: false, async send(m) { sent.push(m); return { id: `e${sent.length}` }; } };
let db;
let app;

/** Staff tokens "tok:<uid>" (fixtures); member tokens "mem:<uid>:<email>" (verified e-mail) and "memx:<uid>:<email>" (not verified). */
function identity() {
  const base = fakeIdentity({ locks: {}, maintenance: false });
  return {
    ...base,
    async verifyToken(t) {
      const m = /^(mem|memx):([^:]+):(.+)$/.exec(t);
      if (m) return { uid: m[2], email: m[3], email_verified: m[1] === "mem" };
      return base.verifyToken(t);
    },
  };
}
const member = (uid, address, verified = true) => ({ authorization: `Bearer ${verified ? "mem" : "memx"}:${uid}:${address}` });

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: identity(), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], sites, membershipEmail: email } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, payload, headers = auth("subAdmin")) => app.inject({ method, url, headers, payload });
const B = "/v1/accounts/S1/memberships";
const drainOutbox = async (handlers) => { const w = createWorker({ pool: db.pool, handlers }); while ((await w.runOnce()) > 0); };
const workflowEvents = async (type) => (await db.pool.query("SELECT after FROM outbox WHERE topic = 'workflow.event' AND after->>'type' = $1 ORDER BY id", [type])).rows.map((r) => r.after);

describe("pure rules (ported from functions/src/growth/memberships.js)", () => {
  test("offer validation, drip, progress, grants from live offers, safe merge tags, file URLs", () => {
    assert.throws(() => M.validateOfferInput({ name: "" }), /Give the offer a name/);
    assert.throws(() => M.validateOfferInput({ name: "X", welcome_body: "{{membership.login_link}}" }), /Unknown merge tag/);
    assert.throws(() => M.validateOfferInput({ name: "X", welcome_body: "see http://x.test/a" }), /must start with https/);
    assert.throws(() => M.validateOfferInput({ name: "X", price_type: "paid" }), /payment link/);
    assert.equal(M.validateOfferInput({ name: " Gold ", course_ids: ["c1", "c1"] }).course_ids.length, 1);
    const day = M.DAY_MS;
    assert.equal(M.lessonUnlocked({ drip_days: 3 }, 0, 2 * day), false);
    assert.equal(M.lessonUnlocked({ drip_days: 3 }, 0, 3 * day), true);
    assert.equal(M.lessonUnlocked({ drip_days: 0 }, NaN), true);
    assert.deepEqual(M.courseProgress(["a", "b", "c"], ["a", "x"]), { done: 1, total: 3, pct: 33 });
    const grants = [{ offer_id: "o1", course_ids: ["old"], status: "active", created_at: "2026-01-02" }, { offer_id: "o2", course_ids: ["c2"], status: "revoked", revoked_at: "x" }];
    assert.deepEqual([...M.effectiveCourseIds(grants, { o1: { course_ids: ["c1"], status: "active" } })], ["c1"]);
    assert.deepEqual([...M.effectiveCourseIds(grants, { o1: { course_ids: ["c1"], status: "archived" } })], ["old"]);
    const msg = composeMemberEmail({ kind: "welcome", offer: { name: "Gold", welcome_subject: "Welcome {{contact.first_name}} {{custom_values.x}}", welcome_body: "{{membership.greeting}}\n\nVisit https://x.test/start" }, ctx: { firstName: "Asha", email: "a@x.test", accountName: "Sub One", portalUrl: "https://app.test/portal/S1" } });
    assert.equal(msg.subject, "Welcome Asha");
    assert.match(msg.text, /Hi Asha,/);
    assert.match(msg.text, /Sign in at https:\/\/app.test\/portal\/S1 with this email address \(a@x.test\)/);
    assert.match(msg.html, /<a href="https:\/\/x.test\/start">/);
    const r = createFilesUrlResolver({ publicApiUrl: "https://app.test/api", secret: "k", signTtlS: 900 }, F);
    assert.equal(r("/api/v1/files/accounts/S1/sites/a.png", { accountId: "S1" }), "https://app.test/api/v1/files/accounts/S1/sites/a.png");
    assert.match(r("/api/v1/files/accounts/S1/courses/n.pdf", { accountId: "S1" }), /^https:\/\/app.test\/api\/v1\/files\/accounts\/S1\/courses\/n.pdf\?exp=\d+&sig=/);
    assert.equal(r("/api/v1/files/accounts/S2/courses/n.pdf", { accountId: "S1" }), "");
    assert.equal(r("https://cdn.test/x.png", { accountId: "S1" }), "https://cdn.test/x.png");
    assert.equal(fileUrl("javascript:alert(1)", { origin: "https://app.test" }), "");
  });
});

describe("staff: content, offers, grants, welcome e-mail", () => {
  const ids = {};
  test("courses, modules, lessons: create, edit, reorder, count; permissions", async () => {
    let r = await call("POST", `${B}/content/Course`, { title: "Yoga 101", status: "published", cover_url: "/api/v1/files/accounts/S1/sites/cover.png", order: 1 });
    assert.equal(r.statusCode, 201, r.body);
    ids.course = r.json().item.id;
    r = await call("POST", `${B}/content/CourseModule`, { course_id: ids.course, title: "Week 1", order: 0 });
    ids.mod = r.json().item.id;
    r = await call("POST", `${B}/content/Lesson`, { course_id: ids.course, module_id: ids.mod, title: "Breathing", type: "video", video_url: "https://youtu.be/abcdefgh", files: [{ name: "Notes", url: "/api/v1/files/accounts/S1/courses/n.pdf" }, { name: "Bad", url: "javascript:x" }], order: 0 });
    ids.l1 = r.json().item.id;
    r = await call("POST", `${B}/content/Lesson`, { course_id: ids.course, module_id: ids.mod, title: "Stretching", body: "Stretch daily", drip_days: 3, order: 1 });
    ids.l2 = r.json().item.id;
    assert.equal(r.json().item.drip_days, 3);
    r = await call("POST", `${B}/content/Lesson`, { course_id: "nope", title: "x" });
    assert.equal(r.statusCode, 400);
    r = await call("POST", `${B}/content/Lesson`, { course_id: ids.course, title: "x" }, auth("viewer"));
    assert.equal(r.statusCode, 403);
    r = await call("POST", `${B}/content/Lesson/order`, { orders: [{ id: ids.l2, order: 0 }, { id: ids.l1, order: 1 }] });
    assert.equal(r.json().changed, 2);
    r = await call("GET", `${B}/content/Lesson?course_id=${ids.course}`);
    assert.deepEqual(r.json().items.map((l) => l.title), ["Stretching", "Breathing"]);
    await call("POST", `${B}/content/Lesson/order`, { orders: [{ id: ids.l1, order: 0 }, { id: ids.l2, order: 1 }] });
    r = await call("PATCH", `${B}/content/Course/${ids.course}`, { description: "Start here" });
    assert.equal(r.json().item.description, "Start here");
    r = await call("GET", `${B}/courses/${ids.course}/lesson-count`);
    assert.equal(r.json().count, 2);
    r = await call("GET", `${B}/content/Course`, undefined, auth("outsider"));
    assert.equal(r.statusCode, 403);
  });

  test("offers: save / validate / list; grant creates member + contact + queued welcome + workflow event; idempotent", async () => {
    let r = await call("POST", `${B}/offers`, { offer: { name: "Gold", course_ids: [ids.course], welcome_subject: "Welcome to {{membership.offer_name}}" } });
    assert.equal(r.statusCode, 200, r.body);
    ids.offer = r.json().id;
    r = await call("POST", `${B}/offers`, { offer: { name: "Bad", course_ids: ["notmine"] } });
    assert.equal(r.statusCode, 400);
    r = await call("POST", `${B}/grant`, { offerId: ids.offer, email: " Asha@Example.TEST ", name: "Asha Rao" });
    assert.equal(r.statusCode, 200, r.body);
    const g = r.json();
    assert.equal(g.newGrant, true);
    assert.equal(g.created, true);
    assert.equal(g.welcome_email.status, "pending");
    ids.member = g.memberId;
    assert.equal(ids.member, M.memberDocId("S1", "asha@example.test"));
    const { rows: [c] } = await db.pool.query("SELECT * FROM contacts WHERE sub_account_id = 'S1' AND email_key = 'asha@example.test'");
    assert.equal(c.first_name, "Asha");
    assert.equal(c.source, "Membership");
    const ev = await workflowEvents("membership_access_granted");
    assert.equal(ev.length, 1);
    assert.equal(ev[0].contact_id, c.id);
    assert.equal(ev[0].payload.offer_id, ids.offer);
    r = await call("POST", `${B}/grant`, { offerId: ids.offer, email: "asha@example.test" });
    assert.equal(r.json().newGrant, false);
    assert.equal((await workflowEvents("membership_access_granted")).length, 1);
    // the welcome e-mail goes out after commit, once
    await drainOutbox([membershipWelcomeHandler({ email, origin: "https://app.test" })]);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "asha@example.test");
    assert.equal(sent[0].subject, "Welcome to Gold");
    assert.match(sent[0].text, /https:\/\/app.test\/portal\/S1/);
    const { rows: [grant] } = await db.pool.query("SELECT welcome_email FROM member_access WHERE member_id = $1", [ids.member]);
    assert.equal(grant.welcome_email.status, "sent");
    await drainOutbox([membershipWelcomeHandler({ email, origin: "https://app.test" })]);
    assert.equal(sent.length, 1);
    // staging switch
    r = await call("POST", `${B}/grant`, { offerId: ids.offer, email: "ravi@example.test" });
    await drainOutbox([membershipWelcomeHandler({ origin: "https://app.test", env: { AUTOMATED_SENDS: "off" } })]);
    const { rows: [g2] } = await db.pool.query("SELECT welcome_email FROM member_access WHERE member_id = $1", [r.json().memberId]);
    assert.equal(g2.welcome_email.status, "failed");
    assert.match(g2.welcome_email.error, /AUTOMATED_SENDS=off/);
  });

  test("members list, lookup, detail, stats, resend login (limited)", async () => {
    let r = await call("GET", `${B}/members?limit=1`);
    assert.equal(r.json().members.length, 1);
    assert.ok(r.json().nextCursor);
    r = await call("GET", `${B}/members?limit=10&cursor=${r.json().nextCursor}`);
    assert.equal(r.json().members.length, 1);
    r = await call("GET", `${B}/members?q=asha`);
    assert.equal(r.json().members[0].email, "asha@example.test");
    r = await call("POST", `${B}/members/grants`, { memberIds: [ids.member] });
    assert.equal(r.json().grants[0].offer_id, ids.offer);
    r = await call("GET", `${B}/members/${ids.member}`);
    assert.equal(r.json().grants[0].status, "active");
    assert.equal(r.json().progress[ids.course].total, 2);
    r = await call("GET", `${B}/stats`);
    assert.equal(r.json().active_members, 2);
    assert.equal(r.json().enrollments_by_offer[ids.offer], 2);
    for (let i = 0; i < 3; i++) assert.equal((await call("POST", `${B}/members/${ids.member}/resend-login`)).json().ok, true);
    r = await call("POST", `${B}/members/${ids.member}/resend-login`);
    assert.equal(r.statusCode, 429);
    assert.equal(sent.at(-1).subject, "Sign in to your courses");
  });

  describe("member portal: access from PostgreSQL (no member_of claim), drip, progress", () => {
    test("needs a verified e-mail of an active member; binds the uid", async () => {
      let r = await call("GET", "/v1/portal/S1/session", undefined, member("u-asha", "asha@example.test", false));
      assert.equal(r.statusCode, 403);
      r = await call("GET", "/v1/portal/S1/session", undefined, member("u-x", "stranger@example.test"));
      assert.equal(r.statusCode, 403);
      r = await call("GET", "/v1/portal/S1/session", undefined, member("u-asha", "Asha@Example.test"));
      assert.equal(r.statusCode, 200, r.body);
      const s = r.json();
      assert.equal(s.member.email, "asha@example.test");
      assert.equal(s.courses.length, 1);
      const course = s.courses[0];
      assert.equal(course.cover_url, "https://app.test/api/v1/files/accounts/S1/sites/cover.png");
      const [l1, l2] = course.modules[0].lessons;
      assert.equal(l1.unlocked, true);
      assert.equal(l1.files.length, 1);
      assert.match(l1.files[0].url, /^https:\/\/app.test\/api\/v1\/files\/accounts\/S1\/courses\/n.pdf\?exp=\d+&sig=/);
      assert.equal(l2.unlocked, false);
      assert.ok(l2.unlocks_at);
      assert.equal(l2.body, undefined);
      const { rows: [m] } = await db.pool.query("SELECT uid, last_login_at FROM members WHERE id = $1", [ids.member]);
      assert.equal(m.uid, "u-asha");
      assert.ok(m.last_login_at);
    });

    test("lessons: locked ones refused, completion idempotent, progress + workflow events, drip opens with time", async () => {
      const h = member("u-asha", "asha@example.test");
      let r = await call("POST", `/v1/portal/S1/lessons/${ids.l2}/complete`, {}, h);
      assert.equal(r.statusCode, 412);
      r = await call("POST", `/v1/portal/S1/lessons/${ids.l1}/complete`, {}, h);
      assert.deepEqual(r.json().course_progress, { done: 1, total: 2, pct: 50 });
      await call("POST", `/v1/portal/S1/lessons/${ids.l1}/complete`, {}, h);
      assert.equal((await workflowEvents("membership_lesson_completed")).length, 1);
      await db.pool.query("UPDATE member_access SET created_at = now() - interval '4 days' WHERE member_id = $1", [ids.member]);
      r = await call("POST", `/v1/portal/S1/lessons/${ids.l2}/complete`, {}, h);
      assert.deepEqual(r.json().course_progress, { done: 2, total: 2, pct: 100 });
      const done = await workflowEvents("membership_course_completed");
      assert.equal(done.length, 1);
      assert.equal(done[0].payload.course_id, ids.course);
      r = await call("POST", `/v1/portal/S1/lessons/${ids.l2}/complete`, { completed: false }, h);
      assert.equal(r.json().course_progress.done, 1);
      const { rows: [m] } = await db.pool.query("SELECT progress FROM members WHERE id = $1", [ids.member]);
      assert.equal(m.progress[ids.course].done, 1);
    });

    test("revoking an offer closes the portal; revoked members cannot come back through a free offer", async () => {
      let r = await call("POST", `${B}/revoke`, { memberId: ids.member, offerId: ids.offer });
      assert.equal(r.json().revoked, 1);
      r = await call("GET", "/v1/portal/S1/session", undefined, member("u-asha", "asha@example.test"));
      assert.equal(r.json().courses.length, 0);
      assert.equal((await workflowEvents("membership_access_revoked")).length, 1);
      r = await call("POST", `${B}/revoke`, { memberId: ids.member });
      r = await call("GET", "/v1/portal/S1/session", undefined, member("u-asha", "asha@example.test"));
      assert.equal(r.statusCode, 403);
    });
  });

  test("public portal info and free claims (rate limits, same answer for revoked members)", async () => {
    let r = await call("POST", `${B}/offers`, { offer: { name: "Free taster", course_ids: [ids.course], price_type: "free" } });
    const free = r.json().id;
    r = await app.inject({ method: "GET", url: "/membersPublic/S1/info" });
    assert.equal(r.statusCode, 200);
    assert.ok(r.json().free_offers.some((o) => o.id === free));
    assert.deepEqual(r.json().paid_offers, []);
    const claim = (body, ip = "10.1.1.1") => app.inject({ method: "POST", url: "/membersPublic/S1/claim", headers: { "x-forwarded-for": ip }, payload: { offerId: free, ...body } });
    r = await claim({ email: "new@example.test", name: "Neha <script>" });
    assert.deepEqual(r.json(), { ok: true, success: true, welcome_sent: true });
    const { rows: [m] } = await db.pool.query("SELECT * FROM members WHERE email = 'new@example.test'");
    assert.equal(m.source, "free");
    r = await claim({ email: "asha@example.test" }, "10.1.1.2"); // revoked member: nothing granted, same answer shape
    assert.equal(r.json().ok, true);
    assert.equal(r.json().welcome_sent, false);
    const { rows } = await db.pool.query("SELECT status FROM member_access WHERE member_email = 'asha@example.test' AND offer_id = $1", [free]);
    assert.equal(rows.length, 0);
    r = await claim({ email: "bad" });
    assert.equal(r.statusCode, 400);
    for (let i = 0; i < 2; i++) await claim({ email: "spam@example.test" }, `10.2.0.${i}`);
    r = await claim({ email: "spam@example.test" }, "10.2.0.9");
    assert.equal(r.statusCode, 200);
    r = await claim({ email: "spam@example.test" }, "10.2.0.10");
    assert.equal(r.statusCode, 429);
  });

  test("delete content: a course leaves offers and grants, its lessons and progress go", async () => {
    let r = await call("POST", `${B}/content/Course`, { title: "Temp" });
    const tmp = r.json().item.id;
    await call("POST", `${B}/offers`, { offer: { id: ids.offer, name: "Gold", course_ids: [ids.course, tmp] } });
    await call("POST", `${B}/content/Lesson`, { course_id: tmp, title: "L" });
    r = await call("DELETE", `${B}/content/Course/${tmp}`);
    assert.equal(r.json().lessons, 1);
    assert.equal(r.json().offers_updated, 1);
    r = await call("GET", `${B}/offers/${ids.offer}`);
    assert.deepEqual(r.json().offer.course_ids, [ids.course]);
  });
});

describe("payments (billing events interface) and imports (job runner)", () => {
  test("paid link payment grants; test payments only when allowed; refund revokes; staff override survives a refund", async () => {
    let r = await call("POST", `${B}/offers`, { offer: { name: "Pro", price_type: "paid", pay_link_id: "plink1", course_ids: [] } });
    assert.equal(r.statusCode, 400, "the payment link must exist in billing's pay_links");
    await db.pool.query("INSERT INTO pay_links (id, sub_account_id, status, public_token, doc) VALUES ('plink1', 'S1', 'active', 'tok_plink0001', '{\"total_cents\": 4900, \"currency\": \"inr\"}')");
    r = await call("POST", `${B}/offers`, { offer: { name: "Pro", price_type: "paid", pay_link_id: "plink1", course_ids: [] } });
    const pro = r.json().id;
    r = await app.inject({ method: "GET", url: "/membersPublic/S1/info" });
    assert.equal(r.json().paid_offers[0].pay_url, "/pay/link/tok_plink0001");
    const row = (id, d) => (d ? { id, sub_account_id: "S1", status: d.status, doc: d } : null);
    const ev = (id, before, after) => ({ id: 1, topic: "payment.updated", entity_type: "payment", entity_id: id, before: row(id, before), after: row(id, after) });
    const h = membershipPaymentHandler();
    const paid = { status: "succeeded", source: "link", source_id: "plink1", customer_email: "buyer@example.test", customer_name: "Bo Buyer" };
    // end to end: billing's pay_transactions row -> outbox payment.created -> the handler grants
    await db.pool.query("INSERT INTO pay_transactions (id, sub_account_id, status, amount_cents, doc) VALUES ('tx1', 'S1', 'succeeded', 4900, $1)", [JSON.stringify(paid)]);
    await drainOutbox([h]);
    let { rows } = await db.pool.query("SELECT * FROM member_access WHERE member_email = 'buyer@example.test'");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source, "purchase");
    assert.deepEqual(rows[0].transaction_ids, ["tx1"]);
    const { rows: [c] } = await db.pool.query("SELECT status FROM contacts WHERE email_key = 'buyer@example.test'");
    assert.equal(c.status, "customer");
    await withTx(db.pool, null, (tx) => h.handle(ev("tx2", null, { ...paid, mode: "test", customer_email: "tester@example.test" }), tx));
    ({ rows } = await db.pool.query("SELECT * FROM member_access WHERE member_email = 'tester@example.test'"));
    assert.equal(rows.length, 0);
    await withTx(db.pool, null, (tx) => h.handle(ev("tx1", paid, { ...paid, status: "refunded" }), tx));
    ({ rows } = await db.pool.query("SELECT status, revoked_reason FROM member_access WHERE member_email = 'buyer@example.test'"));
    assert.deepEqual(rows[0], { status: "revoked", revoked_reason: "refunded" });
    // buy again, staff grants it by hand too, then the payment is disputed: access stays
    await withTx(db.pool, null, (tx) => h.handle(ev("tx3", null, paid), tx));
    await call("POST", `${B}/grant`, { offerId: pro, email: "buyer@example.test" });
    await withTx(db.pool, null, (tx) => h.handle(ev("tx3", paid, { ...paid, dispute_status: "open" }), tx));
    ({ rows } = await db.pool.query("SELECT status, manual_override, transaction_ids FROM member_access WHERE member_email = 'buyer@example.test'"));
    assert.equal(rows[0].status, "active");
    assert.equal(rows[0].manual_override, true);
    assert.deepEqual(rows[0].transaction_ids, []);
    // the billing hook validates payment links once billing is on the VPS
    R.setMembershipHooks({ payLink: async (_db, acc, id) => (id === "live1" ? { id, account_id: acc, is_active: true, public_token: "tok_12345678", total_cents: 4900, currency: "inr" } : null) });
    r = await call("POST", `${B}/offers`, { offer: { name: "Bad link", price_type: "paid", pay_link_id: "ghost" } });
    assert.equal(r.statusCode, 400);
    await call("POST", `${B}/offers`, { offer: { name: "Live", price_type: "paid", pay_link_id: "live1" } });
    r = await app.inject({ method: "GET", url: "/membersPublic/S1/info" });
    assert.equal(r.json().paid_offers[0].pay_url, "/pay/link/tok_12345678");
    R.setMembershipHooks({ payLink: R.payLinkFromBilling, planAllows: async () => "Memberships are not included in this account's plan." });
    r = await call("POST", `${B}/grant`, { offerId: pro, email: "x@example.test" });
    assert.equal(r.statusCode, 403);
    R.setMembershipHooks({ planAllows: async () => true });
  });

  test("members import job: rows in parts, one chunk per transaction, duplicates / invalid / already-have reported", async () => {
    const { rows: [o] } = await db.pool.query("SELECT id FROM offers WHERE name = 'Gold'");
    let r = await call("POST", "/v1/accounts/S1/jobs/members-imports", { offerId: o.id, sendWelcome: false, fileName: "m.csv" });
    assert.equal(r.statusCode, 201, r.body);
    const jobId = r.json().actionId;
    const rows = [{ _row: 2, email: "i1@example.test", name: "One" }, { _row: 3, email: "I1@example.test" }, { _row: 4, email: "nope" }, { _row: 5, email: "ravi@example.test" }, { _row: 6, email: "i2@example.test" }];
    r = await call("POST", `/v1/accounts/S1/jobs/${jobId}/rows`, { part: 0, rows });
    assert.equal(r.statusCode, 200, r.body);
    r = await call("POST", `/v1/accounts/S1/jobs/${jobId}/commit`, { parts: 1 });
    assert.equal(r.json().status, "queued");
    const runner = createJobRunner({ pool: db.pool, handlers: MEMBERSHIP_JOB_HANDLERS });
    while ((await runner.runOnce()) > 0);
    const { rows: [job] } = await db.pool.query("SELECT status, stats, errors FROM jobs WHERE id = $1", [jobId]);
    assert.equal(job.status, "completed");
    assert.equal(job.stats.granted, 2);
    assert.equal(job.stats.skipped, 3);
    assert.deepEqual(job.errors.map((e) => e.reason).sort(), ["Already has this offer", "Duplicate row in the file", "Not a valid email address"]);
    const { rows: g } = await db.pool.query("SELECT bulk_action_id, welcome_email FROM member_access WHERE member_email = 'i1@example.test'");
    assert.equal(g[0].bulk_action_id, jobId);
    assert.equal(g[0].welcome_email, null);
  });
});
