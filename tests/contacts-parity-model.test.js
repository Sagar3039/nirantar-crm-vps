/**
 * Contacts parity with HighLevel (docs/vps/PARITY_CONTACTS.md), the browser's pure parts: the remembered column
 * chooser, "Unsaved changes" on a saved smart list (what differs, what Save writes) and the filters a server export
 * job gets from the list on screen.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/lib/contactListModel.js';
import { jobFilters } from '../src/lib/contactsApiModel.js';

describe('column chooser is remembered', () => {
  it('per person and sub-account; unknown / broken saved values are ignored', () => {
    assert.notEqual(C.columnsStorageKey('u1', 'S1'), C.columnsStorageKey('u2', 'S1'));
    assert.notEqual(C.columnsStorageKey('u1', 'S1'), C.columnsStorageKey('u1', 'S2'));
    const known = ['name', 'email', 'phone', 'tags'];
    assert.deepEqual(C.restoreColumns('["email","gone","name","email"]', known), ['email', 'name']);
    assert.deepEqual(C.restoreColumns(['tags'], known), ['tags']);
    assert.equal(C.restoreColumns('not json', known), null);
    assert.equal(C.restoreColumns('[]', known), null);
    assert.equal(C.restoreColumns(null, known), null);
  });
});

describe('smart list "Unsaved changes"', () => {
  const saved = { id: 'sl1', name: 'Hot', sortField: 'created_date', sortDirection: 'desc', visibleColumns: ['name', 'email'], tag: 'hot', filters: { groups: [{ conditions: [{ field: 'city', operator: 'is', value: 'Pune' }] }] } };
  const same = { sortField: 'created_date', sortDirection: 'desc', visibleColumns: ['name', 'email'], filters: { status: 'all', tag: 'all', source: 'all', hasPhone: false, hasEmail: false }, conditions: null };
  it('nothing on screen differs: no pill', () => {
    assert.deepEqual(C.smartListChanges(saved, same), []);
    assert.deepEqual(C.smartListChanges(null, same), []);
  });
  it('sort, columns, quick filters and conditions are each a change', () => {
    assert.deepEqual(C.smartListChanges(saved, { ...same, sortDirection: 'asc' }), ['sort']);
    assert.deepEqual(C.smartListChanges(saved, { ...same, visibleColumns: ['name'] }), ['columns']);
    assert.deepEqual(C.smartListChanges(saved, { ...same, filters: { ...same.filters, hasEmail: true } }), ['filters']);
    assert.deepEqual(C.smartListChanges(saved, { ...same, conditions: { groups: [{ conditions: [{ field: 'tags', operator: 'contains', value: 'x' }] }] } }), ['conditions']);
    // a list saved without its own columns does not flag the person's columns
    assert.deepEqual(C.smartListChanges({ ...saved, visibleColumns: null }, { ...same, visibleColumns: ['tags'] }), []);
  });
  it('Save folds what is on screen into the list (conditions added to its own)', () => {
    const p = C.smartListUpdate(saved, { ...same, sortField: 'first_name', sortDirection: 'asc', visibleColumns: ['name'], filters: { ...same.filters, status: 'lead', hasPhone: true }, conditions: { groups: [{ conditions: [{ field: 'source', operator: 'is', value: 'Ads' }] }] } });
    assert.deepEqual([p.sortField, p.sortDirection, p.visibleColumns, p.status, p.hasPhone], ['first_name', 'asc', ['name'], 'lead', true]);
    assert.equal(p.tag, undefined, 'the saved tag is kept (not overwritten by "all")');
    assert.equal(p.filters.groups.length, 2);
    assert.deepEqual(C.smartListUpdate(saved, same).filters, undefined);
  });
});

describe('server export: the list on screen as job filters', () => {
  it('quick filters and search; sort dropped; empty / unsupported lists', () => {
    const quick = jobFilters({ search: 'ann', tag: 'vip', hasEmail: true, sortField: 'first_name', sortDirection: 'asc' });
    assert.deepEqual([quick.q, quick.tag, quick.has_email, quick.sort, quick.direction], ['ann', 'vip', '1', undefined, undefined]);
    assert.deepEqual(jobFilters({ status: 'lead', listStatus: 'customer' }), { none: true });
    const cond = jobFilters({ conditions: { groups: [{ conditions: [{ field: 'city', operator: 'is', value: 'Pune' }] }] } });
    assert.deepEqual(cond.conditions.groups[0].conditions[0].field, 'city', 'conditions go to the server filter engine');
    assert.equal(jobFilters({ list: { id: 'sl1', name: 'Hot' } }).list_id, 'sl1', 'a saved smart list by id');
    assert.equal(jobFilters({ list: { contact_ids: ['a', 'b'] } }), null, 'a hand-picked list: ids');
    assert.ok(jobFilters({ sortField: 'lead_score' }), 'an unknown sort does not matter for an export');
  });
});
