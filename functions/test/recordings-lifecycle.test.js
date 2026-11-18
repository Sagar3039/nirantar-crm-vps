// Run with: cd functions && node --test test/recordings-lifecycle.test.js
// Sub-account purge (billing/lifecycle.js): the Twilio audio of its call recordings is deleted BEFORE the
// recordings and the Twilio credentials go. A CallRecording doc is deleted only once its audio is gone; the rest
// (and the credentials, and the sub-account doc) wait for the next lifecycleTick. Legal holds survive.
const test = require("node:test");
const assert = require("node:assert");
const { createLifecycle, RECORDING_PURGE_GIVE_UP_DAYS } = require("../src/billing/lifecycle");

const DAY = 86400000;
const NOW = Date.UTC(2026, 10, 1);

/** In-memory Firestore: equality filters, limit, startAfter(snapshot); results in document-id order. */
function makeDb() {
  const store = new Map();
  const clone = (d) => JSON.parse(JSON.stringify(d));
  const log = [];
  const ref = (coll, id) => {
    const key = `${coll}/${id}`;
    return {
      id,
      get: async () => ({ id, exists: store.has(key), data: () => clone(store.get(key)) }),
      set: async (d) => { store.set(key, clone(d)); },
      delete: async () => { log.push(`delete ${key}`); store.delete(key); },
    };
  };
  const query = (coll, filters = [], lim = Infinity, after = null) => ({
    where: (f, op, v) => query(coll, [...filters, [f, v]], lim, after),
    limit: (x) => query(coll, filters, x, after),
    startAfter: (snap) => query(coll, filters, lim, snap.id),
    get: async () => {
      const docs = [];
      for (const [k, v] of store) {
        if (!k.startsWith(`${coll}/`)) continue;
        if (filters.every(([f, val]) => v[f] === val)) docs.push({ id: k.slice(coll.length + 1), data: () => clone(v) });
      }
      docs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const sliced = docs.filter((d) => after === null || d.id > after).slice(0, lim);
      return { docs: sliced, empty: sliced.length === 0 };
    },
  });
  let n = 0;
  return {
    store, log,
    collection: (coll) => ({
      doc: (id) => ref(coll, id === undefined ? `auto${++n}` : id),
      add: async (d) => { const id = `auto${++n}`; store.set(`${coll}/${id}`, clone(d)); return { id }; },
      where: (...a) => query(coll).where(...a),
    }),
  };
}

const events = (db, type) => [...db.store.entries()].filter(([k, v]) => k.startsWith("BillingEvent/") && v.type === type).map(([, v]) => v);
const recIds = (db) => [...db.store.keys()].filter((k) => k.startsWith("CallRecording/")).map((k) => k.slice(14)).sort();

/** A Twilio stand-in: deletes everything not on hold (or fails for the ids in `failing`), reports `done`. */
function fakePurge({ failing = new Set(), calls = [] } = {}) {
  return async (accountId, docs) => {
    calls.push({ accountId, ids: docs.map((d) => d.id) });
    const out = { media_deleted: 0, failed: 0, held: 0, done: [] };
    for (const d of docs) {
      if (d.data().legal_hold === true) out.held++;
      else if (failing.has(d.id)) out.failed++;
      else { out.media_deleted++; out.done.push(d.id); }
    }
    return out;
  };
}

function seedSub(db, extra = {}) {
  db.store.set("SubAccount/s1", { agency_id: "A", ...extra });
  db.store.set("TwilioCredentials/t1", { sub_account_id: "s1", account_sid: "AC1", auth_token: "x" });
  db.store.set("Contact/c1", { sub_account_id: "s1" });
}

test("purging a sub-account deletes its recording audio first, then the docs - except recordings on legal hold", async () => {
  const db = makeDb();
  seedSub(db);
  db.store.set("CallRecording/RE1", { sub_account_id: "s1", status: "completed" });
  db.store.set("CallRecording/RE2", { sub_account_id: "s1", status: "completed", legal_hold: true });
  db.store.set("CallRecording/RE9", { sub_account_id: "s2", status: "completed" });
  const calls = [];
  const lifecycle = createLifecycle({
    db,
    clock: () => NOW,
    purgeRecordingMedia: async (accountId, docs, opts) => {
      // credentials and recordings must still be there
      calls.push({ accountId, ids: docs.map((d) => d.id).sort(), credsStillThere: db.store.has("TwilioCredentials/t1"), logSoFar: db.log.length, budget: opts.budgetMs > 0 });
      return { media_deleted: 1, held: 1, done: ["RE1", "RE2", "RE9"] }; // RE2 (held) and RE9 (not this page) are ignored
    },
  });
  const out = await lifecycle.purgeSubAccount("s1");
  assert.deepStrictEqual(out, { ok: true, complete: true, documents: 3 });
  assert.deepStrictEqual(calls, [{ accountId: "s1", ids: ["RE1", "RE2"], credsStillThere: true, logSoFar: 0, budget: true }]);
  assert.deepStrictEqual(recIds(db), ["RE2", "RE9"], "legal hold survives; other sub-accounts untouched");
  assert.ok(!db.store.has("TwilioCredentials/t1"));
  assert.ok(!db.store.has("SubAccount/s1"));
  const [event] = events(db, "sub_account.purged");
  assert.strictEqual(event.data.recording_audio.media_deleted, 1);
  assert.strictEqual(event.data.recording_audio.docs_deleted, 1);
  assert.strictEqual(event.data.recording_audio.complete, true);
});

