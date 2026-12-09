/**
 * Bulk Actions (src/lib/bulkActionModel.js): one shape for new and old records, progress maths, the tray's choice,
 * filters, the problems CSV - and the counters of a contact import end to end (10 rows, 2 duplicates, 1 invalid).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as M from '../src/lib/bulkActionModel.js';
import { batchImportContacts, parseContactsCsvReport, parseContactsCsv } from '../src/utils/csvHelper.js';

const v2 = (extra = {}) => ({
  id: 'a1', schema_version: 2, sub_account_id: 's1', type: 'contacts_delete', module: 'contacts', title: 'Delete 10 contacts',
  runner: 'server', status: 'in_progress', total: 10, stats: { processed: 4, succeeded: 3, failed: 1, skipped: 0, deleted: 3 },
  errors: [{ contact_id: 'c9', label: 'Jo', reason: 'Could not be saved', outcome: 'failed' }], error_count: 1,
  created_by: { uid: 'u1', name: 'Olivia', email: 'o@x.com' }, created_by_uid: 'u1',
  created_at: '2026-11-22T10:00:00.000Z', started_at: '2026-11-22T10:00:01.000Z', updated_at: '2026-11-22T10:00:05.000Z',
  completed_at: null, cancellable: true, params: { op: 'delete' }, audit_ids: ['a1_started'], ...extra,
});

describe('normalizeAction: the shared schema', () => {
  it('reads a v2 record as is', () => {
    const v = M.normalizeAction(v2());
    assert.equal(v.legacy, false);
    assert.equal(v.type, 'contacts_delete');
    assert.equal(v.category, 'delete');
    assert.equal(v.typeLabel, 'Delete contacts');
    assert.equal(v.running, true);
    assert.equal(v.final, false);
    assert.equal(v.total, 10);
    assert.deepEqual(v.createdBy, { uid: 'u1', name: 'Olivia', email: 'o@x.com' });
    assert.equal(v.startedAt, Date.parse('2026-11-22T10:00:01.000Z'));
    assert.equal(v.errorCount, 1);
    assert.equal(v.cancellable, true);
  });
  it('maps an old contact import ("sent" was what worked) without inventing a split', () => {
    const v = M.normalizeAction({ id: 'x', sub_account_id: 's1', action_name: 'leads.csv', operation: 'Import', type: 'import', channel: 'import', status: 'completed', created_by: 'Sam', created_at: '2026-10-01T00:00:00Z', completed_at: '2026-10-01T00:00:30Z', file_name: 'leads.csv', stats: { total: 10, eligible: 10, sent: 7, delivered: 7, failed: 1, skipped: 2 } });
    assert.equal(v.legacy, true);
    assert.equal(v.type, 'contacts_import');
    assert.equal(v.title, 'leads.csv');
    assert.equal(v.total, 10);
    assert.deepEqual(v.stats, { processed: 10, succeeded: 7, failed: 1, skipped: 2 });
    assert.equal(v.createdBy.name, 'Sam');
    assert.equal(v.durationMs, 30000);
    assert.equal(M.summaryLine(v), '7 imported · 2 skipped · 1 failed');
  });
  it('maps old opportunity edits, imports, tags and messages', () => {
    const edit = M.normalizeAction({ id: 'e', channel: 'opportunity_bulk_edit', type: 'opportunity_bulk_edit', operation: 'delete', status: 'completed', count: 8, failed_count: 2, action_name: 'Deleted 8', user_email: 'a@x.com', user_uid: 'u2', created_at: '2026-10-01T00:00:00Z' });
    assert.equal(edit.type, 'opportunities_delete');
    assert.equal(edit.module, 'opportunities');
    assert.equal(edit.total, 10);
    assert.deepEqual(edit.stats, { processed: 10, succeeded: 8, failed: 2, skipped: 0 });
    assert.deepEqual(edit.createdBy, { uid: 'u2', name: 'a@x.com', email: 'a@x.com' });
    const imp = M.normalizeAction({ id: 'i', channel: 'opportunity_import', status: 'completed', created_count: 5, updated_count: 2, skipped_count: 1, failed_count: 1 });
    assert.equal(imp.type, 'opportunities_import');
    assert.deepEqual(imp.stats, { processed: 9, succeeded: 7, failed: 1, skipped: 1, created: 5, updated: 2 });
    const tag = M.normalizeAction({ id: 't', channel: 'tag', type: 'tag_add', status: 'completed', stats: { total: 4, sent: 4, failed: 0, skipped: 0 } });
    assert.equal(tag.type, 'contacts_add_tags');
    const sms = M.normalizeAction({ id: 's', channel: 'sms', type: 'send_sms', status: 'completed', created_by: 'o@x.com', created_by_uid: 'u1', stats: { total: 5, eligible: 4, sent: 4, delivered: 3, failed: 0, skipped: 1 } });
    assert.equal(sms.runner, 'messaging');
    assert.equal(sms.stats.processed, 5);
    assert.equal(sms.stats.succeeded, 4);
    assert.deepEqual(sms.createdBy, { uid: 'u1', name: 'o@x.com', email: 'o@x.com' });
    assert.equal(sms.cancellable, true);
    const browserLegacy = M.normalizeAction({ id: 'b', status: 'scheduled', target_contacts: [{ id: 'c1' }], stats: { sent: 0 } });
    assert.equal(browserLegacy.type, 'send_sms');
  });
});

describe('progress maths', () => {
  it('running: processed of total, floored; never over 100', () => {
    assert.deepEqual(M.progressOf(M.normalizeAction(v2())), { done: 4, total: 10, percent: 40 });
    assert.equal(M.progressOf(M.normalizeAction(v2({ total: 3, stats: { processed: 2 } }))).percent, 66);
    assert.equal(M.progressOf(M.normalizeAction(v2({ total: 3, stats: { processed: 9 } }))).percent, 100);
    assert.equal(M.progressOf(M.normalizeAction(v2({ total: 0, stats: {} }))).percent, 0);
  });
  it('finished runs are 100%, cancelled / failed ones show how far they got', () => {
    assert.equal(M.progressOf(M.normalizeAction(v2({ status: 'completed_with_errors' }))).percent, 100);
    assert.equal(M.progressOf(M.normalizeAction(v2({ status: 'cancelled' }))).percent, 40);
    assert.equal(M.progressOf(M.normalizeAction(v2({ status: 'failed' }))).percent, 40);
  });
  it('status words and tones; "Cancelling…" while a cancel is pending', () => {
    assert.deepEqual(M.statusMeta('completed_with_errors'), { label: 'Completed with errors', tone: 'amber' });
    assert.deepEqual(M.statusMeta('in_progress', { cancelRequested: true }), { label: 'Cancelling…', tone: 'amber' });
    assert.equal(M.normalizeAction(v2({ cancel_requested_at: 'x' })).cancelRequested, true);
  });
  it('progress writes are throttled, but each 10% step and the end go out', () => {
    const now = 10_000;
    assert.equal(M.shouldWriteProgress({ lastAt: now - 100, lastProcessed: 10, processed: 12, total: 100, now }), false);
    assert.equal(M.shouldWriteProgress({ lastAt: now - 100, lastProcessed: 19, processed: 21, total: 100, now }), true);
    assert.equal(M.shouldWriteProgress({ lastAt: now - 2000, lastProcessed: 10, processed: 11, total: 100, now }), true);
    assert.equal(M.shouldWriteProgress({ lastAt: now - 100, lastProcessed: 98, processed: 100, total: 100, now }), true);
  });
  it('stat tiles fit the type', () => {
    const keys = (raw) => M.statTiles(M.normalizeAction(raw)).map((t) => t.key);
    assert.deepEqual(keys(v2({ type: 'contacts_import', stats: { created: 7, updated: 0, duplicates: 2, failed: 1 } })), ['total', 'created', 'updated', 'duplicates', 'failed']);
    assert.deepEqual(keys(v2({ type: 'send_email' })), ['total', 'sent', 'delivered', 'opened', 'clicked', 'unsubscribed', 'failed', 'skipped']);
    assert.deepEqual(keys(v2({ type: 'send_sms', stats: { undelivered: 1 } })), ['total', 'sent', 'delivered', 'undelivered', 'replied', 'failed', 'skipped']);
    assert.deepEqual(keys(v2()), ['total', 'succeeded', 'failed', 'skipped']);
    assert.equal(M.statTiles(M.normalizeAction(v2())).find((t) => t.key === 'succeeded').label, 'Deleted');
  });
  it('a bulk text always shows Undelivered, and every messaging tile its percentage of the right base', () => {
    const keys = (raw) => M.statTiles(M.normalizeAction(raw)).map((t) => t.key);
    assert.deepEqual(keys(v2({ type: 'send_sms' })), ['total', 'sent', 'delivered', 'undelivered', 'replied', 'failed', 'skipped']);
    assert.ok(!keys(v2({ type: 'send_email' })).includes('undelivered'));
    const tiles = M.statTiles(M.normalizeAction(v2({ type: 'send_sms', total: 1000, stats: { sent: 800, delivered: 600, undelivered: 150, replied: 45, failed: 50, skipped: 150 } })));
    const by = Object.fromEntries(tiles.map((t) => [t.key, t]));
    assert.equal(by.total.pct, undefined);
    assert.deepEqual([by.sent.base, by.sent.pct], ['total', 80]);
    assert.deepEqual([by.failed.base, by.failed.pct], ['total', 5]);
    assert.deepEqual([by.skipped.base, by.skipped.pct], ['total', 15]);
    assert.deepEqual([by.delivered.base, by.delivered.pct], ['sent', 75]);
    assert.deepEqual([by.undelivered.base, by.undelivered.pct], ['sent', 18.8]);
    assert.deepEqual([by.replied.base, by.replied.pct], ['delivered', 7.5]);
    assert.equal(by.replied.baseLabel, 'of delivered');
    assert.equal(by.sent.baseLabel, 'of total');
    // Nothing sent yet: no percentage rather than 0 % or NaN.
    const empty = Object.fromEntries(M.statTiles(M.normalizeAction(v2({ type: 'send_sms', total: 10, stats: {} }))).map((t) => [t.key, t]));
    assert.equal(empty.delivered.pct, null);
    assert.equal(empty.sent.pct, 0);
    assert.equal(M.percentOf(1, 3), 33.3);
    assert.equal(M.percentOf(5, 0), null);
  });
  it('durations', () => {
    assert.equal(M.formatDuration(null), '—');
    assert.equal(M.formatDuration(400), 'under 1s');
    assert.equal(M.formatDuration(45_000), '45s');
    assert.equal(M.formatDuration(125_000), '2m 05s');
    assert.equal(M.formatDuration(3_725_000), '1h 02m');
  });
});

describe('the floating tray', () => {
  const now = Date.parse('2026-11-22T12:00:00.000Z');
  const rec = (id, extra) => M.normalizeAction(v2({ id, ...extra }));
  const list = [
    rec('mineRunning', { created_at: '2026-11-22T11:59:00.000Z' }),
    rec('otherRunning', { created_by: { uid: 'u2', name: 'Bo' }, created_by_uid: 'u2', created_at: '2026-11-22T11:58:00.000Z' }),
    rec('mineScheduled', { status: 'scheduled', type: 'send_sms' }),
    rec('mineDoneRecent', { status: 'completed', completed_at: '2026-11-22T11:50:00.000Z' }),
    rec('mineDoneOld', { status: 'completed', completed_at: '2026-11-22T10:00:00.000Z' }),
    rec('otherDone', { status: 'failed', completed_at: '2026-11-22T11:55:00.000Z', created_by: { uid: 'u2' }, created_by_uid: 'u2' }),
    rec('mineDismissed', { status: 'completed', completed_at: '2026-11-22T11:59:00.000Z' }),
  ];
  it('shows my running actions, then my recently finished ones; not scheduled sends, old or dismissed ones', () => {
    assert.deepEqual(M.trayItems(list, { uid: 'u1', now, dismissed: ['mineDismissed'] }).map((v) => v.id), ['mineRunning', 'mineDoneRecent']);
  });
  it("admins can see everyone's running actions (finished ones stay personal)", () => {
    assert.deepEqual(M.trayItems(list, { uid: 'u1', now, showAll: true, dismissed: ['mineDismissed'] }).map((v) => v.id), ['mineRunning', 'otherRunning', 'mineDoneRecent']);
  });
  it('opens by itself only for an action that just started (not on the first load, not for old or finished ones)', () => {
    const shown = M.trayItems(list, { uid: 'u1', now, showAll: true, dismissed: ['mineDismissed'] });
    assert.deepEqual(M.freshTrayIds(shown, null, { now }), [], 'first load: nothing is new');
    assert.deepEqual(M.freshTrayIds(shown, new Set(), { now }), ['mineRunning', 'otherRunning']);
    assert.deepEqual(M.freshTrayIds(shown, new Set(['mineRunning']), { now }), ['otherRunning']);
    assert.deepEqual(M.freshTrayIds(shown, new Set(), { now: now + M.TRAY_FRESH_MS + 61000 }), [], 'created minutes ago: was already running');
    assert.equal(M.TRAY_PEEK_MS, 5000);
  });
  it('nothing for a signed-out user, duplicates collapse', () => {
    assert.deepEqual(M.trayItems(list, { uid: null, now }), []);
    assert.equal(M.trayItems([list[0], list[0]], { uid: 'u1', now }).length, 1);
  });
  it('who may cancel: server and message jobs while running; a browser job from its own tab or once it went quiet', () => {
    assert.equal(M.canCancel(rec('s', {})), true);
    assert.equal(M.canCancel(rec('s', { status: 'completed' })), false);
    assert.equal(M.canCancel(rec('s', { cancel_requested_at: 'x' })), false);
    const b = rec('b', { runner: 'browser', heartbeat_at: new Date(now - 30_000).toISOString() });
    assert.equal(M.canCancel(b, { now }), false);
    assert.equal(M.canCancel(b, { now, local: true }), true);
    assert.equal(M.canCancel(rec('b2', { runner: 'browser', heartbeat_at: new Date(now - 3 * 60_000).toISOString() }), { now }), true);
  });
  it('links: the right Bulk Actions tab with the details open, the audit log filtered to the action', () => {
    assert.equal(M.bulkActionUrl('s1', { id: 'a1', module: 'contacts' }), '/account/s1/contacts?tab=bulk-actions&bulkAction=a1');
    assert.equal(M.bulkActionUrl('s1', { id: 'a1', module: 'opportunities' }), '/account/s1/opportunities?tab=bulk-actions&bulkAction=a1');
    assert.equal(M.auditLogUrl('s1', 'a1'), '/account/s1/settings-account?tab=audit-logs&audit_search=a1');
  });
});

describe('Bulk Actions tab filters and the problems CSV', () => {
  const views = [
    M.normalizeAction(v2({ id: '1', created_at: '2026-11-20T10:00:00' })),
    M.normalizeAction(v2({ id: '2', type: 'contacts_import', title: 'Import leads.csv', status: 'completed', created_at: '2026-11-21T10:00:00', created_by: { uid: 'u2', name: 'Bo' }, created_by_uid: 'u2' })),
    M.normalizeAction(v2({ id: '3', type: 'send_sms', status: 'failed', created_at: '2026-11-22T10:00:00' })),
  ];
  it('type, status, person, dates, search', () => {
    const ids = (f) => M.filterActions(views, f).map((v) => v.id);
    assert.deepEqual(ids({ category: 'import' }), ['2']);
    assert.deepEqual(ids({ category: 'messages' }), ['3']);
    assert.deepEqual(ids({ status: 'running' }), ['1']);
    assert.deepEqual(ids({ status: 'failed' }), ['3']);
    assert.deepEqual(ids({ user: 'u2' }), ['2']);
    assert.deepEqual(ids({ from: '2026-11-21', to: '2026-11-21' }), ['2']);
    assert.deepEqual(ids({ search: 'LEADS' }), ['2']);
    assert.deepEqual(M.usersOf(views).map((u) => u.value), ['u2', 'u1']);
  });
  it('CSV: failures first, quoted safely', () => {
    const v = M.normalizeAction(v2({ errors: [
      { row: 4, label: 'Dup, Person', reason: 'Duplicate', outcome: 'skipped' },
      { row: 7, label: 'Bad', reason: 'Invalid email address "x@"', outcome: 'failed' },
    ] }));
    const lines = M.failuresCsv(v).trim().split('\n');
    assert.equal(lines[0], 'Row,Contact / item,Contact ID,Outcome,Reason');
    assert.equal(lines[1], '7,Bad,,Failed,"Invalid email address ""x@"""');
    assert.equal(lines[2], '4,"Dup, Person",,Skipped,Duplicate');
    assert.equal(M.csvFileName(v), 'Delete_10_contacts_problems.csv');
  });
});

describe('contact import counters, end to end', () => {
  it('10 rows, 1 duplicate (email) + 1 phone match of existing contacts, 1 invalid -> created 7, duplicates 1, left unchanged 1, failed 1', async () => {
    const csv = [
      'First Name,Last Name,Email,Phone',
      'Ann,One,ann@x.com,+15550000001',
      'Ben,Two,ben@x.com,+15550000002',
      'Cat,Three,existing1@x.com,',           // duplicate of an existing contact (email)
      'Dan,Four,dan@x.com,+15550000004',
      'Eve,Five,eve@x.com,+15550000005',
      'Fay,Six,,(555) 999-0000',               // matches an existing contact by phone only: left unchanged
      'Gus,Seven,not-an-email,',               // invalid
      'Hal,Eight,hal@x.com,',
      'Ivy,Nine,ivy@x.com,',
      'Jon,Ten,jon@x.com,',
    ].join('\n');
    const { contacts, rejected } = parseContactsCsvReport(csv, 's1', 'leads.csv');
    assert.equal(contacts.length, 10);
    assert.deepEqual(contacts.map((c) => c._row), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    assert.equal(rejected.length, 0);
    assert.ok(parseContactsCsv(csv, 's1').every((c) => !('_row' in c)), 'the plain parser never leaks _row');

    const { valid, invalid } = M.splitImportRows(contacts);
    assert.equal(valid.length, 9);
    assert.deepEqual(invalid, [{ row: 8, label: 'Gus Seven', reason: 'Invalid email address "not-an-email"', outcome: 'failed' }]);
    assert.ok(valid.every((v) => !('_row' in v.row)), '_row is never written to a contact');

    const existing = [{ id: 'e1', email: 'existing1@x.com' }, { id: 'e2', phone: '+1 555 999 0000' }];
    const written = [];
    const write = { add: async (data) => { written.push(data); return { id: `n${written.length}` }; }, update: async () => {} };
    const progress = [];
    const rows = valid.map((v) => v.row);
    const res = await batchImportContacts(rows, (done, total, counts) => progress.push({ done, total, ...counts }), existing, null, { fileName: 'leads.csv', write });
    assert.equal(res.imported, 7);
    assert.equal(res.skippedDuplicates, 1);
    assert.equal(res.unchangedByPhone, 1, 'the duplicate rule: a phone-only match leaves the contact as it is');
    assert.equal(res.errors, 0);
    assert.deepEqual(res.skips.map((s) => [valid[s.index].line, s.reason]).sort((a, b) => a[0] - b[0]), [[4, 'duplicate'], [7, 'phone_match']], 'the skipped rows are named by line');
    assert.equal(written.length, 7);
    assert.ok(written.every((c) => !('_row' in c)));
    assert.equal(progress.at(-1).imported, 7, 'live counts reach the end');

    const stats = M.importStats({ invalid: invalid.length, imported: res.imported, updated: res.updated, errors: res.errors, skippedDuplicates: res.skippedDuplicates + res.unchangedByPhone, skippedNoMatch: res.skippedNoMatch });
    assert.deepEqual(stats, { processed: 10, succeeded: 7, failed: 1, skipped: 2, created: 7, updated: 0, duplicates: 2, no_match: 0 });
    const v = M.normalizeAction(v2({ type: 'contacts_import', status: 'completed_with_errors', total: 10, stats }));
    assert.equal(M.summaryLine(v), '7 created · 2 duplicates · 1 failed');
    assert.equal(M.progressOf(v).percent, 100);
  });

  it('a write that fails is reported with its row and a plain reason; Cancel stops between batches', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ first_name: `P${i}`, email: `p${i}@x.com` }));
    let n = 0;
    const write = { add: async () => { n++; if (n === 3) { const e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; throw e; } return { id: `n${n}` }; }, update: async () => {} };
    const res = await batchImportContacts(rows, null, [], null, { write });
    assert.equal(res.errors, 1);
    assert.equal(res.imported, 39);
    assert.deepEqual(res.failures, [{ index: 2, reason: "You don't have permission to save this contact" }]);

    let batches = 0;
    const stop = await batchImportContacts(rows, () => { batches++; }, [], null, { write: { add: async () => ({ id: 'x' }), update: async () => {} }, shouldStop: () => batches >= 1 });
    assert.equal(stop.stopped, true);
    assert.equal(stop.imported, 15, 'one batch of 15, then it stopped');
  });

  it('rows a parser or wizard rejects carry their line and reason', () => {
    const { rejected } = parseContactsCsvReport('First Name,Email,Phone\n,,+15551234567\nAnn,ann@x.com,\n', 's1');
    assert.deepEqual(rejected, [{ row: 2, label: '+15551234567', reason: 'No name, email or company in this row', outcome: 'failed' }]);
    assert.equal(M.importRowProblem({ first_name: 'A', phone: '12' }), 'Invalid phone number "12"');
    assert.equal(M.importRowProblem({ first_name: 'Unknown' }), 'Empty row: no name, email, phone or company');
    assert.equal(M.importRowProblem({ company: 'Acme' }), null);
  });
});

describe('server jobs that used to be browser loops (conversations delete, pipeline moves, members import)', () => {
  const serverTypes = createRequire(import.meta.url)('../functions/src/lib/bulkActionRecord.js').TYPES;
  it('the browser and the server know the same types, in the same tab', () => {
    for (const [t, def] of Object.entries(serverTypes)) {
      assert.ok(M.TYPES[t], `${t} missing in src/lib/bulkActionModel.js`);
      assert.equal(M.TYPES[t].module, def.module, t);
      assert.equal(M.TYPES[t].label, def.label, t);
    }
    assert.deepEqual(['conversations_delete', 'members_import', 'opportunities_stage_move'].map((t) => M.TYPES[t]?.module), ['contacts', 'contacts', 'opportunities']);
  });
  it('the tray and the tiles say what was done', () => {
    const del = M.normalizeAction(v2({ type: 'conversations_delete', title: 'Delete 12 conversations', total: 300, stats: { processed: 120, succeeded: 120, failed: 0, skipped: 0, deleted: 120 } }));
    assert.equal(del.typeLabel, 'Delete conversations');
    assert.equal(del.noun, 'messages');
    assert.equal(M.summaryLine(del), '120 messages deleted');
    assert.equal(M.progressOf(del).done, 120);
    const imp = M.normalizeAction(v2({ type: 'members_import', title: 'Import members to "Gold" (m.csv)', total: 10, stats: { processed: 10, succeeded: 7, failed: 1, skipped: 2, granted: 7 } }));
    assert.equal(M.summaryLine(imp), '7 got access · 2 skipped · 1 failed');
    assert.ok(M.statTiles(imp).some((t) => t.label === 'Got access' && t.value === 7));
    const mv = M.normalizeAction(v2({ type: 'opportunities_stage_move', module: 'opportunities', title: 'Move opportunities to "Won" (Sales)', stats: { processed: 5, succeeded: 5, failed: 0, skipped: 0, moved: 5 } }));
    assert.equal(mv.category, 'update');
    assert.equal(M.summaryLine(mv), '5 changed');
  });
});
