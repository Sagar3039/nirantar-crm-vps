/**
 * Contact CSV import + custom fields (owner report 2026-11-23: "custom values are not working properly in bulk
 * importing"). The import wizard offered a hard-coded list of slugs (opportunity / business fields included) and wrote
 * mapped values as top-level contact keys, while the contact page, smart lists, merge tags and the export read
 * custom values from contact.custom_fields[<CustomField id>].
 *
 * Fixture: the 43 CustomField docs Settings > Custom Fields seeds (23 Contact, 10 Opportunity, 10 Business - what
 * sub-account nRfdfjqM3WvMGV0DmONY has), plus one user-made Contact field of every type.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as V from '../src/lib/customFieldValues.js';
import * as CI from '../src/lib/contactImportModel.js';
import * as M from '../src/lib/bulkActionModel.js';
import * as OI from '../src/components/pipeline/manage/importModel.js';
import { isOpportunityCustomField } from '../src/components/pipeline/modal/opportunityForm.js';
import {
  parseRFC4180Csv, exportContactsToCsv, parseContactsCsvReport, buildImportUpdate, batchImportContacts, planContactImport,
} from '../src/utils/csvHelper.js';

const SEEDED = [
  ['First Name', 'text', 'Contact', 'Contact'], ['Last Name', 'text', 'Contact', 'Contact'], ['Email', 'text', 'Contact', 'Contact'],
  ['Phone', 'text', 'Contact', 'Contact'], ['Date Of Birth', 'date', 'Contact', 'Contact'], ['Contact Source', 'dropdown', 'Contact', 'Contact'],
  ['Contact Type', 'dropdown', 'Contact', 'Contact'], ['Company LinkedIn URL', 'text', 'Additional Info', 'Contact'],
  ['Company Size', 'text', 'Additional Info', 'Contact'], ['Experience', 'text', 'Additional Info', 'Contact'],
  ['Socials', 'text', 'Additional Info', 'Contact'], ['Other URL', 'text', 'Additional Info', 'Contact'],
  ['Industry', 'text', 'Additional Info', 'Contact'], ['Designation', 'text', 'Additional Info', 'Contact'],
  ['LinkedIn URL', 'text', 'General Info', 'Contact'], ['Tags', 'text', 'General Info', 'Contact'], ['Notes', 'textarea', 'General Info', 'Contact'],
  ['Address', 'text', 'General Info', 'Contact'], ['City', 'text', 'General Info', 'Contact'], ['State', 'text', 'General Info', 'Contact'],
  ['Country', 'dropdown', 'Company Info', 'Contact'], ['Postal Code', 'text', 'Company Info', 'Contact'], ['Website', 'text', 'Company Info', 'Contact'],
  ['Deal Value', 'number', 'Opportunity Details', 'Opportunity'], ['Probability', 'number', 'Opportunity Details', 'Opportunity'],
  ['Close Date', 'date', 'Opportunity Details', 'Opportunity'], ['Stage', 'dropdown', 'Opportunity Details', 'Opportunity'],
  ['Source', 'dropdown', 'Opportunity Details', 'Opportunity'], ['Lost Reason', 'text', 'Opportunity Details', 'Opportunity'],
  ['Campaign', 'text', 'Opportunity Details', 'Opportunity'], ['Assigned To', 'text', 'Opportunity Details', 'Opportunity'],
  ['Created By', 'text', 'Opportunity Details', 'Opportunity'], ['Opportunity Notes', 'textarea', 'Opportunity Details', 'Opportunity'],
  ['Business Name', 'text', 'Company Info', 'Business'], ['Business Industry', 'dropdown', 'Company Info', 'Business'],
  ['Employee Count', 'number', 'Company Info', 'Business'], ['Annual Revenue', 'number', 'Company Info', 'Business'],
  ['Business Website', 'text', 'Company Info', 'Business'], ['Business Country', 'dropdown', 'Company Info', 'Business'],
  ['Business Postal Code', 'text', 'Company Info', 'Business'], ['Time Zone', 'dropdown', 'Company Info', 'Business'],
  ['Currency', 'dropdown', 'Company Info', 'Business'], ['Business Description', 'textarea', 'Company Info', 'Business'],
];
const slug = (n) => n.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
// Firestore auto ids are [A-Za-z0-9]{20} and may start with a digit: every other one here does.
const SEEDED_DOCS = SEEDED.map(([field_name, field_type, folder, object_type], i) => ({
  id: `${i % 2 ? `${i}x` : 'f'}${slug(field_name).replace(/_/g, '')}`, field_name, field_type, folder, object_type,
  unique_key: `{{${object_type.toLowerCase()}.${slug(field_name)}}}`, sub_account_id: 'acc1',
}));
const USER_DOCS = [
  { id: '9budget', field_name: 'Budget', field_type: 'number', folder: 'Deal Info', object_type: 'Contact', unique_key: '{{contact.budget}}' },
  { id: 'anniv', field_name: 'Anniversary', field_type: 'date', folder: 'Deal Info', object_type: 'Contact', unique_key: '{{contact.anniversary}}' },
  { id: '4vip', field_name: 'VIP', field_type: 'checkbox', object_type: 'Contact', unique_key: '{{contact.vip}}' },
  { id: 'tier', field_name: 'Lead Tier', field_type: 'dropdown', options: ['Gold', 'Silver', 'Bronze'], object_type: 'Contact', unique_key: '{{contact.lead_tier}}' },
  { id: 'reqs', field_name: 'Requirements', field_type: 'textarea', object_type: 'contact', unique_key: '{{contact.requirements}}' },
];
const DOCS = [...SEEDED_DOCS, ...USER_DOCS];
const byName = (name, obj = 'Contact') => DOCS.find((d) => d.field_name === name && (d.object_type || 'Contact').toLowerCase() === obj.toLowerCase());
const cfKey = (name) => `cf:${byName(name).id}`;
const FIELDS = CI.contactImportFields(DOCS);

const csvOf = (lines) => parseRFC4180Csv(lines.join('\n'));
const records = (lines, opts = {}) => {
  const table = csvOf(lines);
  const mapping = opts.mapping || CI.autoMapContactColumns(table[0], FIELDS);
  return { mapping, ...CI.buildContactImportRecords({ rows: table.slice(1), mapping, fields: FIELDS, accountId: 'acc1', fileName: 'f.csv', now: '2026-11-23T00:00:00.000Z', ...opts }) };
};

describe('the fields a contact import offers', () => {
  const keys = FIELDS.map((f) => f.key);
  const labels = FIELDS.map((f) => f.label);

  it('only Contact custom fields, each as cf:<CustomField id>, never Opportunity or Business ones', () => {
    for (const name of ['Industry', 'Designation', 'Experience', 'Company Size', 'Socials', 'Other URL', 'Company LinkedIn URL', 'Notes', 'Budget', 'Anniversary', 'VIP', 'Lead Tier', 'Requirements']) {
      assert.ok(keys.includes(cfKey(name)), `${name} is offered`);
    }
    for (const d of DOCS.filter((x) => x.object_type !== 'Contact' && x.object_type !== 'contact')) {
      assert.ok(!keys.includes(`cf:${d.id}`), `${d.object_type} field ${d.field_name} is not offered for contacts`);
    }
    for (const stray of ['deal_value', 'probability', 'stage', 'close_date', 'lost_reason', 'currency', 'opportunity_notes', 'campaign', 'business_website', 'business_industry', 'business_description', 'business_postal_code', 'employee_count', 'annual_revenue', 'business_country', 'created_by', 'designation', 'industry', 'experience', 'company_size', 'socials', 'other_url', 'notes', 'company_linkedin_url', 'contact_type']) {
      assert.ok(!keys.includes(stray), `no bare "${stray}" target`);
    }
  });

  it('custom fields named like a standard field collapse into the standard field', () => {
    for (const name of ['First Name', 'Last Name', 'Email', 'Phone', 'Tags', 'City', 'State', 'Country', 'Address', 'Postal Code', 'Website', 'Date Of Birth', 'LinkedIn URL', 'Contact Source', 'Contact Type']) {
      assert.ok(!keys.includes(cfKey(name)), `${name} custom field is not listed twice`);
    }
    assert.equal(labels.filter((l) => l === 'First Name').length, 1);
  });

  it('groups: standard fields first, then custom fields under their folder, each with its type', () => {
    const groups = CI.fieldGroups(FIELDS);
    assert.equal(groups[0].label, 'Standard fields');
    assert.ok(groups[0].fields.every((f) => !f.custom));
    const additional = groups.find((g) => g.label === 'Additional Info');
    assert.ok(additional.fields.some((f) => f.label === 'Industry'));
    assert.ok(groups.find((g) => g.label === 'Custom fields').fields.some((f) => f.label === 'VIP'), 'no folder: "Custom fields"');
    assert.equal(FIELDS.find((f) => f.key === cfKey('Anniversary')).typeLabel, 'Date');
    assert.equal(FIELDS.find((f) => f.key === cfKey('Lead Tier')).typeLabel, 'Dropdown');
    assert.equal(FIELDS.find((f) => f.key === cfKey('Budget')).typeLabel, 'Number');
    assert.equal(FIELDS.find((f) => f.key === 'date_of_birth').typeLabel, 'Date');
  });

  it('filters by text on the label, the folder or the type', () => {
    const groups = CI.fieldGroups(FIELDS, 'comp');
    const shown = groups.flatMap((g) => g.fields.map((f) => f.label));
    assert.ok(shown.includes('Company Size') && shown.includes('Company LinkedIn URL'));
    assert.ok(!shown.includes('Email'));
    assert.ok(CI.fieldGroups(FIELDS, 'date').flatMap((g) => g.fields).some((f) => f.label === 'Anniversary'), 'type "date" finds date fields');
    assert.deepEqual(CI.fieldGroups(FIELDS, 'zzz'), []);
  });
});

describe('auto-matching file columns', () => {
  it('the columns from the live check map to the right fields', () => {
    const headers = ['First Name', 'Last Name', 'Email', 'Phone', 'Tags', 'City', 'Designation', 'Industry', 'LinkedIn URL', 'Date Of Birth', 'Contact Source', 'Experience', 'Company Size'];
    assert.deepEqual(CI.autoMapContactColumns(headers, FIELDS), [
      'first_name', 'last_name', 'email', 'phone', 'tags', 'city', cfKey('Designation'), cfKey('Industry'), 'linkedin', 'date_of_birth', 'source', cfKey('Experience'), cfKey('Company Size'),
    ]);
  });

  it('ignores case, spacing, underscores and merge-tag wrapping', () => {
    const headers = ['  first_NAME ', 'E-mail', 'company_size', '{{contact.industry}}', 'lead tier', 'VIP ', 'BUDGET'];
    assert.deepEqual(CI.autoMapContactColumns(headers, FIELDS), ['first_name', 'email', cfKey('Company Size'), cfKey('Industry'), cfKey('Lead Tier'), cfKey('VIP'), cfKey('Budget')]);
  });

  it('a synonym of a standard field is used only when no custom field has that exact name', () => {
    assert.equal(CI.autoMapContactColumns(['Designation'], FIELDS)[0], cfKey('Designation'));
    const noCustom = CI.contactImportFields([]);
    assert.equal(CI.autoMapContactColumns(['Designation'], noCustom)[0], 'job_title');
    assert.equal(CI.autoMapContactColumns(['Mobile Number', 'Pin Code'], noCustom).join(), 'phone,postal_code');
  });

  it('never maps to another object\'s field, and each field once (first column wins)', () => {
    const m = CI.autoMapContactColumns(['Deal Value', 'Close Date', 'Probability', 'Stage', 'Business Website', 'First Name', 'First Name'], FIELDS);
    assert.deepEqual(m, ['', '', '', '', '', 'first_name', '']);
  });
});

describe('custom field values by type', () => {
  const cf = (name) => byName(name);
  it('dates: DD/MM/YYYY by default (India), YYYY-MM-DD, DD-MM-YYYY, "14 May 1990", two-digit years', () => {
    assert.deepEqual(V.parseImportDate('15/08/1988'), { value: '1988-08-15' });
    assert.deepEqual(V.parseImportDate('1990-05-14'), { value: '1990-05-14' });
    assert.deepEqual(V.parseImportDate('15-08-1988'), { value: '1988-08-15' });
    assert.deepEqual(V.parseImportDate('05/06/1990'), { value: '1990-06-05' }, 'ambiguous: day first');
    assert.deepEqual(V.parseImportDate('05/06/1990', 'mdy'), { value: '1990-05-06' });
    assert.deepEqual(V.parseImportDate('14 May 1990'), { value: '1990-05-14' });
    assert.deepEqual(V.parseImportDate('May 14, 1990'), { value: '1990-05-14' });
    assert.deepEqual(V.parseImportDate('14-Aug-88'), { value: '1988-08-14' });
    assert.deepEqual(V.parseImportDate('15/08/88'), { value: '1988-08-15' });
    assert.deepEqual(V.parseImportDate('2026-11-20T18:30:00.000Z'), { value: '2026-11-20' });
    assert.ok(V.parseImportDate('31/02/1990').error);
    assert.ok(V.parseImportDate('soon').error);
    assert.equal(V.parseImportDate('').value, null);
  });
  it('month first only when the column shows it (a middle part over 12)', () => {
    assert.equal(V.detectDateOrder(['01/02/1990', '03/04/1991']), 'dmy');
    assert.equal(V.detectDateOrder(['01/02/1990', '08/15/1988']), 'mdy');
    assert.equal(V.detectDateOrder(['15/08/1988']), 'dmy');
    assert.equal(V.hasAmbiguousDates(['01/02/1990']), true);
    assert.equal(V.hasAmbiguousDates(['15/08/1988', '1990-01-02']), false);
  });
  it('numbers drop commas, ₹ / $ / Rs. and a % sign; text is an error', () => {
    assert.deepEqual(V.coerceCustomFieldValue(cf('Budget'), '₹1,50,000'), { value: 150000 });
    assert.deepEqual(V.coerceCustomFieldValue(cf('Budget'), '$1,250.50'), { value: 1250.5 });
    assert.deepEqual(V.coerceCustomFieldValue(cf('Budget'), 'Rs. 500'), { value: 500 });
    assert.deepEqual(V.coerceCustomFieldValue(cf('Budget'), '45%'), { value: 45 });
    assert.match(V.coerceCustomFieldValue(cf('Budget'), 'about 5k').error, /isn't a number for Budget/);
  });
  it('checkbox: Yes / No / TRUE / 1 / 0 / ✓', () => {
    for (const yes of ['Yes', 'TRUE', 'y', '1', '✓', 'checked']) assert.deepEqual(V.coerceCustomFieldValue(cf('VIP'), yes), { value: true }, yes);
    for (const no of ['No', 'false', 'N', '0', 'unchecked']) assert.deepEqual(V.coerceCustomFieldValue(cf('VIP'), no), { value: false }, no);
    assert.match(V.coerceCustomFieldValue(cf('VIP'), 'maybe').error, /VIP/);
  });
  it('dropdown: matched to an option ignoring case and spaces, stored as the option is written', () => {
    assert.deepEqual(V.coerceCustomFieldValue(cf('Lead Tier'), '  gold '), { value: 'Gold' });
    assert.deepEqual(V.coerceCustomFieldValue(cf('Lead Tier'), 'SILVER'), { value: 'Silver' });
    assert.match(V.coerceCustomFieldValue(cf('Lead Tier'), 'Platinum').error, /“Platinum” isn't an option for Lead Tier/);
    assert.deepEqual(V.coerceCustomFieldValue({ id: 'x', field_name: 'Any', field_type: 'dropdown', options: [] }, 'Free text'), { value: 'Free text' }, 'a dropdown without options keeps the text');
  });
  it('multi-select (and checkbox fields with options) split on commas', () => {
    const multi = { id: 'm', field_name: 'Channels', field_type: 'multiple_options', options: ['SMS', 'Email', 'WhatsApp'] };
    assert.deepEqual(V.coerceCustomFieldValue(multi, 'sms, whatsapp'), { value: ['SMS', 'WhatsApp'] });
    assert.deepEqual(V.coerceCustomFieldValue({ ...multi, field_type: 'checkbox' }, 'Email;SMS'), { value: ['Email', 'SMS'] });
    assert.ok(V.coerceCustomFieldValue(multi, 'sms, fax').error);
  });
  it('text and paragraphs are kept as written', () => {
    assert.deepEqual(V.coerceCustomFieldValue(cf('Requirements'), 'Line 1\nLine 2, with "quotes"'), { value: 'Line 1\nLine 2, with "quotes"' });
    assert.deepEqual(V.coerceCustomFieldValue(cf('Industry'), 'Dental'), { value: 'Dental' });
  });
});

describe('import rows -> contact records', () => {
  it('stores custom values in custom_fields[<field id>] in their type, standard fields at the top level', () => {
    const { records: recs, invalid } = records([
      'First Name,Email,Industry,Designation,Budget,Anniversary,VIP,Lead Tier,Requirements,Date Of Birth,Contact Type',
      'Asha,asha@x.com,Dental,Owner,"₹1,50,000",15/08/2015,Yes,gold,"Needs a demo, soon",15/08/1988,Customer',
    ]);
    assert.equal(invalid.length, 0);
    const r = recs[0];
    assert.equal(r.first_name, 'Asha');
    assert.equal(r.date_of_birth, '1988-08-15');
    assert.equal(r.status, 'customer');
    assert.deepEqual(r.custom_fields, {
      [byName('Industry').id]: 'Dental', [byName('Designation').id]: 'Owner', [byName('Budget').id]: 150000,
      [byName('Anniversary').id]: '2015-08-15', [byName('VIP').id]: true, [byName('Lead Tier').id]: 'Gold',
      [byName('Requirements').id]: 'Needs a demo, soon',
    });
    for (const stray of ['industry', 'designation', 'budget', 'job_title', 'Industry', 'contact_type']) assert.ok(!(stray in r), `no top-level "${stray}"`);
    assert.equal(r._row, 2);
    assert.equal(r.sub_account_id, 'acc1');
  });

  it('an invalid value leaves that field out, keeps the row, and says why', () => {
    const { records: recs } = records([
      'First Name,Email,Lead Tier,Budget,Anniversary,Date Of Birth',
      'Ravi,ravi@x.com,Platinum,lots,31/02/2020,99/99/1999',
    ]);
    assert.equal(recs.length, 1);
    assert.equal(recs[0].first_name, 'Ravi');
    assert.equal(recs[0].custom_fields, undefined);
    assert.equal(recs[0].date_of_birth, undefined);
    assert.equal(recs[0]._warnings.length, 4);
    assert.match(recs[0]._warnings[0], /“Platinum” isn't an option for Lead Tier/);
    assert.match(recs[0]._warnings[1], /Budget/);
    assert.match(recs[0]._warnings.join(' '), /Date Of Birth/);
  });

  it('a date column is read month first only when the column itself says so; the wizard can force the order', () => {
    const lines = ['First Name,Anniversary', 'A,01/02/2020', 'B,08/15/2021'];
    const auto = records(lines);
    assert.equal(auto.records[0].custom_fields[byName('Anniversary').id], '2020-01-02', 'B has 15 in the middle: month first');
    const forced = records(['First Name,Anniversary', 'A,01/02/2020'], { dateOrder: 'mdy' });
    assert.equal(forced.records[0].custom_fields[byName('Anniversary').id], '2020-01-02');
    const dmy = records(['First Name,Anniversary', 'A,01/02/2020']);
    assert.equal(dmy.records[0].custom_fields[byName('Anniversary').id], '2020-02-01', 'Indian default: day first');
  });

  it('"Don\'t update empty values" off: a blank cell clears the field on update; Contact ID is only used for matching', () => {
    const lines = ['Contact ID,First Name,Email,Industry,City', 'c1,Asha,asha@x.com,,'];
    const table = csvOf(lines);
    const mapping = CI.autoMapContactColumns(table[0], FIELDS);
    const { records: recs } = CI.buildContactImportRecords({ rows: table.slice(1), mapping, fields: FIELDS, skipEmpty: { 3: false } });
    assert.deepEqual(recs[0]._clear, [`custom_fields.${byName('Industry').id}`]);
    assert.equal(recs[0]._contact_id, 'c1');
    assert.ok(!('id' in recs[0]) && !('city' in recs[0]));
  });

  it('a row with nothing in its mapped columns is reported with its line', () => {
    const { records: recs, invalid } = records(['First Name,Email,Notes', 'A,a@x.com,', ',,', 'B,b@x.com,x'], { mapping: ['first_name', 'email', ''] });
    assert.equal(recs.length, 2);
    assert.deepEqual(invalid, []);
    const r2 = records(['First Name,Email,Notes', 'A,a@x.com,', ',,hi'], { mapping: ['first_name', 'email', ''] });
    assert.deepEqual(r2.invalid.map((i) => i.row), [3]);
  });
});

describe('update-existing imports merge custom fields', () => {
  const ind = byName('Industry').id;      // starts with a letter
  const budget = byName('Budget').id;     // starts with a digit
  const apply = (doc, patch) => {
    const out = JSON.parse(JSON.stringify(doc));
    for (const [k, v] of Object.entries(patch)) {
      if (k.includes('.')) { const [a, b] = [k.slice(0, k.indexOf('.')), k.slice(k.indexOf('.') + 1)]; out[a] = { ...(out[a] || {}), [b]: v }; } else out[k] = v;
    }
    return out;
  };

  it('only the mapped custom fields change, by field path (ids may start with a digit)', () => {
    const existing = { id: 'c1', email: 'a@x.com', custom_fields: { keep: 'me', [ind]: 'Old', [budget]: 1 } };
    const patch = buildImportUpdate({ email: 'a@x.com', custom_fields: { [ind]: 'Dental', [budget]: 5000 } }, existing);
    assert.deepEqual(patch, { [`custom_fields.${ind}`]: 'Dental', [`custom_fields.${budget}`]: 5000 });
    const keys = Object.keys(patch);
    assert.ok(!(keys.includes('custom_fields') && keys.some((k) => k.startsWith('custom_fields.'))), 'never both the map and a path inside it (Firestore rejects that)');
    assert.deepEqual(apply(existing, patch).custom_fields, { keep: 'me', [ind]: 'Dental', [budget]: 5000 });
  });

  it('a key that cannot be a field path is merged into the full map, without a second path inside it', () => {
    const existing = { id: 'c1', custom_fields: { keep: 'me' } };
    const patch = buildImportUpdate({ custom_fields: { 'a.b': 'x', [ind]: 'Dental' } }, existing);
    assert.deepEqual(patch, { custom_fields: { keep: 'me', 'a.b': 'x', [ind]: 'Dental' } });
  });

  it('cleared columns blank the field only when the contact has a value; unmapped fields never change', () => {
    const existing = { id: 'c1', city: 'Pune', custom_fields: { [ind]: 'Old', other: 'stay' } };
    const patch = buildImportUpdate({ first_name: 'A', _clear: [`custom_fields.${ind}`, 'city', 'custom_fields.missing', 'email'] }, existing);
    assert.deepEqual(patch, { first_name: 'A', [`custom_fields.${ind}`]: '', city: '' });
  });

  it('matches on Contact ID first, then email, then phone; internal keys are never written', async () => {
    const existing = [{ id: 'c1', email: 'one@x.com', custom_fields: { keep: 1 } }, { id: 'c2', email: 'two@x.com' }];
    const plan = planContactImport([{ email: 'two@x.com', _contact_id: 'c1' }, { email: 'two@x.com' }, { email: 'x@x.com', _contact_id: 'nope' }], existing, { mode: 'create_update' });
    assert.deepEqual(plan.map((p) => p.action === 'update' ? p.target.id : p.action), ['c1', 'c2', 'create']);

    const writes = [];
    const write = { add: async (d) => { writes.push(['add', d]); return { id: 'n1' }; }, update: async (id, d) => { writes.push(['update', id, d]); } };
    const res = await batchImportContacts(
      [{ first_name: 'One', email: 'one@x.com', _contact_id: 'c1', custom_fields: { [ind]: 'Dental' } }, { first_name: 'New', email: 'new@x.com', _contact_id: 'zz', _clear: ['city'], custom_fields: { [budget]: 7 } }],
      null, existing, null, { mode: 'create_update', write },
    );
    assert.equal(res.updated, 1);
    assert.equal(res.imported, 1);
    const upd = writes.find((w) => w[0] === 'update')[2];
    assert.equal(upd[`custom_fields.${ind}`], 'Dental');
    assert.ok(!('custom_fields' in upd), 'the whole map is not rewritten');
    const add = writes.find((w) => w[0] === 'add')[1];
    for (const k of Object.keys(add)) assert.ok(!k.startsWith('_'), `internal key ${k} not written`);
    assert.deepEqual(add.custom_fields, { [budget]: 7 });
    assert.deepEqual(res.written.sort(), [0, 1]);
  });
});

describe('export -> import round trip', () => {
  const contacts = [{
    id: 'c1', first_name: 'Asha', last_name: 'Rao', email: 'asha@x.com', phone: '+91 98765 43210', company: 'Rao Dental', status: 'customer',
    source: 'website', tags: ['vip', 'dental'], city: 'Pune', date_of_birth: '1988-08-15', created_date: '2026-11-20T10:00:00.000Z',
    custom_fields: {
      [byName('Industry').id]: 'Dental', [byName('Budget').id]: 150000, [byName('Anniversary').id]: '2015-08-15', [byName('VIP').id]: true,
      [byName('Lead Tier').id]: 'Gold', [byName('Requirements').id]: 'Line 1\nLine 2, "quoted"', Designation: 'Owner',
    },
  }, {
    id: '7c2', first_name: 'Ravi', email: 'ravi@x.com', status: 'lead', tags: [],
    custom_fields: { [byName('VIP').id]: false, [byName('Budget').id]: 0 },
  }];
  const csv = exportContactsToCsv(contacts, DOCS);
  const header = parseRFC4180Csv(csv)[0];

  it('exports Contact custom fields once each (no Opportunity / Business / duplicate standard columns)', () => {
    for (const name of ['Industry', 'Designation', 'Budget', 'Anniversary', 'VIP', 'Lead Tier', 'Requirements']) assert.ok(header.includes(name), name);
    for (const name of ['Deal Value', 'Close Date', 'Business Website', 'Time Zone', 'Created By', 'Stage']) {
      assert.ok(!header.includes(name) || name === 'Time Zone', `${name} is not exported as a custom column`);
    }
    assert.equal(header.filter((h) => h === 'First Name').length, 1);
    assert.equal(header.filter((h) => h === 'Time Zone').length <= 1, true);
    assert.ok(header.includes('Contact ID'));
  });

  it('re-importing the export gives back the same custom values, typed, under the field ids', () => {
    const table = parseRFC4180Csv(csv);
    const mapping = CI.autoMapContactColumns(table[0], FIELDS);
    const { records: recs, invalid } = CI.buildContactImportRecords({ rows: table.slice(1), mapping, fields: FIELDS });
    assert.equal(invalid.length, 0);
    assert.deepEqual(recs[0]._warnings, undefined);
    const expected = { ...contacts[0].custom_fields };
    delete expected.Designation;
    expected[byName('Designation').id] = 'Owner'; // a value saved under the field's name comes back under its id
    assert.deepEqual(recs[0].custom_fields, expected);
    assert.deepEqual(recs[1].custom_fields, contacts[1].custom_fields);
    for (const k of ['first_name', 'last_name', 'email', 'phone', 'company', 'status', 'source', 'city', 'date_of_birth', 'created_date']) {
      assert.equal(recs[0][k], contacts[0][k], k);
    }
    assert.deepEqual(recs[0].tags, ['vip', 'dental']);
    assert.equal(recs[0]._contact_id, 'c1');
    assert.equal(recs[1]._contact_id, '7c2');
  });

  it('an export made before this fix (all 43 fields, duplicate columns) imports with the standard values intact', () => {
    const old = ['First Name', 'Last Name', 'Email', 'Phone', 'Business Name', 'Status', 'Source', 'Tags', 'City', 'First Name', 'Email', 'Deal Value', 'Industry', 'Source', 'Business Name'];
    const row = ['Asha', 'Rao', 'asha@x.com', '+919876543210', 'Rao Dental', 'customer', 'website', 'vip', 'Pune', '', '', '5000', 'Dental', '', ''];
    const mapping = CI.autoMapContactColumns(old, FIELDS);
    assert.deepEqual(mapping, ['first_name', 'last_name', 'email', 'phone', 'company', 'status', 'source', 'tags', 'city', '', '', '', cfKey('Industry'), '', '']);
    const { records: recs } = CI.buildContactImportRecords({ rows: [row], mapping, fields: FIELDS });
    assert.equal(recs[0].first_name, 'Asha');
    assert.equal(recs[0].email, 'asha@x.com');
    assert.deepEqual(recs[0].custom_fields, { [byName('Industry').id]: 'Dental' });
    assert.ok(!('deal_value' in recs[0]));
  });
});

describe('"Upload CSV Directly" (no mapping step) uses the same rules', () => {
  it('custom columns go to custom_fields[<id>], unknown columns are not stored', () => {
    const { contacts, rejected } = parseContactsCsvReport('First Name,Email,Industry,Budget,Created Date,Random Col\nAsha,asha@x.com,Dental,"1,000",20/11/2026,zzz\n', 'acc1', 'q.csv', { customFields: DOCS });
    assert.equal(rejected.length, 0);
    assert.deepEqual(contacts[0].custom_fields, { [byName('Industry').id]: 'Dental', [byName('Budget').id]: 1000 });
    assert.equal(contacts[0].created_date, '2026-11-20');
    assert.equal(contacts[0].import_file, 'q.csv');
    assert.ok(!JSON.stringify(contacts[0]).includes('zzz'));
  });
  it('legacy parser: a later empty duplicate column does not blank an earlier value', () => {
    const { contacts } = parseContactsCsvReport('First Name,Email,First Name,Email\nAsha,asha@x.com,,\n', 'acc1');
    assert.equal(contacts[0].first_name, 'Asha');
    assert.equal(contacts[0].email, 'asha@x.com');
  });
});

describe('Bulk Actions: values left out are listed without failing the row', () => {
  it('splitImportRows hands each row its warnings and never writes them', () => {
    const { valid } = M.splitImportRows([{ first_name: 'A', email: 'a@x.com', _row: 2, _warnings: ['“x” isn\'t an option for Lead Tier'] }]);
    assert.deepEqual(valid[0].warnings, ['“x” isn\'t an option for Lead Tier']);
    assert.ok(!('_warnings' in valid[0].row));
  });
  it('counters, tiles, summary and the problems CSV show them', () => {
    const stats = M.importStats({ imported: 3, warnings: 2 });
    assert.equal(stats.warnings, 2);
    assert.equal(stats.failed, 0);
    assert.deepEqual(M.importStats({ imported: 1 }), { processed: 1, succeeded: 1, failed: 0, skipped: 0, created: 1, updated: 0, duplicates: 0, no_match: 0 }, 'unchanged without warnings');
    const view = M.normalizeAction({ id: 'i', schema_version: 2, type: 'contacts_import', status: 'completed', total: 3, stats, errors: [{ row: 3, reason: 'skip', outcome: 'skipped' }, { row: 2, label: 'Asha', reason: '“x” isn\'t an option for Lead Tier', outcome: 'warning' }, { row: 4, reason: 'bad', outcome: 'failed' }], error_count: 3 });
    assert.ok(M.statTiles(view).some((t) => t.key === 'warnings' && t.value === 2));
    assert.match(M.summaryLine(view), /2 rows with values left out/);
    const lines = M.failuresCsv(view).trim().split('\n');
    assert.match(lines[1], /Failed/);
    assert.match(lines[2], /Imported, value left out/);
    assert.match(lines[3], /Skipped/);
  });
});

describe('opportunity import: Opportunity custom fields, typed values', () => {
  const OPP = [
    ...DOCS.filter((d) => d.object_type === 'Opportunity'),
    { id: '5rev', field_name: 'Revenue', field_type: 'monetary', folder: 'Deal Info', object_type: 'Opportunity', unique_key: '{{opportunity.revenue}}' },
    { id: 'kick', field_name: 'Kickoff', field_type: 'date', object_type: 'Opportunity', unique_key: '{{opportunity.kickoff}}' },
    { id: 'pri', field_name: 'Priority', field_type: 'dropdown', options: ['High', 'Low'], object_type: 'Opportunity', unique_key: '{{opportunity.priority}}' },
    { id: 'sig', field_name: 'Signed', field_type: 'checkbox', object_type: 'Opportunity', unique_key: '{{opportunity.signed}}' },
  ].filter(isOpportunityCustomField);
  const fields = OI.importFields(OPP);
  const pipelines = [{ id: 'p1', name: 'Sales', is_default: true, stages: [{ id: 's1', name: 'New', order: 0 }] }];

  it('offers only Opportunity fields (not the built-in copies), grouped, with their type', () => {
    const custom = fields.filter((f) => f.custom).map((f) => f.label);
    assert.deepEqual(custom.sort(), ['Campaign', 'Kickoff', 'Opportunity Notes', 'Priority', 'Revenue', 'Signed']);
    assert.equal(fields.find((f) => f.label === 'Kickoff').typeLabel, 'Date');
    assert.equal(fields.find((f) => f.label === 'Revenue').group, 'Deal Info');
    assert.equal(fields.find((f) => f.key === 'value').group, 'Standard fields');
    assert.ok(!fields.some((f) => f.label === 'Industry'), 'no Contact fields');
  });

  it('an exact custom field name beats a synonym of a built-in field; built-in names still win', () => {
    assert.deepEqual(OI.autoMapColumns(['Opportunity Name', 'Revenue', 'Value', 'priority'], fields), ['title', 'cf:5rev', 'value', 'cf:pri']);
    assert.deepEqual(OI.autoMapColumns(['Opportunity Name', 'Revenue']), ['title', 'value'], 'without such a custom field "Revenue" is the value');
  });

  it('custom values are stored typed; a value that does not fit is left out with a note, the row still imports', () => {
    const headers = ['Opportunity Name', 'Revenue', 'Kickoff', 'Priority', 'Signed'];
    const mapping = OI.autoMapColumns(headers, fields);
    const [ok, bad] = OI.buildImportRows([['Deal A', '₹1,50,000', '15/08/2026', 'high', 'Yes'], ['Deal B', 'lots', '31/02/2026', 'Urgent', 'maybe']], mapping, { pipelines, customFields: OPP, dateOrder: 'mdy' });
    assert.deepEqual(ok.deal.custom_fields, { '5rev': 150000, kick: '2026-08-15', pri: 'High', sig: true });
    assert.deepEqual(ok.warnings, []);
    assert.deepEqual(bad.errors, []);
    assert.deepEqual(bad.deal.custom_fields, {});
    assert.equal(bad.warnings.length, 4);
    assert.match(bad.warnings.join(' | '), /isn't an option for Priority/);
  });
});
