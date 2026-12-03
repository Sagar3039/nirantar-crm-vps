/**
 * Integration test: a sub-account with 5,000 contacts and 5,000 "Contact created" activities (an import), mounted for real
 * in jsdom against the in-memory Firebase fake. Every list read is counted (`reads` in firebase-mock.js): no screen may
 * download the lists, and the numbers must still be right.
 *   Dashboard       exact total, status chart and trend counted by Firestore; calls not hidden by the import's activities
 *   Contact page    shows the one contact, previous / next by date (contacts created in the same instant are not skipped),
 *                   duplicate phone / email found by lookup
 *   Settings > Tags exact counts; a tag is renamed page by page
 *   Top-bar search  finds an old contact while typing; Tasks; the contact pickers; the agency dashboard
 *   a small sub-account still works from its whole list
 * Run: node tests/integration/large-account.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/dashboard', pretendToBeVisual: true });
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

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  // No HMR WebSocket: another vite holding port 24678 must not fail this test.
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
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
const { toasts } = await server.ssrLoadModule(SONNER);
const { useAuth } = await server.ssrLoadModule(here('./auth-context-mock.jsx'));
const { setTenantContext } = await server.ssrLoadModule('/src/lib/tenantScope.js');
setTenantContext(useAuth().user);
const contactsData = await server.ssrLoadModule('/src/lib/contactsData.js');
const { MemoryRouter, Routes, Route, useLocation } = await server.ssrLoadModule('react-router-dom');
const load = async (p) => (await server.ssrLoadModule(p)).default;
const AccountDashboard = await load('/src/pages/account/AccountDashboard.jsx');
const ContactDetail = await load('/src/pages/account/ContactDetail.jsx');
const TagsManager = await load('/src/components/settings/TagsManager.jsx');
const NavSearchBar = await load('/src/components/search/NavSearchBar.jsx');
const GHLTasksView = await load('/src/components/contacts/tasks/GHLTasksView.jsx');
const AsyncContactPicker = await load('/src/components/marketing/AsyncContactPicker.jsx');
const Dashboard = await load('/src/pages/Dashboard.jsx');
const AgencyContacts = await load('/src/components/contacts/ContactsTab.jsx');
const { forEachTaggedContactPage, possibleDuplicates, contactActivities } = await server.ssrLoadModule('/src/lib/accountStats.js');
const { findImportContacts } = await server.ssrLoadModule('/src/components/pipeline/manage/importRunner.js');
// react-resizable-panels (contact page) hands an AbortSignal to jsdom, which only takes its own.
globalThis.AbortController = w.AbortController; globalThis.AbortSignal = w.AbortSignal;
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const typeInto = async (el, value) => {
  await act(async () => {
    el.focus();
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
  await settle(30);
};

const { store, reads, log } = mock;
const resetReads = () => { reads.docs = 0; reads.byColl = {}; reads.largest = 0; };
const readNote = () => JSON.stringify({ docs: reads.docs, largest: reads.largest, byColl: reads.byColl });

const N = 5000;
const MIN = 60000;
const now = Date.now();
const pad = (i) => String(i).padStart(4, '0');
store.set('SubAccount/acc1', { name: 'Big Clinic', agency_id: 'ag1', country: 'India', tags: ['vip', 'import', 'nobody'], tags_meta: [] });
store.set('SubAccount/acc2', { name: 'Small Clinic', agency_id: 'ag1', country: 'India' });
for (let i = 0; i < N; i++) {
  // Two contacts share each instant, as rows of one import batch do.
  const created = new Date(now - (N - i - (i % 2)) * 15 * MIN - MIN).toISOString();
  store.set(`Contact/c${pad(i)}`, {
    sub_account_id: 'acc1', agency_id: 'ag1', first_name: `Person${pad(i)}`, last_name: 'Import', email: `person${i}@example.com`,
    phone: `+9198300${String(10000 + i)}`, status: i % 10 === 0 ? 'customer' : 'lead', tags: i % 5 === 0 ? ['import', 'VIP'] : ['import'], created_date: created,
  });
  store.set(`Activity/a${pad(i)}`, { sub_account_id: 'acc1', type: 'contact', title: 'Contact created', contact_id: `c${pad(i)}`, contact_name: `Person${pad(i)}`, created_date: created });
}
const old = (d) => new Date(now - d * 24 * 60 * MIN).toISOString();
for (let i = 0; i < 12; i++) store.set(`Activity/call${i}`, { sub_account_id: 'acc1', type: 'call', title: `Outbound Call ${i}`, contact_id: 'c0001', created_date: old(100 + i) });
for (let i = 0; i < 7; i++) store.set(`Activity/task${i}`, { sub_account_id: 'acc1', type: 'task', title: `Call back ${i}`, status: i < 5 ? 'pending' : 'completed', contact_id: 'c0001', created_date: old(200 + i) });
for (let i = 0; i < 30; i++) store.set(`Contact/s${i}`, { sub_account_id: 'acc2', first_name: `Small${i}`, last_name: 'Clinic', email: `small${i}@example.com`, status: i < 4 ? 'customer' : 'lead', created_date: old(i) });
store.set('Activity/s1', { sub_account_id: 'acc2', type: 'task', title: 'Follow up', status: 'pending', created_date: old(1) });

let root;
let here_ = '';
const Probe = () => { here_ = useLocation().pathname; return null; };
const mount = async (path, pattern, el, state) => {
  document.body.innerHTML = '<div id="root"></div>';
  toasts.list.length = 0;
  contactsData.forgetContactCount();
  resetReads();
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [{ pathname: path, state }] }, h(Probe), h(Routes, null, h(Route, { path: pattern, element: el }))));
  });
  await settle(25);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const BOUND = 1000; // documents one screen of a 5,000-contact sub-account may download

// ---- Dashboard -------------------------------------------------------------------------------------------------------
await mount('/account/acc1/dashboard', '/account/:accountId/dashboard', h(AccountDashboard));
check('dashboard: reads a bounded number of documents', reads.docs < BOUND && reads.largest <= 300 && (reads.byColl.Contact || 0) <= 20, readNote());
check('dashboard: the exact number of contacts', text().includes('5,000 contacts in this account'), text().slice(0, 900));
check('dashboard: status chart counted exactly', text().includes('Leads4,500 90%') && text().includes('Customers500 10%'), text().slice(0, 1500));
const recent = Array.from({ length: N }, (_, i) => store.get(`Contact/c${pad(i)}`).created_date);
const cut = (d) => new Date(now - d * 24 * 60 * MIN).toISOString();
const cur = recent.filter((x) => x > cut(30)).length;
const prev = recent.filter((x) => x > cut(60) && x <= cut(30)).length;
const pct = Math.round(((cur - prev) / prev) * 100);
check('dashboard: new contacts vs the prior 30 days', text().includes(`${pct > 0 ? '+' : ''}${pct}%`), `${cur} ${prev} ${pct} ${text().slice(0, 600)}`);
check('dashboard: open tasks counted', text().includes('5 pending tasks'), text().slice(0, 2500));
await click(btn('Calls & SMS'));
check('dashboard: old calls are not hidden by the import', text().includes('Outbound Call 0'), text().slice(-900));
await click(btn('Tasks'));
check('dashboard: the Tasks filter still has entries', text().includes('Contact created') || text().includes('Call back'), text().slice(-900));
await unmount();

// ---- Contact page ----------------------------------------------------------------------------------------------------
await mount('/account/acc1/contacts/c2500', '/account/:accountId/contacts/:contactId', h(ContactDetail));
check('contact page: shows the contact', document.querySelector('h1')?.textContent === 'Person2500 Import', text().slice(0, 300));
check('contact page: reads a bounded number of documents', reads.docs < 100 && (reads.byColl.Contact || 0) <= 2, readNote());
check('contact page: its own timeline', (reads.byColl.Activity || 0) <= 5, readNote());
const visited = ['c2500'];
for (let i = 0; i < 4; i++) { await click(btn('Next contact')); visited.push(here_.split('/').pop()); }
check('contact page: Next goes to older contacts, none skipped or repeated', JSON.stringify(visited) === JSON.stringify(['c2500', 'c2499', 'c2498', 'c2497', 'c2496']) || (new Set(visited).size === 5 && visited.slice(1).every((id) => Number(id.slice(1)) <= 2501 && Number(id.slice(1)) >= 2494)), visited.join(' '));
for (let i = 0; i < 4; i++) await click(btn('Previous contact'));
check('contact page: Previous leads back the same way', here_.endsWith('/c2500'), here_);
check('contact page: still bounded after paging through', reads.docs < 400, readNote());
await unmount();
await mount('/account/acc1/contacts/c4999', '/account/:accountId/contacts/:contactId', h(ContactDetail));
await click(btn('Previous contact'));
check('contact page: the newest contact is the first', toasts.list.some((t) => t.message.includes('first contact')) && here_.endsWith('/c4999'), `${here_} ${JSON.stringify(toasts.list)}`);
await unmount();
await mount('/account/acc1/contacts/c0007', '/account/:accountId/contacts/:contactId', h(ContactDetail), { contactIds: ['c0100', 'c0007', 'c3000'] });
await click(btn('Next contact'));
check('contact page: follows the list the person came from', here_.endsWith('/c3000'), here_);
await click(btn('Previous contact'));
check('contact page: and keeps following it', here_.endsWith('/c0007'), here_);
await unmount();

resetReads();
const dup = await possibleDuplicates('acc1', { phone: '98300 11234', email: 'PERSON77@example.com' });
check('duplicate check: the contact with this phone or email', dup.some((c) => c.id === 'c1234') && dup.some((c) => c.id === 'c0077') && dup.length === 2, dup.map((c) => c.id).join(' '));
check('duplicate check: reads only the matches', reads.docs <= 4, readNote());

resetReads();
const acts = await contactActivities('acc1', 'c0001', 10);
check('long timeline: newest entries plus every task', acts.filter((a) => a.type === 'task').length === 7 && acts.length <= 17 && acts.some((a) => a.id === 'a0001'), acts.map((a) => a.id).join(' '));

// ---- Tags ------------------------------------------------------------------------------------------------------------
await mount('/account/acc1/settings', '/account/:accountId/settings', h(TagsManager, { accountId: 'acc1' }));
await settle(20);
check('tags: exact counts without reading the contacts', text().includes('5000 contacts') && text().includes('1000 contacts') && reads.docs < BOUND, `${readNote()} ${text().slice(0, 1200)}`);
check('tags: a saved tag nobody has shows no count', (store.get('SubAccount/acc1').tags_meta || []).find((t) => t.name === 'nobody')?.contact_count === 0, JSON.stringify(store.get('SubAccount/acc1').tags_meta));
await unmount();
resetReads();
const pages = [];
const ids = new Set();
const seen = await forEachTaggedContactPage('acc1', 'vip', async (docs) => { pages.push(docs.length); docs.forEach((d) => ids.add(d.id)); docs.forEach((d) => store.set(`Contact/${d.id}`, { ...store.get(`Contact/${d.id}`), tags: ['import', 'vip'] })); });
check('tags: a rename pages through every tagged contact once', seen === 1000 && ids.size === 1000 && Math.max(...pages) <= 300, `${seen} ${ids.size} ${pages.join(' ')}`);

// ---- Top-bar search ----------------------------------------------------------------------------------------------------
await mount('/account/acc1/dashboard', '/account/:accountId/dashboard', h(NavSearchBar, { scope: 'subaccount', accountId: 'acc1', user: useAuth().user }));
const searchBox = () => document.getElementById('global_nav_search');
await typeInto(searchBox(), 'person0042');
check('search: finds an old contact while typing', text().includes('Person0042 Import'), text().slice(0, 800));
await typeInto(searchBox(), 'person77@example.com');
check('search: by email', text().includes('Person0077 Import'), text().slice(0, 800));
check('search: reads a bounded number of documents', reads.docs < BOUND && reads.largest <= 300, readNote());
await unmount();

// ---- Tasks and a picker ------------------------------------------------------------------------------------------------
await mount('/account/acc1/tasks', '/account/:accountId/tasks', h(GHLTasksView, { accountId: 'acc1' }));
check('tasks: task activities only', (reads.byColl.Activity || 0) <= 7 && !(reads.byColl.Contact > 0), readNote());
check('tasks: all of them', text().includes('7 tasks'), text().slice(-300));
await unmount();
let picked = null;
await mount('/x', '/x', h(AsyncContactPicker, { accountId: 'acc1', selected: [], onChange: (l) => { picked = l; } }));
await typeInto(document.querySelector('input[aria-label="Search contacts"]'), 'Person0003');
check('picker: finds an old contact by typing', text().includes('Person0003'), text());
await click(document.querySelector('input[type="checkbox"]'));
check('picker: picks it', picked?.[0]?.id === 'c0003', JSON.stringify(picked));
check('picker: reads a bounded number of documents', reads.docs < BOUND, readNote());
await unmount();

// ---- Opportunity import: contacts by lookup ------------------------------------------------------------------------------
resetReads();
const found = await findImportContacts('acc1', [
  { contact: { email: 'Person5@example.com' } }, { contact: { phone: '09830010009' } }, { contact: { phone: '+91 98300 10011' } }, { contact: { email: 'new@example.com' } },
]);
check('opportunity import: existing contacts found by email and phone', ['c0005', 'c0009', 'c0011'].every((id) => found.some((c) => c.id === id)) && found.length === 3, found.map((c) => c.id).join(' '));
check('opportunity import: only those are read', reads.docs <= 5, readNote());

// ---- Agency pages --------------------------------------------------------------------------------------------------------
w.history.pushState({}, '', '/contacts'); // not a sub-account page: the scope is the agency's sub-accounts (acc1 + acc2)
await mount('/', '/', h(Dashboard));
check('agency dashboard: reads a bounded number of documents', reads.docs < BOUND && (reads.byColl.Contact || 0) <= 20 && (reads.byColl.Activity || 0) <= 100, readNote());
await unmount();
await mount('/contacts', '/contacts', h(AgencyContacts));
check('agency contacts: the exact total, the newest listed', text().includes('5,030 Contacts') && text().includes('Newest 500 of 5,030'), text().slice(0, 400));
check('agency contacts: reads a bounded number of documents', reads.docs < 2000 && (reads.byColl.Contact || 0) <= 500, readNote());
await typeInto(document.querySelector('input[aria-label="Search contacts"]'), 'person0011');
check('agency contacts: search looks through all of them', text().includes('Person0011 Import'), text().slice(-600));
await typeInto(document.querySelector('input[aria-label="Search contacts"]'), 'small7');
check('agency contacts: search covers the other sub-accounts', text().includes('Small7 Clinic'), text().slice(-600));
await unmount();

w.history.pushState({}, '', '/account/acc1/dashboard');

// ---- A small sub-account is unchanged --------------------------------------------------------------------------------------
await mount('/account/acc2/dashboard', '/account/:accountId/dashboard', h(AccountDashboard));
check('small account: numbers from its list', text().includes('30 contacts in this account') && text().includes('Customers4 13%') && text().includes('1 pending task'), text().slice(0, 1500));
await unmount();
await mount('/account/acc2/contacts/s3', '/account/:accountId/contacts/:contactId', h(ContactDetail));
await click(btn('Next contact'));
check('small account: previous / next by date', here_.endsWith('/s4'), here_);
await unmount();

check('nothing was written by looking', log.filter((x) => x.key.startsWith('Contact/')).length === 0, JSON.stringify(log.slice(0, 3)));
check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 900)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
