/**
 * The Google Drive picker opened from a dialog (Media Storage inside bulk email / SMS) must stay usable: a click in it
 * never closes the dialog, and index.css keeps it clickable while the dialog has turned pointer events off on <body>.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EXTERNAL_OVERLAY_SELECTOR, isExternalOverlayTarget, keepOpenForExternalOverlay } from '../src/lib/externalOverlays.js';

const el = (inside) => ({ closest: (sel) => (sel === EXTERNAL_OVERLAY_SELECTOR && inside ? {} : null) });
const radixEvent = (target) => {
  const e = { prevented: false, detail: { originalEvent: { target } }, preventDefault() { e.prevented = true; } };
  return e;
};

describe('external overlays (Google Drive picker over our dialogs)', () => {
  it('knows a target inside the picker', () => {
    assert.equal(isExternalOverlayTarget(el(true)), true);
    assert.equal(isExternalOverlayTarget(el(false)), false);
    assert.equal(isExternalOverlayTarget(null), false);
    assert.equal(isExternalOverlayTarget({}), false);
  });

  it('a click inside the picker never dismisses the dialog and skips the caller handler', () => {
    let called = 0;
    const e = radixEvent(el(true));
    keepOpenForExternalOverlay(() => { called += 1; })(e);
    assert.equal(e.prevented, true);
    assert.equal(called, 0);
  });

  it('a click anywhere else goes to the caller handler as before (and is not prevented)', () => {
    let seen = null;
    const e = radixEvent(el(false));
    keepOpenForExternalOverlay((ev) => { seen = ev; })(e);
    assert.equal(e.prevented, false);
    assert.equal(seen, e);
    const e2 = radixEvent(el(false));
    keepOpenForExternalOverlay(undefined)(e2);
    assert.equal(e2.prevented, false);
  });

  it('index.css turns pointer events back on for the picker', () => {
    const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
    const rule = css.match(/\.picker-dialog,\s*\.picker-dialog-bg,\s*\[data-external-overlay\]\s*\{\s*pointer-events:\s*auto;/);
    assert.ok(rule, 'pointer-events:auto rule for the picker is missing');
  });

  it('dialog and sheet route their outside handlers through it', () => {
    for (const f of ['dialog.jsx', 'sheet.jsx']) {
      const src = readFileSync(new URL(`../src/components/ui/${f}`, import.meta.url), 'utf8');
      for (const h of ['onPointerDownOutside', 'onInteractOutside', 'onFocusOutside']) {
        assert.ok(src.includes(`${h}={keepOpenForExternalOverlay(${h})}`), `${f} ${h}`);
      }
    }
  });
});
