/**
 * Integration test: a crash must show the "ran into a problem" panel, never a blank screen.
 * Covers the page-level boundary (inside layouts, resets on route change) and the full-screen root boundary.
 * Run: node tests/integration/error-boundaries.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { createServer } = await import('vite');
const server = await createServer({ root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] } });
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: Boundary } = await server.ssrLoadModule('/src/components/PageErrorBoundary.jsx');
const { isChunkLoadError } = await server.ssrLoadModule('/src/lib/lazyWithRetry.js');

const origError = console.error; console.error = () => {};
const Bomb = ({ msg = 'boom' }) => { throw new Error(msg); };
const results = [];
const check = (name, ok) => results.push([ok ? 'PASS' : 'FAIL', name]);
const mount = async (el) => { document.body.innerHTML = '<div id="root"></div>'; const root = createRoot(document.getElementById('root')); await act(async () => { root.render(el); }); return root; };
const text = () => document.getElementById('root').textContent;

let root = await mount(React.createElement(Boundary, { resetKey: '/a' }, React.createElement(Bomb)));
check('page boundary shows the panel instead of a blank screen', !!document.querySelector('[role="alert"]') && text().includes('This page ran into a problem'));
check('page boundary offers Try again + Reload', text().includes('Try again') && text().includes('Reload'));
await act(async () => { root.unmount(); });

root = await mount(React.createElement(Boundary, { fullScreen: true }, React.createElement(Bomb)));
check('full-screen boundary shows a reload panel covering the screen', !!document.querySelector('[role="alert"].fixed.inset-0') && text().includes('Reload') && !text().includes('Try again'));
await act(async () => { root.unmount(); });

root = await mount(React.createElement(Boundary, { resetKey: '/a' }, React.createElement(Bomb, { msg: 'Failed to fetch dynamically imported module: /assets/x.js' })));
check('a failed page download explains itself', text().includes('could not be downloaded'));
await act(async () => { root.unmount(); });

check('isChunkLoadError recognises browser wording', ['Failed to fetch dynamically imported module: x', 'Importing a module script failed.', 'Loading chunk 5 failed.'].every((m) => isChunkLoadError(new Error(m))) && !isChunkLoadError(new Error('x is undefined')));

// resets when the route changes
const Maybe = ({ bad }) => (bad ? React.createElement(Bomb) : React.createElement('p', null, 'healthy page'));
root = await mount(React.createElement(Boundary, { resetKey: '/a' }, React.createElement(Maybe, { bad: true })));
await act(async () => { root.render(React.createElement(Boundary, { resetKey: '/b' }, React.createElement(Maybe, { bad: false }))); });
check('boundary recovers when the route changes', text().includes('healthy page'));
await act(async () => { root.unmount(); });

console.error = origError;
for (const [s, n] of results) console.log(s, '-', n);
const fails = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - fails}/${results.length} passed`);
await server.close(); process.exit(fails ? 1 : 0);
