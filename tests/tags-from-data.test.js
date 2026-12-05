/**
 * Tags from data: a CSV "Tags" column (GoHighLevel exports: "VIP, Lead"), "Also add value as a tag" on any column, and
 * the preview / "Tag by field value" helpers. The server copy (server/src/lib/tags.js) is checked to agree.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanTagValue, splitTagCell, tagFromValue, tagsFromCell, tagCounts, tagPreviewText,
} from '../src/lib/tagNames.js';
import * as server from '../server/src/lib/tags.js';
import { autoMapContactColumns, buildContactImportRecords, buildContactImportRecordsAsync, contactImportFields, tagColumnList } from '../src/lib/contactImportModel.js';
import { parseRFC4180Csv } from '../src/utils/csvHelper.js';

describe('splitting and normalising tag cells', () => {
  it('splits on , ; | and line breaks, trims, drops quotes and blanks, keeps the first spelling once', () => {
    assert.deepEqual(splitTagCell('VIP, Lead'), ['VIP', 'Lead']);
    assert.deepEqual(splitTagCell(' a ;b|c\nd\r\ne '), ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(splitTagCell('"VIP", \'Lead\', “Hot”'), ['VIP', 'Lead', 'Hot']);
    assert.deepEqual(splitTagCell('Lead, lead , LEAD,, ,'), ['Lead']);
    assert.deepEqual(splitTagCell('  New   York  Leads '), ['New York Leads'], 'inner spaces kept, single-spaced');
    assert.deepEqual(splitTagCell(''), []);
    assert.deepEqual(splitTagCell(null), []);
    assert.deepEqual(splitTagCell(['a, b', 'c']), ['a', 'b', 'c']);
    assert.deepEqual(splitTagCell('a, b', { split: false }), ['a, b']);
    assert.equal(cleanTagValue('x'.repeat(150)).length, 100);
    assert.equal(cleanTagValue(true), '');
    assert.equal(cleanTagValue(42), '42');
  });

  it('prefixes values and counts them for the preview (one tag per spelling group, the most common spelling)', () => {
    assert.equal(tagFromValue('Florida', 'State:'), 'State: Florida');
    assert.equal(tagFromValue(' florida ', ''), 'florida');
    assert.equal(tagFromValue('', 'State:'), '');
    assert.deepEqual(tagsFromCell('Florida, Texas', { split: false }), ['Florida, Texas']);
    assert.deepEqual(tagsFromCell('Florida, Texas', { split: true, prefix: 'State:' }), ['State: Florida', 'State: Texas']);
    const counts = tagCounts(['Florida', 'florida ', 'Florida', 'Texas', '', null, 'texas', 'Texas', 'Ohio']);
    assert.deepEqual(counts, [{ name: 'Florida', count: 3 }, { name: 'Texas', count: 3 }, { name: 'Ohio', count: 1 }]);
    assert.deepEqual(tagCounts(['ohio'], {}, [{ name: 'OHIO' }]), [{ name: 'OHIO', count: 1 }], 'the sub-account spelling wins');
    assert.equal(tagPreviewText(counts), 'Will create 3 tags, e.g. Florida (3), Texas (3), Ohio (1)');
    assert.equal(tagPreviewText([]), 'No tags: every cell in this column is empty.');
    assert.match(tagPreviewText([...counts, { name: 'Utah', count: 1 }]), /…$/);
  });

  it('the server copy gives the same tags', () => {
    const cells = ['VIP, Lead', '"a" ; b | c', ' Lead , lead ', 'x'.repeat(120), '', 'New   York', '“Hot”, ‘Cold’'];
    for (const c of cells) assert.deepEqual(server.splitTagCell(c), splitTagCell(c), c);
    for (const [v, p] of [['Florida', 'State:'], [' texas ', ''], ['', 'x']]) assert.equal(server.tagFromValue(v, p), tagFromValue(v, p));
    const known = new Map([['lead', 'Lead']]);
    assert.deepEqual(server.canonicalTags(['lead', 'VIP', 'vip', 'New'], known), ['Lead', 'VIP', 'New']);
    assert.equal(known.get('new'), 'New', 'a new tag is remembered for the next rows');
  });
});

describe('CSV import: the Tags field', () => {
  const fields = contactImportFields();
  it('auto-maps Tags / Tag / tags / Contact Tags, as GoHighLevel names the column', () => {
    for (const h of ['Tags', 'Tag', 'tags', 'TAGS', 'Contact Tags', '{{contact.tags}}']) {
      assert.deepEqual(autoMapContactColumns(['Email', h], fields), ['email', 'tags'], h);
    }
  });

  it('a GoHighLevel export: each row gets its own tags, quoted cells with commas and spaces', () => {
    const csv = [
      'Contact Id,First Name,Last Name,Email,Phone,Tags,State',
      'ghl1,Asha,Rao,asha@x.test,+15550001,"vip, lead, Website Form",Florida',
      'ghl2,Ben,Ng,ben@x.test,+15550002,"Cold Call;  New   York  List ",texas',
      'ghl3,Cy,Do,cy@x.test,+15550003,,Texas',
      'ghl4,Di,Li,di@x.test,+15550004,"""quoted"", Lead|LEAD",',
    ].join('\n');
    const [headers, ...rows] = parseRFC4180Csv(csv);
    const mapping = autoMapContactColumns(headers, fields);
    assert.equal(mapping[5], 'tags');
    const { records } = buildContactImportRecords({ rows, mapping, fields, now: '2026-01-01T00:00:00.000Z' });
    assert.deepEqual(records.map((r) => r.tags), [
      ['vip', 'lead', 'Website Form'],
      ['Cold Call', 'New York List'],
      [],
      ['quoted', 'Lead'],
    ]);
  });

  it('"Also add value as a tag" on State (prefix optional, empty cells add nothing, split only when asked)', () => {
    const headers = ['Email', 'State', 'Industry', 'Tags'];
    const rows = [
      ['a@x.test', 'Florida', 'Food, Retail', 'VIP'],
      ['b@x.test', 'florida ', '', ''],
      ['c@x.test', '', 'Retail', ''],
    ];
    const mapping = autoMapContactColumns(headers, fields);
    assert.equal(mapping[2], '', 'Industry is not a standard field: unmapped, still taggable');
    const tagColumns = { 1: { on: true }, 2: { on: true, prefix: 'Industry:', split: true } };
    assert.deepEqual(tagColumnList(tagColumns), [[1, { prefix: '', split: false }], [2, { prefix: 'Industry:', split: true }]]);
    const { records } = buildContactImportRecords({ rows, mapping, fields, tagColumns });
    assert.deepEqual(records.map((r) => r.tags), [
      ['VIP', 'Florida', 'Industry: Food', 'Industry: Retail'],
      ['florida'],
      ['Industry: Retail'],
    ]);
    assert.equal(records[0].state, 'Florida', 'the column still fills its field');
    const off = buildContactImportRecords({ rows, mapping, fields, tagColumns: { 1: { on: false } } });
    assert.deepEqual(off.records.map((r) => r.tags), [['VIP'], [], []]);
  });

  it('a 166,000-row GoHighLevel file: every row keeps its own tags', async () => {
    const n = 166000;
    const rows = Array.from({ length: n }, (_, i) => [`p${i}@x.test`, `Tag ${i % 7}, Lead, "Batch ${i % 3}"`]);
    const fieldsFor = autoMapContactColumns(['Email', 'Tags'], fields);
    const t0 = Date.now();
    const res = await buildContactImportRecordsAsync({ rows, mapping: fieldsFor, fields });
    assert.equal(res.records.length, n);
    assert.deepEqual(res.records[0].tags, ['Tag 0', 'Lead', 'Batch 0']);
    assert.deepEqual(res.records[n - 1].tags, [`Tag ${(n - 1) % 7}`, 'Lead', `Batch ${(n - 1) % 3}`]);
    assert.ok(Date.now() - t0 < 60000, 'fast enough for the browser');
  });
});
