/**
 * The last three bulk operations that looped in the browser, now bulkJobs server jobs run by processJob:
 *   conversations delete (conversations/deleteJob.js), pipeline stage moves / renames and pipeline delete
 *   (opportunities/stageJob.js) and the Memberships CSV import (growth/memberImport.js).
 * Who may start them, what they change (the same as the browser did), paging (never more than one page read), a chunk
 * that is run again after a crash (nothing applied or counted twice), cancel, and the records they leave.
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk, batchLog, hooks } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
let locked = null;
{ const h = require("../src/billing/hooks.js"); h.checkCanSend = async () => {}; h.checkNotLocked = async () => { if (locked) { const { HttpsError } = require("firebase-functions/v2/https"); throw new HttpsError("failed-precondition", locked); } }; }

// Memberships: the plan check and grantAccess are replaced by fakes that write what the real one writes (Member,
// MemberAccess with bulk_action_id) and count calls / welcome emails. grantAccess itself is tested in
// growth-memberships-staff.test.js.
let planRefusal = null;
const grants = [];
const welcomes = [];
const fakeMemberships = {
  deps: { checkPlan: async () => { if (planRefusal) { const { HttpsError } = require("firebase-functions/v2/https"); throw new HttpsError("failed-precondition", planRefusal); } } },
  async grantAccess({ subAccount, offer, email, sendWelcome, bulkAction, source }) {
    grants.push(email);
    if (email.startsWith("boom")) throw new Error("This email is already registered to another login");
    const memberId = `m_${email}`;
    if (!store.has(`Member/${memberId}`)) store.set(`Member/${memberId}`, { sub_account_id: subAccount.id, email, status: "active" });
    const key = `MemberAccess/${memberId}_${offer.id}`;
    const prior = store.get(key);
    if (prior && prior.status === "active") return { memberId, created: false, newGrant: false };
    store.set(key, { sub_account_id: subAccount.id, member_id: memberId, offer_id: offer.id, status: "active", revoked_at: null, source, ...(bulkAction ? { bulk_action_id: bulkAction.id, bulk_action_chunk: bulkAction.chunk } : {}) });
    if (sendWelcome) welcomes.push(email);
    return { memberId, created: true, newGrant: true };
  },
};
stub("../src/growth/memberships.js", fakeMemberships);

const jobs = require("../src/bulkJobs");
const deleteJob = require("../src/conversations/deleteJob");
const stageJob = require("../src/opportunities/stageJob");
const memberImport = require("../src/growth/memberImport");
memberImport.setPace(0);

const PROFILES = {
  owner: { email: "owner@x.com", display_name: "Olivia Owner", status: "active", agency_id: "ag1", role: "agency_owner" },
  admin: { email: "admin@x.com", full_name: "Adam Admin", status: "active", agency_id: "ag1", role: "sub_account_admin", assigned_subaccounts: ["s1"] },
  staff: { email: "staff@x.com", full_name: "Sam Staff", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] },
  staffDel: { email: "del@x.com", full_name: "Dee Deleter", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { general: { delete: true }, opportunities: { delete: true } } },
  noEdit: { email: "ne@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { general: { edit: false }, opportunities: { edit: false } } },
  limited: { email: "l@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], restrict_assigned_data: true, permissions: { opportunities: { delete: true } } },
  viewer: { email: "v@x.com", status: "active", agency_id: "ag1", role: "viewer", assigned_subaccounts: ["s1"] },
  outsider: { email: "o@y.com", status: "active", agency_id: "ag2", role: "agency_owner" },
};

const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));
const action = (id) => store.get(`BulkAction/${id}`);
const req = (uid, data) => ({ auth: { uid, token: { email: PROFILES[uid]?.email } }, data: { accountId: "s1", ...data } });
const call = (uid, data) => jobs.handleBulkJobs(req(uid, data));
async function step(id) {
  store.set(`BulkAction/${id}`, { ...action(id), next_run_at: null, lease_until: null });
  return jobs.processJob(id, { budgetMs: 0 });
}
async function runToEnd(id) {
  for (let i = 0; i < 2000; i++) {
    const r = await step(id);
    if (r.status || !r.processed) return action(id);
  }
  throw new Error("did not finish");
}
async function largestReads(fn) {
  const largest = {};
  hooks.onRead = (coll, n) => { largest[coll] = Math.max(largest[coll] || 0, n); };
  try { await fn(); } finally { hooks.onRead = null; }
  return largest;
}
/** Makes the batch that marks a chunk done throw `times` times (the work before it may already be saved). */
function failFinishBatches(times) {
  const realBatch = fakeDb.batch;
  let left = times;
  fakeDb.batch = () => {
    const b = realBatch();
    let finishing = false;
    const update = b.update;
    b.update = (ref, data) => { if (data && data.status === "done") finishing = true; return update(ref, data); };
    const commit = b.commit;
    b.commit = async () => { if (finishing && left > 0) { left--; throw new Error("DEADLINE_EXCEEDED"); } return commit(); };
    return b;
  };
  return () => { fakeDb.batch = realBatch; };
}
function seed() {
  store.clear();
  batchLog.length = 0;
  grants.length = 0;
  welcomes.length = 0;
  locked = null;
  planRefusal = null;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "One" });
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Two" });
  for (const [uid, p] of Object.entries(PROFILES)) store.set(`Users/${uid}`, p);
}

