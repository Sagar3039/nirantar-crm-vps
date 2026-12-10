/** Contact views (Settings > Contacts) and the contact photo in the Add Contact form: src/lib/contactViewModel.js. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CENTRE_IDS, MAX_VIEWS, VIEW_RAIL_IDS, arrangeSections, change, history, moveEntry, normalizeView, pageLayout, putView, redo, savedViews, undo, viewFor,
} from '../src/lib/contactViewModel.js';
import { RAIL_IDS } from '../src/components/contactWorkspace/panelModel.js';
import { STANDARD_ADD_FIELDS } from '../src/lib/addContactFormModel.js';

const account = (views) => ({ contact_settings: { views } });

describe('contact views', () => {
  it('names the same side panels as the contact page', () => {
    assert.deepEqual([...VIEW_RAIL_IDS], RAIL_IDS.filter((x) => x !== 'contact'));
  });
  it('a person gets their own view, then the one for everyone, then the standard layout', () => {
    const sub = account([{ id: 'all', everyone: true }, { id: 'mine', users: ['u1'] }]);
    assert.equal(viewFor(sub, 'u1').id, 'mine');
    assert.equal(viewFor(sub, 'u2').id, 'all');
    assert.equal(viewFor(account([{ id: 'mine', users: ['u1'] }]), 'u2'), null);
    assert.equal(viewFor(null, 'u1'), null);
    const std = pageLayout(null);
    assert.deepEqual(std.centre, [...CENTRE_IDS]);
    assert.deepEqual(std.rail, [...VIEW_RAIL_IDS]);
    assert.equal(std.columns, 3);
  });
  it('hides, orders, keeps Conversation, and shows a panel added later', () => {
    const l = pageLayout({ centre: [{ id: 'Activity', visible: false }, { id: 'Conversation', visible: false }], rail: [{ id: 'notes' }, { id: 'tasks', visible: false }, { id: 'gone' }] });
    assert.deepEqual(l.centre, ['Conversation']);
    assert.equal(l.rail[0], 'notes');
    assert.ok(!l.rail.includes('tasks') && !l.rail.includes('gone') && l.rail.includes('payments'));
  });
  it('two columns: the side panels become centre tabs', () => {
    const l = pageLayout({ columns: 2, centre_style: 'dropdown', rail: [{ id: 'tasks', visible: false }] });
    assert.deepEqual(l.rail, []);
    assert.equal(l.dropdown, true);
    assert.ok(l.centre.includes('notes') && !l.centre.includes('tasks'));
  });
  it('folders: hidden ones dropped, saved order, a new folder last', () => {
    const items = ['contact', 'general', 'folder-a', 'folder-new'].map((id) => ({ id }));
    const entries = [{ id: 'folder-a', visible: true }, { id: 'contact', visible: true }, { id: 'general', visible: false }];
    assert.deepEqual(arrangeSections(items, entries).map((x) => x.id), ['folder-a', 'contact', 'folder-new']);
    assert.equal(arrangeSections(items, null), items);
  });
  it('a person and "everyone" are in one view only; at most five views', () => {
    let list = putView([], { id: 'a', users: ['u1', 'u2'], everyone: true });
    list = putView(list, { id: 'b', users: ['u2'], everyone: true });
    assert.deepEqual(list.find((v) => v.id === 'a').users, ['u1']);
    assert.equal(list.find((v) => v.id === 'a').everyone, false);
    list = putView(list, { id: 'a', name: 'Renamed', users: ['u1'] });
    assert.deepEqual(list.map((v) => v.id), ['a', 'b']);
    for (const id of ['c', 'd', 'e', 'f']) list = putView(list, { id });
    assert.equal(list.length, MAX_VIEWS);
    assert.deepEqual(savedViews(account([null, { name: 'no id' }, { id: 'x' }])).map((v) => v.id), ['x']);
  });
  it('move, undo, redo', () => {
    assert.deepEqual(moveEntry([{ id: 'a' }, { id: 'b' }, { id: 'c' }], 'c', 'a').map((x) => x.id), ['c', 'a', 'b']);
    let h = change(change(history(1), 2), 3);
    h = undo(h); assert.equal(h.present, 2);
    h = redo(h); assert.equal(h.present, 3);
    h = change(undo(h), 9); assert.deepEqual(h.future, []);
    assert.equal(undo(history(1)).present, 1);
  });
  it('a saved view survives a round trip', () => {
    const v = normalizeView({ id: 'a', name: 'Sales', users: ['u1', 'u1'], columns: 2, sections: [{ id: 'folder-x', visible: false }] });
    assert.deepEqual(normalizeView(JSON.parse(JSON.stringify(v))), v);
    assert.deepEqual(v.users, ['u1']);
  });
});

describe('contact photo', () => {
  it('is a field of the Add Contact form with a name in Settings', () => {
    assert.ok(STANDARD_ADD_FIELDS.includes('photo'));
    for (const lang of ['en', 'es']) {
      const s = JSON.parse(readFileSync(new URL(`../src/i18n/resources/${lang}/settings/contactSettings.json`, import.meta.url), 'utf8'));
      for (const f of STANDARD_ADD_FIELDS) assert.ok(s.fields[f], `${lang}: ${f}`);
    }
  });
});
