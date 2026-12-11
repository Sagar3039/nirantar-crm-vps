import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FAILURE_CODES, buildCampaignStats, campaignProblem } from '../src/lib/campaignStatsModel.js';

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

describe('why a campaign did not go out', () => {
  it('the results list the reasons the server found', () => {
    assert.deepEqual(buildCampaignStats(email()).reasons, []);
    const reasons = [{ code: 'bad_address', text: 'x', count: 2, status: 'failed' }, { code: null, text: '', count: 1 }];
    assert.deepEqual(buildCampaignStats(email({ reasons })).reasons, reasons.slice(0, 1));
  });
  it('the list shows a known reason by its code, only while it is still the current error', () => {
    const last_error = 'No email was sent. x';
    assert.equal(campaignProblem({}), null);
    assert.equal(campaignProblem({ last_error, last_error_info: { text: last_error, code: 'bad_address' } }).code, 'bad_address');
    assert.deepEqual(campaignProblem({ last_error: 'Paused', last_error_info: { text: last_error, code: 'bad_address' } }), { code: null, text: 'Paused' });
    assert.equal(campaignProblem({ last_error: 'Nothing could be sent - see the recipient errors.' }).code, 'see_results');
  });
  it('every reason has its text in English and Spanish', () => {
    for (const lng of ['en', 'es']) {
      const d = JSON.parse(readFileSync(new URL(`../src/i18n/resources/${lng}/marketing/campaigns.json`, import.meta.url), 'utf8'));
      assert.deepEqual(Object.keys(d.reasons).sort(), [...FAILURE_CODES].sort(), lng);
    }
  });
});
