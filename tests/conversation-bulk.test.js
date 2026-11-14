/** Conversations bulk actions: selection -> contacts, mark unread plan, "same question" grouping. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../src/lib/conversationBulkModel.js';

const inbound = (id, text) => [{ id, text, isIncoming: true, from: 'contact', direction: 'inbound', type: 'sms', timestamp: 1 }];
const outbound = (id, text) => [{ id, text, isIncoming: false, from: 'me', direction: 'outbound', type: 'sms', timestamp: 2 }];

describe('selectionToContacts', () => {
  const raw = [{ id: 'c1' }, { id: 'c2' }];
  const canon = [{ id: 'c1', phone: '1' }, { id: 'c2', phone: '2' }, { id: '+919800000000', phone: '+919800000000' }];
  it('returns saved contacts and reports numbers that have no Contact record', () => {
    const r = B.selectionToContacts(['c1', '+919800000000', 'c2'], canon, raw);
    assert.deepEqual(r.contacts.map((c) => c.id), ['c1', 'c2']);
    assert.deepEqual(r.unsaved, ['+919800000000']);
  });
  it('ignores duplicates and handles empty input', () => {
    assert.deepEqual(B.selectionToContacts(['c1', 'c1'], canon, raw).contacts.length, 1);
    assert.deepEqual(B.selectionToContacts(undefined, undefined, undefined), { contacts: [], unsaved: [] });
  });
});

describe('planMarkUnread', () => {
  const canon = [{ id: 'a', _allIds: ['a', 'a2'] }, { id: 'b', _allIds: ['b'] }, { id: 'c', _allIds: ['c'] }];
  const threads = {
    a: [...inbound('act1', 'hello'), ...inbound('act2', 'anyone there?')],
    b: [...inbound('act3', 'hi'), ...outbound('act4', 'hello!')],
    c: [{ id: 'n1', text: 'internal', type: 'note', from: 'team' }, ...inbound('act5', 'price?')],
  };
  it('flags the latest message of each conversation and clears receipts for every merged id', () => {
    const p = B.planMarkUnread(['a', 'c'], canon, threads, 900);
    assert.deepEqual(p.writes.map((w) => w.id), ['act2', 'act5']);
    assert.deepEqual(p.done, ['a', 'c']);
    assert.ok(['a', 'a2', 'c'].every((id) => p.receiptIds.includes(id)));
  });
  it('also flags conversations where the team sent the last message', () => {
    const p = B.planMarkUnread(['a', 'b'], canon, threads, 900);
    assert.deepEqual(p.done, ['a', 'b']);
    assert.deepEqual(p.skipped, []);
  });
  it('skips only empty threads', () => {
    assert.deepEqual(B.planMarkUnread(['b'], canon, { b: [] }).skipped, ['b']);
  });
});

describe('intentTokens', () => {
  it('drops filler words, links and e-mails; stems plurals and -ing', () => {
    assert.deepEqual([...B.intentTokens('What is the franchise?')], ['franchis']);
    assert.deepEqual([...B.intentTokens('Franchising details please https://x.co/a me@x.com')], ['franchis']);
    assert.equal(B.intentTokens('ok thanks!').size, 0);
  });
  it('treats Hinglish filler as noise', () => {
    assert.deepEqual([...B.intentTokens('Franchise kya hai')], ['franchis']);
  });
  it('keeps non-Latin words', () => {
    assert.ok(B.intentTokens('ফ্র্যাঞ্চাইজি কী').size >= 1);
  });
});

describe('groupSimilarMessages', () => {
  const texts = {
    c1: 'What is the franchise?', c2: 'tell me about the franchise', c3: 'Franchise kya hai', c4: 'Franchising details please',
    c5: 'What are your opening hours', c6: 'ok thanks', c7: 'when do you open? opening hours?', c8: 'price of the Gold plan',
  };
  const rows = Object.keys(texts).map((id) => ({ contact: { id } }));
  const threads = Object.fromEntries(Object.entries(texts).map(([id, t]) => [id, inbound(`m_${id}`, t)]));

  it('groups contacts who ask the same thing and leaves one-offs and chit-chat out', () => {
    const groups = B.groupSimilarMessages(rows, threads);
    assert.equal(groups.length, 2);
    assert.deepEqual(groups[0].contactIds.sort(), ['c1', 'c2', 'c3', 'c4']);
    assert.equal(groups[0].label, 'franchise');
    assert.equal(groups[0].size, 4);
    assert.deepEqual(groups[1].contactIds.sort(), ['c5', 'c7']);
    const all = groups.flatMap((g) => g.contactIds);
    assert.ok(!all.includes('c6') && !all.includes('c8'));
  });
  it('uses only the latest customer message and ignores our own replies and notes', () => {
    const t = {
      x: [...inbound('1', 'refund please'), ...inbound('2', 'What is the franchise?'), ...outbound('3', 'franchise info sent')],
      y: [...inbound('4', 'franchise cost?'), { id: 'n', text: 'franchise lead', type: 'note', from: 'team' }],
    };
    const g = B.groupSimilarMessages([{ contact: { id: 'x' } }, { contact: { id: 'y' } }], t);
    assert.equal(g.length, 1);
    assert.deepEqual(g[0].contactIds, ['x', 'y']);
  });
  it('does not merge different topics that share only a stray word', () => {
    const t = { a: inbound('1', 'franchise cost and investment'), b: inbound('2', 'cost of gold plan monthly') };
    assert.equal(B.groupSimilarMessages([{ contact: { id: 'a' } }, { contact: { id: 'b' } }], t).length, 0);
  });
  it('groups the same ask written with different words (price / cost / fees)', () => {
    const t = { a: inbound('1', 'What is your pricing?'), b: inbound('2', 'tell me the cost'), c: inbound('3', 'any fees?'), d: inbound('4', 'where is your address'), e: inbound('5', 'send me the branch location') };
    const rows = Object.keys(t).map((id) => ({ contact: { id } }));
    const g = B.groupSimilarMessages(rows, t);
    assert.deepEqual(g.map((x) => x.contactIds.sort()), [['a', 'b', 'c'], ['d', 'e']]);
    assert.equal(g[0].label, 'price');
  });
  it('the synonym table does not merge different asks', () => {
    const t = { a: inbound('1', 'cancel my order'), b: inbound('2', 'what is the price'), c: inbound('3', 'refund status'), d: inbound('4', 'invoice copy') };
    assert.equal(B.groupSimilarMessages(Object.keys(t).map((id) => ({ contact: { id } })), t).length, 0);
  });
  it('respects minSize and handles empty input', () => {
    assert.equal(B.groupSimilarMessages(rows, threads, { minSize: 5 }).length, 0);
    assert.deepEqual(B.groupSimilarMessages([], {}), []);
    assert.deepEqual(B.groupSimilarMessages(undefined, undefined), []);
  });
});