// ---- conversations delete ----------------------------------------------------------------------------------------

const msg = (id, extra) => store.set(`Activity/${id}`, { sub_account_id: "s1", type: "sms", direction: "inbound", description: "hi", created_date: "2026-11-01T00:00:00.000Z", ...extra });
function seedInbox() {
  seed();
  for (let i = 0; i < 450; i++) msg(`a${String(i).padStart(3, "0")}`, { contact_id: "k1", type: i % 3 ? "sms" : "email" });
  msg("a_alias", { contact_id: "k1b", type: "whatsapp" }); // the same person under a merged contact record
  msg("a_call", { contact_id: null, type: "call", from_number: "+919810000001", to_number: "+1555" }); // no contact
  msg("a_out", { contact_id: null, type: "sms", from_number: "+1555", to_number: "+919810000001" });
  msg("keep_contact", { contact_id: "k1", type: "contact", title: "Contact created" }); // not a message
  msg("keep_task", { contact_id: "k1", type: "task", title: "Call back" });
  msg("keep_other", { contact_id: "k2", type: "sms" }); // another conversation
  msg("keep_saved", { contact_id: "k3", type: "sms", from_number: "+919810000001" }); // the number, but saved under a contact
  store.set("Activity/keep_tenant", { sub_account_id: "s2", contact_id: "k1", type: "sms" }); // another sub-account
  for (let i = 0; i < 230; i++) msg(`b${String(i).padStart(3, "0")}`, { contact_id: "k9", type: "note" });
  store.set("Contact/k1", { sub_account_id: "s1", first_name: "Kay" });
}
const conv1 = { contactIds: ["k1", "k1b"], numbers: ["+919810000001"] };
const conv9 = { contactIds: ["k9"], numbers: [] };

test("conversations delete: General delete (an explicit grant), not locked, signed in, own sub-account; nothing made when refused", async () => {
  seedInbox();
  const data = { action: "conversation_delete_job", conversations: [conv1] };
  await assert.rejects(call("staff", data), (e) => e.code === "permission-denied", "delete needs an explicit grant");
  await assert.rejects(call("viewer", data), (e) => e.code === "permission-denied");
  await assert.rejects(call("outsider", data), (e) => e.code === "permission-denied");
  await assert.rejects(jobs.handleBulkJobs({ data: { accountId: "s1", ...data } }), (e) => e.code === "unauthenticated");
  await assert.rejects(call("staffDel", { action: "conversation_delete_job", conversations: [{ contactIds: ["a/b"], numbers: ["12"] }] }), (e) => e.code === "invalid-argument");
  await assert.rejects(call("staffDel", { action: "conversation_delete_job", conversations: Array.from({ length: 501 }, () => conv9) }), /at most 500/);
  locked = "Sub-account paused";
  await assert.rejects(call("staffDel", data), /paused/);
  locked = null;
  assert.strictEqual(all("BulkAction").length, 0);
  assert.ok((await call("staffDel", data)).actionId);
  assert.ok((await call("admin", data)).actionId, "sub-account admins may");
});

