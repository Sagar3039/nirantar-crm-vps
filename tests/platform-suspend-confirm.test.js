/**
 * New-client journey (2026-11-26), Platform > Agencies: suspending an agency locks everyone in it (and in all its
 * sub-accounts) out at once, and it used to happen on a single click of a small icon. It is now confirmed first;
 * reactivating stays one click.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'src/pages/PlatformAgencies.jsx'), 'utf8').replace(/\r\n/g, '\n');
const toggle = src.slice(src.indexOf('const toggleStatus = async'), src.indexOf('const handleDelete') > 0 ? src.indexOf('const handleDelete') : src.indexOf('Delete "${agency.name}"?'));

describe('Platform > Agencies: suspend', () => {
  it('asks before suspending, and does nothing when the confirmation is cancelled', () => {
    const ask = toggle.indexOf('confirmAction(');
    const call = toggle.indexOf('httpsCallable(functions, "updateAgency")');
    assert.ok(ask > -1 && call > -1 && ask < call, 'the confirmation comes before the server call');
    assert.match(toggle, /if \(nextStatus === "suspended"\) \{/);
    assert.match(toggle, /if \(!ok\) return;/);
    assert.match(toggle, /confirmText: "Suspend Agency"/);
    assert.match(toggle, /tone: "danger"/);
  });

  it('says what happens: who is locked out, and that nothing is deleted', () => {
    assert.match(toggle, /is locked out until you reactivate it\. Nothing is deleted\./);
    assert.match(toggle, /subAccountCounts\[agency\.id\]/);
  });
});
