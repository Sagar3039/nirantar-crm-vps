/**
 * Contact / company writes: the router that sends each write to Firestore or to the VPS API per sub-account
 * (src/lib/contactsWriteModel.js, wired in src/lib/contactsWrite.js), the API side's translation of Firestore-style
 * patches, and a scan that no page writes Contact / Company documents itself any more.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { arrayRemove, arrayUnion, deleteField, serverTimestamp, increment } from 'firebase/firestore';
import {
  WRITE_METHODS, createContactsWriter, pgWriter, toApiPatch, fieldValueKind, isPgJobId, binRow, apiSchedule, followJob, partsOf,
} from '../src/lib/contactsWriteModel.js';
import { contactsBackendFor } from '../src/lib/contactsApiModel.js';

const ENV = { VITE_CONTACTS_BACKEND: 'postgres', VITE_CRM_API_URL: 'https://api.example.test', VITE_CONTACTS_PG_ACCOUNTS: 'PG1' };

/** An implementation that records every call: [name, args]. */
function recorder(tag) {
  const calls = [];
  const impl = Object.fromEntries(WRITE_METHODS.map((m) => [m, (...args) => { calls.push([m, args]); return `${tag}:${m}`; }]));
  return { calls, impl };
}

/** Fake contactsApi HTTP calls for pgWriter. */
function fakeApi(answers = {}) {
  const calls = [];
  const api = new Proxy({}, {
    get: (_t, name) => async (...args) => {
      calls.push([name, args]);
      const a = answers[name];
      return typeof a === 'function' ? a(...args) : a ?? {};
    },
  });
  return { api, calls };
}

describe('router: one backend per sub-account, same flag as the reads', () => {
  const fs = recorder('fs');
  const pg = recorder('pg');
  const w = createContactsWriter({ backendFor: (a) => contactsBackendFor(a, ENV), firestore: fs.impl, postgres: pg.impl });

  it('every write method goes to PostgreSQL only for the listed sub-account', () => {
    for (const m of WRITE_METHODS) {
      assert.equal(w[m]('PG1', 'x'), `pg:${m}`, m);
      assert.equal(w[m]('FS1', 'x'), `fs:${m}`, m);
    }
  });
  it('object arguments carry the sub-account ({ accountId })', () => {
    assert.equal(w.startContactsJob({ accountId: 'PG1', op: 'delete', contactIds: ['a'] }), 'pg:startContactsJob');
    assert.equal(w.mergeContacts({ accountId: 'FS1', primaryId: 'a', duplicateIds: ['b'] }), 'fs:mergeContacts');
  });
  it('flag off, or no sub-account: Firestore', () => {
    const off = createContactsWriter({ backendFor: (a) => contactsBackendFor(a, {}), firestore: fs.impl, postgres: pg.impl });
    assert.equal(off.updateContact('PG1', 'c1', {}), 'fs:updateContact');
    assert.equal(w.createContact(undefined, {}), 'fs:createContact');
  });
  it('arguments pass through unchanged', () => {
    pg.calls.length = 0;
    w.updateContact('PG1', 'c1', { first_name: 'A' });
    assert.deepEqual(pg.calls[0], ['updateContact', ['PG1', 'c1', { first_name: 'A' }]]);
  });
  it('a method one side lacks fails clearly', () => {
    const half = createContactsWriter({ backendFor: () => 'postgres', firestore: fs.impl, postgres: {} });
    assert.throws(() => half.deleteContact('PG1', 'c1'), /not available/);
  });
});

