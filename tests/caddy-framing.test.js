/**
 * Clickjacking guard (security agent, 2026-12-06): deploy/vps/caddy/Caddyfile sends X-Frame-Options SAMEORIGIN and
 * CSP frame-ancestors 'self' only on the paths of its @staff matcher. /login and /signup were missing, so any site
 * could frame the sign-in page. This test fails if a sign-in or staff path drops out of @staff, or if a visitor page
 * customers embed (forms, booking, pay) is added to it by mistake.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const caddy = readFileSync(path.join(root, 'deploy/vps/caddy/Caddyfile'), 'utf8');

const staffLine = caddy.split('\n').find((l) => /^\s*@staff path /.test(l));
const patterns = (staffLine || '').trim().split(/\s+/).slice(2);

/** Caddy path matcher: exact, or "*" as a wildcard (prefix / suffix). */
const matches = (p) => patterns.some((pat) => new RegExp(`^${pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(p));

test('the Caddyfile has an @staff path matcher with a frame guard', () => {
  assert.ok(staffLine, '@staff path matcher not found');
  const start = caddy.indexOf('header @staff {');
  const block = caddy.slice(start, caddy.indexOf('@framed', start));
  assert.match(block, /X-Frame-Options "SAMEORIGIN"/);
  assert.match(block, /frame-ancestors 'self'/);
});

test('sign-in and staff pages may not be framed by other sites', () => {
  for (const p of ['/login', '/login/', '/signup', '/no-access', '/ideas', '/suggestions/abc', '/support', '/support/req1',
    '/social-connect/tok', '/dashboard', '/settings/profile', '/sub-accounts/S1/contacts', '/platform/support-desk', '/invite/x', '/join/x']) {
    assert.ok(matches(p), `${p} is not covered by @staff (no X-Frame-Options / frame-ancestors)`);
  }
});

test('the home page is the prerendered index.html, not the empty app shell', () => {
  const route = caddy.slice(caddy.indexOf('# The Vite app'), caddy.indexOf('handle_errors 404'));
  const home = route.search(/^\s*rewrite \/ \/index\.html\s*$/m);
  assert.ok(home > 0, '"/" must be rewritten to /index.html (Google and link previews read it)');
  assert.ok(home < route.indexOf('rewrite @spa /app.html'), 'the home page must be picked before the app shell');
});

test('visitor pages that customers embed stay frameable', () => {
  for (const p of ['/f/form1', '/book/cal', '/booking/x', '/pay/inv1', '/appointment/a1', '/sign/doc1', '/widget/chat.js', '/s/site']) {
    assert.ok(!matches(p), `${p} is embeddable and must not be in @staff`);
  }
});

test('staff pages enforce a script policy with no inline script (security round 2)', () => {
  const block = caddy.slice(caddy.indexOf('header @staff {'), caddy.indexOf('@framed', caddy.indexOf('header @staff {')));
  assert.doesNotMatch(block, /Content-Security-Policy-Report-Only/, 'the staff CSP must be enforced, not report-only');
  const csp = /Content-Security-Policy "([^"]+)"/.exec(block)?.[1] || '';
  const directive = (name) => (csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) || '').split(/\s+/).slice(1);
  assert.ok(directive('script-src').includes("'self'"));
  for (const bad of ["'unsafe-inline'", "'unsafe-eval'", '*', 'https:', 'data:']) assert.ok(!directive('script-src').includes(bad), `script-src allows ${bad}`);
  assert.ok(directive('connect-src').includes('https://crm.inasuitcase.com'), 'the brand host must be reachable from the server host');
  for (const d of ["frame-ancestors 'self'", "object-src 'none'", "base-uri 'self'"]) assert.ok(csp.includes(d), `missing ${d}`);
  assert.match(csp, /report-uri \/api\/v1\/public\/csp-report/);
});
