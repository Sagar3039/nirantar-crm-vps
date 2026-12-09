/**
 * Tag boxes: suggestions while typing and one tag per name (src/lib/tagNames.js, used by TagSuggestInput everywhere a
 * tag is typed), the contact-form helpers built on it (utils/validation.js), and the CSV import paths that merge tags
 * (contactImportModel, csvHelper - the same rule as functions/src/contacts/importModel.js).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tagKey, cleanTagName, mergeTags, existingTag, canonicalTagText, tagSuggestions, withAddedTags } from '../src/lib/tagNames.js';
import { addTagsCaseInsensitive, withPendingTag } from '../src/utils/validation.js';
import { buildImportUpdate, importRowFields } from '../src/utils/csvHelper.js';

const require = createRequire(import.meta.url);
const S = require('../functions/src/contacts/importModel.js');

const KNOWN = ['Lead', 'lost', 'Hot lead', 'VIP', { name: 'Loyal', color: '#16A34A', parent_name: 'Customer' }, 'Follow-up', 'lead '];
const names = (list) => list.map((t) => t.name);

describe('tagNames: one rule for "the same tag"', () => {
  it('tagKey ignores case, outer spaces and repeated inner spaces', () => {
    assert.equal(tagKey(' Hot   LEAD '), 'hot lead');
    assert.equal(tagKey(null), '');
    assert.equal(cleanTagName('  Hot   lead '), 'Hot lead');
  });

  it('mergeTags keeps the first spelling, drops blanks and near-duplicates', () => {
    assert.deepEqual(mergeTags(['Lead', 'lead '], [' LEAD', 'VIP', ''], [{ name: 'vip' }, { name: 'New' }]), ['Lead', 'VIP', 'New']);
  });

  it('existingTag finds the sub-account spelling, null for a new tag', () => {
    assert.equal(existingTag(KNOWN, '  LEAD'), 'Lead');
    assert.equal(existingTag(KNOWN, 'loyal'), 'Loyal');
    assert.equal(existingTag(KNOWN, 'Leads'), null);
    assert.equal(existingTag(KNOWN, '   '), null);
  });

  it('canonicalTagText: each comma part written as the existing tag, new ones kept, once each', () => {
    assert.equal(canonicalTagText('lead , hot LEAD, brand new, Brand New', KNOWN), 'Lead, Hot lead, brand new');
    assert.equal(canonicalTagText(' , ', KNOWN), '');
  });
});

describe('tagSuggestions: what the list under the tag box offers', () => {
  it('typing "L" lists every tag starting with L (A-Z), then those that only contain it', () => {
    assert.deepEqual(names(tagSuggestions(KNOWN, 'L')), ['Lead', 'lost', 'Loyal', 'Follow-up', 'Hot lead']);
  });

  it('typing "le": prefix matches first, then contains; case and spaces ignored; one entry per tag', () => {
    assert.deepEqual(names(tagSuggestions(KNOWN, ' LE')), ['Lead', 'Hot lead']);
  });

  it('tags already on the record are not offered', () => {
    assert.deepEqual(names(tagSuggestions(KNOWN, 'l', { exclude: ['LEAD', 'lost'] })), ['Loyal', 'Follow-up', 'Hot lead']);
  });

  it('records keep their colour / parent; empty text lists nothing unless asked', () => {
    const [loyal] = tagSuggestions(KNOWN, 'loy');
    assert.equal(loyal.color, '#16A34A');
    assert.equal(loyal.parent_name, 'Customer');
    assert.deepEqual(tagSuggestions(KNOWN, ''), []);
    assert.equal(tagSuggestions(KNOWN, '', { showAllWhenEmpty: true }).length, 6);
    assert.equal(tagSuggestions(KNOWN, 'l', { limit: 2 }).length, 2);
  });
});

describe('contact forms: no near-duplicate tags', () => {
  it('addTagsCaseInsensitive: "lead " and "LEAD" do not join "Lead"; extra spaces are cleaned', () => {
    assert.deepEqual(addTagsCaseInsensitive('lead , LEAD,  Hot   one ', ['Lead']), ['Lead', 'Hot one']);
    assert.deepEqual(addTagsCaseInsensitive('lead', ['Lead ']), ['Lead ']);
  });

  it('withPendingTag uses the sub-account spelling when the known tags are given', () => {
    assert.deepEqual(withPendingTag([], 'lead ', KNOWN), ['Lead']);
    assert.deepEqual(withPendingTag(['VIP'], 'vip', KNOWN), ['VIP']);
    assert.deepEqual(withPendingTag([], 'lead '), ['lead']); // no list: as typed (trimmed)
  });
});

describe('CSV import: tags once each (browser and server agree)', () => {
  it('a row with Lead / lead creates the contact with one', () => {
    const row = { first_name: 'A', tags: ['Lead', 'lead ', 'New'] };
    assert.deepEqual(importRowFields(row).tags, ['Lead', 'New']);
    assert.deepEqual(S.importRowFields(row).tags, ['Lead', 'New']);
  });

  it('an update adds only tags the contact lacks in any case', () => {
    const row = { tags: ['LEAD', 'Hot', 'hot'] };
    const existing = { tags: ['lead '] };
    assert.deepEqual(buildImportUpdate(row, existing).tags, ['Hot']);
    assert.deepEqual(S.buildImportUpdate(row, existing).tags, ['Hot']);
  });

  it('two tag columns and the import-wide tags merge ignoring case (source check)', () => {
    const model = readFileSync(new URL('../src/lib/contactImportModel.js', import.meta.url), 'utf8');
    const bg = readFileSync(new URL('../src/lib/backgroundImport.js', import.meta.url), 'utf8');
    assert.match(model, /case "tags": contact\.tags = mergeTags\(contact\.tags, splitList\(cell\)\)/);
    assert.match(bg, /c\.tags = mergeTags\(c\.tags, extraTags\)/);
  });
});

describe('every typed tag box uses the shared combobox', () => {
  const files = [
    'src/components/ContactDetailDrawer.jsx', 'src/components/contacts/ContactsTab.jsx', 'src/pages/account/AccountContacts.jsx',
    'src/components/contacts/BulkTagModal.jsx', 'src/components/contacts/ContactDetailsPanel.jsx',
    'src/components/conversations/contactPanel/PanelHeader.jsx', 'src/components/pipeline/OpportunityModal.jsx',
    'src/components/contacts/ImportWizard.jsx', 'src/components/automation/ui.jsx',
    'src/components/settings/subaccount/ScoringRules.jsx', 'src/components/marketing/CampaignEditorDialog.jsx',
  ];
  for (const f of files) {
    it(f, () => assert.match(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), /TagSuggestInput/));
  }

  it('the tag list comes from the saved list and the Tag collection, never from all contacts', () => {
    const hook = readFileSync(new URL('../src/hooks/useAccountTags.js', import.meta.url), 'utf8');
    assert.doesNotMatch(hook, /"Contact"|loadAccountContacts/);
    assert.match(hook, /getSubAccountDoc\(accountId\)/);
    assert.match(hook, /vpsList\(accountId, "Tag", \{\}\)/);
    assert.doesNotMatch(hook, /firebase\/firestore/, 'Firebase-zero: the VPS only');
  });
});

describe('withAddedTags: a tag just added in this tab is suggested at once', () => {
  it('appends only new names (case / spaces ignored), keeps records and the same array when nothing is new', () => {
    const known = [{ name: 'Lead', color: '#f00' }, { name: 'VIP' }];
    assert.deepEqual(withAddedTags(known, ['lead ', 'Brand  new', 'brand new']), [{ name: 'Lead', color: '#f00' }, { name: 'VIP' }, { name: 'Brand new' }]);
    assert.equal(withAddedTags(known, ['LEAD', 'vip']), known);
    assert.equal(withAddedTags(known, undefined), known);
    assert.deepEqual(withAddedTags(undefined, 'X'), [{ name: 'X' }]);
    assert.deepEqual(names(tagSuggestions(withAddedTags(known, ['Brand new']), 'br')), ['Brand new']);
  });
});