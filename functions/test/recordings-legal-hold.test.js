// setRecordingLegalHold: the only way to put a call recording on legal hold or release it.
// Run with: cd functions && node --test test/recordings-legal-hold.test.js
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

process.env.GCLOUD_PROJECT = "demo-data-rights";
delete process.env.FUNCTION_TARGET;
delete process.env.K_SERVICE;

const { makeDb, DOC_ID, FieldValue } = require("./helpers/memoryDb");

const REC1 = `RE${"a".repeat(32)}`;
const REC2 = `RE${"b".repeat(32)}`;
const REC_OTHER = `RE${"c".repeat(32)}`;

const db = makeDb({
  "SubAccount/s1": { name: "Acme Dental", agency_id: "A", owner_uid: "u_stamped_owner" },
  "SubAccount/s2": { name: "Second", agency_id: "A" },
  "SubAccount/b1": { name: "B Client", agency_id: "B" },
  "Users/u_admin": { email: "admin@acme.test", role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "sub_account_admin" } } },
  "Users/u_stamped_owner": { email: "so@acme.test", role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["s1"] },
  "Users/u_owner": { email: "owner@a.test", role: "agency_owner", status: "active", agency_id: "A" },
  "Users/u_platform": { email: "root@p.test", role: "platform_admin", status: "active" },
  // may listen to recordings, but is not an admin
  "Users/u_staff": { email: "staff@acme.test", role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["s1"], permissions: { calling: { recordings: true } } },
  "Users/u_viewer": { email: "v@acme.test", role: "viewer", status: "active", agency_id: "A", assigned_subaccounts: ["s1"] },
  "Users/u_admin_elsewhere": { email: "e@a.test", role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["s1", "s2"], subaccount_access: { s1: { role: "staff" } } },
  "Users/u_disabled_here": { email: "d@a.test", role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "sub_account_admin", status: "suspended" } } },
  "Users/u_suspended": { email: "s@a.test", role: "sub_account_admin", status: "suspended", agency_id: "A", assigned_subaccounts: ["s1"] },
  "Users/u_owner_b": { email: "owner@b.test", role: "agency_owner", status: "active", agency_id: "B" },
  [`CallRecording/${REC1}`]: { sub_account_id: "s1", call_sid: "CA1", status: "completed", legal_hold: false, created_date: "2026-01-01T00:00:00.000Z", updated_date: "2026-01-01T00:00:00.000Z" },
  [`CallRecording/${REC2}`]: { sub_account_id: "s1", status: "completed" },
  [`CallRecording/${REC_OTHER}`]: { sub_account_id: "b1", status: "completed", legal_hold: false },
});
const stub = (abs, exports) => { require.cache[abs] = { id: abs, filename: abs, loaded: true, exports }; };
stub(require.resolve(path.join(__dirname, "../src/lib/admin")), { db, admin: { auth: () => ({}) } });
stub(require.resolve("firebase-admin/firestore"), { FieldValue, FieldPath: { documentId: () => DOC_ID } });
const { setRecordingLegalHold, deleteCallRecording } = require("../src/recordings");

const as = (uid) => (uid ? { uid, token: { email: db.store.get(`Users/${uid}`)?.email } } : null);
const call = (uid, data) => setRecordingLegalHold.run({ auth: as(uid), data });
const rec = (id) => db.store.get(`CallRecording/${id}`);
const audits = () => db.ids("AuditLog").map((id) => db.store.get(`AuditLog/${id}`));

test("only admins of the workspace may place or release a hold", async () => {
  await assert.rejects(call(null, { accountId: "s1", recordingSid: REC1, hold: true }), (e) => e.code === "unauthenticated");
  for (const uid of ["u_staff", "u_viewer", "u_admin_elsewhere", "u_disabled_here", "u_suspended", "u_owner_b"]) {
    for (const hold of [true, false]) {
      await assert.rejects(call(uid, { accountId: "s1", recordingSid: REC1, hold }), (e) => e.code === "permission-denied", `${uid} hold=${hold}`);
    }
  }
  assert.strictEqual(rec(REC1).legal_hold, false);
  assert.strictEqual(audits().length, 0);
});

