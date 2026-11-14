/** Every icon name used by the automation catalogs must be in the explicit icon map (see stepIcons.js for why). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { STEP_ICONS } from '../src/components/automation/stepIcons.js';

const catalog = fs.readFileSync(new URL('../src/components/automation/workflowModel.js', import.meta.url), 'utf8');
const used = [...new Set([...catalog.matchAll(/\bicon:\s*["']([A-Z][A-Za-z0-9]*)["']/g)].map((m) => m[1]))];

describe('automation step icons', () => {
  it('finds the icon names in the catalogs (guards against the regex silently matching nothing)', () => {
    assert.ok(used.length >= 25, `only found ${used.length} icon names`);
  });
  it('every icon name used in workflowModel.js is in STEP_ICONS', () => {
    const missing = used.filter((n) => !STEP_ICONS[n]);
    assert.deepEqual(missing, [], `add these to src/components/automation/stepIcons.js: ${missing.join(', ')}`);
  });
});
