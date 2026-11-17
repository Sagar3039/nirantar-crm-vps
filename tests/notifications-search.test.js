// Run with: node --test tests/notifications-search.test.js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digitsOf, isEmailLike, isPhoneLike, mergeById, rankItems, scoreItem } from '../src/components/search/searchUtils.js';
import { safeLink, sortNewestFirst, timeAgo, unreadLabel } from '../src/components/notifications/notificationUtils.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('top-bar search ranking', () => {
  const ann = { id: 'c_1', title: 'Ann Lee', subtitle: 'ann@acme.test • +1 (555) 000-1111', type: 'contact', digits: '15550001111', keywords: ['Ann Lee', 'ann@acme.test', '+1 (555) 000-1111', 'vip'] };
  const deal = { id: 'opp_1', title: 'Acme renewal', subtitle: '$5,000 • Won • Ann Lee', type: 'opportunity', keywords: ['Acme renewal'] };
  const pat = { id: 'usr_1', title: 'Pat Doe', subtitle: 'STAFF • pat@team.test', type: 'team', keywords: ['Pat Doe', 'pat@team.test'] };
  const page = { id: 'nav-contacts', title: 'Contacts & Leads', subtitle: 'Customer database', type: 'page', keywords: ['contacts'] };
  const items = [page, deal, ann, pat];

  it('matches contacts by name, email, tag and phone (formatted or digits only)', () => {
    assert.deepEqual(rankItems(items, 'ann').map((i) => i.id), ['c_1', 'opp_1']);
    assert.deepEqual(rankItems(items, 'ANN@ACME.TEST').map((i) => i.id), ['c_1']);
    assert.deepEqual(rankItems(items, 'vip').map((i) => i.id), ['c_1']);
    assert.deepEqual(rankItems(items, '5550001111').map((i) => i.id), ['c_1']);
    assert.deepEqual(rankItems(items, '(555) 000').map((i) => i.id), ['c_1']);
  });

  it('every word must match; team members are searchable; nothing for an empty query', () => {
    assert.deepEqual(rankItems(items, 'ann renewal').map((i) => i.id), ['opp_1']);
    assert.deepEqual(rankItems(items, 'pat').map((i) => i.id), ['usr_1']);
    assert.equal(scoreItem(ann, '   '), null);
    assert.deepEqual(rankItems(items, 'zzz'), []);
  });

  it('ranks an exact title above a partial one and caps the list', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `c_${i}`, title: `Ann ${i}`, type: 'contact' }));
    assert.equal(rankItems([...many, { id: 'x', title: 'ann', type: 'contact' }], 'ann')[0].id, 'x');
    assert.equal(rankItems(many, 'ann', 25).length, 25);
  });

  it('helpers', () => {
    assert.equal(digitsOf('+1 (555) 000-1111'), '15550001111');
    assert.ok(isPhoneLike('555-0001') && !isPhoneLike('55') && !isPhoneLike('ann 555'));
    assert.ok(isEmailLike('a@b.co') && !isEmailLike('a@b'));
    assert.deepEqual(mergeById([{ id: 'a', v: 1 }], [{ id: 'a', v: 2 }, { id: 'b' }]).map((x) => x.v ?? x.id), [1, 'b']);
  });
});

describe('notification bell helpers', () => {
  it('badge label, safe links, relative time, ordering', () => {
    assert.equal(unreadLabel(0), '');
    assert.equal(unreadLabel(7), '7');
    assert.equal(unreadLabel(100), '99+');
    assert.equal(safeLink('/account/s1/contacts/c1'), '/account/s1/contacts/c1');
    assert.equal(safeLink('https://evil.test'), '');
    assert.equal(safeLink('//evil.test/x'), '');
    const now = Date.parse('2026-11-16T12:00:00.000Z');
    assert.equal(timeAgo('2026-11-16T11:59:30.000Z', now), 'now');
    assert.equal(timeAgo('2026-11-16T11:55:00.000Z', now), '5m');
    assert.equal(timeAgo('2026-11-16T09:00:00.000Z', now), '3h');
    assert.equal(timeAgo('2026-11-14T12:00:00.000Z', now), '2d');
    assert.deepEqual(sortNewestFirst([{ id: 'a', created_at: '2026-01-01' }, { id: 'b', created_at: '2026-02-01' }]).map((n) => n.id), ['b', 'a']);
  });
});

describe('Notification storage', () => {
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8').replace(/\/\/.*$/gm, '');
  const block = rules.match(/match \/Notification\/\{docId\} \{[\s\S]*?\n {4}\}/)?.[0] || '';

  it('rules: own docs only, browser may flip read/read_at only or delete its own, server-only create', () => {
    assert.ok(block, 'Notification rules block missing');
    assert.match(block, /allow read: if isSignedIn\(\) && resource\.data\.user_id == request\.auth\.uid;/);
    assert.match(block, /allow update:[\s\S]*resource\.data\.user_id == request\.auth\.uid[\s\S]*affectedKeys\(\)\.hasOnly\(\['read', 'read_at'\]\)/);
    assert.match(block, /allow delete: if isSignedIn\(\) && \(resource == null \|\| resource\.data\.user_id == request\.auth\.uid\);/);
    assert.match(block, /allow create: if false;/);
    assert.ok(!/get\(|exists\(/.test(block), 'keep the bell rules free of document reads');
  });

  it('the bell query (user_id + created_at desc) has its composite index', () => {
    const { indexes } = JSON.parse(fs.readFileSync(path.join(root, 'firestore.indexes.json'), 'utf8'));
    const idx = indexes.find((i) => i.collectionGroup === 'Notification');
    assert.ok(idx);
    assert.deepEqual(idx.fields.map((f) => `${f.fieldPath}:${f.order}`), ['user_id:ASCENDING', 'created_at:DESCENDING']);
  });
});