test("audio that can't be deleted yet keeps its docs, the Twilio credentials and the sub-account for the next tick", async () => {
  const db = makeDb();
  seedSub(db, { lifecycle_status: "pending_deletion", purge_at: new Date(NOW - DAY).toISOString() });
  db.store.set("CallRecording/RE1", { sub_account_id: "s1", status: "completed" });
  db.store.set("CallRecording/RE2", { sub_account_id: "s1", status: "completed" });
  db.store.set("CallRecording/RE3", { sub_account_id: "s1", status: "completed", legal_hold: true });
  let clock = NOW;
  const failing = new Set(["RE2"]);
  const lifecycle = createLifecycle({ db, clock: () => clock, purgeRecordingMedia: fakePurge({ failing }) });

  let tick = await lifecycle.tick(clock);
  assert.deepStrictEqual([tick.sub_accounts_purged, tick.sub_accounts_purge_pending], [0, 1]);
  assert.deepStrictEqual(recIds(db), ["RE2", "RE3"], "RE1's audio is gone -> its doc goes; RE2 failed -> kept");
  assert.ok(db.store.has("TwilioCredentials/t1"), "credentials are needed to delete RE2's audio later");
  assert.ok(!db.store.has("Contact/c1"), "everything else is purged already");
  const sub = db.store.get("SubAccount/s1");
  assert.strictEqual(sub.lifecycle_status, "pending_deletion");
  assert.strictEqual(sub.purge_pending, "recording_audio");
  assert.strictEqual(sub.purge_started_at, new Date(NOW).toISOString());
  const [pending] = events(db, "sub_account.purge_pending");
  assert.deepStrictEqual([pending.data.recording_audio.failed, pending.data.recording_audio.remaining, pending.data.recording_audio.complete], [1, 1, false]);

  // the next day Twilio answers: the purge finishes
  failing.clear();
  clock += DAY;
  tick = await lifecycle.tick(clock);
  assert.deepStrictEqual([tick.sub_accounts_purged, tick.sub_accounts_purge_pending], [1, 0]);
  assert.deepStrictEqual(recIds(db), ["RE3"]);
  assert.ok(!db.store.has("TwilioCredentials/t1"));
  assert.ok(!db.store.has("SubAccount/s1"));
});

test("a throwing audio purge deletes no recording and keeps the credentials; no recordings = not called", async () => {
  const db = makeDb();
  seedSub(db);
  db.store.set("CallRecording/RE1", { sub_account_id: "s1", status: "completed" });
  const lifecycle = createLifecycle({ db, clock: () => NOW, purgeRecordingMedia: async () => { throw new Error("Twilio down"); } });
  const out = await lifecycle.purgeSubAccount("s1");
  assert.deepStrictEqual([out.ok, out.complete], [true, false]);
  assert.ok(db.store.has("CallRecording/RE1"));
  assert.ok(db.store.has("TwilioCredentials/t1"));
  assert.ok(!db.store.has("Contact/c1"));
  const sub = db.store.get("SubAccount/s1");
  assert.strictEqual(sub.lifecycle_status, "pending_deletion", "an active sub-account (agency purge) becomes resumable by the tick");
  assert.strictEqual(sub.purge_at, new Date(NOW).toISOString());
  assert.strictEqual(events(db, "sub_account.purge_pending")[0].data.recording_audio.error, "Twilio down");

  const db2 = makeDb();
  db2.store.set("SubAccount/s2", { agency_id: "A" });
  let called = false;
  const r = await createLifecycle({ db: db2, purgeRecordingMedia: async () => { called = true; } }).purgeSubAccount("s2");
  assert.strictEqual(called, false);
  assert.strictEqual(r.complete, true);
  assert.ok(!db2.store.has("SubAccount/s2"));
});

test("the audio purge pages through every recording and stops at its time budget; the next run carries on", async () => {
  const db = makeDb();
  seedSub(db, { lifecycle_status: "pending_deletion", purge_at: new Date(NOW - DAY).toISOString() });
  const id = (i) => `RE${String(i).padStart(4, "0")}`;
  for (let i = 1; i <= 450; i++) db.store.set(`CallRecording/${id(i)}`, { sub_account_id: "s1", status: "completed" });
  let t = 0;
  const calls = [];
  const purge = fakePurge({ calls });
  const lifecycle = createLifecycle({
    db, clock: () => NOW, timer: () => t,
    // every page "takes" 300 s of the 400 s budget
    purgeRecordingMedia: async (accountId, docs, opts) => { const r = await purge(accountId, docs, opts); t += 300000; return r; },
  });
  let out = await lifecycle.purgeSubAccount("s1");
  assert.strictEqual(out.complete, false);
  assert.deepStrictEqual(calls.map((c) => c.ids.length), [200, 200], "two pages, then out of time");
  assert.strictEqual(recIds(db).length, 50);
  assert.ok(db.store.has("TwilioCredentials/t1"));
  assert.strictEqual(events(db, "sub_account.purge_pending")[0].data.recording_audio.more_not_checked, true);

  t = 0;
  out = await lifecycle.purgeSubAccount("s1");
  assert.strictEqual(out.complete, true);
  assert.deepStrictEqual(recIds(db), []);
  assert.ok(!db.store.has("TwilioCredentials/t1"));
  assert.ok(!db.store.has("SubAccount/s1"));
});

