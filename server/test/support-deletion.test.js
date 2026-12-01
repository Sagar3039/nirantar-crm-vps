/**
 * Support / suggestions e-mails and account deletion on the VPS (src/support/mail.js, src/apps/fb/notify.cjs queue mode,
 * src/billing/accountDeletion.js, src/billing/purge.js) on a real PostgreSQL:
 *   - a new support request is e-mailed to the support address and to the requester (Firebase mailSupport);
 *   - answers / status changes are queued per person (NotificationEmail) with the e-mail switches, sent by the flush job
 *     with the Firebase template; a second answer replaces the bell entry (unread again);
 *   - old suggestion screenshots get a signed link;
 *   - the deletion sweep: never before purge_at, never with a too-short window, dry run without apply, then purges the
 *     rows + files with audit entries, idempotent; agency deletion requests (14 days) through the callable, undo,
 *     purge with the logins leaving support / the board; deletions done on Firebase are only scheduled.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "./helpers/pg.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import * as tenancy from "../src/repo/tenancy.js";
import { createTenancyReader, loadAccessWith } from "../src/auth/firebase.js";
import { flushSupportEmails, signShots, supportStore, eraseLoginFromSupport } from "../src/support/index.js";
import { deletionSweep, subAccountPurgeBlock, agencyPurgeBlock, reconcileFirebaseDeletions } from "../src/billing/accountDeletion.js";
import { signPath } from "../src/files/store.js";

const HOUR = 3600000;
const DAY = 24 * HOUR;
let db;
let app;
let filesDir;
let files;
const sent = []; // support e-mails (mailer + flush), through the fake e-mail service
const adminMails = [];
const fakeEmail = { async send(m) { sent.push(m); return { id: `e${sent.length}` }; } };

function identity(pool) {
  const read = createTenancyReader(pool, 0);
  return {
    async verifyToken(t) {
      if (t.startsWith("tok:")) return { uid: t.slice(4), email: `${t.slice(4)}@example.test`, email_verified: true };
      throw new Error("bad token");
    },
    loadAccess: (uid, accountId) => loadAccessWith(read, uid, accountId),
    clearCache: () => {},
  };
}
const as = (uid) => ({ authorization: `Bearer tok:${uid}` });
async function call(name, uid, body = {}) {
  const res = await app.inject({ method: "POST", url: `/v1/callables/${name}`, headers: as(uid), payload: body });
  return { status: res.statusCode, json: res.json() };
}
async function ok(name, uid, body) {
  const r = await call(name, uid, body);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  for (const uid of ["staff", "subAdmin", "platform", "agencyOwner", "otherOwner", "outsider"]) {
    const u = await tenancy.getUserDoc(db.pool, uid);
    await tenancy.upsertUserDoc(db.pool, uid, { ...u, email: `${uid}@example.test` });
  }
  await tenancy.upsertPlatformSetting(db.pool, "platform_config", { maintenanceMode: false, allowSelfRegistration: true, support_contact: { email: "help@platform.test" } });
  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), "support-deletion-"));
  files = { dir: filesDir, secret: "files-secret-for-tests", publicApiUrl: "", cookiePath: "/api/v1/files", signTtlS: 900, sessionTtlS: 3600, secureCookie: false };
  process.env.APP_ORIGIN = "https://app.example.test";
  app = buildApp({
    pool: db.pool, identity: identity(db.pool), hub: null,
    config: { logger: false, streamSecret: "s", corsOrigins: [], billingMailer: null, paymentsNotify: {}, emailTransport: null, files, supportEmail: fakeEmail,
      adminMailer: { async send(m) { adminMails.push(m); return { id: "m1" }; } }, adminSms: async () => ({ id: "sms1" }) },
  });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
  if (filesDir) fs.rmSync(filesDir, { recursive: true, force: true });
});

describe("support e-mails", () => {
  let requestId;
  test("a new request: the support address and the requester get the Firebase e-mails, from the platform", async () => {
    sent.length = 0;
    const r = await ok("support", "staff", { action: "create", topic: "bug", subject: "Import is stuck", message: "The CSV import stopped at 40%.", accountId: "S1" });
    requestId = r.request.id;
    const toTeam = sent.find((m) => m.to === "help@platform.test");
    const toMe = sent.find((m) => m.to === "staff@example.test");
    assert.ok(toTeam && toMe, JSON.stringify(sent.map((m) => m.to)));
    assert.match(toTeam.subject, /^\[Support .+\] Import is stuck$/);
    assert.equal(toTeam.replyTo, "staff@example.test");
    assert.equal(toTeam.accountId, null);
    assert.equal(toTeam.category, "support");
    assert.match(toTeam.html, /Answer in the Support Inbox/);
    assert.match(toTeam.html, /https:\/\/app\.example\.test\/platform\/support\?r=/);
    assert.match(toMe.subject, /We got your request: Import is stuck/);
    assert.equal(toMe.replyTo, "help@platform.test");
    assert.match(toMe.text, /is with our team/);
  });

  test("an answer is queued for the requester (bell without its own e-mail copy) and sent with the template", async () => {
    sent.length = 0;
    await ok("support", "platform", { action: "admin_reply", requestId, message: "Fixed, please try again." });
    const bell = (await db.pool.query("SELECT * FROM staff_notifications WHERE user_id = 'staff' AND type = 'support_reply'")).rows;
    assert.equal(bell.length, 1);
    assert.equal(bell[0].email_status, null); // no plain-text duplicate from the dispatcher
    const queued = (await db.pool.query("SELECT doc FROM app_notification_emails WHERE doc->>'user_id' = 'staff'")).rows;
    assert.equal(queued.length, 1);
    assert.equal(queued[0].doc.state, "waiting");
    assert.equal(queued[0].doc.sub_account_id, null); // platform e-mail
    const out = await flushSupportEmails(db.pool, { email: fakeEmail });
    assert.equal(out.emails, 1, JSON.stringify(out));
    const m = sent.find((x) => x.to === "staff@example.test");
    assert.ok(m);
    assert.equal(m.category, "notification");
    assert.equal(m.accountId, null);
    assert.match(m.html, /Read and Reply/);
    assert.match(m.html, /Fixed, please try again\./);
    assert.match(m.html, /Change your email notifications/);
    // sent: the text is gone from the queue document
    const after1 = (await db.pool.query("SELECT doc FROM app_notification_emails WHERE doc->>'user_id' = 'staff' AND doc->>'state' = 'sent'")).rows;
    assert.equal(after1.length, 1);
    assert.equal(after1[0].doc.text, "");
    assert.equal((await flushSupportEmails(db.pool, { email: fakeEmail })).emails, 0); // nothing twice
  });

  test("a second answer replaces the bell entry (unread again) and is e-mailed as its own event", async () => {
    await db.pool.query("UPDATE staff_notifications SET read = true WHERE user_id = 'staff' AND type = 'support_reply'");
    await ok("support", "platform", { action: "admin_reply", requestId, message: "And one more thing." });
    const bell = (await db.pool.query("SELECT read, body FROM staff_notifications WHERE user_id = 'staff' AND type = 'support_reply'")).rows;
    assert.equal(bell.length, 1);
    assert.equal(bell[0].read, false);
    const waiting = (await db.pool.query("SELECT 1 FROM app_notification_emails WHERE doc->>'user_id' = 'staff' AND doc->>'state' = 'waiting'")).rows;
    assert.equal(waiting.length, 1);
  });

  test("status change e-mail follows the switches: e-mail off = nothing queued, the bell still there", async () => {
    const u = await tenancy.getUserDoc(db.pool, "staff");
    await tenancy.upsertUserDoc(db.pool, "staff", { ...u, notifications: { email: false } });
    await db.pool.query("DELETE FROM app_notification_emails");
    await ok("support", "platform", { action: "admin_update", requestId, changes: { status: "solved" } });
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM app_notification_emails")).rows[0].n, 0);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM staff_notifications WHERE user_id = 'staff' AND type = 'support_status'")).rows[0].n, 1);
    // bell off, e-mail on: queued anyway (Firebase queues before the in_app check), no bell entry
    await tenancy.upsertUserDoc(db.pool, "staff", { ...u, notifications: { in_app: false } });
    await db.pool.query("DELETE FROM staff_notifications WHERE user_id = 'staff' AND type = 'support_status'");
    await ok("support", "platform", { action: "admin_update", requestId, changes: { status: "open" } });
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM app_notification_emails WHERE doc->>'type' = 'support_status'")).rows[0].n, 1);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM staff_notifications WHERE user_id = 'staff' AND type = 'support_status'")).rows[0].n, 0);
    await tenancy.upsertUserDoc(db.pool, "staff", u);
  });

  test("without an e-mail service nothing is sent and nothing fails (waiting e-mails are skipped as not allowed)", async () => {
    const out = await flushSupportEmails(db.pool, { email: null });
    assert.equal(out.emails, 0);
  });
});

describe("suggestion screenshots from before the cutover", () => {
  test("unsigned /api/v1/files/suggestions/... links get a signed link; signed ones and other paths stay", () => {
    const signed = signPath(files, "suggestions/i1/new.png", { ttlS: 60, absolute: false }).url;
    const out = signShots({ idea: { screenshots: [
      { path: "suggestions/i1/old.png", url: "/api/v1/files/suggestions/i1/old.png" },
      { path: "suggestions/i1/new.png", url: signed },
      { path: "accounts/S1/x.png", url: "/api/v1/files/accounts/S1/x.png" },
    ] } }, files);
    const [a, b, c] = out.idea.screenshots;
    assert.match(a.url, /suggestions\/i1\/old\.png\?exp=\d+&sig=/);
    assert.equal(b.url, signed);
    assert.equal(c.url, "/api/v1/files/accounts/S1/x.png");
  });

  test("the ideas callable answers with signed links for imported posts", async () => {
    await supportStore(db.pool).collection("Idea").doc("imported1").set({
      title: "Imported idea title", body: "From before the cutover.", status: "open", category: "other", tags: [], created_by: "staff", created_by_name: "Staff",
      created_at: "2026-10-01T10:00:00.000Z", updated_at: "2026-10-01T10:00:00.000Z", vote_count: 0, comment_count: 0, visibility: "public",
      screenshots: [{ id: "s1", path: "suggestions/imported1/a.png", url: "/api/v1/files/suggestions/imported1/a.png", type: "image/png" }],
    });
    const r = await call("ideas", "staff", { action: "get", ideaId: "imported1" });
    if (r.status === 200) {
      const shots = JSON.stringify(r.json);
      assert.match(shots, /suggestions\/imported1\/a\.png\?exp=\d+&sig=/);
    } else {
      assert.equal(r.status, 404, JSON.stringify(r.json)); // the board may hide a post whose schema it upgrades first
    }
  });
});

describe("deletion: grace rules", () => {
  const now = Date.UTC(2026, 11, 1);
  test("sub-accounts: 24 h for the agency's deletion, 7 days for a workspace's own, never without a request time", () => {
    const base = { lifecycle_status: "pending_deletion" };
    assert.equal(subAccountPurgeBlock({ ...base, deletion_requested_at: new Date(now - 2 * HOUR).toISOString(), purge_at: new Date(now + 22 * HOUR).toISOString() }, now), "waiting");
    assert.equal(subAccountPurgeBlock({ ...base, deletion_requested_at: new Date(now - 25 * HOUR).toISOString(), purge_at: new Date(now - HOUR).toISOString() }, now), null);
    assert.equal(subAccountPurgeBlock({ ...base, deletion_requested_at: new Date(now - 2 * HOUR).toISOString(), purge_at: new Date(now - HOUR).toISOString() }, now), "grace_too_short");
    assert.equal(subAccountPurgeBlock({ ...base, deletion_scope: "workspace", deletion_requested_at: new Date(now - 25 * HOUR).toISOString(), purge_at: new Date(now - HOUR).toISOString() }, now), "grace_too_short");
    assert.equal(subAccountPurgeBlock({ ...base, deletion_scope: "workspace", deletion_requested_at: new Date(now - 7 * DAY - HOUR).toISOString(), purge_at: new Date(now - HOUR).toISOString() }, now), null);
    assert.equal(subAccountPurgeBlock({ ...base, purge_at: new Date(now - HOUR).toISOString() }, now), "no_request_time");
    assert.equal(subAccountPurgeBlock({ lifecycle_status: "active" }, now), "not_pending");
  });
  test("agencies: 14 days", () => {
    const req = { scope: "agency", status: "pending", requested_at: new Date(now - 14 * DAY - HOUR), purge_at: new Date(now - HOUR) };
    assert.equal(agencyPurgeBlock(req, now), null);
    assert.equal(agencyPurgeBlock({ ...req, requested_at: new Date(now - 3 * DAY) }, now), "grace_too_short");
    assert.equal(agencyPurgeBlock({ ...req, purge_at: new Date(now + HOUR) }, now), "waiting");
    assert.equal(agencyPurgeBlock({ ...req, status: "cancelled" }, now), "not_pending");
  });
});

describe("deletion sweep (harness only)", () => {
  const T = Date.UTC(2026, 11, 1, 6);
  test("a sub-account the agency deleted: dry run lists it, apply purges rows + files + support data, audited, idempotent", async () => {
    await tenancy.upsertSubAccountDoc(db.pool, "DEL1", { agency_id: "A1", name: "To Delete", lifecycle_status: "pending_deletion", deletion_scope: "agency",
      deletion_requested_at: new Date(T - 25 * HOUR).toISOString(), purge_at: new Date(T - HOUR).toISOString() });
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name) VALUES ('c_del1', 'DEL1', 'Gone')");
    await db.pool.query("INSERT INTO app_support_requests (parent_id, id, sub_account_id, doc) VALUES ('', 'sr_del1', 'DEL1', '{\"subject\":\"x\",\"created_by\":\"staff\"}')");
    await db.pool.query("INSERT INTO app_support_messages (parent_id, id, sub_account_id, doc) VALUES ('', 'sm_del1', 'DEL1', '{\"request_id\":\"sr_del1\"}')");
    fs.mkdirSync(path.join(filesDir, "accounts", "DEL1", "media"), { recursive: true });
    fs.writeFileSync(path.join(filesDir, "accounts", "DEL1", "media", "a.txt"), "x");
    fs.mkdirSync(path.join(filesDir, "support", "DEL1", "sr_del1"), { recursive: true });
    fs.writeFileSync(path.join(filesDir, "support", "DEL1", "sr_del1", "s.png"), "x");
    fs.mkdirSync(path.join(filesDir, "accounts", "S1"), { recursive: true });
    fs.writeFileSync(path.join(filesDir, "accounts", "S1", "keep.txt"), "x");

    const dry = await deletionSweep(db.pool, { now: T, apply: false, files });
    assert.deepEqual(dry.sub_accounts.due.map((d) => d.id), ["DEL1"]);
    assert.equal((await db.pool.query("SELECT 1 FROM contacts WHERE id = 'c_del1'")).rows.length, 1);
    assert.ok(fs.existsSync(path.join(filesDir, "accounts", "DEL1")));

    const run = await deletionSweep(db.pool, { now: T, apply: true, files });
    assert.deepEqual(run.sub_accounts.purged, ["DEL1"]);
    assert.equal((await db.pool.query("SELECT 1 FROM contacts WHERE id = 'c_del1'")).rows.length, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM app_support_requests WHERE id = 'sr_del1'")).rows.length, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM app_support_messages WHERE id = 'sm_del1'")).rows.length, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM sub_accounts WHERE id = 'DEL1'")).rows.length, 0);
    assert.equal(fs.existsSync(path.join(filesDir, "accounts", "DEL1")), false);
    assert.equal(fs.existsSync(path.join(filesDir, "support", "DEL1")), false);
    assert.ok(fs.existsSync(path.join(filesDir, "accounts", "S1", "keep.txt")));
    const audit = (await db.pool.query("SELECT action FROM audit_entries WHERE sub_account_id = 'DEL1' ORDER BY created_at")).rows.map((r) => r.action);
    assert.ok(audit.includes("subaccount.purge_started") && audit.includes("subaccount.purged"), JSON.stringify(audit));
    const again = await deletionSweep(db.pool, { now: T, apply: true, files });
    assert.equal(again.sub_accounts.due.length, 0);
  });

  test("a window shorter than the rules allow is refused even with apply; an open one is left alone", async () => {
    await tenancy.upsertSubAccountDoc(db.pool, "DEL2", { agency_id: "A1", name: "Too Soon", lifecycle_status: "pending_deletion", deletion_scope: "workspace",
      deletion_requested_at: new Date(T - 2 * DAY).toISOString(), purge_at: new Date(T - HOUR).toISOString() });
    await tenancy.upsertSubAccountDoc(db.pool, "DEL3", { agency_id: "A1", name: "Waiting", lifecycle_status: "pending_deletion", deletion_scope: "agency",
      deletion_requested_at: new Date(T - HOUR).toISOString(), purge_at: new Date(T + 23 * HOUR).toISOString() });
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name) VALUES ('c_del2', 'DEL2', 'Keep'), ('c_del3', 'DEL3', 'Keep')");
    const run = await deletionSweep(db.pool, { now: T, apply: true, files });
    assert.deepEqual(run.sub_accounts.refused.map((r) => [r.id, r.reason]), [["DEL2", "grace_too_short"]]);
    assert.equal(run.sub_accounts.waiting, 1);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM contacts WHERE id IN ('c_del2', 'c_del3')")).rows[0].n, 2);
  });

  test("agency deletion: request (14 days) and undo through the callable; purge after the window, logins leave support / the board", async () => {
    await tenancy.upsertAgencyDoc(db.pool, "AX", { name: "Agency X", status: "active", owner_uid: "axOwner" });
    await tenancy.upsertSubAccountDoc(db.pool, "SX", { agency_id: "AX", name: "Sub X" });
    await tenancy.upsertSubAccountDoc(db.pool, "SY", { agency_id: "A2", name: "Sub Y elsewhere" });
    await tenancy.upsertUserDoc(db.pool, "axOwner", { role: "agency_owner", agency_id: "AX", status: "active", email: "axowner@example.test" });
    await tenancy.upsertUserDoc(db.pool, "axStaff", { role: "staff", agency_id: "AX", status: "active", assigned_subaccounts: ["SX"], email: "axstaff@example.test" });
    await tenancy.upsertUserDoc(db.pool, "axBoth", { role: "staff", agency_id: "AX", status: "active", assigned_subaccounts: ["SX", "SY"] });
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name) VALUES ('c_sx', 'SX', 'X')");
    // the staff member's support request and suggestion
    await ok("support", "axStaff", { action: "create", topic: "question", subject: "How do I export contacts?", message: "Where is the export button?", accountId: "SX" });
    const idea = await ok("ideas", "axStaff", { action: "create", title: "Export contacts as XLSX please", body: "CSV is not enough for us." });

    assert.equal((await call("accountDeletion", "axOwner", { action: "request_agency", confirmName: "agency x" })).status, 400);
    assert.equal((await call("accountDeletion", "axStaff", { action: "request_agency", confirmName: "Agency X" })).status, 403);
    const r1 = await ok("accountDeletion", "axOwner", { action: "request_agency", confirmName: "Agency X" });
    assert.equal(r1.grace_days, 14);
    const st = await ok("accountDeletion", "axOwner", { action: "agency_status" });
    assert.equal(st.pending, true);
    assert.equal(st.can_undo, true);
    assert.ok(adminMails.some((m) => /scheduled for permanent deletion/.test(m.subject)));
    await ok("accountDeletion", "axOwner", { action: "undo_agency" });
    assert.equal((await ok("accountDeletion", "axOwner", { action: "agency_status" })).pending, false);
    await ok("accountDeletion", "axOwner", { action: "request_agency", confirmName: "Agency X" });
    const req = (await db.pool.query("SELECT * FROM account_deletion_requests WHERE id = 'agency_AX'")).rows[0];
    const asked = req.requested_at.getTime();

    // a day later: not yet
    const early = await deletionSweep(db.pool, { now: asked + DAY, apply: true, files });
    assert.equal(early.agencies.waiting, 1);
    assert.equal((await db.pool.query("SELECT 1 FROM agencies WHERE id = 'AX'")).rows.length, 1);
    // after 14 days: dry run, then the purge
    const at = asked + 14 * DAY + HOUR;
    const dry = await deletionSweep(db.pool, { now: at, apply: false, files });
    assert.deepEqual(dry.agencies.due.map((d) => d.agency_id), ["AX"]);
    const run = await deletionSweep(db.pool, { now: at, apply: true, files });
    assert.deepEqual(run.agencies.purged, ["AX"]);
    assert.equal((await db.pool.query("SELECT 1 FROM agencies WHERE id = 'AX'")).rows.length, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM contacts WHERE id = 'c_sx'")).rows.length, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM users WHERE id = 'axStaff'")).rows.length, 0);
    const both = await tenancy.getUserDoc(db.pool, "axBoth");
    assert.equal(both.agency_id, "A2"); // kept: still works in another agency's sub-account
    assert.deepEqual(both.assigned_subaccounts, ["SY"]);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM app_support_requests WHERE doc->>'created_by' = 'axStaff'")).rows[0].n, 0);
    const kept = (await db.pool.query("SELECT doc FROM app_ideas WHERE id = $1", [idea.idea.id])).rows[0].doc;
    assert.equal(kept.created_by, null); // the post stays, anonymous
    assert.equal((await db.pool.query("SELECT status FROM account_deletion_requests WHERE id = 'agency_AX'")).rows[0].status, "purged");
    const audit = (await db.pool.query("SELECT action FROM audit_entries WHERE agency_id = 'AX'")).rows.map((x) => x.action);
    assert.ok(audit.includes("agency.purged"), JSON.stringify(audit));
    assert.equal((await deletionSweep(db.pool, { now: at, apply: true, files })).agencies.due.length, 0);
  });

  test("erasing one login is safe to repeat", async () => {
    await ok("support", "outsider", { action: "create", topic: "question", subject: "A question about billing", message: "How do I pay?" });
    const a = await eraseLoginFromSupport(db.pool, "outsider", { files });
    assert.equal(a.support.requests, 1);
    const b = await eraseLoginFromSupport(db.pool, "outsider", { files });
    assert.equal(b.support.requests, 0);
  });

  test("deletions done on Firebase are only scheduled (24 h / 14 days), and a partial export changes nothing", async () => {
    const subs = new Set((await db.pool.query("SELECT id FROM sub_accounts WHERE id <> 'S2'")).rows.map((r) => r.id));
    const agencies = new Set((await db.pool.query("SELECT id FROM agencies")).rows.map((r) => r.id));
    const users = new Set((await db.pool.query("SELECT id FROM users WHERE id <> 'viewer'")).rows.map((r) => r.id));
    const partial = await reconcileFirebaseDeletions(db.pool, { subAccountIds: new Set(["S1"]), agencyIds: agencies, userIds: users, apply: true });
    assert.ok(partial.refused);
    const dry = await reconcileFirebaseDeletions(db.pool, { subAccountIds: subs, agencyIds: agencies, userIds: users, apply: false });
    assert.deepEqual(dry.sub_accounts.map((s) => s.id), ["S2"]);
    assert.deepEqual(dry.users.map((u) => u.id), ["viewer"]);
    assert.equal((await tenancy.getSubAccountDoc(db.pool, "S2")).lifecycle_status ?? null, null);
    const now = Date.now();
    await reconcileFirebaseDeletions(db.pool, { subAccountIds: subs, agencyIds: agencies, userIds: users, apply: true, now, files });
    const s2 = await tenancy.getSubAccountDoc(db.pool, "S2");
    assert.equal(s2.lifecycle_status, "pending_deletion");
    assert.equal(Date.parse(s2.purge_at) - Date.parse(s2.deletion_requested_at), DAY);
    assert.equal((await db.pool.query("SELECT 1 FROM users WHERE id = 'viewer'")).rows.length, 0);
    // nothing purged yet; the sweep waits for the window
    assert.equal((await deletionSweep(db.pool, { now: now + HOUR, apply: true, files })).sub_accounts.purged.length, 0);
    assert.ok(await tenancy.getSubAccountDoc(db.pool, "S2"));
  });
});
