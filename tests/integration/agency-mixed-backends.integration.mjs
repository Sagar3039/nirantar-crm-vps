/**
 * Integration test: the agency-wide pages when the agency's sub-accounts are split between Firestore and the VPS
 * (docs/vps/FIRESTORE_LEFTOVERS.md, branch fix-agency-pages). fs1 is on Firestore; vps1 is on the VPS and still has a
 * stale copy in Firestore ("Stale ..." documents) that must never show. Mounted for real in jsdom against the in-memory
 * Firebase fake, with the VPS API faked by `fetch`.
 *   Dashboard        headline totals = Firestore aggregation (fs1 only) + GET /v1/agencies/ag1/dashboard (vps1)
 *   Contacts         both sub-accounts listed, the stale copy not; search asks the VPS too
 *   Tasks            both listed; completing a VPS task PATCHes the VPS, never Firestore
 *   Running bulk     the header indicator lists fs1's Firestore record and vps1's server job, not the stale record
 * Run: node tests/integration/agency-mixed-backends.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/contacts', pretendToBeVisual: true });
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
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
console.warn = () => {};
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const now = Date.now();
const ago = (days) => new Date(now - days * 86400000).toISOString();

/* ---- the VPS API (vps1) ---- */
const requests = [];
const vpsContacts = [
  { id: 'v1', sub_account_id: 'vps1', first_name: 'Vera', last_name: 'Vps', email: 'vera@example.com', status: 'lead', tags: [], created_date: ago(1) },
  { id: 'v2', sub_account_id: 'vps1', first_name: 'Victor', last_name: 'Vps', email: 'victor@example.com', status: 'customer', tags: [], created_date: ago(2) },
];
const vpsTask = { id: 'vt1', sub_account_id: 'vps1', type: 'task', title: 'VPS follow up', status: 'pending', created_date: ago(1) };
const ok = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const method = init.method || 'GET';
  const body = init.body ? JSON.parse(init.body) : null;
  requests.push({ method, path: u.pathname, search: u.search, body });
  const p = u.pathname;
  if (p === '/v1/public/backend-config') return ok({ pgAccounts: ['vps1'], frozenAccounts: [], platformBilling: false });
  if (p === '/v1/agencies/ag1/dashboard') {
    return ok({
      accounts: [{ id: 'vps1' }], skipped: [],
      totals: { contacts: { total: 2, byStatus: { lead: 1, customer: 1, prospect: 0, churned: 0, unqualified: 0 }, new30: 2, prev30: 0 }, tasks: { pending: 1 }, activity30: {}, deals: { won: { count: 1, value: 500 }, open: { count: 1, value: 300 } } },
    });
  }
  if (p === '/v1/me/running-bulk-actions') return ok({ actions: [{ id: 'job1', runner: 'server', backend: 'postgres', status: 'in_progress', title: 'VPS bulk delete', sub_account_id: 'vps1', total: 10, stats: { processed: 2 }, created_at: ago(0), created_by_uid: 'u1' }] });
  if (!p.startsWith('/v1/accounts/vps1/')) return new Response('{"error":{"message":"not faked"}}', { status: 404, headers: { 'content-type': 'application/json' } });
  const rest = p.slice('/v1/accounts/vps1'.length);
  if (rest === '/contacts/count') return ok({ total: vpsContacts.length });
  if (rest === '/contacts/search') return ok({ contacts: vpsContacts.filter((c) => `${c.first_name} ${c.last_name}`.toLowerCase().startsWith(String(u.searchParams.get('q')).toLowerCase())) });
  if (rest === '/contacts') return ok({ contacts: vpsContacts, nextCursor: null });
  if (rest === '/activity-feed') return ok({ activities: [vpsTask] });
  if (rest === '/activities' && method === 'GET') return ok({ activities: u.searchParams.get('type') === 'task' ? [vpsTask] : [] });
  if (rest === '/activities/vt1' && method === 'PATCH') { Object.assign(vpsTask, body.patch); return ok({ activity: vpsTask }); }
  if (rest.startsWith('/records/SmartList')) return ok({ records: [{ id: 'sl1', name: 'VPS smart list', sub_account_id: 'vps1' }] });
  if (rest.startsWith('/records/')) return ok({ records: [] });
  if (rest === '/deals') return ok({ deals: [{ id: 'vd1', sub_account_id: 'vps1', title: 'VPS deal', value: 300, status: 'open', created_date: ago(3) }, { id: 'vd2', sub_account_id: 'vps1', title: 'VPS won', value: 500, status: 'won', won_at: ago(2), created_date: ago(4) }], nextCursor: null });
  if (rest === '/pipelines') return ok({ pipelines: [] });
  if (rest === '/companies') return ok({ companies: [{ id: 'vco1', sub_account_id: 'vps1', name: 'VPS Company' }], nextCursor: null });
  return new Response('{"error":{"message":"not faked"}}', { status: 404, headers: { 'content-type': 'application/json' } });
};
const asked = (path) => requests.filter((r) => r.path === path);

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })).concat({ find: /^@\/lib\/callable$/, replacement: fileURLToPath(new URL('./callable-mock.js', import.meta.url)) }),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
// vps1 is on the VPS (the one live list, as backend-config serves it); fs1 is not.
const { backendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
Object.assign(backendEnv, effectiveEnv({ ...backendEnv, VITE_CRM_API_URL: 'http://api.test' }, { pgAccounts: ['vps1'], frozenAccounts: [], platformBilling: false }));
const fb = await server.ssrLoadModule('/src/lib/firebase.js');
fb.auth.currentUser.getIdToken = async () => 'test-id-token';
const { useAuth } = await server.ssrLoadModule(here('./auth-context-mock.jsx'));
const { setTenantContext } = await server.ssrLoadModule('/src/lib/tenantScope.js');
setTenantContext(useAuth().user);
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const load = async (p) => (await server.ssrLoadModule(p)).default;
const Dashboard = await load('/src/pages/Dashboard.jsx');
const AgencyContacts = await load('/src/components/contacts/ContactsTab.jsx');
const GHLTasksView = await load('/src/components/contacts/tasks/GHLTasksView.jsx');
const RunningBulkIndicator = await load('/src/components/bulk/RunningBulkIndicator.jsx');
const scoped = await server.ssrLoadModule('/src/lib/scopedContacts.js');
const h = React.createElement;

const results = [];
const check = (name, okv, detail = '') => results.push([okv ? 'PASS' : 'FAIL', name, okv ? '' : detail]);
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };

