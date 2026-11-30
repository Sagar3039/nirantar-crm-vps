/**
 * The account-scoped Firestore paths routed to the VPS for a sub-account on PostgreSQL (src/lib/vpsRecordsModel.js,
 * src/lib/vpsRecords.js, src/lib/accountDocs.js, src/lib/workflowsStore.js): which reads / writes the VPS answers, the
 * request each one becomes, Firestore-style patches, the workflow status operations, and the server's collection list.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  RECORD_COLLECTIONS, LIST_ROUTES, BROWSER_ACTIVITY_TYPES, listRequest, matchesFilters, cleanFilters, toVpsPatch, eventConcerns, accountIdFromPath,
  vpsReadable, vpsWritable, activityQuery,
} from '../src/lib/vpsRecordsModel.js';
import { splitWorkflowPatch, CONTENT_FIELDS } from '../src/lib/workflowsApiModel.js';
import { accountBackend, effectiveEnv } from '../src/lib/backendFlagsModel.js';

const serverRoutes = readFileSync(new URL('../server/src/records/routes.js', import.meta.url), 'utf8');
const serverActivities = readFileSync(new URL('../server/src/records/activities.js', import.meta.url), 'utf8');

describe('collections served by the VPS', () => {
  it('the browser and the server name the same record collections', () => {
    const block = serverRoutes.slice(serverRoutes.indexOf('export const COLLECTIONS'), serverRoutes.indexOf('export const RECORD_COLLECTIONS'));
    const names = [...block.matchAll(/^\s{2}([A-Z][A-Za-z]+):/gm)].map((m) => m[1]);
    assert.deepEqual([...names].sort(), [...RECORD_COLLECTIONS].sort());
  });
  it('browser-written activity types match the server', () => {
    const m = serverActivities.match(/BROWSER_TYPES = new Set\(\[([^\]]+)\]\)/);
    assert.deepEqual(m[1].split(',').map((s) => s.trim().replace(/"/g, '')).sort(), [...BROWSER_ACTIVITY_TYPES].sort());
  });
  it('reads and writes', () => {
    for (const c of RECORD_COLLECTIONS) { assert.ok(vpsReadable(c)); assert.ok(vpsWritable(c)); }
    assert.ok(vpsReadable('Automation') && !vpsWritable('Automation'));
    assert.ok(vpsWritable('Activity'));
    assert.ok(!vpsReadable('Users') && !vpsReadable('SubAccount') && !vpsReadable('Agency'));
  });
});

describe('list requests', () => {
  it('records: the tenant is never sent, scalar filters become a where JSON', () => {
    const r = listRequest('S1', 'SmartList', { sub_account_id: 'S1', owner: 'u1', pinned: true, tags: ['a'] });
    assert.equal(r.path, '/v1/accounts/S1/records/SmartList');
    assert.deepEqual(JSON.parse(r.query.where), { owner: 'u1', pinned: true });
    assert.equal(r.key, 'records');
    assert.deepEqual(listRequest('S1', 'Snippet', {}).query, {});
  });
  it('module lists', () => {
    assert.deepEqual(listRequest('S1', 'Automation', { sub_account_id: 'S1' }), { path: '/v1/accounts/S1/workflows', query: {}, key: 'workflows' });
    assert.equal(listRequest('S1', 'AutomationRun', { contact_id: 'c1' }).query.contact_id, 'c1');
    assert.equal(listRequest('S1', 'AutomationVersion', {}), null);
    assert.equal(listRequest('S1', 'AutomationVersion', { automation_id: 'w1' }).path, '/v1/accounts/S1/workflows/w1/versions');
    assert.equal(listRequest('S1', 'Appointment', { contact_id: 'c 1' }).path, '/v1/accounts/S1/contacts/c%201/appointments');
    assert.equal(listRequest('S1', 'Users', {}), null);
    for (const [coll, r] of Object.entries(LIST_ROUTES)) assert.ok(typeof r.key === 'string' && r.key, coll);
  });
  it('activities: only the browser-written types', () => {
    assert.equal(activityQuery('S1', {}), null);
    assert.equal(activityQuery('S1', { type: 'sms' }), null);
    const r = listRequest('S1', 'Activity', { type: 'task', contact_id: 'c1', deal_id: 'd1', sub_account_id: 'S1' });
    assert.equal(r.path, '/v1/accounts/S1/activities');
    assert.deepEqual(r.query, { type: 'task', contact_id: 'c1', where: JSON.stringify({ deal_id: 'd1' }) });
  });
  it('browser-side filters have Firestore == semantics', () => {
    assert.ok(matchesFilters({ a: 1, b: 'x' }, { a: 1, sub_account_id: 'other' }));
    assert.ok(!matchesFilters({ a: 1 }, { a: '1' }));
    assert.ok(!matchesFilters({}, { a: 'x' }));
    assert.ok(matchesFilters({}, { a: null }));
    assert.deepEqual(cleanFilters({ sub_account_id: 'S', a: undefined, b: 0 }), { b: 0 });
  });
});

describe('Firestore-style patches', () => {
  const kind = (v) => (v === 'DEL' ? 'deleteField' : v === 'NOW' ? 'serverTimestamp' : v === 'INC' ? 'increment' : null);
  it('deleteField -> remove, serverTimestamp -> now, tenant / id dropped', () => {
    const r = toVpsPatch({ a: 1, b: 'DEL', c: 'NOW', id: 'x', sub_account_id: 'S2', d: undefined }, { kind, now: () => 'T' });
    assert.deepEqual(r, { patch: { a: 1, c: 'T' }, remove: ['b'] });
  });
  it('other sentinels are refused (no silent wrong value)', () => {
    assert.throws(() => toVpsPatch({ n: 'INC' }, { kind }), /not supported/);
  });
  it('dotted paths merge into a copy of the stored value', () => {
    const current = { settings: { a: 1, b: { c: 2 } } };
    const r = toVpsPatch({ 'settings.b.c': 3, 'settings.a': 'DEL' }, { kind, current });
    assert.deepEqual(r.patch, { settings: { b: { c: 3 } } });
    assert.deepEqual(current, { settings: { a: 1, b: { c: 2 } } });
  });
});

describe('live updates and routing helpers', () => {
  it('record events are matched by collection', () => {
    assert.ok(eventConcerns({ type: 'change', entity_type: 'record', entity_id: 'SmartList:abc' }, 'SmartList'));
    assert.ok(!eventConcerns({ type: 'change', entity_type: 'record', entity_id: 'Snippet:abc' }, 'SmartList'));
    assert.ok(eventConcerns({ type: 'resync' }, 'Snippet'));
    assert.ok(eventConcerns({ type: 'change', entity_type: 'activity' }, 'Activity'));
  });
  it('the page sub-account comes from /account/:id', () => {
    assert.equal(accountIdFromPath('/account/nRfdfjqM3WvMGV0DmONY/automation'), 'nRfdfjqM3WvMGV0DmONY');
    assert.equal(accountIdFromPath('/agency/x'), null);
  });
  it('the one switch decides per sub-account (live list from backend_config)', () => {
    const env = effectiveEnv({ VITE_CRM_API_URL: 'https://api.test' }, { pgAccounts: ['QbJGv6Nt5zXrHbSt4phT'], frozenAccounts: [], platformBilling: false });
    assert.equal(accountBackend('QbJGv6Nt5zXrHbSt4phT', env), 'postgres');
    assert.equal(accountBackend('other', env), 'firestore');
  });
});

describe('workflow patches -> VPS operations (src/lib/workflowsStore.js)', () => {
  const DEL = { del: true };
  const isDelete = (v) => v === DEL;
  it('soft delete', () => {
    assert.deepEqual(splitWorkflowPatch({ deleted_at: '2026-11-30T00:00:00Z', status: 'draft', updated_at: 'x' }).remove, true);
  });
  it('restore: status dropped, the rest patched', () => {
    const r = splitWorkflowPatch({ deleted_at: null, status: 'draft', folder_id: 'f1', updated_at: 'x' }, { wasActive: false });
    assert.equal(r.restore, true);
    assert.equal(r.unpublish, false);
    assert.deepEqual(r.rest, { folder_id: 'f1' });
    assert.equal(splitWorkflowPatch({ deleted_at: DEL }, { isDelete }).restore, true);
  });
  it('publish: content fields go with the publish, legacy clean-up fields are patched first', () => {
    const r = splitWorkflowPatch({ status: 'active', published_at: 'x', triggers: [1], steps: [2], settings: {}, trigger: null, actions: [] });
    assert.equal(r.publish, true);
    assert.deepEqual(Object.keys(r.content).sort(), ['settings', 'steps', 'triggers']);
    assert.deepEqual(r.rest, { trigger: null, actions: [] });
    assert.ok(CONTENT_FIELDS.includes('notes'));
  });
  it('unpublish only for a published workflow; a draft just stays a draft', () => {
    assert.equal(splitWorkflowPatch({ status: 'draft' }, { wasActive: true }).unpublish, true);
    const d = splitWorkflowPatch({ status: 'draft' }, { wasActive: false });
    assert.equal(d.unpublish, false);
    assert.deepEqual(d.rest, { status: 'draft' });
  });
  it('autosave / move / rename: one PATCH', () => {
    const r = splitWorkflowPatch({ name: 'A', folder_id: null, updated_at: 'x', updated_by: 'u' });
    assert.deepEqual(r, { remove: false, restore: false, publish: false, unpublish: false, content: null, rest: { name: 'A', folder_id: null } });
  });
});

describe('public links on the VPS (app and API on one host)', async () => {
  const { absoluteApiBase, platformOnVps } = await import('../src/lib/backendFlagsModel.js');
  it('a relative API base becomes absolute for links people copy', () => {
    assert.equal(absoluteApiBase({ VITE_CRM_API_URL: '/api' }, 'https://crm.inasuitcase.com'), 'https://crm.inasuitcase.com/api');
    assert.equal(absoluteApiBase({ VITE_CRM_API_URL: 'https://x.test/api/' }, 'https://y.test'), 'https://x.test/api');
    assert.equal(absoluteApiBase({}, 'https://y.test'), '');
  });
  it('platform pages follow the VPS once any sub-account runs there', () => {
    const env = effectiveEnv({ VITE_CRM_API_URL: '/api' }, { pgAccounts: ['S1'], frozenAccounts: [], platformBilling: false });
    assert.equal(platformOnVps(env), true);
    assert.equal(platformOnVps(effectiveEnv({ VITE_CRM_API_URL: '/api' }, { pgAccounts: [], frozenAccounts: [], platformBilling: false })), false);
  });
});
