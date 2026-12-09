/**
 * Contact filters and custom fields, browser side: the filter drawer's model (src/lib/smartListFilter.js) in step with
 * the server's SQL builder (server/src/lib/contactFilterSql.js), the new operators, chips, sharing, and the custom
 * field types (src/lib/customFieldTypes.js and its server copy, form answers in the field's shape).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../src/lib/smartListFilter.js';
import * as T from '../src/lib/customFieldTypes.js';
import * as SQL from '../server/src/lib/contactFilterSql.js';
import { customAnswer } from '../server/src/lib/formModel.js';

const NOW = Date.parse('2026-06-15T12:00:00Z');

describe('browser and server agree', () => {
  it('every operator of every type exists on both sides', () => {
    for (const [type, ops] of Object.entries(S.OPERATORS)) {
      assert.deepEqual(ops.map((o) => o.key).sort(), [...SQL.OPERATORS[type]].sort(), type);
    }
    assert.deepEqual(Object.keys(S.OPERATORS).sort(), Object.keys(SQL.OPERATORS).sort());
  });

  it('every standard field of the drawer is a server field of the same type', () => {
    for (const f of S.STANDARD_FIELDS) {
      assert.ok(SQL.FIELDS[f.key], `server knows ${f.key}`);
      assert.equal(SQL.FIELDS[f.key].type, f.type, f.key);
    }
  });

  it('custom field types map the same way', () => {
    const types = ['text', 'textarea', 'textbox_list', 'number', 'phone', 'monetary', 'dropdown', 'multiselect', 'radio', 'checkbox', 'date', 'datetime', 'file', 'signature', 'user', 'richtext', 'url', 'email', 'MULTIPLE_OPTIONS', 'SINGLE_OPTIONS', 'MONETORY', 'NUMERICAL', 'FILE_UPLOAD'];
    for (const t of types) {
      for (const options of [[], ['a']]) assert.equal(S.customFieldFilterType({ field_type: t, options }), SQL.customFieldFilterType({ field_type: t, options }), `${t} ${options.length}`);
    }
  });

  it('the server copy of customFieldTypes.js is the same file', () => {
    const strip = (p) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n').replace(/^\/\* Copied unchanged[^\n]*\n/, '');
    assert.equal(strip('../server/src/admin/vendor/customFieldTypes.js'), strip('../src/lib/customFieldTypes.js'));
  });

  it('what the drawer builds, the server turns into SQL', () => {
    const catalog = S.buildFieldCatalog([{ id: 'tier', field_name: 'Tier', field_type: 'dropdown', options: ['Gold'] }], { members: [{ id: 'u1', name: 'Asha', email: 'asha@x.in' }] });
    const filters = S.cleanDrawerFilters({
      match: 'any',
      groups: [
        { match: 'all', conditions: [{ field: 'city', operator: 'is', value: 'Pune' }, { field: 'tags', operator: 'has_any', value: ['vip'] }, { field: 'assigned_to', operator: 'is', value: 'asha@x.in' }] },
        { match: 'all', conditions: [{ field: 'custom.tier', operator: 'is_any_of', value: ['Gold'] }, { field: 'created', operator: 'this_month', value: '' }, { field: 'dnd_sms', operator: 'is_false', value: '' }] },
      ],
    }, catalog);
    assert.deepEqual(filters.groups[0].conditions[2].aliases, ['u1', 'Asha']);
    const values = [];
    const sql = SQL.filtersSql(filters, { add: (v) => { values.push(v); return `$${values.length}`; } }, { now: NOW, customFields: { tier: { field_type: 'dropdown', options: ['Gold'] } } });
    assert.match(sql, /\) OR \(/);
    assert.ok(values.includes('pune'));
  });
});

describe('new operators in the browser (small sub-accounts)', () => {
  const catalog = S.buildFieldCatalog([
    { id: 'tier', field_name: 'Tier', field_type: 'dropdown', options: ['Gold', 'Silver'], folder: 'Deal info' },
    { id: 'colours', field_name: 'Colours', field_type: 'multiselect', options: ['Red', 'Blue'] },
    { id: 'agree', field_name: 'Agree', field_type: 'checkbox' },
    { id: 'cv', field_name: 'CV', field_type: 'file' },
    { id: 'score', field_name: 'Score', field_type: 'monetary' },
  ]);
  const ann = {
    first_name: 'Ann', email: 'ann@x.test', phone: '+91 98000 11111', status: 'lead', tags: ['VIP'], created_date: '2026-06-15T05:00:00Z', dnd_settings: { sms: true },
    custom_fields: { tier: 'Gold', colours: ['Red', 'Blue'], agree: true, cv: [{ url: 'https://f/cv.pdf' }], score: 42 }, lead_score: 10,
  };
  const ev = (field, operator, value) => S.evaluateCondition(ann, { field, operator, value }, catalog, NOW);

  it('text, select, phone', () => {
    assert.equal(ev('email', 'ends_with', 'X.TEST'), true);
    assert.equal(ev('first_name', 'is_any_of', 'bob, ann'), true);
    assert.equal(ev('first_name', 'is_none_of', ['ann']), false);
    assert.equal(ev('status', 'is_any_of', ['customer', 'lead']), true);
    assert.equal(ev('phone', 'contains', '98000 111'), true);
    assert.equal(ev('custom.tier', 'is', 'gold'), true);
    assert.equal(ev('custom.tier', 'is_none_of', ['Gold']), false);
  });

  it('numbers, booleans, multi and presence', () => {
    assert.equal(ev('lead_score', 'gte', '10'), true);
    assert.equal(ev('lead_score', 'lte', '9'), false);
    assert.equal(ev('lead_score', 'neq', '10'), false);
    assert.equal(ev('custom.score', 'between', { from: '40', to: '50' }), true);
    assert.equal(ev('custom.score', 'between', ['50', '40']), true);
    assert.equal(ev('dnd_sms', 'is_true'), true);
    assert.equal(ev('dnd', 'is_true'), false);
    assert.equal(ev('custom.agree', 'is_true'), true);
    assert.equal(ev('custom.colours', 'has_all', ['red', 'blue']), true);
    assert.equal(ev('custom.colours', 'has_none', ['Red']), false);
    assert.equal(ev('custom.cv', 'is_not_empty'), true);
    assert.equal(ev('tags', 'is_not_empty'), true);
  });

  it('dates: periods, days ahead, exact day, ranges', () => {
    assert.equal(ev('created', 'this_month'), true);
    assert.equal(ev('created', 'this_year'), true);
    assert.equal(ev('created', 'last_month'), false);
    assert.equal(ev('created', 'between', { from: '2026-06-01', to: '2026-06-30' }), true);
    assert.equal(ev('created', 'between', { from: '2026-07-01', to: '' }), false);
    assert.equal(S.evaluateCondition({ date_of_birth: '2026-06-20' }, { field: 'date_of_birth', operator: 'within_next', value: 10 }, catalog, NOW), true);
    assert.equal(S.evaluateCondition({ date_of_birth: '2026-07-20' }, { field: 'date_of_birth', operator: 'within_next', value: 10 }, catalog, NOW), false);
    assert.equal(S.evaluateCondition({ date_of_birth: '2026-06-20' }, { field: 'date_of_birth', operator: 'is', value: '2026-06-20' }, catalog, NOW), true);
  });

  it('GoHighLevel groups: AND inside, OR between', () => {
    const f = { match: 'any', groups: [{ match: 'all', conditions: [{ field: 'first_name', operator: 'is', value: 'ann' }, { field: 'status', operator: 'is', value: 'customer' }] }, { match: 'all', conditions: [{ field: 'tags', operator: 'has_any', value: ['vip'] }] }] };
    assert.equal(S.evaluateFilters(ann, f, catalog, NOW), true);
    assert.equal(S.evaluateFilters(ann, { ...f, groups: [f.groups[0]] }, catalog, NOW), false);
  });
});

describe('the filter drawer model', () => {
  const catalog = S.buildFieldCatalog([{ id: 'li', field_name: 'LinkedIn URL', field_type: 'url', folder: 'General Info' }, { id: 'x', field_name: 'Budget', field_type: 'number' }]);

  it('fields come in GoHighLevel sections, custom fields by folder, and the search narrows them', () => {
    const sections = S.catalogSections(catalog);
    assert.deepEqual(sections.map((s) => s.section), ['Contact information', 'DND', 'Contact activity', 'Opportunity information', 'Client portal', 'Attribution', 'General Info', 'Custom fields']);
    assert.ok(sections[0].fields.some((f) => f.label === 'Owner'));
    const labels = sections[0].fields.map((f) => f.label);
    assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b)), 'alphabetical in a section');
    const found = S.catalogSections(catalog, 'linked');
    assert.deepEqual(found.map((s) => [s.section, s.fields.map((f) => f.label)]), [['General Info', ['LinkedIn URL']]]);
    assert.deepEqual(S.catalogSections(catalog, 'dnd').map((s) => s.section), ['DND']);
  });

  it('chips describe conditions; removing one keeps the rest', () => {
    assert.equal(S.describeCondition({ field: 'tags', operator: 'has_any', value: ['vip', 'hot'] }, catalog), 'Tag has any of vip, hot');
    assert.equal(S.describeCondition({ field: 'created', operator: 'within_last', value: '7' }, catalog), 'Created within the last 7 days');
    assert.equal(S.describeCondition({ field: 'created', operator: 'today' }, catalog), 'Created is today');
    assert.equal(S.describeCondition({ field: 'custom.x', operator: 'between', value: { from: '1', to: '' } }, catalog), 'Budget is between 1 – …');
    const f = { match: 'any', groups: [{ match: 'all', conditions: [{ field: 'a' }, { field: 'b' }] }, { match: 'all', conditions: [{ field: 'c' }] }] };
    assert.deepEqual(S.removeCondition(f, 1, 0).groups.length, 1);
    assert.deepEqual(S.removeCondition(f, 0, 1).groups[0].conditions, [{ field: 'a' }]);
    assert.equal(S.removeCondition({ groups: [{ conditions: [{ field: 'a' }] }] }, 0, 0), null);
  });

  it('a new operator gets a value of the right shape', () => {
    const num = S.fieldDef(catalog, 'lead_score');
    assert.deepEqual(S.valueForOperator(num, 'between', '5'), { from: '', to: '' });
    assert.equal(S.valueForOperator(num, 'is_empty', '5'), '');
    assert.deepEqual(S.valueForOperator(S.fieldDef(catalog, 'first_name'), 'is_any_of', 'ann'), ['ann']);
    assert.equal(S.valueForOperator(S.fieldDef(catalog, 'first_name'), 'is', ['ann', 'bob']), 'ann');
  });

  it('empty drawers apply as no filter', () => {
    assert.equal(S.cleanDrawerFilters({ match: 'any', groups: [{ match: 'all', conditions: [{ field: '', operator: 'is' }] }] }), null);
    assert.equal(S.cleanDrawerFilters(null), null);
  });

  it('smart list sharing: everyone, only me, chosen people; admins see all', () => {
    assert.equal(S.canSeeSmartList({}, 'u2'), true);
    assert.equal(S.canSeeSmartList({ visibility: 'private', created_by: 'u1' }, 'u1'), true);
    assert.equal(S.canSeeSmartList({ visibility: 'private', created_by: 'u1' }, 'u2'), false);
    assert.equal(S.canSeeSmartList({ visibility: 'private', created_by: 'u1' }, 'u2', { admin: true }), true);
    assert.equal(S.canSeeSmartList({ visibility: 'shared', created_by: 'u1', shared_with: ['u2'] }, 'u2'), true);
    assert.equal(S.canSeeSmartList({ visibility: 'shared', created_by: 'u1', shared_with: ['u2'] }, 'u3'), false);
  });
});

describe('custom field types', () => {
  it('GoHighLevel types, in its order, each with its control', () => {
    assert.deepEqual(T.CUSTOM_FIELD_TYPES.map((t) => t.label).slice(0, 6), ['Single line', 'Multi line', 'Text box list', 'Number', 'Phone', 'Monetary']);
    const kinds = Object.fromEntries(T.CUSTOM_FIELD_TYPES.map((t) => [t.value, T.controlKindOf({ field_type: t.value, options: t.options === 'choices' ? ['a'] : [] })]));
    assert.deepEqual(kinds, {
      text: 'text', textarea: 'textarea', textbox_list: 'textbox_list', number: 'number', phone: 'phone', monetary: 'monetary', dropdown: 'select', multiselect: 'multi',
      radio: 'radio', checkbox: 'multi', date: 'date', datetime: 'datetime', file: 'file', signature: 'signature', user: 'user', richtext: 'textarea', url: 'url', email: 'email',
    });
    assert.equal(T.controlKindOf({ field_type: 'checkbox' }), 'checkbox');
    assert.equal(T.controlKindOf({ field_type: 'SINGLE_OPTIONS' }), 'select');
    assert.equal(T.controlKindOf({ field_type: 'LARGE_TEXT' }), 'textarea');
  });

  it('settings are cleaned per type: placeholder, description, default, required, currency, files', () => {
    const c = T.cleanFieldConfig({ field_type: 'dropdown', options: ['Gold', 'Silver'], default_value: 'Bronze', description: 'x'.repeat(300), placeholder: 'Pick', required: true, junk: 1 });
    assert.deepEqual(Object.keys(c).sort(), ['default_value', 'description', 'placeholder', 'required']);
    assert.equal(c.default_value, null, 'not an option');
    assert.equal(c.description.length, 200);
    assert.equal(c.placeholder, '', 'a dropdown has no placeholder box');
    assert.equal(T.cleanFieldConfig({ field_type: 'multiselect', options: ['A', 'B'], default_value: ['B', 'Z'] }).default_value.join(), 'B');
    assert.equal(T.cleanFieldConfig({ field_type: 'monetary', default_value: '1,200.5', currency: 'inr' }).default_value, 1200.5);
    assert.equal(T.cleanFieldConfig({ field_type: 'monetary', currency: 'inr' }).currency, 'INR');
    assert.deepEqual(T.cleanFieldConfig({ field_type: 'file', max_files: 50, accept: '.pdf' }), { description: '', required: false, placeholder: '', accept: '.pdf', max_files: 10, default_value: null });
    assert.deepEqual(T.cleanFieldConfig({ field_type: 'textbox_list', options: ['Home', 'Work'], default_value: { Home: ' x ', Other: 'y' } }).default_value, { Home: 'x' });
    assert.equal(T.cleanFieldConfig({ field_type: 'checkbox', default_value: 'true' }).default_value, true);
    assert.equal(T.cleanFieldConfig({ field_type: 'date', default_value: '01/02/2026' }).default_value, null);
  });

  it('values as text, defaults for a new record', () => {
    assert.equal(T.customValueText(['a', 'b']), 'a, b');
    assert.equal(T.customValueText({ Home: 'x', Work: '' }), 'Home: x');
    assert.equal(T.customValueText([{ name: 'cv.pdf', url: 'https://f/cv.pdf' }]), 'cv.pdf');
    assert.equal(T.customValueText(true), 'Yes');
    assert.equal(T.customValueText('data:image/png;base64,xx'), '(signature)');
    assert.deepEqual(T.defaultCustomValues([{ id: 'a', default_value: 'x' }, { id: 'b', default_value: null }, { id: 'c', default_value: false }]), { a: 'x', c: false });
  });

  it('form answers are saved in the field\'s shape', () => {
    assert.deepEqual(customAnswer({ field_type: 'multiselect' }, 'A, B'), ['A', 'B']);
    assert.deepEqual(customAnswer({ field_type: 'checkbox', options: ['A'] }, ['A']), ['A']);
    assert.equal(customAnswer({ field_type: 'monetary' }, '1,500'), 1500);
    assert.equal(customAnswer({ field_type: 'text' }, ['a', 'b']), 'a, b');
    assert.equal(customAnswer(undefined, 'x'), 'x');
  });
});

describe('GoHighLevel list parity filters', () => {
  it('new fields: age, wildcard name, tag is / is not / is any of, email status, followers', () => {
    const c = { first_name: 'John', last_name: 'Smith', date_of_birth: '1990-06-20', tags: ['VIP'], email_verification: { status: 'valid' }, followers: ['u1'] };
    const ev = (field, operator, value) => S.evaluateCondition(c, { field, operator, value }, S.STANDARD_FIELDS, Date.parse('2026-06-15T12:00:00Z'));
    assert.equal(S.ageOf('1990-06-20', Date.parse('2026-06-15T12:00:00Z')), 35);
    assert.equal(S.ageOf('nope'), null);
    assert.equal(ev('wildcard_name', 'is', 'jo*'), true);
    assert.equal(ev('wildcard_name', 'is', 'sm?th'), true);
    assert.equal(ev('wildcard_name', 'is', 'j.hn'), false, 'a dot is a plain character');
    assert.equal(ev('wildcard_name', 'is_not', '*smith'), false);
    assert.equal(ev('tags', 'is', 'vip'), true);
    assert.equal(ev('tags', 'is_not', 'vip'), false);
    assert.equal(ev('tags', 'is_any_of', ['cold', 'VIP']), true);
    assert.equal(ev('email_status', 'is', 'valid'), true);
    assert.equal(ev('followers', 'has_any', ['u1']), true);
  });

  it('filters on other records send the list to the server, others do not', () => {
    const one = (field) => ({ match: 'any', groups: [{ match: 'all', conditions: [{ field, operator: 'is_not_empty' }] }] });
    for (const f of ['opportunity_pipeline', 'workflow_active', 'last_appointment', 'last_email_opened', 'portal_offer', 'attr_last_utm_source', 'primary_company', 'whatsapp_status']) assert.equal(S.needsServer(one(f)), true, f);
    for (const f of ['first_name', 'tags', 'age', 'email_status', 'dnd_gmb', 'wildcard_name']) assert.equal(S.needsServer(one(f)), false, f);
    assert.equal(S.needsServer(null), false);
  });

  it('pipelines, stages, workflows, offers and courses become named choices', () => {
    const cat = S.buildFieldCatalog([], {
      members: [{ id: 'u1', name: 'Priya' }],
      lookups: { pipelines: [{ id: 'pl1', name: 'Sales', stages: [{ id: 'st1', name: 'New' }] }], workflows: [{ id: 'wf1', name: 'Welcome' }], offers: [{ id: 'of1', name: 'Gold' }], courses: [{ id: 'c1', title: 'Basics' }] },
    });
    const def = (k) => cat.find((f) => f.key === k);
    assert.deepEqual(def('opportunity_pipeline').optionLabels, { pl1: 'Sales' });
    assert.deepEqual(def('opportunity_stage').optionLabels, { st1: 'Sales › New' });
    assert.deepEqual(def('workflow_finished').options, ['wf1']);
    assert.deepEqual(def('portal_product').optionLabels, { c1: 'Basics' });
    assert.deepEqual(def('followers').optionLabels, { u1: 'Priya' });
    assert.equal(def('opportunity_status').optionLabels.won, 'Won');
    assert.equal(S.describeCondition({ field: 'workflow_active', operator: 'is_any_of', value: ['wf1'] }, cat), 'Workflow (Active) is any of Welcome');
    assert.equal(cat.filter((f) => f.section === 'Attribution').length, 28);
    assert.equal(def('attr_first_utm_source').label, 'UTM Source (first attribution)');
  });
});
