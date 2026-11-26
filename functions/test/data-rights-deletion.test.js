// Customer-requested deletion: workspace and agency (scheduled, undoable, purged by the existing lifecycle job) and
// one staff login. Run with: cd functions && node --test test/data-rights-deletion.test.js
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

process.env.GCLOUD_PROJECT = "demo-data-rights";
delete process.env.FUNCTION_TARGET;
delete process.env.K_SERVICE;

const { makeDb, makeBucket, pauseAfterRead, DOC_ID, FieldValue } = require("./helpers/memoryDb");

// The callables at the bottom of this file run against this database: lib/admin is replaced before anything loads it.
const cdb = makeDb({});
const cauth = makeAuth({ u_staff: {} });
const sent = [];
const stub = (abs, exports) => { require.cache[abs] = { id: abs, filename: abs, loaded: true, exports }; };
stub(require.resolve(path.join(__dirname, "../src/lib/admin")), { db: cdb, admin: { auth: () => cauth, storage: () => ({ bucket: () => makeBucket() }) } });
stub(require.resolve("firebase-admin/firestore"), { FieldValue, FieldPath: { documentId: () => DOC_ID } });
stub(require.resolve(path.join(__dirname, "../src/email")), { sendEmailInternal: async (m) => { sent.push(m); } });

const core = require("../src/billing/core");
const { createLifecycle, TENANT_COLLECTIONS } = require("../src/billing/lifecycle");
const { createDeletionService } = require("../src/dataRights/deletion");
const { createNotifier } = require("../src/lib/notify");
const { writeAudit } = require("../src/lib/audit");

const T0 = Date.UTC(2026, 10, 19, 10, 0, 0);
const HOUR = 3600000;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();

function seedData() {
  return {
    "Agency/A": { name: "Bright Agency" },
    "Agency/B": { name: "Other Agency" },
    "SubAccount/s1": { name: "Acme Dental", agency_id: "A" },
    "SubAccount/s2": { name: "Second Client", agency_id: "A", owner_uid: "u_s2owner" },
    "SubAccount/b1": { name: "B Client", agency_id: "B" },
    "Users/u_owner": { email: "owner@a.test", display_name: "Olive Owner", role: "agency_owner", status: "active", agency_id: "A" },
    "Users/u_owner2": { email: "owner2@a.test", role: "agency_owner", status: "active", agency_id: "A" },
    "Users/u_admin": { email: "admin@acme.test", display_name: "Ada Admin", role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "sub_account_admin" } } },
    "Users/u_staff": { email: "staff@acme.test", display_name: "Sam Staff", role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["s1"] },
    "Users/u_multi": { email: "multi@a.test", role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["s1", "s2"] },
    "Users/u_s2owner": { email: "s2owner@a.test", role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["s2"] },
    "Users/u_owner_b": { email: "owner@b.test", role: "agency_owner", status: "active", agency_id: "B" },
    "Users/u_staff_b": { email: "staff@b.test", role: "staff", status: "active", agency_id: "B", assigned_subaccounts: ["b1"] },
    "Users/u_platform": { email: "root@platform.test", role: "platform_admin", status: "active" },
    // s1 data, old and newly covered collections
    "Contact/c1": { sub_account_id: "s1", first_name: "Carl", created_by: "u_staff", assigned_to: "u_staff" },
    "Deal/d1": { sub_account_id: "s1", owner_id: "u_staff", title: "Implants" },
    "Task/t1": { sub_account_id: "s1", assigned_to: "u_staff" },
    "Automation/w1": { sub_account_id: "s1", status: "active", owner_uid: "u_staff" },
    "Form/f1": { sub_account_id: "s1" },
    "FormSubmission/fs1": { sub_account_id: "s1" },
    "Member/m1": { sub_account_id: "s1" },
    "ChatSession/cs1": { sub_account_id: "s1" },
    "ChatSession/cs1/messages/m1": { sub_account_id: "s1", text: "hi" },
    "PaySettings/s1": { stripe: { access_token: "x" } },
    "BrandSettings/s1": { sub_account_id: "s1" },
    "TwilioCredentials/s1": { sub_account_id: "s1", auth_token: "x" },
    "AccountExport/e1": { sub_account_id: "s1", status: "ready" },
    "Notification/n1": { sub_account_id: "s1", user_id: "u_staff" },
    "AuditLog/old": { sub_account_id: "s1", agency_id: "A", action: "team.invite" },
    "QuickNote/q1": { sub_account_id: "s1", owner_uid: "u_staff", text: "private" },
    "OAuthConnections/u_staff_google": { uid: "u_staff", sub_account_id: "s1", refresh_token: "r" },
    "CalendarConnections/u_staff_google": { uid: "u_staff", sub_account_id: "s1" },
    "MediaConnection/u_staff_s1_drive": { uid: "u_staff", sub_account_id: "s1", provider: "drive", refresh_token_enc: "x" },
    "NotificationEmail/q1": { sub_account_id: "s1", user_id: "u_staff", state: "waiting" },
    "NotificationEmail/q2": { sub_account_id: "s1", user_id: "u_admin", state: "waiting" },
    "PushDevice/d_staff": { user_id: "u_staff", token: "t-staff" },
    "PushDevice/d_admin": { user_id: "u_admin", token: "t-admin" },
    // other tenants
    "Contact/c2": { sub_account_id: "s2", first_name: "Second" },
    // Payments module documents carry account_id, not sub_account_id
    "PayInvoice/inv1": { account_id: "s1", number: "INV-0001" },
    "PayTransaction/tx1": { account_id: "s1", amount_cents: 1200 },
    "PayCoupon/cp1": { account_id: "s1", code: "SAVE10" },
    "PayInvoice/inv2": { account_id: "s2", number: "INV-0002" },
    "PayTransaction/tx2": { account_id: "s2", amount_cents: 900 },
    "PaySettings/s2": { stripe: { access_token: "y" } },
    "ChatSession/cs2": { sub_account_id: "s2" },
    "ChatSession/cs2/messages/m1": { sub_account_id: "s2", text: "keep" },
    "Contact/cb": { sub_account_id: "b1", first_name: "B" },
    "OAuthConnections/u_admin_google": { uid: "u_admin", sub_account_id: "s1" },
  };
}

function makeAuth(users = {}) {
  const store = new Map(Object.entries(users));
  const log = [];
  return {
    store, log,
    getUser: async (uid) => {
      if (!store.has(uid)) throw Object.assign(new Error("no user"), { code: "auth/user-not-found" });
      return { uid, customClaims: store.get(uid).customClaims || {} };
    },
    deleteUser: async (uid) => { log.push(["delete", uid]); store.delete(uid); },
    revokeRefreshTokens: async (uid) => { log.push(["revoke", uid]); },
  };
}

function setup() {
  const db = makeDb(seedData());
  const clock = { t: T0 };
  const purged = [];
  const authUsers = makeAuth({ u_staff: {}, u_admin: {}, u_multi: {}, u_owner: {}, u_owner2: {}, u_member: { customClaims: { member_of: ["x9"], portal_login: true } } });
  const lifecycle = createLifecycle({
    db, clock: () => clock.t, purgeRecordingMedia: null, purgeFiles: async (prefix) => { purged.push(prefix); },
    deleteAuthUser: (uid) => authUsers.deleteUser(uid),
  });
  const emails = [];
  const svc = createDeletionService({
    db, lifecycle, clock: () => clock.t, notifier: createNotifier(db), auth: authUsers,
    writeAudit: (entry) => writeAudit(entry, { db, now: clock.t }),
    sendEmail: async (m) => { emails.push(m); },
  });
  const sub = (id) => ({ id, ...db.store.get(`SubAccount/${id}`) });
  const caller = (uid) => ({ uid, profile: db.store.get(`Users/${uid}`), token: { email: db.store.get(`Users/${uid}`).email } });
  const audits = () => db.ids("AuditLog").filter((id) => id !== "old").map((id) => db.store.get(`AuditLog/${id}`));
  const bell = (uid) => db.ids("Notification").map((id) => db.store.get(`Notification/${id}`)).filter((n) => n.user_id === uid && n.type === "account_deletion");
  return { db, clock, lifecycle, svc, sub, caller, audits, bell, emails, purged, authUsers };
}