describe('toApiPatch: Firestore-style updates for the API', () => {
  it('keeps plain fields and merge paths, drops updated_at / undefined', () => {
    const { body, tags } = toApiPatch({ first_name: 'A', 'custom_fields.f1': 'x', 'dnd_settings.sms': true, updated_at: 'now', gone: undefined });
    assert.deepEqual(body, { first_name: 'A', 'custom_fields.f1': 'x', 'dnd_settings.sms': true });
    assert.equal(tags, null);
  });
  it('FieldValues: deleteField -> null, serverTimestamp left out, arrayUnion / arrayRemove on tags -> tag ops', () => {
    assert.equal(fieldValueKind(deleteField()), 'deleteField');
    const { body, tags } = toApiPatch({ nickname: deleteField(), seen_at: serverTimestamp(), tags: arrayUnion('VIP', 'Hot') });
    assert.deepEqual(body, { nickname: null });
    assert.deepEqual(tags, { add: ['VIP', 'Hot'], remove: [] });
    assert.deepEqual(toApiPatch({ tags: arrayRemove('Old') }).tags, { add: [], remove: ['Old'] });
  });
  it('a dnd channel map becomes the boolean; Dates become ISO text', () => {
    const at = new Date('2026-01-02T03:04:05Z');
    assert.deepEqual(toApiPatch({ dnd: { all: true, sms: true }, met_at: at }).body, { dnd: true, met_at: '2026-01-02T03:04:05.000Z' });
  });
  it('refuses what the API cannot apply', () => {
    assert.throws(() => toApiPatch({ 'address.city': 'Pune' }), /cannot be saved/);
    assert.throws(() => toApiPatch({ followers: arrayUnion('a') }), /arrayUnion/);
    assert.throws(() => toApiPatch({ score: increment(1) }), /increment/);
  });
});