const { store, log } = mock;
store.set('SubAccount/fs1', { name: 'Firestore Clinic', agency_id: 'ag1', country: 'India' });
store.set('SubAccount/vps1', { name: 'VPS Clinic', agency_id: 'ag1', country: 'India' });
for (let i = 0; i < 3; i++) store.set(`Contact/f${i}`, { sub_account_id: 'fs1', agency_id: 'ag1', first_name: `Fiona${i}`, last_name: 'Fire', status: i ? 'lead' : 'customer', created_date: ago(5 + i) });
store.set('Contact/stale1', { sub_account_id: 'vps1', agency_id: 'ag1', first_name: 'Stale', last_name: 'Person', status: 'lead', created_date: ago(0) });
store.set('Deal/fd1', { sub_account_id: 'fs1', title: 'FS won', value: 100, status: 'won', won_at: ago(3), created_date: ago(6) });
store.set('Deal/staleDeal', { sub_account_id: 'vps1', title: 'Stale deal', value: 9999, status: 'won', won_at: ago(3), created_date: ago(6) });
store.set('Activity/ft1', { sub_account_id: 'fs1', type: 'task', title: 'FS call back', status: 'pending', created_date: ago(2) });
store.set('Activity/staleTask', { sub_account_id: 'vps1', type: 'task', title: 'Stale task', status: 'pending', created_date: ago(0) });
store.set('SmartList/fsl', { sub_account_id: 'fs1', name: 'FS smart list', created_at: ago(9) });
store.set('SmartList/staleList', { sub_account_id: 'vps1', name: 'Stale smart list', created_at: ago(9) });
store.set('BulkAction/fb1', { sub_account_id: 'fs1', created_by_uid: 'u1', status: 'in_progress', title: 'FS import', total: 5, created_at: ago(0) });
store.set('BulkAction/staleBulk', { sub_account_id: 'vps1', created_by_uid: 'u1', status: 'in_progress', title: 'Stale bulk', total: 5, created_at: ago(0) });

