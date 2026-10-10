/**
 * Adversarial Stress & Empirical Challenge Test Suite for marketingConstants.js
 * 
 * Challenger: Challenger 1 (Iteration 1)
 * Purpose: Empirically stress-test arithmetic edge cases, sort stability / non-mutation,
 * and malformed query parameter normalization.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MARKETING_TABS,
  EMAIL_SUB_PILLS,
  DEFAULT_MARKETING_TAB,
  DEFAULT_EMAIL_VIEW,
  SAMPLE_EMAIL_STATISTICS,
  normalizeMarketingTab,
  normalizeEmailSubPill,
  normalizeMarketingParams,
  calculateFunnelPercentages,
  calculateKpiMetrics,
  sortTopPerformingEmails,
  getMetricTrendSeries,
  getHeadlineMetrics,
  formatTableMetric,
  getSampleDataStorageKey,
  KPI_CARD_TOOLTIPS,
} from '../src/components/marketing/marketingConstants.js';

describe('Adversarial Stress Test: marketingConstants.js', () => {

  // =========================================================================
  // 1. ARITHMETIC EDGE CASES & NUMERICAL BOUNDARIES
  // =========================================================================
  describe('1. Arithmetic Edge Cases & Numerical Boundaries', () => {

    it('1.1 Funnel: Zero delivered should return all 0s without division-by-zero or NaN', () => {
      const res = calculateFunnelPercentages({ delivered: 0, opened: 0, clicked: 0, ordered: 0 });
      assert.deepEqual(res, { delivered: 0, opened: 0, clicked: 0, ordered: 0 });
      assert.equal(Number.isNaN(res.opened), false);
      assert.equal(Number.isFinite(res.opened), true);
    });

    it('1.2 Funnel: Negative delivered values should guard gracefully and return 0s', () => {
      const res1 = calculateFunnelPercentages({ delivered: -100, opened: 50, clicked: 10, ordered: 1 });
      assert.deepEqual(res1, { delivered: 0, opened: 0, clicked: 0, ordered: 0 });

      const res2 = calculateFunnelPercentages({ delivered: -0.0001, opened: 0 });
      assert.deepEqual(res2, { delivered: 0, opened: 0, clicked: 0, ordered: 0 });
    });

    it('1.3 Funnel: Null, undefined, empty object or non-object inputs should not throw and return 0s', () => {
      assert.deepEqual(calculateFunnelPercentages(null), { delivered: 0, opened: 0, clicked: 0, ordered: 0 });
      assert.deepEqual(calculateFunnelPercentages(undefined), { delivered: 0, opened: 0, clicked: 0, ordered: 0 });
      assert.deepEqual(calculateFunnelPercentages({}), { delivered: 0, opened: 0, clicked: 0, ordered: 0 });
      assert.deepEqual(calculateFunnelPercentages('string'), { delivered: 0, opened: 0, clicked: 0, ordered: 0 });
      assert.deepEqual(calculateFunnelPercentages(123), { delivered: 0, opened: 0, clicked: 0, ordered: 0 });
    });

    it('1.4 Funnel: Stringified numbers should be coerced correctly', () => {
      const res = calculateFunnelPercentages({
        delivered: '1000',
        opened: '400',
        clicked: '100',
        ordered: '20',
      });
      assert.deepEqual(res, { delivered: 100, opened: 40, clicked: 10, ordered: 2 });
    });

    it('1.5 Funnel: Extreme volumes (10^12) should calculate accurately without overflow or precision loss', () => {
      const trillion = 1_000_000_000_000;
      const res = calculateFunnelPercentages({
        delivered: trillion,
        opened: trillion * 0.38,
        clicked: trillion * 0.11,
        ordered: trillion * 0.01,
      });
      assert.equal(res.delivered, 100);
      assert.equal(res.opened, 38);
      assert.equal(res.clicked, 11);
      assert.equal(res.ordered, 1);
    });

    it('1.6 KPI Metrics: Empty campaigns array should return all zero metrics and 0.00% rates', () => {
      const kpis = calculateKpiMetrics([]);
      assert.equal(kpis.sent, 0);
      assert.equal(kpis.delivered, 0);
      assert.equal(kpis.bounced, 0);
      assert.equal(kpis.deliveryRate, '0.00%');
      assert.equal(kpis.bounceRate, '0.00%');
      assert.equal(kpis.openRate, '0.00%');
      assert.equal(kpis.clickRate, '0.00%');
      assert.equal(kpis.unsubscribeRate, '0.00%');
      assert.equal(kpis.spamRate, '0.00%');
    });

    it('1.7 KPI Metrics: Non-array inputs (null, undefined, number, object) should not throw and return zero metrics', () => {
      const inputs = [null, undefined, 42, 'not-an-array', {}, false];
      for (const input of inputs) {
        const kpis = calculateKpiMetrics(input);
        assert.equal(kpis.delivered, 0);
        assert.equal(kpis.deliveryRate, '0.00%');
      }
    });

    it('1.8 KPI Metrics: Zero delivered / Zero sent should guard against 0/0 division returning 0.00%', () => {
      const kpis = calculateKpiMetrics([
        { sent_count: 0, delivered_count: 0, bounce_count: 0, open_count: 0, click_count: 0 },
      ]);
      assert.equal(kpis.delivered, 0);
      assert.equal(kpis.sent, 0);
      assert.equal(kpis.deliveryRate, '0.00%');
      assert.equal(kpis.bounceRate, '0.00%');
      assert.equal(kpis.openRate, '0.00%');
      assert.equal(kpis.clickRate, '0.00%');
      assert.equal(kpis.unsubscribeRate, '0.00%');
      assert.equal(kpis.spamRate, '0.00%');
    });

    it('1.9 KPI Metrics: 100% bounce scenario (delivered = 0, bounced = sent)', () => {
      const kpis = calculateKpiMetrics([
        { sent_count: 500, delivered_count: 0, bounce_count: 500 },
      ]);
      assert.equal(kpis.sent, 500);
      assert.equal(kpis.delivered, 0);
      assert.equal(kpis.bounced, 500);
      assert.equal(kpis.deliveryRate, '0.00%');
      assert.equal(kpis.bounceRate, '100.00%');
      assert.equal(kpis.openRate, '0.00%');
      assert.equal(kpis.clickRate, '0.00%');
    });

    it('1.10 KPI Metrics: Extreme volumes (100,000,000 sent) aggregation', () => {
      const kpis = calculateKpiMetrics([
        { sent: 50_000_000, delivered: 49_000_000, bounced: 1_000_000, opened: 20_000_000, clicked: 5_000_000 },
        { sent: 50_000_000, delivered: 49_000_000, bounced: 1_000_000, opened: 20_000_000, clicked: 5_000_000 },
      ]);
      assert.equal(kpis.sent, 100_000_000);
      assert.equal(kpis.delivered, 98_000_000);
      assert.equal(kpis.bounced, 2_000_000);
      assert.equal(kpis.opened, 40_000_000);
      assert.equal(kpis.deliveryRate, '98.00%');
      assert.equal(kpis.bounceRate, '2.00%');
      assert.equal(kpis.openRate, '40.82%');
    });

    it('1.11 Headline Metrics: Zero summary values should not cause NaN or division-by-zero', () => {
      const emptySummary = {
        totalSent: 0,
        totalDelivered: 0,
        totalOpened: 0,
        totalClicked: 0,
        totalBounced: 0,
        totalUnsubscribed: 0,
      };
      const open = getHeadlineMetrics('open_rate', emptySummary);
      assert.equal(open.rate, '0.00%');
      assert.equal(open.primaryCount, 0);
      assert.equal(open.secondaryCount, 0);

      const click = getHeadlineMetrics('click_rate', emptySummary);
      assert.equal(click.rate, '0.00%');

      const bounce = getHeadlineMetrics('bounce_rate', emptySummary);
      assert.equal(bounce.rate, '0.00%');

      const unsub = getHeadlineMetrics('unsubscribe_rate', emptySummary);
      assert.equal(unsub.rate, '0.00%');
    });
  });

  // =========================================================================
  // 2. ARRAY SORT STABILITY & NON-MUTATION OF INPUT ARRAYS
  // =========================================================================
  describe('2. Array Sort Stability & Non-Mutation of Input Arrays', () => {

    it('2.1 sortTopPerformingEmails must NOT mutate the original input array', () => {
      const original = [
        { id: 'c1', title: 'A', openRate: 10, executionDate: '2026-10-01' },
        { id: 'c2', title: 'B', openRate: 30, executionDate: '2026-10-02' },
        { id: 'c3', title: 'C', openRate: 20, executionDate: '2026-10-03' },
      ];
      // Freeze elements to ensure object immutability
      const snapshot = JSON.stringify(original);
      const sorted = sortTopPerformingEmails(original, 'open_rate', 'desc');

      assert.notEqual(sorted, original, 'Must return a new array instance');
      assert.equal(JSON.stringify(original), snapshot, 'Input array must remain completely unmutated in content and order');
      assert.equal(original[0].id, 'c1', 'Original first item must remain c1');
      assert.equal(sorted[0].id, 'c2', 'Sorted first item must be c2');
    });

    it('2.2 sortTopPerformingEmails must maintain sort stability for identical values', () => {
      // 5 items with identical openRate = 25.0, distinct arrival order
      const tieBreakers = [
        { id: 't1', title: 'Item 1', openRate: 25.0, executionDate: '2026-10-01' },
        { id: 't2', title: 'Item 2', openRate: 25.0, executionDate: '2026-10-02' },
        { id: 't3', title: 'Item 3', openRate: 25.0, executionDate: '2026-10-03' },
        { id: 't4', title: 'Item 4', openRate: 25.0, executionDate: '2026-10-04' },
        { id: 't5', title: 'Item 5', openRate: 25.0, executionDate: '2026-10-05' },
      ];

      const sortedDesc = sortTopPerformingEmails(tieBreakers, 'open_rate', 'desc');
      const descIds = sortedDesc.map(x => x.id);
      assert.deepEqual(descIds, ['t1', 't2', 't3', 't4', 't5'], 'Stable sort must preserve initial insertion order on desc tie');

      const sortedAsc = sortTopPerformingEmails(tieBreakers, 'open_rate', 'asc');
      const ascIds = sortedAsc.map(x => x.id);
      assert.deepEqual(ascIds, ['t1', 't2', 't3', 't4', 't5'], 'Stable sort must preserve initial insertion order on asc tie');
    });

    it('2.3 sortTopPerformingEmails should handle mixed and missing metrics gracefully', () => {
      const messy = [
        { id: 'm1', title: 'Missing openRate', delivered: 100, opened: 50 }, // openRate computed as (50/100)*100 = 50
        { id: 'm2', title: 'Explicit openRate', openRate: 80, delivered: 100 },
        { id: 'm3', title: 'Null openRate and 0 delivered', openRate: null, delivered: 0, opened: 0 }, // 0
        { id: 'm4', title: 'Undefined metrics' }, // 0
        { id: 'm5', title: 'String openRate', openRate: '65', delivered: 100 }, // 65
      ];

      const sorted = sortTopPerformingEmails(messy, 'open_rate', 'desc');
      const ids = sorted.map(x => x.id);
      assert.equal(ids[0], 'm2', '80% should be first');
      assert.equal(ids[1], 'm5', '65% string converted should be second');
      assert.equal(ids[2], 'm1', 'Computed 50% should be third');
    });

    it('2.4 sortTopPerformingEmails by click_rate (asc and desc)', () => {
      const items = [
        { id: 'k1', clickRate: 15 },
        { id: 'k2', clickRate: 5 },
        { id: 'k3', clickRate: 35 },
      ];
      const desc = sortTopPerformingEmails(items, 'click_rate', 'desc');
      assert.deepEqual(desc.map(x => x.id), ['k3', 'k1', 'k2']);

      const asc = sortTopPerformingEmails(items, 'click_rate', 'asc');
      assert.deepEqual(asc.map(x => x.id), ['k2', 'k1', 'k3']);
    });

    it('2.5 sortTopPerformingEmails by delivered count (asc and desc)', () => {
      const items = [
        { id: 'd1', delivered: 1000 },
        { id: 'd2', delivered: 50000 },
        { id: 'd3', delivered: 250 },
      ];
      const desc = sortTopPerformingEmails(items, 'delivered', 'desc');
      assert.deepEqual(desc.map(x => x.id), ['d2', 'd1', 'd3']);

      const asc = sortTopPerformingEmails(items, 'delivered', 'asc');
      assert.deepEqual(asc.map(x => x.id), ['d3', 'd1', 'd2']);
    });

    it('2.6 sortTopPerformingEmails fallback on execution_date for unknown sortBy', () => {
      const items = [
        { id: 'e1', executionDate: '2026-09-01' },
        { id: 'e2', executionDate: '2026-10-05' },
        { id: 'e3', executionDate: '2026-09-20' },
      ];
      const desc = sortTopPerformingEmails(items, 'non_existent_key', 'desc');
      assert.deepEqual(desc.map(x => x.id), ['e2', 'e3', 'e1']);
    });

    it('2.7 sortTopPerformingEmails on empty array and single element', () => {
      assert.deepEqual(sortTopPerformingEmails([]), []);
      const single = [{ id: 's1', openRate: 42 }];
      const res = sortTopPerformingEmails(single);
      assert.deepEqual(res, single);
      assert.notEqual(res, single);
    });
  });

  // =========================================================================
  // 3. NORMALIZATION OF MALFORMED URL QUERY PARAMETERS
  // =========================================================================
  describe('3. Normalization of Malformed URL Query Parameters', () => {

    it('3.1 normalizeMarketingTab handles whitespace, uppercase, and unknown values', () => {
      // Whitespace and case-insensitivity
      assert.equal(normalizeMarketingTab('  EMAILS  '), 'emails');
      assert.equal(normalizeMarketingTab('Social-Planner\t'), 'social');
      assert.equal(normalizeMarketingTab('  countdown-timers  '), 'countdown-timers');
      assert.equal(normalizeMarketingTab('  SNIPPETS \n '), 'snippets');

      // Empty / whitespace only
      assert.equal(normalizeMarketingTab(''), DEFAULT_MARKETING_TAB);
      assert.equal(normalizeMarketingTab('    '), DEFAULT_MARKETING_TAB);

      // Null, undefined, non-strings
      assert.equal(normalizeMarketingTab(null), DEFAULT_MARKETING_TAB);
      assert.equal(normalizeMarketingTab(undefined), DEFAULT_MARKETING_TAB);
      assert.equal(normalizeMarketingTab(123), DEFAULT_MARKETING_TAB);
      assert.equal(normalizeMarketingTab(true), DEFAULT_MARKETING_TAB);
      assert.equal(normalizeMarketingTab({}), DEFAULT_MARKETING_TAB);

      // Unknown / adversarial strings
      assert.equal(normalizeMarketingTab('malicious<script>alert(1)</script>'), DEFAULT_MARKETING_TAB);
      assert.equal(normalizeMarketingTab('../../etc/passwd'), DEFAULT_MARKETING_TAB);
      assert.equal(normalizeMarketingTab('random_unknown_tab'), DEFAULT_MARKETING_TAB);
    });

    it('3.2 normalizeEmailSubPill handles whitespace, uppercase, aliases, and unknown values', () => {
      assert.equal(normalizeEmailSubPill('  STATISTICS  '), 'statistics');
      assert.equal(normalizeEmailSubPill('STATS'), 'statistics');
      assert.equal(normalizeEmailSubPill('campaign'), 'campaigns');
      assert.equal(normalizeEmailSubPill('  CAMPAIGNS '), 'campaigns');
      assert.equal(normalizeEmailSubPill('template'), 'templates');
      assert.equal(normalizeEmailSubPill('EMAIL-TEMPLATES'), 'templates');

      // Fallback on invalid
      assert.equal(normalizeEmailSubPill('unknown_subpill'), DEFAULT_EMAIL_VIEW);
      assert.equal(normalizeEmailSubPill(''), DEFAULT_EMAIL_VIEW);
      assert.equal(normalizeEmailSubPill('   '), DEFAULT_EMAIL_VIEW);
      assert.equal(normalizeEmailSubPill(null), DEFAULT_EMAIL_VIEW);
      assert.equal(normalizeEmailSubPill(undefined), DEFAULT_EMAIL_VIEW);
      assert.equal(normalizeEmailSubPill(999), DEFAULT_EMAIL_VIEW);
    });

    it('3.3 normalizeMarketingParams coordinates dual params with uppercase and whitespace', () => {
      // Both uppercase with padding
      const res1 = normalizeMarketingParams('  EMAILS ', ' CAMPAIGNS ');
      assert.deepEqual(res1, { tab: 'emails', view: 'campaigns' });

      // Direct sub-pill in tabParam
      const res2 = normalizeMarketingParams('  STATISTICS  ', '');
      assert.deepEqual(res2, { tab: 'emails', view: 'statistics' });

      const res3 = normalizeMarketingParams('CAMPAIGNS', null);
      assert.deepEqual(res3, { tab: 'emails', view: 'campaigns' });

      // Non-emails tab clears view to null
      const res4 = normalizeMarketingParams('  SOCIAL ', 'statistics');
      assert.deepEqual(res4, { tab: 'social', view: null });

      // Legacy aliases
      const res5 = normalizeMarketingParams('EMAIL', 'templates');
      assert.deepEqual(res5, { tab: 'emails', view: 'templates' });

      const res6 = normalizeMarketingParams('email-templates', 'campaigns');
      assert.deepEqual(res6, { tab: 'emails', view: 'campaigns' });

      const res7 = normalizeMarketingParams('SMS', '');
      assert.deepEqual(res7, { tab: 'snippets', view: null });
    });

    it('3.4 normalizeMarketingParams handles completely empty, null, or undefined arguments without crashing', () => {
      assert.deepEqual(normalizeMarketingParams(null, null), { tab: 'emails', view: 'statistics' });
      assert.deepEqual(normalizeMarketingParams(undefined, undefined), { tab: 'emails', view: 'statistics' });
      assert.deepEqual(normalizeMarketingParams('', ''), { tab: 'emails', view: 'statistics' });
      assert.deepEqual(normalizeMarketingParams('   ', '   '), { tab: 'emails', view: 'statistics' });
    });
  });

  // =========================================================================
  // 4. FORMATTING, TOOLTIPS & METRIC TREND FALLBACKS
  // =========================================================================
  describe('4. Formatting, Tooltips & Metric Trend Fallbacks', () => {

    it('4.1 formatTableMetric numbers toggle and formatting edge cases', () => {
      // With numbers: count (rate%)
      assert.equal(formatTableMetric(24580, 98.4, true), '24,580 (98.4%)');
      assert.equal(formatTableMetric(0, 0, true), '0 (0.0%)');
      assert.equal(formatTableMetric(null, null, true), '0 (0.0%)');
      assert.equal(formatTableMetric(undefined, undefined, true), '0 (0.0%)');

      // Without numbers: rate%
      assert.equal(formatTableMetric(24580, 98.4, false), '98.40%');
      assert.equal(formatTableMetric(0, 0, false), '0.00%');
      assert.equal(formatTableMetric(null, null, false), '0.00%');
    });

    it('4.2 getMetricTrendSeries unknown metric defaults to open_rate safely', () => {
      const fallback = getMetricTrendSeries('completely_fake_metric');
      const expected = SAMPLE_EMAIL_STATISTICS.trendSeries.open_rate;
      assert.deepEqual(fallback, expected);

      const nullFallback = getMetricTrendSeries(null);
      assert.deepEqual(nullFallback, expected);
    });

    it('4.3 getSampleDataStorageKey tenant isolation', () => {
      assert.equal(getSampleDataStorageKey('acc-123'), 'nirantar_crm_marketing_sample_data_acc-123');
      assert.equal(getSampleDataStorageKey(''), 'nirantar_crm_marketing_sample_data_default');
      assert.equal(getSampleDataStorageKey(null), 'nirantar_crm_marketing_sample_data_default');
      assert.equal(getSampleDataStorageKey(undefined), 'nirantar_crm_marketing_sample_data_default');
    });
  });
});
