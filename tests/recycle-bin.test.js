/**
 * Contacts > Recycle Bin, browser side (src/lib/recycleBinModel.js): who deleted a row, the time it has left, sending
 * big selections in parts, the toast after a restore, and when a bulk delete can be undone from the Bulk Actions log.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/lib/recycleBinModel.js';

describe('Recycle Bin rows', () => {
  it('says who deleted a contact', () => {
    assert.equal(M.deletedByLabel({ via: 'manual', deleted_by: 'Priya' }), 'Priya');
    assert.equal(M.deletedByLabel({ via: 'bulk', bulk_action_title: 'Delete 300 contacts', deleted_by: 'Priya' }), 'Bulk action "Delete 300 contacts" · Priya');
    assert.equal(M.deletedByLabel({ via: 'workflow', deleted_by: 'Cleanup' }), 'Workflow "Cleanup"');
    assert.equal(M.deletedByLabel({ via: 'system', deleted_by: 'System' }), 'System');
    assert.equal(M.deletedByLabel({}), 'System');
  });

  it('shows the days left, amber in the last three, and 30 days as the rule', () => {
    assert.equal(M.RETENTION_DAYS, 30);
    assert.deepEqual(M.timeLeft(30), { text: '30 days left', tone: 'neutral' });
    assert.deepEqual(M.timeLeft(3), { text: '3 days left', tone: 'amber' });
    assert.deepEqual(M.timeLeft(1), { text: '1 day left', tone: 'amber' });
    assert.deepEqual(M.timeLeft(0), { text: 'Deleted forever today', tone: 'red' });
    assert.equal(M.timeLeft(null).text, 'Kept 30 days');
  });
});

describe('Recycle Bin calls', () => {
  it('sends big selections in parts of 100, each id once', () => {
    const ids = Array.from({ length: 250 }, (_, i) => `c${i}`);
    const parts = M.chunkIds([...ids, 'c1', '', null]);
    assert.deepEqual(parts.map((p) => p.length), [100, 100, 50]);
    assert.equal(new Set(parts.flat()).size, 250);
  });

  it('adds up results and words the toast', () => {
    const r = M.addResults({ restored: 2, names: ['A', 'B'] }, { restored: 1, already: 1, missing: 2, names: ['C'] });
    assert.deepEqual(r, { restored: 3, already: 1, missing: 2, failed: 0, names: ['A', 'B', 'C'] });
    assert.deepEqual(M.restoreMessage({ restored: 1, names: ['Asha Rao'] }), { ok: true, text: 'Restored Asha Rao.' });
    assert.equal(M.restoreMessage(r).text, 'Restored 3 contacts. 1 was already back, 2 are no longer in the Recycle Bin.');
    assert.equal(M.restoreMessage({ missing: 1 }).ok, false);
  });

  it('links to the Contacts tab, optionally for one bulk delete', () => {
    assert.equal(M.recycleBinPath('S1'), '/account/S1/contacts?tab=recycle-bin');
    assert.equal(M.recycleBinPath('S1', 'ba_1'), '/account/S1/contacts?tab=recycle-bin&bulk=ba_1');
  });
});

describe('Bulk Actions log: undo a bulk delete', () => {
  const now = Date.parse('2026-11-26T10:00:00Z');
  const view = (extra = {}) => ({ type: 'contacts_delete', runner: 'server', running: false, stats: { deleted: 40 }, createdAt: now - 86400000, ...extra });
  it('offers it for a finished server delete that removed contacts, within the 30 days', () => {
    assert.equal(M.canUndoBulkDelete(view(), now), true);
    assert.equal(M.canUndoBulkDelete(view({ running: true }), now), false);
    assert.equal(M.canUndoBulkDelete(view({ stats: { deleted: 0 } }), now), false);
    assert.equal(M.canUndoBulkDelete(view({ type: 'contacts_add_tags' }), now), false);
    assert.equal(M.canUndoBulkDelete(view({ runner: 'browser' }), now), false);
    assert.equal(M.canUndoBulkDelete(view({ createdAt: now - 40 * 86400000 }), now), false);
  });
});

describe('Recycle Bin server jobs: the toast when one ends', () => {
  const job = (type, status, stats, extra = {}) => ({ type, status, stats: { processed: 0, succeeded: 0, failed: 0, skipped: 0, ...stats }, ...extra });
  it('says what was done, and what was not', () => {
    assert.deepEqual(M.binJobMessage(job('contacts_restore', 'completed', { succeeded: 2 })), { ok: true, text: 'Restored 2 contacts.' });
    assert.deepEqual(M.binJobMessage(job('contacts_restore', 'completed', { succeeded: 1, skipped: 2 })), { ok: true, text: 'Restored 1 contact. 2 were already back or no longer in the Recycle Bin.' });
    assert.deepEqual(M.binJobMessage(job('contacts_restore', 'completed', { skipped: 1 })), { ok: false, text: 'Nothing restored: 1 was already back or no longer in the Recycle Bin.' });
    assert.deepEqual(M.binJobMessage(job('contacts_purge', 'completed', { succeeded: 3 })), { ok: true, text: 'Deleted 3 contacts forever.' });
    assert.deepEqual(M.binJobMessage(job('contacts_bin_empty', 'completed', { succeeded: 4 })), { ok: true, text: 'Emptied the Recycle Bin: 4 contacts deleted forever.' });
    assert.deepEqual(M.binJobMessage(job('contacts_bin_empty', 'cancelled', { succeeded: 200 })), { ok: true, text: 'Emptied the Recycle Bin: 200 contacts deleted forever. Cancelled before the end.' });
    assert.deepEqual(M.binJobMessage(job('contacts_purge', 'failed', {}, { lastError: 'Server busy' })), { ok: false, text: 'Server busy' });
    assert.equal(M.binJobMessage(job('contacts_restore', 'completed_with_errors', { succeeded: 5, failed: 1 })).ok, false);
  });
});
