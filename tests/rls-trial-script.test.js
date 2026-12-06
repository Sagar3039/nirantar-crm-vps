/**
 * deploy/vps/rls-trial.sh (security agent, 2026-12-06): the staging-only RLS trial. Its --dry-run prints every command
 * and runs none. This test runs the dry run against a copy of the staging compose file and checks that every command
 * goes to the nirantar-staging project (never the production one), that RLS is enabled by the owner role
 * (staging-migrate) and switched off again, and that the checks run in the staging-api container (runtime role).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'deploy/vps/rls-trial.sh');
const src = readFileSync(script, 'utf8');
const python = ['python3', 'python'].find((p) => spawnSync(p, ['-c', 'print(1)']).status === 0);
const bash = spawnSync('bash', ['-c', 'echo ok']).status === 0;

function dryRun(args = []) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rls-trial-'));
  try {
    mkdirSync(path.join(dir, 'staging'));
    copyFileSync(path.join(root, 'deploy/vps/staging/docker-compose.yml'), path.join(dir, 'staging/docker-compose.yml'));
    const r = spawnSync('bash', [script, '--dry-run', ...args], { encoding: 'utf8', env: { ...process.env, DEPLOY: dir, PYTHON: python } });
    return { code: r.status, out: `${r.stdout}${r.stderr}`, dir };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the dry run changes nothing and walks the whole trial on staging only', { skip: !bash || !python }, () => {
  const { code, out } = dryRun();
  assert.equal(code, 0, out);
  const cmds = out.split('\n').filter((l) => l.includes('would run:'));
  assert.ok(cmds.length >= 8, out);
  for (const c of cmds) {
    assert.match(c, /\/staging && docker compose /, `not in the staging project: ${c}`);
    assert.doesNotMatch(c, /-p nirantar(\s|$)|--project-name/, `production project: ${c}`);
  }
  const idx = (re) => cmds.findIndex((c) => re.test(c));
  const enable = idx(/staging-migrate node src\/db\/rls\.js enable/);
  const disable = idx(/staging-migrate node src\/db\/rls\.js disable/);
  const iso = idx(/exec -T staging-api node src\/db\/rlsTrial\.js isolation SUB_A SUB_B/);
  assert.ok(enable > 0 && iso > enable && disable > iso, `enable -> checks -> disable:\n${cmds.join('\n')}`);
  assert.ok(idx(/rlsTrial\.js isolation SUB_B SUB_A/) > enable, 'isolation is checked both ways');
  assert.ok(idx(/rlsTrial\.js timing SUB_A/) >= 0);
  assert.ok(!cmds.some((c) => /staging-migrate/.test(c) && /rlsTrial/.test(c)), 'the checks never run as the owner role');
  assert.match(out, /RESULT: all checks passed/);
});

test('--keep-on leaves RLS on only after every check passed', { skip: !bash || !python }, () => {
  const { code, out } = dryRun(['--keep-on']);
  assert.equal(code, 0, out);
  assert.match(out, /--keep-on: RLS stays ON/);
  assert.ok(!out.split(/\r?\n/).some((l) => l.includes('would run:') && /rls\.js disable/.test(l)), 'RLS is not switched off');
});

test('the script refuses production and switches RLS off on every exit', () => {
  assert.match(src, /EXPECT_DB=nirantar_staging/);
  assert.match(src, /die "staging-migrate connects to '\$OWNER_DB', not \$EXPECT_DB/);
  assert.match(src, /bypassrls <<<"\$WHO"\)" = false \] \|\| die/);
  assert.match(src, /trap cleanup EXIT/);
  assert.match(src, /grep -q '\^name: nirantar-staging\$'/);
  assert.doesNotMatch(src, /docker compose -p nirantar\b(?!-staging)/);
  assert.doesNotMatch(src, /cat \/etc\/nirantar|\$\(cat "\$STAGING_ENV"/, 'no env file is printed');
});