test("conversations delete: every message of the conversations, also number-only ones; nothing else; one page at a time", async () => {
  seedInbox();
  const res = await call("staffDel", { action: "conversation_delete_job", conversations: [conv1, conv9, conv1] });
  assert.strictEqual(res.title, "Delete 2 conversations", "the same conversation twice counts once");
  assert.strictEqual(res.total, 450 + 1 + 2 + 230, "messages counted up front");
  const a0 = action(res.actionId);
  assert.strictEqual(a0.type, "conversations_delete");
  assert.strictEqual(a0.runner, "server");
  assert.strictEqual(a0.sweep, true);
  const reads = await largestReads(() => runToEnd(res.actionId));
  assert.ok(reads.Activity <= deleteJob.SWEEP_SIZE, `largest Activity page ${reads.Activity}`);
  const a = action(res.actionId);
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(a.stats.deleted, 683);
  assert.strictEqual(a.stats.processed, 683);
  assert.strictEqual(a.total, 683);
  const left = all("Activity").map((x) => x.id).sort();
  assert.deepStrictEqual(left, ["keep_contact", "keep_other", "keep_saved", "keep_task", "keep_tenant"]);
  assert.ok(store.get("Contact/k1"), "the contact is kept");
  assert.ok(Math.max(...batchLog) < 500);
  assert.strictEqual(store.get(`AuditLog/${res.actionId}_finished`).action, "bulk_action.completed");
});

test("conversations delete: a chunk run again after a crash deletes nothing twice and counts each message once; cancel stops it", async () => {
  seedInbox();
  const res = await call("staffDel", { action: "conversation_delete_job", conversations: [conv1] });
  await step(res.actionId);
  const restore = failFinishBatches(1);
  try { await step(res.actionId); } finally { restore(); }
  const a = await runToEnd(res.actionId);
  assert.strictEqual(a.stats.deleted, 453);
  assert.strictEqual(a.status, "completed");

  seedInbox();
  const r2 = await call("staffDel", { action: "conversation_delete_job", conversations: [conv1, conv9] });
  await step(r2.actionId);
  await jobs.cancelJob(r2.actionId);
  const c = action(r2.actionId);
  assert.strictEqual(c.status, "cancelled");
  assert.strictEqual(c.stats.deleted, 200);
  assert.strictEqual(all("Activity").filter((x) => x.contact_id === "k9").length, 230, "the second conversation is untouched");
});

test("conversations delete: the server deletes the inbox's message types (src/lib/conversationChannels.js)", async () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../src/lib/conversationChannels.js"), "utf8");
  for (const t of deleteJob.INBOX_MESSAGE_TYPES) assert.ok(src.includes(`"${t}"`), t);
  assert.deepStrictEqual(deleteJob.queriesOf(deleteJob.cleanTarget(conv1)).map((q) => q.field), ["contact_id", "contact_id", "from_number", "to_number"]);
});

// ---- pipeline stage moves / renames / pipeline delete ------------------------------------------------------------

