/**
 * Dependency floors (security agent, 2026-12-06): `npm audit` found critical / high advisories in these packages of the
 * web app lockfile. They were moved to fixed versions; this test fails if a lockfile change brings a vulnerable
 * version back. Raise a floor when a new advisory lands; never lower one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** package -> lowest safe version (advisory in the comment). */
const FLOORS = {
  'websocket-driver': '0.8.3', // GHSA-c4gv-fww2-jp3r (critical, DoS)
  'cross-spawn': '7.1.1', // GHSA-ghv9-86vm-4v8m (critical, command injection on Windows)
  dompurify: '3.5.0', // GHSA-hrxw-jjj6-2g2j (high, sanitizer bypass)
  '@grpc/grpc-js': '1.13.6', // GHSA-m9gg-hp2v-232j (high)
  vite: '6.4.4', // launch-editor command execution (high, dev server)
  'brace-expansion': '1.1.21', // GHSA-q2hr-2g5m-vwhr (high, ReDoS)
  browserslist: '4.28.7', // GHSA-c83g-rgw3-j3cx (high)
};

const parse = (v) => String(v).split('-')[0].split('.').map((n) => Number(n) || 0);
export function atLeast(version, floor) {
  const a = parse(version);
  const b = parse(floor);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

test('atLeast compares semver numerically', () => {
  assert.equal(atLeast('0.8.3', '0.8.3'), true);
  assert.equal(atLeast('0.7.5', '0.8.3'), false);
  assert.equal(atLeast('1.14.7', '1.13.6'), true);
  assert.equal(atLeast('3.4.18', '3.5.0'), false);
  assert.equal(atLeast('10.0.0', '9.9.9'), true);
});

test('web app lockfile has no copy of a package below its security floor', () => {
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const low = [];
  for (const [key, meta] of Object.entries(lock.packages || {})) {
    const name = key.split('node_modules/').pop();
    const floor = FLOORS[name];
    if (floor && meta?.version && !atLeast(meta.version, floor)) low.push(`${key}@${meta.version} < ${floor}`);
  }
  assert.deepEqual(low, [], `vulnerable versions back in package-lock.json:\n${low.join('\n')}`);
});
