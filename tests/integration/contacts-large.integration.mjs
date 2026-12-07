/**
 * Integration test: Contacts of a sub-account with 8,000 contacts, mounted for real in jsdom against the REAL VPS API
 * (server/src/app.js on an embedded PostgreSQL: tests/integration/vps-server-bridge.mjs). Firebase is sign-in only:
 * nothing reads Firestore or calls a Cloud Function. Checks:
 *   the page shows the first page, the right total and page count; next / previous page (keyset cursors)
 *   saved views (Customers), a saved smart list by id, search, sort - all answered in SQL
 *   the Filters drawer: last name is zebra OR a custom dropdown field is Gold; chips; removing one
 *   "Select All 8,000" (ids from the server); bulk email limit; bulk delete as one server job
 *   Duplicates and Smart Lists (counts) come from the server
 * Run: node tests/integration/contacts-large.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/S1/contacts', pretendToBeVisual: true });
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
globalThis.requestAnimationFrame ??= (fn) => setTimeout(fn, 0);
let downloaded = null;
w.URL.createObjectURL = (blob) => { downloaded = blob; return 'blob:x'; }; w.URL.revokeObjectURL = () => {};
globalThis.URL.createObjectURL = w.URL.createObjectURL; globalThis.URL.revokeObjectURL = w.URL.revokeObjectURL;
w.HTMLAnchorElement.prototype.click = () => {};
const errors = [];
console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 240)); };
console.warn = () => {};
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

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
const { toasts } = await server.ssrLoadModule(SONNER);
// Every sub-account is on the VPS; Firebase is sign-in only.
const { backendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
Object.assign(backendEnv, effectiveEnv({ ...backendEnv, VITE_CRM_API_URL: 'http://localhost' }, { pgAccounts: ['*'], frozenAccounts: [], platformBilling: false }));
const fb = await server.ssrLoadModule('/src/lib/firebase.js');
fb.auth.currentUser.getIdToken = async () => 'tok:agencyOwner';
const { default: AccountContacts } = await server.ssrLoadModule('/src/pages/account/AccountContacts.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;
const { startVpsServer } = await import('./vps-server-bridge.mjs');
const vps = await startVpsServer({ uid: 'agencyOwner' });

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => el.textContent.replace(/\s+/g, ' ');
const click = async (el, what = 'element', n = 12) => {
  if (!el) { results.push(['FAIL', `click: ${what} not found`, '']); return; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
  await settle(n);
};
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const setValue = async (el, value, event = 'input', n = 3) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    el.dispatchEvent(new w.Event(event, { bubbles: true }));
  });
  await settle(n);
};
const table = () => document.querySelector('section[aria-label="Contacts table"]');
const rows = () => [...table().querySelectorAll('tbody tr')].map((r) => text(r));
/** Wait (up to ~6 s) until the page shows what we expect: the API answers asynchronously. */
const until = async (test, n = 40) => { for (let i = 0; i < n && !test(); i++) await settle(1); };
const queries = (action) => vps.requests.filter((r) => r.path === '/v1/accounts/S1/contacts/query' && (!action || r.body?.action === action));

