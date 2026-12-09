/**
 * The Conversations contact panel (GHL Contact Details), its pure rules (src/components/contactWorkspace/
 * panelModel.js): every custom-field folder shows (the owner's main complaint: only "Contact" showed), one field saves
 * on its own with the contact page's validation, DND writes only what changed, the rail's ?view= and the per-user prefs.
 * The page behaviour (inline edit, Esc, the tabs) is tests/integration/conversation-contact-panel.integration.mjs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  FIELD_SECTIONS, BUILT_IN_KEYS, fieldValue, fieldPatch, fieldError, folderSections, customValueOf, customFieldPatch,
  matchesSearch, dndState, toggleDnd, dndPatch, applyPatch, DND_CHANNELS, viewFromParam, RAIL_IDS, RAIL_VIEWS,
  readPanelPrefs, writePanelPrefs, prefsKey, createdSource, sameValue,
} from '../src/components/contactWorkspace/panelModel.js';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

describe('sections like GHL: Contact, then General info, then every custom folder', () => {
  it('the built-in sections hold the GHL fields in order', () => {
    assert.deepEqual(FIELD_SECTIONS.map((s) => s.id), ['contact', 'general']);
    assert.deepEqual(FIELD_SECTIONS[0].fields.map((f) => f.key), ['first_name', 'last_name', 'email', 'phone', 'date_of_birth', 'source', 'status']);
    assert.deepEqual(FIELD_SECTIONS[1].fields.map((f) => f.key), ['company', 'job_title', 'address', 'city', 'country', 'state', 'postal_code', 'website', 'timezone', 'linkedin']);
    assert.equal(new Set(BUILT_IN_KEYS).size, BUILT_IN_KEYS.length);
  });

  it('every folder is a section, empty ones too, in the Settings order; loose fields come last', () => {
    const folders = [
      { id: 'f2', name: 'Franchise', position: 2 },
      { id: 'f1', name: 'Investment', position: 1 },
      { id: 'f3', name: 'Empty one', position: 3 },
      { id: 'fo', name: 'Deal folder', object_type: 'Opportunity' },
      { id: 'fw', name: 'Workflow folder', folder_type: 'workflow' },
    ];
    const fields = [
      { id: 'cf_b', field_name: 'Budget', folder: 'Investment', position: 2 },
      { id: 'cf_a', field_name: 'Area', folder: 'investment', position: 1 },
      { id: 'cf_c', field_name: 'City wanted', folder: 'Franchise' },
      { id: 'cf_x', field_name: 'Orphan folder field', folder: 'Not in list' },
      { id: 'cf_l', field_name: 'Loose' },
      { id: 'cf_o', field_name: 'Deal value', object_type: 'Opportunity', folder: 'Franchise' },
    ];
    const out = folderSections(fields, folders);
    assert.deepEqual(out.map((s) => s.name), ['Investment', 'Franchise', 'Empty one', 'Not in list', '']);
    assert.deepEqual(out[0].fields.map((f) => f.id), ['cf_a', 'cf_b'], 'folder match ignores case; position order');
    assert.deepEqual(out[1].fields.map((f) => f.id), ['cf_c'], 'opportunity fields stay out');
    assert.deepEqual(out[2].fields, [], 'an empty folder still shows');
    assert.deepEqual(out[4].fields.map((f) => f.id), ['cf_l']);
  });

  it('no folders and no fields: nothing extra', () => {
    assert.deepEqual(folderSections([], []), []);
  });
});

describe('one field saves on its own', () => {
  it('aliases stay in step (company / business_name, source / contact_source, status / contact_type)', () => {
    assert.deepEqual(fieldPatch('company', 'Acme'), { company: 'Acme', business_name: 'Acme' });
    assert.deepEqual(fieldPatch('source', 'referral'), { source: 'referral', contact_source: 'referral' });
    assert.deepEqual(fieldPatch('status', 'customer'), { status: 'customer', contact_type: 'customer' });
    assert.deepEqual(fieldPatch('address', '1 Main St'), { address: '1 Main St', street_address: '1 Main St' });
    assert.deepEqual(fieldPatch('additional_emails', ['a@x.com', 'b@x.com']), { additional_emails: ['a@x.com', 'b@x.com'], secondary_email: 'a@x.com' });
    assert.deepEqual(fieldPatch('city', 'Pune'), { city: 'Pune' });
  });

  it('reads the old aliases', () => {
    assert.equal(fieldValue({ business_name: 'B' }, 'company'), 'B');
    assert.equal(fieldValue({ contact_type: 'lead' }, 'status'), 'lead');
    assert.equal(fieldValue({ street_address: 'S' }, 'address'), 'S');
    assert.equal(fieldValue({}, 'city'), '');
  });

  it("the contact page's validation, as codes", () => {
    assert.equal(fieldError('first_name', '  '), 'required');
    assert.equal(fieldError('first_name', 'Ana'), '');
    assert.equal(fieldError('email', 'nope'), 'email');
    assert.equal(fieldError('email', ''), '', 'an email may be cleared');
    assert.equal(fieldError('email', 'a@b.co'), '');
    assert.equal(fieldError('phone', '12'), 'phone');
    assert.equal(fieldError('phone', '+91 98000 00001'), '');
    assert.equal(fieldError('additional_emails', ['ok@x.com', 'bad']), 'email');
    assert.equal(fieldError('additional_phones', ['+1 555 000 1111']), '');
    assert.equal(fieldError('website', 'not a link'), 'url');
    assert.equal(fieldError('website', 'acme.com'), '');
    assert.equal(fieldError('city', 'anything'), '');
  });

  it('custom fields: a dotted key per field (never the whole map), the whole map only for an unsafe id', () => {
    const c = { custom_fields: { cf_a: 'x', 'Old Name': 'y' } };
    assert.deepEqual(customFieldPatch(c, { id: 'cf_b' }, 5), { 'custom_fields.cf_b': 5 });
    assert.deepEqual(customFieldPatch(c, { id: 'a.b' }, 1), { custom_fields: { cf_a: 'x', 'Old Name': 'y', 'a.b': 1 } });
    assert.equal(customValueOf(c, { id: 'cf_a' }), 'x');
    assert.equal(customValueOf(c, { id: 'zz', field_name: 'Old Name' }), 'y', 'older records are keyed by name');
    assert.equal(customValueOf(c, { id: 'none' }), '');
  });

  it('applyPatch shows a dotted save at once (optimistic copy)', () => {
    const r = applyPatch({ id: 'c1', custom_fields: { a: 1 }, dnd_settings: { sms: true } }, { 'custom_fields.b': 2, 'dnd_settings.email': true, city: 'Goa' });
    assert.deepEqual(r, { id: 'c1', custom_fields: { a: 1, b: 2 }, dnd_settings: { sms: true, email: true }, city: 'Goa' });
  });

  it('sameValue compares lists and objects by content', () => {
    assert.ok(sameValue(['a'], ['a']));
    assert.ok(sameValue(null, ''));
    assert.ok(!sameValue('1', '2'));
  });

  it('search matches the label, the English words, or the folder', () => {
    assert.ok(matchesSearch('', 'x'));
    assert.ok(matchesSearch('NACIM', 'Fecha de nacimiento'));
    assert.ok(matchesSearch('birthday', 'Fecha de nacimiento', 'date of birth birthday dob'));
    assert.ok(!matchesSearch('zzz', 'City', 'city'));
  });
});

describe('DND: each switch saves only what changed', () => {
  it('reads dnd_settings over the old dnd copy', () => {
    const s = dndState({ dnd: { email: true, sms: true }, dnd_settings: { sms: false, calls: true } });
    assert.equal(s.email, true);
    assert.equal(s.sms, false);
    assert.equal(s.calls, true);
    assert.equal(s.all, false);
    assert.equal(s.inbound, false);
  });

  it('"all" on sets every outbound channel; inbound is its own switch', () => {
    const s0 = dndState({});
    const s1 = toggleDnd(s0, 'all', true);
    for (const k of DND_CHANNELS) assert.equal(s1[k], true, k);
    assert.equal(s1.inbound, false);
    assert.deepEqual(Object.keys(dndPatch(s0, s1)).sort(), ['all', ...DND_CHANNELS].map((k) => `dnd_settings.${k}`).sort());
  });

  it('one channel off clears "all" and keeps the others on (older records with only all: true too)', () => {
    const legacy = dndState({ dnd_settings: { all: true } });
    const next = toggleDnd(legacy, 'sms', false);
    assert.equal(next.all, false);
    assert.equal(next.sms, false);
    assert.equal(next.email, true, 'other channels stay on');
    const patch = dndPatch(legacy, next);
    assert.equal(patch['dnd_settings.all'], false);
    assert.equal(patch['dnd_settings.email'], true, 'the channels "all" covered are written on one by one');
    assert.notEqual(patch['dnd_settings.sms'], true);
    const saved = applyPatch({ dnd_settings: { all: true } }, patch);
    assert.deepEqual(dndState(saved), next, 'what the server keeps is what the panel shows');
  });

  it('a single channel writes just that channel (a STOP recorded on another channel is never reverted)', () => {
    const s = dndState({ dnd_settings: { sms: true } });
    assert.deepEqual(dndPatch(s, toggleDnd(s, 'email', true)), { 'dnd_settings.email': true });
    assert.deepEqual(dndPatch(s, toggleDnd(s, 'inbound', true)), { 'dnd_settings.inbound': true });
  });

  it('every channel on turns "all" on', () => {
    let s = dndState({});
    for (const k of DND_CHANNELS) s = toggleDnd(s, k, true);
    assert.equal(s.all, true);
  });
});

describe('the right rail', () => {
  it('views in GHL order, one railPanels file each but contact', () => {
    assert.deepEqual(RAIL_IDS, ['contact', 'associations', 'opportunities', 'tasks', 'notes', 'appointments', 'documents', 'payments', 'agent-logs']);
    for (const v of RAIL_VIEWS) assert.ok(v.id === 'contact' ? v.file === null : /^[A-Z][A-Za-z]+Panel$/.test(v.file), v.id);
  });

  it('?view= -> a known view; the old Business tab is Associations', () => {
    assert.equal(viewFromParam('tasks'), 'tasks');
    assert.equal(viewFromParam('AGENT-LOGS'), 'agent-logs');
    assert.equal(viewFromParam('business'), 'associations');
    assert.equal(viewFromParam(''), 'contact');
    assert.equal(viewFromParam('nope'), 'contact');
  });

  it('the shell mounts the Performance agent panels by file name with the agreed props', () => {
    const reg = read('src/components/contactWorkspace/railRegistry.jsx');
    assert.match(reg, /import\.meta\.glob\("\.\.\/conversations\/railPanels\/\*Panel\.jsx"\)/);
    const host = read('src/components/contactWorkspace/RailPanelHost.jsx');
    assert.match(host, /<Theirs accountId=\{accountId\} contactId=\{contactId\} conversationId=\{conversationId\} onClose=\{onClose\} \/>/);
    for (const f of ['src/components/conversations/ConversationContextPanel.jsx', 'src/components/contactWorkspace/ContactWorkspace.jsx']) {
      assert.match(read(f), /<RailPanelHost /, `${f} mounts the rail panels through the shared host`);
    }
  });
});

describe('remembered per user', () => {
  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };

  it('the open tab is kept per user; bad values fall back', () => {
    const s = mem();
    assert.deepEqual(readPanelPrefs(s, 'u1'), { tab: 'fields', size: null });
    writePanelPrefs(s, 'u1', { tab: 'dnd' });
    assert.equal(readPanelPrefs(s, 'u1').tab, 'dnd');
    assert.equal(readPanelPrefs(s, 'u2').tab, 'fields', 'another user has their own');
    s.setItem(prefsKey('u3'), '{bad json');
    assert.equal(readPanelPrefs(s, 'u3').tab, 'fields');
    s.setItem(prefsKey('u4'), JSON.stringify({ tab: 'nope', size: 99 }));
    assert.deepEqual(readPanelPrefs(s, 'u4'), { tab: 'fields', size: null });
  });

  it('the panel width is remembered per user (the layout is saved under the user id)', () => {
    const page = read('src/pages/account/Conversations.jsx');
    assert.match(page, /autoSaveId=\{`conversations-layout:\$\{myUid \|\| "anon"\}`\}/);
    assert.match(page, /<ResizablePanel id="conv-side-panel" order=\{3\}/);
  });
});

describe('footer "Created by"', () => {
  it("the contact page's rule", () => {
    assert.deepEqual(createdSource({ created_by_name: 'Asha' }), { kind: 'user', name: 'Asha' });
    assert.deepEqual(createdSource({ import_file: 'leads.csv', created_by_name: 'Asha' }), { kind: 'import', file: 'leads.csv' });
    assert.deepEqual(createdSource({}), { kind: 'import', file: '' }, 'no creator recorded counts as an import');
    assert.deepEqual(createdSource({ created_source: 'manual' }), { kind: 'ui' });
  });
});

describe('no big Save button any more; every value saves on its own', () => {
  it('the panel files have no "Save Details" and no full-record writes', () => {
    for (const f of ['ContactPanel.jsx', 'AllFieldsTab.jsx', 'PanelHeader.jsx', 'DndTab.jsx']) {
      const src = read(`src/components/contactWorkspace/${f}`);
      assert.doesNotMatch(src, /save_details|saveAll/, f);
      assert.doesNotMatch(src, /updateContact\(/, `${f} saves through useContactRecord`);
    }
  });

  it('only this contact is read (FranNest-size accounts): no contact list in the panel', () => {
    const hook = read('src/components/contactWorkspace/useContactRecord.js');
    assert.match(hook, /pgGetContact\(accountId, contactId\)/);
    assert.match(hook, /pgContactsByKeys\(accountId, \{ emails: \[email\], phones: \[phone\] \}\)/, 'duplicates asked by key');
    assert.doesNotMatch(hook, /pgListContacts|listContacts\(/);
  });
});

describe('contact page = the same workspace (GHL: details | Conversation / Activity | right rail)', () => {
  it('ContactDetail uses ContactWorkspace + ContactPanel; no top tabs, no Save Changes panel', () => {
    const page = read('src/pages/account/ContactDetail.jsx');
    assert.match(page, /<ContactWorkspace\b/);
    assert.match(page, /<ContactPanel\b/);
    assert.doesNotMatch(page, /ContactDetailsPanel/, 'the old fields panel with its Save Changes button is gone');
    assert.doesNotMatch(page, /VIEW_TABS/, 'the top tabs moved: centre Conversation / Activity, the rest in the rail');
    assert.doesNotMatch(page, /handleSaveContact/);
    assert.match(page, /<ContactConsentHistory\b/, 'consent history kept (under DND)');
    for (const keep of ['ChevronLeft', 'Star', 'callContact']) assert.match(page, new RegExp(keep), `${keep} kept`);
    assert.match(page, /contact-workspace:\$\{user\?\.uid/, 'column widths per user');
  });
});

import {
  ACTIVITY_DURATIONS, activityUsers, filterActivities, firstAttribution,
} from '../src/components/contactWorkspace/activityFilters.js';

describe('Activity tab filters (Duration / type / Users, sort) and first attribution', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const list = [
    { id: 'a', type: 'sms', created_date: '2026-12-10T10:00:00Z', user_id: 'u1' },
    { id: 'b', type: 'email_event', created_date: '2026-12-05T10:00:00Z', created_by: 'u2' },
    { id: 'c', type: 'call', created_date: '2026-10-01T10:00:00Z' },
    { id: 'd', type: 'note', created_date: '2026-12-09T10:00:00Z', user_id: 'u1' },
  ];
  const ids = (o) => filterActivities(list, { now, ...o }).map((a) => a.id);

  it('durations offered', () => assert.deepEqual(ACTIVITY_DURATIONS, ['all', '1d', '7d', '30d', '90d']));
  it('newest first by default, oldest first on asc', () => {
    assert.deepEqual(ids({}), ['a', 'd', 'b', 'c']);
    assert.deepEqual(ids({ order: 'asc' }), ['c', 'b', 'd', 'a']);
  });
  it('duration cuts older entries', () => {
    assert.deepEqual(ids({ duration: '1d' }), ['a']);
    assert.deepEqual(ids({ duration: '7d' }), ['a', 'd', 'b']);
    assert.deepEqual(ids({ duration: '90d' }), ['a', 'd', 'b', 'c']);
  });
  it('type: email includes email events, calls = call', () => {
    assert.deepEqual(ids({ type: 'email' }), ['b']);
    assert.deepEqual(ids({ type: 'calls' }), ['c']);
  });
  it('users: listed once, filter by who did it', () => {
    assert.deepEqual(activityUsers(list), ['u1', 'u2']);
    assert.deepEqual(ids({ user: 'u1' }), ['a', 'd']);
  });
  it('first attribution: UTM first, then lead ads, then the contact source, else null', () => {
    assert.deepEqual(firstAttribution({ attribution: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'x', captured_at: 't' } }),
      { source: 'google', medium: 'cpc', campaign: 'x', at: 't' });
    assert.equal(firstAttribution({ extra: { attribution: { source: 'facebook_lead_ads', form_name: 'F' } } }).source, 'facebook_lead_ads');
    assert.equal(firstAttribution({ contact_source: 'Website' }).source, 'Website');
    assert.equal(firstAttribution({}), null);
  });
});
