/** Message composer pickers: the custom values (merge field) catalog and the emoji data / search / recently used. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildMergeCatalog, customFieldTag, filterMergeCatalog, isContactField, mergeTagText } from '../src/lib/mergeFieldCatalog.js';
import { EMOJI_CATEGORIES, emojiName, loadRecentEmojis, rememberEmoji, searchEmojis } from '../src/lib/emojiData.js';
import { renderTemplate } from '../src/lib/templateRender.js';

const fields = [
  { id: 'f1', field_name: 'Designation', field_type: 'text', folder: 'Additional Info', object_type: 'Contact', unique_key: '{{contact.designation}}' },
  { id: 'f2', field_name: 'Email', object_type: 'Contact', unique_key: '{{contact.email}}' },
  { id: 'f3', field_name: 'Deal Value', field_type: 'number', object_type: 'Opportunity', unique_key: '{{opportunity.deal_value}}' },
  { id: 'f4', field_name: 'Budget', field_type: 'monetary' }, // legacy: no object_type, no key
  { id: 'f5', field_name: 'Employee Count', object_type: 'Business', unique_key: '{{business.employee_count}}' },
];

describe('custom values catalog (GHL categories)', () => {
  const groups = buildMergeCatalog({ customFields: fields, customValues: [{ key: 'offer_code', name: 'Offer Code', value: 'DIWALI20' }], triggerLinks: [{ key: 'book', name: 'Book a call' }] });
  const byId = Object.fromEntries(groups.map((g) => [g.id, g]));

  it('has GHL category names in GHL order', () => {
    assert.deepEqual(groups.map((g) => g.name), ['Contact', 'Contact custom fields', 'User', 'Account', 'Right now', 'Custom values', 'Trigger links']);
  });
  it('contact fields drop the "Contact " prefix and include the GHL extras', () => {
    const labels = byId.contact.items.map((i) => i.label);
    for (const l of ['Full Name', 'First Name', 'Last Name', 'Email', 'Phone', 'Country', 'Date of Birth', 'Source', 'Website', 'Contact ID']) assert.ok(labels.includes(l), l);
  });
  it('only contact custom fields are offered, never opportunity / company ones or ones shadowing a standard field', () => {
    const tags = byId.contact_custom.items.map((i) => i.tag);
    assert.deepEqual(tags.sort(), ['contact.custom_fields.f4', 'contact.designation']);
    assert.equal(byId.contact_custom.items.find((i) => i.tag === 'contact.designation').hint, 'Additional Info · Text');
  });
  it('custom values and trigger links insert their own tag forms', () => {
    assert.equal(byId.custom_values.items[0].tag, 'custom_values.offer_code');
    assert.equal(byId.custom_values.items[0].hint, 'DIWALI20');
    assert.equal(byId.trigger_links.items[0].tag, 'trigger_link.book');
  });
  it('workflow composers can add Opportunity / Appointment', () => {
    const g = buildMergeCatalog({ include: ['opportunity', 'appointment'] }).map((x) => x.name);
    assert.ok(g.includes('Opportunity') && g.includes('Appointment'));
    assert.ok(!buildMergeCatalog({}).map((x) => x.name).includes('Opportunity'));
  });
  it('empty categories are hidden', () => {
    const g = buildMergeCatalog({}).map((x) => x.id);
    assert.ok(!g.includes('contact_custom') && !g.includes('custom_values') && !g.includes('trigger_links'));
  });
  it('search matches every word across label, tag and category', () => {
    const tags = filterMergeCatalog(groups, 'first name').flatMap((g) => g.items.map((i) => i.tag));
    assert.ok(tags.includes('contact.first_name') && tags.includes('user.first_name'));
    assert.deepEqual(filterMergeCatalog(groups, 'offer').flatMap((g) => g.items.map((i) => i.tag)), ['custom_values.offer_code']);
    assert.deepEqual(filterMergeCatalog(groups, 'zzzz'), []);
    assert.equal(filterMergeCatalog(groups, '  '), groups);
  });
  it('tag helpers', () => {
    assert.equal(mergeTagText('contact.first_name'), '{{contact.first_name}}');
    assert.equal(customFieldTag({ id: 'x', field_name: 'Phone' }), null);
    assert.equal(customFieldTag({ id: 'x', field_key: 'contact.fav_colour' }), 'contact.fav_colour');
    assert.equal(isContactField({ object_type: 'contact' }), true);
    assert.equal(isContactField({ object_type: 'Opportunity' }), false);
  });
  it('every inserted contact tag renders for a contact (custom field by key and by id)', () => {
    const contact = { id: 'c1', first_name: 'Asha', country: 'India', date_of_birth: '1990-05-14', source: 'Referral', website: 'https://a.in', custom_fields: { f1: 'Manager', f4: '50000' } };
    const ctx = { contact, customFieldKeys: { designation: 'f1' } };
    assert.equal(renderTemplate('{{contact.designation}}', ctx), 'Manager');
    assert.equal(renderTemplate('{{contact.custom_fields.f4}}', ctx), '50000');
    assert.equal(renderTemplate('{{contact.country}} {{contact.date_of_birth}} {{contact.source}} {{contact.website}} {{contact.id}}', ctx), 'India 1990-05-14 Referral https://a.in c1');
  });
});

describe('emoji picker data', () => {
  it('has categories with unique emoji in each', () => {
    assert.ok(EMOJI_CATEGORIES.length >= 7);
    for (const c of EMOJI_CATEGORIES) {
      const chars = c.emojis.map(([e]) => e);
      assert.equal(new Set(chars).size, chars.length, c.name);
      assert.ok(c.emojis.every(([e, n]) => e && n), c.name);
    }
  });
  it('search finds by name or keyword, every word must match', () => {
    assert.ok(searchEmojis('rocket').some(([e]) => e === '🚀'));
    assert.ok(searchEmojis('thumbs up').some(([e]) => e === '👍'));
    assert.ok(searchEmojis('namaste').some(([e]) => e === '🙏'));
    assert.ok(searchEmojis('diwali').some(([e]) => e === '🪔'));
    assert.deepEqual(searchEmojis(''), []);
    assert.deepEqual(searchEmojis('qqqq'), []);
  });
  it('recently used: most recent first, no duplicates, capped, survives bad storage', () => {
    const mem = new Map();
    const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
    rememberEmoji('😀', storage);
    rememberEmoji('🚀', storage);
    rememberEmoji('😀', storage);
    assert.deepEqual(loadRecentEmojis(storage), ['😀', '🚀']);
    for (let i = 0; i < 40; i++) rememberEmoji(String.fromCodePoint(0x1F600 + i), storage);
    assert.equal(loadRecentEmojis(storage).length, 24);
    assert.deepEqual(loadRecentEmojis({ getItem: () => '{bad json' }), []);
    assert.deepEqual(loadRecentEmojis(undefined), []);
  });
  it('emojiName gives the first word', () => {
    assert.equal(emojiName('🚀'), 'rocket');
    assert.equal(emojiName('nope'), '');
  });
});