// ---- data: 8,000 contacts of S1 in PostgreSQL --------------------------------------------------------------------
const N = 8000;
await vps.pool.query(
  `INSERT INTO contacts (id, sub_account_id, agency_id, first_name, last_name, email, phone, company_name, status, source, tags, created_at, updated_at, custom_fields)
   SELECT 'c' || lpad(i::text, 5, '0'), 'S1', 'A1', 'Person' || i, CASE WHEN i % 1000 = 7 THEN 'Zebra' ELSE 'Smith' END,
          'p' || (i % 7990) || '@x.com', '+1913555' || lpad(i::text, 4, '0'), CASE WHEN i % 2 = 1 THEN 'Garmin' ELSE 'ISPN' END,
          CASE WHEN i % 4 = 0 THEN 'customer' ELSE 'lead' END, 'salesql', CASE WHEN i % 3 = 0 THEN ARRAY['VIP'] ELSE ARRAY['salesql'] END,
          timestamptz '2026-01-01' + (i || ' minutes')::interval, timestamptz '2026-01-01' + (i || ' minutes')::interval,
          CASE WHEN i % 100 = 5 THEN '{"tier": "Gold"}'::jsonb ELSE '{}'::jsonb END
     FROM generate_series(0, ${N - 1}) AS i`,
);
await vps.pool.query("INSERT INTO account_records (collection, id, sub_account_id, doc) VALUES ('SmartList', 'sl1', 'S1', $1)", [{ name: 'Zebras', filters: { match: 'all', groups: [{ match: 'all', conditions: [{ field: 'last_name', operator: 'is', value: 'zebra' }] }] } }]);
await vps.pool.query("INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type, data) VALUES ('tier', 'S1', 'Contact', 'Tier', 'dropdown', $1)", [{ field_name: 'Tier', field_type: 'dropdown', options: ['Gold', 'Silver'], object_type: 'Contact', folder: 'Deal info' }]);
await vps.pool.query('ANALYZE contacts');
mock.callables.crmListAssignees = async () => ({ assignees: [] });
const firebaseCalls = [];
for (const name of ['contactsQuery', 'customSchema', 'bulkJobs']) mock.callables[name] = async (p) => { firebaseCalls.push(name); return {}; };

const root = createRoot(document.getElementById('root'));
const open = async (acc) => {
  await act(async () => {
    root.render(h(React.Fragment, { key: acc },
      h(MemoryRouter, { initialEntries: [`/account/${acc}/contacts`] }, h(Routes, null, h(Route, { path: '/account/:accountId/*', element: h(AccountContacts) }))),
      h(ConfirmHost)));
  });
  await settle(25);
};

// ---- opening ----------------------------------------------------------------------------------------------------
await open('S1');
await until(() => table() && rows().length === 20);
check('shows the newest 20, the total and the page count', rows().length === 20 && rows()[0].includes('Person7999') && text(table()).includes('8,000 contacts') && text(table()).includes('Page 1 of 400') && text(table()).includes('1–20 of 8,000'), text(table() || document.body).slice(0, 500));
check('the list came from the VPS API, one page', vps.requests.some((r) => r.path === '/v1/accounts/S1/contacts/list' && r.body?.limit === 20), JSON.stringify(vps.requests.map((r) => r.path).slice(0, 12)));

// ---- paging -----------------------------------------------------------------------------------------------------
await click(btn('Next page'), 'Next page');
await until(() => rows()[0]?.includes('Person7979'));
check('next page (keyset cursor)', rows()[0].includes('Person7979') && text(table()).includes('21–40 of 8,000'), rows()[0]);
await click(btn('Previous page'), 'Previous page');
await until(() => rows()[0]?.includes('Person7999'));
check('and back', rows()[0].includes('Person7999'), rows()[0]);

// ---- saved views and smart lists --------------------------------------------------------------------------------
await click(btn('Customers'), 'Customers');
await until(() => text(table()).includes('2,000 contacts'));
check('Customers view: right contacts and total', text(table()).includes('2,000 contacts') && rows().length === 20 && rows()[0].includes('Person7996'), `${rows()[0]} ${text(table()).match(/[\d,]+ contacts/)?.[0]}`);
await until(() => [...document.querySelectorAll('button')].some((b) => text(b).trim() === 'Zebras'));
await click([...document.querySelectorAll('button')].find((b) => text(b).trim() === 'Zebras'), 'Zebras list');
await until(() => text(table()).includes('8 contacts'));
check('a saved smart list is worked out on the server, by its id', rows().length === 8 && text(table()).includes('8 contacts') && vps.requests.some((r) => r.body?.filters?.list_id === 'sl1'), JSON.stringify(vps.requests.at(-1)?.body));
await click(btn('All Contacts') || btn('All'), 'All contacts');
await until(() => text(table()).includes('8,000 contacts'));
check('back to all contacts', text(table()).includes('8,000 contacts'));

