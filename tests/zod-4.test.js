/**
 * zod 4 (security agent, 2026-12-06). zod 3 is in maintenance only; the coding standard (.claude/rules/coding-standards.md)
 * names zod for input schemas, so new input validation gets zod 4. This test fails if the lockfile goes back to zod 3,
 * and pins the zod 4 behaviour such schemas rely on: unknown keys stripped (or refused with strictObject), emails and
 * lengths checked, coercion explicit, error paths and messages available for 400 answers.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the lockfile has zod 4', () => {
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages;
  assert.ok(Number(lock['node_modules/zod'].version.split('.')[0]) >= 4, lock['node_modules/zod'].version);
});

test('zod 4 input schemas: strip / refuse unknown keys, emails, lengths, explicit coercion, error paths', () => {
  const Lead = z.object({ name: z.string().trim().min(1).max(100), email: z.email(), age: z.coerce.number().int().min(0).optional() });
  const ok = Lead.parse({ name: '  Asha ', email: 'asha@example.test', age: '31', isAdmin: true });
  assert.deepEqual(ok, { name: 'Asha', email: 'asha@example.test', age: 31 }, 'unknown keys (isAdmin) are dropped');

  const strict = z.strictObject({ name: z.string() });
  assert.equal(strict.safeParse({ name: 'x', role: 'owner' }).success, false, 'strictObject refuses unknown keys');

  const bad = Lead.safeParse({ name: '', email: 'not-an-email', age: 'x' });
  assert.equal(bad.success, false);
  const paths = bad.error.issues.map((i) => i.path.join('.')).sort();
  assert.deepEqual(paths, ['age', 'email', 'name']);
  assert.equal(typeof z.prettifyError(bad.error), 'string');
  assert.equal(Lead.safeParse({ name: 'x'.repeat(101), email: 'a@b.co' }).success, false, 'max length');
  assert.equal(z.string().safeParse(123).success, false, 'no silent coercion without z.coerce');
});
