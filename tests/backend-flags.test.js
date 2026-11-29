/**
 * One backend switch for every module (src/lib/backendFlagsModel.js + backendEnv.js): Firestore by default, and a
 * sub-account put on PostgreSQL moves ALL modules at once (one pgAccounts list, served at runtime by the API).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { effectiveEnv, parseRuntimeConfig, buildTimeConfig, sameConfig, isFrozen, MODULES } from '../src/lib/backendFlagsModel.js';
import { contactsBackendFor } from '../src/lib/contactsApiModel.js';
import { conversationsBackendFor } from '../src/lib/conversationsApiModel.js';
import { opportunitiesBackendFor } from '../src/lib/opportunitiesApiModel.js';
import { workflowsBackendFor } from '../src/lib/workflowsApiModel.js';
import { calendarsBackendFor, tokenBackend } from '../src/lib/calendarsApiModel.js';
import { marketingBackendFor } from '../src/lib/marketingApiModel.js';
import { sitesBackendFor, membershipsBackendFor } from '../src/lib/sitesApiModel.js';
import { billingBackendFor } from '../src/lib/billingApiModel.js';
import { appsBackendFor } from '../src/lib/appsApiModel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = { VITE_CRM_API_URL: 'https://vps.example/api' };
const every = (accountId, env) => ({
  contacts: contactsBackendFor(accountId, env),
  conversations: conversationsBackendFor(accountId, env),
  opportunities: opportunitiesBackendFor(accountId, env),
  workflows: workflowsBackendFor(accountId, env),
  calendars: calendarsBackendFor(accountId, env),
  marketing: marketingBackendFor(accountId, env),
  sites: sitesBackendFor(accountId, env),
  memberships: membershipsBackendFor(accountId, env),
  payments: billingBackendFor('paymentsHub', { accountId }, env),
  documents: appsBackendFor('documents', accountId, env),
  reputation: appsBackendFor('reputation', accountId, env),
  livechat: appsBackendFor('livechat', accountId, env),
  ai: appsBackendFor('ai', accountId, env),
  whatsapp: appsBackendFor('whatsapp', accountId, env),
  meta: appsBackendFor('meta', accountId, env),
  social: appsBackendFor('social', accountId, env),
});
const all = (v) => Object.fromEntries(Object.keys(every('x', {})).map((k) => [k, v]));

describe('backend switch', () => {
  test('default: every module on Firestore (no API, no list, an empty runtime list)', () => {
    for (const env of [effectiveEnv({}), effectiveEnv(API), effectiveEnv(API, parseRuntimeConfig({ pgAccounts: [] }))]) {
      assert.deepEqual(every('ACC1', env), all('firestore'));
      assert.equal(billingBackendFor('billing', {}, env), 'firestore');
      assert.equal(tokenBackend(env), 'firestore');
    }
  });

  test('the old per-module flags can no longer move one module alone', () => {
    const env = effectiveEnv({ ...API, VITE_CONTACTS_BACKEND: 'postgres', VITE_CONVERSATIONS_BACKEND: 'postgres', VITE_CONVERSATIONS_PG_ACCOUNTS: 'ACC1' });
    assert.deepEqual(every('ACC1', env), all('firestore'));
  });

  test('a listed sub-account moves ALL modules; others stay on Firestore', () => {
    const env = effectiveEnv(API, parseRuntimeConfig({ pgAccounts: ['ACC1', 'ACC2'] }));
    assert.deepEqual(every('ACC1', env), all('postgres'));
    assert.deepEqual(every('ACC2', env), all('postgres'));
    assert.deepEqual(every('OTHER', env), all('firestore'));
    // no sub-account (public signing page / widgets): the apps modules try the VPS first, the rest stay on Firestore
    assert.equal(contactsBackendFor(null, env), 'firestore');
    assert.equal(tokenBackend(env), 'both');
    for (const m of MODULES) assert.equal(env[`VITE_${m}_PG_ACCOUNTS`], 'ACC1,ACC2', m);
  });

  test('"*" = every sub-account; build-time VITE_PG_ACCOUNTS when the API has not answered; runtime wins', () => {
    assert.deepEqual(every('ANY', effectiveEnv(API, parseRuntimeConfig({ pgAccounts: ['*'] }))), all('postgres'));
    assert.equal(tokenBackend(effectiveEnv(API, parseRuntimeConfig({ pgAccounts: ['*'] }))), 'postgres');
    const build = { ...API, VITE_PG_ACCOUNTS: 'B1' };
    assert.deepEqual(every('B1', effectiveEnv(build)), all('postgres'));
    assert.deepEqual(every('B1', effectiveEnv(build, parseRuntimeConfig({ pgAccounts: ['R1'] }))), all('firestore'));
    assert.deepEqual(every('R1', effectiveEnv(build, parseRuntimeConfig({ pgAccounts: ['R1'] }))), all('postgres'));
    assert.deepEqual(buildTimeConfig({ VITE_PG_ACCOUNTS: ' a , bad id!, b ' }).pgAccounts, ['a', 'b']);
  });

  test('platform billing has its own switch (not flipped by the first sub-account cutover)', () => {
    assert.equal(billingBackendFor('billing', {}, effectiveEnv(API, parseRuntimeConfig({ pgAccounts: ['ACC1'] }))), 'firestore');
    assert.equal(billingBackendFor('access', {}, effectiveEnv(API, parseRuntimeConfig({ pgAccounts: [], platformBilling: true }))), 'postgres');
  });

  test('freeze list and change detection', () => {
    const a = parseRuntimeConfig({ pgAccounts: ['A'], frozenAccounts: ['A'] });
    assert.equal(isFrozen('A', effectiveEnv(API, a)), true);
    assert.equal(isFrozen('B', effectiveEnv(API, a)), false);
    assert.equal(sameConfig(a, parseRuntimeConfig({ pgAccounts: ['A'], frozenAccounts: ['A'] })), true);
    assert.equal(sameConfig(a, parseRuntimeConfig({ pgAccounts: ['A'], frozenAccounts: [] })), false);
    assert.equal(parseRuntimeConfig({ nope: true }), null);
  });

  test('every module client reads the one switch (backendEnv), never import.meta.env directly', () => {
    const libs = fs.readdirSync(path.join(ROOT, 'src/lib')).filter((f) => /Api\.js$/.test(f));
    const offenders = [];
    for (const f of libs) {
      const src = fs.readFileSync(path.join(ROOT, 'src/lib', f), 'utf8');
      if (!/BackendFor\(|tokenBackend\(/.test(src)) continue;
      // a module that derives a backend from its own copy of import.meta.env (const env = import.meta.env) bypasses the switch
      if (/const env = import\.meta\.env/.test(src) && /BackendFor\(|CallableRoute\(|tokenBackend\(/.test(src) && !/tenancyApi\.js$/.test(file)) offenders.push(path.relative(ROOT, file));
      if (/BackendFor\([^)]*import\.meta\.env/.test(src) || /const env = import\.meta\.env/.test(src) || !/backendEnv/.test(src)) offenders.push(f);
    }
    const all = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? all(path.join(dir, d.name)) : /\.(js|jsx)$/.test(d.name) ? [path.join(dir, d.name)] : []));
    for (const file of all(path.join(ROOT, 'src'))) {
      const src = fs.readFileSync(file, 'utf8');
      if (/BackendFor\([^)]*import\.meta\.env/.test(src) || /tokenBackend\(\s*import\.meta\.env/.test(src) || /CallableRoute\([^)]*import\.meta\.env/.test(src)) offenders.push(path.relative(ROOT, file));
    }
    assert.deepEqual(offenders, []);
  });
});
