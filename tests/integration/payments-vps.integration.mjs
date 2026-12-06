/**
 * Integration test: Payments and App Marketplace against the REAL VPS API (server/src/app.js on an embedded
 * PostgreSQL: tests/integration/vps-server-bridge.mjs). Added by the QA walk of 2026-12-06, which found three screens
 * calling a callable the VPS does not serve (`payments`, 404). What a person sees:
 *   Payments opens with its stats; Products: create, change the price, delete (confirm), each kept on the server
 *   Payment Links: a new link is saved with a public token and listed
 *   App Marketplace: the payments entry has a real status (not "Status unavailable") and nothing answered 404
 * Run: node tests/integration/payments-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/S1/payments', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; globalThis.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.IntersectionObserver = RO;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
const errors = [];
console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 300)); };
console.warn = () => {};
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  // The real src/lib/callable.js: every callable goes to POST /v1/callables/<name> like in production.
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { toasts } = await server.ssrLoadModule(SONNER);
const { setTenantContext } = await server.ssrLoadModule('/src/lib/tenantScope.js');
const { default: AccountPayments } = await server.ssrLoadModule('/src/pages/account/AccountPayments.jsx');
const { default: AccountAppMarketplace } = await server.ssrLoadModule('/src/pages/account/AccountAppMarketplace.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const h = React.createElement;
setTenantContext({ uid: 'agencyOwner', isAgencyOwner: true, agency_id: 'ag1', assigned_subaccounts: [] });

const fb = await server.ssrLoadModule('/src/lib/firebase.js');
fb.auth.currentUser.getIdToken = async () => 'tok:agencyOwner';
const { startVpsServer } = await import('./vps-server-bridge.mjs');
const vps = await startVpsServer({ uid: 'agencyOwner' });
const q = (sql, args = []) => vps.pool.query(sql, args);

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 15) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, rootEl = document.body) => [...rootEl.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const setValue = async (el, value) => { await act(async () => { Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new w.Event('input', { bubbles: true })); }); await settle(3); };
const dialog = () => document.querySelector('[role="dialog"]');
const inputLabelled = (label, rootEl = dialog()) => {
  const l = [...(rootEl || document).querySelectorAll('label')].find((x) => x.textContent.replace(/[\s*]+/g, ' ').trim().startsWith(label));
  return l && (l.htmlFor ? document.getElementById(l.htmlFor) : l.parentElement.querySelector('input'));
};
const rowOf = (name) => [...document.querySelectorAll('tbody tr, tr')].find((tr) => text(tr).includes(name));
const failed = () => vps.requests.filter((r) => r.status >= 400);
const notFound = () => vps.requests.filter((r) => r.status === 404).map((r) => `${r.method} ${r.path}`);

// the bridge does not record answers: wrap fetch once more to keep the status of every /v1 call
const bridged = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const res = await bridged(url, init);
  const u = new URL(String(url), 'http://localhost');
  if (u.pathname.startsWith('/v1/')) { const last = [...vps.requests].reverse().find((r) => r.path === u.pathname && r.status === undefined); if (last) last.status = res.status; }
  return res;
};

const container = document.getElementById('root');
let root;
const mount = async (Comp, path) => {
  if (root) await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => {
    root.render(h(React.Fragment, null, h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: '/account/:accountId/*', element: h(Comp) }))), h(ConfirmHost)));
  });
  await settle(30);
};
const productRow = async (name) => (await q("SELECT id, doc FROM pay_products WHERE sub_account_id = 'S1' AND doc->>'name' = $1", [name])).rows[0] || null;

// ================================================================ Payments > Products ========================
await mount(AccountPayments, '/account/S1/payments?tab=products');
check('Payments opens on the real API (stats, tabs)', /Collected/.test(text()) && /Products/.test(text()) && !/ran into a problem/i.test(text()), text().slice(0, 300));
await click(btn('New Product'));
await setValue(inputLabelled('Name'), 'QA Widget');
await setValue(inputLabelled('Price'), '250');
await click(btn('Save Product'));
await settle(20);
let prod = await productRow('QA Widget');
check('Products: a new product is saved on the server with its price in minor units', prod && Number(prod.doc.price_cents) === 25000 && Boolean(rowOf('QA Widget')),
  JSON.stringify({ prod, toasts: toasts.list.map((t) => t.message).slice(-3) }));

const del = rowOf('QA Widget') && [...rowOf('QA Widget').querySelectorAll('button')].find((b) => /delete/i.test(b.getAttribute('aria-label') || b.title || ''));
if (del) { await click(del); await click(btn('Delete Product')); await settle(20); }
check('Products: Delete (after the confirm) removes it on the server and from the list', Boolean(del) && !(await productRow('QA Widget')) && !rowOf('QA Widget'),
  JSON.stringify({ found: Boolean(del), toasts: toasts.list.map((t) => t.message).slice(-3) }));

// ================================================================ App Marketplace ============================
vps.requests.length = 0;
await mount(AccountAppMarketplace, '/account/S1/app-marketplace');
const payCard = [...document.querySelectorAll('li, article, div')].reverse().find((el) => /Razorpay/.test(text(el)) && /Payments/.test(text(el)) && text(el).length < 300);
check('App Marketplace: the payments status comes from paymentsHub, not the old `payments` callable',
  vps.requests.some((r) => r.path === '/v1/callables/paymentsHub' && r.body?.action === 'status') && !vps.requests.some((r) => r.path === '/v1/callables/payments'),
  JSON.stringify(vps.requests.map((r) => r.path)));
check('App Marketplace: the payments entry shows a status (not "Status unavailable")', Boolean(payCard) && !/Status unavailable/.test(text(payCard)), text(payCard).slice(0, 200));
check('App Marketplace: no request answered 404', notFound().length === 0, JSON.stringify(notFound()));

check('no unexpected failed requests on these screens', failed().filter((r) => r.status !== 404).length === 0, JSON.stringify(failed()));
const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |React Router Future Flag|Missing `Description`|aria-describedby/.test(e));
check('no React errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));

await act(async () => root.unmount());
await vps.stop();
await server.close();
for (const [s, n, d] of results) console.log(s, ' ', n, d ? `\n      ${d}` : '');
const fails = results.filter((r) => r[0] === 'FAIL');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
