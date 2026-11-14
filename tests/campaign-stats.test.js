import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildCampaignStats } from '../src/lib/campaignStatsModel.js';

const email = (o = {}) => ({ campaign: { type: 'email' }, total: 100, sent: 90, delivered: 80, opened: 36, clicked: 9, bounced: 4, unsubscribed: 2, failed: 3, skipped: 3, ...o });

describe('buildCampaignStats', () => {
  it('builds the email funnel as percentages of what was sent', () => {
    const v = buildCampaignStats(email());
    assert.deepEqual(v.funnel.map((r) => [r.key, r.count, r.percent]), [['sent', 90, 100], ['delivered', 80, 88.9], ['opened', 36, 40], ['clicked', 9, 10]]);
  });
  it('lists only the problems that actually happened', () => {
    assert.deepEqual(buildCampaignStats(email({ bounced: 0, skipped: 0 })).problems.map((p) => p.key), ['unsubscribed', 'failed']);
    assert.deepEqual(buildCampaignStats(email({ bounced: 0, unsubscribed: 0, failed: 0, skipped: 0 })).problems, []);
  });
  it('SMS has no open/click rows and no unsubscribe line', () => {
    const v = buildCampaignStats(email({ campaign: { type: 'sms' } }));
    assert.deepEqual(v.funnel.map((r) => r.key), ['sent', 'delivered']);
    assert.ok(!v.problems.some((p) => p.key === 'unsubscribed'));
    assert.ok(!v.notes.some((n) => /Opens are an estimate/.test(n)));
  });
  it('never divides by zero and never exceeds 100%', () => {
    const none = buildCampaignStats({ campaign: { type: 'email' }, total: 0 });
    assert.ok(none.funnel.every((r) => r.percent === 0) && none.notes.some((n) => /No recipients yet/.test(n)));
    assert.equal(buildCampaignStats(email({ sent: 10, opened: 25 })).funnel.find((r) => r.key === 'opened').percent, 100);
  });
  it('treats garbage numbers as zero', () => {
    const v = buildCampaignStats({ campaign: {}, total: 'x', sent: -5, delivered: null, opened: undefined });
    assert.ok(v.funnel.every((r) => r.count === 0));
  });
  it('says opens are estimates for email', () => {
    assert.ok(buildCampaignStats(email()).notes.some((n) => /Opens are an estimate/.test(n)));
  });
});
