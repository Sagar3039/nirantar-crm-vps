/**
 * Agency-wide pages across both backends (src/lib/agencyScopeModel.js + the wiring in tenantScope.js, scopedContacts.js,
 * agencyVps.js, bulkActions.js, pages/Dashboard.jsx, contacts/ContactsTab.jsx, contacts/tasks/GHLTasksView.jsx): the
 * Firestore half never covers sub-accounts on the VPS, their half comes from the VPS API, and the two are merged.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitAccounts, newestFirst, mergeNewest, combineLoads, withoutAccounts, dashboardTotals, addPeriods } from '../src/lib/agencyScopeModel.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const onVps = (id) => ['V1', 'V2'].includes(id);

describe('agencyScopeModel', () => {
  test('splitAccounts: each sub-account on its own backend, order kept, duplicates dropped', () => {
    assert.deepEqual(splitAccounts(['F1', 'V1', 'F2', 'V1', null, 'V2'], onVps), { firestore: ['F1', 'F2'], vps: ['V1', 'V2'] });
    assert.deepEqual(splitAccounts([], onVps), { firestore: [], vps: [] });
  });

  test('mergeNewest: newest first across sources, Firestore timestamps understood, one copy per sub-account + id', () => {
    const fs1 = [{ id: 'a', sub_account_id: 'F1', created_date: '2026-11-03T00:00:00.000Z' }, { id: 'b', sub_account_id: 'F1', created_date: { seconds: Date.UTC(2026, 10, 5) / 1000 } }];
    const vps = [{ id: 'c', sub_account_id: 'V1', created_at: '2026-11-04T00:00:00.000Z' }, { id: 'a', sub_account_id: 'V1', created_date: '2026-11-01T00:00:00.000Z' }, { id: 'c', sub_account_id: 'V1', created_at: '2026-11-04T00:00:00.000Z' }];
    assert.deepEqual(mergeNewest([fs1, vps]).map((d) => `${d.sub_account_id}/${d.id}`), ['F1/b', 'V1/c', 'F1/a', 'V1/a']);
    assert.deepEqual(mergeNewest([fs1, vps], 2).map((d) => d.id), ['b', 'c']);
    assert.ok(newestFirst({ created_date: '2026-01-02' }, { created_date: '' }) < 0, 'undated last');
  });

  test('combineLoads: complete only when every part is and they fit; else the newest preview, totals added up', () => {
    const c = (id, day) => ({ id, sub_account_id: id[0], created_date: `2026-11-${String(day).padStart(2, '0')}` });
    const small = combineLoads([{ contacts: [c('F1', 1)], total: 1, complete: true }, { contacts: [c('V1', 2)], total: 1, complete: true }], { max: 5, preview: 1 });
    assert.deepEqual(small, { contacts: [c('V1', 2), c('F1', 1)], total: 2, complete: true });
    // together over max: cut to the newest preview, not complete
    const over = combineLoads([{ contacts: [c('F1', 1), c('F2', 3)], total: 2, complete: true }, { contacts: [c('V1', 2)], total: 1, complete: true }], { max: 2, preview: 2 });
    assert.deepEqual(over, { contacts: [c('F2', 3), c('V1', 2)], total: 3, complete: false });
    // a large VPS sub-account (FranNest): its newest preview only; the total is its count, never a full load
    const large = combineLoads([{ contacts: [c('F1', 1)], total: 1, complete: true }, { contacts: [c('V1', 9)], total: 79000, complete: false }], { max: 2000, preview: 300 });
    assert.equal(large.total, 79001);
    assert.equal(large.complete, false);
    // a part that could not be counted: total unknown
    assert.equal(combineLoads([{ tasks: [], total: null, complete: false }, { tasks: [], total: 3, complete: true }], { key: 'tasks', max: 10, preview: 10 }).total, null);
  });

  test('withoutAccounts drops the stale Firestore copies of VPS sub-accounts (documents without a sub-account stay)', () => {
    assert.deepEqual(withoutAccounts([{ id: 1, sub_account_id: 'V1' }, { id: 2, sub_account_id: 'F1' }, { id: 3 }], onVps).map((d) => d.id), [2, 3]);
  });

  test('dashboardTotals: Firestore aggregation + VPS agency totals', () => {
    const fs = { contactCount: 10, deals: { dealCount: 4, dealValue: 400, wonCount: 1, wonValue: 100, lostCount: 1, lostValue: 50, abandonedCount: 0, abandonedValue: 0 } };
    const vps = { contacts: { total: 79000 }, deals: { won: { count: 2, value: 30 }, open: { count: 3, value: 60 }, abandoned: { count: 1, value: 5 } } };
    assert.deepEqual(dashboardTotals(fs, vps), { contactCount: 79010, deals: { dealCount: 10, dealValue: 495, wonCount: 3, wonValue: 130, lostCount: 1, lostValue: 50, abandonedCount: 1, abandonedValue: 5 } });
    assert.deepEqual(dashboardTotals({ contactCount: 3, deals: null }, vps), { contactCount: 79003, deals: null }, 'deal totals not wanted');
    assert.deepEqual(dashboardTotals(fs, null), fs);
    assert.equal(dashboardTotals(null, vps).deals.dealCount, 6);
  });

  test('addPeriods', () => {
    assert.deepEqual(addPeriods({ current: 1, previous: 2 }, { current: 3, previous: 4 }), { current: 4, previous: 6 });
    assert.equal(addPeriods(null, { current: 1, previous: 1 }), null);
  });
});

describe('agency pages are wired to both backends', () => {
  test('tenantScope: Firestore queries leave VPS sub-accounts out; listScoped adds their VPS documents', () => {
    const src = read('src/lib/tenantScope.js');
    assert.match(src, /export async function scopeAccounts/);
    assert.match(src, /const \{ firestore \} = await scopeAccounts\(accountId\)/, 'scopeConditions uses the Firestore half only');
    assert.match(src, /splitAccounts\(await subAccountIdsInScope\(user\), accountOnVps\)/);
    assert.match(src, /vpsAgencyList\(coll, vps/);
    assert.match(src, /withoutAccounts\(all, accountOnVps\)/);
  });

  test('agencyVps: deals, contacts (bounded), activities (bounded), companies and record / list collections', () => {
    const src = read('src/lib/agencyVps.js');
    for (const s of ['pgFetchDeals(id)', 'loadAccountContacts(id, { max: HUGE_READ_MAX', 'latestActivities(id, { max: HUGE_READ_MAX', 'pgListCompanies(id', 'vpsList(id, coll, {})', '/v1/agencies/']) assert.ok(src.includes(s), s);
  });

  test('scopedContacts merges the VPS half (contacts, tasks, search, newest contacts / activities)', () => {
    const src = read('src/lib/scopedContacts.js');
    for (const s of ['loadAccountContacts(id, { max, preview })', 'loadTasks(id, { max })', 'searchContacts(id, t, { max })', 'contactsPage(accountId', 'latestActivities(id, { max })', 'export async function newestScopedContacts', 'export async function newestScopedActivities']) assert.ok(src.includes(s), s);
  });

  test('pages: Dashboard, Contacts, Tasks and the running bulk-actions indicator', () => {
    const dash = read('src/pages/Dashboard.jsx');
    assert.match(dash, /loadVpsAgencyDashboard\(viewedAgency, vpsIds\)/);
    assert.match(dash, /dashboardTotals\(fs, vpsDash\?\.totals/);
    assert.match(dash, /newestScopedActivities\(100\)/);
    assert.doesNotMatch(dash, /newestScoped\("Activity"/);
    const contacts = read('src/components/contacts/ContactsTab.jsx');
    assert.match(contacts, /newestScopedContacts\(LIST_MAX/);
    // Last Activity is the server field only (messages and calls): the agency list no longer reads activity rows.
    assert.doesNotMatch(contacts, /newestScopedActivities\(/);
    assert.doesNotMatch(contacts, /newestScoped\("Contact"/);
    const tasks = read('src/components/contacts/tasks/GHLTasksView.jsx');
    assert.match(tasks, /taskUpdate\(coll, task\.id, payload, \{ accountId: task\.sub_account_id \|\| accountId \}\)/);
    assert.match(tasks, /taskDelete\(coll, id, \{ accountId: t\?\.sub_account_id \|\| accountId \}\)/);
    assert.doesNotMatch(tasks, /sub_account_id: accountId \|\| null,/, 'an agency-page edit keeps the task in its sub-account');
    const bulk = read('src/lib/bulkActions.js');
    assert.match(bulk, /\/v1\/me\/running-bulk-actions/);
    // bulk actions are VPS only (Firebase is sign-in only): no Firestore BulkAction reads at all
    assert.doesNotMatch(bulk, /firebase\/firestore|onSnapshot|httpsCallable/);
    const crud = read('src/lib/firestoreCrud.js');
    assert.match(crud, /export const _updateDoc = async \(coll, id, data, \{ accountId = null \} = \{\}\)/);
    assert.match(crud, /export const _deleteDoc = async \(coll, id, \{ accountId = null \} = \{\}\)/);
  });
});
