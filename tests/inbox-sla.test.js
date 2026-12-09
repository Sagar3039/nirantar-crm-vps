// Conversations inbox parity with GoHighLevel, browser side: the SLA rules match the server's, SLA sorts, the
// "Let's Start" queue of Manual Actions, trigger link URLs with merge tags, and the new inbox filters.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as web from '../src/lib/inboxSla.js';
import * as server from '../server/src/conversations/sla.js';
import * as Q from '../src/lib/manualActionQueue.js';
import { checkTriggerTargetUrl } from '../src/lib/triggerLinkUrl.js';
// functionsBaseUrl.normalizeTargetUrl's rule (that module needs the app's aliases)
const normalizeTargetUrl = (input) => {
  let value = String(input || '').trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) value = `https://${value}`;
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'scheme' };
    return { url: u.toString() };
  } catch { return { error: 'bad' }; }
};
import * as F from '../src/lib/conversationContactFilters.js';

const T0 = Date.parse('2026-12-01T10:00:00Z');
const min = (n) => T0 + n * 60_000;

describe('SLA rules: the browser copy gives the server\'s answers', () => {
  const settingsList = [
    {},
    { mode: 'channel', common: { due_soon: { value: 10, unit: 'minutes' }, overdue: { value: 2, unit: 'hours' } }, channels: { email: { due_soon: { value: 4, unit: 'hours' }, overdue: { value: 1, unit: 'days' } } }, count_workflow: true, count_ai: false, dismiss: 'admins' },
    { mode: 'common', common: { due_soon: { value: 1, unit: 'hours' }, overdue: { value: 3, unit: 'hours' } }, count_ai: false },
  ];
  it('same settings, variants, targets and states', () => {
    for (const raw of settingsList) {
      const a = web.normalizeSlaSettings(raw);
      assert.deepEqual(a, server.normalizeSlaSettings(raw));
      assert.equal(web.slaVariant(a), server.slaVariant(a));
      for (const ch of [...web.SLA_CHANNELS, 'other']) assert.deepEqual(web.slaTargets(a, ch), server.slaTargets(a, ch));
      const cfg = { enabled: true, enabledAt: T0 - 1, settings: a };
      for (const now of [min(1), min(12), min(70), min(200), min(2000)]) {
        for (const channel of ['sms', 'email']) {
          for (const dismissedAt of [null, min(0), min(-5)]) {
            const conv = { since: T0, channel, dismissedAt };
            assert.deepEqual(web.slaState(conv, cfg, now), server.slaState(conv, cfg, now));
          }
        }
      }
    }
    for (const bad of [{ common: { due_soon: { value: 2, unit: 'hours' }, overdue: { value: 1, unit: 'hours' } } }, { common: { due_soon: { value: 0, unit: 'hours' }, overdue: { value: 1, unit: 'hours' } } }]) {
      assert.throws(() => web.normalizeSlaSettings(bad), web.SlaError);
      assert.throws(() => server.normalizeSlaSettings(bad), server.SlaError);
    }
    assert.equal(web.slaDuration(26 * 3_600_000), server.slaDuration(26 * 3_600_000));
  });

  it('SLA sorts: longest overdue first; next target first; no SLA last', () => {
    const iso = (ms) => new Date(ms).toISOString();
    const rows = [
      { id: 'none', sla: null, t: 5 },
      { id: 'track', sla: { status: 'on_track', since: iso(min(100)), due_soon_at: iso(min(115)), overdue_at: iso(min(160)) }, t: 4 },
      { id: 'soon', sla: { status: 'due_soon', since: iso(min(50)), due_soon_at: iso(min(65)), overdue_at: iso(min(110)) }, t: 3 },
      { id: 'over_new', sla: { status: 'overdue', since: iso(min(20)), due_soon_at: iso(min(35)), overdue_at: iso(min(80)) }, t: 2 },
      { id: 'over_old', sla: { status: 'overdue', since: iso(min(0)), due_soon_at: iso(min(15)), overdue_at: iso(min(60)) }, t: 1 },
    ];
    const fallback = (a, b) => b.t - a.t;
    const by = (sort) => [...rows].sort(web.slaCompare(sort, (r) => r.sla, fallback)).map((r) => r.id);
    assert.deepEqual(by('sla_overdue'), ['over_old', 'over_new', 'soon', 'track', 'none']);
    assert.deepEqual(by('sla_next'), ['soon', 'track', 'over_old', 'over_new', 'none']);
  });
});

