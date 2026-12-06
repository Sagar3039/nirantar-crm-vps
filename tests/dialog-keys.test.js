/**
 * Hand-built dialogs and drawers (the ones that do not use the Radix <Dialog> in components/ui) answer the keyboard:
 * Escape closes them and Tab stays inside (src/hooks/useDialogKeys.js). A new hand-built role="dialog" without it fails.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dialogKeyAction } from '../src/hooks/useDialogKeys.js';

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
