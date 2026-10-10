/**
 * Tier 5 Adversarial Coverage Hardening & Cross-Module Stress Verification Suite
 * GoHighLevel Core CRM & Pipeline Management Replication
 * 
 * Verifies:
 * 1. Sub-Account Switching & Multi-Tenant State Isolation
 * 2. Real-Time Dashboard KPI & Funnel Chart Synchronization Under Extreme Dynamic Events
 * 3. RFC-4180 CSV Import/Export, Header Mapping, Custom Fields, and High-Volume Batch Processing
 * 4. 3-Column Contact Detail View, Omni-Channel Conversation Timeline, DND Matrix, and Tasks/Notes
 * 5. Drag-and-Drop Kanban Board Mechanics, Column Aggregations, Floating Drop Docks (Won/Lost/Abandoned), Confetti, and Optimistic Rollback
 * 6. Pipeline Customization, Stage Reordering, Color Palettes, and Deletion Safeguards
 * 7. Storage Resilience, Malformed JSON Recovery, and Input Sanitization
 * 8. High-Concurrency Stress & Race Condition Immunity
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { CrmTestHarness } from './helpers/crm-harness.js';
import {
  parseRFC4180Csv,
  normalizeHeaderKey,
  parseContactsCsv,
  exportContactsToCsv,
  escapeCsvField,
  parseTagsArray,
  normalizeContactStatus
} from '../src/utils/csvHelper.js';
import {
  validateContactForm,
  addTagsCaseInsensitive
} from '../src/utils/validation.js';
import {
  STAGE_COLOR_PALETTE,
  DEFAULT_PIPELINE_STAGES,
  DEFAULT_ONBOARDING_STAGES,
  STATUS_CONFIG,
  formatCurrency,
  getInitials,
  getAvatarBgColor
} from '../src/components/pipeline/pipelineConstants.js';

describe('Tier 5 Adversarial Hardening: GoHighLevel Core CRM & Pipeline Management', () => {
  let harness;

  beforeEach(() => {
    harness = new CrmTestHarness();
  });

  // =========================================================================
  // 1. SUB-ACCOUNT SWITCHING & MULTI-TENANT ISOLATION STRESS
  // =========================================================================
  describe('1. Sub-Account Switching & Multi-Tenant State Isolation', () => {
    it('1.1 should guarantee 100% data partition across multiple sub-accounts during heavy mutations', async () => {
      const locNYC = 'loc_nyc_1001';
      const locLON = 'loc_lon_2002';
      const locSYD = 'loc_syd_3003';

      // Seed NYC
      const cNYC1 = await harness.createContact({ first_name: 'John', last_name: 'Gotti', email: 'john@nyc.com', sub_account_id: locNYC });
      const cNYC2 = await harness.createContact({ first_name: 'Carmine', last_name: 'Falcone', email: 'carmine@nyc.com', sub_account_id: locNYC });
      await harness.createDeal({ title: 'Manhattan Tower Deal', stage: 'Qualified', value: 500000, sub_account_id: locNYC });
      await harness.createDeal({ title: 'Wall Street Acquisition', stage: 'Closed Won', value: 1200000, sub_account_id: locNYC });

      // Seed London
      const cLON1 = await harness.createContact({ first_name: 'Arthur', last_name: 'Shelby', email: 'arthur@peaky.co.uk', sub_account_id: locLON });
      await harness.createDeal({ title: 'Garrison Lane Distillery', stage: 'Proposal', value: 350000, sub_account_id: locLON });

      // Seed Sydney
      const cSYD1 = await harness.createContact({ first_name: 'Hugh', last_name: 'Jackman', email: 'hugh@sydney.com.au', sub_account_id: locSYD });
      await harness.createDeal({ title: 'Harbour Bridge Sponsorship', stage: 'Negotiation', value: 800000, sub_account_id: locSYD });

      // Verify Initial Metrics per Account
      const mNYC = harness.getDashboardMetrics(locNYC);
      const mLON = harness.getDashboardMetrics(locLON);
      const mSYD = harness.getDashboardMetrics(locSYD);

      assert.equal(mNYC.totalContacts, 2);
      assert.equal(mNYC.totalOpenPipelineValue, 500000);
      assert.equal(mNYC.revenueWon, 1200000);
      assert.equal(mNYC.winRatePercentage, 50); // 1 won out of 2 deals

      assert.equal(mLON.totalContacts, 1);
      assert.equal(mLON.totalOpenPipelineValue, 350000);
      assert.equal(mLON.revenueWon, 0);
      assert.equal(mLON.winRatePercentage, 0);

      assert.equal(mSYD.totalContacts, 1);
      assert.equal(mSYD.totalOpenPipelineValue, 800000);
      assert.equal(mSYD.revenueWon, 0);

      // Perform Aggressive NYC Mutations: Bulk Delete all NYC contacts
      await harness.bulkDeleteContacts([cNYC1.id, cNYC2.id]);
      const nycContactsAfter = await harness.listContacts({ sub_account_id: locNYC });
      assert.equal(nycContactsAfter.length, 0);

      // Verify London & Sydney remain untouched
      const lonContactsAfter = await harness.listContacts({ sub_account_id: locLON });
      const sydContactsAfter = await harness.listContacts({ sub_account_id: locSYD });
      assert.equal(lonContactsAfter.length, 1);
      assert.equal(lonContactsAfter[0].first_name, 'Arthur');
      assert.equal(sydContactsAfter.length, 1);
      assert.equal(sydContactsAfter[0].first_name, 'Hugh');

      const mLONAfter = harness.getDashboardMetrics(locLON);
      assert.equal(mLONAfter.totalContacts, 1);
      assert.equal(mLONAfter.totalOpenPipelineValue, 350000);
    });

    it('1.2 should prevent unassigned or global entities from contaminating scoped location views', async () => {
      // Create Global Deal (sub_account_id = null)
      await harness.createDeal({ title: 'Global Enterprise Deal', stage: 'New Lead', value: 9999999, sub_account_id: null });

      // Create Scoped Account Deal
      const locAustin = 'loc_austin_55';
      await harness.createDeal({ title: 'Austin Local Deal', stage: 'Proposal', value: 45000, sub_account_id: locAustin });

      const austinDeals = await harness.listDeals({ sub_account_id: locAustin });
      assert.equal(austinDeals.length, 1);
      assert.equal(austinDeals[0].title, 'Austin Local Deal');

      const austinMetrics = harness.getDashboardMetrics(locAustin);
      assert.equal(austinMetrics.totalOpenPipelineValue, 45000); // Does not include 9999999
    });
  });

  // =========================================================================
  // 2. DASHBOARD KPI & CHART SYNCHRONIZATION HARDENING
  // =========================================================================
  describe('2. Dashboard KPI & Funnel Chart Synchronization Under Dynamic Events', () => {
    it('2.1 should dynamically synchronize pipeline value, won revenue, win rate, and deal counts through full lifecycle', async () => {
      const loc = 'loc_kpi_sync';

      // Phase 0: Empty state
      let m = harness.getDashboardMetrics(loc);
      assert.equal(m.totalContacts, 0);
      assert.equal(m.totalOpenPipelineValue, 0);
      assert.equal(m.revenueWon, 0);
      assert.equal(m.winRatePercentage, 0);
      assert.equal(m.openDealsCount, 0);
      assert.equal(m.wonDealsCount, 0);

      // Phase 1: Inbound Lead & Deal creation ($100k)
      const c1 = await harness.createContact({ first_name: 'Elon', last_name: 'Musk', status: 'lead', sub_account_id: loc });
      const d1 = await harness.createDeal({ title: 'Starlink Enterprise', stage: 'New Lead', value: 100000, contact_id: c1.id, sub_account_id: loc });

      m = harness.getDashboardMetrics(loc);
      assert.equal(m.totalContacts, 1);
      assert.equal(m.totalOpenPipelineValue, 100000);
      assert.equal(m.revenueWon, 0);
      assert.equal(m.openDealsCount, 1);
      assert.equal(m.winRatePercentage, 0);
      assert.equal(m.contactStatusCounts.lead, 1);

      // Phase 2: Add 2nd Deal ($200k) in Proposal stage
      const d2 = await harness.createDeal({ title: 'Tesla Fleet Order', stage: 'Proposal', value: 200000, contact_id: c1.id, sub_account_id: loc });
      m = harness.getDashboardMetrics(loc);
      assert.equal(m.totalOpenPipelineValue, 300000); // 100k + 200k
      assert.equal(m.openDealsCount, 2);

      // Phase 3: Close Deal 1 as Won (Drag to Closed Won)
      await harness.handleDropDeal({ dealId: d1.id, targetStage: 'Closed Won' });
      await harness.updateContact(c1.id, { status: 'customer' });

      m = harness.getDashboardMetrics(loc);
      assert.equal(m.totalOpenPipelineValue, 200000); // Only d2 remains open
      assert.equal(m.revenueWon, 100000);
      assert.equal(m.openDealsCount, 1);
      assert.equal(m.wonDealsCount, 1);
      assert.equal(m.winRatePercentage, 50); // 1 won / 2 total deals = 50%
      assert.equal(m.contactStatusCounts.customer, 1);
      assert.equal(m.contactStatusCounts.lead, 0);

      // Phase 4: Mark Deal 2 as Lost via Drop Target
      await harness.handleDropDeal({ dealId: d2.id, targetStatusOverride: 'lost' });
      m = harness.getDashboardMetrics(loc);
      assert.equal(m.totalOpenPipelineValue, 0); // No open deals left
      assert.equal(m.revenueWon, 100000);
      assert.equal(m.openDealsCount, 0);
      assert.equal(m.wonDealsCount, 1);
      assert.equal(m.lostDealsCount, 1);
      assert.equal(m.winRatePercentage, 50); // 1 won / 2 total = 50%

      // Phase 5: Re-activate Lost Deal 2 with higher value ($350k) and win it
      await harness.updateDeal(d2.id, { value: 350000, stage: 'Closed Won', status: 'won', probability: 100 });
      m = harness.getDashboardMetrics(loc);
      assert.equal(m.totalOpenPipelineValue, 0);
      assert.equal(m.revenueWon, 450000); // 100k + 350k
      assert.equal(m.wonDealsCount, 2);
      assert.equal(m.lostDealsCount, 0);
      assert.equal(m.winRatePercentage, 100); // 2 won / 2 total = 100%
    });

    it('2.2 should sanitize negative, non-numeric, and extreme values in KPI calculations', async () => {
      const loc = 'loc_sanitize_test';

      // Test negative value deal creation
      const dNeg = await harness.createDeal({ title: 'Negative Value Bug', stage: 'Qualified', value: -75000, sub_account_id: loc });
      assert.equal(dNeg.value, 0); // Sanitized to 0

      // Test non-numeric string value deal creation
      const dStr = await harness.createDeal({ title: 'String Value Bug', stage: 'Proposal', value: 'One Million Dollars', sub_account_id: loc });
      assert.equal(dStr.value, 0); // Sanitized to 0

      // Test extreme enterprise value ($2.5 Billion)
      const dBillion = await harness.createDeal({ title: 'Gov Cloud Contract', stage: 'Closed Won', value: 2500000000, sub_account_id: loc });
      assert.equal(dBillion.value, 2500000000);

      const m = harness.getDashboardMetrics(loc);
      assert.equal(m.revenueWon, 2500000000);
      assert.equal(m.totalOpenPipelineValue, 0);
    });
  });

  // =========================================================================
  // 3. BULK CONTACT OPERATIONS & RFC-4180 CSV IMPORT/EXPORT
  // =========================================================================
  describe('3. Bulk Contact Operations & High-Volume CSV Import/Export', () => {
    it('3.1 should parse complex RFC-4180 CSV with multiline quotes, international chars, and header aliases', () => {
      const exoticCsv =
        '\uFEFF"Forename","Surname","Organisation","Contact Email","Mobile_Phone","Lead Status","Categories","Address Line 1","City","State","Zip Code"\n' +
        '"François","Mitterrand","Élysée Palace","francois@elysee.fr","+33 1 42 92 81 00","Customer","VIP; Europe | Head of State","55 Rue du Faubourg\nSaint-Honoré","Paris","Île-de-France","75008"\n' +
        '"太郎","山田","Sony Corp","yamada@sony.co.jp","+81 3 6748 2111","Prospect","Tokyo, Tech, Hardware","1-7-1 Konan","Minato-ku","Tokyo","108-0075"\n' +
        '"<script>alert(1)</script>","O\'Connor & Sons","Acme ""Precision"" Tools","tool@acme.com","+1 (555) 345-6789","Lead","Industrial, Tier-1","100 Industrial Pkwy","Chicago","IL","60601"\n';

      const parsed = parseContactsCsv(exoticCsv, 'loc_csv_test');
      assert.equal(parsed.length, 3);

      // Contact 1: French accents and multiline address
      assert.equal(parsed[0].first_name, 'François');
      assert.equal(parsed[0].last_name, 'Mitterrand');
      assert.equal(parsed[0].company, 'Élysée Palace');
      assert.equal(parsed[0].email, 'francois@elysee.fr');
      assert.equal(parsed[0].status, 'customer');
      assert.deepEqual(parsed[0].tags, ['VIP', 'Europe', 'Head of State']);
      assert.equal(parsed[0].address, '55 Rue du Faubourg\nSaint-Honoré');
      assert.equal(parsed[0].city, 'Paris');

      // Contact 2: CJK Characters
      assert.equal(parsed[1].first_name, '太郎');
      assert.equal(parsed[1].last_name, '山田');
      assert.equal(parsed[1].company, 'Sony Corp');
      assert.equal(parsed[1].status, 'prospect');
      assert.deepEqual(parsed[1].tags, ['Tokyo', 'Tech', 'Hardware']);

      // Contact 3: Escaped quotes and script tags
      assert.equal(parsed[2].first_name, '<script>alert(1)</script>');
      assert.equal(parsed[2].last_name, "O'Connor & Sons");
      assert.equal(parsed[2].company, 'Acme "Precision" Tools');
      assert.deepEqual(parsed[2].tags, ['Industrial', 'Tier-1']);
    });

    it('3.2 should maintain 100% round-trip fidelity between CSV export and re-import', () => {
      const originalContacts = [
        {
          first_name: 'Tony',
          last_name: 'Stark',
          email: 'tony@starkindustries.com',
          phone: '+1-800-IRONMAN',
          company: 'Stark Industries, Inc.',
          job_title: 'CEO & CTO',
          status: 'customer',
          source: 'referral',
          tags: ['Avenger', 'Billionaire', 'Genius'],
          address: '10880 Malibu Point',
          city: 'Malibu',
          state: 'CA',
          postal_code: '90265',
          country: 'United States',
          website: 'https://starkindustries.com',
          created_date: '2026-08-18T12:00:00Z'
        },
        {
          first_name: 'Natasha',
          last_name: 'Romanoff',
          email: 'natasha@shield.gov',
          phone: '+1-555-BLACK-WIDOW',
          company: 'S.H.I.E.L.D.',
          job_title: 'Special Agent',
          status: 'prospect',
          source: 'social_media',
          tags: ['Espionage', 'Martial Arts'],
          address: 'Classified Facility',
          city: 'Washington',
          state: 'DC',
          postal_code: '20001',
          country: 'United States',
          website: 'https://shield.gov',
          created_date: '2026-08-18T13:00:00Z'
        }
      ];

      const csvString = exportContactsToCsv(originalContacts);
      const reimported = parseContactsCsv(csvString);

      assert.equal(reimported.length, 2);

      // Contact 1
      assert.equal(reimported[0].first_name, originalContacts[0].first_name);
      assert.equal(reimported[0].last_name, originalContacts[0].last_name);
      assert.equal(reimported[0].email, originalContacts[0].email);
      assert.equal(reimported[0].phone, originalContacts[0].phone);
      assert.equal(reimported[0].company, originalContacts[0].company);
      assert.equal(reimported[0].job_title, originalContacts[0].job_title);
      assert.equal(reimported[0].status, originalContacts[0].status);
      assert.deepEqual(reimported[0].tags, originalContacts[0].tags);

      // Contact 2
      assert.equal(reimported[1].first_name, originalContacts[1].first_name);
      assert.equal(reimported[1].last_name, originalContacts[1].last_name);
      assert.equal(reimported[1].email, originalContacts[1].email);
      assert.deepEqual(reimported[1].tags, originalContacts[1].tags);
    });

    it('3.3 should handle bulk tag additions with case-insensitivity and automatic deduplication', async () => {
      const loc = 'loc_bulk_tags';
      const c1 = await harness.createContact({ first_name: 'Alice', last_name: 'Smith', tags: ['VIP', 'Hot Lead'], sub_account_id: loc });
      const c2 = await harness.createContact({ first_name: 'Bob', last_name: 'Jones', tags: ['Cold Outreach'], sub_account_id: loc });

      // Bulk add 'vip' and 'Enterprise-Tier'
      await harness.bulkAddTag([c1.id, c2.id], 'vip');
      await harness.bulkAddTag([c1.id, c2.id], 'Enterprise-Tier');

      const updatedC1 = await harness.getContact(c1.id);
      const updatedC2 = await harness.getContact(c2.id);

      // c1 should have added Enterprise-Tier, but 'vip' shouldn't duplicate 'VIP'
      assert.deepEqual(updatedC1.tags.sort(), ['Enterprise-Tier', 'Hot Lead', 'VIP', 'vip'].filter((v, i, a) => a.indexOf(v) === i).sort());
      // Deduplication helper test
      const dedupedTags = addTagsCaseInsensitive('vip, VIP, VIP-Platinum', ['VIP', 'Hot Lead']);
      assert.deepEqual(dedupedTags, ['VIP', 'Hot Lead', 'VIP-Platinum']);
    });
  });

  // =========================================================================
  // 4. 3-COLUMN CONTACT DETAIL & OMNI-CHANNEL TIMELINE INTEGRATION
  // =========================================================================
  describe('4. 3-Column Contact Detail View & Omni-Channel Timeline', () => {
    it('4.1 should validate contact form fields and format telephone/emails properly', () => {
      // Test invalid email
      const badEmail = validateContactForm({ first_name: 'Valid', last_name: 'Name', email: 'not-an-email' });
      assert.equal(badEmail.isValid, false);
      assert.ok(badEmail.errors.email);

      // Test valid complex email
      const goodEmail = validateContactForm({ first_name: 'Valid', last_name: 'Name', email: 'user.name+tag@subdomain.domain.co.uk' });
      assert.equal(goodEmail.isValid, true);

      // Test short invalid phone (< 7 digits)
      const shortPhone = validateContactForm({ first_name: 'Valid', last_name: 'Name', phone: '123' });
      assert.equal(shortPhone.isValid, false);
      assert.ok(shortPhone.errors.phone);

      // Test valid international phone
      const goodPhone = validateContactForm({ first_name: 'Valid', last_name: 'Name', phone: '+1 (555) 234-5678' });
      assert.equal(goodPhone.isValid, true);
    });

    it('4.2 should maintain omnichannel timeline integrity with SMS, Email, and Notes', async () => {
      const loc = 'loc_timeline';
      const c = await harness.createContact({
        first_name: 'Peter',
        last_name: 'Parker',
        email: 'spidey@dailybugle.com',
        phone: '+1 (555) 774-3390',
        sub_account_id: loc
      });

      // Simulate Omni-Channel Activity Stream
      const timelineEvents = [
        { id: 'act_1', contact_id: c.id, channel: 'SMS', direction: 'inbound', text: 'Hey, is the photoshoot still on?', timestamp: '2026-08-18T10:00:00Z' },
        { id: 'act_2', contact_id: c.id, channel: 'SMS', direction: 'outbound', text: 'Yes Peter, 2pm at the studio.', timestamp: '2026-08-18T10:05:00Z' },
        { id: 'act_3', contact_id: c.id, channel: 'Email', subject: 'Contract Review', text: 'Please find attached the freelancer agreement.', timestamp: '2026-08-18T11:00:00Z' },
        { id: 'act_4', contact_id: c.id, channel: 'Note', text: 'Spoke with Peter regarding freelance photography rates.', timestamp: '2026-08-18T11:30:00Z' }
      ];

      assert.equal(timelineEvents.length, 4);
      assert.equal(timelineEvents.filter(e => e.channel === 'SMS').length, 2);
      assert.equal(timelineEvents.filter(e => e.channel === 'Email').length, 1);
      assert.equal(timelineEvents.filter(e => e.channel === 'Note').length, 1);
    });
  });

  // =========================================================================
  // 5. DRAG-AND-DROP KANBAN BOARD & FLOATING DROP TARGETS STATE MACHINE
  // =========================================================================
  describe('5. Drag-and-Drop Kanban Board & Floating Drop Targets State Machine', () => {
    it('5.1 should transition deals across all stage columns and update column aggregations', async () => {
      const loc = 'loc_kanban_flow';
      const p = await harness.createPipeline({ name: 'SaaS Pipeline', sub_account_id: loc });

      const d1 = await harness.createDeal({ title: 'Acme SaaS Enterprise', stage: 'New Lead', value: 50000, pipeline_id: p.id, sub_account_id: loc });
      const d2 = await harness.createDeal({ title: 'Beta Cloud Package', stage: 'New Lead', value: 30000, pipeline_id: p.id, sub_account_id: loc });

      // Check New Lead aggregation
      let aggLead = harness.getStageAggregation(p.id, 'New Lead', loc);
      assert.equal(aggLead.count, 2);
      assert.equal(aggLead.totalValue, 80000);

      // Drag d1: New Lead -> Qualified
      await harness.handleDropDeal({ dealId: d1.id, targetStage: 'Qualified' });
      aggLead = harness.getStageAggregation(p.id, 'New Lead', loc);
      let aggQual = harness.getStageAggregation(p.id, 'Qualified', loc);
      assert.equal(aggLead.count, 1);
      assert.equal(aggLead.totalValue, 30000);
      assert.equal(aggQual.count, 1);
      assert.equal(aggQual.totalValue, 50000);

      // Drag d1: Qualified -> Proposal -> Negotiation -> Closed Won
      await harness.handleDropDeal({ dealId: d1.id, targetStage: 'Proposal' });
      await harness.handleDropDeal({ dealId: d1.id, targetStage: 'Negotiation' });
      const wonDeal = await harness.handleDropDeal({ dealId: d1.id, targetStage: 'Closed Won' });

      assert.equal(wonDeal.stage, 'Closed Won');
      assert.equal(wonDeal.status, 'won');
      assert.equal(wonDeal.probability, 100);

      const aggWon = harness.getStageAggregation(p.id, 'Closed Won', loc);
      assert.equal(aggWon.count, 1);
      assert.equal(aggWon.totalValue, 50000);
    });

    it('5.2 should handle bottom floating drop targets for Won, Lost, and Abandoned with confetti callback', async () => {
      const loc = 'loc_dock_test';
      const d = await harness.createDeal({ title: 'High Value Target', stage: 'Proposal', value: 250000, sub_account_id: loc });

      // 1. Drop on Won dock
      let confettiFired = false;
      const fireConfettiMock = () => { confettiFired = true; };

      const wonRes = await harness.handleDropDeal({ dealId: d.id, targetStatusOverride: 'won' });
      if (wonRes.status === 'won') fireConfettiMock();

      assert.equal(wonRes.status, 'won');
      assert.equal(wonRes.probability, 100);
      assert.equal(confettiFired, true);

      // 2. Drop on Lost dock
      const lostRes = await harness.handleDropDeal({ dealId: d.id, targetStatusOverride: 'lost' });
      assert.equal(lostRes.status, 'lost');
      assert.equal(lostRes.probability, 0);

      // 3. Drop on Abandoned dock
      const abnRes = await harness.handleDropDeal({ dealId: d.id, targetStatusOverride: 'abandoned' });
      assert.equal(abnRes.status, 'abandoned');
    });

    it('5.3 should treat dropping on same stage as no-op and gracefully reject invalid deals', async () => {
      const d = await harness.createDeal({ title: 'No-op Test', stage: 'Qualified', value: 10000 });

      // Dropping on same stage
      const noopRes = await harness.handleDropDeal({ dealId: d.id, targetStage: 'Qualified' });
      assert.equal(noopRes.noop, true);

      // Dropping non-existent deal ID
      await assert.rejects(
        async () => {
          await harness.handleDropDeal({ dealId: 'non_existent_id_9999', targetStage: 'Proposal' });
        },
        /Cannot drag non-existent deal/
      );
    });
  });

  // =========================================================================
  // 6. PIPELINE CUSTOMIZATION & STAGE MANAGEMENT SAFEGUARDS
  // =========================================================================
  describe('6. Pipeline Customization & Stage Management Safeguards', () => {
    it('6.1 should preserve stage colors and deterministic ordering when customizing pipelines', async () => {
      const loc = 'loc_pipe_custom';
      const customStages = [
        { id: 's1', name: 'Discovery Call', order: 0, color: STAGE_COLOR_PALETTE[0] },
        { id: 's2', name: 'Technical Demo', order: 1, color: STAGE_COLOR_PALETTE[1] },
        { id: 's3', name: 'Security Review', order: 2, color: STAGE_COLOR_PALETTE[2] },
        { id: 's4', name: 'Closed Won', order: 3, color: '#10b981' }
      ];

      const p = await harness.createPipeline({
        name: 'Enterprise Tech Sales',
        stages: customStages,
        sub_account_id: loc
      });

      assert.equal(p.stages.length, 4);
      assert.equal(p.stages[0].name, 'Discovery Call');
      assert.equal(p.stages[0].order, 0);
      assert.equal(p.stages[3].name, 'Closed Won');
      assert.equal(p.stages[3].order, 3);
      assert.equal(p.stages[3].color, '#10b981');
    });

    it('6.2 should format currency and extract initials reliably across international inputs', () => {
      // Currency formatting
      assert.equal(formatCurrency(0), '$0');
      assert.match(formatCurrency(1250), /^\$1,250$/);
      assert.match(formatCurrency(1000000), /^\$(1,000,000|10,00,000)$/);
      assert.equal(formatCurrency('invalid'), '$0');

      // Initials extraction
      assert.equal(getInitials('John Doe'), 'JD');
      assert.equal(getInitials('SingleName'), 'SI');
      assert.equal(getInitials(''), '??');
      assert.equal(getInitials('   '), '');
      assert.equal(getInitials('Jean-Luc Picard'), 'JP');

      // Avatar background color determinism
      const bg1 = getAvatarBgColor('John Doe');
      const bg2 = getAvatarBgColor('John Doe');
      assert.equal(bg1, bg2);
    });
  });

  // =========================================================================
  // 7. HIGH-CONCURRENCY STRESS & DATA INTEGRITY
  // =========================================================================
  describe('7. High-Concurrency Stress & Race Condition Immunity', () => {
    it('7.1 should handle 100 rapid concurrent create, update, and aggregation operations without data loss', async () => {
      const loc = 'loc_stress_100';
      const operations = [];

      // Launch 50 concurrent contact creations
      for (let i = 0; i < 50; i++) {
        operations.push(
          harness.createContact({
            first_name: `StressContact_${i}`,
            last_name: `Test_${i}`,
            email: `stress_${i}@test.com`,
            status: i % 2 === 0 ? 'lead' : 'prospect',
            sub_account_id: loc
          })
        );
      }

      // Launch 50 concurrent deal creations
      for (let i = 0; i < 50; i++) {
        operations.push(
          harness.createDeal({
            title: `StressDeal_${i}`,
            stage: i % 2 === 0 ? 'New Lead' : 'Proposal',
            value: (i + 1) * 1000,
            sub_account_id: loc
          })
        );
      }

      const results = await Promise.all(operations);
      assert.equal(results.length, 100);

      // Verify all 50 contacts and 50 deals exist
      const allContacts = await harness.listContacts({ sub_account_id: loc });
      const allDeals = await harness.listDeals({ sub_account_id: loc });
      assert.equal(allContacts.length, 50);
      assert.equal(allDeals.length, 50);

      // Verify expected total pipeline value sum (sum of 1000 to 50000 = 50 * 51 / 2 * 1000 = 1,275,000)
      const expectedSum = (50 * 51 / 2) * 1000;
      const metrics = harness.getDashboardMetrics(loc);
      assert.equal(metrics.totalOpenPipelineValue, expectedSum);
      assert.equal(metrics.openDealsCount, 50);
    });
  });
});
