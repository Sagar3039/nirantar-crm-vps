/** Bulk Actions > Statistics (src/lib/bulkStatsModel.js): the popup's kind, cards, rows; Revert / Show imported; filters. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/lib/bulkStatsModel.js';
import { STATUS_FILTERS, filterActions, typeFilters } from '../src/lib/bulkActionModel.js';

const imp = (extra = {}) => ({ id: 'job_1', type: 'contacts_import', status: 'completed', stats: { created: 2, updated: 1 }, params: {}, errors: [], ...extra });

describe('bulk statistics', () => {
  it('messages, imports on the server, anything else', () => {
    assert.equal(S.statsKind({ id: 'job_1', type: 'send_sms' }), 'messages');
    assert.equal(S.statsKind({ id: 'old', type: 'send_sms', legacy: true }), 'items');
    assert.equal(S.statsKind(imp()), 'import');
    assert.equal(S.statsKind(imp({ id: 'browser1' })), 'items');
    assert.equal(S.statsKind({ id: 'job_1', type: 'hubspot_import' }), 'items');
    assert.equal(S.statsKind(null), 'items');
  });

  it('cards: counts with their share of all, Delivered inside Sent', () => {
    const cards = S.statsCards('messages', { total: 200, pending: 20, sent: 150, delivered: 100, failed: 10, skipped: 20 });
    assert.deepEqual(cards.map((c) => [c.key, c.value, c.pct]), [['all', 200, null], ['pending', 20, 10], ['sent', 150, 75], ['failed', 10, 5], ['skipped', 20, 10]]);
    assert.deepEqual([cards[2].sub.value, cards[2].sub.pct], [100, 50]);
    assert.equal(S.statsCards('import', null)[1].pct, null, 'nothing yet: no share');
  });

  it('a recipient shows its delivery once known', () => {
    assert.equal(S.recipientStatus({ status: 'sent', delivery_status: 'undelivered' }), 'undelivered');
    assert.equal(S.recipientStatus({ status: 'sent', delivered: true }), 'delivered');
    assert.equal(S.recipientStatus({ status: 'skipped', delivery_status: 'delivered' }), 'skipped');
  });

  it('other actions: the problems of their record by outcome', () => {
    const v = { errors: [{ outcome: 'failed' }, { outcome: 'skipped' }, {}] };
    assert.equal(S.itemRows(v, 'all').length, 3);
    assert.equal(S.itemRows(v, 'failed').length, 2);
  });

  it('Revert: a finished contact import that created someone, once; Show imported also when it only updated', () => {
    assert.equal(S.canRevertImport(imp()), true);
    assert.equal(S.canRevertImport(imp({ status: 'in_progress' })), false);
    assert.equal(S.canRevertImport(imp({ stats: { updated: 3 } })), false);
    assert.equal(S.canRevertImport(imp({ params: { reverted_by_job: 'job_2' } })), false);
    assert.equal(S.canRevertImport(imp({ type: 'companies_import' })), false);
    assert.equal(S.canShowImported(imp({ stats: { updated: 3 } })), true);
    assert.equal(S.canShowImported(imp({ type: 'companies_import' })), false);
  });

  it('filters: one action, and queued / scheduled / paused', () => {
    const views = [{ type: 'send_sms', category: 'messages', status: 'paused' }, { type: 'send_email', category: 'messages', status: 'completed' }];
    assert.deepEqual(filterActions(views, { category: 'type:send_sms' }).map((v) => v.type), ['send_sms']);
    assert.equal(filterActions(views, { category: 'messages' }).length, 2);
    assert.equal(filterActions(views, { status: 'paused' }).length, 1);
    for (const s of ['queued', 'scheduled', 'paused']) assert.ok(STATUS_FILTERS.find((f) => f.value === s)?.label, s);
    assert.ok(typeFilters('contacts').some((f) => f.value === 'type:send_sms'));
    assert.ok(!typeFilters('opportunities').some((f) => f.value === 'type:send_sms'));
  });
});
