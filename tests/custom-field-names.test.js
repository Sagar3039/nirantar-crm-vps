/**
 * Duplicate custom fields / custom values / folders: the naming rules (src/lib/customFieldNames.js), that the browser and
 * server copies are the same code, that they agree with the modules which read names and keys (imports, merge tags, the
 * opportunity window), and that no browser code creates or renames these records behind the server's back.
 * The server side is functions/test/custom-schema.test.js; the rules are in tests/rules/.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as N from '../src/lib/customFieldNames.js';
import { customFieldObject } from '../src/lib/customFieldValues.js';
import { STANDARD_CONTACT_IMPORT_FIELDS, contactImportCustomFields } from '../src/lib/contactImportModel.js';
import { customFieldTag } from '../src/lib/mergeFieldCatalog.js';
import { slugKey } from '../src/lib/templateRender.js';
import { isOpportunityCustomField } from '../src/components/pipeline/modal/opportunityForm.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
const S = createRequire(import.meta.url)('../functions/src/lib/customFieldNames.js');

describe('browser and server use the same rules', () => {
  it('the two files hold the same code', () => {
    const browser = read('src/lib/customFieldNames.js').replace(/^export /gm, '');
    const server = read('functions/src/lib/customFieldNames.js').replace(/\nmodule\.exports = \{[^}]*\};\n$/, '');
    assert.equal(server, browser, 'change both: functions/src/lib/customFieldNames.js is src/lib/customFieldNames.js without "export"');
    assert.deepEqual(Object.keys(S).sort(), Object.keys(N).sort());
  });
});

describe('names and keys', () => {
  it('names compare without case, spaces, "_" / "-" and invisible characters', () => {
    for (const v of ['First Name', ' first  name ', 'FIRST_NAME', 'first-name', 'First Name', 'First–Name', 'First _ Name', 'First​ Name', '﻿first name']) {
      assert.equal(N.normalizeName(v), 'first name', JSON.stringify(v));
    }
    assert.ok(!N.sameName('First Name', 'Firstname'));
    assert.ok(!N.sameName('Budget', 'Budget 2'));
    assert.ok(N.sameName('Café', 'CAFÉ'), 'composed and decomposed accents');
    assert.ok(N.sameName('बजट', ' बजट'));
    for (const v of [null, undefined, '', ' _- ']) assert.equal(N.normalizeName(v), '');
    assert.equal(N.cleanName('  Lead   budget '), 'Lead budget');
  });
  it('keys are made and compared the way merge tags resolve them', () => {
    for (const v of ['Company Size', 'E-mail', ' a  b ', 'Näme', 'x_y', '']) assert.equal(N.keySlug(v), slugKey(v), v);
    assert.equal(N.customFieldKey('Company Size', 'Contact'), '{{contact.company_size}}');
    assert.equal(N.customFieldKey('Company Size', 'Business'), '{{business.company_size}}');
    assert.equal(N.customValueKey('Support email'), '{{custom_values.support_email}}');
    assert.equal(N.tagKey('{{ contact.Company_Size }}'), 'company_size');
    assert.equal(N.tagKey('company_size'), 'company_size');
    assert.equal(N.tagKey('{{custom_values.support_email}}'), 'support_email');
    assert.equal(N.tagKey('{{contact.}}'), '', 'a key with nothing in it is no key');
    assert.notEqual(N.customFieldKey('बजट'), N.customFieldKey('समय'));
    assert.equal(N.customFieldKey('बजट'), N.customFieldKey(' बजट '));
  });
  it('the object of a field is read like everywhere else', () => {
    for (const o of [undefined, '', 'contact', 'Contacts', 'opportunity', 'Deal', 'Business', 'company', 'Invoice']) {
      assert.equal(N.objectOf({ object_type: o }), customFieldObject({ object_type: o }), String(o));
      assert.equal(N.objectOf({ model: o }), customFieldObject({ model: o }), String(o));
    }
  });
});

describe('duplicates', () => {
  const fields = [
    { id: 'a', field_name: 'Budget', object_type: 'Contact', unique_key: '{{contact.budget}}', folder: 'Additional Info' },
    { id: 'b', field_name: 'Spend', unique_key: '{{contact.ad_spend}}' },
    { id: 'c', field_name: 'Region', object_type: 'opportunity' },
    { id: 'd', field_name: 'Old', deleted_at: 'x' },
  ];
  const find = (name, extra = {}) => N.findFieldDuplicate({ fields, name, ...extra });
  it('a field: same object and same name or key', () => {
    assert.deepEqual(find(' BUDGET '), { code: 'duplicate_name', message: 'A custom field named “Budget” already exists in Contact › Additional Info.', existing: { id: 'a', name: 'Budget', folder: 'Additional Info', object: 'Contact' } });
    assert.equal(find('spend').message, 'A custom field named “Spend” already exists in Contact.');
    assert.equal(find('Ad spend').code, 'duplicate_key');
    assert.match(find('Ad Spend').message, /^The key \{\{contact\.ad_spend\}\} is already used by the custom field “Spend” in Contact\.$/);
    assert.equal(find('Budget', { object: 'Opportunity' }), null);
    assert.match(find('region', { object: 'Opportunity' }).message, /“Region” already exists in Opportunity\./);
    assert.equal(find('Region'), null);
    assert.equal(find('Old'), null, 'deleted records do not count');
    assert.equal(find('  '), null, 'a blank name is not a duplicate (it is refused as missing)');
  });
  it('a field never clashes with itself; an unchanged name is never refused', () => {
    assert.equal(find('budget', { id: 'a', previous: fields[0] }), null);
    const twins = [{ id: 'x', field_name: 'Budget' }, { id: 'y', field_name: 'budget' }];
    assert.equal(N.findFieldDuplicate({ fields: twins, id: 'y', name: 'Budget', previous: twins[1] }), null, 'editing one of two old duplicates');
    assert.ok(N.findFieldDuplicate({ fields: twins, id: 'y', name: 'Budget', previous: { ...twins[1], field_name: 'Other' } }), 'renaming to it');
    assert.ok(N.findFieldDuplicate({ fields, id: 'c', name: 'Budget', object: 'Contact', previous: fields[2] }), 'moving to the object that has it');
  });
  it('standard fields: refused when new or renamed, allowed for seeded copies', () => {
    assert.equal(find('Email').message, '“Email” is a standard Contact field. Choose another name.');
    assert.equal(find('e-mail').message, '“e-mail” is the same as the standard Contact field “Email”. Choose another name.');
    assert.equal(find('Email', { standard: false }), null);
    assert.equal(find('Email', { previous: { id: 's', field_name: 'email' }, id: 's' }), null);
    assert.equal(find('Email', { object: 'Opportunity' }), null);
  });
  it('values and folders', () => {
    const values = [{ id: 'v', name: 'Support email', folder: 'Company info' }, { id: 'w', key: 'promo', name: 'Offer' }];
    assert.equal(N.findValueDuplicate({ values, name: 'SUPPORT_EMAIL' }).message, 'A custom value named “Support email” already exists in Company info.');
    assert.equal(N.findValueDuplicate({ values, name: 'Promo' }).code, 'duplicate_key');
    assert.equal(N.findValueDuplicate({ values, name: 'Support email', id: 'v', previous: values[0] }), null);
    assert.equal(N.findValueDuplicate({ values, name: 'Email' }), null, 'values have no standard names');
    const folders = [{ id: 'f', name: 'Money' }, { id: 'g', name: 'Flows', folder_type: 'workflow' }];
    assert.equal(N.findFolderDuplicate({ folders, name: 'money' }).message, 'A folder named “Money” already exists in Contact.');
    assert.equal(N.findFolderDuplicate({ folders, name: 'money', object: 'Business' }), null);
    assert.equal(N.findFolderDuplicate({ folders, name: 'Flows' }), null, 'workflow folders are another list');
    assert.equal(N.findFolderNameDuplicate(['Company info'], 'company-info').message, 'A folder named “Company info” already exists.');
    assert.equal(N.findFolderNameDuplicate(['Company info'], 'Other'), null);
  });
  it('existing duplicates are grouped by name or key, per object', () => {
    const groups = N.duplicateGroups([
      { id: 1, field_name: 'Budget' }, { id: 2, field_name: 'budget ' }, { id: 3, field_name: 'Spend', unique_key: '{{contact.budget}}' },
      { id: 4, field_name: 'Budget', object_type: 'Business' }, { id: 5, field_name: 'Alone' },
    ]);
    assert.deepEqual(groups.map((g) => g.map((d) => d.id)), [[1, 2, 3]]);
  });
});

describe('standard fields stay in step with the rest of the app', () => {
  const taken = (object, name) => N.findFieldDuplicate({ fields: [], name, object })?.code === 'standard';
  it('contacts: every import field and every field an import would treat as a copy of one', () => {
    for (const f of STANDARD_CONTACT_IMPORT_FIELDS) {
      for (const name of [f.label, f.key, ...f.names]) {
        if (name === 'record id') continue; // only a header of the Contact ID column
        assert.ok(taken('Contact', name), `${name} is a contact import field`);
      }
    }
    for (const f of N.STANDARD_FIELDS.Contact) {
      if (f.label === 'Contact ID') continue;
      assert.equal(contactImportCustomFields([{ id: 'x', field_name: f.label }]).length, 0, `${f.label}: an import would not treat it as standard`);
    }
  });
  it('contacts: every key the merge tag picker hides a custom field for', () => {
    for (const key of ['name', 'full_name', 'first_name', 'last_name', 'email', 'phone', 'company', 'company_name', 'job_title', 'address', 'city', 'state', 'postal_code', 'country', 'id', 'tags']) {
      assert.equal(customFieldTag({ id: 'x', unique_key: `{{contact.${key}}}` }), null, key);
      assert.ok(taken('Contact', key), key);
    }
  });
  it('opportunities: every name the opportunity window treats as built in', () => {
    const src = read('src/components/pipeline/modal/opportunityForm.js');
    const list = [...src.match(/BUILT_IN_FIELD_NAMES = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(list.length >= 15);
    for (const name of list) {
      assert.equal(isOpportunityCustomField({ object_type: 'Opportunity', field_name: name }), false, name);
      assert.ok(taken('Opportunity', name), name);
    }
  });
  it('ordinary names are free', () => {
    for (const [object, name] of [['Contact', 'Industry'], ['Contact', 'Notes'], ['Contact', 'Budget'], ['Contact', 'Email 2'], ['Opportunity', 'Placement Fee'], ['Business', 'GSTIN']]) {
      assert.ok(!taken(object, name), `${object} ${name}`);
    }
  });
});

describe('the server is the only way to create or rename one', () => {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.(jsx?|mjs)$/.test(e.name)) files.push(f);
    }
  };
  walk(path.join(root, 'src'));
  it('no browser code adds a CustomField or CustomValue, or a Folder that is not a workflow folder', () => {
    const bad = [];
    for (const f of files) {
      const s = fs.readFileSync(f, 'utf8');
      if (/_addDoc\(\s*["'](CustomField|CustomValue|Folder)["']/.test(s)) bad.push(f);
      for (const m of s.matchAll(/(?:addDoc\(\s*collection\(\s*db\s*,\s*["'](CustomField|CustomValue|Folder)["']\s*\)\s*,([^;]*);)/g)) {
        if (m[1] !== 'Folder' || !/folder_type:\s*["']workflow["']/.test(m[2])) bad.push(f);
      }
      if (/setDoc\(\s*doc\(\s*db\s*,\s*["'](CustomField|CustomValue)["']/.test(s)) bad.push(f);
    }
    assert.deepEqual(bad, []);
  });
  it('firestore.rules refuse it too', () => {
    const rules = read('firestore.rules').replace(/\/\/.*$/gm, '');
    const block = (name) => rules.slice(rules.indexOf(`match /${name}/{`)).split('\n    }\n')[0];
    for (const coll of ['CustomField', 'CustomValue']) {
      assert.match(block(coll), /allow create: if false;/, coll);
      assert.match(block(coll), /allow update: if keepsCustomIdentity\(\)/, coll);
    }
    assert.match(block('CustomSchemaLock'), /allow read, write: if false;/);
    assert.match(block('Folder'), /allow create: if isWorkflowFolder\(/);
    for (const key of ['field_name', 'name', 'label', 'object_type', 'model', 'unique_key', 'field_key', 'key', 'deleted_at', 'sub_account_id']) {
      assert.match(rules.match(/function keepsCustomIdentity\(\)[\s\S]*?\n {4}\}/)[0], new RegExp(`'${key}'`), key);
    }
  });
});