const STAGES = [{ id: "st1", name: "New" }, { id: "st2", name: "Proposal" }, { id: "st3", name: "Won" }];
function seedDeals() {
  seed();
  store.set("Pipeline/p1", { sub_account_id: "s1", name: "Sales", is_default: true, stages: STAGES });
  store.set("Pipeline/p2", { sub_account_id: "s1", name: "Partners", stages: [{ id: "q1", name: "Intro" }, { id: "q2", name: "Signed" }] });
  store.set("Pipeline/px", { sub_account_id: "s2", name: "Theirs", stages: [{ id: "z1", name: "Z" }] });
  for (let i = 0; i < 450; i++) store.set(`Deal/d${String(i).padStart(3, "0")}`, { sub_account_id: "s1", pipeline_id: "p1", stage_id: "st1", stage: "New", title: `Deal ${i}`, status: "open" });
  store.set("Deal/legacy_new", { sub_account_id: "s1", pipeline_id: "p1", stage: "new", title: "Old one" }); // name only
  store.set("Deal/prop", { sub_account_id: "s1", pipeline_id: "p1", stage_id: "st2", stage: "Proposal", title: "Prop" });
  store.set("Deal/legacy_prop", { sub_account_id: "s1", pipeline_id: "p1", stage: "Proposal", title: "Older prop" });
  store.set("Deal/won", { sub_account_id: "s1", pipeline_id: "p1", stage_id: "st3", stage: "Won", title: "Won" });
  store.set("Deal/other", { sub_account_id: "s1", pipeline_id: "p2", stage_id: "q1", stage: "Intro", title: "Other pipeline" });
}
const deal = (id) => store.get(`Deal/${id}`);
const stageChanges = (extra = {}) => ({
  action: "pipeline_job", op: "stage_changes", pipelineId: "p1",
  moves: [{ from: { id: "st1", name: "New" }, to: { id: "st3", name: "Won" } }],
  renamed: [{ before: { id: "st2", name: "Proposal" }, after: { id: "st2", name: "Quote Sent" } }],
  savedIds: ["st1", "st2", "st3"], ...extra,
});

test("pipeline jobs: Opportunities edit (delete too to delete the pipeline), every opportunity visible, not locked, the pipeline is theirs", async () => {
  seedDeals();
  await assert.rejects(call("noEdit", stageChanges()), /permission to edit opportunities/);
  await assert.rejects(call("viewer", stageChanges()), /read-only/);
  await assert.rejects(call("outsider", stageChanges()), (e) => e.code === "permission-denied");
  await assert.rejects(call("limited", stageChanges()), /see every opportunity/);
  await assert.rejects(call("staff", { action: "pipeline_job", op: "move_pipeline", pipelineId: "p1", toPipelineId: "p2", toStageId: "q1", deletePipeline: true }), /permission to delete opportunities/);
  await assert.rejects(call("owner", stageChanges({ pipelineId: "px" })), (e) => e.code === "not-found");
  await assert.rejects(call("owner", { action: "pipeline_job", op: "move_pipeline", pipelineId: "p1", toPipelineId: "px", toStageId: "z1" }), (e) => e.code === "not-found");
  await assert.rejects(call("owner", { action: "pipeline_job", op: "move_pipeline", pipelineId: "p1", toPipelineId: "p2", toStageId: "nope" }), /not in the "Partners" pipeline/);
  await assert.rejects(call("owner", stageChanges({ moves: [], renamed: [] })), /Nothing to change/);
  locked = "Sub-account paused";
  await assert.rejects(call("owner", stageChanges()), /paused/);
  locked = null;
  assert.strictEqual(all("BulkAction").length, 0);
  assert.ok((await call("staff", stageChanges())).actionId, "edit is enough to move / rename");
});

