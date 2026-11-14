/** Bulk SMS / email dialogs: SMS length maths, who-will-receive preview (must match the server), delivery form, log helpers. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as B from '../src/lib/bulkMessagingModel.js';

const require = createRequire(import.meta.url);
const server = require('../functions/src/bulkMessaging.js'); // loads firebase-functions; no network needed

describe('SMS length / segments', () => {
  it('GSM-7 text: 160 in one segment, 153 per segment when split', () => {
    assert.deepEqual(B.smsSegments(''), { encoding: 'GSM-7', characters: 0, units: 0, segments: 0, perSegment: 160 });
    assert.equal(B.smsSegments('a'.repeat(160)).segments, 1);
    assert.equal(B.smsSegments('a'.repeat(161)).segments, 2);
    assert.equal(B.smsSegments('a'.repeat(306)).segments, 2);
    assert.equal(B.smsSegments('a'.repeat(307)).segments, 3);
    assert.equal(B.smsSegments('a'.repeat(161)).perSegment, 153);
  });
  it('extension characters (€ [ ] { } | ~ ^ \\) count double', () => {
    assert.equal(B.smsSegments('€'.repeat(80)).units, 160);
    assert.equal(B.smsSegments('€'.repeat(80)).segments, 1);
    assert.equal(B.smsSegments('€'.repeat(81)).segments, 2);
  });
  it('one emoji / curly quote switches the whole message to Unicode: 70 / 67 per segment', () => {
    const u = B.smsSegments('Hello 😀');
    assert.equal(u.encoding, 'Unicode');
    assert.equal(u.perSegment, 70);
    assert.equal(B.smsSegments('a'.repeat(69) + '😀').segments, 2); // emoji = 2 units -> 71
    assert.equal(B.smsSegments('é'.repeat(5) + '“quoted”').encoding, 'Unicode');
    assert.equal(B.smsSegments('नमस्ते'.repeat(20)).encoding, 'Unicode');
    assert.equal(B.smsSegments('x'.repeat(70) + '😀').segments, 2);
    assert.equal(B.smsSegments('😀'.repeat(36)).segments, 2); // 72 units
  });
});

describe('who will receive it - identical to the server rules', () => {
  const contacts = [
    { id: 'a', phone: '+1 555 000 1001', email: 'A@x.com' },
    { id: 'b', phone: '(555) 000-1001', email: 'a@x.com' }, // duplicate of a (both channels)
    { id: 'c', phone: '', email: '' },
    { id: 'd', phone: '+15550002222', email: 'd@x.com', dnd_settings: { sms: true } },
    { id: 'e', phone: '+15550003333', email: 'e@x.com', dnd_settings: { email: true } },
    { id: 'f', phone: '+15550004444', email: 'f@x.com', dnd_settings: { all: true } },
    { id: 'g', phone: '12345', email: 'not-an-email' },
    { id: 'h', phone: '+15550005555', email: 'h@x.com' },
  ];
  it('SMS: skips no phone, short numbers, DND (sms / all) and duplicate numbers', () => {
    const s = B.summarizeRecipients('sms', contacts);
    assert.deepEqual(s.eligible.map((c) => c.id), ['a', 'e', 'h']);
    assert.deepEqual(s.counts, { duplicate_address: 1, no_phone: 2, dnd_sms: 2 });
  });
  it('Email: skips invalid addresses, email DND (email / all) and duplicates', () => {
    const s = B.summarizeRecipients('email', contacts);
    assert.deepEqual(s.eligible.map((c) => c.id), ['a', 'd', 'h']);
    assert.deepEqual(s.counts, { duplicate_address: 1, no_valid_email: 2, unsubscribed_or_dnd_email: 2 });
  });
  it('matches the server classify() for every contact and both channels', () => {
    for (const channel of ['sms', 'email', 'whatsapp']) {
      for (const c of contacts) {
        const mine = B.classifyContact(channel, c);
        const theirs = server.classify(channel, c);
        assert.equal(mine.ok, theirs.ok, `${channel} ${c.id}`);
        assert.equal(mine.reason, theirs.reason, `${channel} ${c.id}`);
        assert.equal(mine.address, theirs.address, `${channel} ${c.id}`);
        assert.equal(mine.key, theirs.key, `${channel} ${c.id}`);
      }
    }
    assert.equal(B.classifyContact('sms', null).reason, server.classify('sms', null).reason);
    for (const k of Object.keys(server.SKIP_LABELS)) assert.equal(B.SKIP_LABELS[k], server.SKIP_LABELS[k]);
    assert.equal(B.MAX_RECIPIENTS, server.MAX_RECIPIENTS);
  });
});

describe('delivery form', () => {
  const base = B.defaultDelivery();
  const now = Date.UTC(2026, 9, 26, 10, 0);
  it('defaults to "send all at once" with no restrictions', () => {
    assert.equal(base.mode, 'now');
    assert.deepEqual(B.validateDelivery(base, now), []);
    assert.deepEqual(B.buildDeliveryPayload(base), { mode: 'now' });
  });
  it('scheduled needs a future time and builds an ISO string', () => {
    assert.match(B.validateDelivery({ ...base, mode: 'scheduled', scheduledAt: '' }, now)[0], /date and time/);
    assert.match(B.validateDelivery({ ...base, mode: 'scheduled', scheduledAt: '2026-10-26T10:00' }, now)[0], /future/);
    const ok = { ...base, mode: 'scheduled', scheduledAt: '2030-01-01T09:30' };
    assert.deepEqual(B.validateDelivery(ok, now), []);
    assert.equal(B.buildDeliveryPayload(ok).scheduled_at, new Date('2030-01-01T09:30').toISOString());
    assert.equal(B.buildDeliveryPayload(ok).send_on_days, undefined); // day / hour limits do not apply to a one-time schedule
  });
  it('drip validates batch + interval and the server accepts what the form builds', () => {
    for (const bad of [{ batchQuantity: 0 }, { batchQuantity: 10001 }, { batchQuantity: 1.5 }, { repeatAfter: 0 }, { repeatUnit: 'weeks' }]) {
      assert.ok(B.validateDelivery({ ...base, mode: 'drip', batchQuantity: 100, repeatAfter: 5, repeatUnit: 'minutes', ...bad }, now).length > 0, JSON.stringify(bad));
    }
    const drip = { ...base, mode: 'drip', batchQuantity: '100', repeatAfter: '2', repeatUnit: 'hours', limitDays: true, sendOnDays: [5, 1, 3], limitHours: true, windowStart: '09:00', windowEnd: '17:00', timezone: 'Asia/Kolkata' };
    assert.deepEqual(B.validateDelivery(drip, now), []);
    const payload = B.buildDeliveryPayload(drip);
    assert.deepEqual(payload, { mode: 'drip', batch_quantity: 100, repeat_after: 2, repeat_unit: 'hours', send_on_days: [1, 3, 5], window_start: '09:00', window_end: '17:00', timezone: 'Asia/Kolkata' });
    const accepted = server.normalizeDelivery(payload, now);
    assert.deepEqual(accepted.drip, { batchQuantity: 100, repeatAfter: 2, repeatUnit: 'hours' });
    assert.deepEqual(accepted.send_on_days, [1, 3, 5]);
    assert.deepEqual(accepted.window, { start: '09:00', end: '17:00', timezone: 'Asia/Kolkata' });
  });
  it('day / hour limits need at least one day and a sensible window', () => {
    assert.match(B.validateDelivery({ ...base, limitDays: true, sendOnDays: [] }, now)[0], /at least one day/);
    assert.match(B.validateDelivery({ ...base, limitHours: true, windowStart: '18:00', windowEnd: '09:00' }, now)[0], /end after/);
  });
  it('drip rounds: 780 contacts in batches of 100 = 8', () => {
    assert.equal(B.dripRounds(780, 100), 8);
    assert.equal(B.dripRounds(0, 100), 0);
    assert.equal(B.dripRounds(5, 0), 5);
  });
});

describe('Bulk Actions log helpers', () => {
  const a = (status, extra = {}) => ({ status, ...extra });
  it('Pending vs Completed toggle (cancelled / failed count as completed)', () => {
    const list = ['preparing', 'scheduled', 'in_progress', 'paused', 'completed', 'failed', 'cancelled'].map((s) => a(s));
    assert.deepEqual(B.filterActions(list, 'pending').map((x) => x.status), ['preparing', 'scheduled', 'in_progress', 'paused']);
    assert.deepEqual(B.filterActions(list, 'completed').map((x) => x.status), ['completed', 'failed', 'cancelled']);
  });
  it('which controls are offered when', () => {
    assert.ok(B.canPause(a('in_progress')) && B.canPause(a('scheduled')) && !B.canPause(a('paused')) && !B.canPause(a('completed')));
    assert.ok(B.canResume(a('paused')) && !B.canResume(a('in_progress')));
    assert.ok(B.canCancel(a('paused')) && !B.canCancel(a('completed')) && !B.canCancel(a('cancelled')));
    assert.ok(B.canRunNow(a('scheduled', { mode: 'scheduled' })) && B.canRunNow(a('in_progress', { mode: 'drip' })));
    assert.ok(!B.canRunNow(a('in_progress', { mode: 'now' })) && !B.canRunNow(a('completed', { mode: 'drip' })));
  });
  it('progress is capped and safe with no data', () => {
    assert.deepEqual(B.progressOf(a('in_progress', { stats: { eligible: 8, sent: 3, failed: 1 } })), { eligible: 8, done: 4, percent: 50 });
    assert.equal(B.progressOf(a('in_progress', { stats: { eligible: 2, sent: 5 } })).percent, 100);
    assert.deepEqual(B.progressOf({}), { eligible: 0, done: 0, percent: 0 });
  });
});
