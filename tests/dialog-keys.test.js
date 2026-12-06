/**
 * Hand-built dialogs and drawers (the ones that do not use the Radix <Dialog> in components/ui) answer the keyboard:
 * Escape closes them and Tab stays inside (src/hooks/useDialogKeys.js). A new hand-built role="dialog" without it fails.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dialogKeyAction, openerFor } from '../src/hooks/useDialogKeys.js';
import { JSDOM } from 'jsdom';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.jsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

// Not modal on purpose, or keyboard handled another way.
const EXEMPT = new Set([
  'src/components/IncomingCallListener.jsx', // call banner: must not vanish on a stray Escape
  'src/components/onboarding/OnboardingWizard.jsx', // first-run wizard the person has to finish or skip with its buttons
  'src/components/billing/razorpay.jsx', // only looks for open dialogs
]);

describe('Dialog keyboard', () => {
  it('Escape closes; Tab wraps from last to first and Shift+Tab from first to last', () => {
    const first = {}; const mid = {}; const last = {};
    assert.equal(dialogKeyAction('Escape', false, mid, first, last), 'close');
    assert.equal(dialogKeyAction('Tab', false, last, first, last), 'first');
    assert.equal(dialogKeyAction('Tab', true, first, first, last), 'last');
    assert.equal(dialogKeyAction('Tab', false, mid, first, last), null);
    assert.equal(dialogKeyAction('Tab', true, mid, first, last), null);
    assert.equal(dialogKeyAction('Enter', false, mid, first, last), null);
    assert.equal(dialogKeyAction('Tab', false, null, undefined, undefined), null);
  });

  it('gives focus back to the control that opened it, even when a field in the dialog took focus first (autoFocus)', () => {
    const button = { id: 'opener' };
    const input = { id: 'autofocused' };
    const root = { contains: (el) => el === input };
    assert.equal(openerFor(root, button, null), button, 'focus still on the button when the dialog opens');
    assert.equal(openerFor(root, input, button), button, 'autoFocus moved focus inside: use the last control outside');
    assert.equal(openerFor(root, input, null), null, 'nothing known: no focus target');
  });

  it('a real dialog with an autoFocus field returns focus to its opener on Escape (React + jsdom)', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true });
    const keep = {};
    for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'KeyboardEvent', 'FocusEvent', 'Event']) { keep[k] = globalThis[k]; Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true }); }
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      // a fresh copy of the hook so its focusin listener is on this document
      const { useDialogKeys } = await import(`../src/hooks/useDialogKeys.js?jsdom=${Date.now()}`);
      const React = (await import('react')).default;
      const { act } = await import('react');
      const { createRoot } = await import('react-dom/client');
      const h = React.createElement;
      function Demo() {
        const [open, setOpen] = React.useState(false);
        const ref = useDialogKeys(() => setOpen(false), { active: open });
        return h('div', null,
          h('button', { id: 'opener', onClick: () => setOpen(true) }, 'Add Contact'),
          open && h('div', { role: 'dialog', 'aria-modal': 'true', ref }, h('input', { id: 'first', autoFocus: true }), h('button', null, 'Save')));
      }
      const root = createRoot(document.getElementById('root'));
      await act(async () => { root.render(h(Demo)); });
      const opener = document.getElementById('opener');
      await act(async () => { opener.focus(); opener.click(); });
      assert.equal(document.activeElement?.id, 'first', 'the autoFocus field has focus while open');
      await act(async () => { document.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      assert.equal(document.querySelector('[role="dialog"]'), null, 'Escape closed it');
      assert.equal(document.activeElement?.id, 'opener', 'focus is back on the button that opened it');
      await act(async () => { root.unmount(); });
    } finally {
      for (const [k, v] of Object.entries(keep)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    }
  });

  it('every hand-built role="dialog" outside components/ui handles Escape', () => {
    const missing = [];
    for (const file of walk(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      if (rel.startsWith('src/components/ui/') || EXEMPT.has(rel)) continue;
      const src = fs.readFileSync(file, 'utf8');
      // a JSX attribute, not a [role="dialog"] selector string (e.g. a shortcut handler that ignores keys inside dialogs)
      if (!/(^|\s)role="dialog"/m.test(src)) continue;
      if (!/useDialogKeys\(|["']Escape["']/.test(src)) missing.push(rel);
    }
    assert.deepEqual(missing, [], `use useDialogKeys (src/hooks/useDialogKeys.js) or <Dialog> in: ${missing.join(', ')}`);
  });
});
