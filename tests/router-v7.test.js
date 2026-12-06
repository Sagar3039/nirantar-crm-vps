/**
 * React Router 7 (security agent, 2026-12-06). The app moved from react-router-dom 6 (no longer maintained) to 7.18,
 * the newest line that still supports React 18 (8 needs React 19). This test fails if the lockfile goes back to
 * router 6 / @remix-run/router, and it checks with the real router that every path safeNextPath lets through after
 * sign-in stays an in-app location, while the values it refuses are ones the router would send to another site.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Routes, Route, useLocation, resolvePath } from 'react-router-dom';
import { safeNextPath } from '../src/lib/safeNextPath.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const major = (v) => Number(String(v).split('.')[0]);

test('the lockfile has react-router 7, not router 6', () => {
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages;
  assert.ok(major(lock['node_modules/react-router-dom'].version) >= 7, lock['node_modules/react-router-dom'].version);
  assert.ok(major(lock['node_modules/react-router'].version) >= 7, lock['node_modules/react-router'].version);
  assert.ok(!Object.keys(lock).some((k) => k.endsWith('node_modules/@remix-run/router')), 'router 6 internals are back');
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.match(pkg.dependencies['react-router-dom'], /^\^?7\./);
});

/** What the router shows as the current location after starting at `entry`. */
function locationAt(entry) {
  const Show = () => { const l = useLocation(); return h('i', null, `${l.pathname}${l.search}${l.hash}`); };
  const html = renderToString(h(MemoryRouter, { initialEntries: [entry] }, h(Routes, null, h(Route, { path: '*', element: h(Show) }))));
  return html.replace(/<\/?i>/g, '').replace(/&amp;/g, '&');
}

test('paths accepted after sign-in stay in the app with router 7', () => {
  for (const next of ['/dashboard', '/join/abc123', '/account/S1/contacts?tab=all&q=a', '/invite/x#top']) {
    const safe = safeNextPath(next);
    assert.equal(safe, next);
    const at = locationAt(safe);
    assert.ok(at.startsWith('/') && !at.startsWith('//'), `${next} -> ${at}`);
    assert.equal(resolvePath(safe).pathname, next.split(/[?#]/)[0]);
  }
});

test('values refused after sign-in are the ones that leave the app', () => {
  for (const bad of ['//evil.example', '/\\evil.example', '/\t/evil.example', 'https://evil.example']) {
    assert.equal(safeNextPath(bad), '', JSON.stringify(bad));
    assert.notEqual(new URL(bad, 'https://app.example/login').origin, 'https://app.example', `${JSON.stringify(bad)} would stay in the app`);
  }
});

test('page tests and prerender can load the router server-side through vite.config.js', async () => {
  const { createServer } = await import('vite');
  const server = await createServer({
    root, logLevel: 'error', appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const mod = await server.ssrLoadModule('/tests/fixtures/router-named-imports.js');
    for (const [name, value] of Object.entries(mod.exportsSeen)) assert.ok(value, `${name} missing from react-router-dom`);
    // Page tests also load the package itself (ssrLoadModule('react-router-dom')), which Vite runs inline.
    assert.equal(typeof (await server.ssrLoadModule('react-router-dom')).MemoryRouter, 'function');
  } finally {
    await server.close();
  }
});
