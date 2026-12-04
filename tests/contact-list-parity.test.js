/**
 * The Contacts list of a large sub-account is worked out on the server (functions/src/contacts/listModel.js); a small
 * one in the browser (src/lib/contactListLocal.js). Both must give the same contacts in the same order. Also: how the
 * browser decides where a page comes from (contactListQuery.planContactList).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { filterContacts, sortContacts } from '../src/lib/contactListLocal.js';
import { buildFieldCatalog } from '../src/lib/smartListFilter.js';
import { findDuplicateGroups } from '../src/lib/crmModel.js';
import { groupDuplicates } from '../server/src/lib/contactMatch.js';
import { planContactList, searchSpecs, serverSpec, tagForms, isFiltered } from '../src/lib/contactListQuery.js';

const require = createRequire(import.meta.url);
const server = require('../functions/src/contacts/listModel.js');

const members = [{ id: 'u1', name: 'Asha Rao', email: 'asha@x.in' }, { id: 'u2', name: 'Ben Das', email: 'ben@x.in' }];
const customFields = [
  { id: 'cf1', field_name: 'Budget', field_type: 'number', object_type: 'Contact' },
  { id: 'cf2', field_name: 'Joined', field_type: 'date', object_type: 'Contact' },
  { id: 'cf3', field_name: 'Designation', field_type: 'text', object_type: 'Contact' },
];
const catalog = buildFieldCatalog(customFields, { members });
const types = server.customFieldTypes(customFields);

const FIRST = ['Asha', 'ben', 'Çelik', 'Dev', '', 'Zoya', 'ANIL', 'mira', 'Om', 'Priya'];
const LAST = ['Rao', 'Das', '', 'Khan', 'Singh'];
const contacts = Array.from({ length: 400 }, (_, i) => ({
  id: `c${String(i).padStart(4, '0')}`,
  first_name: FIRST[i % FIRST.length],
  last_name: LAST[i % LAST.length],
  email: i % 7 === 0 ? '' : `person${i % 350}@example${i % 3}.com`,
  phone: i % 5 === 0 ? undefined : `+1 (913) 555-${String(1000 + (i % 380)).slice(-4)}`,
  company: i % 4 === 0 ? undefined : ['Garmin', 'acme', 'ISPN', 'Zed'][i % 4],
  job_title: i % 3 === 0 ? 'Owner' : undefined,
  status: ['lead', 'customer', 'prospect', 'churned', undefined][i % 5],
  source: ['salesql', 'Website', undefined][i % 3],
  tags: i % 6 === 0 ? undefined : [['SalesQL', 'vip'], ['salesql'], ['Hot Lead']][i % 3],
  assigned_to: [undefined, 'u1', 'ben@x.in', 'Asha Rao'][i % 4],
  lead_score: i % 9 === 0 ? undefined : i % 50,
  opportunity_value: i % 8 === 0 ? undefined : (i * 37) % 1000,
  city: i % 2 ? 'Kolkata' : undefined,
  created_date: new Date(Date.UTC(2026, 0, 1) + i * 3600e3 * 7).toISOString(),
  last_activity_at: i % 3 === 0 ? undefined : new Date(Date.UTC(2026, 5, 1) + ((i * 97) % 400) * 3600e3).toISOString(),
  import_lists: i % 10 === 0 ? ['import_nov'] : i % 10 === 1 ? ['import_old', 'import_nov'] : undefined,
  dnd_settings: i % 11 === 0 ? { all: true } : i % 13 === 0 ? { sms: true } : undefined,
  custom_fields: { cf1: i % 4 ? String(i) : '', cf2: new Date(Date.UTC(2025, i % 12, 1)).toISOString().slice(0, 10), cf3: i % 2 ? 'Manager' : 'Owner' },
}));

const cond = (field, operator, value) => ({ match: 'all', groups: [{ match: 'all', conditions: [{ field, operator, value }] }] });
const SPECS = {
  everything: {},
  'search by name': { search: 'asha' },
  'search across first and last name': { search: 'dev khan' },
  'search by part of an email': { search: 'son12' },
  'search by tag': { search: 'hot le' },
  'search by company': { search: 'ispn' },
  'search by digits only': { search: '913555' },
  'default list': { listStatus: 'lead' },
  'default list and another status': { listStatus: 'lead', status: 'customer' },
  'status filter': { status: 'customer' },
  'source filter': { source: 'salesql' },
  'tag filter, any case': { tag: 'SALESQL' },
  'has phone and email': { hasPhone: true, hasEmail: true },
  'condition: contains': { conditions: cond('email', 'contains', 'example1') },
  'condition: is empty': { conditions: cond('city', 'is_empty', '') },
  'condition: tags has none': { conditions: cond('tags', 'has_none', ['vip']) },
  'condition: created after': { conditions: cond('created', 'after', '2026-02-15') },
  'condition: last activity is empty': { conditions: cond('last_activity', 'is_empty', '') },
  'condition: custom number': { conditions: cond('custom.cf1', 'gt', '200') },
  'condition: custom date': { conditions: cond('custom.cf2', 'before', '2025-06-01') },
  'condition: custom text': { conditions: cond('custom.cf3', 'is', 'manager') },
  'condition: owner by name': { conditions: cond('assigned_to', 'is', 'Ben Das') },
  'condition: owner by e-mail': { conditions: cond('assigned_to', 'is', 'asha@x.in') },
  'condition: owner is not': { conditions: cond('assigned_to', 'is_not', 'u1') },
  'condition: owner contains': { conditions: cond('assigned_to', 'contains', 'rao') },
  'any of two groups': { conditions: { match: 'any', groups: [{ match: 'all', conditions: [{ field: 'status', operator: 'is', value: 'lead' }, { field: 'assigned_to', operator: 'is', value: 'Asha Rao' }] }, { match: 'any', conditions: [{ field: 'lead_score', operator: 'gt', value: '45' }, { field: 'company', operator: 'starts_with', value: 'gar' }] }] } },
  'unfinished condition': { conditions: cond('email', 'contains', '') },
  'saved list': { list: { id: 'l1', filters: cond('company', 'is', 'acme') } },
  'older saved list': { list: { id: 'l2', status: 'customer', tag: 'vip', hasPhone: true } },
  'list of given contacts': { list: { id: 'l3', contact_ids: ['c0003', 'c0100', 'gone'] } },
  'given contacts plus a condition': { list: { id: 'l4', contact_ids: ['c0003'], filters: cond('status', 'is', 'churned') } },
  'import list known by its tag': { listTag: 'hot lead' },
  'list of an import': { list: { id: 'l5', import_list: 'import_nov' } },
  'list of an import plus a condition': { list: { id: 'l6', import_list: 'import_old', filters: cond('status', 'is', 'churned') } },
  'list of an import inside a filter': { list: { id: 'l7', import_list: 'import_nov' }, status: 'customer' },
  'search inside a filtered list': { search: 'owner', status: 'lead', tag: 'vip' },
};

const now = Date.now();
const local = (spec, sort) => sortContacts(filterContacts(contacts, spec, catalog), sort, members);
const remote = (spec, sort) => {
  const clean = server.cleanSpec({ ...spec, ...sort, listId: spec.list?.id });
  const test = server.buildMatcher(clean, { list: spec.list || null, types, members, now });
  return server.sortContacts(contacts.filter(test), clean, members);
};

describe('the server finds the same contacts as the browser', () => {
  for (const [name, spec] of Object.entries(SPECS)) {
    it(name, () => {
      const sort = { sortField: 'created_date', sortDirection: 'desc' };
      assert.deepEqual(remote(spec, sort).map((c) => c.id), local(spec, sort).map((c) => c.id));
    });
  }
  it('the cases above are not trivially empty', () => {
    const hits = Object.values(SPECS).map((s) => local(s, { sortField: 'created_date', sortDirection: 'asc' }).length);
    assert.ok(hits.filter((n) => n > 0 && n < contacts.length).length > 25, hits.join(','));
  });
});

describe('and sorts them the same way', () => {
  for (const sortField of ['created_date', 'name', 'first_name', 'company', 'email', 'phone', 'status', 'lead_score', 'opportunity_value', 'assigned_to', 'last_activity_at', 'dnd', 'city']) {
    for (const sortDirection of ['asc', 'desc']) {
      it(`${sortField} ${sortDirection}`, () => {
        const keyOf = (c) => JSON.stringify(sortField === 'name' ? `${c.first_name || ''} ${c.last_name || ''}`.trim().toLowerCase()
          : sortField === 'assigned_to' ? server.assigneeLabel(c.assigned_to, members).toLowerCase()
            : sortField === 'lead_score' ? Number(c.lead_score ?? 0)
              : sortField === 'opportunity_value' ? Number(c.opportunity_value) || 0
                : sortField === 'dnd' ? (c.dnd_settings ? Object.keys(c.dnd_settings).join() : '')
                  : sortField === 'last_activity_at' ? c.last_activity_at || null
                    : String(c[sortField] ?? '').toLowerCase());
        // Equal values may come in either order: compare the sequence of values.
        assert.deepEqual(remote({}, { sortField, sortDirection }).map(keyOf), local({}, { sortField, sortDirection }).map(keyOf));
      });
    }
  }
});

describe('duplicates, tags and compact rows', () => {
  it('the same duplicate groups as the browser (the VPS API: email first, then phone)', () => {
    const shape = (groups) => groups.map((g) => [g.reason, (g.ids || g.contacts.map((c) => c.id)).slice().sort()]).sort((a, b) => a[1][0].localeCompare(b[1][0]));
    const mine = shape(groupDuplicates(contacts.map((c) => ({ id: c.id, email: c.email, phone: c.phone, created: c.created_date || c.created_at || '' }))));
    assert.deepEqual(mine, shape(findDuplicateGroups(contacts)));
    assert.ok(mine.length > 5);
  });
  it('tags are counted once whatever their case', () => {
    const f = server.facets(contacts);
    const salesql = f.tags.filter((t) => t.name.toLowerCase() === 'salesql');
    assert.equal(salesql.length, 1);
    assert.equal(salesql[0].count, contacts.filter((c) => (c.tags || []).some((t) => t.toLowerCase() === 'salesql')).length);
  });
  it('compact rows carry what dialogs need and nothing private to the list', () => {
    const row = server.compact({ id: 'x', first_name: 'A', phone: '+1', dnd_settings: { sms: true }, custom_fields: { a: 1 }, notes: 'long', tags: [] });
    assert.deepEqual(row, { id: 'x', first_name: 'A', phone: '+1', dnd_settings: { sms: true } });
  });
});

describe('what the server accepts', () => {
  it('drops unknown parts and caps sizes', () => {
    const s = server.cleanSpec({ search: 'x'.repeat(999), sortField: 'a; drop', sortDirection: 'up', status: 'all', conditions: { groups: Array.from({ length: 50 }, () => ({ conditions: Array.from({ length: 99 }, () => ({ field: 'email', operator: 'is', value: 'v'.repeat(9999), extra: 1 })) })) }, evil: true });
    assert.equal(s.search.length, 200);
    assert.equal(s.sortField, 'created_date');
    assert.equal(s.sortDirection, 'desc');
    assert.equal(s.status, null);
    assert.equal(s.conditions.groups.length, 20);
    assert.equal(s.conditions.groups[0].conditions.length, 50);
    assert.deepEqual(Object.keys(s.conditions.groups[0].conditions[0]), ['field', 'operator', 'value']);
    assert.equal(s.conditions.groups[0].conditions[0].value.length, 500);
    assert.ok(!('evil' in s));
    assert.deepEqual(server.cleanSpec(null).conditions, null);
  });
});

describe('where a page of a large list comes from', () => {
  const kind = (spec) => planContactList({ sortField: 'created_date', sortDirection: 'desc', ...spec }).kind;
  it('plain, one status / source / tag: straight from the database', () => {
    assert.deepEqual(planContactList({ sortField: 'created_date', sortDirection: 'asc' }), { kind: 'indexed', filters: {}, direction: 'asc' });
    assert.deepEqual(planContactList({ listStatus: 'lead' }).filters, { status: 'lead' });
    assert.equal(kind({ source: 'salesql' }), 'indexed');
    assert.deepEqual(planContactList({ tag: 'hot lead' }).filters.tags, ['hot lead', 'HOT LEAD', 'Hot lead', 'Hot Lead']);
    assert.equal(kind({ listTag: 'import_nov' }), 'indexed');
    assert.equal(kind({ list: { id: 'l', filters: null } }), 'indexed');
  });
  it('the list of an import: straight from the database, unless something narrows it', () => {
    assert.deepEqual(planContactList({ list: { id: 'l', import_list: 'import_nov' } }), { kind: 'indexed', filters: { importList: 'import_nov' }, direction: 'desc' });
    assert.equal(kind({ list: { id: 'l', import_list: 'import_nov' }, status: 'lead' }), 'server');
    assert.equal(kind({ list: { id: 'l', import_list: 'import_nov', filters: cond('email', 'is', 'a') } }), 'server');
  });
  it('contradicting statuses: nothing to look for', () => assert.equal(kind({ listStatus: 'lead', status: 'customer' }), 'none'));
  it('given contacts: by id, unless something narrows them', () => {
    assert.equal(kind({ list: { id: 'l', contact_ids: ['a', 'b'] } }), 'ids');
    assert.equal(kind({ list: { id: 'l', contact_ids: ['a'] }, status: 'lead' }), 'server');
  });
  it('search, conditions, two filters, other sorts: the server', () => {
    for (const s of [{ search: 'x' }, { hasPhone: true }, { hasEmail: true }, { conditions: cond('email', 'is', 'a') }, { sortField: 'name' }, { status: 'lead', source: 'x' }, { tag: 'a', listTag: 'b' }, { list: { id: 'l', filters: cond('email', 'is', 'a') } }]) {
      assert.equal(kind(s), 'server', JSON.stringify(s));
    }
  });
  it('an unfinished condition group does not cost a server look-up', () => assert.equal(kind({ conditions: { match: 'all', groups: [{ match: 'all', conditions: [] }] } }), 'indexed'));
  it('the request sent names the saved list, not its contents', () => {
    const s = serverSpec({ list: { id: 'l9', contact_ids: ['a'] }, search: ' Bo ', status: 'all' });
    assert.equal(s.listId, 'l9');
    assert.equal(s.search, 'Bo');
    assert.equal(s.status, null);
    assert.ok(!JSON.stringify(s).includes('contact_ids'));
    assert.equal(isFiltered({}), false);
    assert.equal(isFiltered({ listStatus: 'lead' }), true);
  });
  it('tag spellings and quick-search look-ups', () => {
    assert.deepEqual(tagForms(''), []);
    assert.ok(tagForms('salesql').includes('SALESQL'));
    const specs = searchSpecs('asha rao').map((x) => x.join(':'));
    for (const want of ['first_name:Asha', 'first_name:asha', 'last_name:Asha', 'company:asha rao', 'email:asha rao']) assert.ok(specs.includes(want), want);
    assert.deepEqual(searchSpecs('98765 43210', () => ['+919876543210']).map((x) => x.join(':')), ['phone:98765 43210', 'phone:+919876543210']);
    assert.deepEqual(searchSpecs('  '), []);
  });
});