test("stage moves and renames: what the pipeline editor did, in two writes for older deals, one page at a time, never twice", async () => {
  seedDeals();
  const res = await call("staff", stageChanges());
  assert.match(res.title, /Move opportunities to "Won" \(Sales\) and rename stages/);
  assert.strictEqual(res.total, 450 + 1, "deals of the moved stage + of the renamed stage (by id)");
  const writes = [];
  hooks.onWrite = (kind, key, data) => { if (key.startsWith("Deal/")) writes.push({ key, data }); };
  let reads;
  const restore = failFinishBatches(1);
  try {
    await step(res.actionId); // a crash before the first page is marked done: its deals are written, not counted
    reads = await largestReads(() => runToEnd(res.actionId));
  } finally { restore(); hooks.onWrite = null; }
  assert.ok(reads.Deal <= stageJob.SWEEP_SIZE);
  const a = action(res.actionId);
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(a.type, "opportunities_stage_move");
  assert.strictEqual(a.module, "opportunities");
  assert.strictEqual(a.stats.moved, 451, "450 by id + the name-only one, each once");
  assert.strictEqual(a.stats.relinked, 1);
  assert.strictEqual(a.stats.renamed, 2);
  assert.strictEqual(a.total, 454);
  assert.deepStrictEqual([deal("d000").stage_id, deal("d000").stage], ["st3", "Won"]);
  assert.ok(deal("d000").last_stage_change && deal("d000").updated_by_source === "bulk_action");
  assert.deepStrictEqual([deal("legacy_new").stage_id, deal("legacy_new").stage], ["st3", "Won"]);
  assert.deepStrictEqual([deal("prop").stage_id, deal("prop").stage], ["st2", "Quote Sent"]);
  assert.deepStrictEqual([deal("legacy_prop").stage_id, deal("legacy_prop").stage], ["st2", "Quote Sent"]);
  assert.strictEqual(deal("prop").last_stage_change, undefined, "a rename is not a stage change");
  assert.deepStrictEqual([deal("won").stage_id, deal("won").stage], ["st3", "Won"]);
  assert.deepStrictEqual([deal("other").stage_id, deal("other").stage], ["q1", "Intro"], "other pipelines untouched");
  // The workflow engine took id + new name in one write on an older deal for a stage move: never both at once.
  const legacy = writes.filter((w) => w.key === "Deal/legacy_prop").map((w) => Object.keys(w.data).filter((k) => !k.startsWith("updated_by")));
  assert.deepStrictEqual(legacy, [["stage_id"], ["stage"]]);
  assert.ok(Math.max(...batchLog) < 500);
});

test("pipeline delete: every deal moves to the other pipeline, then the pipeline goes and the destination becomes the default", async () => {
  seedDeals();
  const res = await call("staffDel", { action: "pipeline_job", op: "move_pipeline", pipelineId: "p1", toPipelineId: "p2", toStageId: "q2", deletePipeline: true });
  assert.match(res.title, /Move opportunities to "Partners" › Signed and delete "Sales"/);
  assert.strictEqual(res.total, 454);
  const reads = await largestReads(() => runToEnd(res.actionId));
  assert.ok(reads.Deal <= stageJob.SWEEP_SIZE);
  const a = action(res.actionId);
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(a.stats.moved, 454);
  assert.strictEqual(a.pipeline_deleted, true);
  assert.strictEqual(store.has("Pipeline/p1"), false);
  assert.strictEqual(store.get("Pipeline/p2").is_default, true);
  assert.ok(all("Deal").every((d) => d.pipeline_id === "p2"));
  assert.deepStrictEqual([deal("legacy_new").stage_id, deal("legacy_new").stage], ["q2", "Signed"]);
});

test("pipeline delete: cancelled half way, the pipeline is kept with its remaining deals", async () => {
  seedDeals();
  const res = await call("owner", { action: "pipeline_job", op: "move_pipeline", pipelineId: "p1", toPipelineId: "p2", toStageId: "q1", deletePipeline: true });
  await step(res.actionId);
  await jobs.cancelJob(res.actionId);
  const a = action(res.actionId);
  assert.strictEqual(a.status, "cancelled");
  assert.match(a.pipeline_kept, /not deleted/);
  assert.ok(store.has("Pipeline/p1"));
  assert.strictEqual(store.get("Pipeline/p1").is_default, true);
  assert.strictEqual(all("Deal").filter((d) => d.pipeline_id === "p1").length, 454 - 200);
});

// ---- memberships import ------------------------------------------------------------------------------------------

function seedOffers() {
  seed();
  store.set("Offer/o1", { sub_account_id: "s1", name: "Gold", status: "active" });
  store.set("Offer/ox", { sub_account_id: "s2", name: "Theirs" });
}
const startMembers = (uid, extra = {}) => call(uid, { action: "members_import_start", offerId: "o1", sendWelcome: true, fileName: "members.csv", rows: 3, decided: { skipped: 1, sample: [{ row: 4, label: "bad", reason: "Not a valid email address", outcome: "skipped" }] }, ...extra });
async function importRows(uid, rows, extra = {}) {
  const s = await startMembers(uid, { rows: rows.length, ...extra });
  for (let i = 0, part = 0; i < rows.length; i += 1000, part++) await call(uid, { action: "members_import_rows", actionId: s.actionId, part, rows: rows.slice(i, i + 1000) });
  await call(uid, { action: "members_import_commit", actionId: s.actionId, parts: Math.ceil(rows.length / 1000) });
  return s.actionId;
}