// ---------------------------------------------------------------- workspace ----
test("workspace: the typed name must match, and nothing is scheduled when it does not", async () => {
  const { svc, sub, caller, db, audits } = setup();
  for (const typed of ["", "acme dental", "Acme", "Acme Dental 2", undefined]) {
    await assert.rejects(svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin"), confirmName: typed }), (e) => e.code === "invalid-argument");
  }
  assert.strictEqual(db.store.get("SubAccount/s1").lifecycle_status, undefined);
  assert.strictEqual(audits().length, 0);
});

test("workspace: an admin of the workspace gets 7 days to undo; the agency is told; nothing is deleted yet", async () => {
  const { svc, sub, caller, db, audits, bell, emails } = setup();
  const res = await svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin"), confirmName: " Acme Dental " });
  assert.strictEqual(res.purge_at, iso(T0 + 7 * DAY));
  assert.strictEqual(res.grace_hours, core.SELF_DELETION_GRACE_DAYS * 24);
  const s = db.store.get("SubAccount/s1");
  assert.strictEqual(s.lifecycle_status, "pending_deletion");
  assert.strictEqual(s.deletion_requested_by, "u_admin");
  assert.strictEqual(s.purge_at, iso(T0 + 7 * DAY));
  assert.ok(db.store.has("Contact/c1") && db.store.has("TwilioCredentials/s1"), "data is still there");
  assert.strictEqual(db.store.get("Automation/w1").status, "draft", "published workflows stop");
  const [entry] = audits();
  assert.strictEqual(entry.action, "subaccount.deletion_requested");
  assert.strictEqual(entry.actor_uid, "u_admin");
  assert.strictEqual(entry.sub_account_id, "s1");
  assert.match(entry.summary, /can be undone for 7 days/);
  assert.strictEqual(entry.metadata.purge_at, iso(T0 + 7 * DAY));
  for (const owner of ["u_owner", "u_owner2"]) {
    const [n] = bell(owner);
    assert.match(n.title, /"Acme Dental" is scheduled for deletion/);
    assert.match(n.body, /admin@acme\.test asked to delete it.*2026-11-26/);
    assert.strictEqual(n.link, "/sub-accounts");
  }
  const asked = caller("u_admin").token?.email || caller("u_admin").profile?.email;
  assert.deepStrictEqual(emails.map((m) => m.to).sort(), [asked, "owner2@a.test", "owner@a.test"].filter(Boolean).sort(), "the owners, and whoever asked");
  assert.match(emails[0].text, /choose Undo before then \(7 days from the request\)/);
  assert.ok(emails.every((m) => m.html.includes("<!doctype html>") && m.text.includes("/sub-accounts")));
  assert.strictEqual(bell("u_owner_b").length, 0, "another agency hears nothing");
  // asking again changes nothing
  const again = await svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_owner"), confirmName: "wrong" });
  assert.strictEqual(again.already, true);
  assert.strictEqual(db.store.get("SubAccount/s1").purge_at, iso(T0 + 7 * DAY));
  assert.strictEqual(audits().length, 1);
});

test("workspace: the agency owner keeps the 24-hour window, and is not notified about their own action", async () => {
  const { svc, sub, caller, bell } = setup();
  const res = await svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_owner"), agencyWide: true, requireName: false });
  assert.strictEqual(res.purge_at, iso(T0 + 24 * HOUR));
  assert.strictEqual(bell("u_owner").length, 0);
  assert.strictEqual(bell("u_owner2").length, 1);
});

test("workspace: a recording on legal hold blocks the request until the hold is released", async () => {
  const { svc, sub, caller, db } = setup();
  db.store.set("CallRecording/RE1", { sub_account_id: "s1", legal_hold: true });
  db.store.set("CallRecording/RE2", { sub_account_id: "s1", legal_hold: false });
  db.store.set("CallRecording/RE3", { sub_account_id: "s2", legal_hold: true });
  await assert.rejects(
    svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin"), confirmName: "Acme Dental" }),
    (e) => e.code === "failed-precondition" && /1 call recording in this workspace is on legal hold/.test(e.message)
  );
  await assert.rejects(svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_owner"), agencyWide: true, requireName: false }), /legal hold/);
  assert.strictEqual(db.store.get("SubAccount/s1").lifecycle_status, undefined);
  assert.strictEqual((await svc.workspaceStatus(sub("s1"))).legal_holds, 1);
  db.store.set("CallRecording/RE1", { sub_account_id: "s1", legal_hold: false });
  assert.strictEqual((await svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin"), confirmName: "Acme Dental" })).ok, true);
});

test("workspace: undo restores it inside the window, is audited, and is refused once the window has passed", async () => {
  const { svc, sub, caller, db, clock, audits, bell } = setup();
  await svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin"), confirmName: "Acme Dental" });
  const st = await svc.workspaceStatus(sub("s1"));
  assert.deepStrictEqual([st.pending, st.can_undo, st.requested_by, st.purge_at], [true, true, "Ada Admin", iso(T0 + 7 * DAY)]);
  clock.t += 3 * DAY;
  await svc.undoWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_owner") });
  const s = db.store.get("SubAccount/s1");
  assert.strictEqual(s.lifecycle_status, "active");
  assert.strictEqual(s.purge_at, null);
  assert.deepStrictEqual(audits().map((a) => a.action), ["subaccount.deletion_requested", "subaccount.deletion_undone"]);
  assert.strictEqual(bell("u_owner2").length, 2);
  assert.ok(db.store.has("Contact/c1"));
  await assert.rejects(svc.undoWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_owner") }), /not scheduled for deletion/);
  await svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin"), confirmName: "Acme Dental" });
  clock.t += 7 * DAY;
  await assert.rejects(svc.undoWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin") }), (e) => e.code === "failed-precondition" && /undo window has passed/.test(e.message));
});

test("workspace: the daily job deletes nothing before the date, and everything of that workspace (only) after it", async () => {
  const { svc, sub, caller, db, clock, lifecycle, purged } = setup();
  await svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin"), confirmName: "Acme Dental" });
  clock.t = T0 + 7 * DAY - 1000;
  assert.strictEqual((await lifecycle.tick()).sub_accounts_purged, 0);
  assert.ok(db.store.has("SubAccount/s1") && db.store.has("Contact/c1"));
  clock.t = T0 + 7 * DAY + 1000;
  assert.strictEqual((await lifecycle.tick()).sub_accounts_purged, 1);
  const left = [...db.store.entries()].filter(([k, v]) => (v.sub_account_id === "s1" || v.account_id === "s1" || k.endsWith("/s1")) && !k.startsWith("AuditLog/") && !k.startsWith("BillingEvent/"));
  // OAuthConnections of u_admin carries sub_account_id s1 and is in the purge list: gone too.
  assert.deepStrictEqual(left.map(([k]) => k), [], "nothing of the workspace is left");
  assert.ok(!db.store.has("ChatSession/cs1/messages/m1"), "subcollections go with their parent");
  assert.ok(!db.store.has("PaySettings/s1"), "the payment connection is deleted by id");
  assert.deepStrictEqual(purged, ["accounts/s1/", "exports/s1/", "support/s1/"], "uploaded files, export zips and support screenshots are deleted");
  assert.ok(db.store.has("AuditLog/old"), "the audit trail is kept");
  for (const k of ["SubAccount/s2", "Contact/c2", "PaySettings/s2", "PayInvoice/inv2", "PayTransaction/tx2", "ChatSession/cs2", "ChatSession/cs2/messages/m1", "Contact/cb", "SubAccount/b1"]) {
    assert.ok(db.store.has(k), `${k} belongs to someone else and is untouched`);
  }
  assert.deepStrictEqual(db.store.get("Users/u_admin").assigned_subaccounts, [], "people keep their login, minus this workspace");
  assert.deepStrictEqual(db.store.get("Users/u_multi").assigned_subaccounts, ["s2"]);
});

test("workspace: the agency's deletion can be undone only by the agency; the workspace's own, by its admins too", async () => {
  const { svc, sub, caller, db, audits } = setup();
  await svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_owner"), agencyWide: true, requireName: false });
  assert.strictEqual(db.store.get("SubAccount/s1").deletion_scope, "agency");
  const forAdmin = await svc.workspaceStatus(sub("s1"));
  assert.deepStrictEqual([forAdmin.requested_from, forAdmin.can_undo, forAdmin.undo_locked], ["agency", false, true]);
  const forOwner = await svc.workspaceStatus(sub("s1"), { agencyWide: true });
  assert.deepStrictEqual([forOwner.can_undo, forOwner.undo_locked], [true, false]);
  await assert.rejects(svc.undoWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin") }), (e) => e.code === "permission-denied" && /only the agency owner can undo it/.test(e.message));
  assert.strictEqual(db.store.get("SubAccount/s1").lifecycle_status, "pending_deletion");
  assert.deepStrictEqual(audits().map((a) => a.action), ["subaccount.deletion_requested"], "a refused undo changes and logs nothing");
  await svc.undoWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_owner2"), agencyWide: true });
  assert.strictEqual(db.store.get("SubAccount/s1").lifecycle_status, "active");
  assert.strictEqual(db.store.get("SubAccount/s1").deletion_scope, null);

  // what the workspace asked for itself, its admins can take back
  await svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin"), confirmName: "Acme Dental" });
  assert.strictEqual(db.store.get("SubAccount/s1").deletion_scope, "workspace");
  const own = await svc.workspaceStatus(sub("s1"));
  assert.deepStrictEqual([own.requested_from, own.can_undo, own.undo_locked], ["workspace", true, false]);
  await svc.undoWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin") });
  assert.strictEqual(db.store.get("SubAccount/s1").lifecycle_status, "active");
});

test("workspace: a deletion scheduled before scopes were recorded counts as the agency's", async () => {
  const { svc, sub, caller, db } = setup();
  db.store.set("SubAccount/s1", {
    ...db.store.get("SubAccount/s1"), lifecycle_status: "pending_deletion", previous_lifecycle_status: "active",
    deletion_requested_at: iso(T0), deletion_requested_by: "u_owner", purge_at: iso(T0 + 24 * HOUR),
  });
  const st = await svc.workspaceStatus(sub("s1"));
  assert.deepStrictEqual([st.requested_from, st.can_undo, st.undo_locked], ["agency", false, true]);
  await assert.rejects(svc.undoWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin") }), (e) => e.code === "permission-denied");
  await svc.undoWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_owner"), agencyWide: true });
  assert.strictEqual(db.store.get("SubAccount/s1").lifecycle_status, "active");
});

test("workspace: one without a name is confirmed with its id, never with nothing", async () => {
  const { svc, caller, db } = setup();
  for (const name of ["", "   ", undefined]) {
    db.store.set("SubAccount/s1", { ...db.store.get("SubAccount/s1"), name });
    const s = { id: "s1", ...db.store.get("SubAccount/s1") };
    assert.strictEqual((await svc.workspaceStatus(s)).confirm_name, "s1");
    for (const typed of ["", "   ", undefined, null]) {
      await assert.rejects(svc.requestWorkspaceDeletion({ sub: s, caller: caller("u_admin"), confirmName: typed }), (e) => e.code === "invalid-argument");
    }
  }
  assert.strictEqual(db.store.get("SubAccount/s1").lifecycle_status, undefined);
  const s = { id: "s1", ...db.store.get("SubAccount/s1") };
  assert.strictEqual((await svc.requestWorkspaceDeletion({ sub: s, caller: caller("u_admin"), confirmName: " s1 " })).ok, true);
  db.store.set("SubAccount/s2", { ...db.store.get("SubAccount/s2"), name: "  Second Client  " });
  assert.strictEqual((await svc.workspaceStatus({ id: "s2", ...db.store.get("SubAccount/s2") })).confirm_name, "Second Client");
});

test("workspace: a legal hold placed after the request still survives the purge (the recording is kept)", async () => {
  const { svc, sub, caller, db, clock, lifecycle } = setup();
  await svc.requestWorkspaceDeletion({ sub: sub("s1"), caller: caller("u_admin"), confirmName: "Acme Dental" });
  db.store.set("CallRecording/RE1", { sub_account_id: "s1", legal_hold: true });
  db.store.set("CallRecording/RE2", { sub_account_id: "s1" });
  clock.t = T0 + 8 * DAY;
  await lifecycle.tick();
  assert.ok(db.store.has("CallRecording/RE1"));
  assert.ok(!db.store.has("CallRecording/RE2"));
});

test("lifecycle: the undo window can never be shorter than 24 hours", async () => {
  const { lifecycle, db } = setup();
  for (const bad of [0, 1, 23, -5, NaN, "soon"]) {
    await assert.rejects(lifecycle.scheduleSubAccountDeletion("s1", { by: "x", graceHours: bad }), /cannot be shorter than 24 hours/);
  }
  assert.strictEqual(db.store.get("SubAccount/s1").lifecycle_status, undefined);
  const r = await lifecycle.scheduleSubAccountDeletion("s1", { by: "x" });
  assert.strictEqual(r.purge_at, iso(T0 + 24 * HOUR), "default stays 24 hours");
});

test("lifecycle: the purge list covers the collections that used to be left behind", () => {
  for (const c of ["Form", "FormSubmission", "Member", "MemberAccess", "LessonProgress", "ChatSession", "PaySettings", "SitePage", "EmailReplyRoute", "AccountExport", "ScheduledMessage", "DocumentEvent"]) {
    assert.ok(TENANT_COLLECTIONS.includes(c), c);
  }
});

test("lifecycle: files that cannot be deleted do not stop the purge, and are reported", async () => {
  const db = makeDb({ "SubAccount/s1": { name: "X", agency_id: "A", lifecycle_status: "pending_deletion", purge_at: iso(T0 - 1) }, "Contact/c1": { sub_account_id: "s1" } });
  const lc = createLifecycle({ db, clock: () => T0, purgeRecordingMedia: null, purgeFiles: async (p) => { if (p.startsWith("accounts/")) throw new Error("storage down"); } });
  const out = await lc.tick();
  assert.strictEqual(out.sub_accounts_purged, 1);
  assert.ok(!db.store.has("SubAccount/s1") && !db.store.has("Contact/c1"));
  const events = db.ids("BillingEvent").map((id) => db.store.get(`BillingEvent/${id}`));
  const failed = events.find((e) => e.type === "sub_account.files_not_deleted");
  assert.deepStrictEqual(failed.data, { sub_account: "s1", prefixes: ["accounts/s1/"] });
  assert.deepStrictEqual(events.find((e) => e.type === "sub_account.purged").data.files, { prefixes: 2, failed: 1 });
});

// ------------------------------------------------------------------- agency ----
test("agency: the name must match and no recording may be on legal hold", async () => {
  const { svc, caller, db } = setup();
  await assert.rejects(svc.requestAgencyDeletion({ agencyId: "A", caller: caller("u_owner"), confirmName: "bright agency" }), (e) => e.code === "invalid-argument");
  db.store.set("CallRecording/RE1", { sub_account_id: "s2", legal_hold: true });
  await assert.rejects(svc.requestAgencyDeletion({ agencyId: "A", caller: caller("u_owner"), confirmName: "Bright Agency" }), (e) => e.code === "failed-precondition" && /"Second Client" is on legal hold/.test(e.message));
  assert.strictEqual(db.ids("AccountDeletionRequest").length, 0);
  const st = await svc.agencyStatus("A");
  assert.deepStrictEqual([st.pending, st.legal_holds, st.legal_hold_sub_accounts, st.grace_days, st.sub_accounts.length], [false, 1, ["Second Client"], 14, 2]);
  await assert.rejects(svc.agencyStatus("nope"), (e) => e.code === "not-found");
});

test("agency: a request waits 14 days, every owner is told, and it can be undone", async () => {
  const { svc, caller, db, clock, audits, bell, emails, lifecycle } = setup();
  const res = await svc.requestAgencyDeletion({ agencyId: "A", caller: caller("u_owner"), confirmName: "Bright Agency" });
  assert.strictEqual(res.purge_at, iso(T0 + 14 * DAY));
  assert.deepStrictEqual(db.store.get("AccountDeletionRequest/agency_A"), {
    scope: "agency", agency_id: "A", agency_name: "Bright Agency", status: "pending", requested_at: iso(T0), requested_by: "u_owner",
    requested_by_email: "owner@a.test", purge_at: iso(T0 + 14 * DAY),
  });
  assert.strictEqual(audits()[0].action, "agency.deletion_requested");
  assert.strictEqual(bell("u_owner").length, 1, "the owner who asked sees it too");
  assert.strictEqual(bell("u_owner2").length, 1);
  assert.deepStrictEqual(emails.map((m) => m.to).sort(), ["owner2@a.test", "owner@a.test"]);
  assert.match(emails[0].text, /Nothing changes until .*every team login are deleted for good/s);
  assert.strictEqual((await svc.requestAgencyDeletion({ agencyId: "A", caller: caller("u_owner2"), confirmName: "Bright Agency" })).already, true);
  assert.ok(await svc.agencyPendingDeletion("A"));
  assert.strictEqual(await svc.agencyPendingDeletion("B"), null);

  clock.t = T0 + 13 * DAY;
  assert.strictEqual((await lifecycle.tick()).agencies_purged, 0, "not before the date");
  assert.ok(db.store.has("Agency/A") && db.store.has("Contact/c1"));
  await svc.undoAgencyDeletion({ agencyId: "A", caller: caller("u_owner2") });
  assert.strictEqual(db.store.get("AccountDeletionRequest/agency_A").status, "cancelled");
  assert.deepStrictEqual(audits().map((a) => a.action), ["agency.deletion_requested", "agency.deletion_undone"]);
  clock.t = T0 + 30 * DAY;
  assert.strictEqual((await lifecycle.tick()).agencies_purged, 0, "an undone request is never acted on");
  assert.ok(db.store.has("Agency/A") && db.store.has("Users/u_owner") && db.store.has("Contact/c1"));
  await assert.rejects(svc.undoAgencyDeletion({ agencyId: "A", caller: caller("u_owner") }), /not scheduled for deletion/);
});

test("agency: after the date the existing purge deletes the agency, its workspaces and logins, and nobody else's", async () => {
  const { svc, caller, db, clock, lifecycle, purged, authUsers } = setup();
  await svc.requestAgencyDeletion({ agencyId: "A", caller: caller("u_owner"), confirmName: "Bright Agency" });
  clock.t = T0 + 14 * DAY + 1000;
  await assert.rejects(svc.undoAgencyDeletion({ agencyId: "A", caller: caller("u_owner") }), /undo window has passed/);
  const out = await lifecycle.tick();
  assert.strictEqual(out.agencies_purged, 1);
  for (const k of ["Agency/A", "SubAccount/s1", "SubAccount/s2", "Contact/c1", "Contact/c2", "Users/u_owner", "Users/u_admin", "Users/u_staff", "PaySettings/s2"]) {
    assert.ok(!db.store.has(k), `${k} is gone`);
  }
  for (const k of ["Agency/B", "SubAccount/b1", "Contact/cb", "Users/u_owner_b", "Users/u_staff_b", "Users/u_platform"]) assert.ok(db.store.has(k), `${k} is untouched`);
  assert.deepStrictEqual(purged.sort(), ["accounts/s1/", "accounts/s2/", "exports/s1/", "exports/s2/", "support/s1/", "support/s2/"]);
  assert.ok(authUsers.log.some(([op, uid]) => op === "delete" && uid === "u_owner"));
  const req = db.store.get("AccountDeletionRequest/agency_A");
  assert.strictEqual(req.status, "purged");
  assert.ok(req.purged_at);
  assert.strictEqual((await lifecycle.tick()).agencies_purged, 0, "done once");
});

test("agency: a forged or malformed request document is ignored by the daily job", async () => {
  const { db, clock, lifecycle } = setup();
  db.store.set("AccountDeletionRequest/agency_A", { scope: "agency", agency_id: "B", status: "pending", purge_at: iso(T0 - DAY) }); // id and agency disagree
  db.store.set("AccountDeletionRequest/x", { scope: "agency", agency_id: "B", status: "pending", purge_at: iso(T0 - DAY) });
  db.store.set("AccountDeletionRequest/agency_B", { scope: "agency", agency_id: "B", status: "pending", purge_at: "not a date" });
  clock.t = T0 + DAY;
  assert.strictEqual((await lifecycle.tick()).agencies_purged, 0);
  assert.ok(db.store.has("Agency/A") && db.store.has("Agency/B"));
});

test("agency: the purge also deletes the agency's own settings and secrets (agency_default:<id>), and nobody else's", async () => {
  const { svc, caller, db, clock, lifecycle } = setup();
  const seedDefaults = (agency) => {
    const key = `agency_default:${agency}`;
    db.store.set(`TwilioCredentials/tw_${agency}`, { sub_account_id: key, agency_id: agency, account_sid: `AC_${agency}`, auth_token: `tok_${agency}`, api_secret: `sec_${agency}` });
    db.store.set(`EmailSettings/em_${agency}`, { sub_account_id: key, provider: "sendgrid", api_key: `SG.key_${agency}` }); // no agency_id field
    db.store.set(`PayInvoice/pi_${agency}`, { account_id: key, number: "INV-0001" });
    db.store.set(`PayTransaction/pt_${agency}`, { account_id: key, amount_cents: 500 });
    db.store.set(`PaySettings/${key}`, { stripe: { access_token: `stripe_${agency}` } }); // found by its id
    db.store.set(`CustomValue/cv_${agency}`, { sub_account_id: key, name: "Agency phone", value: "+1555" });
    db.store.set(`EmailTemplate/et_${agency}`, { sub_account_id: key, name: "Welcome" });
    db.store.set(`AutomationSecret/as_${agency}`, { sub_account_id: key, secret: "whsec" });
    db.store.set(`AuditLog/al_${agency}`, { sub_account_id: key, agency_id: agency, action: "settings.email_updated" });
  };
  seedDefaults("A");
  seedDefaults("B");
  // the platform-level default (no agency) is never an agency's to delete
  db.store.set("TwilioCredentials/tw_platform", { sub_account_id: "agency_default", auth_token: "platform" });
  db.store.set("EmailSettings/em_platform", { sub_account_id: "agency_default", api_key: "SG.platform" });
  await svc.requestAgencyDeletion({ agencyId: "A", caller: caller("u_owner"), confirmName: "Bright Agency" });
  clock.t = T0 + 15 * DAY;
  assert.strictEqual((await lifecycle.tick()).agencies_purged, 1);
  const leftOfA = [...db.store.entries()].filter(([k, v]) => !k.startsWith("AuditLog/") && !k.startsWith("BillingEvent/")
    && (v.sub_account_id === "agency_default:A" || v.account_id === "agency_default:A" || k.endsWith("/agency_default:A")));
  assert.deepStrictEqual(leftOfA.map(([k]) => k), [], "nothing stored under agency A's key is left");
  assert.ok(db.store.has("AuditLog/al_A"), "the audit trail is kept");
  for (const k of ["TwilioCredentials/tw_B", "EmailSettings/em_B", "PayInvoice/pi_B", "PayTransaction/pt_B", "PaySettings/agency_default:B", "CustomValue/cv_B",
    "EmailTemplate/et_B", "AutomationSecret/as_B", "TwilioCredentials/tw_platform", "EmailSettings/em_platform"]) {
    assert.ok(db.store.has(k), `${k} is untouched`);
  }
});

test("agency: the purge never deletes a platform admin, whichever spelling of the role", async () => {
  const { db, lifecycle, authUsers } = setup();
  db.store.set("Users/u_pa_legacy", { email: "legacy@platform.test", role: "platformAdmin", status: "active", agency_id: "A" });
  db.store.set("Users/u_pa_new", { email: "new@platform.test", role: "platform_admin", status: "active", agency_id: "A" });
  authUsers.store.set("u_pa_legacy", {});
  const out = await lifecycle.purgeAgency("A");
  assert.strictEqual(out.complete, true);
  assert.ok(db.store.has("Users/u_pa_legacy") && db.store.has("Users/u_pa_new"));
  assert.ok(authUsers.store.has("u_pa_legacy"), "their sign-in is kept too");
  assert.ok(!db.store.has("Users/u_owner") && !db.store.has("Users/u_staff"));
});

test("daily job: a large agency purge stops at the time budget and carries on the next day; reminders still go out", async () => {
  const { svc, caller, db, clock, authUsers } = setup();
  for (let i = 0; i < 40; i++) db.store.set(`Contact/bulk${String(i).padStart(3, "0")}`, { sub_account_id: "s1" });
  // agency C is in retention: its 60-days-left reminder is due today
  db.store.set("BillingAccount/agency_C", { scope: "agency", owner_id: "C", status: "canceled", terminated_at: T0 + 15 * DAY - 31 * DAY, deletion_reminders_sent: [] });
  await svc.requestAgencyDeletion({ agencyId: "A", caller: caller("u_owner"), confirmName: "Bright Agency" });
  clock.t = T0 + 15 * DAY;
  // every look at the clock "takes" 50 s of the run's 400 s
  let t = 0;
  const slow = createLifecycle({
    db, clock: () => clock.t, purgeRecordingMedia: null, purgeFiles: async () => {}, deleteAuthUser: (uid) => authUsers.deleteUser(uid), timer: () => (t += 50000),
  });
  const first = await slow.tick();
  assert.strictEqual(first.agencies_purged, 0);
  assert.strictEqual(first.agencies_purge_pending, 1);
  assert.strictEqual(first.reminders, 1, "the reminder went out although the purge did not finish");
  const req = db.store.get("AccountDeletionRequest/agency_A");
  assert.strictEqual(req.status, "pending", "picked up again tomorrow");
  assert.ok(req.purge_started_at, "and can no longer be undone");
  await assert.rejects(svc.undoAgencyDeletion({ agencyId: "A", caller: caller("u_owner") }), /undo window has passed/);
  assert.ok(db.store.has("Agency/A") && db.store.has("Users/u_owner"), "nothing agency-level is deleted before the workspaces are done");
  assert.ok(db.store.has("Agency/B") && db.store.has("SubAccount/b1") && db.store.has("Contact/cb"));

  clock.t += DAY;
  const second = await createLifecycle({ db, clock: () => clock.t, purgeRecordingMedia: null, purgeFiles: async () => {}, deleteAuthUser: (uid) => authUsers.deleteUser(uid) }).tick();
  assert.strictEqual(second.agencies_purged, 1);
  assert.strictEqual(db.store.get("AccountDeletionRequest/agency_A").status, "purged");
  for (const k of ["Agency/A", "SubAccount/s1", "SubAccount/s2", "Contact/c1", "Contact/bulk039", "Users/u_owner"]) assert.ok(!db.store.has(k), `${k} is gone`);
  for (const k of ["Agency/B", "SubAccount/b1", "Contact/cb", "Users/u_owner_b"]) assert.ok(db.store.has(k), `${k} is untouched`);
});

test("daily job: one agency purge that fails is logged and retried, and holds up neither the other agencies nor the reminders", async () => {
  const { svc, caller, db, clock, lifecycle } = setup();
  db.store.set("Agency/D", { name: "Doomed" });
  db.store.set("SubAccount/d1", { name: "D Client", agency_id: "D" });
  db.store.set("Contact/cd", { sub_account_id: "d1" });
  db.store.set("Users/u_owner_d", { email: "owner@d.test", role: "agency_owner", status: "active", agency_id: "D" });
  db.store.set("BillingAccount/agency_C", { scope: "agency", owner_id: "C", status: "canceled", terminated_at: T0 + 15 * DAY - 31 * DAY, deletion_reminders_sent: [] });
  await svc.requestAgencyDeletion({ agencyId: "A", caller: caller("u_owner"), confirmName: "Bright Agency" });
  await svc.requestAgencyDeletion({ agencyId: "D", caller: caller("u_owner_d"), confirmName: "Doomed" });
  // agency A's purge breaks half-way (its API keys cannot be read)
  const original = db.collection;
  db.collection = (name) => {
    const c = original(name);
    if (name !== "ApiKey") return c;
    return { ...c, where: (f, op, v) => { if (v === "A") throw new Error("backend unavailable"); return c.where(f, op, v); } };
  };
  clock.t = T0 + 15 * DAY;
  const out = await lifecycle.tick();
  assert.strictEqual(out.failed, 1);
  assert.strictEqual(out.agencies_purged, 1, "agency D was purged all the same");
  assert.strictEqual(out.reminders, 1);
  assert.ok(!db.store.has("Agency/D") && !db.store.has("Contact/cd"));
  assert.strictEqual(db.store.get("AccountDeletionRequest/agency_A").status, "pending");
  const failure = db.ids("BillingEvent").map((id) => db.store.get(`BillingEvent/${id}`)).find((e) => e.type === "agency.purge_failed");
  assert.strictEqual(failure.agency_id, "A");
  assert.match(failure.data.error, /backend unavailable/);
  // fixed by the next day: it finishes
  db.collection = original;
  clock.t += DAY;
  assert.strictEqual((await lifecycle.tick()).agencies_purged, 1);
  assert.ok(!db.store.has("Agency/A"));
  assert.strictEqual(db.store.get("AccountDeletionRequest/agency_A").status, "purged");
});

// -------------------------------------------------------------- staff login ----
const TENANT_PREFIXES = ["Contact/", "Deal/", "Task/", "Automation/", "QuickNote/", "Form/", "Member/", "ChatSession/", "SubAccount/"];

test("staff login: who may delete whom", async () => {
  const { svc, caller, db } = setup();
  const del = (by, uid, viaAccountId = null) => svc.deleteStaffLogin({ targetUid: uid, caller: caller(by), viaAccountId });
  // "not found, or not yours": the same code and words whether the uid exists, is a platform admin, or is someone else's
  const generic = (e) => e.code === "not-found" && e.message === "That person was not found, or you are not allowed to delete their login.";
  db.store.set("Users/u_platform2", { email: "root2@platform.test", role: "platformAdmin", status: "active", agency_id: "A" });
  const before = JSON.stringify([...db.store.entries()].filter(([k]) => k.startsWith("Users/")));
  await assert.rejects(del("u_owner", "u_owner"), /cannot delete your own login/);
  await assert.rejects(del("u_owner", "u_platform"), generic, "an agency owner is not told that a uid is a platform admin");
  await assert.rejects(del("u_owner", "u_platform2"), generic, "not even a (legacy-role) platform admin in their own agency");
  await assert.rejects(del("u_platform", "u_platform2"), (e) => e.code === "permission-denied" && /Platform admins cannot be deleted/.test(e.message), "a platform admin is told");
  await assert.rejects(del("u_owner", "u_staff_b"), generic, "another agency");
  await assert.rejects(del("u_owner_b", "u_staff"), generic);
  await assert.rejects(del("u_owner", "ghost"), generic, "a uid that does not exist reads the same");
  await assert.rejects(del("u_owner", "a/b"), generic);
  await assert.rejects(del("u_admin", "u_staff"), generic, "a workspace admin needs the workspace");
  await assert.rejects(del("u_admin", "u_owner", "s1"), generic, "an agency owner who is not in the workspace is not revealed");
  await assert.rejects(del("u_admin", "u_platform", "s1"), generic);
  await assert.rejects(del("u_admin", "u_s2owner", "s1"), generic, "not in this workspace");
  await assert.rejects(del("u_admin", "u_multi", "s1"), (e) => e.code === "failed-precondition" && /also works in other workspaces/.test(e.message));
  await assert.rejects(del("u_owner", "u_s2owner"), (e) => e.code === "failed-precondition" && /is the owner of "Second Client"/.test(e.message));
  // an agency owner who is in the workspace: refused, and only now is the reason given
  db.store.set("Users/u_owner3", { email: "owner3@a.test", role: "agency_owner", status: "active", agency_id: "A", assigned_subaccounts: ["s1"] });
  await assert.rejects(del("u_admin", "u_owner3", "s1"), (e) => e.code === "permission-denied" && /agency Team page/.test(e.message));
  db.store.delete("Users/u_owner3");
  // invited into s1 from agency B (scoped access only): theirs to delete, not s1's admin's
  db.store.set("Users/u_guest_b", { email: "guest@b.test", role: "staff", status: "active", agency_id: "B", assigned_subaccounts: [], subaccount_access: { s1: { role: "staff" } } });
  await assert.rejects(del("u_admin", "u_guest_b", "s1"), (e) => e.code === "permission-denied" && /another agency/.test(e.message));
  await assert.rejects(del("u_owner", "u_guest_b"), generic, "nor agency A's owner");
  assert.ok(db.store.has("Users/u_guest_b"));
  db.store.delete("Users/u_guest_b");
  db.store.set("Users/u_owner2", { ...db.store.get("Users/u_owner2"), status: "suspended" });
  await assert.rejects(del("u_owner2", "u_owner"), /last active owner/);
  db.store.set("Users/u_owner2", { ...db.store.get("Users/u_owner2"), status: "active" });
  assert.strictEqual(JSON.stringify([...db.store.entries()].filter(([k]) => k.startsWith("Users/"))), before, "nobody was deleted or changed");
});

test("staff login: the owner of workspaces in another agency is refused without naming those workspaces", async () => {
  const { svc, caller, db } = setup();
  db.store.set("SubAccount/b2", { name: "Secret B Client", agency_id: "B", owner_uid: "u_staff" });
  db.store.set("SubAccount/b3", { name: "Another B Client", agency_id: "B", owner_uid: "u_staff" });
  await assert.rejects(
    svc.deleteStaffLogin({ targetUid: "u_staff", caller: caller("u_owner") }),
    (e) => e.code === "failed-precondition" && /is the owner of 2 workspaces\. Ask the agency owner/.test(e.message) && !/B Client/.test(e.message)
  );
  db.store.set("SubAccount/s1", { ...db.store.get("SubAccount/s1"), owner_uid: "u_staff" });
  await assert.rejects(
    svc.deleteStaffLogin({ targetUid: "u_staff", caller: caller("u_admin"), viaAccountId: "s1" }),
    (e) => /is the owner of "Acme Dental" and 2 other workspaces\./.test(e.message) && !/B Client/.test(e.message)
  );
  await assert.rejects(
    svc.deleteStaffLogin({ targetUid: "u_staff", caller: caller("u_platform") }),
    (e) => /is the owner of "Secret B Client", "Another B Client" and "Acme Dental"\. Assign another owner there first/.test(e.message),
    "a platform admin sees every name"
  );
  assert.ok(db.store.has("Users/u_staff"));
  assert.strictEqual(db.store.get("Users/u_staff").status, "active");
});

test("staff login: two owners deleting each other at the same moment - one wins, the agency keeps an active owner", async () => {
  const { svc, caller, db } = setup();
  // Only these two owners are active in agency A.
  // A deletes B: stopped right after it has read the owners (both active), before it commits. (Its first read of
  // Users is B's profile, the second the owners query.)
  const pause = pauseAfterRead(db, "Users", { skip: 1 });
  const aDeletesB = svc.deleteStaffLogin({ targetUid: "u_owner2", caller: caller("u_owner") });
  await pause.reached;
  pause.restore();
  // Meanwhile B deletes A, start to finish.
  const bDeletesA = await svc.deleteStaffLogin({ targetUid: "u_owner", caller: caller("u_owner2") });
  assert.strictEqual(bDeletesA.ok, true);
  assert.ok(!db.store.has("Users/u_owner"));
  // A's transaction now commits: what it read has changed, so it runs again and sees B is the last active owner.
  pause.release();
  await assert.rejects(aDeletesB, (e) => e.code === "failed-precondition" && /last active owner/.test(e.message));
  assert.strictEqual(db.store.get("Users/u_owner2").status, "active");
  const activeOwners = db.ids("Users").map((id) => db.store.get(`Users/${id}`)).filter((u) => u.agency_id === "A" && u.role === "agency_owner" && u.status === "active");
  assert.strictEqual(activeOwners.length, 1);
});

test("staff login: started at the same time in any order, both deletions never succeed together", async () => {
  for (let round = 0; round < 2; round++) {
    const { svc, caller, db } = setup();
    const calls = round === 0
      ? [svc.deleteStaffLogin({ targetUid: "u_owner2", caller: caller("u_owner") }), svc.deleteStaffLogin({ targetUid: "u_owner", caller: caller("u_owner2") })]
      : [svc.deleteStaffLogin({ targetUid: "u_owner", caller: caller("u_owner2") }), svc.deleteStaffLogin({ targetUid: "u_owner2", caller: caller("u_owner") })];
    const results = await Promise.allSettled(calls);
    assert.strictEqual(results.filter((r) => r.status === "fulfilled").length, 1, `round ${round}: exactly one`);
    assert.match(results.find((r) => r.status === "rejected").reason.message, /last active owner/);
    assert.strictEqual(["u_owner", "u_owner2"].filter((u) => db.store.get(`Users/${u}`)?.status === "active").length, 1);
  }
});

test("staff login: the sign-in, profile and personal tokens go; every record they made stays as it was", async () => {
  const { svc, caller, db, audits, bell, authUsers, emails } = setup();
  const before = new Map([...db.store.entries()].filter(([k]) => TENANT_PREFIXES.some((p) => k.startsWith(p))).map(([k, v]) => [k, JSON.stringify(v)]));
  const mark = db.writes.length;
  const res = await svc.deleteStaffLogin({ targetUid: "u_staff", caller: caller("u_admin"), viaAccountId: "s1" });
  assert.deepStrictEqual(res, { ok: true, login: "deleted", mailbox_connections: 1, calendar_connections: 1, media_connections: 1, notifications: 1, notification_emails: 1, push_devices: 1 });
  assert.ok(db.store.has("NotificationEmail/q2") && !db.store.has("NotificationEmail/q1"));
  assert.ok(!db.store.has("MediaConnection/u_staff_s1_drive"), "their Google Drive / Canva connection for Media Storage goes too");
  assert.ok(!db.store.has("Users/u_staff"));
  assert.ok(!authUsers.store.has("u_staff"));
  assert.ok(!db.store.has("OAuthConnections/u_staff_google") && !db.store.has("CalendarConnections/u_staff_google"));
  assert.ok(db.store.has("OAuthConnections/u_admin_google"), "other people keep their connections");
  assert.ok(!db.store.has("PushDevice/d_staff") && db.store.has("PushDevice/d_admin"), "their push devices go, other people's stay");
  const after = new Map([...db.store.entries()].filter(([k]) => TENANT_PREFIXES.some((p) => k.startsWith(p))).map(([k, v]) => [k, JSON.stringify(v)]));
  assert.deepStrictEqual(after, before, "no workspace record was changed or removed");
  const touched = db.writes.slice(mark).map((w) => w.path.split("/")[0]);
  assert.deepStrictEqual([...new Set(touched)].sort(), ["AuditLog", "CalendarConnections", "MediaConnection", "Notification", "NotificationEmail", "OAuthConnections", "PushDevice", "Users"]);
  assert.strictEqual(db.store.get("Contact/c1").assigned_to, "u_staff", "the record still names them");
  const [entry] = audits();
  assert.strictEqual(entry.action, "team.login_deleted");
  assert.strictEqual(entry.target_id, "u_staff");
  assert.match(entry.summary, /Deleted the login of Sam Staff \(staff@acme\.test\)\. Their records were kept\./);
  assert.deepStrictEqual([entry.metadata.name, entry.metadata.email, entry.metadata.login], ["Sam Staff", "staff@acme.test", "deleted"]);
  assert.strictEqual(bell("u_owner").length, 1);
  assert.deepStrictEqual(emails.map((m) => [m.to, m.subject]), [["staff@acme.test", "Your login was deleted"]], "the person hears it by email");
  await assert.rejects(svc.deleteStaffLogin({ targetUid: "u_staff", caller: caller("u_admin"), viaAccountId: "s1" }), (e) => e.code === "not-found");
});

test("staff login: what they asked Nirantar support goes with the login, other people's requests stay", async () => {
  const { svc, caller, db, audits } = setup();
  db.store.set("SupportRequest/r1", { created_by: "u_staff", subject: "Mine", sub_account_id: "s1", status: "open" });
  db.store.set("SupportMessage/m1", { request_id: "r1", kind: "user", internal: false, body: "Help", created_by: "u_staff", files: [] });
  db.store.set("SupportMessage/m2", { request_id: "r1", kind: "note", internal: true, body: "About them", created_by: "u_platform", files: [] });
  db.store.set("SupportRequest/r2", { created_by: "u_admin", subject: "Theirs", sub_account_id: "s1", status: "open" });
  db.store.set("SupportMessage/m3", { request_id: "r2", kind: "user", internal: false, body: "Other", created_by: "u_admin", files: [] });
  await svc.deleteStaffLogin({ targetUid: "u_staff", caller: caller("u_admin"), viaAccountId: "s1" });
  assert.deepStrictEqual([db.ids("SupportRequest"), db.ids("SupportMessage")], [["r2"], ["m3"]]);
  assert.strictEqual(audits()[0].metadata.support_requests_deleted, 1);
});

test("staff login: a login that is also a course member is kept (sessions ended); a missing login is fine", async () => {
  const { svc, caller, db, authUsers } = setup();
  db.store.set("Users/u_member", { email: "m@a.test", role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["s1"] });
  const res = await svc.deleteStaffLogin({ targetUid: "u_member", caller: caller("u_owner") });
  assert.strictEqual(res.login, "kept_member_login");
  assert.ok(authUsers.store.has("u_member"));
  assert.deepStrictEqual(authUsers.log, [["revoke", "u_member"]]);
  assert.ok(!db.store.has("Users/u_member"));
  db.store.set("Users/u_nologin", { email: "n@a.test", role: "staff", status: "pending", agency_id: "A" });
  assert.strictEqual((await svc.deleteStaffLogin({ targetUid: "u_nologin", caller: caller("u_owner") })).login, "already_gone");
  // an agency owner may remove a co-owner while another active owner remains; a platform admin may remove anyone but a platform admin
  assert.strictEqual((await svc.deleteStaffLogin({ targetUid: "u_owner2", caller: caller("u_owner") })).ok, true);
  assert.strictEqual((await svc.deleteStaffLogin({ targetUid: "u_staff_b", caller: caller("u_platform") })).ok, true);
});

test("staff login: if removing the sign-in fails, the profile is left alone so the call can be repeated", async () => {
  const { svc, caller, db, authUsers } = setup();
  const before = db.store.get("Users/u_staff");
  authUsers.deleteUser = async () => { throw new Error("auth unavailable"); };
  await assert.rejects(svc.deleteStaffLogin({ targetUid: "u_staff", caller: caller("u_owner") }), /auth unavailable/);
  assert.ok(db.store.has("Users/u_staff") && db.store.has("OAuthConnections/u_staff_google"));
  assert.deepStrictEqual(db.store.get("Users/u_staff"), before, "the profile is exactly as it was (status back to active)");
});

test("staff login: while the deletion runs the person is already suspended (no new sign-in can act)", async () => {
  const { svc, caller, db, authUsers } = setup();
  let statusDuring = null;
  const real = authUsers.deleteUser;
  authUsers.deleteUser = async (uid) => { statusDuring = db.store.get(`Users/${uid}`).status; return real(uid); };
  await svc.deleteStaffLogin({ targetUid: "u_staff", caller: caller("u_owner") });
  assert.strictEqual(statusDuring, "suspended");
  assert.ok(!db.store.has("Users/u_staff"));
});

// ---------------------------------------------------------------- callables ----
for (const [k, v] of Object.entries(seedData())) cdb.store.set(k, v);
Object.entries({
  "Users/u_viewer": { email: "v@acme.test", role: "viewer", status: "active", agency_id: "A", assigned_subaccounts: ["s1"] },
  "Users/u_admin_elsewhere": { email: "e@a.test", role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["s1", "s2"], subaccount_access: { s1: { role: "staff" } } },
  "Users/u_disabled_here": { email: "d@a.test", role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "sub_account_admin", status: "suspended" } } },
  "Users/u_suspended": { email: "s@a.test", role: "agency_owner", status: "suspended", agency_id: "A" },
}).forEach(([k, v]) => cdb.store.set(k, v));
const { accountDeletion } = require("../src/dataRights/api");
const { subAccountLifecycle } = require("../src/billing/api");
const as = (uid) => (uid ? { uid, token: { email: cdb.store.get(`Users/${uid}`)?.email } } : null);
const call = (uid, data) => accountDeletion.run({ auth: as(uid), data });

test("callable: workspace deletion is for admins of that workspace only", async () => {
  await assert.rejects(call(null, { action: "request_workspace", accountId: "s1", confirmName: "Acme Dental" }), (e) => e.code === "unauthenticated");
  for (const uid of ["u_staff", "u_viewer", "u_admin_elsewhere", "u_disabled_here", "u_suspended", "u_owner_b", "u_staff_b", "u_s2owner"]) {
    for (const action of ["workspace_status", "request_workspace", "undo_workspace"]) {
      await assert.rejects(call(uid, { action, accountId: "s1", confirmName: "Acme Dental" }), (e) => e.code === "permission-denied", `${uid} ${action}`);
    }
  }
  await assert.rejects(call("u_admin", { action: "request_workspace", accountId: "s2", confirmName: "Second Client" }), (e) => e.code === "permission-denied");
  assert.strictEqual(cdb.store.get("SubAccount/s1").lifecycle_status, undefined);
  await assert.rejects(call("u_admin", { action: "request_workspace", accountId: "s1", confirmName: "nope" }), (e) => e.code === "invalid-argument");
  await assert.rejects(call("u_admin", { action: "explode", accountId: "s1" }), (e) => e.code === "invalid-argument");
});

test("callable: agency deletion and agency status are for that agency's owner only", async () => {
  for (const uid of ["u_admin", "u_staff", "u_suspended", "u_s2owner"]) {
    for (const action of ["agency_status", "request_agency", "undo_agency"]) {
      await assert.rejects(call(uid, { action, agencyId: "A", confirmName: "Bright Agency" }), (e) => e.code === "permission-denied", `${uid} ${action}`);
    }
  }
  // an owner of another agency can only ever address their own, whatever id they send
  const st = await call("u_owner_b", { action: "agency_status", agencyId: "A" });
  assert.strictEqual(st.agency_id, "B");
  await assert.rejects(call("u_owner_b", { action: "request_agency", agencyId: "A", confirmName: "Bright Agency" }), (e) => e.code === "invalid-argument", "the name of A does not confirm B");
  assert.strictEqual(cdb.ids("AccountDeletionRequest").length, 0);
});

test("callable: login deletion needs the agency owner, or an admin of the workspace named in the call", async () => {
  for (const uid of ["u_staff", "u_viewer", "u_admin_elsewhere", "u_suspended"]) {
    await assert.rejects(call(uid, { action: "delete_login", uid: "u_multi" }), (e) => e.code === "permission-denied", uid);
    await assert.rejects(call(uid, { action: "delete_login", uid: "u_multi", accountId: "s1" }), (e) => e.code === "permission-denied", uid);
  }
  await assert.rejects(call("u_admin", { action: "delete_login", uid: "u_staff" }), (e) => e.code === "permission-denied", "without the workspace");
  await assert.rejects(call("u_admin", { action: "delete_login", uid: "u_staff", accountId: "s2" }), (e) => e.code === "permission-denied", "not their workspace");
  await assert.rejects(call("u_owner", { action: "delete_login" }), (e) => e.code === "invalid-argument");
  assert.ok(cdb.store.has("Users/u_staff") && cdb.store.has("Users/u_multi"));
  const res = await call("u_admin", { action: "delete_login", uid: "u_staff", accountId: "s1" });
  assert.strictEqual(res.login, "deleted");
  assert.ok(!cdb.store.has("Users/u_staff") && cdb.store.has("Contact/c1"));
});

test("callable: request and undo work end to end, from inside the workspace and from the agency page", async () => {
  const st = await call("u_admin", { action: "workspace_status", accountId: "s1" });
  assert.deepStrictEqual([st.pending, st.grace_label, st.name], [false, "7 days", "Acme Dental"]);
  assert.strictEqual((await call("u_owner", { action: "workspace_status", accountId: "s1" })).grace_label, "24 hours");
  const res = await call("u_admin", { action: "request_workspace", accountId: "s1", confirmName: "Acme Dental" });
  assert.strictEqual(res.grace_hours, 168);
  assert.strictEqual(cdb.store.get("SubAccount/s1").lifecycle_status, "pending_deletion");
  assert.ok(sent.length >= 1 && sent.every((m) => m.platformSender === true), "the notice goes out from the platform sender");
  // the admin is locked out of the app by now, but can still see the status and undo
  assert.strictEqual((await call("u_admin", { action: "workspace_status", accountId: "s1" })).can_undo, true);
  await call("u_admin", { action: "undo_workspace", accountId: "s1" });
  assert.strictEqual(cdb.store.get("SubAccount/s1").lifecycle_status, "active");

  // the agency Sub-Accounts page uses subAccountLifecycle: same checks, audit entry, and readable errors
  cdb.store.set("CallRecording/REhold", { sub_account_id: "s2", legal_hold: true });
  await assert.rejects(subAccountLifecycle.run({ auth: as("u_owner"), data: { accountId: "s2", action: "delete" } }), (e) => e.code === "failed-precondition" && /legal hold/.test(e.message));
  cdb.store.delete("CallRecording/REhold");
  await assert.rejects(subAccountLifecycle.run({ auth: as("u_admin"), data: { accountId: "s1", action: "delete" } }), (e) => e.code === "permission-denied");
  const del = await subAccountLifecycle.run({ auth: as("u_owner"), data: { accountId: "s2", action: "delete" } });
  assert.strictEqual(del.grace_hours, 24);
  assert.strictEqual(cdb.store.get("SubAccount/s2").deletion_scope, "agency");
  // the agency deleted s2: its own admin (the owner the agency assigned) sees the deletion but cannot undo it
  const st2 = await call("u_s2owner", { action: "workspace_status", accountId: "s2" });
  assert.deepStrictEqual([st2.pending, st2.requested_from, st2.can_undo, st2.undo_locked], [true, "agency", false, true]);
  await assert.rejects(call("u_s2owner", { action: "undo_workspace", accountId: "s2" }), (e) => e.code === "permission-denied" && /only the agency owner can undo it/.test(e.message));
  assert.strictEqual(cdb.store.get("SubAccount/s2").lifecycle_status, "pending_deletion");
  assert.strictEqual((await call("u_owner", { action: "workspace_status", accountId: "s2" })).can_undo, true, "the agency owner can");
  await subAccountLifecycle.run({ auth: as("u_owner"), data: { accountId: "s2", action: "undo_delete" } });
  await assert.rejects(subAccountLifecycle.run({ auth: as("u_owner"), data: { accountId: "s2", action: "undo_delete" } }), (e) => e.code === "failed-precondition" && /not scheduled for deletion/.test(e.message));
  const actions = cdb.ids("AuditLog").map((id) => cdb.store.get(`AuditLog/${id}`)).filter((a) => a.sub_account_id === "s2").map((a) => a.action);
  assert.deepStrictEqual(actions, ["subaccount.deletion_requested", "subaccount.deletion_undone"]);

  const agency = await call("u_owner", { action: "request_agency", confirmName: "Bright Agency" });
  assert.strictEqual(agency.grace_days, 14);
  assert.strictEqual((await call("u_owner2", { action: "agency_status" })).pending, true);
  await call("u_owner2", { action: "undo_agency" });
  assert.strictEqual(cdb.store.get("AccountDeletionRequest/agency_A").status, "cancelled");
});
