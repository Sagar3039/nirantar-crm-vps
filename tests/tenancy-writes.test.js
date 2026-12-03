/**
 * Sub-account settings / own profile / agency edits for VPS sub-accounts (src/lib/tenancyWritesModel.js,
 * src/lib/tenancyWrites.js, docs/vps/FIRESTORE_LEFTOVERS.md "SubAccount settings"): where they go, how a Firestore
 * update becomes the VPS body, the reconcile diff, and a guard that no page writes SubAccount / Users / Agency
 * documents around src/lib/tenancyWrites.js.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  subAccountRoute, platformRoute, toSettingsBody, mergeToPaths, keepRecordingSettings, withRecordingKept, mirrorWarning,
  diffDocs, newerSide, changedFields, normalizeValue, REMOVE_KEY,
} from '../src/lib/tenancyWritesModel.js';
import { keepRecordingSettings as fromVersionHistory } from '../src/utils/versionHistory.js';

const API = { VITE_CRM_API_URL: 'https://vps.example/api' };
const vpsEnv = { ...API, VITE_CONTACTS_BACKEND: 'postgres', VITE_CONTACTS_PG_ACCOUNTS: 'S_VPS' };

describe('routes', () => {
  it('a VPS sub-account: the VPS first, then the Firestore copy; others: Firestore only', () => {
    assert.equal(subAccountRoute('S_VPS', vpsEnv), 'vps+firestore');
    assert.equal(subAccountRoute('S_FB', vpsEnv), 'firestore');
    assert.equal(subAccountRoute('S_VPS', {}), 'firestore');
    assert.equal(subAccountRoute(null, vpsEnv), 'firestore');
  });
  it('the platform-wide tenancy switch moves everything to the VPS only', () => {
    const env = { ...vpsEnv, VITE_TENANCY_BACKEND: 'postgres' };
    assert.equal(subAccountRoute('S_FB', env), 'vps');
    assert.equal(platformRoute(env), 'vps');
  });
  it('profiles and agencies are mirrored once the app runs against the VPS', () => {
    assert.equal(platformRoute(vpsEnv), 'vps+firestore');
    assert.equal(platformRoute({}), 'firestore');
    assert.equal(platformRoute({ VITE_CONTACTS_BACKEND: 'postgres' }), 'firestore', 'no API, no VPS');
  });
});

describe('Firestore update -> VPS settings body', () => {
  const kind = (v) => (v && v.__sentinel) || null;
  it('dotted paths stay, deleteField -> __remove, serverTimestamp -> now, id dropped, undefined skipped', () => {
    const body = toSettingsBody({
      id: 'x', name: 'N', 'settings.voicemail_message': 'hi', website: { __sentinel: 'deleteField' },
      stamped: { __sentinel: 'serverTimestamp' }, skip: undefined,
    }, { kind, now: () => '2026-12-01T00:00:00.000Z' });
    assert.deepEqual(body, { name: 'N', 'settings.voicemail_message': 'hi', stamped: '2026-12-01T00:00:00.000Z', [REMOVE_KEY]: ['website'] });
  });
  it('Timestamp values become ISO strings', () => {
    const ts = { __sentinel: 'timestamp', toDate: () => new Date('2026-11-20T10:00:00Z') };
    assert.deepEqual(toSettingsBody({ created_date: ts }, { kind }), { created_date: '2026-11-20T10:00:00.000Z' });
  });
  it('other sentinels (arrayUnion, increment) are refused instead of being sent as objects', () => {
    assert.throws(() => toSettingsBody({ tags: { __sentinel: 'arrayUnion' } }, { kind }), /arrayUnion/);
  });
  it('setDoc merge -> dotted leaves (maps deep-merge like Firestore), odd keys keep their map whole', () => {
    assert.deepEqual(mergeToPaths({ a: 1, company_settings: { basic: { name: 'X' }, address: { city: 'Y' } }, empty: {}, list: [1, { b: 2 }] }),
      { a: 1, 'company_settings.basic.name': 'X', 'company_settings.address.city': 'Y', empty: {}, list: [1, { b: 2 }] });
    assert.deepEqual(mergeToPaths({ notifications: { 'a.b': true } }), { notifications: { 'a.b': true } });
  });
});

describe('call-recording keys stay as each side stores them', () => {
  it('keepRecordingSettings copies the stored keys and drops new ones', () => {
    const next = keepRecordingSettings({ a: 1, call_recording_mode: 'all' }, { call_recording_notice: true });
    assert.deepEqual(next, { a: 1, call_recording_notice: true });
    assert.equal(keepRecordingSettings('x', {}), 'x');
  });
  it('versionHistory re-exports the same function', () => {
    assert.equal(fromVersionHistory, keepRecordingSettings);
  });
  it('withRecordingKept only touches updates that write the whole settings map', () => {
    assert.deepEqual(withRecordingKept({ name: 'x' }, { call_recording_mode: 'all' }), { name: 'x' });
    assert.deepEqual(withRecordingKept({ settings: { x: 1 } }, { call_recording_mode: 'all' }), { settings: { x: 1, call_recording_mode: 'all' } });
  });
});

describe('forms that hold a whole row send only what changed to a VPS sub-account', () => {
  it('changedFields compares timestamps by instant and skips id', () => {
    const original = { id: 'S', name: 'A', created_date: '2026-11-20T10:00:00Z', settings: { b: 1, a: 2 } };
    assert.deepEqual(changedFields(original, { id: 'S', name: 'A', created_date: '2026-11-20T10:00:00.000Z', settings: { a: 2, b: 1 } }), {});
    assert.deepEqual(changedFields(original, { name: 'B', timezone: 'Asia/Kolkata' }), { name: 'B', timezone: 'Asia/Kolkata' });
  });
});

describe('reconcile diff (migration/importer/reconcile-tenancy.mjs)', () => {
  it('absent / null / "" are equal; e-mails compare lower-cased; timestamps by instant; updated_at ignored', () => {
    const fs = { name: 'A', city: '', email: 'Owner@X.test', created_date: { seconds: 1764000000, nanoseconds: 0 }, updated_at: '2026-01-01T00:00:00Z', tags: ['a'] };
    const vps = { name: 'A', email: 'owner@x.test', created_date: new Date(1764000000 * 1000).toISOString(), updated_at: '2026-02-01T00:00:00Z', tags: ['a'] };
    assert.deepEqual(diffDocs(fs, vps), []);
  });
  it('lists every differing field with both values', () => {
    const d = diffDocs({ timezone: 'Asia/Kolkata', settings: { x: 1 } }, { timezone: 'UTC', settings: { x: 2 }, extra: true });
    assert.deepEqual(d.map((x) => x.field), ['extra', 'settings', 'timezone']);
    assert.deepEqual(d.find((x) => x.field === 'timezone'), { field: 'timezone', firestore: 'Asia/Kolkata', vps: 'UTC' });
  });
  it('newerSide reads updated_at', () => {
    assert.equal(newerSide({ updated_at: '2026-01-02T00:00:00Z' }, { updated_at: '2026-01-01T00:00:00Z' }), 'firestore');
    assert.equal(newerSide({ updated_at: '2026-01-01T00:00:00Z' }, { updated_at: '2026-01-01T00:00:00.000Z' }), 'same');
    assert.equal(newerSide({}, { updated_at: '2026-01-01T00:00:00Z' }), 'unknown');
  });
  it('normalizeValue sorts map keys', () => {
    assert.equal(JSON.stringify(normalizeValue({ b: 1, a: { d: 1, c: 2 } })), '{"a":{"c":2,"d":1},"b":1}');
  });
  it('mirrorWarning says the edit is saved and what lags', () => {
    assert.match(mirrorWarning('Business information', { code: 'permission-denied' }), /^Business information saved\. .*Firebase refused/);
  });
});

/* ---- guard: tenancy documents are written through src/lib/tenancyWrites.js -------------------------------------- */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(jsx?|mjs)$/.test(name)) out.push(p);
  }
  return out;
}
/** file -> why it may still write SubAccount / Users / Agency directly in Firestore. */
const DIRECT_OK = {
  'src/lib/tenancyWrites.js': 'the switch itself',
  'src/lib/subAccountCreate.js': 'creates the Firestore COPY of a sub-account the VPS just created (platform admins; firestore.rules create rule)',
  'src/components/onboarding/OnboardingWizard.jsx': 'first-run onboarding: a brand-new sub-account / agency starts on Firebase',
  'src/components/settings/AgencyPhoneIntegration.jsx': 'links orphan sub-accounts (no agency_id) to the agency: never a VPS sub-account',
  'src/components/pipeline/card/useCardConfig.js': 'Users card layout: a browser-only preference the VPS never reads',
  'src/components/theme/ThemeToggle.jsx': 'Users theme: browser-only preference',
  'src/components/settings/subaccount/shell.jsx': 'Users dismissed announcements: browser-only preference',
  'src/lib/useConversationState.js': 'Users conversation_prefs: browser-only preference (inbox filters)',
  'src/utils/versionHistory.js': 'its local _updateDoc serves Firebase sub-accounts; VPS sub-accounts go through writeSubAccount',
};

