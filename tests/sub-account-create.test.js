/**
 * New sub-accounts are born on the VPS: the step order of a create (src/lib/subAccountCreateModel.js), the rollback
 * switch, the Firestore copy, the browser safety net (adopt candidates), the list merge, the "no reload for a new
 * sub-account" rule (src/lib/backendFlagsModel.js needsReload), the per-sub-account callable routing
 * (src/lib/tenancyApiModel.js accountCallableTargets) and that every create path uses the one create function.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSteps, isFirestoreDefault, mirrorDocOf, adoptCandidates, mergeBorn } from '../src/lib/subAccountCreateModel.js';
import { needsReload, parseRuntimeConfig, effectiveEnv, newAccountsOnVps } from '../src/lib/backendFlagsModel.js';
import { accountCallableTargets } from '../src/lib/tenancyApiModel.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = { VITE_CRM_API_URL: '/api' };

describe('create steps', () => {
  test('no VPS -> the old callable; platform admin -> VPS id then the Firestore copy; agency owner -> Firebase copy first', () => {
    assert.deepEqual(createSteps({ vps: false }), ['firebase']);
    assert.deepEqual(createSteps({ vps: true, isPlatformAdmin: true }), ['check', 'vps', 'mirror_write']);
    assert.deepEqual(createSteps({ vps: true, isPlatformAdmin: false }), ['check', 'firebase_mirror', 'vps']);
  });
  test('new sub-accounts are on the VPS by default once the app has an API; the switch can send them back', () => {
    assert.equal(newAccountsOnVps(effectiveEnv(API, parseRuntimeConfig({ pgAccounts: [] }))), true);
    assert.equal(newAccountsOnVps(effectiveEnv(API, parseRuntimeConfig({ pgAccounts: [], defaultBackend: 'firestore' }))), false);
    assert.equal(newAccountsOnVps(effectiveEnv({}, null)), false);
    assert.equal(isFirestoreDefault({ code: 'failed-precondition', message: 'New sub-accounts are created on Firebase right now.' }), true);
    assert.equal(isFirestoreDefault({ code: 'resource-exhausted', message: 'plan' }), false);
  });
  test('the Firestore copy leaves out the answer-only keys', () => {
    assert.deepEqual(mirrorDocOf({ id: 'X', name: 'A', agency_id: 'G', onVps: true, mirrored: false, owner: { uid: 'u' }, timezone: 'Asia/Kolkata' }), { name: 'A', agency_id: 'G', timezone: 'Asia/Kolkata' });
  });
});

describe('safety net and lists', () => {
  const cfg = { pgAccounts: ['ON'], defaultBackend: 'postgres', defaultBackendSince: '2026-12-03T00:00:00Z' };
  test('adopt: created on Firebase after the switch, not on the VPS, not being deleted', () => {
    const list = [
      { id: 'ON', created_date: '2026-12-04T00:00:00Z' },
      { id: 'OLD', created_date: '2026-11-01T00:00:00Z' },
      { id: 'LATE', created_date: '2026-12-04T00:00:00Z' },
      { id: 'GOING', created_date: '2026-12-04T00:00:00Z', lifecycle_status: 'pending_deletion' },
      { id: 'TS', created_date: { seconds: Date.parse('2026-12-05T00:00:00Z') / 1000 } },
    ];
    assert.deepEqual(adoptCandidates(list, cfg), ['LATE', 'TS']);
    assert.deepEqual(adoptCandidates(list, { ...cfg, defaultBackend: 'firestore' }), []);
    assert.deepEqual(adoptCandidates(list, { ...cfg, pgAccounts: ['*'] }), []);
    assert.deepEqual(adoptCandidates(list, null), []);
  });
  test('merge: VPS-born sub-accounts without a copy are added; VPS state wins for sub-accounts on the VPS', () => {
    const fs1 = [{ id: 'A', name: 'Old name', lifecycle_status: 'active' }, { id: 'B', name: 'Firestore one' }];
    const vps = [{ id: 'A', name: 'New name', lifecycle_status: 'paused' }, { id: 'N', name: 'Born' }, { id: 'Z', name: 'Not born' }];
    const out = mergeBorn(fs1, vps, ['N'], (id) => id === 'A');
    assert.deepEqual(out.map((a) => [a.id, a.name]), [['A', 'New name'], ['B', 'Firestore one'], ['N', 'Born']]);
    assert.equal(out[0].lifecycle_status, 'paused');
  });
});

describe('open pages', () => {
  const c = (pg, born = [], extra = {}) => parseRuntimeConfig({ pgAccounts: pg, bornAccounts: born, ...extra });
  test('a new VPS-born sub-account does not reload open pages; a cutover or removal does', () => {
    assert.equal(needsReload(c(['A']), c(['A', 'NEW'], ['NEW'])), false);
    assert.equal(needsReload(c(['A']), c(['A', 'CUT'])), true, 'a cutover');
    assert.equal(needsReload(c(['A', 'B']), c(['A'])), true, 'a rollback');
    assert.equal(needsReload(c(['A']), c(['A'], [], { frozenAccounts: ['A'] })), false, 'a freeze only');
    assert.equal(needsReload(c(['A']), c(['A'], [], { platformBilling: true })), true);
    assert.equal(needsReload(c(['A']), c(['*'])), true);
    assert.equal(needsReload(null, c(['A'])), true);
  });
  test('the served config keeps the born list, default backend and switch time', () => {
    const p = parseRuntimeConfig({ pgAccounts: ['A'], bornAccounts: ['A', '*', 'bad id!'], defaultBackend: 'firestore', defaultBackendSince: '2026-12-03T00:00:00Z' });
    assert.deepEqual(p.bornAccounts, ['A']);
    assert.equal(p.defaultBackend, 'firestore');
    assert.equal(p.defaultBackendSince, '2026-12-03T00:00:00Z');
  });
});

describe('routing and create paths', () => {
  test('lifecycle and snapshot deploys name the sub-accounts they act on', () => {
    assert.deepEqual(accountCallableTargets('subAccountLifecycle', { accountId: 'S', action: 'pause' }), { ids: ['S'], mirror: true });
    assert.deepEqual(accountCallableTargets('snapshots', { action: 'deploy', targetSubAccountId: 'S' }), { ids: ['S'], mirror: false });
    assert.deepEqual(accountCallableTargets('snapshots', { action: 'deploy_many', targetSubAccountIds: ['S', 'T'] }), { ids: ['S', 'T'], mirror: false });
    assert.equal(accountCallableTargets('snapshots', { action: 'list' }), null);
    assert.equal(accountCallableTargets('listUsers', {}), null);
  });
  test('every create path goes through src/lib/subAccountCreate.js (never the Firebase callable directly)', () => {
    const files = ['src/pages/SubAccounts.jsx', 'src/pages/platform/PlatformSubAccounts.jsx', 'src/components/onboarding/OnboardingWizard.jsx'];
    for (const f of files) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      assert.ok(/from "@\/lib\/subAccountCreate"/.test(src), `${f} imports the VPS create`);
      assert.ok(!/createSubAccountApi/.test(src), `${f} no longer calls the Firebase callable`);
    }
  });
});

import { emptyWizard, withCountry, stepErrors, accountPayload, reviewRows, placeToForm, snapshotGroups, continueLabel, WIZARD_STEPS } from '../src/lib/createWizardModel.js';

describe('create wizard rules', () => {
  test('four steps; the country sets the time zone until the person picks one', () => {
    assert.deepEqual(WIZARD_STEPS.map((s) => s.label), ['Name and category', 'Business details', 'Business owner', 'Review']);
    const zoneOf = (c) => ({ Australia: 'Australia/Sydney' })[c] || '';
    const f = emptyWizard({ timezone: 'Asia/Kolkata' });
    assert.equal(withCountry(f, 'Australia', zoneOf).timezone, 'Australia/Sydney');
    assert.equal(withCountry({ ...f, timezone_touched: true }, 'Australia', zoneOf).timezone, 'Asia/Kolkata');
    assert.equal(withCountry(f, 'Atlantis', zoneOf).timezone, 'Asia/Kolkata');
  });
  test('validation per step', () => {
    assert.deepEqual(Object.keys(stepErrors('name', {})), ['name']);
    assert.deepEqual(stepErrors('name', { name: 'A' }), {});
    assert.deepEqual(Object.keys(stepErrors('details', { timezone: '', business_email: 'x' })).sort(), ['business_email', 'timezone']);
    assert.deepEqual(stepErrors('details', { timezone: 'UTC', website: 'smile.example' }), {});
    assert.deepEqual(Object.keys(stepErrors('owner', { email: 'nope' })), ['email']);
    assert.deepEqual(Object.keys(stepErrors('review', {})).sort(), ['email', 'name', 'timezone']);
  });
  test('payload: owner e-mail only when invited; empty fields left out', () => {
    const f = { ...emptyWizard({ timezone: 'America/Chicago', agencyId: 'ag1' }), name: ' Smile ', email: 'Sam@X.example', labels: ['A', 'A', ' '], owner_phone: '+1 312 555 0100' };
    const p = accountPayload(f);
    assert.equal(p.name, 'Smile');
    assert.equal(p.email, 'sam@x.example');
    assert.equal(p.owner_email, 'sam@x.example');
    assert.equal(p.rep_phone, '+1 312 555 0100');
    assert.deepEqual(p.labels, ['A']);
    assert.equal(p.agency_id, 'ag1');
    assert.equal('address' in p, false);
    assert.equal('owner_email' in accountPayload({ ...f, invite_owner: false }), false);
    assert.deepEqual(reviewRows({ name: 'Smile', timezone: 'UTC' }), [['Name', 'Smile'], ['Time zone', 'UTC'], ['Invite the owner', 'Yes, as the sub-account admin']]);
  });
  test('a Google place fills the form', () => {
    const p = placeToForm({
      name: 'Smile Dental', website: 'https://smile.example', international_phone_number: '+61 2 5550 1000', types: ['dentist', 'health', 'point_of_interest'],
      address_components: [
        { long_name: '10', types: ['street_number'] }, { long_name: 'George St', types: ['route'] }, { long_name: 'Sydney', types: ['locality'] },
        { long_name: 'New South Wales', short_name: 'NSW', types: ['administrative_area_level_1'] }, { long_name: '2000', types: ['postal_code'] },
        { long_name: 'Australia', short_name: 'AU', types: ['country'] },
      ],
    });
    assert.deepEqual(p, { name: 'Smile Dental', address: '10 George St', city: 'Sydney', state: 'New South Wales', postal_code: '2000', country: 'Australia', country_code: 'AU', phone: '+61 2 5550 1000', website: 'https://smile.example', business_niche: 'Dentist' });
  });
  test('snapshots: mine, imported, the library by industry', () => {
    const g = snapshotGroups([{ id: 'a', name: 'Mine' }, { id: 'b', imported_from: 'x' }, { id: 'c', is_prebuilt: true, category: 'Health' }, { name: 'no id' }]);
    assert.deepEqual([g.mine.map((s) => s.id), g.imported.map((s) => s.id), Object.keys(g.library)], [['a'], ['b'], ['Health']]);
    assert.equal(continueLabel(null), 'Continue with a blank account');
    assert.equal(continueLabel({ name: 'Dental' }), 'Continue with Dental');
  });
});

describe('fixes from the live test', () => {
  test('the chosen agency is checked and shown on Review', () => {
    assert.deepEqual(Object.keys(stepErrors('agency', { agency_id: '' })), ['agency_id']);
    assert.deepEqual(stepErrors('agency', { agency_id: 'sagar' }), {});
    assert.deepEqual(reviewRows({ name: 'X', timezone: 'UTC' }, { agencyName: "Sagar's Agency" })[0], ['Agency', "Sagar's Agency"]);
    assert.equal(reviewRows({ name: 'X' })[0][0], 'Name', 'no agency row for agency owners');
  });
});
