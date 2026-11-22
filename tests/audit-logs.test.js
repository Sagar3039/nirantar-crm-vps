/**
 * Audit Logs screen model (src/lib/auditLogModel.js) and the browser write stamp (src/lib/auditStamp.js):
 * filter model (defaults, time zone day bounds, module -> action list), time formatting ("Nov 21, 2026 at 8:48 PM IST"),
 * before / after formatting, actor display, record links, export rows.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from '../src/lib/auditLogModel.js';
import { actorStampFor, stripActorStamp, withActorStamp, STAMPED_COLLECTIONS } from '../src/lib/auditStamp.js';
import { stripServerContactFields } from '../src/lib/lastActivity.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'functions/src/audit/catalog.json'), 'utf8'));
const IST = 'Asia/Kolkata';
const NOW = new Date(Date.UTC(2026, 10, 22, 6, 0)); // Nov 22, 2026 11:30 AM IST

test('times: "Nov 21, 2026" + "at 8:48 PM IST" in the account zone; other zones get their own abbreviation', () => {
  const t = M.formatAuditTime('2026-11-21T15:18:00.000Z', IST);
  assert.deepEqual(t, { date: 'Nov 21, 2026', time: 'at 8:48 PM IST', full: 'Nov 21, 2026 at 8:48 PM IST' });
  assert.equal(M.formatAuditTime('2026-11-21T15:18:00.000Z', 'America/New_York').full, 'Nov 21, 2026 at 10:18 AM EST');
  assert.equal(M.formatAuditTime('2026-11-21T02:48:00.000Z', IST).time, 'at 8:18 AM IST');
  assert.deepEqual(M.formatAuditTime('not a date', IST), { date: '', time: '', full: '' });
  assert.equal(M.zoneAbbr('Asia/Calcutta'), 'IST');
});

test('filters: last 60 days by default in the zone, ?audit_search=<id> becomes the document id', () => {
  assert.deepEqual(M.defaultDateRange(IST, NOW), { from: '2026-09-23', to: '2026-11-22' });
  // just after midnight IST it is already the next day there (still the previous day in UTC)
  assert.equal(M.defaultDateRange(IST, new Date(Date.UTC(2026, 10, 21, 19, 0))).to, '2026-11-22');
  const f = M.initialFilters('?tab=audit-logs&audit_search=bulk123', IST, NOW);
  assert.deepEqual(f, { documentId: 'bulk123', actors: [], module: 'all', action: 'all', from: '2026-09-23', to: '2026-11-22', subAccountId: '' });
  assert.equal(M.hasActiveFilters(f, IST, NOW), true);
  assert.equal(M.hasActiveFilters(M.emptyFilters(IST, NOW), IST, NOW), false);
});

test('filters -> callable: "all" dropped, days -> UTC bounds of the zone day, reversed range refused', () => {
  const req = M.buildListFilters({ documentId: ' c1 ', actors: ['user:u1'], module: 'contacts', action: 'contact.tag_added', from: '2026-11-01', to: '2026-11-21', subAccountId: '' }, IST);
  assert.deepEqual(req, {
    documentId: 'c1', actors: ['user:u1'], module: 'contacts', action: 'contact.tag_added',
    from: '2026-10-31T18:30:00.000Z', to: '2026-11-21T18:29:59.999Z',
  });
  assert.deepEqual(M.buildListFilters({ module: 'all', action: 'all', actors: [], from: '', to: '' }, IST), {});
  // New York in summer (EDT, -4) and winter (EST, -5)
  assert.equal(M.buildListFilters({ from: '2026-07-01' }, 'America/New_York').from, '2026-07-01T04:00:00.000Z');
  assert.equal(M.buildListFilters({ from: '2026-12-01' }, 'America/New_York').from, '2026-12-01T05:00:00.000Z');
  assert.throws(() => M.buildListFilters({ from: '2026-11-21', to: '2026-11-01' }, IST), /after the end/);
  assert.equal(M.buildListFilters({ subAccountId: 'S1' }, IST).subAccountId, 'S1');
});

test('module and action lists: "Module - All" / "Action - All"; the action list follows the module', () => {
  const mods = M.moduleOptions(catalog);
  assert.deepEqual(mods[0], { value: 'all', label: 'Module - All' });
  assert.ok(mods.some((m) => m.value === 'contacts' && m.label === 'Contacts'));
  const contactActions = M.actionOptions(catalog, 'contacts');
  assert.equal(contactActions[0].label, 'Action - All');
  assert.ok(contactActions.some((a) => a.value === 'contact.tag_added' && a.label === 'Tag Added'));
  assert.ok(contactActions.slice(1).every((a) => catalog.actions[a.value].module === 'contacts'));
  // a label used by two modules says which one when every action is listed
  const all = M.actionOptions(catalog, 'all');
  assert.ok(all.some((a) => a.label === 'Owner Changed (Contacts)') && all.some((a) => a.label === 'Owner Changed (Opportunities)'));
  // switching module drops an action of another module, keeps one of its own
  const f = { module: 'all', action: 'contact.tag_added' };
  assert.equal(M.withModule(f, 'contacts', catalog).action, 'contact.tag_added');
  assert.equal(M.withModule(f, 'workflows', catalog).action, 'all');
  assert.equal(M.withModule(f, 'all', catalog).action, 'contact.tag_added');
});

test('Done By: name + type ("Web User", "Workflow"), initials, impersonation noted', () => {
  assert.deepEqual(M.actorView({ type: 'user', name: 'Tuhin Das', label: 'Web User' }), { name: 'Tuhin Das', subtitle: 'Web User', initials: 'TD', kind: 'user', email: null });
  assert.equal(M.actorView({ type: 'workflow', name: 'New lead nurture', label: 'Workflow' }).initials, 'WF');
  assert.equal(M.actorView(null).name, 'System');
  assert.match(M.actorView({ type: 'platform_admin', name: 'P', label: 'Platform Admin', impersonated: true }).subtitle, /viewing as this agency/);
  const opts = [{ key: 'user:u1', name: 'Tuhin Das' }, { key: 'workflow:w1', name: 'Flow' }];
  assert.equal(M.actorsSummary([], opts), 'Select users');
  assert.equal(M.actorsSummary(['user:u1'], opts), 'Tuhin Das');
  assert.equal(M.actorsSummary(['user:u1', 'workflow:w1'], opts), '2 selected');
});

test('before / after: empty as "—", lists with added / removed items, dates in the zone, Yes / No', () => {
  const rows = M.diffRows([
    { field: 'tags', label: 'Tags', before: ['lead'], after: ['lead', 'VIP'] },
    { field: 'email', label: 'Email', before: null, after: 'a@x.com' },
    { field: 'dnd_settings.all', label: 'DND (all channels)', before: true, after: false },
    { field: 'start_time', label: 'Start', before: '2026-11-21T15:18:00.000Z', after: '2026-11-22T15:18:00.000Z' },
    { field: 'phone', before: '+91 1', after: '' },
  ], IST);
  assert.deepEqual(rows[0], { field: 'tags', label: 'Tags', before: 'lead', after: 'lead, VIP', kind: 'changed', added: ['VIP'], removed: [] });
  assert.deepEqual([rows[1].before, rows[1].after, rows[1].kind], ['—', 'a@x.com', 'added']);
  assert.deepEqual([rows[2].before, rows[2].after], ['Yes', 'No']);
  assert.equal(rows[3].before, 'Nov 21, 2026 at 8:48 PM IST');
  assert.deepEqual([rows[4].label, rows[4].kind], ['phone', 'removed']);
  assert.equal(M.formatValue({ a: 1 }), '{"a":1}');
  assert.deepEqual(M.diffRows(undefined), []);
});

test('links: the record, its contact / workflow / bulk action / user', () => {
  const e = { sub_account_id: 'S1', module: 'contacts', action: 'contact.tag_added', document_id: 'c1', links: { bulk_action_id: 'b1' }, actor: { type: 'user', id: 'u1' } };
  assert.equal(M.recordLink(e), '/account/S1/contacts/c1');
  assert.deepEqual(M.entryLinks(e).map((l) => l.label), ['Open record', 'Open bulk action', 'Open user']);
  assert.equal(M.recordLink({ ...e, action: 'contact.deleted' }), '/account/S1/contacts');
  assert.equal(M.recordLink({ sub_account_id: 'S1', module: 'workflows', action: 'workflow.contact_enrolled', document_id: 'c1', links: { workflow_id: 'w1' } }), '/account/S1/automation/w1');
  assert.equal(M.recordLink({ sub_account_id: 'S1', module: 'bulk_actions', document_id: 'b9', metadata: { type: 'opportunities_update' } }), '/account/S1/opportunities?tab=bulk-actions&bulkAction=b9');
  assert.equal(M.recordLink({ sub_account_id: 'S1', module: 'custom_fields', document_id: 'f1' }), '/account/S1/settings-account?tab=custom-fields');
  assert.equal(M.recordLink({ module: 'contacts', document_id: 'c1' }), null, 'agency-level entries have no sub-account page');
});

test('exports tab: status words and sizes', () => {
  assert.deepEqual(M.exportStatus({ status: 'ready' }), { label: 'Ready', tone: 'green' });
  assert.deepEqual(M.exportStatus({ status: 'running' }), { label: 'Building', tone: 'blue' });
  assert.equal(M.exportStatus({ status: 'failed' }).tone, 'red');
  assert.equal(M.formatBytes(512), '512 B');
  assert.equal(M.formatBytes(2048), '2.0 KB');
  assert.equal(M.formatBytes(3 * 1024 * 1024), '3.0 MB');
});

test('browser stamp: names the caller from web / mobile; copies never carry an old stamp', () => {
  const s = actorStampFor('u1', { now: new Date(Date.UTC(2026, 10, 21)) });
  assert.deepEqual(s, { updated_by: 'u1', updated_by_source: 'web', updated_by_at: '2026-11-21T00:00:00.000Z', updated_by_ref: null, updated_by_name: null });
  assert.equal(actorStampFor('u1', { mobile: true }).updated_by_source, 'mobile');
  assert.deepEqual(actorStampFor(null), {});
  const old = { first_name: 'A', updated_by: 'other', updated_by_source: 'bulk_action', updated_by_at: 'x', updated_by_ref: 'b1', updated_by_name: 'Bo' };
  assert.deepEqual(stripActorStamp(old), { first_name: 'A' });
  const fresh = withActorStamp('Contact', old, 'u1');
  assert.deepEqual([fresh.updated_by, fresh.updated_by_source, fresh.updated_by_ref, fresh.first_name], ['u1', 'web', null, 'A']);
  assert.deepEqual(withActorStamp('Activity', { a: 1 }, 'u1'), { a: 1 }, 'only audited collections');
  assert.ok(STAMPED_COLLECTIONS.has('Deal') && STAMPED_COLLECTIONS.has('Appointment'));
  // every browser contact write goes through stripServerContactFields: it drops a stale stamp too
  assert.deepEqual(stripServerContactFields({ ...old, last_activity_at: 'z' }), { first_name: 'A' });
});

test('catalog: every module the server writes has a label; every action a known module', () => {
  const ids = new Set(catalog.modules.map((m) => m.id));
  for (const [code, a] of Object.entries(catalog.actions)) assert.ok(ids.has(a.module), code);
  assert.equal(M.moduleLabel(catalog, 'contacts'), 'Contacts');
  assert.equal(M.actionKind(catalog, 'contact.deleted'), 'delete');
  assert.equal(M.actionKind(catalog, 'something.created'), 'create');
});
