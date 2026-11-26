/**
 * Bulk action lifecycle (lib/bulkActionRecord.js) and server contacts jobs (bulkJobs.js): the record exists before any
 * work, counters add up, permissions, batches, cancel, resume after a crash, version snapshots, audit entries, browser
 * jobs whose tab went away. Also the stats of bulk messages end to end (skips, delivery webhooks, replies).
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk, batchLog } = require("./helpers/fakeFirestore");

const sent = { sms: [] };
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
{ const hooks = require("../src/billing/hooks.js"); hooks.checkCanSend = async () => {}; hooks.checkNotLocked = async () => {}; }
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", {
  getEmailSettingsDoc: async () => ({}),
  getTwilioCredDoc: async () => ({ account_sid: "AC1", auth_token: "t", default_number: "+15550000000", assigned_numbers: ["+15550000000"] }),
});
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => ({ provider: "gmail" }),
  sendFromMailbox: async () => ({ from: "owner@x.com", provider: "gmail", id: "m1" }),
});
stub("../src/twilioMessaging.js", {
  deliverSms: async (sub, { to, message }) => {
    sent.sms.push({ to, message });
    return { sid: `SM${sent.sms.length}`, status: "queued", formattedTo: to, isWhatsApp: false };
  },
});
const enrolled = [];
stub("../src/automation/runner.js", {
  manualEnroll: async (automation, contact) => {
    if (contact.id === "c3") throw new Error("Contact has no email for the first step");
    if (contact.already) return null;
    enrolled.push(contact.id);
    return "queued";
  },
  bumpStats: async () => {},
});

const jobs = require("../src/bulkJobs");
const bulk = require("../src/bulkMessaging");
const smsWebhooks = require("../src/smsWebhooks");
const rec = require("../src/lib/bulkActionRecord");

const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));
const action = (id) => store.get(`BulkAction/${id}`);
const chunks = (id) => all("BulkActionChunk").filter((c) => c.bulk_action_id === id).sort((a, b) => a.seq - b.seq);

const PROFILES = {
  owner: { email: "owner@x.com", display_name: "Olivia Owner", status: "active", agency_id: "ag1", role: "agency_owner" },
  admin: { email: "admin@x.com", full_name: "Adam Admin", status: "active", agency_id: "ag1", role: "sub_account_admin", assigned_subaccounts: ["s1"] },
  staff: { email: "staff@x.com", full_name: "Sam Staff", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] },
  staffDel: { email: "del@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { contacts: { delete: true } } },
  staffNoBulk: { email: "nb@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { contacts: { delete: true, bulk_actions: false } } },
  viewer: { email: "v@x.com", status: "active", agency_id: "ag1", role: "viewer", assigned_subaccounts: ["s1"] },
  outsider: { email: "o@y.com", status: "active", agency_id: "ag2", role: "agency_owner" },
};

function seed(n = 5) {
  store.clear(); batchLog.length = 0; enrolled.length = 0; sent.sms.length = 0;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "One" });
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Two" });
  for (const [uid, p] of Object.entries(PROFILES)) store.set(`Users/${uid}`, p);
  for (let i = 1; i <= n; i++) {
    store.set(`Contact/c${i}`, { sub_account_id: "s1", first_name: `Name${i}`, last_name: "L", email: `c${i}@x.com`, phone: `+1555000${1000 + i}`, tags: ["Lead"] });
  }
}
const ids = (n) => Array.from({ length: n }, (_, i) => `c${i + 1}`);
const req = (uid, data) => ({ auth: { uid, token: { email: PROFILES[uid]?.email } }, data: { accountId: "s1", ...data } });
const start = (uid, data) => jobs.handleBulkJobs(req(uid, { action: "start", ...data }));

test("the record exists before any work, with the shared schema, and the 'started' audit entry", async () => {
  seed(3);
  const res = await start("owner", { op: "delete", contactIds: ["c1", "c2", "c2", "c3"] });
  assert.strictEqual(res.total, 3, "duplicates in the selection are counted once");
  const a = action(res.actionId);
  assert.strictEqual(a.schema_version, 2);
  assert.strictEqual(a.type, "contacts_delete");
  assert.strictEqual(a.module, "contacts");
  assert.strictEqual(a.runner, "server");
  assert.strictEqual(a.status, "queued");
  assert.strictEqual(a.total, 3);
  assert.deepStrictEqual(a.stats, { processed: 0, succeeded: 0, failed: 0, skipped: 0, deleted: 0 });
  assert.deepStrictEqual(a.created_by, { uid: "owner", name: "Olivia Owner", email: "owner@x.com" });
  assert.strictEqual(a.created_by_uid, "owner");
  assert.strictEqual(a.title, "Delete 3 contacts");
  assert.ok(a.created_at && a.updated_at && a.cancellable);
  assert.strictEqual(store.has("Contact/c1"), true, "nothing is deleted by the start call");
  const startAudit = store.get(`AuditLog/${res.actionId}_started`);
  assert.strictEqual(startAudit.sub_account_id, "s1");
  assert.strictEqual(startAudit.agency_id, "ag1");
  assert.strictEqual(startAudit.action, "bulk_action.started");
  assert.strictEqual(startAudit.category, "bulk");
  assert.strictEqual(startAudit.target_type, "bulk_action");
  assert.strictEqual(startAudit.target_id, res.actionId);
  assert.strictEqual(startAudit.actor_uid, "owner");
  assert.match(startAudit.summary, /Olivia Owner started "Delete 3 contacts" \(3 contacts\)/);
  assert.deepStrictEqual(a.audit_ids, [`${res.actionId}_started`]);
  assert.strictEqual(a.needs_audit, true);
});

test("bulk delete: batches, snapshot before delete, counters, final status, finish audit with the stats", async () => {
  seed(450);
  store.set("Contact/foreign", { sub_account_id: "s2", first_name: "Other" });
  const { actionId } = await start("owner", { op: "delete", contactIds: [...ids(450), "foreign", "ghost"] });
  assert.strictEqual(chunks(actionId).length, 3); // 452 ids, 200 per chunk
  batchLog.length = 0;
  const out = await jobs.processJob(actionId);
  assert.strictEqual(out.status, "completed");
  assert.strictEqual(out.chunks, 3);
  assert.ok(batchLog.every((n) => n <= 500), `a batch had more than 500 writes: ${batchLog}`);
  const a = action(actionId);
  assert.deepStrictEqual(a.stats, { processed: 452, succeeded: 450, failed: 0, skipped: 2, deleted: 450 });
  assert.strictEqual(a.status, "completed");
  assert.ok(a.completed_at && Number.isFinite(a.duration_ms) && a.started_at);
  assert.strictEqual(a.cancellable, false);
  assert.strictEqual(all("Contact").filter((c) => c.sub_account_id === "s1").length, 0);
  assert.strictEqual(store.has("Contact/foreign"), true, "another sub-account's contact is never touched");
  // skipped ids are listed with a plain reason
  assert.strictEqual(a.error_count, 2);
  assert.ok(a.errors.every((e) => e.outcome === "skipped" && /no longer exists/.test(e.reason)));
  // version history: every deleted contact is in a snapshot of this job, written in the same batch as its delete
  const snaps = all("VersionSnapshot").filter((s) => s.bulk_action_id === actionId);
  assert.strictEqual(snaps.length, 3);
  assert.strictEqual(snaps.reduce((n, s) => n + s.payload.contacts.length, 0), 450);
  assert.ok(snaps.every((s) => s.scope === "contacts" && s.sub_account_id === "s1" && /Before bulk action "Delete 452 contacts"/.test(s.summary)));
  // audit: start + finish, linked both ways
  const fin = store.get(`AuditLog/${actionId}_finished`);
  assert.strictEqual(fin.action, "bulk_action.completed");
  assert.strictEqual(fin.target_id, actionId);
  assert.strictEqual(fin.metadata.bulk_action_id, actionId);
  assert.deepStrictEqual(fin.metadata.stats, a.stats);
  assert.match(fin.summary, /"Delete 452 contacts" completed: 450 done, 0 failed, 2 skipped/);
  assert.deepStrictEqual(a.audit_ids, [`${actionId}_started`, `${actionId}_finished`]);
  assert.strictEqual(a.needs_audit, false);
  // every deleted contact has its own "Contact Deleted" entry (Settings > Audit Logs), written in the delete's batch,
  // naming the person who ran it as a bulk action and linking back to the run
  const perContact = all("AuditLog").filter((e) => e.action === "contact.deleted");
  assert.strictEqual(perContact.length, 450);
  assert.ok(perContact.every((e) => e.module === "contacts" && e.sub_account_id === "s1" && e.links?.bulk_action_id === actionId
    && e.actor.id === "owner" && e.actor.source === "bulk_action" && e.actor.label === "Bulk Action" && e.document_id && e.document_name));
  // processing again does nothing (and writes no second audit entry)
  assert.strictEqual((await jobs.processJob(actionId)).processed, false);
  assert.strictEqual(all("AuditLog").length, 452);
});

test("permissions: delete needs the delete permission and 'Perform bulk contact operations'; viewers and outsiders never", async () => {
  seed(2);
  const del = { op: "delete", contactIds: ids(2) };
  await assert.rejects(start("staff", del), (e) => e.code === "permission-denied" && /delete contacts/.test(e.message));
  await assert.rejects(start("staffNoBulk", del), (e) => e.code === "permission-denied" && /run bulk actions/.test(e.message));
  await assert.rejects(start("viewer", { op: "add_tags", contactIds: ids(2), params: { tags: ["x"] } }), (e) => e.code === "permission-denied");
  await assert.rejects(start("outsider", del), (e) => e.code === "permission-denied");
  await assert.rejects(jobs.handleBulkJobs({ data: { action: "start", accountId: "s1", ...del } }), (e) => e.code === "unauthenticated");
  assert.strictEqual(all("BulkAction").length, 0, "nothing is created when refused");
  assert.ok((await start("staffDel", del)).actionId);
  assert.ok((await start("admin", del)).actionId);
  assert.ok((await start("staff", { op: "add_tags", contactIds: ids(2), params: { tags: ["x"] } })).actionId, "staff may tag (edit) by default");
});

test("validation: op, selection size, params", async () => {
  seed(2);
  await assert.rejects(start("owner", { op: "explode", contactIds: ids(2) }), /op must be/);
  await assert.rejects(start("owner", { op: "delete", contactIds: [] }), /at least one contact/);
  await assert.rejects(start("owner", { op: "delete", contactIds: Array.from({ length: jobs.MAX_JOB_ITEMS + 1 }, (_, i) => `x${i}`) }), /at most 200,000/);
  await assert.rejects(start("owner", { op: "add_tags", contactIds: ids(2), params: { tags: ["  "] } }), /at least one tag/);
  await assert.rejects(start("owner", { op: "set_field", contactIds: ids(2), params: { field: "email", value: "x" } }), /field must be one of/);
  await assert.rejects(start("owner", { op: "set_field", contactIds: ids(2), params: { field: "company", value: " " } }), /company name/);
  await assert.rejects(start("owner", { op: "add_to_workflow", contactIds: ids(2), params: { automationId: "nope" } }), /Workflow not found/);
  store.set("Automation/draft", { sub_account_id: "s1", status: "draft", name: "Draft" });
  await assert.rejects(start("owner", { op: "add_to_workflow", contactIds: ids(2), params: { automationId: "draft" } }), /Publish the workflow/);
  assert.strictEqual(all("BulkAction").length, 0);
});

test("tags and fields: case-insensitive, unchanged contacts are not rewritten, counters say what changed", async () => {
  seed(4);
  store.set("Contact/c2", { ...store.get("Contact/c2"), tags: ["lead", "VIP"] });
  let { actionId } = await start("owner", { op: "add_tags", contactIds: ids(4), params: { tags: ["vip", "Hot", "hot"] } });
  await jobs.processJob(actionId);
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["Lead", "vip", "Hot"]);
  assert.deepStrictEqual(store.get("Contact/c2").tags, ["lead", "VIP", "Hot"]);
  assert.deepStrictEqual(action(actionId).stats, { processed: 4, succeeded: 4, failed: 0, skipped: 0, changed: 4 });
  assert.strictEqual(action(actionId).title, "Add tags: vip, Hot (4 contacts)");

  ({ actionId } = await start("owner", { op: "remove_tags", contactIds: ids(4), params: { tags: ["HOT"] } }));
  store.set("Contact/c4", { ...store.get("Contact/c4"), tags: ["Lead"] });
  await jobs.processJob(actionId);
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["Lead", "vip"]);
  assert.deepStrictEqual(action(actionId).stats, { processed: 4, succeeded: 4, failed: 0, skipped: 0, changed: 3 });

  ({ actionId } = await start("owner", { op: "set_field", contactIds: ids(4), params: { field: "dnd", value: true } }));
  await jobs.processJob(actionId);
  assert.strictEqual(store.get("Contact/c3").dnd_settings.all, true);
  assert.strictEqual(action(actionId).title, "Turn on Do Not Disturb (all channels) (4 contacts)");

  ({ actionId } = await start("owner", { op: "set_field", contactIds: ids(2), params: { field: "assigned_to", value: "staff", value_label: "Sam Staff" } }));
  await jobs.processJob(actionId);
  assert.strictEqual(store.get("Contact/c1").assigned_to, "staff");
  assert.strictEqual(action(actionId).title, "Assign to Sam Staff (2 contacts)");

  ({ actionId } = await start("owner", { op: "set_field", contactIds: ids(2), params: { field: "company", value: "Acme" } }));
  await jobs.processJob(actionId);
  assert.strictEqual(store.get("Contact/c2").company, "Acme");
  assert.ok(all("VersionSnapshot").some((s) => s.bulk_action_id === actionId), "field changes keep a snapshot of the previous values");
});

test("add to workflow: enrolled / already in it / failed, each with a reason", async () => {
  seed(4);
  store.set("Automation/wf1", { sub_account_id: "s1", status: "active", name: "Welcome", steps: [{ id: "s1", type: "wait", config: { amount: 1, unit: "minutes" } }] });
  store.set("Contact/c4", { ...store.get("Contact/c4"), already: true });
  const engine = require("../src/automation/engine");
  const realCompile = engine.compileProgram;
  engine.compileProgram = () => ({ startId: "s1" });
  try {
    const { actionId } = await start("owner", { op: "add_to_workflow", contactIds: ids(4), params: { automationId: "wf1" } });
    await jobs.processJob(actionId);
    const a = action(actionId);
    assert.deepStrictEqual(enrolled.sort(), ["c1", "c2"]);
    assert.deepStrictEqual(a.stats, { processed: 4, succeeded: 2, failed: 1, skipped: 1, enrolled: 2 });
    assert.strictEqual(a.status, "completed_with_errors");
    assert.strictEqual(a.title, 'Add to workflow "Welcome" (4 contacts)');
    const byOutcome = Object.fromEntries(a.errors.map((e) => [e.outcome, e]));
    assert.match(byOutcome.failed.reason, /no email/);
    assert.strictEqual(byOutcome.failed.label, "Name3 L");
    assert.match(byOutcome.skipped.reason, /Already in the workflow/);
    assert.strictEqual(store.get(`AuditLog/${actionId}_finished`).action, "bulk_action.completed_with_errors");
  } finally {
    engine.compileProgram = realCompile;
  }
});

test("cancel: a queued job stops at once; a running job stops after its chunk and keeps what it did", async () => {
  seed(450);
  let { actionId } = await start("owner", { op: "delete", contactIds: ids(450) });
  await bulk.applyControl(actionId, "s1", "cancel");
  let a = action(actionId);
  assert.strictEqual(a.status, "cancelled");
  assert.ok(a.cancel_requested_at && a.completed_at);
  assert.ok(chunks(actionId).every((c) => c.status === "cancelled"));
  assert.strictEqual(all("Contact").length, 450, "nothing was deleted");
  assert.strictEqual(store.get(`AuditLog/${actionId}_finished`).action, "bulk_action.cancelled");
  await assert.rejects(bulk.applyControl(actionId, "s1", "cancel"), /cannot be cancelled/);
  await assert.rejects(bulk.applyControl(actionId, "s1", "pause"), /can only be cancelled/);

  // running: one chunk per run (budget 0), cancel while a worker holds the lease
  ({ actionId } = await start("owner", { op: "delete", contactIds: ids(450) }));
  const first = await jobs.processJob(actionId, { budgetMs: 0 });
  assert.strictEqual(first.chunks, 1);
  store.set(`BulkAction/${actionId}`, { ...action(actionId), lease_until: new Date(Date.now() + 60000).toISOString() });
  const res = await bulk.applyControl(actionId, "s1", "cancel");
  assert.strictEqual(res.stopping, true);
  assert.strictEqual(action(actionId).status, "in_progress", "the worker that holds it finishes its chunk first");
  store.set(`BulkAction/${actionId}`, { ...action(actionId), lease_until: null, next_run_at: null }); // that worker lets go
  const out = await jobs.processJob(actionId);
  assert.strictEqual(out.status, "cancelled");
  a = action(actionId);
  assert.strictEqual(a.stats.deleted, 200);
  assert.strictEqual(a.stats.processed, 200);
  assert.strictEqual(all("Contact").length, 250);
  assert.deepStrictEqual(chunks(actionId).map((c) => c.status), ["done", "cancelled", "cancelled"]);
});

test("resume: a failed batch is retried without double counting; a dead worker's lease expires and the next run continues", async () => {
  seed(450);
  const { actionId } = await start("owner", { op: "delete", contactIds: ids(450) });
  // the second chunk's batch fails once (e.g. a Firestore timeout). Each delete chunk commits its Recycle Bin entries
  // first, then its own batch: commits 1-2 are chunk 1, commit 4 is chunk 2's batch.
  const realBatch = fakeDb.batch;
  let commits = 0;
  fakeDb.batch = () => {
    const b = realBatch();
    const commit = b.commit;
    b.commit = async () => { commits++; if (commits === 4) throw new Error("DEADLINE_EXCEEDED"); return commit(); };
    return b;
  };
  try {
    const out = await jobs.processJob(actionId);
    assert.strictEqual(out.retrying, true);
  } finally {
    fakeDb.batch = realBatch;
  }
  let a = action(actionId);
  assert.strictEqual(a.status, "in_progress");
  assert.strictEqual(a.lease_until, null);
  assert.ok(Date.parse(a.next_run_at) > Date.now(), "waits a minute before retrying");
  assert.strictEqual(a.stats.processed, 200);
  assert.strictEqual(chunks(actionId)[1].attempts, 1);
  assert.strictEqual((await jobs.processJob(actionId)).processed, false, "not before next_run_at");

  // a worker that died holding the lease: nothing happens until the lease runs out
  store.set(`BulkAction/${actionId}`, { ...a, next_run_at: null, lease_until: new Date(Date.now() + 60000).toISOString() });
  assert.strictEqual((await jobs.processJob(actionId)).processed, false);
  store.set(`BulkAction/${actionId}`, { ...action(actionId), lease_until: new Date(Date.now() - 1000).toISOString() });
  const out = await jobs.processJob(actionId);
  assert.strictEqual(out.status, "completed");
  a = action(actionId);
  assert.deepStrictEqual(a.stats, { processed: 450, succeeded: 450, failed: 0, skipped: 0, deleted: 450 });
  assert.strictEqual(all("Contact").length, 0);
  assert.strictEqual(all("VersionSnapshot").length, 3, "the failed batch's snapshot was not written twice");
});

test("a batch that keeps failing is given up after 3 tries: its contacts count as failed, the job still finishes", async () => {
  seed(3);
  const { actionId } = await start("owner", { op: "add_tags", contactIds: ids(3), params: { tags: ["x"] } });
  // every batch that changes a contact fails; the bookkeeping batches go through
  const realBatch = fakeDb.batch;
  fakeDb.batch = () => {
    const b = realBatch();
    let touchesContact = false;
    const update = b.update;
    b.update = (ref, data) => { if (data && data.tags) touchesContact = true; return update(ref, data); };
    const commit = b.commit;
    b.commit = async () => { if (touchesContact) throw new Error("INTERNAL"); return commit(); };
    return b;
  };
  try {
    for (let i = 0; i < 3; i++) {
      await jobs.processJob(actionId);
      store.set(`BulkAction/${actionId}`, { ...action(actionId), next_run_at: null });
    }
  } finally {
    fakeDb.batch = realBatch;
  }
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["Lead"]);
  const a = action(actionId);
  assert.strictEqual(a.status, "failed");
  assert.deepStrictEqual({ processed: a.stats.processed, failed: a.stats.failed, succeeded: a.stats.succeeded }, { processed: 3, failed: 3, succeeded: 0 });
  assert.match(a.errors[0].reason, /after 3 tries/);
});

test("browser-run jobs: the server writes their audit entries; a tab that went away is closed by the scheduler", async () => {
  seed(1);
  const now = Date.now();
  const old = new Date(now - 11 * 60000).toISOString();
  const base = rec.newRecord({ accountId: "s1", agencyId: "ag1", type: "contacts_import", title: "Import leads.csv", runner: "browser", total: 10, actor: { uid: "staff", name: "Sam Staff", email: "staff@x.com" }, status: "in_progress" });
  store.set("BulkAction/imp1", { ...base, started_at: base.created_at, heartbeat_at: new Date(now).toISOString(), stats: { ...base.stats, processed: 4, created: 4, succeeded: 4 } });
  const out = await jobs.handleBulkJobs(req("staff", { action: "audit", actionId: "imp1" }));
  assert.deepStrictEqual(out.written, ["imp1_started"]);
  assert.strictEqual(store.get("AuditLog/imp1_started").actor_email, "staff@x.com", "the actor comes from the profile");
  await assert.rejects(jobs.handleBulkJobs(req("staff", { action: "audit", actionId: "imp1", accountId: "s2" })), (e) => e.code === "permission-denied" || e.code === "not-found");

  // still alive: Cancel from elsewhere is refused (only its own tab can stop it)
  await assert.rejects(bulk.applyControl("imp1", "s1", "cancel"), /browser tab that started it/);

  // the tab went quiet 11 minutes ago
  store.set("BulkAction/imp1", { ...action("imp1"), heartbeat_at: old, updated_at: old });
  const tick = await jobs.schedulerTick({ records: [{ id: "imp1", ...action("imp1") }] });
  assert.strictEqual(tick.closed, 1);
  const a = action("imp1");
  assert.strictEqual(a.status, "failed");
  assert.strictEqual(a.interrupted, true);
  assert.match(a.last_error, /4 of 10 were done/);
  assert.strictEqual(store.get("AuditLog/imp1_finished").action, "bulk_action.failed");
  assert.strictEqual(a.needs_audit, false);
});

test("scheduler: starts queued jobs, and writes audit entries a browser could not (after a grace period)", async () => {
  seed(3);
  const { actionId } = await start("owner", { op: "delete", contactIds: ids(3) });
  const base = rec.newRecord({ accountId: "s1", agencyId: "ag1", type: "opportunities_update", title: "Moved to Won", runner: "browser", total: 2, actor: { uid: "admin", name: "Adam", email: "admin@x.com" }, status: "completed" });
  const done = new Date(Date.now() - 5 * 60000).toISOString();
  store.set("BulkAction/opp1", { ...base, completed_at: done, stats: { processed: 2, succeeded: 2, failed: 0, skipped: 0 } });
  store.set("BulkAction/opp2", { ...base, completed_at: new Date().toISOString() }); // just finished: its tab asks itself
  await bulk.handlers.scheduler();
  assert.strictEqual(action(actionId).status, "completed");
  assert.strictEqual(all("Contact").length, 0);
  assert.ok(store.get("AuditLog/opp1_started") && store.get("AuditLog/opp1_finished"));
  assert.match(store.get("AuditLog/opp1_finished").summary, /"Moved to Won" completed: 2 done, 0 failed, 0 skipped/);
  assert.strictEqual(store.get("AuditLog/opp2_finished"), undefined);
});

test("legacy records (no schema_version) are not audited and the messaging engine leaves non-messaging records alone", async () => {
  seed(1);
  store.set("BulkAction/legacyImport", { sub_account_id: "s1", type: "import", channel: "import", status: "completed", created_at: new Date().toISOString() });
  assert.deepStrictEqual(await rec.recordAudit("legacyImport"), []);
  assert.strictEqual(bulk.isMessagingRecord({ channel: "import", status: "in_progress" }), false);
  assert.strictEqual(bulk.isMessagingRecord({ runner: "server", status: "in_progress" }), false);
  assert.strictEqual(bulk.isMessagingRecord({ channel: "sms" }), true);
  assert.strictEqual(bulk.isMessagingRecord({ target_contacts: [] }), true);
});

test("bulk SMS stats end to end: 5 contacts, 1 DND -> skipped 1; sends; delivery webhooks; replies; audit", async () => {
  seed(5);
  store.set("Contact/c5", { ...store.get("Contact/c5"), dnd_settings: { sms: true } });
  const owner = { uid: "owner", profile: PROFILES.owner };
  const res = await bulk.createBulkAction({ accountId: "s1", caller: owner, data: { action_name: "Stats run", consent: true, channel: "sms", message: "Hi {{first_name}}", contactIds: ids(5), delivery: { mode: "now" } } });
  let a = action(res.actionId);
  assert.strictEqual(a.status, "in_progress");
  assert.strictEqual(a.runner, "messaging");
  assert.strictEqual(a.type, "send_sms");
  assert.strictEqual(a.total, 5);
  assert.strictEqual(a.stats.skipped, 1);
  assert.strictEqual(a.stats.processed, 1, "the DND contact is counted as soon as the job exists");
  assert.strictEqual(a.errors[0].reason, "SMS Do Not Disturb");
  assert.strictEqual(a.errors[0].outcome, "skipped");
  assert.ok(store.get(`AuditLog/${res.actionId}_started`));

  await bulk.processBulkAction(res.actionId);
  a = action(res.actionId);
  assert.strictEqual(a.status, "completed");
  assert.deepStrictEqual(
    { processed: a.stats.processed, succeeded: a.stats.succeeded, sent: a.stats.sent, failed: a.stats.failed, skipped: a.stats.skipped, delivered: a.stats.delivered },
    { processed: 5, succeeded: 4, sent: 4, failed: 0, skipped: 1, delivered: 0 },
  );
  assert.match(store.get(`AuditLog/${res.actionId}_finished`).summary, /4 sent, 0 failed, 1 skipped/);

  // delivery webhooks: 3 delivered, 1 undelivered, a repeated callback is not counted twice
  const acts = all("Activity").filter((x) => x.bulk_action_id === res.actionId);
  assert.strictEqual(acts.length, 4);
  for (const [i, st] of ["delivered", "delivered", "delivered", "undelivered"].entries()) await smsWebhooks.recordBulkDelivery(acts[i], st);
  await smsWebhooks.recordBulkDelivery(acts[0], "delivered");
  a = action(res.actionId);
  assert.strictEqual(a.stats.delivered, 3);
  assert.strictEqual(a.stats.undelivered, 1);

  // a reply within 7 days counts once
  const contactId = acts[1].contact_id;
  assert.strictEqual(await smsWebhooks.recordBulkReply({ accountId: "s1", contactId, channel: "sms" }), res.actionId);
  assert.strictEqual(await smsWebhooks.recordBulkReply({ accountId: "s1", contactId, channel: "sms" }), null);
  assert.strictEqual(await smsWebhooks.recordBulkReply({ accountId: "s2", contactId: acts[2].contact_id, channel: "sms" }), null, "another sub-account");
  assert.strictEqual(action(res.actionId).stats.replied, 1);
});

test("bulk email through a mailbox counts as delivered when accepted; a failed send is completed_with_errors", async () => {
  seed(3);
  const owner = { uid: "owner", profile: PROFILES.owner };
  const res = await bulk.createBulkAction({ accountId: "s1", caller: owner, data: { action_name: "Mailbox run", consent: true, channel: "email", subject: "Hello", body: "<p>Hi</p>", contactIds: ids(3), delivery: { mode: "now" } } });
  await bulk.processBulkAction(res.actionId);
  const a = action(res.actionId);
  assert.strictEqual(a.stats.sent, 3);
  assert.strictEqual(a.stats.delivered, 3);
  assert.strictEqual(a.stats.processed, 3);
  assert.strictEqual(rec.finalStatus({ succeeded: 2, failed: 1 }), "completed_with_errors");
  assert.strictEqual(rec.finalStatus({ succeeded: 0, failed: 1 }), "failed");
  assert.strictEqual(rec.finalStatus({ succeeded: 0, failed: 0, skipped: 3 }), "completed");
});

test("snapshot splitting keeps every document under the size limit", () => {
  const big = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, notes: "x".repeat(300) }));
  const parts = jobs.splitForSnapshot(big, 1000);
  assert.ok(parts.length > 1);
  assert.strictEqual(parts.flat().length, 10);
  assert.ok(parts.every((p) => JSON.stringify(p).length <= 1000 + p.length));
});

test("error samples are capped, failures first", () => {
  const many = Array.from({ length: 150 }, (_, i) => ({ row: i + 2, reason: "dup", outcome: i < 100 ? "skipped" : "failed" }));
  const capped = rec.capErrors([], many);
  assert.strictEqual(capped.length, rec.ERROR_SAMPLE_MAX);
  assert.strictEqual(capped[0].outcome, "failed");
  assert.strictEqual(capped.filter((e) => e.outcome === "failed").length, 50);
});