test("a recording of another workspace is 'not found', whoever asks through their own workspace", async () => {
  await assert.rejects(call("u_admin", { accountId: "s1", recordingSid: REC_OTHER, hold: true }), (e) => e.code === "not-found" && e.message === "Recording not found.");
  await assert.rejects(call("u_admin", { accountId: "s1", recordingSid: `RE${"9".repeat(32)}`, hold: true }), (e) => e.code === "not-found" && e.message === "Recording not found.");
  await assert.rejects(call("u_admin", { accountId: "b1", recordingSid: REC_OTHER, hold: true }), (e) => e.code === "permission-denied");
  assert.strictEqual(rec(REC_OTHER).legal_hold, false);
});

test("input is validated", async () => {
  for (const bad of [{ recordingSid: "nope", hold: true }, { recordingSid: REC1 }, { recordingSid: REC1, hold: "yes" }, { recordingSid: REC1, hold: 1 }, { recordingSid: REC1, hold: true, reason: { a: 1 } }, { hold: true }]) {
    await assert.rejects(call("u_admin", { accountId: "s1", ...bad }), (e) => e.code === "invalid-argument", JSON.stringify(bad));
  }
  await assert.rejects(call("u_owner", { accountId: "agency_default", recordingSid: REC1, hold: true }), (e) => e.code === "invalid-argument");
  assert.strictEqual(rec(REC1).legal_hold, false);
});

test("placing a hold records who, when and why, and writes an audit entry", async () => {
  const res = await call("u_admin", { accountId: "s1", recordingSid: REC1, hold: true, reason: `  Dispute with patient, ref 2291  ${"x".repeat(600)}` });
  assert.strictEqual(res.changed, true);
  const r = rec(REC1);
  assert.strictEqual(r.legal_hold, true);
  assert.strictEqual(r.legal_hold_set_by, "u_admin");
  assert.strictEqual(r.legal_hold_set_by_email, "admin@acme.test");
  assert.ok(Date.parse(r.legal_hold_set_at) > 0);
  assert.strictEqual(r.legal_hold_reason.length, 500, "the reason is capped");
  assert.ok(r.legal_hold_reason.startsWith("Dispute with patient, ref 2291"));
  assert.strictEqual(r.created_date, "2026-01-01T00:00:00.000Z", "dates the retention sweep reads are untouched");
  assert.strictEqual(r.updated_date, "2026-01-01T00:00:00.000Z");
  const [a] = audits();
  assert.deepStrictEqual([a.action, a.target_type, a.target_id, a.sub_account_id, a.agency_id, a.actor_uid], ["subaccount.recording_legal_hold_set", "call_recording", REC1, "s1", "A", "u_admin"]);
  assert.match(a.summary, /^Put a call recording on legal hold: Dispute with patient/);
  assert.strictEqual(a.metadata.call_sid, "CA1");
  // again: nothing changes, nothing is logged twice
  const again = await call("u_owner", { accountId: "s1", recordingSid: REC1, hold: true, reason: "other" });
  assert.deepStrictEqual([again.changed, again.legal_hold], [false, true]);
  assert.strictEqual(rec(REC1).legal_hold_set_by, "u_admin");
  assert.strictEqual(audits().length, 1);
});

