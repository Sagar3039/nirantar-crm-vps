/**
 * Syntax the production build passes through unchanged but older browsers still in use reject at parse time,
 * which blanks every page that loads the module. Regex lookbehind ((?<= / (?<!) is the one that bit us: Safari
 * before 16.4 (iPhones stuck on iOS 15) throws a SyntaxError for it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(jsx?|mjs|tsx?)$/.test(entry.name) ? [full] : [];
  });
}

test('no regex lookbehind in the app code (Safari < 16.4 cannot parse it)', () => {
  const offenders = [];
  for (const file of sourceFiles(root)) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/\(\?<[=!]/.test(line)) offenders.push(`${path.relative(root, file)}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], `rewrite these without lookbehind:\n${offenders.join('\n')}`);
});
