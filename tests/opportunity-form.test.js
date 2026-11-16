/** Opportunity window (src/components/pipeline/modal/opportunityForm.js): form state, validation, payload, duplicates. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/components/pipeline/modal/opportunityForm.js';

const deal = {
  id: 'd1', title: 'Implant plan', value: 1200, currency: 'INR', pipeline_id: 'p1', stage: 'Proposal', stage_id: 's2',
  status: 'open', probability: null, close_date: '2026-12-01T00:00:00.000Z', owner_id: 'u1', owner_name: 'Asha',
  follower_ids: ['u2', 'gone'], follower_names: ['Ravi', 'Old Member'], tags: ['VIP'], contact_id: 'c1',
  contact_name: 'Jane Doe', contact_email: 'jane@x.com', contact_phone: '+15550100', contact_company: 'Acme',
  custom_fields: { cf1: 'Spring', Campaign: 'old-key' },
};

describe('toDateInput', () => {
  it('reads strings, dates, timestamps and junk without throwing', () => {
    assert.equal(F.toDateInput('2026-12-01T10:00:00Z'), '2026-12-01');
    assert.equal(F.toDateInput('2026-12-01'), '2026-12-01');
    assert.equal(F.toDateInput(new Date(2026, 0, 5)), '2026-01-05');
    assert.equal(F.toDateInput({ toDate: () => new Date(2026, 1, 3) }), '2026-02-03');
    assert.equal(F.toDateInput({ seconds: Date.UTC(2026, 2, 4, 12) / 1000 }).slice(0, 7), '2026-03');
    assert.equal(F.toDateInput(NaN), '');
    assert.equal(F.toDateInput({}), '');
    assert.equal(F.toDateInput(null), '');
    assert.equal(F.toDateInput('not a date'), '');
  });
});

describe('probability and money', () => {
  it('blank probability means the stage default (null), numbers are clamped', () => {
    assert.equal(F.parseProbability(''), null);
    assert.equal(F.parseProbability('  '), null);
    assert.equal(F.parseProbability('40'), 40);
    assert.equal(F.parseProbability('40%'), 40);
    assert.equal(F.parseProbability('140'), 100);
    assert.equal(F.parseProbability('-3'), 0);
    assert.equal(F.parseProbability('abc'), null);
    assert.equal(F.probabilityInvalid('abc'), true);
    assert.equal(F.probabilityInvalid(''), false);
  });
  it('parses typed money', () => {
    assert.equal(F.parseMoney('1,250.50'), 1250.5);
    assert.equal(F.parseMoney('$300'), 300);
    assert.equal(F.parseMoney(''), 0);
  });
});

describe('form <-> deal', () => {
  it('formFromDeal keeps the deal values and an unset probability stays blank', () => {
    const f = F.formFromDeal(deal, { pipelineId: 'p1', stageName: 'Proposal' });
    assert.equal(f.title, 'Implant plan');
    assert.equal(f.value, '1200');
    assert.equal(f.probability, '');
    assert.equal(f.closeDate, '2026-12-01');
    assert.equal(f.contactId, 'c1');
    assert.deepEqual(f.followerIds, ['u2', 'gone']);
  });
  it('formSnapshot ignores key order and blank custom values', () => {
    const a = F.formFromDeal(deal, { pipelineId: 'p1', stageName: 'Proposal' });
    const b = { ...a, customValues: { Campaign: 'old-key', cf1: 'Spring', cf9: '' } };
    assert.equal(F.formSnapshot(a), F.formSnapshot(b));
    assert.notEqual(F.formSnapshot(a), F.formSnapshot({ ...a, title: 'x' }));
  });
  it('builds the payload: probability null unless overridden, deal currency kept, names aligned', () => {
    const f = F.formFromDeal(deal, { pipelineId: 'p1', stageName: 'Proposal' });
    const contact = { id: 'c1', first_name: 'Jane', last_name: 'Doe', email: 'jane@new.com', phone: '+15550100' };
    const p = F.buildDealPayload({ ...f, tagInput: 'Hot' }, {
      deal, contact, people: [{ id: 'u1', name: 'Asha' }, { id: 'u2', name: 'Ravi' }], accountId: 'acc', currency: 'USD',
      stageFields: { stage: 'Proposal', stage_id: 's2' }, customFieldDefs: [{ id: 'cf2', field_name: 'Campaign', field_type: 'text' }],
    });
    assert.equal(p.id, 'd1');
    assert.equal(p.probability, null);
    assert.equal(p.currency, 'INR');
    assert.equal(p.contact_email, 'jane@new.com');
    assert.deepEqual(p.follower_names, ['Ravi', 'Old Member']);
    assert.deepEqual(p.tags, ['VIP', 'Hot']);
    assert.equal(p.lost_reason, null);
    assert.equal(p.close_date, '2026-12-01');
    const p2 = F.buildDealPayload({ ...f, probability: '35', status: 'lost', lostReason: 'No budget' }, { deal, contact, stageFields: {} });
    assert.equal(p2.probability, 35);
    assert.equal(p2.lost_reason, 'No budget');
  });
  it('a new deal falls back to the account currency and the restricted owner', () => {
    const f = { ...F.emptyForm({ pipelineId: 'p1', stageName: 'New' }), title: 'X' };
    const p = F.buildDealPayload(f, { contact: { id: 'c9', first_name: 'Al' }, currency: 'EUR', ownerFallback: 'me', people: [{ id: 'me', name: 'Me' }] });
    assert.equal(p.currency, 'EUR');
    assert.equal(p.owner_id, 'me');
    assert.equal(p.owner_name, 'Me');
    assert.equal('id' in p, false);
  });
  it('custom values are keyed by id, numbers stored as numbers, old name keys folded in', () => {
    const defs = [{ id: 'cfN', field_name: 'Seats', field_type: 'number' }, { id: 'cfC', field_name: 'Campaign', field_type: 'text' }];
    const out = F.mergeCustomValues({ Campaign: 'old', other: 1 }, { cfN: '12.5', cfC: 'new' }, defs);
    assert.deepEqual(out, { other: 1, cfN: 12.5, cfC: 'new' });
    assert.equal(F.customFieldValue({ Campaign: 'old' }, defs[1]), 'old');
    assert.equal(F.isOpportunityCustomField({ object_type: 'Opportunity', field_name: 'Campaign' }), true);
    assert.equal(F.isOpportunityCustomField({ object_type: 'Opportunity', field_name: 'Deal Value' }), false);
    assert.equal(F.isOpportunityCustomField({ object_type: 'Contact', field_name: 'Campaign' }), false);
  });
});

describe('validation', () => {
  const base = { ...F.emptyForm({ pipelineId: 'p1', stageName: 'New' }), title: 'Deal' };
  it('requires a name and a contact (picked, or a typed name with email or phone)', () => {
    assert.equal(F.validateForm({ ...base, title: ' ' }, { hasContact: true }).field, 'opp-name');
    assert.equal(F.validateForm(base).field, 'opp-contact');
    assert.equal(F.validateForm({ ...base, newContact: { name: 'Jo', email: '', phone: '' } }).field, 'opp-new-email');
    assert.equal(F.validateForm({ ...base, newContact: { name: 'Jo', email: 'bad', phone: '' } }).field, 'opp-new-email');
    assert.equal(F.validateForm({ ...base, newContact: { name: '', email: 'a@b.co', phone: '' } }).field, 'opp-contact');
    assert.equal(F.validateForm({ ...base, newContact: { name: 'Jo', email: '', phone: '555' } }), null);
    assert.equal(F.validateForm(base, { hasContact: true }), null);
  });
  it('requires a lost reason when Lost and a numeric probability when open', () => {
    assert.equal(F.validateForm({ ...base, status: 'lost' }, { hasContact: true }).field, 'opp-lost-reason');
    assert.equal(F.validateForm({ ...base, status: 'lost', lostReason: 'Other' }, { hasContact: true }), null);
    assert.equal(F.validateForm({ ...base, probability: 'x' }, { hasContact: true }).field, 'opp-probability');
  });
});

describe('duplicates', () => {
  const deals = [
    { id: 'a', contact_id: 'c1', pipeline_id: 'p1', status: 'won' },
    { id: 'b', contact_id: 'c1', pipeline_id: 'p2', status: 'open' },
    { id: 'c', contact_id: 'c1', pipeline_id: 'p1' },
  ];
  it('finds an OPEN deal of the contact in the same pipeline (missing status = open)', () => {
    assert.equal(F.findOpenDuplicate(deals, { contactId: 'c1', pipelineId: 'p1' })?.id, 'c');
    assert.equal(F.findOpenDuplicate(deals, { contactId: 'c1', pipelineId: 'p1', excludeId: 'c' }), null);
    assert.equal(F.findOpenDuplicate(deals, { contactId: 'c2', pipelineId: 'p1' }), null);
  });
  it('only an explicit true allows duplicates', () => {
    assert.equal(F.allowsDuplicateOpportunities({ opportunity_settings: { allow_duplicate_opportunities: true } }), true);
    assert.equal(F.allowsDuplicateOpportunities({ opportunity_settings: {} }), false);
    assert.equal(F.allowsDuplicateOpportunities(null), false);
  });
});

describe('contacts, tasks, appointments', () => {
  it('matches contacts by name, email, company and phone digits', () => {
    const c = { first_name: 'Jane', last_name: 'Doe', email: 'jd@acme.com', phone: '+1 (555) 010-0000', company: 'Acme' };
    assert.equal(F.contactMatches(c, 'jane d'), true);
    assert.equal(F.contactMatches(c, 'ACME'), true);
    assert.equal(F.contactMatches(c, '5550100'), true);
    assert.equal(F.contactMatches(c, 'zed'), false);
    assert.deepEqual(F.splitName(' Mary  Ann Lee '), { first_name: 'Mary', last_name: 'Ann Lee' });
    assert.equal(F.contactFromDeal(deal).email, 'jane@x.com');
    assert.equal(F.contactFromDeal({}), null);
    assert.equal(F.contactDisplayName({ email: 'a@b.co' }), 'a@b.co');
  });
  it('orders open tasks by due date before done ones', () => {
    const list = F.sortTasks([
      { id: 'done', status: 'completed', created_date: '2026-01-02' },
      { id: 'late', due_date: '2026-03-01' },
      { id: 'soon', due_date: '2026-02-01' },
      { id: 'none' },
    ]);
    assert.deepEqual(list.map((t) => t.id), ['soon', 'late', 'none', 'done']);
  });
  it('splits appointments into upcoming and past (cancelled count as past)', () => {
    const now = Date.parse('2026-06-15T12:00:00Z');
    const { upcoming, past } = F.splitAppointments([
      { id: 'a', start_time: '2026-06-20T10:00:00Z' },
      { id: 'b', start_time: '2026-06-16T10:00:00Z' },
      { id: 'c', start_time: '2026-06-01T10:00:00Z' },
      { id: 'd', start_time: '2026-06-18T10:00:00Z', status: 'cancelled' },
    ], now);
    assert.deepEqual(upcoming.map((a) => a.id), ['b', 'a']);
    assert.deepEqual(past.map((a) => a.id), ['d', 'c']);
  });
});