test("a held recording cannot be deleted; releasing the hold (audited) makes it deletable again", async () => {
  await assert.rejects(deleteCallRecording.run({ auth: as("u_admin"), data: { accountId: "s1", recordingSid: REC1 } }), (e) => e.code === "failed-precondition" && /legal hold/.test(e.message));
  assert.ok(rec(REC1));
  const res = await call("u_stamped_owner", { accountId: "s1", recordingSid: REC1, hold: false, reason: "Case closed" });
  assert.strictEqual(res.changed, true);
  const r = rec(REC1);
  assert.deepStrictEqual([r.legal_hold, r.legal_hold_reason, r.legal_hold_released_by, r.legal_hold_released_by_email], [false, null, "u_stamped_owner", "so@acme.test"]);
  assert.strictEqual(r.legal_hold_set_by, "u_admin", "who placed it stays on the record");
  const last = audits().pop();
  assert.strictEqual(last.action, "subaccount.recording_legal_hold_released");
  assert.match(last.summary, /Released the legal hold on a call recording: Case closed/);
  assert.match(last.metadata.previous_reason, /^Dispute with patient/);
  assert.strictEqual((await call("u_admin", { accountId: "s1", recordingSid: REC1, hold: false })).changed, false);
});

test("a recording without the field (older ones) can be put on hold; platform admins and agency owners may do it too", async () => {
  assert.strictEqual((await call("u_platform", { accountId: "s1", recordingSid: REC2, hold: true })).changed, true);
  assert.strictEqual(rec(REC2).legal_hold, true);
  assert.strictEqual(rec(REC2).legal_hold_reason, null);
  assert.strictEqual((await call("u_owner", { accountId: "s1", recordingSid: REC2, hold: false })).changed, true);
});

test("no hold can be placed in a workspace or agency that is waiting to be deleted; a hold can still be released there", async () => {
  db.store.set("SubAccount/s1", { ...db.store.get("SubAccount/s1"), lifecycle_status: "pending_deletion", purge_at: "2099-01-01T00:00:00.000Z" });
  await assert.rejects(call("u_owner", { accountId: "s1", recordingSid: REC1, hold: true }), (e) => e.code === "failed-precondition" && /Undo the deletion first/.test(e.message));
  assert.strictEqual(rec(REC1).legal_hold, false);
  db.store.set("SubAccount/s1", { ...db.store.get("SubAccount/s1"), lifecycle_status: "active", purge_at: null });
  db.store.set("AccountDeletionRequest/agency_A", { scope: "agency", agency_id: "A", status: "pending", purge_at: "2099-01-01T00:00:00.000Z" });
  await assert.rejects(call("u_admin", { accountId: "s1", recordingSid: REC1, hold: true }), /scheduled for deletion/);
  db.store.set("AccountDeletionRequest/agency_A", { scope: "agency", agency_id: "A", status: "cancelled" });
  assert.strictEqual((await call("u_admin", { accountId: "s1", recordingSid: REC1, hold: true })).changed, true);
  db.store.set("SubAccount/s1", { ...db.store.get("SubAccount/s1"), lifecycle_status: "pending_deletion" });
  assert.strictEqual((await call("u_owner", { accountId: "s1", recordingSid: REC1, hold: false })).changed, true);
});