describe("Manual Actions: Let's Start queue", () => {
  it('complete, skip (once to the end, then past it), back, progress, tasks gone elsewhere', () => {
    let q = Q.startQueue(['a', 'b', 'c', 'a', '']);
    assert.deepEqual(q.ids, ['a', 'b', 'c']);
    assert.equal(Q.currentId(q), 'a');
    q = Q.completeCurrent(q);
    assert.equal(Q.currentId(q), 'b');
    assert.deepEqual(Q.queueProgress(q), { position: 2, total: 3, done: 1, skipped: 0, finished: false });
    q = Q.skipCurrent(q); // b goes to the end
    assert.equal(Q.currentId(q), 'c');
    assert.deepEqual(q.ids, ['c', 'b']);
    q = Q.completeCurrent(q);
    assert.equal(Q.currentId(q), 'b');
    q = Q.skipCurrent(q); // skipped twice: passed
    assert.equal(Q.currentId(q), null);
    assert.equal(Q.queueProgress(q).finished, true);
    q = Q.previous(q);
    assert.equal(Q.currentId(q), 'b');
    q = Q.keepOnly(Q.startQueue(['x', 'y', 'z']), ['y', 'z']);
    assert.equal(Q.currentId(q), 'y');
  });
});

describe('trigger link URLs with custom values', () => {
  it('tags after the address are kept; in the address refused; plain URLs as before', () => {
    assert.deepEqual(checkTriggerTargetUrl('shop.test/p?n={{contact.first_name}}', normalizeTargetUrl), { url: 'https://shop.test/p?n={{contact.first_name}}' });
    assert.deepEqual(checkTriggerTargetUrl('https://{{contact.email}}/x', normalizeTargetUrl), { error: 'tag_in_host' });
    assert.ok(checkTriggerTargetUrl('ftp://a.test/{{contact.id}}', normalizeTargetUrl).error);
    assert.deepEqual(checkTriggerTargetUrl('example.com/offer', normalizeTargetUrl), normalizeTargetUrl('example.com/offer'));
  });
});

describe('inbox filters: Follower, Last Outbound Message Type, SLA', () => {
  it('are offered, cleaned and sent with "me" as the uid', () => {
    for (const type of ['follower', 'outbound_type', 'sla']) assert.ok(F.filterTypeOf(type), type);
    assert.equal(F.cleanCondition({ type: 'outbound_type', op: 'is', value: 'robot' }), null);
    const q = JSON.parse(F.contactFilterQuery({ match: 'any', conditions: [{ type: 'follower', op: 'is', value: 'me' }, { type: 'sla', op: 'is', value: 'overdue' }] }, { myUid: 'u1' }).filters);
    assert.deepEqual(q, { match: 'any', conditions: [{ type: 'follower', op: 'is', value: 'u1' }, { type: 'sla', op: 'is', value: 'overdue' }] });
  });
  it('match loaded conversations the server way', () => {
    const contact = { id: 'c1', extra: { followers: ['u1'] } };
    const f = (conditions, opts = {}) => F.matchesContactFilters(contact, { type: 'sms', direction: 'inbound', timestamp: T0 }, { match: 'all', conditions }, { myUid: 'u1', ...opts });
    assert.equal(f([{ type: 'follower', op: 'is', value: 'me' }]), true);
    assert.equal(f([{ type: 'follower', op: 'is_not', value: 'me' }]), false);
    assert.equal(f([{ type: 'outbound_type', op: 'is', value: 'ai' }], { summary: { last_outbound_kind: 'ai' } }), true);
    assert.equal(f([{ type: 'outbound_type', op: 'is', value: 'ai' }]), false, 'unknown here: left to the server');
    assert.equal(f([{ type: 'sla', op: 'is', value: 'overdue' }], { summary: {}, sla: { status: 'overdue' } }), true);
    assert.equal(f([{ type: 'sla', op: 'is_not', value: 'overdue' }], { summary: {}, sla: null }), true);
  });
});
