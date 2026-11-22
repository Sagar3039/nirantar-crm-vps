/**
 * The Mode section of the bulk dialogs (src/lib/bulkScheduleModel.js): the browser's batch times must equal the
 * server's (functions/src/lib/bulkSchedule.js) in IST and DST zones, its messages must match, a saved schedule must
 * round-trip through the edit form, and the Bulk Actions "Next batch at" line (src/lib/bulkActionModel.js).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as S from '../src/lib/bulkScheduleModel.js';
import * as M from '../src/lib/bulkActionModel.js';

const require = createRequire(import.meta.url);
const server = require('../functions/src/lib/bulkSchedule.js');
const T = (s) => Date.parse(s);

const CASES = [
  { tz: 'Asia/Kolkata', now: '2026-11-27T09:00:00Z', count: 1000, form: { mode: 'drip', startLocal: '2026-11-27T15:00', batchSize: 100, repeatValue: 2, repeatUnit: 'hours', days: [1, 2, 3, 4, 5], windowStart: '09:00', windowEnd: '17:00' } },
  { tz: 'Asia/Kolkata', now: '2026-11-22T06:00:00Z', count: 250, form: { mode: 'drip', startLocal: '2026-11-22T22:30', batchSize: 50, repeatValue: 45, repeatUnit: 'minutes', days: [0, 6], windowStart: '', windowEnd: '' } },
  { tz: 'America/New_York', now: '2026-03-01T00:00:00Z', count: 6, form: { mode: 'drip', startLocal: '2026-03-06T09:00', batchSize: 1, repeatValue: 1, repeatUnit: 'days', days: [0, 1, 2, 3, 4, 5, 6], windowStart: '', windowEnd: '' } },
  { tz: 'America/New_York', now: '2026-10-25T00:00:00Z', count: 9, form: { mode: 'drip', startLocal: '2026-10-31T23:00', batchSize: 3, repeatValue: 3, repeatUnit: 'hours', days: [0, 1, 2, 3, 4, 5, 6], windowStart: '', windowEnd: '' } },
  { tz: 'Europe/London', now: '2026-03-20T00:00:00Z', count: 40, form: { mode: 'drip', startLocal: '2026-03-27T16:00', batchSize: 5, repeatValue: 30, repeatUnit: 'minutes', days: [1, 2, 3, 4, 5], windowStart: '09:00', windowEnd: '17:00' } },
  { tz: 'Australia/Sydney', now: '2026-03-30T00:00:00Z', count: 10, form: { mode: 'drip', startLocal: '2026-04-04T08:00', batchSize: 2, repeatValue: 1, repeatUnit: 'days', days: [0, 1, 2, 3, 4, 5, 6], windowStart: '08:00', windowEnd: '24:00' } },
  { tz: 'Asia/Kolkata', now: '2026-11-22T06:00:00Z', count: 5, form: { mode: 'scheduled', startLocal: '2026-11-25T10:30', batchSize: 0, repeatValue: 0, repeatUnit: 'days', days: [0, 1, 2, 3, 4, 5, 6], windowStart: '', windowEnd: '' } },
];

describe('the dialog plans the same batch times as the server', () => {
  for (const c of CASES) {
    it(`${c.form.mode} in ${c.tz}: ${c.count} recipients`, () => {
      const now = T(c.now);
      assert.deepEqual(S.validateScheduleForm(c.form, { tz: c.tz, now }), []);
      const mine = S.formSchedule(c.form, c.tz, { now });
      const theirs = server.normalizeSchedule(S.buildSchedulePayload(c.form, c.tz), { tz: c.tz, now });
      assert.deepEqual({ ...mine }, { ...theirs }, 'same schedule');
      const a = S.planBatches(mine, c.count, { now });
      const b = server.planBatches(theirs, c.count, { now });
      assert.deepEqual(a, b);
      // and with the DLT promotional hours on top
      const withDlt = { ...mine, dlt_window: S.DLT_WINDOW };
      assert.deepEqual(S.planBatches(withDlt, c.count, { now }), server.planBatches({ ...theirs, dlt_window: server.DLT_WINDOW }, c.count, { now }));
      assert.equal(S.describeSchedule(mine), server.describeSchedule(theirs));
    });
  }
  it('daylight saving: "every 1 day" keeps 09:00 local in New York across the spring change', () => {
    const now = T('2026-03-01T00:00:00Z');
    const s = S.formSchedule(CASES[2].form, 'America/New_York', { now });
    const runs = S.planBatches(s, 4, { now }).runs.map((ms) => new Date(ms).toISOString());
    assert.deepEqual(runs, ['2026-03-06T14:00:00.000Z', '2026-03-07T14:00:00.000Z', '2026-03-08T13:00:00.000Z', '2026-03-09T13:00:00.000Z']);
  });
});

describe('the Mode form', () => {
  const tz = 'Asia/Kolkata';
  const now = T('2026-11-22T06:00:00Z');
  it('opens like GoHighLevel: all at once; drip fields at 0, every weekday ticked, no window', () => {
    assert.deepEqual(S.defaultScheduleForm(), { mode: 'now', startLocal: '', batchSize: 0, repeatValue: 0, repeatUnit: 'days', days: [0, 1, 2, 3, 4, 5, 6], windowStart: '', windowEnd: '' });
    assert.deepEqual(S.validateScheduleForm(S.defaultScheduleForm(), { tz, now }), []);
    assert.deepEqual(S.buildSchedulePayload(S.defaultScheduleForm(), tz), { mode: 'now', tz });
    assert.deepEqual(S.WEEKDAYS.map((d) => d.label), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    assert.deepEqual(S.MODES.map((m) => m.label), ['Send all at once', 'Send at scheduled time', 'Send in drip mode']);
    assert.deepEqual(S.REPEAT_UNITS.map((m) => m.label), ['Minutes', 'Hours', 'Days']);
  });
  it('labels show the account zone: IST for India', () => {
    assert.equal(S.zoneLabel('Asia/Kolkata'), 'IST');
    assert.equal(S.zoneLabel('Asia/Calcutta'), 'IST');
    assert.equal(S.formatAt(T('2026-11-25T05:00:00Z'), tz), 'Nov 25, 2026, 10:30 AM IST');
    assert.equal(S.zoneLabel('UTC'), 'UTC');
  });
  it('drip with defaults untouched names every missing field, worded as the server', () => {
    const f = { ...S.defaultScheduleForm(), mode: 'drip' };
    const errs = S.validateScheduleForm(f, { tz, now });
    assert.deepEqual(errs, ['Pick a start date and time.', 'Batch quantity must be a whole number from 1 to 10,000.', 'Repeat after must be a whole number from 1 to 999.']);
    for (const [bad, field] of [[{ batchSize: 0 }, 'batch'], [{ repeatValue: 0 }, 'repeat'], [{ days: [] }, 'days'], [{ windowStart: '18:00', windowEnd: '09:00' }, 'window'], [{ windowStart: '09:00', windowEnd: '' }, 'half window']]) {
      const form = { ...f, startLocal: '2026-11-23T10:00', batchSize: 10, repeatValue: 1, ...bad };
      const mine = S.validateScheduleForm(form, { tz, now })[0];
      assert.throws(() => server.normalizeSchedule(S.buildSchedulePayload(form, tz), { tz, now }), (e) => e.message === mine, `${field}: ${mine}`);
    }
  });
  it('local date-time <-> instant in the account zone, and a saved schedule round-trips through the edit form', () => {
    assert.equal(S.localInputValue(T('2026-11-25T05:00:00Z'), tz), '2026-11-25T10:30');
    assert.equal(S.parseStart('2026-11-25T10:30', tz), T('2026-11-25T05:00:00Z'));
    assert.equal(S.localInputValue(T('2026-07-01T13:00:00Z'), 'America/New_York'), '2026-07-01T09:00');
    assert.ok(Number.isNaN(S.parseStart('2026-02-30T10:00', tz)));
    const saved = server.normalizeSchedule({ mode: 'drip', start_local: '2026-11-23T10:00', batch_size: 25, interval: { value: 3, unit: 'hours' }, days: [1, 3, 5], window: { start: '10:00', end: '19:00' } }, { tz, now });
    const form = S.scheduleToForm(saved);
    assert.deepEqual(form, { mode: 'drip', startLocal: '2026-11-23T10:00', batchSize: 25, repeatValue: 3, repeatUnit: 'hours', days: [1, 3, 5], windowStart: '10:00', windowEnd: '19:00' });
    assert.deepEqual(server.normalizeSchedule(S.buildSchedulePayload(form, tz), { tz, now, editing: true }), saved);
  });
  it('the note under drip says how many batches and when', () => {
    const f = { mode: 'drip', startLocal: '2026-11-23T10:00', batchSize: 100, repeatValue: 1, repeatUnit: 'days', days: [1, 2, 3, 4, 5], windowStart: '', windowEnd: '' };
    assert.equal(S.planSummary(f, 780, tz, { now }), '8 batches of up to 100 · first Nov 23, 2026, 10:00 AM IST · last about Dec 2, 2026, 10:00 AM IST');
    assert.equal(S.planSummary(f, 50, tz, { now }), '1 batch of 50 at Nov 23, 2026, 10:00 AM IST');
    assert.equal(S.planSummary({ ...f, batchSize: 0 }, 50, tz, { now }), '', 'nothing while the form is incomplete');
    assert.equal(S.planSummary({ ...f, mode: 'scheduled' }, 5, tz, { now }), '5 contacts at Nov 23, 2026, 10:00 AM IST');
  });
});

describe('Bulk Actions: where a scheduled / drip action stands', () => {
  const tz = 'Asia/Kolkata';
  const base = (extra) => M.normalizeAction({
    id: 'a', schema_version: 2, sub_account_id: 's1', type: 'send_sms', runner: 'messaging', status: 'in_progress', total: 500,
    stats: { processed: 200 }, created_by: { uid: 'u1', name: 'A' }, created_at: '2026-11-23T03:00:00Z',
    schedule: { mode: 'drip', tz, start_at: '2026-11-23T03:30:00Z', batch_size: 100, interval: { value: 2, unit: 'hours' }, days: [1, 2, 3, 4, 5], window: null }, ...extra,
  });
  const now = T('2026-11-23T06:00:00Z');
  it('next batch time in the account zone, batch n of N', () => {
    const v = base({ next_run_at: '2026-11-23T07:30:00Z', batch_progress: { current: 2, total: 5, open: false } });
    assert.deepEqual([v.mode, v.batch, v.nextRunAt], ['drip', { current: 2, total: 5, open: false }, T('2026-11-23T07:30:00Z')]);
    assert.equal(M.scheduleLine(v, { now }), 'Batch 2 of 5 done · next batch Nov 23, 1:00 PM IST');
    assert.equal(M.scheduleLine(base({ batch_progress: { current: 3, total: 5, open: true } }), { now }), 'Batch 3 of 5 sending…');
  });
  it('scheduled, paused (by hand / empty wallet), waiting for the DLT hours, finished', () => {
    assert.equal(M.scheduleLine(base({ status: 'scheduled', next_run_at: '2026-11-24T04:30:00Z', schedule: { mode: 'scheduled', tz } }), { now }), 'Starts Nov 24, 10:00 AM IST');
    assert.equal(M.scheduleLine(base({ status: 'paused', paused_reason: 'wallet', batch_progress: { current: 2, total: 5 } }), { now }), 'Paused: wallet balance too low. Add funds, then resume.');
    assert.equal(M.scheduleLine(base({ status: 'paused', paused_reason: 'user', batch_progress: { current: 2, total: 5 } }), { now }), 'Paused after batch 2 of 5');
    assert.equal(M.scheduleLine(base({ schedule: { mode: 'now', tz }, next_run_at: '2026-11-24T04:30:00Z' }), { now }), 'Waiting until Nov 24, 10:00 AM IST');
    assert.equal(M.scheduleLine(base({ schedule: { mode: 'now', tz }, next_run_at: '2026-11-23T06:00:05Z' }), { now }), '');
    assert.equal(M.scheduleLine(base({ status: 'completed', batch_progress: { current: 5, total: 5 } }), { now }), '5 batches');
    const consent = base({ consent: { confirmed: true, by: { uid: 'u1', name: 'Olivia', email: 'o@x.com' }, at: '2026-11-23T03:00:00Z' } }).consent;
    assert.deepEqual(consent, { by: 'Olivia', email: 'o@x.com', at: T('2026-11-23T03:00:00Z') });
  });
});