let root;
const mount = async (path, pattern, el) => {
  document.body.innerHTML = '<div id="root"></div>';
  requests.length = 0;
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: pattern, element: el }))));
  });
  await settle(25);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };

// ---- helpers ------------------------------------------------------------------------------------------------------------
const loaded = await scoped.loadScopedContacts({ preview: 20 });
check('loadScopedContacts: Firestore + VPS, stale copy left out', loaded.complete && loaded.total === 5 && !loaded.contacts.some((c) => c.id === 'stale1') && loaded.contacts[0].id === 'v1', JSON.stringify(loaded).slice(0, 400));
const tasks = await scoped.loadScopedTasks();
check('loadScopedTasks: both backends', tasks.tasks.map((t) => t.id).sort().join() === 'ft1,vt1', tasks.tasks.map((t) => t.id).join());
const found = await scoped.searchScopedContacts('vera');
check('searchScopedContacts: asks the VPS sub-account', found.some((c) => c.id === 'v1'), JSON.stringify(found));

// ---- Agency dashboard -----------------------------------------------------------------------------------------------------
await mount('/', '/', h(Dashboard));
const dash = asked('/v1/agencies/ag1/dashboard');
check('dashboard: VPS numbers from the agency endpoint, only for vps1', dash.length === 1 && new URLSearchParams(dash[0].search).get('accounts') === 'vps1', JSON.stringify(dash));
check('dashboard: no stale numbers (the Firestore copy of vps1 is not read)', !text().includes('9,999') && !text().includes('Stale'), text().slice(0, 1500));
check('dashboard: deals of vps1 read from the VPS', asked('/v1/accounts/vps1/deals').length >= 1, JSON.stringify(requests.map((r) => r.path)));
console.log('DASHTEXT', text().slice(0, 900));
check('dashboard: contact total adds both backends', /Total Contacts\s*5\b/i.test(text()) || text().includes('5 contacts') || text().includes('Contacts5'), text().slice(0, 1500));
await unmount();

// ---- Agency contacts --------------------------------------------------------------------------------------------------------
await mount('/contacts', '/contacts', h(AgencyContacts));
check('contacts: both sub-accounts listed', text().includes('Vera Vps') && text().includes('Fiona0 Fire'), text().slice(0, 1200));
check('contacts: the stale Firestore copy is not', !text().includes('Stale Person'), text().slice(0, 1200));
await unmount();

// ---- Agency tasks ---------------------------------------------------------------------------------------------------------------
await mount('/tasks', '/tasks', h(GHLTasksView, {}));
check('tasks: both backends listed, stale left out', text().includes('VPS follow up') && text().includes('FS call back') && !text().includes('Stale task'), text().slice(0, 1500));
const toggle = document.querySelector('[aria-label="Mark VPS follow up complete"]');
if (toggle) await click(toggle);
check('tasks: completing a VPS task PATCHes the VPS', toggle && asked('/v1/accounts/vps1/activities/vt1').some((r) => r.method === 'PATCH' && r.body?.patch?.status === 'completed'), JSON.stringify(requests.filter((r) => r.method !== 'GET')));
check('tasks: ... and writes nothing to Firestore', !log.some((x) => String(x.key).includes('vt1')), JSON.stringify(log.slice(-3)));
await unmount();

// ---- Running bulk actions (header) -------------------------------------------------------------------------------------------------
await mount('/', '/', h(RunningBulkIndicator));
const indicator = document.querySelector('[aria-label^="Bulk actions running"]');
// Bulk actions are VPS only (Firebase is sign-in only): the Firestore record and its stale copy are not read any more
check('running bulk: the VPS job only (no Firestore read)', indicator?.getAttribute('aria-label') === 'Bulk actions running: 1', indicator?.getAttribute('aria-label') || 'no indicator');
if (indicator) await click(indicator);
check('running bulk: lists the VPS job', !text().includes('FS import') && text().includes('VPS bulk delete') && !text().includes('Stale bulk'), text().slice(0, 800));
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 900)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
