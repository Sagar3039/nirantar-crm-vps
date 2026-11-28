/**
 * The shared date & time picker (src/lib/dateTimePickerModel.js): datetime-local values in and out, "Today" in the
 * sub-account's zone, 12-hour columns, the minute step, min / max checks and the keyboard moves of the time columns.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../src/lib/dateTimePickerModel.js';

describe('date-time picker: values', () => {
  it('parses and formats the datetime-local format, seconds dropped', () => {
    assert.deepEqual(P.parseLocal('2026-11-28T09:05'), { y: 2026, mo: 11, d: 28, h: 9, mi: 5 });
    assert.equal(P.normalizeLocal('2026-11-28T09:05:30'), '2026-11-28T09:05');
    assert.equal(P.normalizeLocal('2026-11-28 21:40'), '2026-11-28T21:40');
    assert.equal(P.formatLocal({ y: 2026, mo: 1, d: 2, h: 3, mi: 4 }), '2026-01-02T03:04');
  });
  it('rejects empty and impossible values', () => {
    for (const v of ['', null, undefined, 'soon', '2026-02-30T10:00', '2026-13-01T10:00', '2026-11-28T24:00', '2026-11-28']) assert.equal(P.parseLocal(v), null, String(v));
    assert.ok(P.parseLocal('2028-02-29T10:00'));
  });
  it('now in a time zone', () => {
    const ms = Date.parse('2026-11-28T20:00:00Z');
    assert.equal(P.nowLocal('Asia/Kolkata', ms), '2026-11-29T01:30');
    assert.equal(P.nowLocal('America/New_York', ms), '2026-11-28T15:00');
    assert.match(P.nowLocal('Not/AZone', ms), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/); // unknown zone: the browser's
  });
  it('picking a day keeps the time; picking a time keeps the day', () => {
    assert.equal(P.withDate('2026-11-28T14:30', { y: 2026, mo: 12, d: 1 }), '2026-12-01T14:30');
    assert.equal(P.withDate('', { y: 2026, mo: 12, d: 1 }, '10:15'), '2026-12-01T10:15');
    assert.equal(P.withTime('2026-11-28T14:30', { h: 8, mi: 0 }), '2026-11-28T08:00');
    assert.equal(P.withTime('', { h: 8, mi: 0 }, '2026-11-30T11:00'), '2026-11-30T08:00');
    assert.equal(P.withTime('', { h: 8, mi: 0 }, ''), '');
  });
  it('12-hour clock both ways', () => {
    assert.deepEqual(P.to12h(0), { hour12: 12, pm: false });
    assert.deepEqual(P.to12h(12), { hour12: 12, pm: true });
    assert.deepEqual(P.to12h(23), { hour12: 11, pm: true });
    for (let h = 0; h < 24; h++) { const t = P.to12h(h); assert.equal(P.from12h(t.hour12, t.pm), h); }
  });
  it('minute column: every step, plus the current minute', () => {
    assert.equal(P.minuteOptions(5).length, 12);
    assert.deepEqual(P.minuteOptions(15, 7), [0, 7, 15, 30, 45]);
    assert.equal(P.minuteOptions(1).length, 60);
  });
  it('rounds up to the step, into the next day at midnight', () => {
    assert.equal(P.roundUpToStep('2026-11-28T09:31', 5), '2026-11-28T09:35');
    assert.equal(P.roundUpToStep('2026-11-28T09:35', 5), '2026-11-28T09:35');
    assert.equal(P.roundUpToStep('2026-12-31T23:58', 5), '2027-01-01T00:00');
  });
  it('min / max', () => {
    assert.equal(P.isBeforeMin('2026-11-28T09:00', '2026-11-28T10:00'), true);
    assert.equal(P.isBeforeMin('2026-11-28T10:00', '2026-11-28T10:00'), false);
    assert.equal(P.isBeforeMin('', '2026-11-28T10:00'), false);
    assert.equal(P.isAfterMax('2026-11-29T00:00', '2026-11-28T23:59'), true);
    assert.equal(P.isAfterMax('2026-11-29T00:00', ''), false);
  });
  it('shows the wall-clock value as is', () => {
    assert.equal(P.displayLocal('2026-11-28T00:05'), 'Nov 28, 2026, 12:05 AM');
    assert.equal(P.displayLocal('2026-11-28T13:45'), 'Nov 28, 2026, 1:45 PM');
    assert.equal(P.displayLocal(''), '');
  });
  it('keyboard moves in a time column', () => {
    assert.equal(P.listKeyIndex('ArrowDown', 3, 12), 4);
    assert.equal(P.listKeyIndex('ArrowDown', 11, 12), 11);
    assert.equal(P.listKeyIndex('ArrowUp', 0, 12), 0);
    assert.equal(P.listKeyIndex('Home', 7, 12), 0);
    assert.equal(P.listKeyIndex('End', 0, 12), 11);
    assert.equal(P.listKeyIndex('ArrowDown', -1, 12), 1);
    assert.equal(P.listKeyIndex('a', 3, 12), null);
    assert.equal(P.listKeyIndex('ArrowDown', 0, 0), null);
  });
});
