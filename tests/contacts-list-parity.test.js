// Contacts list parity with GoHighLevel: sort by any field, row menu, unsaved changes on every list, DND on create.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isApiSort, API_SORTS } from '../src/lib/contactsApiModel.js';
import { sortContacts } from '../src/lib/contactListLocal.js';
import { dndSettingsFromForm, smartListChanges, smartListUpdate, ADD_DND_CHANNELS, pickDefaultList, defaultListStorageKey } from '../src/lib/contactListModel.js';

const page = readFileSync(new URL('../src/pages/account/AccountContacts.jsx', import.meta.url), 'utf8');

describe('sort by any field', () => {
  it('the API takes list columns and custom fields, nothing else', () => {
    for (const k of ['city', 'date_of_birth', 'lead_score', 'tags', 'industry', 'custom.abc_123']) assert.equal(isApiSort(k), true, k);
    for (const k of ['password', 'custom.', "custom.x'--", '', null]) assert.equal(isApiSort(k), false, String(k));
    assert.ok(API_SORTS.has('created_date'));
  });
  it('small lists sort by a custom field in the browser', () => {
    const rows = [{ id: 'a', custom_fields: { tier: 'b' } }, { id: 'b', custom_fields: { tier: 'A' } }, { id: 'c', custom_fields: {} }];
    assert.deepEqual(sortContacts(rows, { sortField: 'custom.tier', sortDirection: 'asc' }).map((r) => r.id).filter((id) => id !== 'c'), ['b', 'a']);
  });
  it('the sort menu has any field, direction and Clear', () => {
    for (const key of ['list.sort.any_field', 'list.sort.direction', 'list.sort.clear']) assert.ok(page.includes(key), key);
  });
});

describe('row menu', () => {
  it('book appointment, create opportunity, review request, delete with confirm', () => {
    for (const key of ['list.row_menu.book', 'list.row_menu.opportunity', 'list.row_menu.review', 'list.row_menu.delete']) assert.ok(page.includes(key), key);
    assert.match(page, /open=\{!!rowDelete\}/, 'delete goes through the confirm dialog');
    assert.match(page, /calendars\?book_for=/);
  });
  it('the name link keeps the list for prev / next (one state prop, not two)', () => {
    assert.doesNotMatch(page, /state=\{\{ contact: c, contactIds: listIds, listSpec: navSpec \}\}\s*state=/);
  });
});

describe('unsaved changes', () => {
  const builtIn = { name: 'All', status: 'all', sortField: 'created_date', sortDirection: 'desc', visibleColumns: ['name', 'email'], filters: null };
  it('a built-in list notices sort, column and filter changes', () => {
    assert.deepEqual(smartListChanges(builtIn, { sortField: 'created_date', sortDirection: 'desc', visibleColumns: ['name', 'email'], filters: {} }), []);
    assert.deepEqual(smartListChanges(builtIn, { sortField: 'city', sortDirection: 'asc', visibleColumns: ['name'], filters: { tag: 'vip' } }), ['sort', 'columns', 'filters']);
  });
  it('save as new keeps a built-in list\'s own status', () => {
    const patch = smartListUpdate({ ...builtIn, status: 'lead' }, { sortField: 'city', sortDirection: 'asc', visibleColumns: ['name'] });
    assert.equal({ ...builtIn, status: 'lead', ...patch }.status, 'lead');
    assert.equal(patch.sortField, 'city');
  });
  it('the bar offers save as new and discard on every list', () => {
    assert.match(page, /const unsavedChanges = smartListChanges\(listBaseline, onScreen\)/);
    assert.ok(page.includes('list.unsaved.discard'));
  });
});

describe('Add Contact DND', () => {
  it('all, some channels, or nothing', () => {
    assert.deepEqual(dndSettingsFromForm({ all: true, sms: true }), { all: true });
    assert.deepEqual(dndSettingsFromForm({ sms: true, gmb: true, email: false }), { sms: true, gmb: true });
    assert.equal(dndSettingsFromForm({}), null);
    assert.equal(dndSettingsFromForm(null), null);
    assert.ok(ADD_DND_CHANNELS.includes('inbound'));
  });
});

describe('smart list tab menu', () => {
  it('mark as default: per person and sub-account, only a list that still exists', () => {
    assert.notEqual(defaultListStorageKey('u1', 'S1'), defaultListStorageKey('u2', 'S1'));
    assert.equal(pickDefaultList('Leads', ['All', 'Leads'], []), 'Leads');
    assert.equal(pickDefaultList('VIP', ['All'], [{ name: 'VIP' }]), 'VIP');
    assert.equal(pickDefaultList('Gone', ['All'], [{ name: 'VIP' }]), null);
    assert.equal(pickDefaultList(null, ['All'], []), null);
  });
  it('export this list exports the whole list, not the ticked rows', () => {
    assert.match(page, /exportOnServer\(\{ wholeList: true \}\)/);
    assert.match(page, /const selected = wholeList \? \[\] : selectedRef\.current;/);
  });
  it('bulk company: replace or remove', () => {
    assert.match(page, /field: "company_remove"/);
  });
});