describe('pgWriter: the PostgreSQL side', () => {
  it('updateContact: tag ops and field changes as two calls; nothing to send -> no call', async () => {
    const { api, calls } = fakeApi({ pgUpdateContact: (_a, id, body) => ({ id, ...body }) });
    const w = pgWriter(api);
    const out = await w.updateContact('PG1', 'c1', { tags: arrayUnion('VIP'), status: 'customer' });
    assert.deepEqual(calls.map((c) => c[0]), ['pgChangeContactTags', 'pgUpdateContact']);
    assert.deepEqual(calls[0][1], ['PG1', 'c1', { add: ['VIP'], remove: [] }]);
    assert.deepEqual(calls[1][1], ['PG1', 'c1', { status: 'customer' }]);
    assert.equal(out.status, 'customer');
    calls.length = 0;
    assert.deepEqual(await w.updateContact('PG1', 'c1', { updated_at: 'x' }), { id: 'c1' });
    assert.equal(calls.length, 0);
    assert.equal(await w.changeContactTags('PG1', 'c1', { add: [], remove: [] }), null);
  });
  it('createContact strips sentinels; delete answers true', async () => {
    const { api, calls } = fakeApi({ pgCreateContact: (_a, b) => ({ id: 'new', ...b }) });
    const w = pgWriter(api);
    const c = await w.createContact('PG1', { first_name: 'A', email: undefined, created_at: serverTimestamp() });
    assert.deepEqual(c, { id: 'new', first_name: 'A' });
    assert.equal(await w.deleteContact('PG1', 'c1'), true);
    assert.deepEqual(calls.at(-1), ['pgDeleteContact', ['PG1', 'c1']]);
  });
  it('bulk jobs: same answer shape, schedules converted, workflow / export / verify jobs go to the server', async () => {
    const { api, calls } = fakeApi({ pgStartContactsJob: { actionId: 'job_1', total: 2, title: 'Delete 2 contacts', status: 'queued' } });
    const w = pgWriter(api);
    assert.deepEqual(await w.startContactsJob({ accountId: 'PG1', op: 'delete', contactIds: ['a', 'b'] }), { actionId: 'job_1', total: 2, title: 'Delete 2 contacts', status: 'queued', batches: 1 });
    assert.deepEqual(calls[0][1], ['PG1', { op: 'delete', ids: ['a', 'b'], params: null, origin: 'contacts' }]);
    await w.startContactsJob({ accountId: 'PG1', op: 'add_tags', contactIds: ['a'], params: { tags: ['x'] }, schedule: { mode: 'scheduled', tz: 'Asia/Kolkata', start_local: '2026-12-01T09:30' } });
    assert.deepEqual(calls[1][1][1].schedule, { mode: 'scheduled', start_at: '2026-12-01T04:00:00.000Z' });
    await w.startContactsJob({ accountId: 'PG1', op: 'add_to_workflow', contactIds: ['a'], params: { automationId: 'wf1', source: 'contacts' } });
    assert.deepEqual(calls[2][1], ['PG1', { op: 'add_to_workflow', ids: ['a'], params: { automationId: 'wf1', source: 'contacts' }, origin: 'contacts' }]);
    await w.startContactsJob({ accountId: 'PG1', op: 'export', contactIds: ['a', 'b'] });
    assert.equal(calls[3][1][1].op, 'export');
    await assert.rejects(w.startContactsJob({ accountId: 'PG1', op: 'add_tags', contactIds: ['a'], schedule: { mode: 'drip' } }), /drip/);
    assert.equal(apiSchedule({ mode: 'now' }), null);
  });
  it('Recycle Bin: rows in the page shape, counts like the Firebase answers', async () => {
    const deletedAt = '2026-11-20T00:00:00.000Z';
    const { api, calls } = fakeApi({
      pgListRecycleBin: { items: [{ id: 'c1', first_name: 'Asha', email: 'a@x.test', deleted_at: deletedAt, deleted_via: 'bulk', delete_action_id: 'job_9' }], more: false, cursor: '', total: 1 },
      pgRestoreContacts: { restored: ['c1'] },
      pgPurgeContacts: { purged: ['c1', 'c2'] },
      pgStartRecycleBinJob: { actionId: 'job_2', total: 0, title: 'Empty Recycle Bin', status: 'completed' },
    });
    const w = pgWriter(api, { now: () => Date.parse('2026-11-29T00:00:00Z') });
    const page = await w.listRecycleBin({ accountId: 'PG1', bulkActionId: 'job_9' });
    assert.deepEqual(page.items[0], { id: 'c1', contact_id: 'c1', name: 'Asha', email: 'a@x.test', phone: '', company: '', deleted_at: deletedAt, deleted_by: '', via: 'bulk', bulk_action_id: 'job_9', days_left: 21 });
    assert.equal(calls[0][1][1].bulkActionId, 'job_9');
    assert.deepEqual(await w.restoreContacts('PG1', ['c1', 'c1', 'c9']), { restored: 1, already: 0, missing: 1, failed: 0, names: [] });
    assert.deepEqual(await w.purgeContacts('PG1', ['c1', 'c2']), { deleted: 2 });
    assert.equal((await w.startRecycleBinJob({ accountId: 'PG1', op: 'empty' })).actionId, null, 'nothing to do: no job to follow');
    assert.deepEqual(await w.recycleBinSummary('PG1'), { total: 1, retention_days: 30 });
    assert.equal(binRow({ id: 'x' }).name, 'Unnamed contact');
  });
  it('imports: start / rows / commit / cancel go to the import job', async () => {
    const { api, calls } = fakeApi({ pgStartImport: { actionId: 'job_3', total: 1 }, pgCommitImport: { total: 5 } });
    const t = pgWriter(api).importTransport('PG1', 'contacts');
    assert.deepEqual(await t.start({ fileName: 'a.csv', rows: 4 }), { actionId: 'job_3', total: 1 });
    await t.rows('job_3', 0, [{ first_name: 'A' }]);
    assert.deepEqual(await t.commit('job_3', 1), { total: 5 });
    await t.cancel('job_3');
    assert.deepEqual(calls.map((c) => c[0]), ['pgStartImport', 'pgImportRows', 'pgCommitImport', 'pgCancelJob']);
    assert.deepEqual(calls[0][1], ['PG1', { kind: 'contacts', fileName: 'a.csv', rows: 4 }]);
    assert.deepEqual(calls[1][1], ['PG1', 'job_3', 0, [{ first_name: 'A' }]]);
  });
  it('merge and tag jobs pass through', async () => {
    const { api, calls } = fakeApi({ pgMergeContacts: { primaryId: 'p', mergedCount: 1 }, pgStartTagJob: { actionId: null, total: 0, title: 't' } });
    const w = pgWriter(api);
    assert.equal((await w.mergeContacts({ accountId: 'PG1', primaryId: 'p', duplicateIds: ['d'], fieldChoices: {} })).mergedCount, 1);
    assert.deepEqual(await w.startTagJob({ accountId: 'PG1', op: 'rename', tag: 'a', to: 'b' }), { actionId: null, total: 0, title: 't' });
    assert.deepEqual(calls[1][1], ['PG1', { op: 'rename', tag: 'a', to: 'b' }]);
  });
});