// ---- search -----------------------------------------------------------------------------------------------------
const search = table().querySelector('input[aria-label="Search contacts"]');
await setValue(search, 'Person77', 'input', 1);
await until(() => text(table()).includes('111 contacts'), 60);
check('search: the server\'s full answer with its total', text(table()).includes('111 contacts') && rows().length === 20, text(table()).match(/[\d,]+ contacts/)?.[0]);
await setValue(search, 'zebra', 'input', 1);
await until(() => text(table()).includes('8 contacts'), 60);
check('finds by last name', rows().length === 8 && rows().every((r) => r.includes('Zebra')));
await setValue(search, 'nobody at all', 'input', 1);
await until(() => text(table()).includes('No contacts match this view'), 60);
check('no match: says so', text(table()).includes('No contacts match this view'), text(table()).slice(-300));
await click(btn('Clear Search and Filters'), 'clear', 30);
await until(() => text(table()).includes('8,000 contacts'));
check('cleared', text(table()).includes('8,000 contacts') && rows().length === 20);

// ---- the Filters drawer (GoHighLevel) on the real SQL engine ------------------------------------------------------
await click(btn('Filters'), 'Filters');
await setValue(document.querySelector('[aria-label="Search field"]'), 'last name', 'input', 3);
await click(btn('Last Name'), 'Last Name');
await setValue(document.querySelector('[role="dialog"] [aria-label="Value"]'), 'zebra', 'input', 3);
await click(btn('Add Filter'), 'Add Filter (OR group)');
await setValue(document.querySelector('[aria-label="Search field"]'), 'tier', 'input', 3);
await click(btn('Tier'), 'Tier (custom field)');
await setValue(document.querySelector('[role="dialog"] [aria-label="Tier operator"]'), 'is', 'change', 3);
await setValue([...document.querySelectorAll('[role="dialog"] [aria-label="Value"]')].at(-1), 'Gold', 'change', 3);
await click(btn('Apply'), 'Apply', 20);
await until(() => text(table()).includes('88 contacts'), 60);
// 8 Zebras OR 80 contacts with Tier Gold (none of them a Zebra)
check('Filters drawer: last name is zebra OR Tier is Gold, answered in SQL', text(table()).includes('88 contacts'), text(table()).match(/[\d,]+ contacts/)?.[0]);
check('the applied filters show as chips', text().includes('Last Name is zebra') && text().includes('or Tier is Gold'), text().slice(0, 400));
await click(btn('Remove filter: Last Name is zebra'), 'chip x', 20);
await until(() => text(table()).includes('80 contacts'), 60);
check('removing a chip keeps the other filter', text(table()).includes('80 contacts'), text(table()).match(/[\d,]+ contacts/)?.[0]);
await click(btn('Clear Filters'), 'Clear Filters', 20);
await until(() => text(table()).includes('8,000 contacts'));

// ---- sort -------------------------------------------------------------------------------------------------------
await click([...document.querySelectorAll('button')].find((b) => /^Sort:/.test(text(b).trim())), 'Sort');
await click([...document.querySelectorAll('[role="menuitemradio"]')].find((b) => text(b).includes('Oldest First')), 'Oldest First', 20);
await until(() => /Person0\b/.test(rows()[0] || ''));
check('oldest first', /Person0\b/.test(rows()[0]), rows()[0]);
await click([...document.querySelectorAll('button')].find((b) => /^Sort:/.test(text(b).trim())), 'Sort');
await click([...document.querySelectorAll('[role="menuitemradio"]')].find((b) => text(b).includes('Business A–Z')), 'Business A-Z', 20);
await until(() => (rows()[0] || '').includes('Garmin'));
check('other sorts come from the server', rows()[0].includes('Garmin'), rows()[0]);
await click([...document.querySelectorAll('button')].find((b) => /^Sort:/.test(text(b).trim())), 'Sort');
await click([...document.querySelectorAll('[role="menuitemradio"]')].find((b) => text(b).includes('Newest First')), 'Newest First', 20);
await until(() => (rows()[0] || '').includes('Person7999'));

