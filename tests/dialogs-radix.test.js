/**
 * Dialogs and drawers moved from hand-built markup + useDialogKeys to the Radix <Dialog>/<Sheet> in components/ui
 * (focus trap, Escape, outside click, aria wiring and the overlay come from Radix). This keeps them there.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

const DIALOG = /from "@\/components\/ui\/dialog"/;
const SHEET = /from "@\/components\/ui\/sheet"/;

// Whole files that no longer use the stop-gap hook.
const CONVERTED = [
  ['src/components/contacts/ContactAuditLogDialog.jsx', DIALOG],
  ['src/components/settings/ImportDataSection.jsx', DIALOG],
  ['src/components/marketing/AdManagerView.jsx', DIALOG],
  ['src/components/marketing/AffiliateManagerView.jsx', DIALOG],
  ['src/pages/account/Conversations.jsx', DIALOG],
  ['src/pages/account/AccountCalendars.jsx', DIALOG],
  ['src/components/contacts/AddSmartListPanel.jsx', SHEET],
];

describe('Radix dialogs', () => {
  for (const [file, uiImport] of CONVERTED) {
    it(`${file} uses the Radix primitive, not useDialogKeys`, () => {
      const src = read(file);
      assert.match(src, uiImport, `${file} should import from components/ui`);
      assert.doesNotMatch(src, /useDialogKeys\(/, `${file} went back to useDialogKeys`);
    });
  }

  it('AccountContacts ContactsDialog (bulk-action modals) is a Radix Dialog', () => {
    const src = read('src/pages/account/AccountContacts.jsx');
    assert.match(src, DIALOG);
    const at = src.indexOf('function ContactsDialog(');
    assert.ok(at > 0, 'ContactsDialog not found');
    const body = src.slice(at, src.indexOf('\n}\n', at));
    assert.match(body, /<DialogContent/);
    assert.match(body, /<DialogTitle/);
    assert.doesNotMatch(body, /useDialogKeys\(/);
  });
});