test("hundreds of recordings on legal hold never block the ones behind them (startAfter paging)", async () => {
  // media purge path
  const db = makeDb();
  seedSub(db);
  for (let i = 1; i <= 450; i++) db.store.set(`CallRecording/H${String(i).padStart(4, "0")}`, { sub_account_id: "s1", legal_hold: true });
  for (let i = 1; i <= 5; i++) db.store.set(`CallRecording/Z${i}`, { sub_account_id: "s1", status: "completed" });
  let out = await createLifecycle({ db, clock: () => NOW, purgeRecordingMedia: fakePurge() }).purgeSubAccount("s1");
  assert.strictEqual(out.complete, true);
  assert.strictEqual(recIds(db).length, 450);
  assert.ok(recIds(db).every((x) => x.startsWith("H")));
  assert.ok(!db.store.has("TwilioCredentials/t1"), "only held recordings left: the credentials can go");

  // no media purge configured: the plain deleteWhere path (keep = legal hold) pages past 300+ held docs too
  const db2 = makeDb();
  seedSub(db2);
  for (let i = 1; i <= 350; i++) db2.store.set(`CallRecording/H${String(i).padStart(4, "0")}`, { sub_account_id: "s1", legal_hold: true });
  for (let i = 1; i <= 5; i++) db2.store.set(`CallRecording/Z${i}`, { sub_account_id: "s1", status: "completed" });
  out = await createLifecycle({ db: db2, clock: () => NOW, purgeRecordingMedia: null }).purgeSubAccount("s1");
  assert.strictEqual(out.complete, true);
  assert.strictEqual(recIds(db2).length, 350);
  assert.ok(recIds(db2).every((x) => x.startsWith("H")));
});

test(`after ${RECORDING_PURGE_GIVE_UP_DAYS} days of failures the purge gives up on the audio, logs where it is, and finishes`, async () => {
  const db = makeDb();
  seedSub(db, { lifecycle_status: "pending_deletion", purge_at: new Date(NOW - 40 * DAY).toISOString() });
  db.store.set("CallRecording/RE1", { sub_account_id: "s1", status: "completed" });
  db.store.set("CallRecording/RE2", { sub_account_id: "s1", status: "completed", legal_hold: true });
  let clock = NOW;
  const lifecycle = createLifecycle({ db, clock: () => clock, purgeRecordingMedia: fakePurge({ failing: new Set(["RE1"]) }) });
  await lifecycle.tick(clock);
  assert.ok(db.store.has("SubAccount/s1"));
  clock += (RECORDING_PURGE_GIVE_UP_DAYS - 1) * DAY;
  assert.strictEqual((await lifecycle.tick(clock)).sub_accounts_purge_pending, 1, "still retrying");
  clock += DAY;
  const tick = await lifecycle.tick(clock);
  assert.strictEqual(tick.sub_accounts_purged, 1);
  assert.deepStrictEqual(recIds(db), ["RE2"], "the held recording still survives");
  assert.ok(!db.store.has("TwilioCredentials/t1"));
  assert.ok(!db.store.has("SubAccount/s1"));
  const [gaveUp] = events(db, "sub_account.recording_audio_abandoned");
  assert.deepStrictEqual([gaveUp.data.recordings, gaveUp.data.twilio_account_sids], [1, ["AC1"]]);
});

test("agency purge: a sub-account whose audio isn't deleted yet is left pending and finished by a later tick", async () => {
  const db = makeDb();
  seedSub(db); // active sub-account of agency A
  db.store.set("Agency/A", { name: "A" });
  db.store.set("CallRecording/RE1", { sub_account_id: "s1", status: "completed" });
  const failing = new Set(["RE1"]);
  let clock = NOW;
  const lifecycle = createLifecycle({ db, clock: () => clock, purgeRecordingMedia: fakePurge({ failing }) });
  const out = await lifecycle.purgeAgency("A");
  assert.strictEqual(out.sub_accounts_pending, 1);
  assert.ok(!db.store.has("Agency/A"));
  assert.strictEqual(db.store.get("SubAccount/s1").lifecycle_status, "pending_deletion");
  failing.clear();
  clock += DAY;
  assert.strictEqual((await lifecycle.tick(clock)).sub_accounts_purged, 1);
  assert.deepStrictEqual(recIds(db), []);
  assert.ok(!db.store.has("SubAccount/s1"));
  assert.ok(!db.store.has("TwilioCredentials/t1"));
});
