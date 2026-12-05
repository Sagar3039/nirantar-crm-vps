/**
 * The app side of a contact's country / time zone (src/lib/contactLocation.js) and of "Additional Emails" /
 * "Additional Phones" (src/lib/contactAdditional.js): the import mapping auto-matches the two headers to the built-in
 * lists (never to custom fields of that name), cells become lists, and the small-account list search finds them.
 * The server copies and the jobs are tested in server/test/contact-location.test.js.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { contactImportFields, autoMapContactColumns, buildContactImportRecords } from '../src/lib/contactImportModel.js';
import { effectiveContactLocation } from '../src/lib/contactLocation.js';
import { CONTACT_COUNTRY_OPTIONS, CONTACT_TIMEZONE_OPTIONS, withValue } from '../src/lib/contactLocationOptions.js';
import * as Local from '../src/lib/contactListLocal.js';

const CFS = [
  { id: 'cfAE', field_name: 'Additional Emails', object_type: 'Contact' },
  { id: 'cfAP', name: 'Additional Phones', object_type: 'Contact' },
  { id: 'cfInd', field_name: 'Industry', object_type: 'Contact' },
];

describe('import mapping: Additional Emails / Additional Phones', () => {
  const fields = contactImportFields(CFS);
  it('are standard fields; custom fields of that name are not offered', () => {
    assert.ok(fields.some((f) => f.standard && f.key === 'additional_emails' && f.label === 'Additional Emails'));
    assert.ok(fields.some((f) => f.standard && f.key === 'additional_phones' && f.label === 'Additional Phones'));
    assert.deepEqual(fields.filter((f) => f.custom).map((f) => f.label), ['Industry']);
  });
  it('headers auto-match, any case / spacing, and the other names', () => {
    assert.deepEqual(autoMapContactColumns(['Email', 'Additional Emails', 'ADDITIONAL  PHONES', 'Industry'], fields), ['email', 'additional_emails', 'additional_phones', 'cf:cfInd']);
    assert.deepEqual(autoMapContactColumns(['Additional Email', 'Additional Phone'], fields), ['additional_emails', 'additional_phones']);
    assert.deepEqual(autoMapContactColumns(['Other Emails', 'other_phones'], fields), ['additional_emails', 'additional_phones']);
  });
  it('cells become lists: split, trimmed, once each, never the primary; a blank primary takes the first', () => {
    const headers = ['Email', 'Phone', 'Additional Emails', 'Additional Phones'];
    const { records } = buildContactImportRecords({
      rows: [['a@x.com', '4075550100', 'b@x.com; A@x.com | c@x.com\nb@x.com', '407-555-0111, 4075550100'], ['', '', 'first@x.com,second@x.com', '']],
      mapping: autoMapContactColumns(headers, fields), fields,
    });
    assert.deepEqual(records[0].additional_emails, ['b@x.com', 'c@x.com']);
    assert.deepEqual(records[0].additional_phones, ['407-555-0111']);
    assert.equal(records[1].email, 'first@x.com');
    assert.deepEqual(records[1].additional_emails, ['second@x.com']);
    assert.ok(!('custom_fields' in records[0]));
  });
});

describe('contact country / time zone in the app', () => {
  it('a blank contact in a US sub-account is United States / America/New_York, whatever the browser says', () => {
    const e = effectiveContactLocation({ first_name: 'x' }, { id: 'S1', timezone: 'America/New_York', country: 'United States' });
    assert.deepEqual([e.country, e.timezone], ['United States', 'America/New_York']);
    assert.ok(CONTACT_COUNTRY_OPTIONS.includes(e.country));
    assert.ok(CONTACT_TIMEZONE_OPTIONS.includes('America/New_York'));
    assert.deepEqual(withValue(['a'], 'GMT-5 X'), ['GMT-5 X', 'a']);
  });
});

describe('small-account list search', () => {
  it('finds a contact by an additional email or phone', () => {
    const list = [{ id: '1', first_name: 'Ana', email: 'ana@x.com', additional_emails: ['work@x.com'], additional_phones: ['+1 407 555 0111'] }, { id: '2', first_name: 'Bo' }];
    const fn = Object.values(Local).find((f) => typeof f === 'function' && f.length >= 2);
    assert.ok(fn, 'filter function');
    assert.deepEqual(fn(list, { search: 'work@x' }).map((c) => c.id), ['1']);
    assert.deepEqual(fn(list, { search: '407 555 0111' }).map((c) => c.id), ['1']);
  });
});