describe('SubAccount / Users / Agency writes go through src/lib/tenancyWrites.js', () => {
  const files = walk(path.join(ROOT, 'src')).map((p) => ({ file: path.relative(ROOT, p).split(path.sep).join('/'), text: readFileSync(p, 'utf8') }));
  const DIRECT = /(updateDoc|setDoc)\(\s*doc\(\s*db\s*,\s*["'](SubAccount|Users|Agency)["']/;
  it('no page writes those documents directly (except the reviewed ones)', () => {
    const bad = files.filter((f) => DIRECT.test(f.text) && !DIRECT_OK[f.file]).map((f) => f.file);
    assert.deepEqual(bad, [], 'use writeSubAccount / writeOwnProfile / writeAgency (src/lib/tenancyWrites.js)');
  });
  it('the settings writers use the switch', () => {
    for (const f of ['src/components/settings/BasicDetailsTab.jsx', 'src/components/settings/TagsManager.jsx', 'src/components/settings/subaccount/api.js',
      'src/lib/googleCalendarService.js', 'src/lib/firestoreCrud.js', 'src/pages/SubAccounts.jsx', 'src/pages/platform/PlatformSubAccounts.jsx',
      'src/pages/Settings.jsx', 'src/components/notifications/NotificationPreferences.jsx', 'src/lib/agencyApi.js',
      'src/components/settings/AgencyCompanySettings.jsx', 'src/components/settings/agency/MobileAppSettings.jsx', 'src/lib/AuthContext.jsx']) {
      const hit = files.find((x) => x.file === f);
      assert.ok(hit, f);
      assert.match(hit.text, /@\/lib\/tenancyWrites/, `${f} should import src/lib/tenancyWrites.js`);
    }
  });
  it('the shell re-reads a VPS sub-account when it changes (SSE)', () => {
    const shell = files.find((x) => x.file === 'src/components/SubAccountLayout.jsx');
    assert.match(shell.text, /watchSubAccount\(/);
    const lib = files.find((x) => x.file === 'src/lib/tenancyWrites.js');
    assert.match(lib.text, /entity_type !== "sub_account"/);
  });
});
