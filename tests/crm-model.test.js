/** CRM wave (client): smart-list conditions, duplicate detection, legacy opportunity display, lost reasons. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/lib/smartListFilter.js';
import * as C from '../src/lib/crmModel.js';

const NOW = Date.parse('2026-06-15T12:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();

describe('smart list conditions', () => {
  const catalog = S.buildFieldCatalog([{ id: 'cf1', field_name: 'Plan', field_type: 'text' }, { id: 'cf2', field_name: 'Score', field_type: 'number' }]);
  const ann = { id: 'a', first_name: 'Ann', email: 'ann@x.com', phone: '', status: 'lead', tags: ['VIP', 'Dental'], created_date: daysAgo(3), last_activity_at: daysAgo(40), custom_fields: { cf1: 'Gold', cf2: 7 } };
  const bob = { id: 'b', first_name: 'Bob', email: '', phone: '555', status: 'customer', tags: [], created_date: daysAgo(90), custom_fields: { Plan: 'Silver' } };

  it('evaluates text, select and empty operators', () => {
    assert.equal(S.evaluateCondition(ann, { field: 'first_name', operator: 'starts_with', value: 'an' }, catalog), true);
    assert.equal(S.evaluateCondition(ann, { field: 'status', operator: 'is_not', value: 'lead' }, catalog), false);
    assert.equal(S.evaluateCondition(bob, { field: 'email', operator: 'is_empty' }, catalog), true);
    assert.equal(S.evaluateCondition(ann, { field: 'full_name', operator: 'contains', value: 'ann' }, catalog), true);
  });

  it('evaluates tags has any / all / none, case-insensitively', () => {
    assert.equal(S.evaluateCondition(ann, { field: 'tags', operator: 'has_all', value: ['vip', 'dental'] }, catalog), true);
    assert.equal(S.evaluateCondition(ann, { field: 'tags', operator: 'has_any', value: ['x', 'Dental'] }, catalog), true);
    assert.equal(S.evaluateCondition(ann, { field: 'tags', operator: 'has_none', value: ['vip'] }, catalog), false);
    assert.equal(S.evaluateCondition(bob, { field: 'tags', operator: 'is_empty' }, catalog), true);
  });

  it('evaluates dates: within the last N days, more than N days ago, before / after', () => {
    assert.equal(S.evaluateCondition(ann, { field: 'created', operator: 'within_last', value: 7 }, catalog, NOW), true);
    assert.equal(S.evaluateCondition(bob, { field: 'created', operator: 'within_last', value: 7 }, catalog, NOW), false);
    assert.equal(S.evaluateCondition(ann, { field: 'last_activity', operator: 'more_than_days_ago', value: 30 }, catalog, NOW), true);
    assert.equal(S.evaluateCondition(bob, { field: 'created', operator: 'before', value: '2026-04-01' }, catalog, NOW), true);
    assert.equal(S.evaluateCondition(ann, { field: 'created', operator: 'after', value: '2026-06-11' }, catalog, NOW), true);
    assert.equal(S.evaluateCondition(ann, { field: 'created', operator: 'after', value: '2026-06-12' }, catalog, NOW), false);
  });

  it('reads custom fields by id or by field name', () => {
    assert.equal(S.evaluateCondition(ann, { field: 'custom.cf1', operator: 'is', value: 'gold' }, catalog), true);
    assert.equal(S.evaluateCondition(bob, { field: 'custom.cf1', operator: 'is', value: 'silver' }, catalog), true);
    assert.equal(S.evaluateCondition(ann, { field: 'custom.cf2', operator: 'gt', value: 5 }, catalog), true);
  });

  it('combines AND / OR groups', () => {
    const filters = {
      match: 'any',
      groups: [
        { match: 'all', conditions: [{ field: 'status', operator: 'is', value: 'lead' }, { field: 'tags', operator: 'has_any', value: ['vip'] }] },
        { match: 'all', conditions: [{ field: 'phone', operator: 'is_not_empty' }] },
      ],
    };
    assert.equal(S.evaluateFilters(ann, filters, catalog, NOW), true);
    assert.equal(S.evaluateFilters(bob, filters, catalog, NOW), true);
    assert.equal(S.evaluateFilters(bob, { ...filters, match: 'all' }, catalog, NOW), false);
  });

  it('keeps old flat lists working and includes imported contact ids', () => {
    assert.equal(S.matchesSmartList(ann, { status: 'lead', tag: 'vip' }, catalog), true);
    assert.equal(S.matchesSmartList(bob, { status: 'lead' }, catalog), false);
    assert.equal(S.matchesSmartList(bob, { contact_ids: ['b'] }, catalog), true);
    assert.equal(S.matchesSmartList(ann, { contact_ids: ['b'] }, catalog), false);
    assert.equal(S.matchesSmartList(ann, { filters: S.emptyFilters() }, catalog), true);
  });

  it('matches assigned_to by uid, email or name through the team list', () => {
    const members = [{ id: 'u1', name: 'Jane Doe', email: 'jane@x.com' }, { id: 'u2', name: 'Raj', email: 'raj@x.com' }];
    const team = S.buildFieldCatalog([], { members });
    const byUid = { assigned_to: 'u1' };
    const byEmail = { assigned_to: 'JANE@x.com' };
    const byName = { assigned_to: 'Jane Doe' };
    const other = { assigned_to: 'u2' };
    for (const value of ['u1', 'jane@x.com', 'jane doe']) {
      const cond = { field: 'assigned_to', operator: 'is', value };
      assert.equal(S.evaluateCondition(byUid, cond, team), true, value);
      assert.equal(S.evaluateCondition(byEmail, cond, team), true, value);
      assert.equal(S.evaluateCondition(byName, cond, team), true, value);
      assert.equal(S.evaluateCondition(other, cond, team), false, value);
      assert.equal(S.evaluateCondition(other, { ...cond, operator: 'is_not' }, team), true, value);
      assert.equal(S.evaluateCondition(byUid, { ...cond, operator: 'is_not' }, team), false, value);
    }
    assert.equal(S.evaluateCondition(byUid, { field: 'assigned_to', operator: 'contains', value: 'jane' }, team), true);
    assert.equal(S.evaluateCondition(other, { field: 'assigned_to', operator: 'not_contains', value: 'jane' }, team), true);
    // Without a team list the raw stored text is still compared.
    assert.equal(S.evaluateCondition(byEmail, { field: 'assigned_to', operator: 'is', value: 'jane@x.com' }, catalog), true);
    assert.equal(S.evaluateCondition({ assigned_to: 'Someone Old' }, { field: 'assigned_to', operator: 'is', value: 'someone old' }, team), true);
  });

  it('reads lead score from lead_score, falling back to score', () => {
    const cond = { field: 'lead_score', operator: 'gt', value: 50 };
    assert.equal(S.evaluateCondition({ score: 80 }, cond, catalog), true);
    assert.equal(S.evaluateCondition({ lead_score: 10, score: 80 }, cond, catalog), false);
    assert.equal(S.evaluateCondition({ lead_score: 0, score: 80 }, cond, catalog), false);
    assert.equal(S.evaluateCondition({}, { field: 'lead_score', operator: 'is_empty' }, catalog), true);
  });
});

describe('duplicate contacts', () => {
  it('normalises phones and groups by email or phone transitively', () => {
    assert.equal(C.normalizePhone('+1 (555) 010-0000'), '5550100000');
    assert.equal(C.normalizePhone('555-010-0000'), '5550100000');
    const groups = C.findDuplicateGroups([
      { id: '1', email: 'A@x.com', created_date: '2026-01-01' },
      { id: '2', email: 'a@x.com ', phone: '+1 555 010 0000', created_date: '2025-01-01' },
      { id: '3', phone: '(555) 010-0000' },
      { id: '4', email: 'solo@x.com' },
    ]);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].contacts.map((c) => c.id), ['3', '2', '1']);
    assert.equal(groups[0].reason, 'Same email and phone');
  });

  it('picks default merge winners from the primary, then the others', () => {
    const ch = C.defaultFieldChoices([{ id: 'p', first_name: 'P', email: '' }, { id: 'd', first_name: 'D', email: 'd@x.com', custom_fields: { k: 'v' } }], 'p', ['k']);
    assert.equal(ch.first_name, 'p');
    assert.equal(ch.email, 'd');
    assert.equal(ch['custom_fields.k'], 'd');
  });
});

describe('opportunities', () => {
  const pipelines = [{ id: 'p1', name: 'Sales', stages: [{ name: 'New' }] }];
  it('shows legacy Opportunity docs in Deal shape, skipping mirrors of a Deal', () => {
    const all = C.combineDeals([{ id: 'd1', title: 'Deal' }], [{ id: 'd1', name: 'mirror' }, { id: 'o2', name: 'Old', monetary_value: '20', pipeline_name: 'sales' }], pipelines);
    assert.equal(all.length, 2);
    const legacy = all.find((d) => d.id === 'o2');
    assert.equal(legacy._legacy, true);
    assert.equal(legacy.title, 'Old');
    assert.equal(legacy.value, 20);
    assert.equal(legacy.pipeline_id, 'p1');
    assert.equal(legacy.stage, 'New');
  });
  it('strips legacy-only fields when migrating on edit', () => {
    const d = C.dealFromLegacy({ id: 'o', _legacy: true, name: 'x', stage_name: 's', monetary_value: 1, title: 'x', sub_account_id: 's1' }, { stage: 'Won' });
    assert.deepEqual(Object.keys(d).sort(), ['migrated_from', 'stage', 'sub_account_id', 'title']);
  });
  it('resolves lost reasons from pipeline, sub-account or defaults', () => {
    assert.deepEqual(C.lostReasonsFor({ lost_reasons: ['A'] }, { lost_reasons: ['B'] }), ['A']);
    assert.deepEqual(C.lostReasonsFor({}, { lost_reasons: ['B', ' '] }), ['B']);
    assert.equal(C.lostReasonsFor(null, null), C.DEFAULT_LOST_REASONS);
  });
});