describe('API jobs in the Bulk Actions tray', () => {
  it('job ids are told apart from Firestore BulkAction ids', () => {
    assert.equal(isPgJobId('job_abc'), true);
    assert.equal(isPgJobId('AbCdEfGhIjKlMnOpQrSt'), false);
    assert.equal(isPgJobId(null), false);
  });
  it('followJob: updates on stream events, resolves with the final record, stops listening', async () => {
    const states = ['queued', 'in_progress', 'completed'];
    let n = 0;
    let listener = null;
    let unsubscribed = false;
    const seen = [];
    const done = followJob('job_1', (j) => seen.push(j.status), {
      getJob: async () => ({ id: 'job_1', sub_account_id: 'PG1', status: states[Math.min(n++, 2)] }),
      subscribe: (acc, fn) => { assert.equal(acc, 'PG1'); listener = fn; return () => { unsubscribed = true; }; },
      setTimer: () => 0, clearTimer: () => {},
    });
    await new Promise((r) => setTimeout(r, 0));
    listener({ type: 'change', entity_type: 'contact', entity_id: 'job_1' }); // not a job event: ignored
    listener({ type: 'change', entity_type: 'job', entity_id: 'job_1' });
    await new Promise((r) => setTimeout(r, 0));
    listener({ type: 'resync' });
    const final = await done;
    assert.equal(final.status, 'completed');
    assert.deepEqual(seen, ['queued', 'in_progress', 'completed']);
    assert.equal(unsubscribed, true);
  });
  it('followJob: an unreadable job resolves null; stop() ends the watch', async () => {
    assert.equal(await followJob('job_x', null, { getJob: async () => { throw new Error('403'); }, setTimer: () => 0, clearTimer: () => {} }), null);
    const w = followJob('job_y', null, { getJob: () => new Promise(() => {}), setTimer: () => 0, clearTimer: () => {} });
    w.stop();
    assert.equal(await w, null);
  });
  it('partsOf: at most 1,000 rows / 900 kB a part', () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ i }));
    assert.deepEqual(partsOf(rows).map((p) => p.length), [1000, 1000, 500]);
    assert.equal(partsOf([{ s: 'x'.repeat(600000) }, { s: 'y'.repeat(600000) }]).length, 2);
  });
});

describe('no page writes Contact / Company documents itself', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  /** Files allowed to: the data-access module, the snapshot restore default (writer injectable) and the unused legacy
   * browser import in csvHelper (batchImportContacts: every import runs as a server job). */
  const ALLOWED = new Set(['src/lib/contactsWrite.js', 'src/utils/versionHistory.js', 'src/utils/csvHelper.js']);
  const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.(jsx?|mjs)$/.test(e.name) ? [p] : [];
  });
  const DIRECT = /\b(_addDoc|_updateDoc|_deleteDoc|_setDoc)\(\s*["'](Contact|Company)["']|\b(addDoc|setDoc|updateDoc|deleteDoc)\(\s*(collection|doc)\(\s*db\s*,\s*["'](Contact|Company)["']/;
  const REF = /\b(\w+)\s*=\s*doc\(\s*db\s*,\s*["'](Contact|Company)["']/g;

  it('every Contact / Company write goes through src/lib/contactsWrite.js', () => {
    const bad = [];
    for (const f of files(path.join(root, 'src'))) {
      const rel = path.relative(root, f).split(path.sep).join('/');
      if (ALLOWED.has(rel)) continue;
      const src = readFileSync(f, 'utf8');
      src.split('\n').forEach((line, i) => { if (DIRECT.test(line)) bad.push(`${rel}:${i + 1}: ${line.trim()}`); });
      for (const m of src.matchAll(REF)) {
        if (new RegExp(`\\b(updateDoc|setDoc|deleteDoc|batch\\.(set|update|delete))\\(\\s*${m[1]}\\b`).test(src)) bad.push(`${rel}: writes through ${m[1]} = doc(db, "${m[2]}", ...)`);
      }
    }
    assert.deepEqual(bad, [], `write these through src/lib/contactsWrite.js:\n${bad.join('\n')}`);
  });
});
