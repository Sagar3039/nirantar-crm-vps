/**
 * Who counts as an admin inside a sub-account, on the client side, and which SubAccount fields staff may still write:
 *  - an agency owner is unrestricted in their OWN agency's sub-accounts, and a member like any other in a sub-account
 *    of another agency they were invited to (as functions/src/lib/guard.js isAdminOf / staffCan);
 *  - recording control lets admins through before the viewer / make_calls checks;
 *  - firestore.rules lets staff change only the SubAccount fields the screens open to them write.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canPerform, hasSubPermission, isModuleEnabled, getScopedUser, isAgencyOwnerHere } from '../src/lib/permissions.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const owner = (extra = {}) => ({ uid: 'o1', role: 'agency_owner', isAgencyOwner: true, agency_id: 'A', permissions: {}, subaccount_access: {}, ...extra });
const staffOff = { conversations: { enabled: true, send_sms: false }, contacts: { enabled: false } };

test('an agency owner is unrestricted in their own agency\'s sub-accounts', () => {
  const user = getScopedUser(owner({ permissions: staffOff }), 'S1');
  assert.equal(isAgencyOwnerHere(user), true);
  assert.equal(hasSubPermission(user, 'conversations', 'send_sms'), true);
  assert.equal(isModuleEnabled(user, 'contacts'), true);
  assert.equal(canPerform(user, 'contacts', 'delete'), true);
  // A stale entry for one of their own sub-accounts does not hold them back once the SubAccount doc is known.
  const stale = getScopedUser(owner({ subaccount_access: { S1: { role: 'viewer' } } }), 'S1', { agency_id: 'A' });
  assert.equal(canPerform(stale, 'contacts', 'delete'), true);
});

test('in another agency\'s sub-account an agency owner gets the role and permissions recorded there', () => {
  const invited = owner({ subaccount_access: { S9: { role: 'staff', permissions: staffOff } } });
  for (const user of [getScopedUser(invited, 'S9'), getScopedUser(invited, 'S9', { agency_id: 'B' })]) {
    assert.equal(isAgencyOwnerHere(user), false);
    assert.equal(hasSubPermission(user, 'conversations', 'send_sms'), false);
    assert.equal(isModuleEnabled(user, 'contacts'), false);
    assert.equal(hasSubPermission(user, 'conversations', 'send_email'), true);
  }
  const viewer = getScopedUser(owner({ subaccount_access: { S9: { role: 'viewer' } } }), 'S9', { agency_id: 'B' });
  assert.equal(canPerform(viewer, 'contacts', 'create'), false);
  // Their own agency's sub-accounts are untouched by that entry.
  assert.equal(canPerform(getScopedUser(invited, 'S1'), 'contacts', 'delete'), true);
});

test('platform admins and sub-account admins stay unrestricted; staff follow their checkboxes', () => {
  assert.equal(canPerform({ isPlatformAdmin: true }, 'contacts', 'delete'), true);
  const admin = getScopedUser({ role: 'staff', isStaff: true, subaccount_access: { S1: { role: 'sub_account_admin', permissions: staffOff } } }, 'S1');
  assert.equal(hasSubPermission(admin, 'conversations', 'send_sms'), true);
  const staff = getScopedUser({ role: 'staff', isStaff: true, subaccount_access: { S1: { role: 'staff', permissions: staffOff } } }, 'S1');
  assert.equal(hasSubPermission(staff, 'conversations', 'send_sms'), false);
});

test('recording control: admins before the viewer / make_calls checks, agency owners only in their own agency', () => {
  const src = read('src/lib/recordingService.js');
  assert.match(src, /const isAdminRole = \(user\) => Boolean\(user\?\.isPlatformAdmin \|\| isAgencyOwnerHere\(user\) \|\| user\?\.isSubAccountAdmin\);/);
  const fn = src.slice(src.indexOf('export function canControlRecording'), src.indexOf('// ---- Recording control during a call'));
  assert.ok(fn.indexOf('isAdminRole(user)') > 0 && fn.indexOf('isAdminRole(user)') < fn.indexOf('user.isViewer'), 'admin bypass comes first');
});

test('firestore.rules: staff may write only the SubAccount fields of the screens open to them', () => {
  const rules = read('firestore.rules');
  const body = rules.slice(rules.indexOf('function staffEditableSubAccountFields()'));
  const list = body.slice(body.indexOf('['), body.indexOf(']') + 1);
  const fields = JSON.parse(list.replace(/'/g, '"'));
  // Admin-only settings (SETTINGS_TAB_ACCESS "admin") and anything deciding access or ownership: never for staff.
  for (const f of ['external_tracking', 'compliance', 'scoring_rules', 'integrations', 'settings', 'owner_email', 'owner_uid', 'agency_id', 'saas_plan_id']) {
    assert.ok(!fields.includes(f), `${f} must stay admin-only`);
  }
  // What the staff-facing screens write keeps working for them.
  const written = new Set();
  for (const rel of ['src/components/settings/BasicDetailsTab.jsx', 'src/components/settings/TagsManager.jsx', 'src/lib/googleCalendarService.js', 'src/components/settings/subaccount/PipelinesSettings.jsx']) {
    const src = read(rel);
    for (const m of src.matchAll(/updateDoc\(doc\(db, "SubAccount", \w+\), \{([\s\S]*?)\}\);/g)) {
      for (const k of m[1].matchAll(/^\s*([a-z_]+):/gm)) written.add(k[1]);
    }
    for (const m of src.matchAll(/saveSubAccountFields\(accountId, \{ "?([a-z_]+)/g)) written.add(m[1]);
    for (const m of src.matchAll(/const payload = \{([\s\S]*?)\};/g)) {
      for (const k of m[1].matchAll(/^\s*([a-z_]+):/gm)) written.add(k[1]);
    }
  }
  written.add('general_settings').add('deduplication_settings'); // BasicDetailsTab autoSaveGroup([field])
  assert.ok(written.size > 20, `found ${written.size} written fields`);
  for (const f of written) assert.ok(fields.includes(f), `${f} is written by a staff-facing screen but not allowed for staff`);
});
