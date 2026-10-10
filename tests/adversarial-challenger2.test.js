/**
 * Adversarial Stress & Edge Case Test Suite - Challenger 2 (Iteration 1)
 * 
 * Focus Areas:
 * 1. Sample Data Toggle State Machine & Tenant Isolation in localStorage
 * 2. Top Performing Emails Table Format Toggling & Sorting Resilience
 * 3. Preservation and Integrity of Existing Template Components
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  getSampleDataStorageKey,
  SAMPLE_EMAIL_STATISTICS,
  formatTableMetric,
  sortTopPerformingEmails,
  calculateFunnelPercentages,
  calculateKpiMetrics,
  normalizeMarketingParams,
} from '../src/components/marketing/marketingConstants.js';

import { renderTemplate, MERGE_TAGS } from '../src/lib/templateRender.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('Adversarial Challenge: State Machine, UI Behaviors & Preservation', () => {

  // ---------------------------------------------------------------------------
  // 1. SAMPLE DATA TOGGLE STATE MACHINE & TENANT ISOLATION
  // ---------------------------------------------------------------------------
  describe('1. Sample Data State Machine & localStorage Tenant Isolation', () => {

    // Mock localStorage implementation
    class MockLocalStorage {
      constructor() {
        this.store = {};
      }
      getItem(key) {
        return Object.prototype.hasOwnProperty.call(this.store, key) ? this.store[key] : null;
      }
      setItem(key, value) {
        this.store[key] = String(value);
      }
      removeItem(key) {
        delete this.store[key];
      }
      clear() {
        this.store = {};
      }
    }

    // Helper simulating EmailStatisticsView useSampleData hook logic
    function resolveInitialSampleDataState(storage, accountId) {
      const key = getSampleDataStorageKey(accountId);
      try {
        const stored = storage.getItem(key);
        return stored !== null ? stored !== 'false' : true;
      } catch {
        return true;
      }
    }

    function toggleSampleDataState(storage, accountId, currentState) {
      const key = getSampleDataStorageKey(accountId);
      const nextState = !currentState;
      try {
        storage.setItem(key, String(nextState));
      } catch {
        // ignore
      }
      return nextState;
    }

    it('1.1 should generate distinct, isolated storage keys for varied tenant IDs', () => {
      const tenants = [
        'tenant-alpha',
        'tenant-beta',
        'tenant_12345',
        'agency_sub_999',
        'tenant-with-special-chars-@!#$',
        'tenant.with.dots',
        '',
        null,
        undefined
      ];

      const keys = tenants.map(t => getSampleDataStorageKey(t));
      
      // Empty, null, undefined fallback to "default"
      assert.equal(getSampleDataStorageKey(''), 'nirantar_crm_marketing_sample_data_default');
      assert.equal(getSampleDataStorageKey(null), 'nirantar_crm_marketing_sample_data_default');
      assert.equal(getSampleDataStorageKey(undefined), 'nirantar_crm_marketing_sample_data_default');

      // Valid tenants must all be distinct
      const validKeys = [
        getSampleDataStorageKey('tenant-alpha'),
        getSampleDataStorageKey('tenant-beta'),
        getSampleDataStorageKey('tenant_12345'),
        getSampleDataStorageKey('agency_sub_999'),
      ];
      const uniqueKeys = new Set(validKeys);
      assert.equal(uniqueKeys.size, 4, 'All tenant keys must be strictly unique');
    });

    it('1.2 should guarantee state isolation between multiple tenants in localStorage', () => {
      const storage = new MockLocalStorage();
      const tenantA = 'account_corp_A';
      const tenantB = 'account_corp_B';
      const tenantC = 'account_corp_C';

      // Initial state: all tenants should default to true (sample data active)
      let stateA = resolveInitialSampleDataState(storage, tenantA);
      let stateB = resolveInitialSampleDataState(storage, tenantB);
      let stateC = resolveInitialSampleDataState(storage, tenantC);

      assert.equal(stateA, true);
      assert.equal(stateB, true);
      assert.equal(stateC, true);

      // Tenant A clears sample data
      stateA = toggleSampleDataState(storage, tenantA, stateA);
      assert.equal(stateA, false);

      // Verify Tenant B and Tenant C are unaffected
      assert.equal(resolveInitialSampleDataState(storage, tenantB), true);
      assert.equal(resolveInitialSampleDataState(storage, tenantC), true);

      // Tenant B clears sample data, Tenant A restores sample data
      stateB = toggleSampleDataState(storage, tenantB, stateB);
      stateA = toggleSampleDataState(storage, tenantA, stateA);

      assert.equal(stateA, true);
      assert.equal(stateB, false);
      assert.equal(resolveInitialSampleDataState(storage, tenantC), true);

      // Re-read directly from storage
      assert.equal(resolveInitialSampleDataState(storage, tenantA), true);
      assert.equal(resolveInitialSampleDataState(storage, tenantB), false);
    });

    it('1.3 should handle corrupted, unexpected or non-boolean strings in localStorage safely', () => {
      const storage = new MockLocalStorage();
      const tenant = 'test_corrupt_account';
      const key = getSampleDataStorageKey(tenant);

      // When stored is "false", should resolve to false
      storage.setItem(key, 'false');
      assert.equal(resolveInitialSampleDataState(storage, tenant), false);

      // When stored is "true", should resolve to true
      storage.setItem(key, 'true');
      assert.equal(resolveInitialSampleDataState(storage, tenant), true);

      // When stored is random string or number, should resolve to true (not 'false')
      storage.setItem(key, 'invalid_payload');
      assert.equal(resolveInitialSampleDataState(storage, tenant), true);

      storage.setItem(key, '');
      assert.equal(resolveInitialSampleDataState(storage, tenant), true);

      storage.setItem(key, '0');
      assert.equal(resolveInitialSampleDataState(storage, tenant), true);

      // When storage throws (e.g., SecurityError in private browsing), should fallback safely to true
      const throwingStorage = {
        getItem() { throw new Error('QuotaExceeded / SecurityError'); },
      };
      assert.equal(resolveInitialSampleDataState(throwingStorage, tenant), true);
    });

    it('1.4 should maintain state machine integrity across repeated toggle cycles', () => {
      const storage = new MockLocalStorage();
      const tenant = 'cycle_test_tenant';

      let state = resolveInitialSampleDataState(storage, tenant);
      assert.equal(state, true);

      for (let i = 0; i < 10; i++) {
        state = toggleSampleDataState(storage, tenant, state);
        const expected = i % 2 === 0 ? false : true;
        assert.equal(state, expected, `Cycle ${i} state mismatch`);
        assert.equal(resolveInitialSampleDataState(storage, tenant), expected);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 2. TOP PERFORMING EMAILS TABLE FORMAT TOGGLING & SORTING RESILIENCE
  // ---------------------------------------------------------------------------
  describe('2. Top Performing Emails Table Format Toggling & Sorting', () => {

    it('2.1 should format correctly when showStatisticsInNumbers is toggled OFF (percentage)', () => {
      // Standard rate
      assert.equal(formatTableMetric(2911, 42.5, false), '42.50%');
      assert.equal(formatTableMetric(986, 14.39, false), '14.39%');

      // Edge cases
      assert.equal(formatTableMetric(0, 0, false), '0.00%');
      assert.equal(formatTableMetric(null, null, false), '0.00%');
      assert.equal(formatTableMetric(undefined, undefined, false), '0.00%');
      assert.equal(formatTableMetric(100, 33.333333, false), '33.33%');
      assert.equal(formatTableMetric(100, 100, false), '100.00%');
    });

    it('2.2 should format correctly when showStatisticsInNumbers is toggled ON (numbers + 1-decimal pct)', () => {
      // Standard values
      assert.equal(formatTableMetric(2911, 42.5, true), '2,911 (42.5%)');
      assert.equal(formatTableMetric(986, 14.39, true), '986 (14.4%)');

      // Large numbers with comma separation (locale formatted)
      const largeNum = formatTableMetric(1250000, 50.0, true);
      assert.match(largeNum, /50\.0%/);
      assert.match(largeNum, /12.*000/);

      // Zero & empty values
      assert.equal(formatTableMetric(0, 0, true), '0 (0.0%)');
      assert.equal(formatTableMetric(null, null, true), '0 (0.0%)');
      assert.equal(formatTableMetric(undefined, undefined, true), '0 (0.0%)');
    });

    it('2.3 should sort campaigns robustly by open_rate, click_rate, delivered, and execution_date', () => {
      const dataset = [
        { id: '1', title: 'Campaign A', executionDate: '2026-10-01', delivered: 1000, openRate: 20.0, clickRate: 5.0 },
        { id: '2', title: 'Campaign B', executionDate: '2026-10-05', delivered: 5000, openRate: 50.0, clickRate: 15.0 },
        { id: '3', title: 'Campaign C', executionDate: '2026-09-20', delivered: 2500, openRate: 35.0, clickRate: 10.0 },
      ];

      // Sort open_rate desc
      const byOpenDesc = sortTopPerformingEmails(dataset, 'open_rate', 'desc');
      assert.deepEqual(byOpenDesc.map(c => c.id), ['2', '3', '1']);

      // Sort open_rate asc
      const byOpenAsc = sortTopPerformingEmails(dataset, 'open_rate', 'asc');
      assert.deepEqual(byOpenAsc.map(c => c.id), ['1', '3', '2']);

      // Sort click_rate desc
      const byClickDesc = sortTopPerformingEmails(dataset, 'click_rate', 'desc');
      assert.deepEqual(byClickDesc.map(c => c.id), ['2', '3', '1']);

      // Sort delivered desc
      const byDeliveredDesc = sortTopPerformingEmails(dataset, 'delivered', 'desc');
      assert.deepEqual(byDeliveredDesc.map(c => c.id), ['2', '3', '1']);

      // Sort execution_date desc
      const byDateDesc = sortTopPerformingEmails(dataset, 'execution_date', 'desc');
      assert.deepEqual(byDateDesc.map(c => c.id), ['2', '1', '3']);
    });

    it('2.4 should handle missing rates, NaN rates, and fallback calculation (opened / delivered)', () => {
      const dataWithoutExplicitRates = [
        { id: 'x1', title: 'Calculated 1', delivered: 1000, opened: 400, clicked: 100 }, // 40% open, 10% click
        { id: 'x2', title: 'Calculated 2', delivered: 2000, opened: 500, clicked: 300 }, // 25% open, 15% click
      ];

      const sortedByOpen = sortTopPerformingEmails(dataWithoutExplicitRates, 'open_rate', 'desc');
      assert.equal(sortedByOpen[0].id, 'x1', 'x1 has 40% computed open rate');
      assert.equal(sortedByOpen[1].id, 'x2', 'x2 has 25% computed open rate');

      const sortedByClick = sortTopPerformingEmails(dataWithoutExplicitRates, 'click_rate', 'desc');
      assert.equal(sortedByClick[0].id, 'x2', 'x2 has 15% computed click rate');
      assert.equal(sortedByClick[1].id, 'x1', 'x1 has 10% computed click rate');
    });

    it('2.5 should not mutate original dataset during sorting', () => {
      const original = [
        { id: '1', openRate: 10 },
        { id: '2', openRate: 50 },
      ];
      const copy = [...original];
      sortTopPerformingEmails(original, 'open_rate', 'desc');
      assert.deepEqual(original, copy, 'Original array order must remain unmutated');
    });
  });

  // ---------------------------------------------------------------------------
  // 3. PRESERVATION OF EXISTING TEMPLATE COMPONENTS
  // ---------------------------------------------------------------------------
  describe('3. Preservation & Integrity of Existing Template Components', () => {

    const emailTemplatesPath = path.resolve(__dirname, '../src/components/marketing/EmailTemplatesView.jsx');
    const smsTemplatesPath = path.resolve(__dirname, '../src/components/marketing/SmsTemplatesView.jsx');
    const templatesHubPath = path.resolve(__dirname, '../src/components/marketing/TemplatesHubView.jsx');
    const templateRenderPath = path.resolve(__dirname, '../src/lib/templateRender.js');

    it('3.1 should confirm EmailTemplatesView.jsx exists, is intact and unchanged', () => {
      assert.ok(fs.existsSync(emailTemplatesPath), 'EmailTemplatesView.jsx must exist');
      const content = fs.readFileSync(emailTemplatesPath, 'utf8');

      // Check key exports and structures
      assert.match(content, /export default function EmailTemplatesView/);
      assert.match(content, /const \[templates, setTemplates\] = useState/);
      assert.match(content, /where\("sub_account_id", "==", accountId\)/);
      assert.match(content, /renderTemplate/);
      assert.match(content, /MERGE_TAGS/);
      assert.ok(content.length > 5000, 'EmailTemplatesView.jsx must have full implementation');
    });

    it('3.2 should confirm SmsTemplatesView.jsx exists, is intact and unchanged', () => {
      assert.ok(fs.existsSync(smsTemplatesPath), 'SmsTemplatesView.jsx must exist');
      const content = fs.readFileSync(smsTemplatesPath, 'utf8');

      // Check key exports and structures
      assert.match(content, /export default function SmsTemplatesView/);
      assert.match(content, /const \[templates, setTemplates\] = useState/);
      assert.match(content, /where\("sub_account_id", "==", accountId\)/);
      assert.match(content, /renderTemplate/);
      assert.match(content, /MERGE_TAGS/);
      assert.ok(content.length > 5000, 'SmsTemplatesView.jsx must have full implementation');
    });

    it('3.3 should confirm TemplatesHubView.jsx seamlessly hosts both Email & SMS template engines', () => {
      assert.ok(fs.existsSync(templatesHubPath), 'TemplatesHubView.jsx must exist');
      const content = fs.readFileSync(templatesHubPath, 'utf8');

      assert.match(content, /import EmailTemplatesView from ["']\.\/EmailTemplatesView["']/);
      assert.match(content, /import SmsTemplatesView from ["']\.\/SmsTemplatesView["']/);
      assert.match(content, /<EmailTemplatesView accountId=\{accountId\} \/>/);
      assert.match(content, /<SmsTemplatesView accountId=\{accountId\} \/>/);
      assert.match(content, /templateType === ["']email["']/);
    });

    it('3.4 should stress-test merge tag rendering across all supported tags and adversarial inputs', () => {
      const fullContact = {
        first_name: 'John',
        last_name: 'Doe',
        full_name: 'John Doe',
        email: 'john@doe.com',
        phone: '+1 234 567 8900',
        company: 'Acme Corp',
        job_title: 'Chief Architect',
      };

      const testTemplate = `
        Dear {{first_name}},
        As {{job_title}} at {{company}}, we invite you to connect.
        Your email is {{email}} and phone is {{phone}}.
        Regards,
        System
      `;

      const rendered = renderTemplate(testTemplate, fullContact);
      assert.ok(!rendered.includes('{{first_name}}'));
      assert.ok(!rendered.includes('{{job_title}}'));
      assert.ok(!rendered.includes('{{company}}'));
      assert.ok(rendered.includes('Dear John,'));
      assert.ok(rendered.includes('Chief Architect at Acme Corp'));
      assert.ok(rendered.includes('john@doe.com'));

      // Adversarial: special regex characters inside template
      const trickyTemplate = 'Value: $100.50 (100% bonus) [tier 1] ^start {{first_name}} *end.';
      const trickyRendered = renderTemplate(trickyTemplate, fullContact);
      assert.ok(trickyRendered.includes('$100.50'));
      assert.ok(trickyRendered.includes('^start John *end.'));

      // Adversarial: recursive-looking tags
      const recursiveTag = 'Hello {{first_name}} {{first_name}}';
      assert.equal(renderTemplate(recursiveTag, { first_name: '{{first_name}}' }), 'Hello {{first_name}} {{first_name}}');
    });
  });
});
