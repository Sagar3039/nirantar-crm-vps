import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  toDate, recordDate, resolveRange, filterByRange, growthByMonth, campaignReport, campaignMetrics,
  attributionReport, appointmentReport, callReport, messagingReport, salesReport, csvCell, toCsv, formatDuration,
} from '../src/components/marketing/reporting/reportData.js';

describe('dates', () => {
  it('reads ISO strings, Firestore Timestamps and created_at / created_date', () => {
    assert.equal(toDate('2026-03-04T00:00:00Z').toISOString(), '2026-03-04T00:00:00.000Z');
    assert.equal(toDate({ seconds: 0, nanoseconds: 0 }).getTime(), 0);
    assert.equal(toDate({ toDate: () => new Date(5) }).getTime(), 5);
    assert.equal(toDate('nope'), null);
    assert.ok(recordDate({ created_at: '2026-01-01T00:00:00Z' }));
    assert.ok(recordDate({ created_date: '2026-01-01T00:00:00Z' }));
    assert.equal(recordDate({}), null);
  });
  it('presets and custom ranges filter records; undated records drop out of bounded ranges', () => {
    const now = new Date(2026, 5, 15, 12);
    const r = resolveRange('7d', {}, now);
    const rows = [{ created_at: new Date(2026, 5, 14).toISOString() }, { created_date: new Date(2026, 4, 1).toISOString() }, {}];
    assert.equal(filterByRange(rows, r).length, 1);
    assert.equal(filterByRange(rows, resolveRange('all')).length, 3);
    const c = resolveRange('custom', { from: '2026-05-01', to: '2026-05-01' });
    assert.equal(filterByRange(rows, c).length, 1);
  });
});

describe('growthByMonth', () => {
  it('keeps the year in month buckets', () => {
    const rows = growthByMonth(
      [{ created_at: new Date(2025, 0, 10).toISOString() }, { created_date: new Date(2026, 0, 10).toISOString() }],
      [{ created_at: new Date(2026, 0, 12).toISOString(), value: 500 }],
    );
    assert.deepEqual(rows.map((r) => [r.month, r.contacts, r.revenue]), [['Jan 2025', 1, 0], ['Jan 2026', 1, 500]]);
  });
  it('fills empty months inside a bounded range', () => {
    const rows = growthByMonth([], [], { from: new Date(2026, 0, 1), to: new Date(2026, 2, 31) });
    assert.deepEqual(rows.map((r) => r.month), ['Jan 2026', 'Feb 2026', 'Mar 2026']);
  });
});

describe('campaigns', () => {
  it('uses backend *_count fields, falls back to legacy names, excludes social posts', () => {
    assert.equal(campaignMetrics({ sent_count: 10, open_count: 4, click_count: 1 }).opened, 4);
    assert.equal(campaignMetrics({ sent: 3 }).sent, 3);
    const r = campaignReport([
      { type: 'email', sent_count: 10, open_count: 5, click_count: 2, bounce_count: 1 },
      { type: 'sms', sent_count: 5 },
      { type: 'social', sent_count: 99 },
    ]);
    assert.equal(r.rows.length, 2);
    assert.equal(r.totals.sent, 15);
    assert.equal(r.totals.bounced, 1);
    assert.equal(r.openRate, 50);
  });
});

describe('attribution', () => {
  it('prefers attribution objects, then utm fields, then source', () => {
    const r = attributionReport([
      { source: 'Website', attribution: { first_touch: { utm_source: 'google', utm_medium: 'cpc' }, last_touch: { utm_source: 'facebook' } } },
      { source: 'Referral', utm_source: 'newsletter', utm_campaign: 'spring' },
      { source: 'Website' },
    ]);
    assert.deepEqual(r.firstTouch.map((x) => x.name).sort(), ['Website', 'google / cpc', 'newsletter']);
    assert.ok(r.lastTouch.some((x) => x.name === 'facebook'));
    assert.deepEqual(r.byCampaign, [{ name: 'spring', value: 1 }]);
    assert.equal(r.bySource[0].name, 'Website');
  });
});

describe('appointments, calls, messages, sales', () => {
  it('appointment outcomes and show rate', () => {
    const r = appointmentReport([{ status: 'completed', calendar_id: 'a' }, { status: 'no_show', calendar_id: 'a' }, { status: 'cancelled' }, { status: 'confirmed' }], { a: 'Demo' });
    assert.deepEqual([r.booked, r.showed, r.noShow, r.cancelled, r.upcoming, r.showRate], [4, 1, 1, 1, 1, 50]);
    assert.equal(r.byCalendar[0].name, 'Demo');
  });
  it('calls', () => {
    const r = callReport([
      { type: 'call', direction: 'inbound', status: 'missed' },
      { type: 'call', direction: 'outbound', status: 'completed', duration_seconds: 120 },
      { type: 'call', direction: 'inbound', status: 'completed', duration_seconds: 60 },
      { type: 'sms', direction: 'inbound' },
    ]);
    assert.deepEqual([r.total, r.inbound, r.outbound, r.missed, r.completed, r.totalSeconds, r.avgSeconds], [3, 2, 1, 1, 2, 180, 90]);
    assert.equal(formatDuration(90), '1m 30s');
  });
  it('messages', () => {
    const r = messagingReport([{ type: 'email', direction: 'outbound' }, { type: 'email', direction: 'inbound' }, { type: 'sms', direction: 'outbound', status: 'failed' }]);
    assert.deepEqual(r.email, { outbound: 1, inbound: 1, failed: 0 });
    assert.equal(r.sms.failed, 1);
  });
  it('sales', () => {
    const r = salesReport(
      [{ status: 'won', value: 100, pipeline_id: 'p', stage: 'Won' }, { status: 'lost', value: 50, pipeline_id: 'p', stage: 'Lost' }, { value: 25, pipeline_id: 'p', stage: 'New' }],
      [{ status: 'succeeded', amount_cents: 1000 }, { status: 'failed', amount_cents: 500 }, { status: 'refunded', amount_cents: 200 }],
      { p: 'Sales' },
    );
    assert.deepEqual([r.won.value, r.lost.count, r.open.value, r.winRate, r.collectedCents, r.refundedCents], [100, 1, 25, 50, 1000, 200]);
    assert.equal(r.byStage[0].pipeline, 'Sales');
  });
  it('sales leave test-mode payments out (mock test cards, Stripe test keys)', () => {
    const r = salesReport([], [
      { status: 'succeeded', amount_cents: 1000, mode: 'stripe', livemode: true },
      { status: 'succeeded', amount_cents: 700, mode: 'manual' },
      { status: 'succeeded', amount_cents: 5000, mode: 'test' },
      { status: 'succeeded', amount_cents: 3000, mode: 'stripe', livemode: false },
      { status: 'refunded', amount_cents: 400, mode: 'test' },
    ]);
    assert.deepEqual([r.paymentsCount, r.collectedCents, r.refundedCents], [2, 1700, 0]);
  });
});

describe('csv', () => {
  it('escapes quotes, commas and newlines, and neutralises formulas', () => {
    assert.equal(csvCell('a,b'), '"a,b"');
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell('x\ny'), '"x\ny"');
    assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
    assert.equal(csvCell('-5'), "'-5");
    assert.equal(csvCell(null), '');
    assert.equal(toCsv([{ a: 1, b: 'x' }], [{ key: 'a', label: 'A' }, { key: (r) => r.b.toUpperCase(), label: 'B' }]), 'A,B\r\n1,X');
  });
});