// ---------------------------------------------------------------- races with deletion ----
// A hold and a deletion decided at the same moment: exactly one of them goes through, whichever order they commit in.
test("a hold and a deletion of the same workspace or agency can never both go through", async () => {
  const { pauseAfterRead } = require("./helpers/memoryDb");
  const { createLifecycle } = require("../src/billing/lifecycle");
  const { createDeletionService } = require("../src/dataRights/deletion");
  const lifecycle = createLifecycle({ db, purgeRecordingMedia: null });
  const svc = createDeletionService({ db, lifecycle });
  const RZ1 = `RE${"d".repeat(32)}`;
  const RZ2 = `RE${"e".repeat(32)}`;
  Object.entries({
    "Agency/Z": { name: "Zed Agency" },
    "SubAccount/z1": { name: "Zed One", agency_id: "Z" },
    "SubAccount/z2": { name: "Zed Two", agency_id: "Z" },
    "Users/u_owner_z": { email: "owner@z.test", role: "agency_owner", status: "active", agency_id: "Z" },
    [`CallRecording/${RZ1}`]: { sub_account_id: "z1", status: "completed", legal_hold: false },
    [`CallRecording/${RZ2}`]: { sub_account_id: "z2", status: "completed", legal_hold: false },
  }).forEach(([k, v]) => db.store.set(k, v));
  const owner = { uid: "u_owner_z", profile: db.store.get("Users/u_owner_z"), token: { email: "owner@z.test" } };
  const subOf = (id) => ({ id, ...db.store.get(`SubAccount/${id}`) });
  const hold = (accountId, recordingSid) => call("u_owner_z", { accountId, recordingSid, hold: true });

  // 1. The hold has read everything (nothing scheduled) and is about to commit; the deletion is scheduled meanwhile.
  let pause = pauseAfterRead(db, "AccountDeletionRequest");
  let holdCall = hold("z1", RZ1);
  await pause.reached;
  pause.restore();
  assert.strictEqual((await svc.requestWorkspaceDeletion({ sub: subOf("z1"), caller: owner, agencyWide: true, requireName: false })).ok, true);
  pause.release();
  await assert.rejects(holdCall, (e) => e.code === "failed-precondition" && /scheduled for deletion/.test(e.message));
  assert.strictEqual(rec(RZ1).legal_hold, false);
  assert.strictEqual(db.store.get("SubAccount/z1").lifecycle_status, "pending_deletion");
  await svc.undoWorkspaceDeletion({ sub: subOf("z1"), caller: owner, agencyWide: true });

  // 2. The deletion has read everything (no hold) and is about to commit; the hold is placed meanwhile.
  pause = pauseAfterRead(db, "CallRecording");
  let deletion = svc.requestWorkspaceDeletion({ sub: subOf("z1"), caller: owner, agencyWide: true, requireName: false });
  await pause.reached;
  pause.restore();
  assert.strictEqual((await hold("z1", RZ1)).changed, true);
  pause.release();
  await assert.rejects(deletion, (e) => e.code === "failed-precondition" && /1 call recording in this workspace is on legal hold/.test(e.message));
  assert.notStrictEqual(db.store.get("SubAccount/z1").lifecycle_status, "pending_deletion");
  assert.strictEqual(rec(RZ1).legal_hold, true);
  assert.ok(db.store.get("SubAccount/z1").legal_hold_changed_at, "placing a hold touches the workspace doc the deletion reads");

  // 3. Agency deletion: it has read the workspaces and their holds (none in z2) when a hold is placed in z2.
  await call("u_owner_z", { accountId: "z1", recordingSid: RZ1, hold: false });
  pause = pauseAfterRead(db, "CallRecording", { skip: 1 }); // z1's holds, then z2's
  deletion = svc.requestAgencyDeletion({ agencyId: "Z", caller: owner, confirmName: "Zed Agency" });
  await pause.reached;
  pause.restore();
  assert.strictEqual((await hold("z2", RZ2)).changed, true);
  pause.release();
  await assert.rejects(deletion, (e) => e.code === "failed-precondition" && /"Zed Two" is on legal hold/.test(e.message));
  assert.ok(!db.store.has("AccountDeletionRequest/agency_Z"));

  // 4. ...and the other way round: the hold has read the agency's request doc (none) when the agency is scheduled.
  await call("u_owner_z", { accountId: "z2", recordingSid: RZ2, hold: false });
  pause = pauseAfterRead(db, "AccountDeletionRequest");
  holdCall = hold("z2", RZ2);
  await pause.reached;
  pause.restore();
  assert.strictEqual((await svc.requestAgencyDeletion({ agencyId: "Z", caller: owner, confirmName: "Zed Agency" })).ok, true);
  pause.release();
  await assert.rejects(holdCall, (e) => e.code === "failed-precondition" && /scheduled for deletion/.test(e.message));
  assert.strictEqual(rec(RZ2).legal_hold, false);
  assert.strictEqual(db.store.get("AccountDeletionRequest/agency_Z").status, "pending");
});
