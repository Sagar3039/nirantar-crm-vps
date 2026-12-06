/**
 * Focus goes back to the control that opened a Radix Dialog / Sheet (src/lib/returnFocus.js).
 *
 * Radix gives focus back only to its own <DialogTrigger>, and the app never uses one: every dialog opens from a plain
 * button. Opened in a browser on 2026-12-06, all 8 dialogs converted from useDialogKeys dropped focus to <body> on
 * Escape / X / Cancel. Also kept here: Enter on an appointment chip in the Calendars month grid opened "New
 * Appointment" (the day cell's key handler took the chip's Enter) instead of the appointment.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { returnFocusHandlers, openerCandidates, pickOpener } from '../src/lib/returnFocus.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const tick = () => new Promise((r) => setTimeout(r, 0));

function fakeDoc() {
  const doc = { body: { name: 'body' }, activeElement: null };
  doc.activeElement = doc.body;
  const el = (name, extra = {}) => {
    const e = { name, isConnected: true, disabled: false, focus() { doc.activeElement = e; }, closest: () => null, ...extra };
    return e;
  };
  return { doc, el };
}
const event = () => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });

describe('returnFocusHandlers', () => {
  it('gives focus back to the button that opened the dialog when Radix left it on <body>', async () => {
    const { doc, el } = fakeDoc();
    const opener = el('Update results');
    doc.activeElement = opener;
    const ref = { current: null };
    const h = returnFocusHandlers(ref, {}, doc);
    h.onOpenAutoFocus(event());
    doc.activeElement = el('first field in dialog');
    // closing: Radix prevents the default and focuses its trigger (none here), focus is on <body>
    doc.activeElement = doc.body;
    h.onCloseAutoFocus(event());
    await tick();
    assert.equal(doc.activeElement, opener);
  });

  it('leaves focus alone when something already took it (a Radix trigger)', async () => {
    const { doc, el } = fakeDoc();
    doc.activeElement = el('opener');
    const ref = { current: null };
    const h = returnFocusHandlers(ref, {}, doc);
    h.onOpenAutoFocus(event());
    const trigger = el('trigger');
    h.onCloseAutoFocus(event());
    trigger.focus(); // Radix's own handler runs after ours, before the microtask
    await tick();
    assert.equal(doc.activeElement, trigger);
  });

  it('respects a caller that handles close focus itself (preventDefault)', async () => {
    const { doc, el } = fakeDoc();
    doc.activeElement = el('opener');
    const ref = { current: null };
    const h = returnFocusHandlers(ref, { onCloseAutoFocus: (e) => e.preventDefault() }, doc);
    h.onOpenAutoFocus(event());
    doc.activeElement = doc.body;
    h.onCloseAutoFocus(event());
    await tick();
    assert.equal(doc.activeElement, doc.body);
  });

  it('still calls the caller\'s own onOpenAutoFocus', () => {
    const { doc } = fakeDoc();
    let called = 0;
    returnFocusHandlers({ current: null }, { onOpenAutoFocus: () => { called += 1; } }, doc).onOpenAutoFocus(event());
    assert.equal(called, 1);
  });

  it('opener gone (a menu item that closed): the last control still on the page gets focus', () => {
    const { el } = fakeDoc();
    const menuItem = el('Set Company', { isConnected: false });
    const more = el('More');
    assert.equal(pickOpener(openerCandidates(menuItem, [menuItem, more])), more);
    assert.equal(pickOpener([el('gone', { isConnected: false })]), null);
  });

  it('no onOpenAutoFocus (an autoFocus field took focus first): falls back to the recent controls', async () => {
    const { doc } = fakeDoc();
    const ref = { current: null };
    const h = returnFocusHandlers(ref, {}, doc);
    doc.activeElement = doc.body;
    h.onCloseAutoFocus(event()); // must not throw without an open call
    await tick();
    assert.equal(doc.activeElement, doc.body);
  });
});

describe('Radix Dialog / Sheet wire it in', () => {
  for (const file of ['src/components/ui/dialog.jsx', 'src/components/ui/sheet.jsx']) {
    it(`${file} passes returnFocusHandlers to the Radix Content`, () => {
      const src = read(file);
      assert.match(src, /import \{ returnFocusHandlers \} from "@\/lib\/returnFocus"/);
      assert.match(src, /returnFocusHandlers\(openerRef, \{ onOpenAutoFocus, onCloseAutoFocus \}\)/);
      // after {...props}, so a caller's handler is wrapped, not dropped
      assert.match(src, /\{\.\.\.props\}\n\s*\{\.\.\.focusHandlers\}/);
    });
  }
});

describe('Calendars month grid keyboard', () => {
  it('the day cell reacts only to its own Enter / Space, not to a chip inside it', () => {
    const src = read('src/pages/account/AccountCalendars.jsx');
    const at = src.indexOf('const keyActivate = (e) => {');
    assert.ok(at > 0);
    assert.match(src.slice(at, at + 300), /if \(e\.target !== e\.currentTarget\) return;/);
  });
});
