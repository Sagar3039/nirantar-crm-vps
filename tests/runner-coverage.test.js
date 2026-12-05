/**
 * A test file nobody runs guards nothing. `npm test` runs an explicit list (tests/run-tests.js) and `npm run test:pages`
 * an explicit chain (package.json), so a new suite that is not added there silently never runs (this is how
 * contact-location-additional.test.js, the guard of the 2026-12-05 contact country / Additional Emails fix, went unrun).
 *
 * Every tests/*.test.js must be in tests/run-tests.js or in RETIRED below (with the reason), and every
 * tests/integration/*.integration.mjs must be in the test:pages script.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

/** Old snapshot suites that assert a design / file layout replaced since (they fail on purpose-made changes). */
const RETIRED = {
  'adversarial-challenger2.test.js': 'asserts the pre-redesign template views are "unchanged"',
  'empirical-m1-challenger1.test.js': 'asserts the old dark-slate theme classes and old switcher markup',
  'empirical-m1-challenger2.test.js': 'asserts the old GoHighLevel dark sidebar tokens',
  'empirical-m2-challenger2.test.js': 'asserts the old 3-column contact page markup',
  'empirical-m3-challenger1.test.js': 'asserts old avatar colour / stage constants since renamed',
};

describe('every test file runs', () => {
  it('tests/*.test.js are all in tests/run-tests.js (or retired with a reason)', () => {
    const runner = fs.readFileSync(path.join(here, 'run-tests.js'), 'utf8');
    const missing = fs.readdirSync(here)
      .filter((f) => f.endsWith('.test.js'))
      .filter((f) => !RETIRED[f] && !runner.includes(`'${f}'`));
    assert.deepEqual(missing, [], 'add these to tests/run-tests.js (or to RETIRED here with the reason)');
  });

  it('retired files still exist (drop the entry when the file goes)', () => {
    for (const f of Object.keys(RETIRED)) assert.ok(fs.existsSync(path.join(here, f)), f);
  });

  it('tests/integration/*.integration.mjs are all in npm run test:pages', () => {
    const pages = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts['test:pages'];
    const missing = fs.readdirSync(path.join(here, 'integration'))
      .filter((f) => f.endsWith('.integration.mjs'))
      .filter((f) => !pages.includes(`tests/integration/${f}`));
    assert.deepEqual(missing, []);
  });
});