// ---- selecting and bulk actions ---------------------------------------------------------------------------------
const boxes = () => [...table().querySelectorAll('tbody input[type="checkbox"], tbody [role="checkbox"]')];
await click(boxes()[0], 'first row');
await click(btn('Next page'), 'Next page');
await until(() => rows()[0]?.includes('Person7979'));
await click(boxes()[0], 'first row of page 2');
check('a selection over two pages is kept', text(document.body).includes('2 selected'));
await click(btn('Select All 8,000'), 'Select All', 20);
await until(() => text(document.body).includes('8,000 selected'), 60);
check('Select All selects all 8,000 from the server (ids only)', text(document.body).includes('8,000 selected') && queries('ids').length >= 1, JSON.stringify(queries().map((r) => r.body.action)));
await click(btn('Send Email'), 'Send Email', 15);
// the server works the recipients out itself (bulk audience on the contacts filter engine): the dialog opens for all
// 8,000 and asks the real API who can receive it, by the list's filter spec
const preview = vps.requests.filter((r) => r.path === '/v1/accounts/S1/email/bulk/preview').at(-1);
check('a bulk email to all 8,000: the dialog opens and the server previews it by the list spec', Boolean(document.querySelector('[role="dialog"]')) && Boolean(preview?.body?.spec) && !toasts.list.some((t) => /at most 5,000/.test(t.message)), JSON.stringify({ preview: preview?.body && Object.keys(preview.body), toasts: toasts.list.slice(-2) }));
await click([...document.querySelectorAll('[role="dialog"] button')].find((b) => text(b).trim() === 'Cancel'), 'close the email dialog', 6);
await click([...document.querySelectorAll('button')].find((b) => text(b).trim() === 'Delete' || b.getAttribute('aria-label') === 'Delete'), 'Delete', 6);
const confirmDelete = [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find((b) => /^Delete/.test(text(b).trim()));
const typed = document.querySelector('[role="dialog"] input[type="text"], [role="alertdialog"] input');
if (typed) await setValue(typed, 'DELETE');
await click(confirmDelete, 'confirm delete', 25);
// The job row is written when the server answers the delete request, which can land after the click settles (a slow
// runner): poll for it (up to ~10 s) instead of reading once. The check below stays strict.
const lastJob = async () => (await vps.pool.query("SELECT type, total FROM jobs WHERE sub_account_id = 'S1' ORDER BY created_at DESC LIMIT 1")).rows[0];
let job = await lastJob();
for (const end = Date.now() + 10000; job?.type !== 'contacts_delete' && Date.now() < end;) { await settle(5); job = await lastJob(); }
check('bulk delete: one server job for all 8,000', job?.type === 'contacts_delete' && Number(job.total) === 8000, JSON.stringify(job));

// ---- other tabs -------------------------------------------------------------------------------------------------
const tab = (label) => [...document.querySelectorAll('[role="tab"], nav button, button')].find((b) => text(b).replace(/[\d,]/g, '').trim() === label);
await click(tab('Duplicates'), 'Duplicates tab', 20);
await until(() => text().includes('Same email'), 60);
check('Duplicates: found by the server', text().includes('Possible Duplicates') && text().includes('Same email') && text().includes('Merge'), text().slice(0, 500));
await click(tab('Smart Lists'), 'Smart Lists tab', 20);
await until(() => /Zebras.*?8/.test(text()), 60);
check('Smart Lists: counted by the server', /Zebras.*?8/.test(text()) && queries('counts').some((r) => (r.body.lists || []).includes('sl1')), text().slice(0, 300));

check('nothing went to Firebase: no Contact reads, no callables', !(mock.reads?.byColl?.Contact) && firebaseCalls.length === 0, `${JSON.stringify(mock.reads?.byColl || {})} ${firebaseCalls.join()}`);
check('no React errors', errors.length === 0, errors.slice(0, 5).map((e) => e.replace(/\s+/g, ' ')).join(' | '));
await act(async () => root.unmount());
await vps.stop();
await server.close();
for (const [s, name, detail] of results) console.log(`${s}  ${name}${detail ? `\n      ${detail}` : ''}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
