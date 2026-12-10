import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { contactTabFromParam, DEFAULT_LIST_PREFS, moveList, normalizeListPrefs, sortByPosition } from '../src/lib/contactListPrefs.js';
import { companyListChanged, repeatsCompanyField } from '../src/lib/companyListModel.js';
import { runBy } from '../src/lib/bulkActionModel.js';
import { findDuplicateGroups } from '../src/lib/crmModel.js';
import { groupDuplicates } from '../server/src/lib/contactMatch.js';

describe('smart list settings', () => {
  it('keeps valid choices and falls back to the defaults', () => {
    assert.deepEqual(normalizeListPrefs(null), DEFAULT_LIST_PREFS);
    assert.deepEqual(normalizeListPrefs('not json'), DEFAULT_LIST_PREFS);
    assert.deepEqual(normalizeListPrefs('{"open":"last","rowStyle":"striped","rowHeight":"huge"}'), { open: 'last', rowStyle: 'striped', rowHeight: 'comfortable' });
  });
  it('moves a list and keeps unplaced lists last', () => {
    const ids = (l) => l.map((x) => x.id).join('');
    const lists = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    assert.equal(ids(moveList(lists, 'a', 'c')), 'bca');
    assert.equal(ids(moveList(lists, 'c', 'a')), 'cab');
    assert.equal(ids(moveList(lists, 'x', 'a')), 'abc');
    assert.equal(ids(sortByPosition([{ id: 'n' }, { id: 'b', position: 1 }, { id: 'a', position: 0 }])), 'abn');
  });
});

it('opens the Contacts tab named in the address, however it is written', () => {
  for (const [param, tab] of [['tasks', 'Tasks'], ['bulk-actions', 'Bulk Actions'], ['Bulk Actions', 'Bulk Actions'], ['Business', 'Companies'], ['recycle-bin', 'Recycle Bin'], ['nope', null], [null, null]]) {
    assert.equal(contactTabFromParam(param), tab);
  }
});

describe('company lists', () => {
  it('a list read back from the database is unchanged whatever its key order', () => {
    const view = { rules: [{ field: 'city', op: 'is', value: 'Miami' }], match: 'all', sort: { key: 'name', dir: 'asc' }, columns: ['name', 'phone'] };
    const saved = { rules: [{ value: 'Miami', op: 'is', field: 'city' }], match: 'all', sort: { dir: 'asc', key: 'name' }, columns: ['name', 'phone'] };
    assert.equal(companyListChanged(saved, view), false);
    assert.equal(companyListChanged(saved, { ...view, match: 'any' }), true);
  });
  it('spots custom fields that repeat the form', () => {
    assert.ok(repeatsCompanyField({ field_name: 'Business Website' }));
    assert.ok(repeatsCompanyField({ field_name: 'Postal Code' }));
    assert.ok(!repeatsCompanyField({ field_name: 'Account Tier' }));
  });
});

describe('find duplicates by one field', () => {
  const people = [
    { id: '1', first_name: 'Ann', last_name: 'Lee', email: 'a@x.com', phone: '+13055550101', created_date: '2026-01-01' },
    { id: '2', first_name: 'ann ', last_name: ' lee', email: 'b@x.com', phone: '(305) 555-0101', created_date: '2026-01-02' },
    { id: '3', first_name: 'Bo', last_name: '', email: 'A@x.com', phone: '', created_date: '2026-01-03' },
    { id: '4', first_name: '', last_name: '', email: '', phone: '', created_date: '2026-01-04' },
  ];
  const rows = people.map((p) => ({ id: p.id, email: p.email, phone: p.phone, name: `${p.first_name} ${p.last_name}`, created: p.created_date }));
  for (const [by, expected] of [['email', ['1,3']], ['phone', ['1,2']], ['name', ['1,2']]]) {
    it(`${by}: browser and server agree`, () => {
      assert.deepEqual(findDuplicateGroups(people, by).map((g) => g.contacts.map((c) => c.id).join()), expected);
      assert.deepEqual(groupDuplicates(rows, by).map((g) => g.ids.join()), expected);
    });
  }
});

it('a bulk action shows the team member instead of their email', () => {
  const members = [{ id: 'u1', name: 'Dana', email: 'D@x.com' }];
  assert.equal(runBy({ name: 'd@x.com', email: 'd@x.com' }, members).name, 'Dana');
  assert.equal(runBy({ name: 'z@x.com', email: 'z@x.com' }, members).name, 'z@x.com');
  assert.equal(runBy({ name: 'Zed' }, members).name, 'Zed');
});
