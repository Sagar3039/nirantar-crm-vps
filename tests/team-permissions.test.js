/**
 * Team / My Staff permission toggles on the client (docs/audit/TEAM_PERMISSIONS_2026-11-22.md):
 *  - every My Staff checkbox is read by some check (toggles nobody enforced were removed);
 *  - the agency Team page's legacy keys are read when the My Staff box was never stored;
 *  - the per-sub-account map wins per module, like guard.moduleMapFor and firestore.rules;
 *  - the client mirrors of the server alias tables stay in step.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  MODULE_PERMISSIONS_CONFIG, SUB_ALIASES, EXPLICIT_GRANT_SUBS, canPerform, hasSubPermission, getScopedUser, storedBoxValue,
} from '../src/lib/permissions.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const staff = (permissions, extra = {}) => ({ uid: 'u1', role: 'staff', isStaff: true, agency_id: 'A', permissions, ...extra });

test('only enforceable toggles are offered in My Staff', () => {
  const ids = MODULE_PERMISSIONS_CONFIG.map((m) => m.id);
  for (const gone of ['audit_logs', 'account_settings', 'ai_studio', 'blogs', 'certificates', 'communities']) assert.ok(!ids.includes(gone), gone);
  assert.deepEqual(MODULE_PERMISSIONS_CONFIG.find((m) => m.id === 'ai_agents').subPermissions.map((s) => s.id), ['manage_agents']);
  // the server's access-request mirror lists exactly the same boxes
  const server = read('functions/src/access/requestAccess.js');
  for (const m of MODULE_PERMISSIONS_CONFIG) for (const sp of m.subPermissions) assert.match(server, new RegExp(`\\b${sp.id}:`), sp.id);
  assert.doesNotMatch(server, /\b(manage_voice|view_goals|edit_profile|manage_staff|write_posts|issue_cert|moderate_posts|view_logs):/);
});

test('Team page legacy keys are read when the My Staff box was never stored', () => {
  assert.equal(hasSubPermission(staff({ contacts: { export_import: false } }), 'contacts', 'export_contacts'), false);
  assert.equal(hasSubPermission(staff({ contacts: { export_import: false } }), 'contacts', 'bulk_actions'), false);
  assert.equal(hasSubPermission(staff({ conversations: { send: false } }), 'conversations', 'send_email'), false);
  assert.equal(hasSubPermission(staff({ calling: { make_calls: false } }), 'conversations', 'make_calls'), false);
  assert.equal(canPerform(staff({ calendars: { book: false } }), 'calendars', 'create'), false);
  assert.equal(canPerform(staff({ opportunities: { edit: false } }), 'opportunities', 'create'), false);
  assert.equal(canPerform(staff({ contacts: { delete: true } }), 'contacts', 'delete'), true);
  // the box wins over the legacy key
  assert.equal(hasSubPermission(staff({ contacts: { export_import: false, export_contacts: true } }), 'contacts', 'export_contacts'), true);
});

test('destructive boxes never stored are not allowed (as the rules always required); others default on', () => {
  assert.equal(canPerform(staff({}), 'contacts', 'delete'), false);
  assert.equal(canPerform(staff({}), 'opportunities', 'delete'), false);
  assert.equal(canPerform(staff({}), 'contacts', 'edit'), true);
  assert.equal(canPerform({ ...staff({}), isSubAccountAdmin: true }, 'contacts', 'delete'), true, 'admins first');
});

test('the per-sub-account map wins per module; the account-wide map covers the rest', () => {
  const user = staff({ contacts: { export_import: false }, conversations: { send: false } }, {
    subaccount_access: { S1: { role: 'staff', permissions: { contacts: { enabled: true, export_contacts: true } } } },
  });
  const scoped = getScopedUser(user, 'S1');
  assert.equal(hasSubPermission(scoped, 'contacts', 'export_contacts'), true);
  assert.equal(hasSubPermission(scoped, 'conversations', 'send_sms'), false);
});

test('the My Staff editor shows what is enforced for people set up on the Team page', () => {
  assert.equal(storedBoxValue({ delete: false }, 'contacts', 'delete_contacts'), false);
  assert.equal(storedBoxValue({ export_import: false }, 'contacts', 'bulk_actions'), false);
  assert.equal(storedBoxValue(undefined, 'contacts', 'delete_contacts'), false);
  assert.equal(storedBoxValue(undefined, 'contacts', 'view_contacts'), true);
  assert.match(read('src/components/settings/SubAccountStaffManager.jsx'), /storedBoxValue\(existingPerms\[m\.id\], m\.id, sp\.id\)/);
});

test('client alias tables match the server (guard.js)', () => {
  const require = createRequire(import.meta.url);
  const Module = require('node:module');
  const origLoad = Module._load;
  // guard.js pulls firebase-functions and the admin SDK; only its pure tables are needed here.
  Module._load = function load(request, parent, isMain) {
    if (request === 'firebase-functions/v2/https') return { HttpsError: class extends Error {} };
    if (/[\\/]admin(\.js)?$/.test(request) || request === './admin') return { db: {} };
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    const guard = require('../functions/src/lib/guard.js');
    assert.deepEqual(JSON.parse(JSON.stringify(guard.SUB_ALIASES)), JSON.parse(JSON.stringify(SUB_ALIASES)));
    assert.deepEqual([...guard.EXPLICIT_GRANT_SUBS].sort(), [...EXPLICIT_GRANT_SUBS].sort());
  } finally {
    Module._load = origLoad;
  }
});

test('Settings tabs open by the Account Tools box the rules check', async () => {
  const locks = read('src/components/access/SubAccountLocks.js');
  assert.match(locks, /"custom-fields": \{\s+who: "account_tools",\s+sub: "custom_fields"/);
  assert.match(locks, /domains: \{\s+who: "account_tools",\s+sub: "domains"/);
  const rules = read('firestore.rules');
  assert.match(rules, /staffBoxAllows\(resource\.data, 'account_tools', 'custom_fields', true\)/);
  // custom fields are created by the customSchema callable, behind the same box
  assert.match(read('functions/src/customSchema/api.js'), /guard\.staffBoxGranted\(profile, accountId, "account_tools", "custom_fields"\)/);
  assert.match(rules, /staffBoxAllows\(request\.resource\.data, 'account_tools', 'domains', false\)/);
});

test('Team page: no toggle nobody reads', () => {
  const team = read('src/pages/Team.jsx');
  assert.doesNotMatch(team, /receive_calls/);
  assert.match(team, /\{ key: "edit" \}/);
  const en = JSON.parse(read('src/i18n/resources/en/pages/team.json'));
  assert.equal(en.perm.marketing.edit.label, 'Edit & Send Campaigns');
  assert.equal(en.perm.calling.receive_calls, undefined);
});
