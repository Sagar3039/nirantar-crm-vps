/**
 * HSTS (security agent, 2026-12-06): the brand block of deploy/vps/caddy/Caddyfile (inasuitcase.com and its
 * subdomains) sends includeSubDomains, after a DNS check found no *.inasuitcase.com name served over plain HTTP only.
 * Customers' own domains (the on-demand https:// block) must never get includeSubDomains (it would force HTTPS on
 * their other subdomains), and nothing sends "preload", which is hard to undo.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const caddy = readFileSync(path.join(root, 'deploy/vps/caddy/Caddyfile'), 'utf8');

/** The Strict-Transport-Security value of the site block that starts with `opener`. */
function hsts(opener) {
  const at = caddy.indexOf(`\n${opener} {`);
  assert.ok(at >= 0, `${opener} block not found`);
  const block = caddy.slice(at, at + 1500);
  const m = block.match(/Strict-Transport-Security "([^"]+)"/);
  assert.ok(m, `${opener} sends no HSTS`);
  return m[1];
}

test('brand domains send HSTS for a year with includeSubDomains', () => {
  const v = hsts('{$BRAND_SITE_ADDRESSES}');
  assert.match(v, /max-age=31536000/);
  assert.match(v, /includeSubDomains/);
});

test('customer domains and the technical host never force HTTPS on other subdomains', () => {
  assert.doesNotMatch(hsts('https://'), /includeSubDomains/i);
  assert.doesNotMatch(hsts('{$SITE_ADDRESS}'), /includeSubDomains/i);
});

test('no block asks for HSTS preload', () => {
  for (const m of caddy.matchAll(/Strict-Transport-Security "([^"]+)"/g)) assert.doesNotMatch(m[1], /preload/i);
});