describe('columns', () => {
  it('drag to reorder; name stays first', async () => {
    const { moveColumn, listColumnsKey } = await import('../src/lib/contactListModel.js');
    assert.deepEqual(moveColumn(['name', 'email', 'phone', 'tags'], 'tags', 'email'), ['name', 'tags', 'email', 'phone']);
    assert.deepEqual(moveColumn(['name', 'email', 'phone'], 'email', 'phone'), ['name', 'phone', 'email']);
    assert.deepEqual(moveColumn(['name', 'email'], 'email', 'name'), ['name', 'email']);
    assert.deepEqual(moveColumn(['name', 'email'], 'name', 'email'), ['name', 'email']);
    assert.deepEqual(moveColumn(['name'], 'gone', 'name'), ['name']);
    // each built-in list has its own remembered columns; "All" keeps the old key; saved lists keep them on the list
    assert.equal(listColumnsKey('k', 'All', ['All', 'Leads']), 'k');
    assert.equal(listColumnsKey('k', 'Leads', ['All', 'Leads']), 'k.Leads');
    assert.equal(listColumnsKey('k', 'VIP', ['All', 'Leads']), null);
  });
  it('a reorder counts as an unsaved change on a saved list', () => {
    assert.deepEqual(smartListChanges({ visibleColumns: ['name', 'email', 'phone'] }, { visibleColumns: ['name', 'phone', 'email'] }), ['columns']);
  });
});

describe('import history', () => {
  it('rows from import jobs: file, object, counts, who, errors', async () => {
    const { importHistoryRow, filterImportRows, IMPORT_TYPE_LIST } = await import('../src/lib/importHistoryModel.js');
    assert.deepEqual(IMPORT_TYPE_LIST, ['contacts_import', 'companies_import', 'opportunities_import', 'hubspot_import']);
    const job = { id: 'j1', schema_version: 2, type: 'contacts_import', status: 'completed_with_errors', total: 10, file_name: 'leads.csv',
      stats: { created: 6, updated: 2, failed: 2 }, errors: [{ row: 3, reason: 'Bad email' }], created_by: { name: 'Priya' }, created_at: '2026-12-10T10:00:00Z', completed_at: '2026-12-10T10:01:00Z' };
    const r = importHistoryRow(job);
    assert.deepEqual([r.file, r.object, r.rows, r.created, r.updated, r.failed, r.by, r.hasErrors], ['leads.csv', 'contacts', 10, 6, 2, 2, 'Priya', true]);
    const co = importHistoryRow({ ...job, id: 'j2', type: 'companies_import', status: 'completed', stats: {}, errors: [] });
    assert.equal(co.object, 'companies');
    // "Undo import": a finished contact import that created contacts, once
    const undo = (o) => importHistoryRow({ ...job, id: 'job_1', runner: 'server', ...o });
    assert.deepEqual([undo({}).canUndo, undo({}).undone], [true, false]);
    assert.equal(undo({ status: 'in_progress' }).canUndo, false);
    assert.deepEqual([undo({ params: { reverted_by_job: 'job_2' } }).canUndo, undo({ params: { reverted_by_job: 'job_2' } }).undone], [false, true]);
    assert.equal(co.canUndo, false);
    assert.deepEqual(filterImportRows([r, co], { object: 'companies' }).map((x) => x.id), ['j2']);
    assert.deepEqual(filterImportRows([r, co], { status: 'with_errors' }).map((x) => x.id), ['j1']);
    assert.deepEqual(filterImportRows([r, co], { status: 'completed' }).map((x) => x.id), ['j2']);
  });
});

describe('Settings > Contacts: Add Contact form', () => {
  it('layout keeps saved order, appends new fields, first name always shown and required', async () => {
    const M = await import('../src/lib/addContactFormModel.js');
    const cfs = [{ id: 'cf1' }, { id: 'cf2' }];
    const saved = [{ key: 'custom.cf2', visible: true, required: true }, { key: 'email', visible: false }, { key: 'first_name', visible: false, required: false }, { key: 'gone', visible: true }];
    const layout = M.addFormLayout(saved, cfs);
    assert.deepEqual(layout.slice(0, 3).map((e) => e.key), ['custom.cf2', 'email', 'first_name']);
    assert.equal(layout.find((e) => e.key === 'first_name').visible, true);
    assert.equal(layout.find((e) => e.key === 'first_name').required, true);
    assert.ok(layout.some((e) => e.key === 'custom.cf1'), 'a new custom field shows');
    assert.ok(!layout.some((e) => e.key === 'gone'));
    const rules = M.addFormRules(layout);
    assert.equal(rules.shown('email'), false);
    assert.equal(rules.required('custom.cf2'), true);
    assert.ok(rules.order('custom.cf2') < rules.order('phone'));
    // a hidden field is never required
    assert.equal(M.addFormToSave([{ key: 'phone', visible: false, required: true }])[0].required, false);
  });
  it('required fields left empty are reported', async () => {
    const M = await import('../src/lib/addContactFormModel.js');
    const layout = M.addFormLayout([{ key: 'phone', required: true }, { key: 'tags', required: true }, { key: 'dnd', required: true }, { key: 'custom.cf1', required: true }, { key: 'company', visible: false, required: true }], [{ id: 'cf1' }]);
    assert.deepEqual(Object.keys(M.missingRequired(layout, { form: { first_name: 'A', phone: ' ', tags: [] }, custom: {}, dnd: {} })).sort(), ['custom.cf1', 'dnd', 'phone', 'tags']);
    assert.deepEqual(M.missingRequired(layout, { form: { phone: '+15550001111', tags: ['x'] }, custom: { cf1: 'v' }, dnd: { sms: true } }), {});
    assert.deepEqual(M.moveAddField([{ key: 'a' }, { key: 'b' }, { key: 'c' }], 'c', 'a').map((e) => e.key), ['c', 'a', 'b']);
  });
  it('the drawer follows the layout', () => {
    assert.match(page, /addFormLayout\(subAccountData\?\.contact_settings\?\.add_form, contactCustomFields\)/);
    assert.match(page, /missingRequired\(addLayout,/);
  });
});
