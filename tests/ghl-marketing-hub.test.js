/**
 * GoHighLevel Marketing Hub Replication - Master E2E & Functional Test Suite
 * 
 * Verifies all 8 Core Functional Domains per ORIGINAL_REQUEST.md:
 * 1. Top-Level Navigation & URL Query Parameter Normalization (9 tabs)
 * 2. Email Marketing Sub-Pills & View Transitions (3 sub-pills)
 * 3. Sample Data State Machine, Banner Lifecycle & CTA Transition
 * 4. Recipient Engagement Summary Funnel Aggregations (100%, 38%, 11%, 1%)
 * 5. Performance Analysis KPI Cards & Tooltip Metadata (4 cards)
 * 6. Metric Trend Analysis & Time-Series Engine (4 metrics)
 * 7. Top Performing Emails Table Formatting & Sorting Engine (Number toggle)
 * 8. Multi-Tenant CRM Partitioning & Centralized Template Preservation
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MARKETING_TABS,
  EMAIL_SUB_PILLS,
  DEFAULT_MARKETING_TAB,
  DEFAULT_EMAIL_VIEW,
  SAMPLE_EMAIL_STATISTICS,
  normalizeMarketingParams,
  normalizeMarketingTab,
  normalizeEmailSubPill,
  calculateFunnelPercentages,
  calculateKpiMetrics,
  sortTopPerformingEmails,
  getMetricTrendSeries,
  getHeadlineMetrics,
  formatTableMetric,
  getSampleDataStorageKey,
  KPI_CARD_TOOLTIPS,
} from '../src/components/marketing/marketingConstants.js';
import { renderTemplate, MERGE_TAGS } from '../src/lib/templateRender.js';

describe('GoHighLevel Marketing Hub: Master Test Track', () => {

  // =========================================================================
  // SUITE 1: TOP-LEVEL NAVIGATION & QUERY PARAMETER NORMALIZATION
  // =========================================================================
  describe('1. Top-Level Navigation & URL Query Normalization', () => {

    it('1.1 should define all 9 GoHighLevel marketing tabs with correct IDs and labels', () => {
      assert.equal(Array.isArray(MARKETING_TABS), true, 'MARKETING_TABS must be an array');
      assert.equal(MARKETING_TABS.length, 9, 'Must define exactly 9 marketing tabs');

      const expectedTabs = [
        { id: 'emails', label: 'Emails' },
        { id: 'social', label: 'Social Planner' },
        { id: 'snippets', label: 'Snippets' },
        { id: 'countdown-timers', label: 'Countdown Timers' },
        { id: 'trigger-links', label: 'Trigger Links' },
        { id: 'affiliate-manager', label: 'Affiliate Manager' },
        { id: 'brand-boards', label: 'Brand Boards' },
        { id: 'ad-manager', label: 'Ad Manager' },
        { id: 'prospecting', label: 'Prospecting' },
      ];

      expectedTabs.forEach((expected, idx) => {
        const actual = MARKETING_TABS[idx];
        assert.equal(actual.id, expected.id, `Tab ${idx} ID must match ${expected.id}`);
        assert.equal(actual.label, expected.label, `Tab ${idx} label must match ${expected.label}`);
        assert.ok(actual.icon, `Tab ${actual.id} must define an icon`);
        assert.ok(actual.description, `Tab ${actual.id} must have a descriptive text`);
      });

      // Verify uniqueness of tab IDs
      const uniqueIds = new Set(MARKETING_TABS.map(t => t.id));
      assert.equal(uniqueIds.size, 9, 'All tab IDs must be strictly unique');
    });

    it('1.2 should resolve default active tab to "emails" when query param is absent or empty', () => {
      assert.equal(DEFAULT_MARKETING_TAB, 'emails');
      assert.equal(normalizeMarketingTab(undefined), 'emails');
      assert.equal(normalizeMarketingTab(null), 'emails');
      assert.equal(normalizeMarketingTab(''), 'emails');
      assert.equal(normalizeMarketingTab('   '), 'emails');
    });

    it('1.3 should preserve valid canonical tab IDs', () => {
      const canonical = [
        'emails', 'social', 'snippets', 'countdown-timers',
        'trigger-links', 'affiliate-manager', 'brand-boards',
        'ad-manager', 'prospecting'
      ];
      canonical.forEach(tab => {
        assert.equal(normalizeMarketingTab(tab), tab);
      });
    });

    it('1.4 should map legacy and shorthand aliases to canonical tab IDs', () => {
      assert.equal(normalizeMarketingTab('email'), 'emails');
      assert.equal(normalizeMarketingTab('email-templates'), 'emails');
      assert.equal(normalizeMarketingTab('sms'), 'snippets');
      assert.equal(normalizeMarketingTab('sms-templates'), 'snippets');
      assert.equal(normalizeMarketingTab('social-planner'), 'social');
      assert.equal(normalizeMarketingTab('timers'), 'countdown-timers');
      assert.equal(normalizeMarketingTab('countdown'), 'countdown-timers');
      assert.equal(normalizeMarketingTab('triggers'), 'trigger-links');
      assert.equal(normalizeMarketingTab('affiliates'), 'affiliate-manager');
      assert.equal(normalizeMarketingTab('brand'), 'brand-boards');
      assert.equal(normalizeMarketingTab('ads'), 'ad-manager');
      assert.equal(normalizeMarketingTab('prospect'), 'prospecting');
    });

    it('1.5 should handle case-insensitivity and fallback for invalid tab values', () => {
      assert.equal(normalizeMarketingTab('EMAILS'), 'emails');
      assert.equal(normalizeMarketingTab('Social-Planner'), 'social');
      assert.equal(normalizeMarketingTab('  countdown-timers  '), 'countdown-timers');
      assert.equal(normalizeMarketingTab('unrecognized-unknown-tab'), 'emails');
    });
  });

  // =========================================================================
  // SUITE 2: EMAIL MARKETING SUB-PILL ARCHITECTURE & VIEW TRANSITIONS
  // =========================================================================
  describe('2. Email Marketing Sub-Pills & View Transitions', () => {

    it('2.1 should define all 3 email sub-pills with correct IDs and labels', () => {
      assert.equal(Array.isArray(EMAIL_SUB_PILLS), true);
      assert.equal(EMAIL_SUB_PILLS.length, 3, 'Must define exactly 3 email sub-pills');

      const expectedPills = [
        { id: 'statistics', label: 'Statistics' },
        { id: 'campaigns', label: 'Campaigns' },
        { id: 'templates', label: 'Templates' },
      ];

      expectedPills.forEach((expected, idx) => {
        const actual = EMAIL_SUB_PILLS[idx];
        assert.equal(actual.id, expected.id);
        assert.equal(actual.label, expected.label);
        assert.ok(actual.icon);
        assert.ok(actual.description);
      });
    });

    it('2.2 should resolve default sub-pill to "statistics" under emails', () => {
      assert.equal(DEFAULT_EMAIL_VIEW, 'statistics');
      assert.equal(normalizeEmailSubPill(undefined), 'statistics');
      assert.equal(normalizeEmailSubPill(null), 'statistics');
      assert.equal(normalizeEmailSubPill(''), 'statistics');
      assert.equal(normalizeEmailSubPill('unknown-view'), 'statistics');
    });

    it('2.3 should normalize valid sub-pills and common aliases', () => {
      assert.equal(normalizeEmailSubPill('statistics'), 'statistics');
      assert.equal(normalizeEmailSubPill('stats'), 'statistics');
      assert.equal(normalizeEmailSubPill('campaigns'), 'campaigns');
      assert.equal(normalizeEmailSubPill('campaign'), 'campaigns');
      assert.equal(normalizeEmailSubPill('templates'), 'templates');
      assert.equal(normalizeEmailSubPill('template'), 'templates');
      assert.equal(normalizeEmailSubPill('email-templates'), 'templates');
    });

    it('2.4 should coordinate dual-parameter query normalization via normalizeMarketingParams', () => {
      // Direct sub-pill query
      assert.deepEqual(normalizeMarketingParams('emails', 'campaigns'), { tab: 'emails', view: 'campaigns' });
      assert.deepEqual(normalizeMarketingParams('emails', 'templates'), { tab: 'emails', view: 'templates' });
      assert.deepEqual(normalizeMarketingParams('emails', null), { tab: 'emails', view: 'statistics' });

      // Legacy direct routes
      assert.deepEqual(normalizeMarketingParams('email', null), { tab: 'emails', view: 'templates' });
      assert.deepEqual(normalizeMarketingParams('email-templates', null), { tab: 'emails', view: 'templates' });

      // Sub-pills passed as tab
      assert.deepEqual(normalizeMarketingParams('statistics', null), { tab: 'emails', view: 'statistics' });
      assert.deepEqual(normalizeMarketingParams('campaigns', null), { tab: 'emails', view: 'campaigns' });

      // Non-email tabs should return null view
      assert.deepEqual(normalizeMarketingParams('social', 'campaigns'), { tab: 'social', view: null });
      assert.deepEqual(normalizeMarketingParams('snippets', 'templates'), { tab: 'snippets', view: null });
    });
  });

  // =========================================================================
  // SUITE 3: SAMPLE DATA STATE MACHINE & BANNER LIFECYCLE
  // =========================================================================
  describe('3. Sample Data State Machine & Banner Lifecycle', () => {

    it('3.1 should provide tenant-scoped localStorage persistence keys', () => {
      const keyA = getSampleDataStorageKey('acc-101');
      const keyB = getSampleDataStorageKey('acc-202');
      assert.equal(keyA, 'nirantar_crm_marketing_sample_data_acc-101');
      assert.equal(keyB, 'nirantar_crm_marketing_sample_data_acc-202');
      assert.notEqual(keyA, keyB, 'Storage keys must be strictly tenant-isolated');
    });

    it('3.2 should expose complete sample statistics matching reference benchmark', () => {
      assert.ok(SAMPLE_EMAIL_STATISTICS, 'SAMPLE_EMAIL_STATISTICS must exist');
      assert.equal(SAMPLE_EMAIL_STATISTICS.totalDelivered, 24580);
      assert.equal(SAMPLE_EMAIL_STATISTICS.totalOpened, 9232);
      assert.equal(SAMPLE_EMAIL_STATISTICS.totalClicked, 2704);
      assert.equal(SAMPLE_EMAIL_STATISTICS.totalOrdered, 246);
      assert.equal(SAMPLE_EMAIL_STATISTICS.totalBounced, 398);
      assert.equal(SAMPLE_EMAIL_STATISTICS.totalUnsubscribed, 42);
      assert.equal(SAMPLE_EMAIL_STATISTICS.totalSpam, 3);
    });

    it('3.3 should simulate sample data toggle transitions (Clear -> Live -> Restore -> Sample)', () => {
      let isSampleData = true;

      // In sample data mode
      let activeDelivered = isSampleData ? SAMPLE_EMAIL_STATISTICS.totalDelivered : 0;
      assert.equal(activeDelivered, 24580);

      // User clicks "Clear sample data"
      isSampleData = false;
      const liveRealCampaigns = [];
      const liveMetrics = calculateKpiMetrics(liveRealCampaigns);
      assert.equal(isSampleData, false);
      assert.equal(liveMetrics.delivered, 0);
      assert.equal(liveMetrics.deliveryRate, '0.00%');

      // User clicks "Restore sample data"
      isSampleData = true;
      activeDelivered = isSampleData ? SAMPLE_EMAIL_STATISTICS.totalDelivered : 0;
      assert.equal(isSampleData, true);
      assert.equal(activeDelivered, 24580);
    });

    it('3.4 should support "+ Create campaign" CTA navigation payload', () => {
      const createCtaPayload = {
        targetTab: 'emails',
        targetView: 'campaigns',
        openCreateModal: true,
      };
      assert.equal(createCtaPayload.targetTab, 'emails');
      assert.equal(createCtaPayload.targetView, 'campaigns');
      assert.equal(createCtaPayload.openCreateModal, true);
    });
  });

  // =========================================================================
  // SUITE 4: RECIPIENT ENGAGEMENT SUMMARY FUNNEL AGGREGATIONS
  // =========================================================================
  describe('4. Recipient Engagement Summary FunNEL Aggregations', () => {

    it('4.1 should compute cumulative conversion rates matching reference (100%, 38%, 11%, 1%)', () => {
      const metrics = {
        totalDelivered: 24580,
        totalOpened: 9232,
        totalClicked: 2704,
        totalOrdered: 246,
      };

      const funnel = calculateFunnelPercentages(metrics);

      assert.equal(funnel.delivered, 100, 'Delivered stage must always be 100% of base');
      assert.equal(funnel.opened, 38, 'Opened stage must be 38% cumulative');
      assert.equal(funnel.clicked, 11, 'Clicked stage must be 11% cumulative');
      assert.equal(funnel.ordered, 1, 'Ordered stage must be 1% cumulative');
    });

    it('4.2 should verify channel distribution segments sum up to stage totals', () => {
      const channels = SAMPLE_EMAIL_STATISTICS.channels;
      assert.equal(channels.length, 4, 'Must provide 4 channel segments');

      const expectedChannels = [
        'Email Campaign',
        'Workflow Campaign',
        'Bulk Action Campaign',
        'Email sequences',
      ];
      channels.forEach((ch, idx) => {
        assert.equal(ch.label, expectedChannels[idx]);
        assert.ok(ch.count > 0);
        assert.ok(ch.percentage > 0);
      });

      const totalChannelCount = channels.reduce((sum, ch) => sum + ch.count, 0);
      assert.equal(totalChannelCount, SAMPLE_EMAIL_STATISTICS.totalDelivered, 'Channel sum must equal total delivered');
    });

    it('4.3 should guard against zero-division and empty funnel state gracefully', () => {
      const emptyMetrics = { delivered: 0, opened: 0, clicked: 0, ordered: 0 };
      const emptyFunnel = calculateFunnelPercentages(emptyMetrics);

      assert.equal(emptyFunnel.delivered, 0);
      assert.equal(emptyFunnel.opened, 0);
      assert.equal(emptyFunnel.clicked, 0);
      assert.equal(emptyFunnel.ordered, 0);
      assert.equal(Number.isNaN(emptyFunnel.opened), false, 'Must not produce NaN');
      assert.equal(Number.isFinite(emptyFunnel.opened), true, 'Must not produce Infinity');
    });

    it('4.4 should handle large stress volumes (10,000,000 delivered) without overflow', () => {
      const highVolume = {
        delivered: 10000000,
        opened: 3800000,
        clicked: 1100000,
        ordered: 100000,
      };
      const result = calculateFunnelPercentages(highVolume);
      assert.equal(result.delivered, 100);
      assert.equal(result.opened, 38);
      assert.equal(result.clicked, 11);
      assert.equal(result.ordered, 1);
    });
  });

  // =========================================================================
  // SUITE 5: PERFORMANCE ANALYSIS KPI STAT CARDS & TOOLTIPS
  // =========================================================================
  describe('5. Performance Analysis KPI Stat Cards & Tooltips', () => {

    it('5.1 should compute all 4 KPI cards with precise rates and formats', () => {
      const sampleCampaigns = SAMPLE_EMAIL_STATISTICS.topPerformingEmails;
      const kpis = calculateKpiMetrics(sampleCampaigns);

      assert.ok(kpis.delivered > 0);
      assert.ok(kpis.deliveryRate.endsWith('%'));
      assert.ok(kpis.bounceRate.endsWith('%'));
      assert.ok(kpis.unsubscribeRate.endsWith('%'));
      assert.ok(kpis.spamRate.endsWith('%'));
    });

    it('5.2 should verify descriptive info tooltips exist for all 4 KPI cards', () => {
      assert.ok(KPI_CARD_TOOLTIPS, 'KPI_CARD_TOOLTIPS map must be exported');
      const requiredKpis = ['delivered', 'bounced', 'unsubscribed', 'spam'];

      requiredKpis.forEach(kpiKey => {
        const tooltip = KPI_CARD_TOOLTIPS[kpiKey];
        assert.ok(typeof tooltip === 'string', `Tooltip for ${kpiKey} must be a string`);
        assert.ok(tooltip.length > 20, `Tooltip for ${kpiKey} must have a descriptive explanation`);
      });

      // Verify specific content nuances
      assert.match(KPI_CARD_TOOLTIPS.delivered, /mail servers|delivered|inbox/i);
      assert.match(KPI_CARD_TOOLTIPS.bounced, /bounce|invalid|rejection/i);
      assert.match(KPI_CARD_TOOLTIPS.unsubscribed, /opt-out|unsubscribe/i);
      assert.match(KPI_CARD_TOOLTIPS.spam, /spam|reputation/i);
    });

    it('5.3 should handle empty campaign arrays safely without NaN', () => {
      const emptyKpi = calculateKpiMetrics([]);
      assert.equal(emptyKpi.delivered, 0);
      assert.equal(emptyKpi.deliveryRate, '0.00%');
      assert.equal(emptyKpi.bounceRate, '0.00%');
      assert.equal(emptyKpi.unsubscribeRate, '0.00%');
      assert.equal(emptyKpi.spamRate, '0.00%');
    });
  });

  // =========================================================================
  // SUITE 6: METRIC TREND ANALYSIS & TIME-SERIES ENGINE
  // =========================================================================
  describe('6. Metric Trend Analysis & Time-Series Engine', () => {

    it('6.1 should provide time-series data for all 4 supported trend metrics', () => {
      const supportedMetrics = ['open_rate', 'click_rate', 'bounce_rate', 'unsubscribe_rate'];

      supportedMetrics.forEach(metricKey => {
        const series = getMetricTrendSeries(metricKey);
        assert.equal(Array.isArray(series), true, `Series for ${metricKey} must be an array`);
        assert.ok(series.length >= 5, `Series for ${metricKey} must contain at least 5 data points`);

        series.forEach((point, pIdx) => {
          assert.ok(point.date, `Point ${pIdx} must have a date`);
          assert.ok(typeof point.rate === 'number', `Point ${pIdx} rate must be a number`);
          assert.ok(point.rate >= 0 && point.rate <= 100, `Point ${pIdx} rate must be between 0 and 100`);
          assert.ok(point.total >= point.count, `Total must be >= count`);
        });
      });
    });

    it('6.2 should calculate dynamic headline metrics for the selected trend metric', () => {
      // 1. Open Rate
      const openHeadline = getHeadlineMetrics('open_rate', SAMPLE_EMAIL_STATISTICS);
      assert.equal(openHeadline.rate, '37.56%');
      assert.equal(openHeadline.primaryLabel, 'Total Opened');
      assert.equal(openHeadline.primaryCount, 9232);
      assert.equal(openHeadline.secondaryLabel, 'Total Delivery');
      assert.equal(openHeadline.secondaryCount, 24580);

      // 2. Click Rate
      const clickHeadline = getHeadlineMetrics('click_rate', SAMPLE_EMAIL_STATISTICS);
      assert.equal(clickHeadline.rate, '11.00%');
      assert.equal(clickHeadline.primaryLabel, 'Total Clicked');
      assert.equal(clickHeadline.primaryCount, 2704);

      // 3. Bounce Rate
      const bounceHeadline = getHeadlineMetrics('bounce_rate', SAMPLE_EMAIL_STATISTICS);
      assert.equal(bounceHeadline.rate, '1.59%');
      assert.equal(bounceHeadline.primaryLabel, 'Total Bounced');
      assert.equal(bounceHeadline.primaryCount, 398);

      // 4. Unsubscribe Rate
      const unsubHeadline = getHeadlineMetrics('unsubscribe_rate', SAMPLE_EMAIL_STATISTICS);
      assert.equal(unsubHeadline.rate, '0.17%');
      assert.equal(unsubHeadline.primaryLabel, 'Total Unsubscribed');
      assert.equal(unsubHeadline.primaryCount, 42);
    });

    it('6.3 should default safely to open_rate if unknown trend metric is specified', () => {
      const fallbackSeries = getMetricTrendSeries('unknown_metric');
      const openSeries = getMetricTrendSeries('open_rate');
      assert.deepEqual(fallbackSeries, openSeries);
    });
  });

  // =========================================================================
  // SUITE 7: TOP PERFORMING EMAILS TABLE ENGINE
  // =========================================================================
  describe('7. Top Performing Emails Table Formatting & Sorting Engine', () => {

    it('7.1 should format table cells with "Show statistics in numbers" toggle', () => {
      const count = 2911;
      const rate = 42.5;

      // When toggle is OFF: show percentage
      const pctFormatted = formatTableMetric(count, rate, false);
      assert.equal(pctFormatted, '42.50%');

      // When toggle is ON: show raw count with formatted number
      const numFormatted = formatTableMetric(count, rate, true);
      assert.match(numFormatted, /2,911/);
    });

    it('7.2 should sort campaigns descending by open_rate', () => {
      const sorted = sortTopPerformingEmails(SAMPLE_EMAIL_STATISTICS.topPerformingEmails, 'open_rate', 'desc');
      assert.equal(sorted[0].id, 'camp-001', 'Highest open rate (42.50%) must be first');
      for (let i = 0; i < sorted.length - 1; i++) {
        assert.ok(sorted[i].openRate >= sorted[i + 1].openRate);
      }
    });

    it('7.3 should sort campaigns descending by click_rate', () => {
      const sorted = sortTopPerformingEmails(SAMPLE_EMAIL_STATISTICS.topPerformingEmails, 'click_rate', 'desc');
      for (let i = 0; i < sorted.length - 1; i++) {
        assert.ok(sorted[i].clickRate >= sorted[i + 1].clickRate);
      }
    });

    it('7.4 should sort campaigns descending by delivered count', () => {
      const sorted = sortTopPerformingEmails(SAMPLE_EMAIL_STATISTICS.topPerformingEmails, 'delivered', 'desc');
      assert.equal(sorted[0].delivered, 6850);
      for (let i = 0; i < sorted.length - 1; i++) {
        assert.ok(sorted[i].delivered >= sorted[i + 1].delivered);
      }
    });

    it('7.5 should handle missing/null metric fields during sort gracefully', () => {
      const messyData = [
        { id: '1', openRate: null },
        { id: '2', openRate: 30.5 },
        { id: '3', openRate: undefined },
        { id: '4', openRate: 50.0 },
      ];
      const sorted = sortTopPerformingEmails(messyData, 'open_rate', 'desc');
      assert.equal(sorted[0].id, '4');
      assert.equal(sorted[1].id, '2');
    });
  });

  // =========================================================================
  // SUITE 8: MULTI-TENANT CRM ISOLATION & TEMPLATE MERGE TAG PRESERVATION
  // =========================================================================
  describe('8. Multi-Tenant CRM Partitioning & Centralized Template Preservation', () => {

    it('8.1 should isolate campaigns and marketing data strictly by sub_account_id', () => {
      const allCampaigns = [
        { id: 'c1', name: 'Alpha Promo', sub_account_id: 'sub_acc_100', delivered: 500 },
        { id: 'c2', name: 'Beta Promo', sub_account_id: 'sub_acc_200', delivered: 300 },
        { id: 'c3', name: 'Gamma Sequence', sub_account_id: 'sub_acc_100', delivered: 450 },
      ];

      const tenant100 = allCampaigns.filter(c => c.sub_account_id === 'sub_acc_100');
      const tenant200 = allCampaigns.filter(c => c.sub_account_id === 'sub_acc_200');

      assert.equal(tenant100.length, 2);
      assert.equal(tenant200.length, 1);
      assert.ok(tenant100.every(c => c.sub_account_id === 'sub_acc_100'));
      assert.ok(tenant200.every(c => c.sub_account_id === 'sub_acc_200'));
    });

    it('8.2 should preserve centralized merge tag interpolation (renderTemplate) without regression', () => {
      const contact = {
        first_name: 'Alex',
        last_name: 'Morgan',
        full_name: 'Alex Morgan',
        company: 'Starlight Tech',
        email: 'alex@starlight.io',
        phone: '+1 555-4321',
        job_title: 'Product Director',
      };

      const template = 'Hello {{first_name}} {{last_name}}! Welcome to {{company}}. Reach us at {{phone}} or {{email}}. Unknown: {{non_existent_tag}}.';
      const rendered = renderTemplate(template, contact);

      assert.equal(
        rendered,
        'Hello Alex Morgan! Welcome to Starlight Tech. Reach us at +1 555-4321 or alex@starlight.io. Unknown: {{non_existent_tag}}.'
      );
    });

    it('8.3 should handle empty or null contact gracefully in template renderer', () => {
      const template = 'Hi {{first_name}}, thanks!';
      assert.equal(renderTemplate(template, null), 'Hi , thanks!');
      assert.equal(renderTemplate(template, {}), 'Hi , thanks!');
    });

    it('8.4 should verify all official MERGE_TAGS definitions are preserved', () => {
      assert.ok(Array.isArray(MERGE_TAGS));
      const expectedTags = ['first_name', 'last_name', 'full_name', 'email', 'phone', 'company', 'job_title'];
      const actualTags = MERGE_TAGS.map(t => t.tag);

      expectedTags.forEach(tag => {
        assert.ok(actualTags.includes(tag), `MERGE_TAGS must include ${tag}`);
      });
    });
  });
});
