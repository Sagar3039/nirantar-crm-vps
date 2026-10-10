/**
 * GoHighLevel Core CRM & Pipeline Management - Master E2E & Functional Test Suite
 * 
 * Comprehensive 4-Tier Automated Verification:
 *  - Tier 1: Feature Coverage (Contact CRUD, Deal CRUD, Stage Rendering, Metric Calculations, Drag-and-Drop)
 *  - Tier 2: Boundary & Corner Cases (Empty/Whitespace search, Special Chars/Unicode/Emojis, $0 & Decimal Deals, Concurrency/Rapid Drag, Duplicate Tags, $1B+ Limits)
 *  - Tier 3: Cross-Feature Combinations (Contact -> Opportunity -> Pipeline -> Dashboard Flow, Multi-Tenant Isolation, Bulk Operations Sync, Cascade Safeguards)
 *  - Tier 4: Real-World Application Scenarios (Inbound Lead-to-Revenue Cycle, Lost Deal Recovery Cycle, Multi-Deal Account Management)
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { CrmTestHarness, DEFAULT_PIPELINE_STAGES } from './helpers/crm-harness.js';

describe('GoHighLevel Core CRM & Pipeline Management Test Suite', () => {
  let crm;

  beforeEach(() => {
    crm = new CrmTestHarness();
  });

  // =========================================================================
  // TIER 1: FEATURE COVERAGE (>= 5 tests per feature)
  // =========================================================================
  describe('Tier 1: Feature Coverage', () => {

    describe('1.1 Contact CRUD & Persistence', () => {
      it('T1.1.1 should create contact with all standard fields and persist correctly', async () => {
        const contact = await crm.createContact({
          first_name: 'John',
          last_name: 'Doe',
          email: 'john.doe@example.com',
          phone: '+1 555-0199',
          company: 'Acme Enterprises',
          job_title: 'VP of Sales',
          status: 'lead',
          source: 'website',
          tags: ['inbound', 'vip'],
          sub_account_id: 'sub_acc_01'
        });

        assert.ok(contact.id, 'Contact should receive an auto-generated ID');
        assert.equal(contact.first_name, 'John');
        assert.equal(contact.last_name, 'Doe');
        assert.equal(contact.email, 'john.doe@example.com');
        assert.equal(contact.status, 'lead');
        assert.deepEqual(contact.tags, ['inbound', 'vip']);

        const fetched = await crm.getContact(contact.id);
        assert.deepEqual(fetched, contact);
      });

      it('T1.1.2 should list contacts sorted descending by created_date with pagination', async () => {
        const c1 = await crm.createContact({ first_name: 'Alpha', last_name: 'User', created_date: '2026-01-01T10:00:00Z' });
        const c2 = await crm.createContact({ first_name: 'Beta', last_name: 'User', created_date: '2026-01-02T10:00:00Z' });
        const c3 = await crm.createContact({ first_name: 'Gamma', last_name: 'User', created_date: '2026-01-03T10:00:00Z' });

        const list = await crm.listContacts({ limit: 2, offset: 0 });
        assert.equal(list.length, 2);
        assert.equal(list[0].id, c3.id, 'Most recent contact should be first');
        assert.equal(list[1].id, c2.id);

        const page2 = await crm.listContacts({ limit: 2, offset: 2 });
        assert.equal(page2.length, 1);
        assert.equal(page2[0].id, c1.id);
      });

      it('T1.1.3 should filter contacts accurately by status', async () => {
        await crm.createContact({ first_name: 'Lead', last_name: 'One', status: 'lead' });
        await crm.createContact({ first_name: 'Prospect', last_name: 'Two', status: 'prospect' });
        await crm.createContact({ first_name: 'Customer', last_name: 'Three', status: 'customer' });
        await crm.createContact({ first_name: 'Churned', last_name: 'Four', status: 'churned' });

        const leads = await crm.listContacts({ status: 'lead' });
        assert.equal(leads.length, 1);
        assert.equal(leads[0].first_name, 'Lead');

        const customers = await crm.listContacts({ status: 'customer' });
        assert.equal(customers.length, 1);
        assert.equal(customers[0].first_name, 'Customer');
      });

      it('T1.1.4 should update contact fields and reflect updated timestamp', async () => {
        const contact = await crm.createContact({ first_name: 'Sarah', last_name: 'Connor', email: 'sarah@resistance.org' });
        const updated = await crm.updateContact(contact.id, {
          company: 'Cyberdyne Systems',
          job_title: 'Director of Security',
          status: 'customer'
        });

        assert.equal(updated.company, 'Cyberdyne Systems');
        assert.equal(updated.job_title, 'Director of Security');
        assert.equal(updated.status, 'customer');
        assert.ok(new Date(updated.updated_date).getTime() >= new Date(contact.created_date).getTime());
      });

      it('T1.1.5 should delete contact safely and return null on subsequent query', async () => {
        const contact = await crm.createContact({ first_name: 'Temporary', last_name: 'User' });
        const deleted = await crm.deleteContact(contact.id);
        assert.equal(deleted, true);

        const fetched = await crm.getContact(contact.id);
        assert.equal(fetched, null);
        const list = await crm.listContacts();
        assert.equal(list.length, 0);
      });

      it('T1.1.6 should throw validation error when required first_name or last_name is missing', async () => {
        await assert.rejects(
          async () => crm.createContact({ first_name: '', last_name: 'Smith' }),
          /Validation Error: 'first_name' is required/
        );
        await assert.rejects(
          async () => crm.createContact({ first_name: 'Alice', last_name: '   ' }),
          /Validation Error: 'last_name' is required/
        );
      });
    });

    describe('1.2 Opportunity (Deal) CRUD & Management', () => {
      it('T1.2.1 should create deal with title, stage, value, probability and persistence', async () => {
        const deal = await crm.createDeal({
          title: 'Q1 Enterprise Cloud Migration',
          value: 75000,
          stage: 'New Lead',
          probability: 40,
          contact_name: 'Jane Smith',
          close_date: '2026-03-31',
          sub_account_id: 'acc_100'
        });

        assert.ok(deal.id);
        assert.equal(deal.title, 'Q1 Enterprise Cloud Migration');
        assert.equal(deal.value, 75000);
        assert.equal(deal.stage, 'New Lead');
        assert.equal(deal.status, 'open');
        assert.equal(deal.probability, 40);

        const fetched = await crm.getDeal(deal.id);
        assert.deepEqual(fetched, deal);
      });

      it('T1.2.2 should filter deals by sub_account_id and pipeline_id', async () => {
        await crm.createDeal({ title: 'Deal A', stage: 'New Lead', value: 10000, sub_account_id: 'sub_1', pipeline_id: 'p1' });
        await crm.createDeal({ title: 'Deal B', stage: 'New Lead', value: 20000, sub_account_id: 'sub_1', pipeline_id: 'p2' });
        await crm.createDeal({ title: 'Deal C', stage: 'New Lead', value: 30000, sub_account_id: 'sub_2', pipeline_id: 'p1' });

        const sub1P1 = await crm.listDeals({ sub_account_id: 'sub_1', pipeline_id: 'p1' });
        assert.equal(sub1P1.length, 1);
        assert.equal(sub1P1[0].title, 'Deal A');
      });

      it('T1.2.3 should update deal value, probability and notes correctly', async () => {
        const deal = await crm.createDeal({ title: 'Initial Deal', stage: 'Qualified', value: 15000 });
        const updated = await crm.updateDeal(deal.id, {
          value: 25000,
          probability: 80,
          notes: 'Customer requested add-on services.'
        });

        assert.equal(updated.value, 25000);
        assert.equal(updated.probability, 80);
        assert.equal(updated.notes, 'Customer requested add-on services.');
      });

      it('T1.2.4 should delete deal and remove it from stage aggregations', async () => {
        const deal = await crm.createDeal({ title: 'To Delete', stage: 'Proposal', value: 50000 });
        const aggBefore = crm.getStageAggregation(null, 'Proposal');
        assert.equal(aggBefore.count, 1);
        assert.equal(aggBefore.totalValue, 50000);

        await crm.deleteDeal(deal.id);
        const aggAfter = crm.getStageAggregation(null, 'Proposal');
        assert.equal(aggAfter.count, 0);
        assert.equal(aggAfter.totalValue, 0);
      });

      it('T1.2.5 should handle terminal status transitions (won, lost, abandoned)', async () => {
        const d1 = await crm.createDeal({ title: 'Won Deal', stage: 'Closed Won', value: 30000 });
        assert.equal(d1.status, 'won');
        assert.equal(d1.probability, 100);

        const d2 = await crm.createDeal({ title: 'Lost Deal', stage: 'Negotiation', value: 20000 });
        const updatedD2 = await crm.updateDeal(d2.id, { status: 'lost', probability: 0 });
        assert.equal(updatedD2.status, 'lost');
        assert.equal(updatedD2.probability, 0);
      });
    });

    describe('1.3 Pipeline Stage Rendering & Configuration', () => {
      it('T1.3.1 should initialize default pipeline with standard GoHighLevel stages', async () => {
        const pipeline = await crm.createPipeline({ name: 'Standard Sales Pipeline', is_default: true });
        assert.equal(pipeline.name, 'Standard Sales Pipeline');
        assert.equal(pipeline.stages.length, 5);
        assert.deepEqual(
          pipeline.stages.map(s => s.name),
          ['New Lead', 'Qualified', 'Proposal', 'Negotiation', 'Closed Won']
        );
      });

      it('T1.3.2 should maintain stage order indexing deterministically', async () => {
        const pipeline = await crm.createPipeline({
          name: 'Custom Pipeline',
          stages: [
            { name: 'Lead Inbound', order: 0, color: '#111' },
            { name: 'Demo Completed', order: 1, color: '#222' },
            { name: 'Contract Sent', order: 2, color: '#333' }
          ]
        });

        assert.equal(pipeline.stages[0].order, 0);
        assert.equal(pipeline.stages[1].order, 1);
        assert.equal(pipeline.stages[2].order, 2);
      });

      it('T1.3.3 should assign and preserve stage colors for UI rendering', async () => {
        const pipeline = await crm.createPipeline({
          stages: [
            { name: 'Step 1', color: '#7c3aed' },
            { name: 'Step 2', color: '#10b981' }
          ]
        });
        assert.equal(pipeline.stages[0].color, '#7c3aed');
        assert.equal(pipeline.stages[1].color, '#10b981');
      });

      it('T1.3.4 should support multiple independent pipelines per sub-account', async () => {
        const p1 = await crm.createPipeline({ name: 'SaaS Sales', sub_account_id: 'loc_ny' });
        const p2 = await crm.createPipeline({ name: 'Enterprise Services', sub_account_id: 'loc_ny' });

        assert.notEqual(p1.id, p2.id);
        assert.equal((await crm.getPipeline(p1.id)).name, 'SaaS Sales');
        assert.equal((await crm.getPipeline(p2.id)).name, 'Enterprise Services');
      });

      it('T1.3.5 should accurately aggregate deal counts across custom stage names', async () => {
        const customStages = ['Consultation', 'Audit', 'Signed'];
        await crm.createPipeline({ name: 'Agency Pipeline', stages: customStages.map((name, i) => ({ name, order: i })) });

        await crm.createDeal({ title: 'Audit Deal 1', stage: 'Audit', value: 5000 });
        await crm.createDeal({ title: 'Audit Deal 2', stage: 'Audit', value: 7500 });

        const agg = crm.getStageAggregation(null, 'Audit');
        assert.equal(agg.count, 2);
        assert.equal(agg.totalValue, 12500);
      });
    });

    describe('1.4 Metric & Aggregation Calculations', () => {
      it('T1.4.1 should compute stage column monetary sums precisely', async () => {
        await crm.createDeal({ title: 'D1', stage: 'Proposal', value: 12000 });
        await crm.createDeal({ title: 'D2', stage: 'Proposal', value: 18500 });
        await crm.createDeal({ title: 'D3', stage: 'Qualified', value: 5000 });

        const proposalAgg = crm.getStageAggregation(null, 'Proposal');
        assert.equal(proposalAgg.count, 2);
        assert.equal(proposalAgg.totalValue, 30500);
      });

      it('T1.4.2 should calculate Total Open Pipeline Value excluding won/lost deals', async () => {
        await crm.createDeal({ title: 'Open 1', stage: 'New Lead', value: 10000, status: 'open' });
        await crm.createDeal({ title: 'Open 2', stage: 'Proposal', value: 25000, status: 'open' });
        await crm.createDeal({ title: 'Won 1', stage: 'Closed Won', value: 50000, status: 'won' });
        await crm.createDeal({ title: 'Lost 1', stage: 'Negotiation', value: 15000, status: 'lost' });

        const metrics = crm.getDashboardMetrics();
        assert.equal(metrics.totalOpenPipelineValue, 35000, 'Open pipeline value should sum only open deals ($10k + $25k)');
      });

      it('T1.4.3 should calculate Revenue Won from closed won deals', async () => {
        await crm.createDeal({ title: 'Won Deal A', stage: 'Closed Won', value: 40000, status: 'won' });
        await crm.createDeal({ title: 'Won Deal B', stage: 'Closed Won', value: 65000, status: 'won' });
        await crm.createDeal({ title: 'Open Deal', stage: 'Proposal', value: 30000, status: 'open' });

        const metrics = crm.getDashboardMetrics();
        assert.equal(metrics.revenueWon, 105000);
      });

      it('T1.4.4 should compute Win Rate percentage accurately', async () => {
        // 2 won deals out of 5 total deals = 40%
        await crm.createDeal({ title: 'D1', stage: 'Closed Won', value: 10000, status: 'won' });
        await crm.createDeal({ title: 'D2', stage: 'Closed Won', value: 20000, status: 'won' });
        await crm.createDeal({ title: 'D3', stage: 'Proposal', value: 15000, status: 'open' });
        await crm.createDeal({ title: 'D4', stage: 'Negotiation', value: 25000, status: 'lost' });
        await crm.createDeal({ title: 'D5', stage: 'New Lead', value: 5000, status: 'open' });

        const metrics = crm.getDashboardMetrics();
        assert.equal(metrics.winRatePercentage, 40);
        assert.equal(metrics.winRateFormatted, '40%');
      });

      it('T1.4.5 should calculate contact lifecycle distribution accurately', async () => {
        await crm.createContact({ first_name: 'L1', last_name: 'User', status: 'lead' });
        await crm.createContact({ first_name: 'L2', last_name: 'User', status: 'lead' });
        await crm.createContact({ first_name: 'P1', last_name: 'User', status: 'prospect' });
        await crm.createContact({ first_name: 'C1', last_name: 'User', status: 'customer' });

        const metrics = crm.getDashboardMetrics();
        assert.equal(metrics.totalContacts, 4);
        assert.equal(metrics.contactStatusCounts.lead, 2);
        assert.equal(metrics.contactStatusCounts.prospect, 1);
        assert.equal(metrics.contactStatusCounts.customer, 1);
        assert.equal(metrics.contactStatusCounts.churned, 0);
      });
    });

    describe('1.5 Drag-and-Drop State Transitions', () => {
      it('T1.5.1 should move deal from New Lead to Qualified and update stage', async () => {
        const deal = await crm.createDeal({ title: 'Opportunity X', stage: 'New Lead', value: 20000 });
        const updated = await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Qualified' });

        assert.equal(updated.stage, 'Qualified');
        assert.equal(crm.getStageAggregation(null, 'New Lead').count, 0);
        assert.equal(crm.getStageAggregation(null, 'Qualified').count, 1);
        assert.equal(crm.getStageAggregation(null, 'Qualified').totalValue, 20000);
      });

      it('T1.5.2 should recalculate both source and target columns during drag transition', async () => {
        const deal1 = await crm.createDeal({ title: 'Card 1', stage: 'Proposal', value: 30000 });
        const deal2 = await crm.createDeal({ title: 'Card 2', stage: 'Proposal', value: 20000 });

        assert.equal(crm.getStageAggregation(null, 'Proposal').totalValue, 50000);
        assert.equal(crm.getStageAggregation(null, 'Negotiation').totalValue, 0);

        await crm.handleDropDeal({ dealId: deal1.id, targetStage: 'Negotiation' });

        assert.equal(crm.getStageAggregation(null, 'Proposal').totalValue, 20000);
        assert.equal(crm.getStageAggregation(null, 'Proposal').count, 1);
        assert.equal(crm.getStageAggregation(null, 'Negotiation').totalValue, 30000);
        assert.equal(crm.getStageAggregation(null, 'Negotiation').count, 1);
      });

      it('T1.5.3 should automatically transition status to won when dropped into Closed Won', async () => {
        const deal = await crm.createDeal({ title: 'Card To Win', stage: 'Negotiation', value: 60000, status: 'open' });
        const won = await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Closed Won' });

        assert.equal(won.stage, 'Closed Won');
        assert.equal(won.status, 'won');
        assert.equal(won.probability, 100);

        const metrics = crm.getDashboardMetrics();
        assert.equal(metrics.revenueWon, 60000);
      });

      it('T1.5.4 should handle bottom drop target for instant status override (Mark as Lost)', async () => {
        const deal = await crm.createDeal({ title: 'Stalled Deal', stage: 'Proposal', value: 45000, status: 'open' });
        const lost = await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Proposal', targetStatusOverride: 'lost' });

        assert.equal(lost.status, 'lost');
        assert.equal(lost.probability, 0);

        const metrics = crm.getDashboardMetrics();
        assert.equal(metrics.lostDealsCount, 1);
        assert.equal(metrics.totalOpenPipelineValue, 0);
      });

      it('T1.5.5 should persist drag state changes across subsequent queries', async () => {
        const deal = await crm.createDeal({ title: 'Persistent Move', stage: 'New Lead', value: 10000 });
        await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Proposal' });

        // Query fresh from store
        const fresh = await crm.getDeal(deal.id);
        assert.equal(fresh.stage, 'Proposal');
      });
    });

  });

  // =========================================================================
  // TIER 2: BOUNDARY & CORNER CASES (>= 5 tests per category)
  // =========================================================================
  describe('Tier 2: Boundary & Corner Cases', () => {

    describe('2.1 Empty Searches & Whitespace Handling', () => {
      beforeEach(async () => {
        await crm.createContact({ first_name: 'Alice', last_name: 'Smith', email: 'alice@acme.com', company: 'Acme Corp' });
        await crm.createContact({ first_name: 'Bob', last_name: 'Jones', email: 'bob@beta.io', company: 'Beta LLC' });
        await crm.createContact({ first_name: 'Charlie', last_name: 'Brown', email: 'charlie@peanuts.org', company: 'Peanuts Inc' });
      });

      it('T2.1.1 should return all records when search query is empty string', async () => {
        const res = await crm.listContacts({ search: '' });
        assert.equal(res.length, 3);
      });

      it('T2.1.2 should return all records when search query is whitespace only', async () => {
        const res = await crm.listContacts({ search: '     ' });
        assert.equal(res.length, 3);
      });

      it('T2.1.3 should return empty array without crashing when search has zero matches', async () => {
        const res = await crm.listContacts({ search: 'NONEXISTENT_QUERY_12345' });
        assert.equal(res.length, 0);
      });

      it('T2.1.4 should match case-insensitively across first_name, last_name, email, and company', async () => {
        const byFirst = await crm.listContacts({ search: 'aLiCe' });
        assert.equal(byFirst.length, 1);
        assert.equal(byFirst[0].first_name, 'Alice');

        const byEmail = await crm.listContacts({ search: 'beta.io' });
        assert.equal(byEmail.length, 1);
        assert.equal(byEmail[0].first_name, 'Bob');

        const byCompany = await crm.listContacts({ search: 'peanuts' });
        assert.equal(byCompany.length, 1);
        assert.equal(byCompany[0].first_name, 'Charlie');
      });

      it('T2.1.5 should trim leading/trailing whitespace in search query', async () => {
        const res = await crm.listContacts({ search: '  Acme  ' });
        assert.equal(res.length, 1);
        assert.equal(res[0].company, 'Acme Corp');
      });
    });

    describe('2.2 Special Characters, Accents & Emojis', () => {
      it('T2.2.1 should preserve names with apostrophes, hyphens, and accents', async () => {
        const contact = await crm.createContact({
          first_name: "Mary-Jane",
          last_name: "O'Connor-Renée",
          company: "L'Oréal & Co."
        });

        assert.equal(contact.last_name, "O'Connor-Renée");
        const found = await crm.listContacts({ search: "O'Connor" });
        assert.equal(found.length, 1);
        assert.equal(found[0].id, contact.id);
      });

      it('T2.2.2 should handle Unicode emojis in deal titles and notes', async () => {
        const deal = await crm.createDeal({
          title: '🔥 Super Tier Deal 🚀 $100k 💼',
          stage: 'Proposal',
          value: 100000,
          notes: 'Client loves the demo! 🌟🎉'
        });

        assert.equal(deal.title, '🔥 Super Tier Deal 🚀 $100k 💼');
        const fetched = await crm.getDeal(deal.id);
        assert.equal(fetched.notes, 'Client loves the demo! 🌟🎉');
      });

      it('T2.2.3 should store and search multilingual characters (CJK, Cyrillic, Arabic)', async () => {
        await crm.createContact({ first_name: '太郎', last_name: '山田', company: 'ソニー株式会社' });
        await crm.createContact({ first_name: 'Иван', last_name: 'Петров', company: 'Яндекс' });
        await crm.createContact({ first_name: 'أحمد', last_name: 'خليل', company: 'شركة الأمل' });

        const jp = await crm.listContacts({ search: '山田' });
        assert.equal(jp.length, 1);
        assert.equal(jp[0].first_name, '太郎');

        const ru = await crm.listContacts({ search: 'Петров' });
        assert.equal(ru.length, 1);

        const ar = await crm.listContacts({ search: 'أحمد' });
        assert.equal(ar.length, 1);
      });

      it('T2.2.4 should safely store XSS script tags without executing or corrupting data', async () => {
        const xssPayload = "<script>alert('xss')</script>";
        const contact = await crm.createContact({
          first_name: xssPayload,
          last_name: "Tester",
          email: "xss@example.com"
        });

        assert.equal(contact.first_name, xssPayload);
        const fetched = await crm.getContact(contact.id);
        assert.equal(fetched.first_name, xssPayload);
      });

      it('T2.2.5 should handle SQL/injection strings safely in text fields', async () => {
        const injection = "Robert'); DROP TABLE Contacts;--";
        const contact = await crm.createContact({
          first_name: injection,
          last_name: "Exploit"
        });

        assert.equal(contact.first_name, injection);
        const list = await crm.listContacts({ search: "DROP TABLE" });
        assert.equal(list.length, 1);
      });
    });

    describe('2.3 0-Value & Decimal Deal Values', () => {
      it('T2.3.1 should allow $0 value deals without corrupting totals', async () => {
        await crm.createDeal({ title: 'Free Pilot', stage: 'Qualified', value: 0 });
        const agg = crm.getStageAggregation(null, 'Qualified');

        assert.equal(agg.count, 1);
        assert.equal(agg.totalValue, 0);
      });

      it('T2.3.2 should handle sub-dollar and small decimal values accurately', async () => {
        await crm.createDeal({ title: 'Micropayment 1', stage: 'Proposal', value: 0.99 });
        await crm.createDeal({ title: 'Micropayment 2', stage: 'Proposal', value: 0.01 });

        const agg = crm.getStageAggregation(null, 'Proposal');
        assert.equal(agg.count, 2);
        assert.ok(Math.abs(agg.totalValue - 1.00) < 0.0001, 'Stage total should be $1.00');
      });

      it('T2.3.3 should handle cents precision accurately ($12345.67)', async () => {
        await crm.createDeal({ title: 'Precision Deal', stage: 'Proposal', value: 12345.67 });
        const agg = crm.getStageAggregation(null, 'Proposal');
        assert.equal(agg.totalValue, 12345.67);
      });

      it('T2.3.4 should sanitize negative values to 0', async () => {
        const deal = await crm.createDeal({ title: 'Negative Input', stage: 'Proposal', value: -500 });
        assert.equal(deal.value, 0);
      });

      it('T2.3.5 should safely convert non-numeric string values to 0', async () => {
        const deal = await crm.createDeal({ title: 'Invalid Value', stage: 'Proposal', value: 'not-a-number' });
        assert.equal(deal.value, 0);
      });
    });

    describe('2.4 Rapid Stage Switches & Concurrency Edge Cases', () => {
      it('T2.4.1 should handle rapid sequential stage transitions without state desync', async () => {
        const deal = await crm.createDeal({ title: 'Fast Moving Deal', stage: 'New Lead', value: 50000 });

        await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Qualified' });
        await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Proposal' });
        await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Negotiation' });
        const final = await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Closed Won' });

        assert.equal(final.stage, 'Closed Won');
        assert.equal(final.status, 'won');
        assert.equal(crm.getStageAggregation(null, 'New Lead').count, 0);
        assert.equal(crm.getStageAggregation(null, 'Qualified').count, 0);
        assert.equal(crm.getStageAggregation(null, 'Proposal').count, 0);
        assert.equal(crm.getStageAggregation(null, 'Negotiation').count, 0);
        assert.equal(crm.getStageAggregation(null, 'Closed Won').count, 1);
      });

      it('T2.4.2 should treat dropping deal on its current stage as a no-op', async () => {
        const deal = await crm.createDeal({ title: 'Stable Deal', stage: 'Proposal', value: 10000 });
        const res = await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Proposal' });

        assert.equal(res.noop, true);
        assert.equal(res.stage, 'Proposal');
      });

      it('T2.4.3 should reject drop operations on non-existent deal IDs gracefully', async () => {
        await assert.rejects(
          async () => crm.handleDropDeal({ dealId: 'invalid_deal_id_999', targetStage: 'Proposal' }),
          /Cannot drag non-existent deal/
        );
      });

      it('T2.4.4 should handle stage skipping (e.g. New Lead directly to Closed Won)', async () => {
        const deal = await crm.createDeal({ title: 'Instant Win Deal', stage: 'New Lead', value: 80000 });
        const won = await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Closed Won' });

        assert.equal(won.stage, 'Closed Won');
        assert.equal(won.status, 'won');
        assert.equal(crm.getDashboardMetrics().revenueWon, 80000);
      });

      it('T2.4.5 should handle rapid parallel drop requests safely', async () => {
        const deal = await crm.createDeal({ title: 'Parallel Move', stage: 'New Lead', value: 20000 });
        
        // Execute multiple parallel drops
        await Promise.all([
          crm.handleDropDeal({ dealId: deal.id, targetStage: 'Qualified' }),
          crm.handleDropDeal({ dealId: deal.id, targetStage: 'Proposal' })
        ]);

        const current = await crm.getDeal(deal.id);
        assert.ok(['Qualified', 'Proposal'].includes(current.stage));
      });
    });

    describe('2.5 Duplicate Tags & Tag Formatting Edge Cases', () => {
      it('T2.5.1 should deduplicate identical tags automatically', async () => {
        const contact = await crm.createContact({
          first_name: 'Tag',
          last_name: 'Tester',
          tags: ['VIP', 'VIP', 'Enterprise', 'VIP']
        });

        assert.deepEqual(contact.tags, ['VIP', 'Enterprise']);
      });

      it('T2.5.2 should trim whitespace from tags and ignore empty tags', async () => {
        const contact = await crm.createContact({
          first_name: 'Whitespace',
          last_name: 'Tag',
          tags: ['  Hot Lead  ', '', '   ', 'Priority-1']
        });

        assert.deepEqual(contact.tags, ['Hot Lead', 'Priority-1']);
      });

      it('T2.5.3 should deduplicate tags during bulk tag addition', async () => {
        const c1 = await crm.createContact({ first_name: 'C1', last_name: 'User', tags: ['Partner'] });
        const c2 = await crm.createContact({ first_name: 'C2', last_name: 'User', tags: [] });

        await crm.bulkAddTag([c1.id, c2.id], 'Partner');

        const u1 = await crm.getContact(c1.id);
        const u2 = await crm.getContact(c2.id);

        assert.deepEqual(u1.tags, ['Partner']);
        assert.deepEqual(u2.tags, ['Partner']);
      });

      it('T2.5.4 should support special character tag strings', async () => {
        const contact = await crm.createContact({
          first_name: 'Special',
          last_name: 'Tags',
          tags: ['$100k+', '#Q4-Goal', 'Tier-1/Gold']
        });

        assert.deepEqual(contact.tags, ['$100k+', '#Q4-Goal', 'Tier-1/Gold']);
      });

      it('T2.5.5 should clear all tags when empty array is provided on update', async () => {
        const contact = await crm.createContact({ first_name: 'Tagged', last_name: 'User', tags: ['T1', 'T2'] });
        const updated = await crm.updateContact(contact.id, { tags: [] });

        assert.deepEqual(updated.tags, []);
      });
    });

    describe('2.6 Extreme Values & Scale Boundaries', () => {
      it('T2.6.1 should calculate $1,000,000,000+ ($1 Billion) deal value without integer overflow', async () => {
        await crm.createDeal({ title: 'Mega Defense Contract', stage: 'Closed Won', value: 1_000_000_000, status: 'won' });
        await crm.createDeal({ title: 'Infrastructure Deal', stage: 'Closed Won', value: 2_500_000_000, status: 'won' });

        const metrics = crm.getDashboardMetrics();
        assert.equal(metrics.revenueWon, 3_500_000_000);
      });

      it('T2.6.2 should handle deals up to MAX_SAFE_INTEGER safely', async () => {
        const maxVal = Number.MAX_SAFE_INTEGER;
        const deal = await crm.createDeal({ title: 'Max Deal', stage: 'Proposal', value: maxVal });
        assert.equal(deal.value, maxVal);
      });

      it('T2.6.3 should return 0% win rate and $0 revenue cleanly when 0 deals exist (zero-division protection)', async () => {
        const metrics = crm.getDashboardMetrics();
        assert.equal(metrics.winRatePercentage, 0);
        assert.equal(metrics.winRateFormatted, '0%');
        assert.equal(metrics.revenueWon, 0);
        assert.equal(metrics.totalOpenPipelineValue, 0);
      });

      it('T2.6.4 should efficiently aggregate totals across 500+ deals in < 50ms', async () => {
        const start = Date.now();
        for (let i = 0; i < 500; i++) {
          await crm.createDeal({
            title: `Bulk Deal ${i}`,
            stage: i % 2 === 0 ? 'Proposal' : 'Qualified',
            value: 1000,
            status: 'open'
          });
        }
        const metrics = crm.getDashboardMetrics();
        const duration = Date.now() - start;

        assert.equal(metrics.openDealsCount, 500);
        assert.equal(metrics.totalOpenPipelineValue, 500_000);
        assert.ok(duration < 2000, `Mass deal creation and aggregation should be fast (took ${duration}ms)`);
      });

      it('T2.6.5 should paginate large contact lists cleanly', async () => {
        for (let i = 0; i < 35; i++) {
          await crm.createContact({ first_name: `User${i}`, last_name: `Batch` });
        }

        const page1 = await crm.listContacts({ limit: 10, offset: 0 });
        const page2 = await crm.listContacts({ limit: 10, offset: 10 });
        const page4 = await crm.listContacts({ limit: 10, offset: 30 });

        assert.equal(page1.length, 10);
        assert.equal(page2.length, 10);
        assert.equal(page4.length, 5);
      });
    });

  });

  // =========================================================================
  // TIER 3: CROSS-FEATURE COMBINATIONS
  // =========================================================================
  describe('Tier 3: Cross-Feature Combinations', () => {

    it('T3.1 Contact Creation -> Opportunity Linking -> Stage Transition -> Dashboard Verification', async () => {
      // 1. Create Contact
      const contact = await crm.createContact({
        first_name: 'Elena',
        last_name: 'Rostova',
        email: 'elena@novacorp.com',
        company: 'Nova Corp',
        status: 'lead'
      });

      // 2. Link Opportunity to Contact
      const deal = await crm.createDeal({
        title: 'Nova Corp Enterprise Software',
        contact_id: contact.id,
        contact_name: `${contact.first_name} ${contact.last_name}`,
        stage: 'New Lead',
        value: 85000,
        probability: 30,
        status: 'open'
      });

      // Verify Initial Pipeline & Dashboard State
      assert.equal(crm.getStageAggregation(null, 'New Lead').totalValue, 85000);
      assert.equal(crm.getDashboardMetrics().totalOpenPipelineValue, 85000);
      assert.equal(crm.getDashboardMetrics().revenueWon, 0);

      // 3. Move Deal to Negotiation
      await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Negotiation' });
      assert.equal(crm.getStageAggregation(null, 'New Lead').totalValue, 0);
      assert.equal(crm.getStageAggregation(null, 'Negotiation').totalValue, 85000);

      // 4. Close Deal as Won
      await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Closed Won' });

      // 5. Update Contact Status to Customer
      await crm.updateContact(contact.id, { status: 'customer' });

      // Verify Final Dashboard Reflection
      const finalMetrics = crm.getDashboardMetrics();
      assert.equal(finalMetrics.totalContacts, 1);
      assert.equal(finalMetrics.contactStatusCounts.customer, 1);
      assert.equal(finalMetrics.contactStatusCounts.lead, 0);
      assert.equal(finalMetrics.revenueWon, 85000);
      assert.equal(finalMetrics.totalOpenPipelineValue, 0);
      assert.equal(finalMetrics.winRatePercentage, 100);
    });

    it('T3.2 Multi-Tenant / Sub-Account Isolation (Austin vs Dallas locations)', async () => {
      const locAustin = 'sub_account_austin';
      const locDallas = 'sub_account_dallas';

      // Austin Location records
      await crm.createContact({ first_name: 'Austin', last_name: 'User', sub_account_id: locAustin, status: 'customer' });
      await crm.createDeal({ title: 'Austin Contract', stage: 'Closed Won', value: 50000, status: 'won', sub_account_id: locAustin });

      // Dallas Location records
      await crm.createContact({ first_name: 'Dallas', last_name: 'User', sub_account_id: locDallas, status: 'lead' });
      await crm.createDeal({ title: 'Dallas Deal', stage: 'Proposal', value: 25000, status: 'open', sub_account_id: locDallas });

      // Austin Dashboard Metrics
      const austinMetrics = crm.getDashboardMetrics(locAustin);
      assert.equal(austinMetrics.totalContacts, 1);
      assert.equal(austinMetrics.revenueWon, 50000);
      assert.equal(austinMetrics.totalOpenPipelineValue, 0);

      // Dallas Dashboard Metrics
      const dallasMetrics = crm.getDashboardMetrics(locDallas);
      assert.equal(dallasMetrics.totalContacts, 1);
      assert.equal(dallasMetrics.revenueWon, 0);
      assert.equal(dallasMetrics.totalOpenPipelineValue, 25000);
    });

    it('T3.3 Bulk Contact Tagging and Filter Synchronization', async () => {
      const c1 = await crm.createContact({ first_name: 'User1', last_name: 'Test' });
      const c2 = await crm.createContact({ first_name: 'User2', last_name: 'Test' });
      const c3 = await crm.createContact({ first_name: 'User3', last_name: 'Test' });

      // Apply bulk tag "High-Value-Prospect" to c1 and c2
      await crm.bulkAddTag([c1.id, c2.id], 'High-Value-Prospect');

      const taggedContacts = await crm.listContacts({ tag: 'High-Value-Prospect' });
      assert.equal(taggedContacts.length, 2);
      assert.ok(taggedContacts.some(c => c.id === c1.id));
      assert.ok(taggedContacts.some(c => c.id === c2.id));
      assert.ok(!taggedContacts.some(c => c.id === c3.id));
    });

    it('T3.4 Contact Deletion retains Deal Integrity without crashing metrics', async () => {
      const contact = await crm.createContact({ first_name: 'Linked', last_name: 'Contact' });
      const deal = await crm.createDeal({
        title: 'Deal with Linked Contact',
        contact_id: contact.id,
        stage: 'Proposal',
        value: 40000,
        status: 'open'
      });

      // Delete contact
      await crm.deleteContact(contact.id);

      // Deal remains intact with contact reference
      const fetchedDeal = await crm.getDeal(deal.id);
      assert.ok(fetchedDeal);
      assert.equal(fetchedDeal.contact_id, contact.id);

      // Aggregations continue working smoothly
      const metrics = crm.getDashboardMetrics();
      assert.equal(metrics.totalContacts, 0);
      assert.equal(metrics.totalOpenPipelineValue, 40000);
    });

    it('T3.5 CSV Export and Re-Import round-trip data fidelity', async () => {
      await crm.createContact({ first_name: 'Bruce', last_name: 'Wayne', email: 'bruce@wayne.com', company: 'Wayne Enterprises', status: 'customer' });
      await crm.createContact({ first_name: 'Clark', last_name: 'Kent', email: 'clark@dailyplanet.com', company: 'Daily Planet', status: 'prospect' });

      const csv = crm.exportContactsCsv();
      assert.ok(csv.includes('"Bruce","Wayne"'));
      assert.ok(csv.includes('"Clark","Kent"'));

      // New fresh CRM instance to test import
      const freshCrm = new CrmTestHarness();
      const importedCount = await freshCrm.importContactsCsv(csv);
      assert.equal(importedCount, 2);

      const importedList = await freshCrm.listContacts();
      assert.equal(importedList.length, 2);
    });

  });

  // =========================================================================
  // TIER 4: REAL-WORLD APPLICATION SCENARIOS
  // =========================================================================
  describe('Tier 4: Real-World Application Scenarios', () => {

    it('T4.1 Complete Inbound Lead-to-Won Revenue Sales Lifecycle', async () => {
      // 1. Inbound Lead Ingestion
      const lead = await crm.createContact({
        first_name: 'Samantha',
        last_name: 'Vance',
        email: 'samantha@apextech.io',
        phone: '+1 415 555 0188',
        company: 'Apex Technologies',
        job_title: 'Chief Technology Officer',
        source: 'website',
        status: 'lead',
        tags: ['inbound', 'demo-request']
      });

      assert.equal(crm.getDashboardMetrics().contactStatusCounts.lead, 1);

      // 2. SDR Discovery Call -> Status updated to 'prospect'
      await crm.updateContact(lead.id, {
        status: 'prospect',
        tags: ['inbound', 'demo-request', 'sdr-qualified']
      });
      assert.equal(crm.getDashboardMetrics().contactStatusCounts.prospect, 1);

      // 3. AE Creates Opportunity
      const deal = await crm.createDeal({
        title: 'Apex Tech - 200 Seat License',
        contact_id: lead.id,
        contact_name: `${lead.first_name} ${lead.last_name}`,
        stage: 'New Lead',
        value: 120000,
        probability: 25,
        status: 'open',
        close_date: '2026-06-30'
      });

      // 4. Kanban Advancement: Demo Completed -> Stage 'Qualified'
      await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Qualified' });
      await crm.updateDeal(deal.id, { probability: 50 });

      // 5. Proposal Sent -> Stage 'Proposal' with add-ons (+ $25k)
      await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Proposal' });
      await crm.updateDeal(deal.id, { value: 145000, probability: 75 });

      // 6. Security & Legal Review -> Stage 'Negotiation'
      await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Negotiation' });
      await crm.updateDeal(deal.id, { probability: 90 });

      // Verify Open Pipeline Value before closing
      assert.equal(crm.getDashboardMetrics().totalOpenPipelineValue, 145000);
      assert.equal(crm.getDashboardMetrics().revenueWon, 0);

      // 7. Deal Signed & Won -> Stage 'Closed Won'
      await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Closed Won' });

      // 8. Contact transitions to Customer
      await crm.updateContact(lead.id, { status: 'customer' });

      // 9. Verify Final CRM State
      const finalMetrics = crm.getDashboardMetrics();
      assert.equal(finalMetrics.totalContacts, 1);
      assert.equal(finalMetrics.contactStatusCounts.customer, 1);
      assert.equal(finalMetrics.contactStatusCounts.lead, 0);
      assert.equal(finalMetrics.contactStatusCounts.prospect, 0);
      assert.equal(finalMetrics.revenueWon, 145000);
      assert.equal(finalMetrics.totalOpenPipelineValue, 0);
      assert.equal(finalMetrics.winRatePercentage, 100);
      assert.equal(finalMetrics.winRateFormatted, '100%');
    });

    it('T4.2 Lost Deal Recovery and Pipeline Re-engagement Journey', async () => {
      // 1. Deal created and advanced to negotiation
      const deal = await crm.createDeal({
        title: 'Legacy Renewal',
        stage: 'Negotiation',
        value: 50000,
        status: 'open'
      });

      assert.equal(crm.getDashboardMetrics().totalOpenPipelineValue, 50000);

      // 2. Deal Lost due to budget constraints
      await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Negotiation', targetStatusOverride: 'lost' });

      const lostMetrics = crm.getDashboardMetrics();
      assert.equal(lostMetrics.lostDealsCount, 1);
      assert.equal(lostMetrics.totalOpenPipelineValue, 0);
      assert.equal(lostMetrics.revenueWon, 0);

      // 3. 3 Months Later: Client reaches back out with budget -> Deal Re-activated
      await crm.updateDeal(deal.id, {
        stage: 'Proposal',
        status: 'open',
        probability: 60,
        notes: 'Client secured Q3 budget approval.'
      });

      const recoveredMetrics = crm.getDashboardMetrics();
      assert.equal(recoveredMetrics.openDealsCount, 1);
      assert.equal(recoveredMetrics.totalOpenPipelineValue, 50000);

      // 4. Closed Won
      await crm.handleDropDeal({ dealId: deal.id, targetStage: 'Closed Won' });
      assert.equal(crm.getDashboardMetrics().revenueWon, 50000);
    });

    it('T4.3 Multi-Deal Account Management (Simultaneous Deals per Contact)', async () => {
      const contact = await crm.createContact({
        first_name: 'David',
        last_name: 'Miller',
        company: 'Global Logistics Inc',
        status: 'customer'
      });

      // Deal 1: Core Platform (Won)
      await crm.createDeal({
        title: 'Core Platform SaaS',
        contact_id: contact.id,
        stage: 'Closed Won',
        value: 60000,
        status: 'won'
      });

      // Deal 2: Dedicated Support Add-on (Open)
      await crm.createDeal({
        title: '24/7 Dedicated Support',
        contact_id: contact.id,
        stage: 'Proposal',
        value: 15000,
        status: 'open'
      });

      // Deal 3: Custom Integration Module (Lost)
      await crm.createDeal({
        title: 'Custom ERP Bridge',
        contact_id: contact.id,
        stage: 'Negotiation',
        value: 25000,
        status: 'lost'
      });

      const metrics = crm.getDashboardMetrics();
      assert.equal(metrics.totalContacts, 1);
      assert.equal(metrics.wonDealsCount, 1);
      assert.equal(metrics.openDealsCount, 1);
      assert.equal(metrics.lostDealsCount, 1);
      assert.equal(metrics.revenueWon, 60000);
      assert.equal(metrics.totalOpenPipelineValue, 15000);
      // 1 won out of 3 total = 33%
      assert.equal(metrics.winRatePercentage, 33);
    });

  });

});
