// Run with: node --test tests/version-history.test.js
// Loads the REAL src/utils/versionHistory.js against an in-memory stand-in for Firestore / Auth (module.registerHooks
// swaps `firebase/firestore` and `../lib/firebase.js`), and checks what reaches Firestore and the console.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';

const FIRESTORE_FNS = ['collection', 'query', 'where', 'getDocs', 'doc', 'deleteDoc', 'updateDoc', 'addDoc', 'getDoc'];
const MOCK_FIRESTORE_URL = 'vh-mock:firestore';
const MOCK_FIREBASE_URL = 'vh-mock:firebase';

const denied = () => Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });

// ---- In-memory Firestore ------------------------------------------------------------------------------------------
const fake = {
  store: new Map(), // "Coll/id" -> data
  calls: [], // { fn, coll, id?, wheres?, data? }
  deny: new Set(), // "fn:Coll" pairs to refuse with permission-denied
  fail: new Set(), // "fn:Coll" pairs to fail with another error
  auto: 0,
};
const guard = (fn, coll) => {
  if (fake.deny.has(`${fn}:${coll}`)) throw denied();
  if (fake.fail.has(`${fn}:${coll}`)) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
};
globalThis.__vhFirestore = {
  collection: (_db, coll) => ({ coll }),
  doc: (_db, coll, id) => ({ coll, id }),
  where: (f, op, v) => ({ f, op, v }),
  query: (ref, ...cs) => ({ ...ref, wheres: [...(ref.wheres || []), ...cs] }),
  async getDocs(q) {
    fake.calls.push({ fn: 'getDocs', coll: q.coll, wheres: q.wheres || [] });
    guard('getDocs', q.coll);
    const docs = [...fake.store.entries()]
      .filter(([k]) => k.startsWith(`${q.coll}/`))
      .filter(([, d]) => (q.wheres || []).every(({ f, v }) => d[f] === v))
      .map(([k, d]) => ({ id: k.slice(q.coll.length + 1), data: () => structuredClone(d) }));
    return { docs };
  },
  async getDoc(ref) {
    fake.calls.push({ fn: 'getDoc', coll: ref.coll, id: ref.id });
    guard('getDoc', ref.coll);
    const d = fake.store.get(`${ref.coll}/${ref.id}`);
    return { id: ref.id, exists: () => d !== undefined, data: () => (d === undefined ? undefined : structuredClone(d)) };
  },
  async addDoc(ref, data) {
    fake.calls.push({ fn: 'addDoc', coll: ref.coll, data });
    guard('addDoc', ref.coll);
    const id = `auto${++fake.auto}`;
    fake.store.set(`${ref.coll}/${id}`, structuredClone(data));
    return { id };
  },
  async updateDoc(ref, data) {
    fake.calls.push({ fn: 'updateDoc', coll: ref.coll, id: ref.id, data });
    guard('updateDoc', ref.coll);
    fake.store.set(`${ref.coll}/${ref.id}`, { ...(fake.store.get(`${ref.coll}/${ref.id}`) || {}), ...data });
  },
  async deleteDoc(ref) {
    fake.calls.push({ fn: 'deleteDoc', coll: ref.coll, id: ref.id });
    guard('deleteDoc', ref.coll);
    fake.store.delete(`${ref.coll}/${ref.id}`);
  },
};
globalThis.__vhAuth = { currentUser: null };

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'firebase/firestore') return { url: MOCK_FIRESTORE_URL, shortCircuit: true };
    if (specifier === '../lib/firebase.js' && context.parentURL?.endsWith('/src/utils/versionHistory.js')) {
      return { url: MOCK_FIREBASE_URL, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === MOCK_FIRESTORE_URL) {
      const source = FIRESTORE_FNS.map((n) => `export const ${n} = (...a) => globalThis.__vhFirestore.${n}(...a);`).join('\n');
      return { format: 'module', source, shortCircuit: true };
    }
    if (url === MOCK_FIREBASE_URL) {
      return { format: 'module', source: 'export const db = {}; export const auth = globalThis.__vhAuth;', shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const vh = await import('../src/utils/versionHistory.js');

// ---- Console capture ----------------------------------------------------------------------------------------------
let logged;
const original = { error: console.error, warn: console.warn, debug: console.debug };
beforeEach(() => {
  fake.store.clear();
  fake.calls.length = 0;
  fake.deny.clear();
  fake.fail.clear();
  globalThis.__vhAuth.currentUser = { uid: 'admin1', displayName: 'Ada Admin', email: 'ada@example.com' };
  logged = { error: [], warn: [], debug: [] };
  for (const level of Object.keys(logged)) console[level] = (...args) => logged[level].push(args);
});
afterEach(() => Object.assign(console, original));

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('captureSettingsSnapshot', () => {
  it('reads the sub-account by document id (never a where("id") query) and saves a dated snapshot', async () => {
    fake.store.set('SubAccount/acc1', { name: 'Acme', agency_id: 'ag1', timezone: 'UTC' });
    const snap = await vh.captureSettingsSnapshot('acc1', 'Manual settings snapshot');
    assert.ok(snap?.id, 'returns the saved snapshot');
    assert.deepEqual(fake.calls.filter((c) => c.fn === 'getDocs'), [], 'no collection query');
    assert.ok(fake.calls.some((c) => c.fn === 'getDoc' && c.coll === 'SubAccount' && c.id === 'acc1'));
    const saved = fake.store.get(`VersionSnapshot/${snap.id}`);
    assert.equal(saved.sub_account_id, 'acc1');
    assert.equal(saved.scope, 'settings');
    assert.equal(saved.summary, 'Manual settings snapshot');
    assert.deepEqual(saved.payload, { name: 'Acme', agency_id: 'ag1', timezone: 'UTC' }, 'payload is the doc data, without an injected id');
    assert.match(saved.created_date, ISO);
    assert.equal(saved.created_by_name, 'Ada Admin');
    assert.deepEqual(logged.error, []);
    assert.deepEqual(logged.warn, []);
  });

  it('says why nothing was saved: missing sub-account, refused read, refused write', async () => {
    assert.deepEqual(await vh.captureSettingsSnapshotResult('missing'), { snapshot: null, reason: 'not-found' });

    fake.store.set('SubAccount/acc1', { name: 'Acme' });
    fake.deny.add('getDoc:SubAccount');
    assert.deepEqual(await vh.captureSettingsSnapshotResult('acc1'), { snapshot: null, reason: vh.SNAPSHOT_DENIED });

    fake.deny.clear();
    fake.deny.add('addDoc:VersionSnapshot');
    assert.deepEqual(await vh.captureSettingsSnapshotResult('acc1'), { snapshot: null, reason: 'permission-denied' });
    assert.equal(await vh.captureSettingsSnapshot('acc1'), null);
    assert.deepEqual(logged.error, []);
    assert.deepEqual(logged.warn, []);
  });
});

describe('captureSnapshot for people who cannot record snapshots (staff)', () => {
  it('returns null quietly on permission-denied, from every caller', async () => {
    globalThis.__vhAuth.currentUser = { uid: 'staff1', displayName: 'Sam Staff', email: 'sam@example.com' };
    fake.deny.add('addDoc:VersionSnapshot');
    assert.equal(await vh.captureSnapshot({ subAccountId: 'acc1', scope: 'settings', payload: { tags: ['a'] }, summary: 'Tags updated' }), null);
    assert.equal(await vh.captureContactsSnapshot('acc1', [{ id: 'c1', first_name: 'A' }], 'Before bulk delete (1 contacts)'), null);
    assert.deepEqual(await vh.captureContactsSnapshotResult('acc1', []), { snapshot: null, reason: 'permission-denied' });
    assert.deepEqual(logged.error, [], 'no console.error');
    assert.deepEqual(logged.warn, [], 'no console.warn');
  });

  it('still warns (not errors) about unexpected failures', async () => {
    fake.fail.add('addDoc:VersionSnapshot');
    assert.deepEqual(await vh.captureSnapshotResult({ subAccountId: 'acc1', scope: 'contacts', payload: { contacts: [] } }), { snapshot: null, reason: 'error' });
    assert.equal(logged.error.length, 0);
    assert.equal(logged.warn.length, 1);
  });

  it('rejects incomplete calls without touching Firestore', async () => {
    assert.equal(await vh.captureSnapshot({ subAccountId: 'acc1', scope: 'settings' }), null);
    assert.equal(await vh.captureContactsSnapshot('acc1', 'not an array'), null);
    assert.deepEqual(fake.calls, []);
  });
});

describe('snapshot author', () => {
  const author = async () => {
    const snap = await vh.captureSnapshot({ subAccountId: 'acc1', scope: 'settings', payload: { x: 1 } });
    return snap.created_by_name;
  };

  it('uses the Auth display name without reading the profile', async () => {
    assert.equal(await author(), 'Ada Admin');
    assert.ok(!fake.calls.some((c) => c.coll === 'Users'));
  });

  it('falls back to the Users profile name, read once per person', async () => {
    globalThis.__vhAuth.currentUser = { uid: 'u-profile', displayName: null, email: 'p@example.com' };
    fake.store.set('Users/u-profile', { display_name: 'Pat Profile' });
    assert.equal(await author(), 'Pat Profile');
    assert.equal(await author(), 'Pat Profile');
    assert.equal(fake.calls.filter((c) => c.fn === 'getDoc' && c.coll === 'Users').length, 1);

    globalThis.__vhAuth.currentUser = { uid: 'u-full', email: 'f@example.com' };
    fake.store.set('Users/u-full', { full_name: 'Fran Full' });
    assert.equal(await author(), 'Fran Full');
  });

  it('then the e-mail, then "System"', async () => {
    globalThis.__vhAuth.currentUser = { uid: 'u-noname', email: 'nobody@example.com' };
    fake.store.set('Users/u-noname', { role: 'staff' });
    assert.equal(await author(), 'nobody@example.com');

    globalThis.__vhAuth.currentUser = { uid: 'u-denied', email: 'denied@example.com' };
    fake.deny.add('getDoc:Users');
    assert.equal(await author(), 'denied@example.com');

    globalThis.__vhAuth.currentUser = null;
    assert.equal(await author(), 'System');
    assert.deepEqual(logged.error, []);
  });
});

describe('listSnapshots / snapshotTime', () => {
  it('sorts newest first and puts undated (older) snapshots last', async () => {
    fake.store.set('VersionSnapshot/old', { sub_account_id: 'acc1', scope: 'settings', created_date: '2026-01-01T00:00:00.000Z' });
    fake.store.set('VersionSnapshot/undated', { sub_account_id: 'acc1', scope: 'settings' });
    fake.store.set('VersionSnapshot/new', { sub_account_id: 'acc1', scope: 'settings', created_date: '2026-11-01T00:00:00.000Z' });
    fake.store.set('VersionSnapshot/ts', { sub_account_id: 'acc1', scope: 'settings', created_date: { seconds: Date.parse('2026-06-01T00:00:00Z') / 1000 } });
    fake.store.set('VersionSnapshot/other', { sub_account_id: 'acc1', scope: 'contacts', created_date: '2026-12-01T00:00:00.000Z' });
    const list = await vh.listSnapshots('acc1', 'settings');
    assert.deepEqual(list.map((s) => s.id), ['new', 'ts', 'old', 'undated']);
  });

  it('reads ISO strings, millis and Timestamps; null for missing or invalid', () => {
    const ms = Date.parse('2026-11-18T10:00:00Z');
    assert.equal(vh.snapshotTime('2026-11-18T10:00:00Z'), ms);
    assert.equal(vh.snapshotTime(ms), ms);
    assert.equal(vh.snapshotTime({ toMillis: () => ms }), ms);
    assert.equal(vh.snapshotTime({ seconds: ms / 1000, nanoseconds: 0 }), ms);
    for (const v of [undefined, null, '', 'not a date', {}]) assert.equal(vh.snapshotTime(v), null, String(v));
  });
});

describe('settings restores', () => {
  it('settings restore never writes the id or the server-owned SubAccount fields', async () => {
    const ok = await vh.restoreSettingsSnapshot('acc1', {
      payload: { id: 'acc1', name: 'Acme', timezone: 'UTC', agency_id: 'ag1', owner_uid: 'u1', billing_locked: false, stripe_connect: {}, lifecycle_status: 'active' },
    });
    assert.equal(ok, true);
    const write = fake.calls.find((c) => c.fn === 'updateDoc');
    assert.deepEqual(write.data, { name: 'Acme', timezone: 'UTC' });
    assert.equal(await vh.restoreSettingsSnapshot('acc1', { payload: { id: 'acc1', owner_uid: 'u1' } }), false);
  });

  it('settings restore keeps the call-recording policy as stored now (firestore.rules refuses browser changes)', async () => {
    // Stored now: the policy was changed (and the notice text removed) after the snapshot was taken.
    fake.store.set('SubAccount/acc1', {
      name: 'Acme',
      settings: { call_recording_mode: 'all', call_recording_notice: false, call_recording_retention_days: 90, timezone: 'Asia/Kolkata' },
    });
    const ok = await vh.restoreSettingsSnapshot('acc1', {
      payload: {
        name: 'Acme Old',
        settings: { call_recording_mode: 'off', call_recording_notice: true, call_recording_notice_text: 'Old text', timezone: 'UTC', currency: 'INR' },
      },
    });
    assert.equal(ok, true);
    assert.ok(fake.calls.some((c) => c.fn === 'getDoc' && c.coll === 'SubAccount' && c.id === 'acc1'), 'reads the stored doc fresh');
    const write = fake.calls.find((c) => c.fn === 'updateDoc');
    assert.deepEqual(write.data, {
      name: 'Acme Old',
      settings: { call_recording_mode: 'all', call_recording_notice: false, call_recording_retention_days: 90, timezone: 'UTC', currency: 'INR' },
    }, 'other settings are restored; recording keys equal the stored ones and a key missing there is dropped');
  });

  it('settings restore without a settings map does not read or add one', async () => {
    fake.store.set('SubAccount/acc1', { name: 'Acme', settings: { call_recording_mode: 'all' } });
    assert.equal(await vh.restoreSettingsSnapshot('acc1', { payload: { name: 'Acme Old' } }), true);
    assert.deepEqual(fake.calls.filter((c) => c.fn === 'getDoc'), []);
    assert.deepEqual(fake.calls.find((c) => c.fn === 'updateDoc').data, { name: 'Acme Old' });
  });

  it('settings restore surfaces a refused read of the current doc', async () => {
    fake.store.set('SubAccount/acc1', { name: 'Acme', settings: {} });
    fake.deny.add('getDoc:SubAccount');
    await assert.rejects(vh.restoreSettingsSnapshot('acc1', { payload: { settings: { timezone: 'UTC' } } }), (e) => vh.isPermissionDenied(e));
    assert.deepEqual(fake.calls.filter((c) => c.fn === 'updateDoc'), [], 'nothing is written');
  });
});

describe('keepRecordingSettings', () => {
  const KEYS = ['call_recording_mode', 'call_recording_notice', 'call_recording_notice_text', 'call_recording_retention_days'];

  it('lists exactly the keys firestore.rules protects', () => {
    assert.deepEqual([...vh.RECORDING_SETTING_KEYS], KEYS);
    const rules = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
    for (const key of KEYS) assert.ok(rules.includes(`'${key}'`), `firestore.rules protects ${key}`);
  });

  it('copies stored values over the new ones and drops keys the stored map lacks', () => {
    const next = { call_recording_mode: 'off', call_recording_notice_text: 'x', timezone: 'UTC' };
    const stored = { call_recording_mode: 'inbound', call_recording_notice: false, call_recording_retention_days: 0 };
    assert.deepEqual(vh.keepRecordingSettings(next, stored), {
      call_recording_mode: 'inbound', call_recording_notice: false, call_recording_retention_days: 0, timezone: 'UTC',
    });
    assert.deepEqual(next, { call_recording_mode: 'off', call_recording_notice_text: 'x', timezone: 'UTC' }, 'input not mutated');
  });

  it('handles missing or non-map settings on either side', () => {
    assert.deepEqual(vh.keepRecordingSettings({ timezone: 'UTC', call_recording_mode: 'all' }, undefined), { timezone: 'UTC' });
    assert.deepEqual(vh.keepRecordingSettings({ timezone: 'UTC' }, null), { timezone: 'UTC' });
    assert.equal(vh.keepRecordingSettings(null, {}), null, 'nothing stored to keep: written as given');
    assert.deepEqual(vh.keepRecordingSettings(null, { call_recording_mode: 'all', other: 1 }), { call_recording_mode: 'all' });
  });

  it('withCurrentRecordingSettings reads the stored doc only when the write has a settings map', async () => {
    fake.store.set('SubAccount/acc1', { settings: { call_recording_notice: true } });
    assert.deepEqual(await vh.withCurrentRecordingSettings('acc1', { name: 'A' }), { name: 'A' });
    assert.equal(fake.calls.length, 0);
    assert.deepEqual(
      await vh.withCurrentRecordingSettings('acc1', { name: 'A', settings: { call_recording_notice: false, timezone: 'UTC' } }),
      { name: 'A', settings: { call_recording_notice: true, timezone: 'UTC' } }
    );
  });
});

describe('contacts restores', () => {
  it('contacts restore surfaces a refusal instead of logging one error per contact', async () => {
    fake.deny.add('updateDoc:Contact');
    fake.deny.add('addDoc:Contact');
    fake.store.set('Contact/c1', { first_name: 'A' });
    const snapshot = { sub_account_id: 'acc1', payload: { contacts: [{ id: 'c1', first_name: 'A' }, { id: 'c2', first_name: 'B' }] } };
    await assert.rejects(vh.restoreContactsSnapshot(snapshot), (e) => vh.isPermissionDenied(e));
    assert.deepEqual(logged.error, []);

    fake.deny.clear();
    assert.equal(await vh.restoreContactsSnapshot(snapshot), 2);
    assert.equal(fake.store.get('Contact/auto' + fake.auto).sub_account_id, 'acc1', 'a deleted contact is recreated in its sub-account');
  });

  it('contacts restore keeps going past a refused contact and counts it', async () => {
    // c1 still exists (update allowed); c2 was deleted and re-creating it is refused; c3 still exists.
    fake.deny.add('addDoc:Contact');
    fake.store.set('Contact/c1', { first_name: 'A' });
    fake.store.set('Contact/c3', { first_name: 'C' });
    const snapshot = {
      sub_account_id: 'acc1',
      payload: { contacts: [{ id: 'c1', first_name: 'A2' }, { id: 'c2', first_name: 'B' }, { id: 'c3', first_name: 'C2' }] },
    };
    assert.deepEqual(await vh.restoreContactsSnapshotResult(snapshot), { restored: 2, refused: 1, failed: 0, total: 3 });
    assert.equal(fake.store.get('Contact/c3').first_name, 'C2', 'the contact after the refused one is still restored');
    assert.equal(await vh.restoreContactsSnapshot(snapshot), 2, 'the count-only API keeps its contract');
    assert.deepEqual(logged.error, [], 'refusals are counted, not logged as errors');
  });

  it('contacts restore throws only when every contact was refused; other failures are counted', async () => {
    fake.store.set('Contact/c1', { first_name: 'A' });
    fake.fail.add('updateDoc:Contact');
    fake.deny.add('addDoc:Contact');
    const snapshot = { sub_account_id: 'acc1', payload: { contacts: [{ id: 'c1', first_name: 'A2' }, { id: 'c2', first_name: 'B' }] } };
    assert.deepEqual(await vh.restoreContactsSnapshotResult(snapshot), { restored: 0, refused: 1, failed: 1, total: 2 });
    assert.equal(logged.error.length, 1, 'the unexpected failure is logged');
    assert.deepEqual(await vh.restoreContactsSnapshotResult({ payload: { contacts: [] } }), { restored: 0, refused: 0, failed: 0, total: 0 });
  });
});

describe('VersionHistory page (source)', () => {
  const src = fs.readFileSync(new URL('../src/components/settings/VersionHistory.jsx', import.meta.url), 'utf8');

  it('only reports a captured snapshot when one was written', () => {
    assert.match(src, /if \(result\?\.snapshot\) \{\s*toast\.success/);
    assert.match(src, /result\?\.reason === SNAPSHOT_DENIED\) \{\s*toast\.error\(ADMIN_ONLY\)/);
    assert.match(src, /"Only account admins can capture snapshots"/);
  });

  it('disables (does not hide) capture, restore and delete for people who cannot use them', () => {
    assert.match(src, /disabled=\{creating \|\| !canManage\}/);
    assert.match(src, /disabled=\{busy === snap\.id \|\| !canRestore\}/);
    assert.match(src, /disabled=\{!canManage\}/);
  });
});
