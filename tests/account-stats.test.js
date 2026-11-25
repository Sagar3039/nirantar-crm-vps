/**
 * Large sub-accounts: the pure parts behind the numbers and lookups that replaced "read every contact" (accountStats.js,
 * scopedContacts.js, the opportunity import's contact lookup). The counted numbers must equal what the browser works out
 * from a whole list.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  STATUS_KEYS, chunk, createdWindow, duplicatePhoneForms, inBatches, neighboursInList, periodWindows, retagged, statusCountsFrom,
  statusCountsOf, statusForms, tagsOfContacts, totalLabel,
} from '../src/lib/accountStatsModel.js';
import { periodTotals, CREATED_FIELDS } from '../src/components/marketing/reporting/reportData.js';
import { importContactKeys, phoneKey } from '../src/components/pipeline/manage/importModel.js';
import { SOURCE_MAX } from '../src/components/search/searchUtils.js';

describe('contacts by status', () => {
  const contacts = [
    { status: 'lead' }, { status: 'Lead' }, {}, { status: 'vip' }, { status: 'customer' }, { status: 'Customer' }, { status: 'CHURNED' },
    { status: 'prospect' }, { status: 'unqualified' }, { status: '' },
  ];

  it('counting by Firestore gives the same chart as counting the list', () => {
    const counted = Object.fromEntries(STATUS_KEYS.filter((k) => k !== 'lead').map((k) => [k, contacts.filter((c) => statusForms(k).includes(c.status)).length]));
    assert.deepEqual(statusCountsFrom(contacts.length, counted), statusCountsOf(contacts));
    assert.deepEqual(statusCountsOf(contacts), { lead: 5, prospect: 1, customer: 2, churned: 1, unqualified: 1 });
  });

  it('never shows a negative number of leads (counts taken a moment apart)', () => {
    assert.equal(statusCountsFrom(3, { customer: 5 }).lead, 0);
  });

  it('a status query stays within Firestore\'s 30 "in" values', () => {
    for (const k of STATUS_KEYS) assert.deepEqual(statusForms(k), [k, k[0].toUpperCase() + k.slice(1), k.toUpperCase()]);
  });
});

describe('new contacts, last 30 days vs the 30 before', () => {
  const now = new Date('2026-11-25T10:00:00.000Z');
  const at = (days, ms = 0) => ({ created_date: new Date(now.getTime() - days * 86400000 + ms).toISOString() });
  const contacts = [at(0), at(1), at(29.99), at(30, 1), at(30), at(45), at(60, 1), at(60), at(90)];

  it('the counted windows hold exactly what periodTotals counts', () => {
    const w = periodWindows(30, now);
    const count = ({ from, to }) => {
      const iso = createdWindow(from, to);
      return contacts.filter((c) => c.created_date > iso.from && c.created_date <= iso.to).length;
    };
    assert.deepEqual({ current: count(w.current), previous: count(w.previous) }, periodTotals(contacts, { fields: CREATED_FIELDS, now }));
  });

  it('back to back, no gap and no overlap', () => {
    const w = periodWindows(30, now);
    assert.equal(w.current.from, w.previous.to);
    assert.equal(w.current.to, now.getTime());
    assert.equal(w.current.to - w.current.from, w.previous.to - w.previous.from);
  });
});

describe('previous / next contact', () => {
  it('follows the list the person came from', () => {
    assert.deepEqual(neighboursInList(['a', 'b', 'c'], 'b'), { prevId: 'a', nextId: 'c' });
    assert.deepEqual(neighboursInList(['a', 'b', 'c'], 'a'), { prevId: null, nextId: 'b' });
    assert.deepEqual(neighboursInList(['a', 'b', 'c'], 'c'), { prevId: 'b', nextId: null });
  });

  it('answers null when there is no list or the contact is not in it', () => {
    assert.equal(neighboursInList(undefined, 'a'), null);
    assert.equal(neighboursInList(['x'], 'a'), null);
  });
});

describe('duplicate check', () => {
  it('also looks a phone up without its country code', () => {
    assert.deepEqual(duplicatePhoneForms('+91 98300 12345'), ['+91 98300 12345', '9830012345']);
    assert.deepEqual(duplicatePhoneForms('98300 12345'), ['98300 12345']);
    assert.deepEqual(duplicatePhoneForms(''), []);
  });
});

describe('list sizes in words', () => {
  it('exact when known, "+" when only a first part is', () => {
    assert.equal(totalLabel({ total: 78883, complete: false, contacts: new Array(300) }), (78883).toLocaleString());
    assert.equal(totalLabel({ total: 12, complete: true, contacts: new Array(12) }), '12');
    assert.equal(totalLabel({ total: 0, complete: true, contacts: [] }), '0');
    // contactsData reports the part it has when it could not count: never shown as the total.
    assert.equal(totalLabel({ total: 300, complete: false, contacts: new Array(300) }), `${(2000).toLocaleString()}+`);
    assert.equal(totalLabel({ total: null, complete: false, contacts: new Array(40) }), '40+');
  });
});

describe('tags', () => {
  it('collects a list\'s tags whatever their case', () => {
    const tags = tagsOfContacts([
      { tags: ['VIP', ' Lead '], created_date: '2026-02-01T00:00:00Z' },
      { tags: ['vip', '', null], created_date: '2026-01-01T00:00:00Z', updated_date: '2026-03-01T00:00:00Z' },
      { tags: 'broken' }, {},
    ]);
    assert.deepEqual([...tags.keys()].sort(), ['lead', 'vip']);
    assert.deepEqual(tags.get('vip'), { name: 'VIP', count: 2, earliestDate: '2026-01-01T00:00:00Z', latestDate: '2026-03-01T00:00:00Z' });
  });

  it('renames or removes one tag of a contact, or leaves the contact alone', () => {
    assert.deepEqual(retagged(['VIP', 'x'], 'vip', 'Gold'), ['Gold', 'x']);
    assert.deepEqual(retagged(['VIP', 'x'], 'vip'), ['x']);
    assert.equal(retagged(['x'], 'vip', 'Gold'), null);
    assert.equal(retagged(undefined, 'vip'), null);
  });
});

describe('batches', () => {
  it('keeps the order and never runs more than `size` at once', async () => {
    let running = 0;
    let most = 0;
    const out = await inBatches([1, 2, 3, 4, 5], 2, async (n) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 2));
      running -= 1;
      return n * 10;
    });
    assert.deepEqual(out, [10, 20, 30, 40, 50]);
    assert.equal(most, 2);
    assert.deepEqual(chunk([1, 2, 3], 2), [[1, 2], [3]]);
  });

  it('the top-bar search reads a bounded number of deals and appointments', () => {
    assert.ok(SOURCE_MAX > 0 && SOURCE_MAX <= 5000);
  });
});

describe('opportunity import: existing contacts are looked up by what the file holds', () => {
  const rows = [
    { contact: { email: 'A@x.com', phone: '+91 98300 12345' } },
    { contact: { email: 'a@X.com', phone: '' } },
    { contact: { email: '', phone: '098300 12345' } },
    { contact: { email: 'b@x.com', phone: '+1 555 000 1111' } },
    { contact: { email: 'c@x.com', phone: '123' }, errors: ['No stage'] },
    { contact: {} },
  ];

  it('each email and phone once, as typed; rows that are not imported are left out', () => {
    const keys = importContactKeys(rows);
    assert.deepEqual(keys.emails, ['A@x.com', 'b@x.com']);
    assert.deepEqual(keys.phones.map(phoneKey), ['9830012345', '5550001111']);
  });

  it('a row whose email already found a contact needs no phone lookup', () => {
    assert.deepEqual(importContactKeys(rows, new Set(['b@x.com'])).phones.map(phoneKey), ['9830012345']);
    // row 3 has only the phone, so it stays even though row 1's email was found
    assert.deepEqual(importContactKeys(rows, new Set(['a@x.com', 'b@x.com'])).phones, ['098300 12345']);
  });
});
