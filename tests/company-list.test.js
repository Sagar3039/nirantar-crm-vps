// Contacts > Companies list: filters, sort and columns (GHL parity audit, Companies row).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/lib/companyListModel.js';

const rows = [
  { name: 'Acme', industry: 'Retail', city: 'Austin', state: 'TX', website: 'https://acme.test', contacts: [{}, {}, {}], created_at: '2026-01-02' },
  { name: 'beta co', industry: 'Health', city: 'Boston', state: 'MA', website: '', contacts: [], created_at: '2026-03-01' },
  { name: 'Cobalt', industry: '', city: 'Austin', state: 'TX', website: 'cobalt.test', contacts: [{}], created_at: '' },
];
const names = (list) => list.map((b) => b.name);

describe('company filters', () => {
  it('text operators', () => {
    assert.deepEqual(names(M.applyCompanyFilters(rows, [{ field: 'city', op: 'is', value: 'austin' }])), ['Acme', 'Cobalt']);
    assert.deepEqual(names(M.applyCompanyFilters(rows, [{ field: 'name', op: 'contains', value: 'CO' }])), ['beta co', 'Cobalt']);
    assert.deepEqual(names(M.applyCompanyFilters(rows, [{ field: 'industry', op: 'empty' }])), ['Cobalt']);
    assert.deepEqual(names(M.applyCompanyFilters(rows, [{ field: 'website', op: 'not_empty' }])), ['Acme', 'Cobalt']);
    assert.deepEqual(names(M.applyCompanyFilters(rows, [{ field: 'state', op: 'is_not', value: 'TX' }])), ['beta co']);
  });
  it('number operators on the contact count', () => {
    assert.deepEqual(names(M.applyCompanyFilters(rows, [{ field: 'contacts', op: 'gt', value: '1' }])), ['Acme']);
    assert.deepEqual(names(M.applyCompanyFilters(rows, [{ field: 'contacts', op: 'empty' }])), ['beta co']);
  });
  it('all vs any, and incomplete rules are ignored', () => {
    const r = [{ field: 'city', op: 'is', value: 'Austin' }, { field: 'industry', op: 'is', value: 'Health' }];
    assert.deepEqual(names(M.applyCompanyFilters(rows, r, 'all')), []);
    assert.deepEqual(names(M.applyCompanyFilters(rows, r, 'any')), ['Acme', 'beta co', 'Cobalt']);
    assert.equal(M.applyCompanyFilters(rows, [{ field: 'city', op: 'is', value: ' ' }]).length, 3);
    assert.equal(M.activeRuleCount([{ field: 'city', op: 'is', value: '' }, { field: 'city', op: 'empty' }]), 1);
  });
});

describe('company sort', () => {
  it('any column, both ways, empty values last', () => {
    assert.deepEqual(names(M.sortCompanies(rows, { key: 'name', dir: 'asc' })), ['Acme', 'beta co', 'Cobalt']);
    assert.deepEqual(names(M.sortCompanies(rows, { key: 'name', dir: 'desc' })), ['Cobalt', 'beta co', 'Acme']);
    assert.deepEqual(names(M.sortCompanies(rows, { key: 'contacts', dir: 'desc' })), ['Acme', 'Cobalt', 'beta co']);
    assert.deepEqual(names(M.sortCompanies(rows, { key: 'industry', dir: 'asc' })), ['beta co', 'Acme', 'Cobalt']);
    assert.deepEqual(names(M.sortCompanies(rows, { key: 'industry', dir: 'desc' })), ['Acme', 'beta co', 'Cobalt']);
    assert.deepEqual(names(M.sortCompanies(rows, { key: 'created_at', dir: 'desc' })), ['beta co', 'Acme', 'Cobalt']);
    assert.deepEqual(names(M.sortCompanies(rows, null)), names(rows));
  });
  it('header clicks', () => {
    assert.deepEqual(M.nextSort(null, 'name'), { key: 'name', dir: 'asc' });
    assert.deepEqual(M.nextSort({ key: 'name', dir: 'asc' }, 'name'), { key: 'name', dir: 'desc' });
    assert.deepEqual(M.nextSort({ key: 'name', dir: 'asc' }, 'contacts'), { key: 'contacts', dir: 'desc' });
  });
});

describe('company columns', () => {
  it('known keys in table order, Company always on', () => {
    assert.deepEqual(M.normalizeColumns(null), M.DEFAULT_COLUMNS);
    assert.deepEqual(M.normalizeColumns(['city', 'bogus', 'phone']), ['name', 'phone', 'city']);
    assert.deepEqual(M.normalizeColumns([]), M.DEFAULT_COLUMNS);
  });
  it('values', () => {
    assert.equal(M.companyValue(rows[0], 'location'), 'Austin, TX');
    assert.equal(M.companyValue(rows[0], 'website'), 'acme.test');
    assert.equal(M.companyValue(rows[0], 'contacts'), 3);
    assert.equal(M.companyKey({ name: ' Acme ' }), 'acme');
  });
});
