/**
 * Integration test: the sub-account switcher keeps the section (owner request 10), mounted for real in jsdom
 * against the Firebase fake, inside a router whose location the test reads back.
 *   Contacts in A -> Contacts in B; a contact page of A -> B's contact list; a workflow of A -> B's Automation;
 *   Settings > Phone in A -> Settings > Phone in B; a module B has switched off (Features and Limits) -> B's
 *   dashboard; a staff member without the Payments permission in B -> B's dashboard; from the agency view -> B's
 *   dashboard (as before); the "Open dashboard" button still opens the dashboard.
 * Run: node tests/integration/sub-account-switch.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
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
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0); w.requestAnimationFrame = globalThis.requestAnimationFrame;
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
console.warn = () => {};
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });
globalThis.fetch = async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const AUTH = here('./auth-context-mock.jsx');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
    { find: /^sonner$/, replacement: SONNER },
    // tenancy is VPS-only: the switcher's GET /v1/me answers from the same in-memory store (tenancy-vps-mock.js)
    ...(await import('./vps-test-aliases.mjs')).vpsAliases(),
    { find: /^@\/lib\/AuthContext$/, replacement: AUTH },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
const authMock = await server.ssrLoadModule(AUTH);
const { MemoryRouter, Routes, Route, useLocation } = await server.ssrLoadModule('react-router-dom');
const { default: SubAccountSwitcher } = await server.ssrLoadModule('/src/components/SubAccountSwitcher.jsx');
const h = React.createElement;

// Agency ag1: A and B open everything; C has Contacts switched off in Features and Limits.
mock.store.set('SubAccount/A', { name: 'Alpha Clinic', agency_id: 'ag1', city: 'Pune' });
mock.store.set('SubAccount/B', { name: 'Beta Dental', agency_id: 'ag1', city: 'Mumbai' });
mock.store.set('SubAccount/C', { name: 'Gamma Gym', agency_id: 'ag1', city: 'Delhi', enabled_features: ['conversations', 'payments', 'automation'] });

const results = [];
const check = (name, okv, detail = '') => results.push([okv ? 'PASS' : 'FAIL', name, okv ? '' : String(detail).slice(0, 500)]);
const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await wait(10); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ').trim();

let current = '';
function Where() {
  const l = useLocation();
  current = `${l.pathname}${l.search}`;
  return h('output', { 'data-testid': 'where' }, current);
}
const root = createRoot(document.getElementById('root'));
let key = 0;
async function mountAt(path) {
  key += 1;
  await act(async () => {
    root.render(h(MemoryRouter, { key, initialEntries: [path] },
      h(Routes, null,
        h(Route, { path: '/account/:accountId/*', element: h('div', null, h(SubAccountSwitcher, { collapsed: false }), h(Where)) }),
        h(Route, { path: '*', element: h('div', null, h(SubAccountSwitcher, { collapsed: false }), h(Where)) }),
      )));
  });
  await settle();
}
const buttons = () => Array.from(document.querySelectorAll('button'));
async function click(el, what) {
  if (!el) { results.push(['FAIL', `missing control: ${what}`, text().slice(0, 300)]); return false; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true })); el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
  await settle(4);
  return true;
}
/** Opens the switcher and picks the sub-account `name`; -> the path the router is on afterwards. */
async function switchTo(from, name) {
  await mountAt(from);
  const trigger = buttons().find((b) => b.getAttribute('aria-haspopup') || /Alpha Clinic|Beta Dental|Gamma Gym|client accounts|assigned accounts/.test(b.textContent || ''));
  await click(trigger, 'switcher');
  const row = buttons().find((b) => (b.textContent || '').includes(name) && !b.getAttribute('aria-label')?.startsWith('Open ') && b !== trigger);
  if (!(await click(row, `row ${name}`))) return null;
  return current;
}

const cases = [
  ['Contacts in A -> Contacts in B', '/account/A/contacts', 'Beta Dental', '/account/B/contacts'],
  ['Conversations in A -> Conversations in B', '/account/A/conversations', 'Beta Dental', '/account/B/conversations'],
  ['a contact of A -> B\'s contact list', '/account/A/contacts/c_123', 'Beta Dental', '/account/B/contacts'],
  ['a workflow of A -> B\'s Automation list', '/account/A/automation/wf_9', 'Beta Dental', '/account/B/automation'],
  ['Settings > Phone in A -> Settings > Phone in B', '/account/A/settings-account?tab=phone', 'Beta Dental', '/account/B/settings-account?tab=phone'],
  ['a record id in the query is dropped', '/account/A/conversations?contact=c_1', 'Beta Dental', '/account/B/conversations'],
  ['Contacts switched off in C -> C\'s dashboard', '/account/A/contacts', 'Gamma Gym', '/account/C/dashboard'],
  ['Payments open in C -> Payments in C', '/account/A/payments', 'Gamma Gym', '/account/C/payments'],
  ['from the agency view -> B\'s dashboard, as before', '/contacts', 'Beta Dental', '/account/B/dashboard'],
];
for (const [name, from, to, want] of cases) {
  const got = await switchTo(from, to);
  check(name, got === want, `from ${from}: got ${got}`);
}

// "Open dashboard" (the home icon next to each account) still opens the dashboard.
await mountAt('/account/A/contacts');
await click(buttons().find((b) => b.getAttribute('aria-haspopup') || /Alpha Clinic/.test(b.textContent || '')), 'switcher');
await click(buttons().find((b) => b.getAttribute('aria-label') === 'Open Beta Dental dashboard'), 'open dashboard');
check('the home icon opens the dashboard', current === '/account/B/dashboard', current);

// A sub-account page whose sub-account is not in the switcher's list (a platform admin looking at another agency's
// sub-account): the top bar shows its name (SubAccountLayout passes the loaded sub-account), never "Agency View".
key += 1;
await act(async () => {
  root.render(h(MemoryRouter, { key, initialEntries: ['/account/Z/conversations'] },
    h(Routes, null, h(Route, { path: '/account/:accountId/*', element: h(SubAccountSwitcher, { collapsed: false, openAccount: { id: 'Z', name: 'Zeta Outside', city: 'Goa' } }) }))));
});
await settle();
check('a sub-account outside the list: its name, not Agency View', /Zeta Outside/.test(text()) && !/Agency View/.test(text()), text().slice(0, 200));

// A staff member of A and B without the Payments permission in B: B's dashboard instead of a wall.
const auth = authMock.useAuth();
Object.assign(auth.user, {
  role: 'staff', isAgencyOwner: false, agency_access: false, hasAgencyAccess: false, assigned_subaccounts: ['A', 'B'],
  subaccount_access: { A: { role: 'staff', permissions: { payments: true } }, B: { role: 'staff', permissions: { payments: false } } },
});
check('staff: Payments in A -> B\'s dashboard (no Payments permission in B)', (await switchTo('/account/A/payments', 'Beta Dental')) === '/account/B/dashboard', current);
check('staff: Contacts in A -> Contacts in B', (await switchTo('/account/A/contacts', 'Beta Dental')) === '/account/B/contacts', current);
check('staff: an admin-only Settings tab is dropped', (await switchTo('/account/A/settings-account?tab=billing', 'Beta Dental')) === '/account/B/settings-account', current);

await act(async () => root.unmount());
const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |useLayoutEffect|React Router Future Flag/.test(e));
check('no unexpected errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(s, '-', n, d ? `\n      ${d}` : '');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
