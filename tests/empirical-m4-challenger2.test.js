/**
 * Empirical Adversarial Stress Test Suite - Milestone 4 Challenger 2
 * Deep adversarial testing of GoHighLevel CRM and Pipeline Engine.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { CrmTestHarness } from './helpers/crm-harness.js';
import { parseRFC4180Csv, parseContactsCsv, exportContactsToCsv } from '../src/utils/csvHelper.js';

describe('Milestone 4 Challenger 2 - Adversarial Stress & Hardening Test Track', () => {
  let crm;

  beforeEach(() => {
    crm = new CrmTestHarness();
  });

  describe('1. Extreme String & Unicode Ingestion', () => {
    it('1.1 should handle 10,000+ character strings in contact fields without crashing', async () => {
      const longString = 'A'.repeat(10000);
      const contact = await crm.createContact({
        first_name: 'SuperLong',
        last_name: 'User',
        company: longString,
        job_title: longString
      });

      assert.equal(contact.company.length, 10000);
      const fetched = await crm.getContact(contact.id);
      assert.equal(fetched.company.length, 10000);

      // Search matching within long string
      const searchRes = await crm.listContacts({ search: 'SuperLong' });
      assert.equal(searchRes.length, 1);
    });

    it('1.2 should handle complex multi-byte surrogate pairs, RTL and mixed symbols', async () => {
      const rtlText = 'مرحبا بك في نظام إدارة علاقات العملاء 🌟 👨‍👩‍👧‍👦 🚀';
      const contact = await crm.createContact({
        first_name: 'فاطمة',
        last_name: 'الزهراء',
        company: rtlText,
        tags: ['🌟-VIP', 'مهم-جداً']
      });

      assert.equal(contact.first_name, 'فاطمة');
      assert.equal(contact.company, rtlText);
      assert.deepEqual(contact.tags, ['🌟-VIP', 'مهم-جداً']);

      const found = await crm.listContacts({ search: 'فاطمة' });
      assert.equal(found.length, 1);
    });
  });

  describe('2. Financial Precision & Arithmetic Boundaries', () => {
    it('2.1 should correctly accumulate sub-cent decimals without NaN or infinite precision explosion', async () => {
      await crm.createDeal({ title: 'Micro 1', stage: 'Proposal', value: 0.1 });
      await crm.createDeal({ title: 'Micro 2', stage: 'Proposal', value: 0.2 });

      const agg = crm.getStageAggregation(null, 'Proposal');
      // In JS, 0.1 + 0.2 = 0.30000000000000004
      assert.ok(Math.abs(agg.totalValue - 0.3) < 0.000001);
    });

    it('2.2 should handle Infinity and -Infinity inputs safely', async () => {
      const dealInf = await crm.createDeal({ title: 'Inf Deal', stage: 'Proposal', value: Infinity });
      // Standard number handling
      assert.ok(typeof dealInf.value === 'number');

      const dealNegInf = await crm.createDeal({ title: 'Neg Inf Deal', stage: 'Proposal', value: -Infinity });
      assert.equal(dealNegInf.value, 0, 'Negative infinity should clamp to 0');
    });

    it('2.3 should correctly handle win rate calculation when all deals are lost vs won', async () => {
      // 0 deals
      assert.equal(crm.getDashboardMetrics().winRatePercentage, 0);

      // All won
      await crm.createDeal({ title: 'Won 1', stage: 'Closed Won', value: 100 });
      assert.equal(crm.getDashboardMetrics().winRatePercentage, 100);

      // 1 won, 1 lost
      await crm.createDeal({ title: 'Lost 1', stage: 'Negotiation', value: 100, status: 'lost' });
      assert.equal(crm.getDashboardMetrics().winRatePercentage, 50);

      // 1 won, 2 lost
      await crm.createDeal({ title: 'Lost 2', stage: 'Negotiation', value: 100, status: 'lost' });
      assert.equal(crm.getDashboardMetrics().winRatePercentage, 33);
    });
  });

  describe('3. Drag & Drop Robustness and State Transitions', () => {
    it('3.1 should maintain consistent stage aggregates during high-volume drag operations', async () => {
      const deals = [];
      for (let i = 0; i < 50; i++) {
        const d = await crm.createDeal({ title: `Deal ${i}`, stage: 'New Lead', value: 1000 });
        deals.push(d);
      }

      assert.equal(crm.getStageAggregation(null, 'New Lead').count, 50);
      assert.equal(crm.getStageAggregation(null, 'New Lead').totalValue, 50000);

      // Move 20 deals to Qualified
      for (let i = 0; i < 20; i++) {
        await crm.handleDropDeal({ dealId: deals[i].id, targetStage: 'Qualified' });
      }

      // Move 10 deals to Closed Won
      for (let i = 20; i < 30; i++) {
        await crm.handleDropDeal({ dealId: deals[i].id, targetStage: 'Closed Won' });
      }

      const leadAgg = crm.getStageAggregation(null, 'New Lead');
      const qualAgg = crm.getStageAggregation(null, 'Qualified');
      const wonAgg = crm.getStageAggregation(null, 'Closed Won');

      assert.equal(leadAgg.count, 20);
      assert.equal(leadAgg.totalValue, 20000);

      assert.equal(qualAgg.count, 20);
      assert.equal(qualAgg.totalValue, 20000);

      assert.equal(wonAgg.count, 10);
      assert.equal(wonAgg.totalValue, 10000);

      const metrics = crm.getDashboardMetrics();
      assert.equal(metrics.revenueWon, 10000);
      assert.equal(metrics.totalOpenPipelineValue, 40000);
      assert.equal(metrics.openDealsCount, 40);
      assert.equal(metrics.wonDealsCount, 10);
    });

    it('3.2 should properly handle bottom drop dock status overrides to abandoned', async () => {
      const deal = await crm.createDeal({ title: 'Stalled Prospect', stage: 'Qualified', value: 35000 });
      const dropped = await crm.handleDropDeal({
        dealId: deal.id,
        targetStage: 'Qualified',
        targetStatusOverride: 'abandoned'
      });

      assert.equal(dropped.status, 'abandoned');
      const metrics = crm.getDashboardMetrics();
      assert.equal(metrics.totalOpenPipelineValue, 0, 'Abandoned deals should not be counted in open pipeline value');
    });
  });

  describe('4. Bulk Operations & Cascade Safety', () => {
    it('4.1 should handle bulk tagging with empty list and non-existent IDs gracefully', async () => {
      const count1 = await crm.bulkAddTag([], 'VIP');
      assert.equal(count1, 0);

      const count2 = await crm.bulkAddTag(['non_existent_1', 'non_existent_2'], 'VIP');
      assert.equal(count2, 0);

      const count3 = await crm.bulkAddTag(['non_existent_1'], '');
      assert.equal(count3, 0);
    });

    it('4.2 should handle bulk delete with non-existent IDs without throwing', async () => {
      const deletedCount = await crm.bulkDeleteContacts(['non_1', 'non_2']);
      assert.equal(deletedCount, 0);
    });
  });

  describe('5. Production CSV Parser RFC-4180 Adversarial Checks', () => {
    it('5.1 should parse complex quoted fields with commas and double quotes using production csvHelper', () => {
      const csv = 'first_name,last_name,email,company,status\n"John ""The Boss""","O\'Hara, Jr.",john@boss.com,"Widgets, Gadgets & ""More"", Inc.",customer';
      const rows = parseRFC4180Csv(csv);
      assert.equal(rows.length, 2);
      assert.equal(rows[1][0], 'John "The Boss"');
      assert.equal(rows[1][1], "O'Hara, Jr.");
      assert.equal(rows[1][2], 'john@boss.com');
      assert.equal(rows[1][3], 'Widgets, Gadgets & "More", Inc.');
      assert.equal(rows[1][4], 'customer');

      const contacts = parseContactsCsv(csv);
      assert.equal(contacts.length, 1);
      assert.equal(contacts[0].first_name, 'John "The Boss"');
      assert.equal(contacts[0].last_name, "O'Hara, Jr.");
      assert.equal(contacts[0].company, 'Widgets, Gadgets & "More", Inc.');
      assert.equal(contacts[0].status, 'customer');
    });

    it('5.2 should handle empty or invalid CSV inputs safely', async () => {
      const res1 = await crm.importContactsCsv('');
      assert.equal(res1, 0);

      const res2 = await crm.importContactsCsv(null);
      assert.equal(res2, 0);

      const res3 = await crm.importContactsCsv('first_name,last_name');
      assert.equal(res3, 0, 'Header-only CSV returns 0');
    });
  });
});
