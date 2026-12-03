/**
 * Contact "Last Activity" in the browser (src/lib/lastActivity.js): the column value and its legacy fallbacks, the
 * sort, relative time + hover title in a time zone, smart-list conditions, saved-list column keys, and that no browser
 * write path sends the server-only fields (Add contact, agency edit, CSV import, version restore). The server keeps
 * the value: functions/test/last-activity.test.js.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as LA from '../src/lib/lastActivity.js';
import * as C from '../src/lib/contactListModel.js';
import * as S from '../src/lib/smartListFilter.js';
import { batchImportContacts, buildImportUpdate, importRowFields } from '../src/utils/csvHelper.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const NOW = Date.parse('2026-11-22T12:00:00.000Z');
const ago = (ms) => new Date(NOW - ms).toISOString();
const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('the Last Activity value', () => {
  it('reads last_activity_at first', () => {
    assert.equal(LA.lastActivityOf({ last_activity_at: ago(HOUR), last_activity: ago(MIN), last_contacted: ago(MIN) }, NOW), ago(HOUR));
  });
  it('never falls back to the legacy fields: only messages and calls (the server field) count', () => {
    assert.equal(LA.lastActivityOf({ last_activity: ago(2 * DAY), last_contacted: ago(DAY), created_date: ago(30 * DAY) }, NOW), null);
    assert.equal(LA.lastActivityOf({ last_activity: ago(DAY) }, NOW), null, 'an imported file column "Last Activity"');
  });
  it('a new or imported contact is blank: never the created or updated time', () => {
    const created = ago(5 * DAY);
    assert.equal(LA.lastActivityOf({ last_contacted: created, created_date: created, updated_at: ago(MIN) }, NOW), null);
    assert.equal(LA.lastActivityOf({ updated_at: ago(MIN), updated_date: ago(MIN) }, NOW), null);
    assert.equal(LA.lastActivityOf({ last_activity: 'not a date' }, NOW), null);
    assert.equal(LA.lastActivityOf({ last_activity: '2099-01-01T00:00:00Z' }, NOW), null, 'garbage from the future');
    assert.equal(LA.lastActivityOf(null), null);
  });
  it('accepts Firestore Timestamps and epoch numbers', () => {
    assert.equal(LA.lastActivityMillis({ last_activity_at: { seconds: NOW / 1000 } }, NOW), NOW);
    assert.equal(LA.lastActivityMillis({ last_activity_at: { toMillis: () => NOW } }, NOW), NOW);
    assert.equal(LA.lastActivityMillis({ last_activity_at: NOW - MIN }, NOW), NOW - MIN);
  });
  it('the agency list model and smart lists read the same value', () => {
    const c = { last_activity_at: ago(HOUR), last_contacted: ago(MIN) };
    assert.equal(C.lastActivityOf(c), ago(HOUR));
    assert.equal(S.contactValue(c, 'last_activity'), ago(HOUR));
  });
});

describe('sorting by Last Activity', () => {
  const a = { id: 'a', last_activity_at: ago(3 * HOUR) };
  const b = { id: 'b', last_activity: ago(DAY) }; // legacy: not activity any more
  const c = { id: 'c', last_activity_at: ago(MIN) };
  const never = { id: 'n', created_date: ago(DAY), last_contacted: ago(DAY) }; // creation stamp only
  const edited = { id: 'e', updated_at: ago(MIN) };
  const list = [never, a, edited, b, c];
  const ids = (l) => l.map((x) => x.id).join('');
  it('newest first / oldest first, never-active contacts last either way (sub-account table comparator)', () => {
    assert.equal(ids([...list].sort((x, y) => C.compareByLastActivity(x, y, 'desc'))), 'caneb');
    assert.equal(ids([...list].sort((x, y) => C.compareByLastActivity(x, y, 'asc'))), 'acneb');
  });
  it('the agency table sort agrees', () => {
    assert.equal(ids(C.sortContacts(list, 'last_activity', 'desc')), 'caneb');
    assert.equal(ids(C.sortContacts(list, 'last_activity_at', 'asc')), 'acneb');
  });
});

describe('display: relative time, full date on hover in the viewer\'s zone', () => {
  it('formats relative times', () => {
    const rel = (ms) => LA.formatRelativeTime(ago(ms), { now: NOW });
    assert.equal(rel(10 * 1000), 'just now');
    assert.equal(rel(-30 * 1000), 'just now', 'a clock slightly ahead');
    assert.equal(rel(5 * MIN), '5 min ago');
    assert.equal(rel(HOUR), '1 hour ago');
    assert.equal(rel(3 * HOUR + 10 * MIN), '3 hours ago');
    assert.equal(rel(DAY + HOUR), 'yesterday');
    assert.equal(rel(12 * DAY), '12 days ago');
    assert.equal(LA.formatRelativeTime('2026-03-04T10:00:00Z', { now: NOW, timeZone: 'Asia/Kolkata' }), 'Mar 4, 2026');
    assert.equal(LA.formatRelativeTime('2026-03-31T20:00:00Z', { now: NOW, timeZone: 'Asia/Kolkata' }), 'Apr 1, 2026', 'the date in the viewer\'s zone');
    assert.equal(LA.formatRelativeTime(null, { now: NOW }), '');
  });
  it('labels the kind of activity', () => {
    assert.equal(LA.lastActivityTypeLabel('sms_inbound'), 'SMS received');
    assert.equal(LA.lastActivityTypeLabel('email_outbound'), 'Email sent');
    assert.equal(LA.lastActivityTypeLabel('chat_inbound'), 'Website chat received');
    assert.equal(LA.lastActivityTypeLabel('call_outbound'), 'Outgoing call');
    assert.equal(LA.lastActivityTypeLabel('call_missed'), 'Missed call');
    assert.equal(LA.lastActivityTypeLabel('voicemail'), 'Voicemail');
    assert.equal(LA.lastActivityTypeLabel('whatsapp_inbound'), 'WhatsApp received');
    assert.equal(LA.lastActivityTypeLabel('gmb_inbound'), 'Google Business message received');
    assert.equal(LA.lastActivityTypeLabel('note'), 'Note added');
    assert.equal(LA.lastActivityTypeLabel('form'), 'Form submitted');
    assert.equal(LA.lastActivityTypeLabel(''), '');
    assert.equal(LA.lastActivityTypeLabel('whatever'), '');
  });
  it('builds the cell: relative text, title = full date + kind; legacy values show blank', () => {
    const d = LA.lastActivityDisplay({ last_activity_at: ago(2 * HOUR), last_activity_type: 'sms_inbound' }, { now: NOW, formatFull: (v) => `FULL(${v})` });
    assert.deepEqual([d.relative, d.title, d.typeLabel, d.ms], ['2 hours ago', `FULL(${ago(2 * HOUR)}) · SMS received`, 'SMS received', NOW - 2 * HOUR]);
    const legacy = LA.lastActivityDisplay({ last_activity: ago(DAY + HOUR), last_activity_type: 'note' }, { now: NOW, formatFull: () => 'X' });
    assert.deepEqual([legacy.value, legacy.relative, legacy.title, legacy.type], [null, '', '', '']);
    const none = LA.lastActivityDisplay({}, { now: NOW });
    assert.deepEqual([none.value, none.relative, none.title], [null, '', '']);
  });
});

describe('smart lists: Last Activity conditions', () => {
  const cat = S.buildFieldCatalog([]);
  const cond = (operator, value) => ({ field: 'last_activity', operator, value });
  it('use last_activity_at only: never the legacy fields or an edit', () => {
    assert.equal(S.evaluateCondition({ last_activity_at: ago(2 * DAY) }, cond('within_last', 7), cat, NOW), true);
    assert.equal(S.evaluateCondition({ last_activity_at: ago(40 * DAY) }, cond('more_than_days_ago', 30), cat, NOW), true);
    assert.equal(S.evaluateCondition({ last_activity: ago(2 * DAY) }, cond('within_last', 7), cat, NOW), false);
    assert.equal(S.evaluateCondition({ last_activity: ago(2 * DAY), created_date: ago(DAY) }, cond('is_empty'), cat, NOW), true, 'an imported contact');
    assert.equal(S.evaluateCondition({ updated_at: ago(MIN) }, cond('within_last', 7), cat, NOW), false, 'an edit is not activity');
    assert.equal(S.evaluateCondition({ updated_at: ago(MIN) }, cond('is_empty'), cat, NOW), true);
    assert.equal(S.evaluateCondition({ last_activity_at: ago(MIN) }, cond('is_not_empty'), cat, NOW), true);
  });
});

describe('column keys and browser writes', () => {
  it('saved lists with the old key read as last_activity_at', () => {
    assert.equal(LA.normalizeContactColumnKey('last_contacted'), 'last_activity_at');
    assert.equal(LA.normalizeContactColumnKey('email'), 'email');
    assert.deepEqual(LA.normalizeContactColumns(['name', 'last_contacted', 'last_activity_at', 'tags']), ['name', 'last_activity_at', 'tags']);
  });
  it('stripServerContactFields drops only the server-kept fields', () => {
    const out = LA.stripServerContactFields({ first_name: 'A', last_activity_at: 'x', last_activity_type: 'note', last_activity: 'y' });
    assert.deepEqual(out, { first_name: 'A', last_activity: 'y' });
  });
  it('a CSV import never writes them, keeping a file\'s date as the legacy field', async () => {
    assert.deepEqual(importRowFields({ email: 'a@x.com', last_activity_at: '2026-01-01', last_activity_type: 'note' }), { email: 'a@x.com', last_activity: '2026-01-01' });
    assert.deepEqual(buildImportUpdate({ email: 'a@x.com', last_activity_at: '2026-01-01' }, { email: 'a@x.com' }), { last_activity: '2026-01-01' });
    const written = [];
    const res = await batchImportContacts(
      [{ first_name: 'New', email: 'n@x.com', last_activity_at: '2026-02-02', last_activity_type: 'sms_inbound' }, { first_name: 'Old', email: 'old@x.com', last_activity_at: '2026-03-03' }],
      null,
      [{ id: 'o1', first_name: 'Old', email: 'old@x.com' }],
      null,
      { mode: 'create_update', write: { add: async (d) => { written.push(['add', d]); return { id: 'n1' }; }, update: async (id, d) => { written.push(['update', id, d]); } } },
    );
    assert.equal(res.imported, 1);
    assert.equal(res.updated, 1);
    for (const w of written) {
      const data = w[w.length - 1];
      assert.equal('last_activity_at' in data, false, JSON.stringify(w));
      assert.equal('last_activity_type' in data, false, JSON.stringify(w));
    }
    assert.equal(written.find((w) => w[0] === 'add')[1].last_activity, '2026-02-02');
  });
  it('the Contacts tables, the Add / Edit forms and version restore are wired to it', () => {
    const page = src('src/pages/account/AccountContacts.jsx');
    assert.match(page, /\{ key: "last_activity_at", label: "Last Activity", defaultVisible: true, sortable: true \}/);
    assert.match(page, /DEFAULT_VISIBLE_KEYS = \[[^\]]*"last_activity_at"/);
    assert.match(page, /<LastActivityCell contact=\{c\} \/>/);
    assert.match(src('src/lib/contactListLocal.js'), /sortField === "last_activity_at"\) return compareByLastActivity\(a, b, sortDirection\)/);
    assert.match(page, /field: "last_activity_at", dir: "desc"/);
    assert.match(page, /const payload = stripServerContactFields\(\{/);
    assert.doesNotMatch(page, /last_contacted/, 'the Add contact form no longer stamps last_contacted');
    const agency = src('src/components/contacts/ContactsTab.jsx');
    assert.match(agency, /<LastActivityCell contact=\{c\} timeZone=\{displayTz\}/);
    assert.match(agency, /const payload = stripServerContactFields\(\{/);
    const panel = src('src/components/contacts/AddSmartListPanel.jsx');
    assert.doesNotMatch(panel, /"last_contacted"/);
    assert.match(src('src/utils/versionHistory.js'), /= stripServerContactFields\(c\);/);
    const cell = src('src/components/contacts/LastActivityCell.jsx');
    assert.match(cell, /resolveTimeZone\(timeZone\)/);
    assert.match(cell, /title=\{d\.title\}/);
  });
  it('firestore.rules keeps the fields server-only', () => {
    const rules = src('firestore.rules');
    const block = rules.slice(rules.indexOf('match /Contact/{docId}'), rules.indexOf('match /Contact/{docId}') + 900);
    assert.match(rules, /function contactServerKeys\(\) \{\s*return \['last_activity_at', 'last_activity_type'\];/);
    assert.match(block, /allow create: if [\s\S]*!request\.resource\.data\.keys\(\)\.hasAny\(contactServerKeys\(\)\)/);
    assert.match(block, /allow update: if [\s\S]*!request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasAny\(contactServerKeys\(\)\)/);
  });
});
