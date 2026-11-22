/**
 * Bulk send schedules (GoHighLevel "Send all at once / at scheduled time / in drip mode"):
 *   schedule maths in the sub-account's time zone (IST, DST zones), weekdays, daily windows, batch boundaries, the DLT
 *   promotional hours; the scheduler sending one batch per run, skipping disallowed days / hours, finishing when all are
 *   processed; idempotency (lease, a crash mid-batch, no double sends); consent; DND / dedupe; per-batch stats; the
 *   wallet; pause / resume / editing a paused schedule; scheduled / drip tag jobs (bulkJobs).
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

const sent = { sms: [], email: [] };
const ctl = { failWallet: Infinity, smsCount: 0 };
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
{ const hooks = require("../src/billing/hooks.js"); hooks.checkCanSend = async () => {}; hooks.checkNotLocked = async () => {}; }
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", {
  getEmailSettingsDoc: async () => ({}),
  getTwilioCredDoc: async () => ({ account_sid: "AC1", auth_token: "t", default_number: "+15550000000", assigned_numbers: ["+15550000000", "+15550000001"] }),
});
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => ({ provider: "gmail" }),
  sendFromMailbox: async (mb, m) => { sent.email.push(m); return { from: "owner@x.com", provider: "gmail", id: `m${sent.email.length}` }; },
});
stub("../src/twilioMessaging.js", {
  deliverSms: async (sub, msg) => {
    if (ctl.smsCount >= ctl.failWallet) {
      const e = new Error("Wallet balance is too low, so sending is paused. Add funds in Settings → Billing → Wallet.");
      e.code = "resource-exhausted";
      throw e;
    }
    ctl.smsCount++;
    sent.sms.push({ sub, ...msg });
    return { sid: `SM${sent.sms.length}`, status: "queued", formattedTo: msg.to, isWhatsApp: false };
  },
});

const S = require("../src/lib/bulkSchedule");
const bulk = require("../src/bulkMessaging");
const jobs = require("../src/bulkJobs");
const tracking = require("../src/tracking");
const smsWebhooks = require("../src/smsWebhooks");

const owner = { uid: "owner", profile: { email: "owner@x.com", role: "agency_owner", display_name: "Olivia Owner" } };
const run = (data) => bulk.createBulkAction({ accountId: "s1", caller: owner, data: { action_name: "Diwali offer", consent: true, ...data }, tokenEmail: "owner@x.com" });
const action = (id) => store.get(`BulkAction/${id}`);
const recs = (id) => [...store.entries()].filter(([k, v]) => k.startsWith("CampaignRecipient/") && v.campaign_id === id).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const T = (s) => Date.parse(s);
const IST = "Asia/Kolkata";

function seed(n = 5, { timezone = IST } = {}) {
  store.clear(); sent.sms.length = 0; sent.email.length = 0; ctl.failWallet = Infinity; ctl.smsCount = 0;
  store.set("SubAccount/s1", { agency_id: "ag1", timezone });
  store.set("Users/owner", { email: "owner@x.com", display_name: "Olivia Owner", status: "active", agency_id: "ag1", role: "agency_owner" });
  for (let i = 1; i <= n; i++) store.set(`Contact/c${i}`, { sub_account_id: "s1", first_name: `Name${i}`, last_name: "L", email: `c${i}@x.com`, phone: `+91987650${1000 + i}`, tags: [] });
}
const ids = (n) => Array.from({ length: n }, (_, i) => `c${i + 1}`);
const at = (t, iso) => t.mock.timers.setTime(T(iso));

// ---- schedule maths -----------------------------------------------------------------------------------------------

test("start times are wall-clock in the sub-account's zone (IST), labelled IST", () => {
  const now = T("2026-11-22T00:00:00Z");
  const s = S.normalizeSchedule({ mode: "scheduled", start_local: "2026-11-25T10:30" }, { tz: IST, now });
  assert.strictEqual(s.start_at, "2026-11-25T05:00:00.000Z");
  assert.strictEqual(s.tz, IST);
  assert.strictEqual(S.zoneLabel(IST), "IST");
  assert.strictEqual(S.describeSchedule(s), "Send at Nov 25, 2026, 10:30 AM IST");
  // an ISO instant is taken as it is
  assert.strictEqual(S.normalizeSchedule({ mode: "scheduled", start_at: "2026-11-25T05:00:00.000Z" }, { tz: "America/New_York", now }).start_at, "2026-11-25T05:00:00.000Z");
  assert.strictEqual(S.resolveTimeZone("Asia/Calcutta"), IST);
  assert.strictEqual(S.resolveTimeZone("Not/AZone", "Europe/London"), "Europe/London");
  assert.strictEqual(S.resolveTimeZone(undefined, ""), IST, "nothing set: the product's home zone");
});

test("drip plan: weekdays + daily window in IST - batches skip evenings and the weekend; batch boundaries", () => {
  const now = T("2026-11-27T09:00:00Z"); // Fri 14:30 IST
  const s = S.normalizeSchedule({ mode: "drip", start_local: "2026-11-27T15:00", batch_size: 100, interval: { value: 2, unit: "hours" }, days: [1, 2, 3, 4, 5], window: { start: "09:00", end: "17:00" } }, { tz: IST, now });
  const plan = S.planBatches(s, 1000, { now });
  assert.strictEqual(plan.batches, 10);
  const ist = plan.runs.map((ms) => S.formatAt(ms, IST));
  assert.deepStrictEqual(ist.slice(0, 6), [
    "Nov 27, 2026, 3:00 PM IST", // Fri
    "Nov 30, 2026, 9:00 AM IST", // 17:00 Fri is outside the window; Sat / Sun are not allowed -> Mon 09:00
    "Nov 30, 2026, 11:00 AM IST", "Nov 30, 2026, 1:00 PM IST", "Nov 30, 2026, 3:00 PM IST",
    "Dec 1, 2026, 9:00 AM IST",
  ]);
  assert.strictEqual(S.formatAt(plan.lastAt, IST), "Dec 2, 2026, 9:00 AM IST");
  for (const ms of plan.runs) assert.ok(S.isAllowed(s, ms));
  assert.ok(!S.isAllowed(s, T("2026-11-28T05:00:00Z")), "Saturday");
  assert.ok(!S.isAllowed(s, T("2026-11-27T11:30:00Z")), "17:00 IST is the end (exclusive)");
  // batch boundaries
  assert.deepStrictEqual([S.batchCount(1000, 100), S.batchCount(1001, 100), S.batchCount(100, 100), S.batchCount(1, 100), S.batchCount(0, 100)], [10, 11, 1, 1, 0]);
  assert.strictEqual(S.planBatches(s, 100, { now }).runs.length, 1);
  assert.deepStrictEqual(S.planBatches({ mode: "now", tz: IST }, 5, { now }).runs, [now]);
  assert.strictEqual(S.describeSchedule(s), "Drip: 100 every 2 hours, Mon-Fri, 09:00-17:00 (IST), from Nov 27, 2026, 3:00 PM IST");

  // "every day at 10:00, weekdays only": the weekend batches move to Monday 10:00 (same local time), not midnight;
  // a start on a Saturday begins Monday at that time
  const daily = S.normalizeSchedule({ mode: "drip", start_local: "2026-12-03T10:00", batch_size: 10, interval: { value: 1, unit: "days" }, days: [1, 2, 3, 4, 5] }, { tz: IST, now });
  assert.deepStrictEqual(S.planBatches(daily, 40, { now }).runs.map((ms) => S.formatAt(ms, IST)), ["Dec 3, 2026, 10:00 AM IST", "Dec 4, 2026, 10:00 AM IST", "Dec 7, 2026, 10:00 AM IST", "Dec 8, 2026, 10:00 AM IST"]);
  const sat = S.normalizeSchedule({ mode: "drip", start_local: "2026-11-28T11:15", batch_size: 10, interval: { value: 1, unit: "days" }, days: [1, 2, 3, 4, 5], window: { start: "09:00", end: "17:00" } }, { tz: IST, now });
  assert.strictEqual(S.formatAt(S.firstRunAt(sat, now), IST), "Nov 30, 2026, 11:15 AM IST");
  // ...but a run that finds itself outside the days goes at the earliest allowed moment
  assert.strictEqual(S.formatAt(S.nextAllowedAt(sat, T("2026-11-28T05:45:00Z")), IST), "Nov 30, 2026, 9:00 AM IST");
});

test("DST zones: 'every N days' keeps the local time across the change; hours are exact", () => {
  const ny = "America/New_York";
  const spring = S.normalizeSchedule({ mode: "drip", start_local: "2026-03-07T09:00", batch_size: 1, interval: { value: 1, unit: "days" } }, { tz: ny, now: T("2026-03-01T00:00:00Z") });
  assert.strictEqual(spring.start_at, "2026-03-07T14:00:00.000Z"); // EST
  const runs = S.planBatches(spring, 3, { now: T("2026-03-01T00:00:00Z") }).runs.map((ms) => new Date(ms).toISOString());
  assert.deepStrictEqual(runs, ["2026-03-07T14:00:00.000Z", "2026-03-08T13:00:00.000Z", "2026-03-09T13:00:00.000Z"]); // 09:00 EST, 09:00 EDT, 09:00 EDT
  const fall = S.normalizeSchedule({ mode: "drip", start_local: "2026-10-31T09:00", batch_size: 1, interval: { value: 1, unit: "days" } }, { tz: ny, now: T("2026-10-01T00:00:00Z") });
  assert.deepStrictEqual(S.planBatches(fall, 2, { now: T("2026-10-01T00:00:00Z") }).runs.map((ms) => new Date(ms).toISOString()), ["2026-10-31T13:00:00.000Z", "2026-11-01T14:00:00.000Z"]);
  // hours are real hours: 01:00 EST + 1h = 03:00 EDT (02:00 does not exist that night)
  assert.strictEqual(S.addInterval(T("2026-03-08T06:00:00Z"), { value: 1, unit: "hours" }, ny), T("2026-03-08T07:00:00Z"));
  // a start inside the spring-forward gap still lands on a real instant within the hour
  const gap = S.parseStart("2026-03-08T02:30", ny);
  assert.ok(Math.abs(gap - T("2026-03-08T07:30:00Z")) <= 3600000, new Date(gap).toISOString());
  // a London window 09:00-17:00 follows BST
  const ldn = S.normalizeSchedule({ mode: "drip", start_local: "2026-03-27T09:00", batch_size: 1, interval: { value: 1, unit: "days" }, window: { start: "09:00", end: "17:00" } }, { tz: "Europe/London", now: T("2026-03-20T00:00:00Z") });
  assert.ok(S.isAllowed(ldn, T("2026-03-27T09:00:00Z")), "09:00 GMT");
  assert.ok(!S.isAllowed(ldn, T("2026-03-30T07:30:00Z")), "08:30 BST is before the window");
  assert.ok(S.isAllowed(ldn, T("2026-03-30T08:00:00Z")), "09:00 BST");
});

test("schedule validation: modes, start, batch, repeat, weekdays, window", () => {
  const now = T("2026-11-22T06:00:00Z");
  const bad = (input, re) => assert.throws(() => S.normalizeSchedule(input, { tz: IST, now }), (e) => e instanceof S.ScheduleError && e.code === "invalid-argument" && re.test(e.message), JSON.stringify(input));
  const drip = { mode: "drip", start_local: "2026-11-23T10:00", batch_size: 50, interval: { value: 1, unit: "hours" } };
  bad({ mode: "weekly" }, /Mode must be/);
  bad({ mode: "scheduled" }, /Pick the date and time/);
  bad({ mode: "scheduled", start_local: "2026-11-22T11:00" }, /in the future/); // 11:00 IST = 05:30Z, before now
  bad({ mode: "scheduled", start_local: "2028-01-01T10:00" }, /more than a year/);
  bad({ mode: "scheduled", start_local: "2026-02-30T10:00" }, /Pick the date and time/);
  bad({ ...drip, start_local: "2026-11-21T10:00" }, /in the past/);
  bad({ ...drip, start_local: "not a date" }, /not valid/);
  for (const b of [0, 10001, 1.5, "x"]) bad({ ...drip, batch_size: b }, /Batch quantity/);
  for (const v of [0, 1000, 2.5]) bad({ ...drip, interval: { value: v, unit: "hours" } }, /Repeat after must be a whole number/);
  bad({ ...drip, interval: { value: 1, unit: "weeks" } }, /minutes, hours or days/);
  bad({ ...drip, days: [] }, /at least one day/);
  bad({ ...drip, window: { start: "09:00" } }, /both the start and the end/);
  bad({ ...drip, window: { start: "18:00", end: "09:00" } }, /end after it starts/);
  bad({ ...drip, window: { start: "9am", end: "17:00" } }, /look like 09:00/);
  // fine
  assert.deepStrictEqual(S.normalizeSchedule({ ...drip, window: { start: "", end: "" } }, { tz: IST, now }).window, null);
  assert.deepStrictEqual(S.normalizeSchedule({ ...drip, window: { start: "00:00", end: "24:00" } }, { tz: IST, now }).window, null, "the whole day = no window");
  assert.deepStrictEqual(S.normalizeSchedule({ ...drip, window: { start: "9:00", end: "24:00" } }, { tz: IST, now }).window, { start: "09:00", end: "24:00" });
  assert.deepStrictEqual(S.normalizeSchedule({ ...drip, days: [5, 1, 1, 9, 3] }, { tz: IST, now }).days, [1, 3, 5]);
  assert.deepStrictEqual(S.normalizeSchedule({ mode: "now" }, { tz: IST, now }), { mode: "now", tz: IST, start_at: null, batch_size: null, interval: null, days: [0, 1, 2, 3, 4, 5, 6], window: null });
  // the older delivery payload is still understood
  const legacy = S.normalizeSchedule({ mode: "drip", batch_quantity: 10, repeat_after: 5, repeat_unit: "minutes", send_on_days: [1, 2], window_start: "09:00", window_end: "17:00" }, { tz: IST, now });
  assert.deepStrictEqual([legacy.batch_size, legacy.interval, legacy.days, legacy.window], [10, { value: 5, unit: "minutes" }, [1, 2], { start: "09:00", end: "17:00" }]);
  assert.strictEqual(legacy.start_at, new Date(now).toISOString(), "no start: now");
  // editing a paused job may keep a start that has passed
  assert.ok(S.normalizeSchedule({ ...drip, start_local: "2026-11-01T10:00" }, { tz: IST, now, editing: true }));
});

test("DLT promotional hours (10:00-21:00 IST) gate every mode and combine with the drip window", () => {
  const now = T("2026-11-22T16:00:00Z"); // 21:30 IST
  const s = { ...S.normalizeSchedule({ mode: "now" }, { tz: IST, now }), dlt_window: S.DLT_WINDOW };
  assert.ok(!S.isAllowed(s, now));
  assert.strictEqual(new Date(S.firstRunAt(s, now)).toISOString(), "2026-11-23T04:30:00.000Z"); // 10:00 IST next day
  const d = { ...S.normalizeSchedule({ mode: "drip", start_local: "2026-11-23T08:00", batch_size: 5, interval: { value: 30, unit: "minutes" }, window: { start: "20:00", end: "23:00" } }, { tz: IST, now }), dlt_window: S.DLT_WINDOW };
  assert.strictEqual(S.formatAt(S.firstRunAt(d, now), IST), "Nov 23, 2026, 8:00 PM IST");
  assert.deepStrictEqual(S.planBatches(d, 15, { now }).runs.map((ms) => S.formatAt(ms, IST)), ["Nov 23, 2026, 8:00 PM IST", "Nov 23, 2026, 8:30 PM IST", "Nov 24, 2026, 8:00 PM IST"]);
  const never = { ...S.normalizeSchedule({ mode: "drip", start_local: "2026-11-23T06:00", batch_size: 5, interval: { value: 1, unit: "hours" }, window: { start: "06:00", end: "09:00" } }, { tz: IST, now }), dlt_window: S.DLT_WINDOW };
  assert.strictEqual(S.windowsOverlap(never, now), false);
  assert.strictEqual(S.windowsOverlap(d, now), true);
});

// ---- the scheduler ------------------------------------------------------------------------------------------------

test("drip in IST end to end: one batch per scheduler run at its slot, weekend and evening skipped, then completed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T("2026-11-27T09:20:00Z") }); // Fri 14:50 IST
  seed(5);
  const res = await run({
    channel: "sms", message: "Hi {{first_name}}", contactIds: ids(5),
    schedule: { mode: "drip", start_local: "2026-11-27T15:00", batch_size: 2, interval: { value: 2, unit: "hours" }, days: [1, 2, 3, 4, 5], window: { start: "09:00", end: "17:00" } },
  });
  assert.strictEqual(res.status, "scheduled");
  assert.strictEqual(res.batches, 3);
  assert.strictEqual(res.timezone, IST);
  let a = action(res.actionId);
  assert.strictEqual(a.next_run_at, "2026-11-27T09:30:00.000Z");
  assert.deepStrictEqual(a.schedule, { mode: "drip", tz: IST, start_at: "2026-11-27T09:30:00.000Z", batch_size: 2, interval: { value: 2, unit: "hours" }, days: [1, 2, 3, 4, 5], window: { start: "09:00", end: "17:00" } });
  assert.strictEqual(await bulk.handlers.scheduler(), 0, "not due yet");

  at(t, "2026-11-27T09:30:00Z"); // 15:00 IST
  assert.strictEqual(await bulk.handlers.scheduler(), 1);
  assert.strictEqual(sent.sms.length, 2);
  a = action(res.actionId);
  assert.strictEqual(a.status, "in_progress");
  assert.strictEqual(a.batch_progress.current, 1);
  assert.strictEqual(a.batch_progress.open, false);
  assert.strictEqual(a.next_run_at, "2026-11-30T03:30:00.000Z", "Mon 09:00 IST: 17:00 Fri and the weekend are skipped");
  assert.strictEqual(await bulk.handlers.scheduler(), 0, "one batch per slot");

  at(t, "2026-11-28T05:00:00Z"); // Saturday 10:30 IST: 'run now' cannot send on a day that is not allowed
  await bulk.applyControl(res.actionId, "s1", "run_now");
  const sat = await bulk.processBulkAction(res.actionId);
  assert.strictEqual(sat.deferredUntil, "2026-11-30T03:30:00.000Z");
  assert.strictEqual(sent.sms.length, 2);

  at(t, "2026-11-30T03:30:00Z");
  await bulk.handlers.scheduler();
  assert.strictEqual(sent.sms.length, 4);
  assert.strictEqual(action(res.actionId).next_run_at, "2026-11-30T05:30:00.000Z"); // 11:00 IST
  at(t, "2026-11-30T05:30:00Z");
  await bulk.handlers.scheduler();
  a = action(res.actionId);
  assert.strictEqual(sent.sms.length, 5);
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(a.next_run_at, null);
  assert.strictEqual(new Set(sent.sms.map((m) => m.to)).size, 5, "every contact exactly once");
  const batches = [1, 2, 3].map((n) => store.get(`BulkActionBatch/${res.actionId}_b${n}`));
  assert.deepStrictEqual(batches.map((b) => [b.n, b.size, b.sent, b.failed, b.skipped]), [[1, 2, 2, 0, 0], [2, 2, 2, 0, 0], [3, 1, 1, 0, 0]]);
  assert.deepStrictEqual(batches.map((b) => b.slot_at), ["2026-11-27T09:30:00.000Z", "2026-11-30T03:30:00.000Z", "2026-11-30T05:30:00.000Z"]);
  assert.ok(batches.every((b) => b.finished_at && b.sub_account_id === "s1" && b.bulk_action_id === res.actionId));
  assert.deepStrictEqual(recs(res.actionId).map((r) => r.batch).sort(), [1, 1, 2, 2, 3]);
  assert.ok(store.get(`AuditLog/${res.actionId}_finished`), "finished audit entry");
});

test("idempotent: a worker that dies mid-batch - the same batch continues, nobody gets two messages", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T("2026-11-23T06:00:00Z") });
  seed(6);
  const res = await run({ channel: "sms", message: "Hi", contactIds: ids(6), schedule: { mode: "drip", start_local: "2026-11-23T11:30", batch_size: 3, interval: { value: 1, unit: "hours" } } });
  assert.strictEqual(res.status, "in_progress");
  // run 1 opens batch 1 and stamps its rows, then runs out of time before sending (budget 0)
  const first = await bulk.processBulkAction(res.actionId, { budgetMs: 0 });
  assert.strictEqual(first.completed, false);
  let a = action(res.actionId);
  assert.deepStrictEqual([a.batch_progress.current, a.batch_progress.open, a.batch_progress.stamped], [1, true, 3]);
  assert.strictEqual(recs(res.actionId).filter((r) => r.batch === 1).length, 3);
  // ...a second worker picks it up, starts sending one row and dies: its lease is still held
  const [dying] = recs(res.actionId).filter((r) => r.batch === 1);
  store.set(`CampaignRecipient/${dying.id}`, { ...dying, status: "sending" });
  store.set(`BulkAction/${res.actionId}`, { ...action(res.actionId), next_run_at: "2026-11-23T05:59:00.000Z", lease_until: "2026-11-23T06:09:00.000Z" });
  assert.strictEqual((await bulk.processBulkAction(res.actionId)).processed, false, "the lease keeps other workers out");
  // lease expired: the next run finishes the SAME batch (no new batch opened, the 'sending' row is failed, not resent)
  at(t, "2026-11-23T06:10:00Z");
  const again = await bulk.processBulkAction(res.actionId);
  assert.strictEqual(again.batch, 1);
  a = action(res.actionId);
  assert.deepStrictEqual([a.batch_progress.current, a.batch_progress.open], [1, false]);
  assert.strictEqual(sent.sms.length, 2);
  assert.strictEqual(store.get(`CampaignRecipient/${dying.id}`).status, "failed");
  assert.strictEqual(a.stats.failed, 1);
  assert.strictEqual(store.get(`BulkActionBatch/${res.actionId}_b1`).failed, 1);
  assert.strictEqual(store.get(`BulkActionBatch/${res.actionId}_b1`).sent, 2);
  // a repeated run changes nothing until the next slot (06:00Z + 1h)
  assert.strictEqual((await bulk.processBulkAction(res.actionId)).processed, false);
  assert.strictEqual(a.next_run_at, "2026-11-23T07:00:00.000Z");
  at(t, "2026-11-23T07:00:00Z");
  const last = await bulk.processBulkAction(res.actionId);
  assert.strictEqual(last.completed, true);
  assert.strictEqual(sent.sms.length, 5);
  assert.strictEqual(new Set(sent.sms.map((m) => m.to)).size, 5);
  assert.ok(sent.sms.every((m) => /^bulk:[^:]+:[^:]+$/.test(m.originKey)), "one prepay key per recipient");
  assert.strictEqual(new Set(sent.sms.map((m) => m.originKey)).size, 5);
});

test("consent: required to send, recorded with who and when on the BulkAction and in the audit log; action name required", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T("2026-11-23T06:00:00Z") });
  seed(2);
  const data = { channel: "sms", message: "Hi", contactIds: ids(2) };
  await assert.rejects(run({ ...data, consent: false }), (e) => e.code === "failed-precondition" && /consented/.test(e.message));
  await assert.rejects(run({ ...data, consent: "yes" }), (e) => e.code === "failed-precondition");
  await assert.rejects(run({ ...data, action_name: "   " }), (e) => e.code === "invalid-argument" && /name/.test(e.message));
  await assert.rejects(run({ ...data, action_name: "x".repeat(257) }), /too long \(max 256/);
  assert.strictEqual([...store.keys()].filter((k) => k.startsWith("BulkAction/")).length, 0, "nothing created");
  const res = await run({ ...data, action_name: "  Diwali   offer  " + "y".repeat(10) });
  const a = action(res.actionId);
  assert.strictEqual(a.title, `Diwali offer ${"y".repeat(10)}`);
  assert.deepStrictEqual(a.consent, { confirmed: true, statement: bulk.CONSENT_STATEMENT, by: { uid: "owner", name: "Olivia Owner", email: "owner@x.com" }, at: "2026-11-23T06:00:00.000Z" });
  const audit = store.get(`AuditLog/${res.actionId}_started`);
  assert.match(audit.summary, /started "Diwali offer y+" \(2 contacts\); consent to contact confirmed/);
  assert.deepStrictEqual(audit.metadata.consent, { confirmed_by: "owner@x.com", confirmed_by_uid: "owner", confirmed_at: "2026-11-23T06:00:00.000Z" });
  assert.strictEqual(audit.actor_uid, "owner");
});

test("DND / opt-out, invalid and duplicate numbers and emails are skipped with reasons; the sender must be our number", async () => {
  seed(3);
  store.set("Contact/long", { sub_account_id: "s1", first_name: "L", phone: "+91 98765 01001 99999" });
  store.set("Contact/dupe", { sub_account_id: "s1", first_name: "D", phone: "098765 01001", email: "C1@X.COM" }); // c1's number and email
  store.set("Contact/optout", { sub_account_id: "s1", first_name: "O", phone: "+919000000001", email: "o@x.com", dnd_settings: { email: true, sms: true } });
  const sms = await run({ channel: "sms", message: "Hi", contactIds: [...ids(3), "long", "dupe", "optout"] });
  assert.deepStrictEqual([sms.eligible, sms.skippedBy], [3, { invalid_phone: 1, duplicate_address: 1, dnd_sms: 1 }]);
  assert.deepStrictEqual(action(sms.actionId).errors.map((e) => e.reason).sort(), ["Duplicate address", "Invalid phone number", "SMS Do Not Disturb"]);
  const email = await run({ channel: "email", subject: "S", body: "B", contactIds: [...ids(3), "dupe", "optout"] });
  assert.deepStrictEqual([email.eligible, email.skippedBy], [3, { duplicate_address: 1, unsubscribed_or_dnd_email: 1 }]);
  await assert.rejects(run({ channel: "sms", message: "Hi", from_number: "+15559999999", contactIds: ids(2) }), (e) => e.code === "permission-denied" && /not assigned/.test(e.message));
  const ok = await run({ channel: "sms", message: "Hi", from_number: "+1 555 000 0001", contactIds: ids(1) });
  await bulk.processBulkAction(ok.actionId);
  assert.strictEqual(sent.sms.at(-1).from, "+1 555 000 0001");
});

test("per-batch stats: deliveries, replies and email clicks are credited to the batch that sent them", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T("2026-11-23T06:00:00Z") });
  seed(4);
  const res = await run({ channel: "sms", message: "Hi", contactIds: ids(4), schedule: { mode: "drip", start_local: "2026-11-23T11:30", batch_size: 2, interval: { value: 10, unit: "minutes" } } });
  await bulk.processBulkAction(res.actionId);
  const [r1, r2] = recs(res.actionId).filter((r) => r.batch === 1);
  const act = (r) => ({ bulk_recipient_id: r.id, bulk_action_id: res.actionId });
  await smsWebhooks.recordBulkDelivery(act(r1), "delivered");
  await smsWebhooks.recordBulkDelivery(act(r1), "delivered"); // duplicate webhook
  await smsWebhooks.recordBulkDelivery(act(r2), "undelivered", "30003");
  await smsWebhooks.recordBulkReply({ accountId: "s1", contactId: r1.contact_id, channel: "sms", now: Date.now() + 60000 });
  const b1 = store.get(`BulkActionBatch/${res.actionId}_b1`);
  assert.deepStrictEqual([b1.sent, b1.delivered, b1.undelivered, b1.replied], [2, 1, 1, 1]);
  const st = action(res.actionId).stats;
  assert.deepStrictEqual([st.sent, st.delivered, st.undelivered, st.replied], [2, 1, 1, 1]);

  // email drip: a click lands on the batch too
  seed(2);
  const em = await run({ channel: "email", subject: "Hi", body: "Visit https://shop.example.com", contactIds: ids(2), schedule: { mode: "drip", start_local: "2026-11-23T11:30", batch_size: 1, interval: { value: 1, unit: "hours" } } });
  await bulk.processBulkAction(em.actionId);
  const [er] = recs(em.actionId).filter((r) => r.status === "sent");
  const call = (fn, path) => new Promise((resolve) => {
    const r = { headers: {}, statusCode: 200 };
    r.status = (c) => { r.statusCode = c; return r; }; r.set = () => r; r.redirect = (c, u) => { r.location = u; resolve(r); }; r.send = (b) => { r.body = b; resolve(r); }; r.end = r.send;
    fn({ method: "GET", path, query: {}, get: () => "Mozilla/5.0", body: {} }, r);
  });
  await call(tracking.handlers.trackClick, `/${er.id}/0`);
  const eb = store.get(`BulkActionBatch/${em.actionId}_b1`);
  assert.deepStrictEqual([eb.sent, eb.clicked, eb.opened], [1, 1, 1]);
  assert.deepStrictEqual([action(em.actionId).stats.clicked, action(em.actionId).stats.opened], [1, 1]);
});

test("an empty wallet pauses the send (nothing lost, nothing charged twice); Resume carries on", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T("2026-11-23T06:00:00Z") });
  seed(7);
  ctl.failWallet = 3;
  const res = await run({ channel: "sms", message: "Hi", contactIds: ids(7) });
  const out = await bulk.processBulkAction(res.actionId);
  assert.strictEqual(out.wallet, true);
  let a = action(res.actionId);
  assert.deepStrictEqual([a.status, a.paused_reason, a.lease_until], ["paused", "wallet", null]);
  assert.match(a.last_error, /Wallet balance is too low/);
  assert.strictEqual(a.stats.failed, 0, "not failed: waiting for a top-up");
  const pending = recs(res.actionId).filter((r) => r.status === "pending").length;
  assert.strictEqual(pending + 3, 7);
  assert.strictEqual(recs(res.actionId).filter((r) => r.status === "sending").length, 0);
  ctl.failWallet = Infinity;
  await bulk.applyControl(res.actionId, "s1", "resume");
  a = action(res.actionId);
  assert.deepStrictEqual([a.status, a.paused_reason, a.last_error], ["in_progress", null, null]);
  await bulk.processBulkAction(res.actionId);
  assert.strictEqual(action(res.actionId).status, "completed");
  assert.strictEqual(new Set(sent.sms.map((m) => m.to)).size, 7);
  assert.strictEqual(sent.sms.length, 7);
});

test("editing the schedule of a paused drip job: new batch size and interval, total re-planned, audited; Resume follows it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T("2026-11-23T06:00:00Z") });
  seed(6);
  const res = await run({ channel: "sms", message: "Hi", contactIds: ids(6), schedule: { mode: "drip", start_local: "2026-11-23T11:30", batch_size: 2, interval: { value: 1, unit: "days" } } });
  await bulk.processBulkAction(res.actionId); // batch 1: 2 sent
  assert.strictEqual(action(res.actionId).batch_progress.total, 3);
  const edit = { schedule: { mode: "drip", start_local: "2026-11-23T11:30", batch_size: 1, interval: { value: 30, unit: "minutes" }, days: [0, 1, 2, 3, 4, 5, 6] } };
  await assert.rejects(bulk.applyControl(res.actionId, "s1", "update_schedule", { data: edit }), /Pause the action/);
  await bulk.applyControl(res.actionId, "s1", "pause");
  await assert.rejects(bulk.applyControl(res.actionId, "s1", "update_schedule", { data: { schedule: { ...edit.schedule, batch_size: 0 } } }), /Batch quantity/);
  await bulk.applyControl(res.actionId, "s1", "update_schedule", { data: edit, actor: { uid: "owner", email: "owner@x.com" } });
  let a = action(res.actionId);
  assert.strictEqual(a.status, "paused", "stays paused");
  assert.deepStrictEqual([a.schedule.batch_size, a.schedule.interval], [1, { value: 30, unit: "minutes" }]);
  assert.strictEqual(a.batch_progress.total, 5, "1 batch done + 4 single-contact batches");
  assert.match(a.params.schedule, /Drip: 1 every 30 minutes/);
  const auditEntry = [...store.entries()].find(([k, v]) => k.startsWith("AuditLog/") && v.action === "bulk_action.schedule_updated");
  assert.ok(auditEntry && /changed the schedule of "Diwali offer"/.test(auditEntry[1].summary));
  await bulk.applyControl(res.actionId, "s1", "resume");
  a = action(res.actionId);
  assert.strictEqual(a.status, "in_progress");
  assert.strictEqual(a.next_run_at, "2026-11-23T06:30:00.000Z", "slot of batch 1 + 30 minutes");
  for (const time of ["2026-11-23T06:30:00Z", "2026-11-23T07:00:00Z", "2026-11-23T07:30:00Z", "2026-11-23T08:00:00Z"]) {
    at(t, time);
    await bulk.handlers.scheduler();
  }
  a = action(res.actionId);
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(a.batch_progress.current, 5);
  assert.strictEqual(sent.sms.length, 6);
});

test("scheduled mode: waits as 'scheduled' for the sub-account's local time, then sends everything", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T("2026-11-23T06:00:00Z") });
  seed(3);
  const res = await run({ channel: "sms", message: "Hi", contactIds: ids(3), schedule: { mode: "scheduled", start_local: "2026-11-24T10:00" } });
  assert.deepStrictEqual([res.status, res.next_run_at], ["scheduled", "2026-11-24T04:30:00.000Z"]);
  assert.strictEqual(action(res.actionId).scheduled_at, "2026-11-24T04:30:00.000Z");
  assert.strictEqual(await bulk.handlers.scheduler(), 0);
  await bulk.applyControl(res.actionId, "s1", "pause");
  await bulk.applyControl(res.actionId, "s1", "resume");
  assert.deepStrictEqual([action(res.actionId).status, action(res.actionId).next_run_at], ["scheduled", "2026-11-24T04:30:00.000Z"], "a paused schedule resumes as scheduled");
  at(t, "2026-11-24T04:30:00Z");
  assert.strictEqual(await bulk.handlers.scheduler(), 1);
  assert.strictEqual(sent.sms.length, 3);
  assert.strictEqual(action(res.actionId).status, "completed");
});

test("attachments: a Media Storage file of this sub-account goes out as MMS media; other files are refused", async () => {
  seed(2);
  store.set("MediaFile/m1", { sub_account_id: "s1", name: "flyer.png", url: "https://firebasestorage.googleapis.com/v0/b/x/o/flyer.png", content_type: "image/png", size: 200000 });
  store.set("MediaFile/big", { sub_account_id: "s1", name: "big.mov", url: "https://firebasestorage.googleapis.com/v0/b/x/o/big.mov", size: 6 * 1024 * 1024 });
  store.set("MediaFile/other", { sub_account_id: "s2", name: "theirs.png", url: "https://firebasestorage.googleapis.com/v0/b/x/o/t.png", size: 10 });
  await assert.rejects(run({ channel: "sms", message: "Hi", contactIds: ids(2), attachments: [{ media_id: "other" }] }), /not in this sub-account/);
  await assert.rejects(run({ channel: "sms", message: "Hi", contactIds: ids(2), attachments: [{ media_id: "big" }] }), /larger than 5 MB/);
  await assert.rejects(run({ channel: "sms", message: "Hi", contactIds: ids(2), attachments: [{ path: "accounts/s2/conversations/x.png", url: "https://firebasestorage.googleapis.com/v0/b/x/o/accounts%2Fs2%2Fconversations%2Fx.png" }] }), /conversation files/);
  await assert.rejects(run({ channel: "sms", message: "Hi", contactIds: ids(2), attachments: Array.from({ length: 6 }, () => ({ media_id: "m1" })) }), /at most 5/);
  const res = await run({ channel: "sms", message: "See the flyer", contactIds: ids(2), attachments: [{ media_id: "m1" }] });
  assert.deepStrictEqual(action(res.actionId).content.attachments, [{ url: "https://firebasestorage.googleapis.com/v0/b/x/o/flyer.png", name: "flyer.png", content_type: "image/png", size: 200000, media_id: "m1" }]);
  await bulk.processBulkAction(res.actionId);
  assert.deepStrictEqual(sent.sms.map((m) => m.mediaUrls), [["https://firebasestorage.googleapis.com/v0/b/x/o/flyer.png"], ["https://firebasestorage.googleapis.com/v0/b/x/o/flyer.png"]]);
  const acts = [...store.values()].filter((v) => v.bulk_action_id === res.actionId && v.type === "sms");
  assert.ok(acts.every((x) => /^MMS Sent/.test(x.title) && x.attachments.length === 1));
});

// ---- contacts jobs on a schedule (bulkJobs) ---------------------------------------------------------------------------

test("add tags in drip mode: batches of N per slot (chunks carry the batch), paused / edited / resumed; delete can't be scheduled", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T("2026-11-23T06:00:00Z") });
  seed(5);
  const start = (op, extra) => jobs.startJob({ accountId: "s1", caller: owner, data: { op, contactIds: ids(5), params: { tags: ["VIP"] }, ...extra } });
  await assert.rejects(start("delete", { schedule: { mode: "scheduled", start_local: "2026-11-24T10:00" } }), /Only adding or removing tags and adding to a workflow/);
  await assert.rejects(start("add_tags", { schedule: { mode: "drip", start_local: "2026-11-24T10:00", batch_size: 0, interval: { value: 1, unit: "hours" } } }), /Batch quantity/);
  const res = await start("add_tags", { schedule: { mode: "drip", start_local: "2026-11-24T10:00", batch_size: 2, interval: { value: 1, unit: "hours" }, days: [1, 2, 3, 4, 5], window: { start: "09:00", end: "18:00" } } });
  assert.deepStrictEqual([res.status, res.next_run_at, res.batches, res.timezone], ["scheduled", "2026-11-24T04:30:00.000Z", 3, IST]);
  const chunks = [...store.entries()].filter(([k, v]) => k.startsWith("BulkActionChunk/") && v.bulk_action_id === res.actionId).map(([, v]) => v).sort((x, y) => x.seq - y.seq);
  assert.deepStrictEqual(chunks.map((c) => [c.batch, c.ids.length]), [[1, 2], [2, 2], [3, 1]]);
  assert.match(action(res.actionId).params.schedule, /^Drip: 2 every 1 hour, Mon-Fri, 09:00-18:00 \(IST\)/);
  const tagged = () => ids(5).filter((id) => (store.get(`Contact/${id}`).tags || []).includes("VIP")).length;

  assert.strictEqual((await jobs.processJob(res.actionId)).processed, false, "not due");
  at(t, "2026-11-24T04:30:00Z");
  const r1 = await jobs.processJob(res.actionId);
  assert.deepStrictEqual([r1.batch, r1.nextRunAt, tagged()], [1, "2026-11-24T05:30:00.000Z", 2]);
  assert.deepStrictEqual([action(res.actionId).batch_progress.current, action(res.actionId).batch_progress.open], [1, false]);
  // pause, change the interval (not the batch size), resume
  await bulk.applyControl(res.actionId, "s1", "pause");
  assert.strictEqual(action(res.actionId).status, "paused");
  await assert.rejects(bulk.applyControl(res.actionId, "s1", "update_schedule", { data: { schedule: { mode: "drip", start_local: "2026-11-24T10:00", batch_size: 3, interval: { value: 1, unit: "hours" } } } }), /batch quantity/);
  await bulk.applyControl(res.actionId, "s1", "update_schedule", { data: { schedule: { mode: "drip", start_local: "2026-11-24T10:00", batch_size: 2, interval: { value: 2, unit: "hours" }, days: [1, 2, 3, 4, 5], window: { start: "09:00", end: "18:00" } } } });
  at(t, "2026-11-24T05:30:00Z");
  assert.strictEqual((await jobs.processJob(res.actionId)).processed, false, "paused jobs do not run");
  await bulk.applyControl(res.actionId, "s1", "resume");
  assert.strictEqual(action(res.actionId).next_run_at, "2026-11-24T06:30:00.000Z", "slot of batch 1 + the new 2 hours");
  at(t, "2026-11-24T06:30:00Z");
  await jobs.schedulerTick({ records: [{ id: res.actionId, ...action(res.actionId) }] });
  assert.strictEqual(tagged(), 4);
  at(t, "2026-11-24T08:30:00Z");
  await jobs.schedulerTick({ records: [{ id: res.actionId, ...action(res.actionId) }] });
  assert.strictEqual(tagged(), 5);
  assert.strictEqual(action(res.actionId).status, "completed");
  // a job that runs at once can still only be cancelled
  const now = await start("remove_tags", {});
  await assert.rejects(bulk.applyControl(now.actionId, "s1", "pause"), /can only be cancelled/);
});
