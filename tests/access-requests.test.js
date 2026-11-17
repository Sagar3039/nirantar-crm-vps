// Run with: node --test tests/access-requests.test.js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  grantTarget, initialsOf, isGrantableKey, requestAction, requestLabel, requestWording, sortRequests, staffFocusTarget,
  toMillis, whenLabel,
} from '../src/components/access/accessRequestUtils.js';
import { MODULE_PERMISSIONS_CONFIG } from '../src/lib/permissions.js';

const M = MODULE_PERMISSIONS_CONFIG;

describe('access request helpers', () => {
  it('only staff permissions from MODULE_PERMISSIONS_CONFIG are one-click grantable', () => {
    assert.deepEqual(grantTarget('payments', M), { moduleId: 'payments', subPermissionId: null });
    assert.deepEqual(grantTarget('contacts:export_contacts', M), { moduleId: 'contacts', subPermissionId: 'export_contacts' });
    assert.equal(isGrantableKey('contacts:export_contacts', M), true);
    for (const key of ['settings:billing', 'settings:my-staff', 'agency:/snapshots', 'module:payments',
      'feature:api_access', 'billing:*', 'contacts:nope', 'nope', '', null, 'contacts:export_contacts:x']) {
      assert.equal(isGrantableKey(key, M), false, String(key));
    }
    assert.equal(isGrantableKey('payments', []), false);
  });

  it('picks the action by kind and key', () => {
    assert.equal(requestAction({ kind: 'role', key: 'payments' }, M), 'grant');
    assert.equal(requestAction({ kind: 'role', key: 'recordings' }, M), 'grant');
    assert.deepEqual(grantTarget('recordings', M), { moduleId: 'calling', subPermissionId: 'recordings' });
    assert.equal(requestAction({ kind: 'role', key: 'settings:audit-logs' }, M), 'staff');
    assert.equal(requestAction({ kind: 'role', key: 'agency:/reselling' }, M), 'staff');
    assert.equal(requestAction({ kind: 'plan', key: 'payments' }, M), 'billing');
    assert.equal(requestAction({ kind: 'plan', key: 'feature:snapshots' }, M), 'billing');
  });

  it('says "access" for role requests and "upgrade" for plan requests', () => {
    assert.deepEqual(requestWording({ kind: 'role' }), { badge: 'Access', tone: 'blue', verb: 'asked for access to' });
    assert.deepEqual(requestWording({ kind: 'plan' }), { badge: 'Upgrade', tone: 'amber', verb: 'asked to upgrade for' });
    assert.equal(requestWording({}).badge, 'Access');
  });

  it('labels: the sent label first, then something readable from the key', () => {
    assert.equal(requestLabel({ label: ' Payments ', key: 'x' }, M), 'Payments');
    assert.equal(requestLabel({ key: 'contacts:export_contacts' }, M), 'Export contacts to CSV');
    assert.equal(requestLabel({ key: 'recordings' }, M), 'Call recordings');
    assert.equal(requestLabel({ key: 'settings:audit-logs' }, M), 'Audit logs');
    assert.equal(requestLabel({ key: 'feature:api_access' }, M), 'Api access');
    assert.equal(requestLabel({}, M), 'a locked feature');
    assert.ok(requestLabel({ key: 'payments' }, M).length > 0);
    // A grantable key is always named by what "Grant access" really switches on, never by the requester's label.
    assert.equal(requestLabel({ label: 'View contacts', key: 'contacts:export_contacts' }, M), 'Export contacts to CSV');
  });

  it('staff editor focus: the module card, "calling" for recordings, the role picker otherwise', () => {
    assert.equal(staffFocusTarget('payments', M), 'payments');
    assert.equal(staffFocusTarget('contacts:export_contacts', M), 'contacts');
    assert.equal(staffFocusTarget('recordings', M), 'calling');
    assert.equal(staffFocusTarget('settings:my-staff', M), null);
  });

  it('time: millis from strings / Timestamps, relative wording, newest first', () => {
    const now = Date.parse('2026-11-18T12:00:00.000Z');
    assert.equal(toMillis('2026-11-18T11:00:00.000Z'), now - 3600e3);
    assert.equal(toMillis({ toMillis: () => 42 }), 42);
    assert.equal(toMillis({ seconds: 2, nanoseconds: 0 }), 2000);
    assert.equal(toMillis('garbage'), 0);
    assert.equal(whenLabel(now - 20e3, now), 'just now');
    assert.equal(whenLabel(now - 5 * 60e3, now), '5 min ago');
    assert.equal(whenLabel(now - 3 * 3600e3, now), '3 h ago');
    assert.equal(whenLabel(now - 30 * 3600e3, now), 'yesterday');
    assert.equal(whenLabel(now - 4 * 86400e3, now), '4 days ago');
    assert.equal(whenLabel(null, now), '');
    const list = [
      { id: 'a', created_at: '2026-11-17T00:00:00.000Z' },
      { id: 'b', created_at: '2026-11-18T00:00:00.000Z' },
      { id: 'c' },
    ];
    assert.deepEqual(sortRequests(list).map((r) => r.id), ['b', 'a', 'c']);
    assert.deepEqual(list.map((r) => r.id), ['a', 'b', 'c'], 'does not mutate');
  });

  it('initials', () => {
    assert.equal(initialsOf('Pat Doe'), 'PD');
    assert.equal(initialsOf('ann.lee@acme.test'), 'AL');
    assert.equal(initialsOf(''), '?');
  });
});