test("members import: General edit, the Memberships plan, an offer of this sub-account; only its starter sends rows", async () => {
  seedOffers();
  await assert.rejects(startMembers("noEdit"), /permission to edit general/);
  await assert.rejects(startMembers("viewer"), /read-only/);
  await assert.rejects(startMembers("outsider"), (e) => e.code === "permission-denied");
  await assert.rejects(startMembers("owner", { offerId: "ox" }), /Offer not found/);
  planRefusal = "Memberships are not included in your plan";
  await assert.rejects(startMembers("owner"), /not included/);
  planRefusal = null;
  assert.strictEqual(all("BulkAction").length, 0);
  const s = await startMembers("staff");
  assert.strictEqual(action(s.actionId).status, "preparing");
  await assert.rejects(call("admin", { action: "members_import_rows", actionId: s.actionId, part: 0, rows: [{ email: "a@x.com" }] }), /Only the person who started/);
});

test("members import: rows granted on the server, skipped / failed ones reported, the welcome email once, counted once after a crash", async () => {
  seedOffers();
  store.set("Member/m_old@x.com", { sub_account_id: "s1", email: "old@x.com", status: "active" });
  store.set("MemberAccess/m_old@x.com_o1", { sub_account_id: "s1", offer_id: "o1", status: "active", revoked_at: null, source: "manual" });
  const rows = [
    ...Array.from({ length: 450 }, (_, i) => ({ email: `p${i}@x.com`, name: `P ${i}` })),
    { email: "old@x.com" }, { email: "not-an-email" }, { email: "P1@x.com" }, { email: "boom@x.com" },
  ];
  const id = await importRows("staff", rows);
  const a0 = action(id);
  assert.strictEqual(a0.status, "queued");
  assert.strictEqual(a0.type, "members_import");
  assert.strictEqual(a0.total, rows.length + 1, "the rows the browser already turned down count too");
  await step(id); // first chunk (200 rows)
  const restore = failFinishBatches(1);
  try { await step(id); } finally { restore(); } // the second chunk grants its rows, then fails to be marked done
  const a = await runToEnd(id);
  assert.strictEqual(a.status, "completed_with_errors");
  assert.strictEqual(a.stats.granted, 450);
  assert.strictEqual(a.stats.succeeded, 450);
  assert.strictEqual(a.stats.failed, 1);
  assert.strictEqual(a.stats.skipped, 1 + 3, "decided in the browser + already a member, invalid, duplicate of an earlier row");
  assert.strictEqual(a.stats.processed, rows.length + 1);
  assert.strictEqual(grants.filter((e) => e === "p250@x.com").length, 1, "a row of the re-run chunk is not granted again");
  assert.strictEqual(welcomes.length, 450, "one welcome email per new member");
  const reasons = Object.fromEntries(a.errors.map((e) => [e.label, e.reason]));
  assert.strictEqual(reasons.bad, "Not a valid email address");
  assert.strictEqual(reasons["old@x.com"], "Already has this offer");
  assert.strictEqual(reasons["not-an-email"], "Not a valid email address");
  assert.match(reasons["boom@x.com"], /already registered/);
  assert.strictEqual(all("BulkActionChunk").filter((c) => c.bulk_action_id === id && c.rows_json).length, 0, "rows are dropped once done");
  assert.strictEqual(store.get(`AuditLog/${id}_finished`).action, "bulk_action.completed_with_errors");
});

test("members import: the plan or the offer gone mid-way stops it as failed", async () => {
  seedOffers();
  const id = await importRows("owner", Array.from({ length: 300 }, (_, i) => ({ email: `q${i}@x.com` })));
  await step(id);
  store.delete("Offer/o1");
  const a = await runToEnd(id);
  assert.strictEqual(a.status, "failed");
  assert.match(a.last_error, /offer was deleted/);
  assert.strictEqual(a.stats.granted, 200);
});
