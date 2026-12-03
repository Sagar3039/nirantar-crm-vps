/**
 * Integration test: the Contacts list of a LARGE sub-account (8,000 contacts) on the VPS, END TO END: the real page in
 * jsdom talks to the REAL API (server/src/app.js) on a REAL PostgreSQL (server/test/helpers/pg.js) through `fetch`.
 * Firebase is used for sign-in only: no Firestore read or callable is allowed (the page must never fall back to them).
 *   the page opens on one API page (20 rows), the right total and page count; next / previous page (keyset cursors)
 *   saved views (Customers), search (quick matches, then the server's answer, one request for the last text), sort
 *   "Select All 8,000" (ids from the server, no rows downloaded); bulk email limit; export of 8,000 as a server job;
 *   bulk delete of 8,000 as a server job (the contacts end up in the Recycle Bin)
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
class ES { constructor() { this.readyState = 0; } addEventListener() {} removeEventListener() {} close() {} } globalThis.EventSource = ES; w.EventSource = ES;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); if (process.env.DEBUG_ERRORS) process.stderr.write(`${a.map(String).join(' ').slice(0, 3000)}
`); };
console.warn = () => {};
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

/* ---- the real API on a real PostgreSQL ---------------------------------------------------------------------------- */
const { startPg } = await import('../../server/test/helpers/pg.js');
const { fakeIdentity } = await import('../../server/test/helpers/fixtures.js');
const { seedTenancy } = await import('../../server/test/helpers/tenancy.js');
const { buildApp } = await import('../../server/src/app.js');
const { createJobRunner } = await import('../../server/src/jobs/runner.js');
const { createWorker } = await import('../../server/src/events/worker.js');
const { auditEntriesHandler } = await import('../../server/src/admin/audit.js');
const { setEmailResolver } = await import('../../server/src/jobs/contactParityHandlers.js');
setEmailResolver({
  async resolveMx(d) { if (d === 'good.test') return [{ exchange: 'mx.good.test', priority: 10 }]; const e = new Error('nx'); e.code = 'ENOTFOUND'; throw e; },
  async resolve4() { const e = new Error('nx'); e.code = 'ENOTFOUND'; throw e; },
});
const pgdb = await startPg();
await seedTenancy(pgdb.pool);
const api = buildApp({ pool: pgdb.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: 's', corsOrigins: [] } });
await api.ready();
const jobRunner = createJobRunner({ pool: pgdb.pool });
const q = (sql, vals) => pgdb.pool.query(sql, vals).then((r) => r.rows);
const AS = 'agencyOwner';
const requests = [];

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url), 'http://localhost');
  if (u.origin !== 'http://api.test') return realFetch ? new Response('{}', { status: 404 }) : null;
  if (u.pathname === '/v1/public/backend-config') return new Response(JSON.stringify({ pgAccounts: ['S1'], frozenAccounts: [], platformBilling: false }), { status: 200, headers: { 'content-type': 'application/json' } });
  const headers = {};
  for (const [k, v] of Object.entries(init.headers || {})) headers[k.toLowerCase()] = v;
  headers.authorization = `Bearer tok:${AS}`;
  requests.push({ method: init.method || 'GET', path: u.pathname, search: u.search });
  const r = await api.inject({ method: init.method || 'GET', url: u.pathname + u.search, headers, payload: init.body });
  const out = new Headers();
  for (const [k, v] of Object.entries(r.headers)) if (v !== undefined) out.set(k, Array.isArray(v) ? v.join(', ') : String(v));
  return new Response(r.statusCode === 204 ? null : r.rawPayload, { status: r.statusCode, headers: out });
};
const asked = (method, re) => requests.filter((r) => r.method === method && re.test(r.path));

/* ---- the app --------------------------------------------------------------------------------------------------------- */
const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
const { toasts } = await server.ssrLoadModule(SONNER);
const { backendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
Object.assign(backendEnv, effectiveEnv({ ...backendEnv, VITE_CRM_API_URL: 'http://api.test' }, { pgAccounts: ['S1'], frozenAccounts: [], platformBilling: false }));
const fb = await server.ssrLoadModule('/src/lib/firebase.js');
fb.auth.currentUser.getIdToken = async () => `tok:${AS}`;
const { useAuth } = await server.ssrLoadModule(here('./auth-context-mock.jsx'));
const { setTenantContext } = await server.ssrLoadModule('/src/lib/tenantScope.js');
setTenantContext(useAuth().user);
const { MemoryRouter, Routes, Route, useLocation } = await server.ssrLoadModule('react-router-dom');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const load = async (p) => (await server.ssrLoadModule(p)).default;
const AccountContacts = await load('/src/pages/account/AccountContacts.jsx');
const h = React.createElement;
// react-resizable-panels (contact page) hands an AbortSignal to jsdom, which only takes its own.
globalThis.AbortController = w.AbortController; globalThis.AbortSignal = w.AbortSignal;

const results = [];
const check = (name, okv, detail = '') => results.push([okv ? 'PASS' : 'FAIL', name, okv ? '' : detail]);
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await settle(2); } return Boolean(await fn()); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el) => { if (!el) return; await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const btnStarting = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim().startsWith(label));
const setValue = async (el, value) => {
  const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : w.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
  await settle(3);
};
const confirmDialog = async () => { const b = [...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((x) => /^(Delete|Remove|Confirm|Delete Task|Delete Note)/.test(x.textContent.trim())); await click(b); };
const drainJobs = async () => { await act(async () => { while (await jobRunner.runOnce()); }); await settle(6); };
const contactRow = async (id) => (await q('SELECT * FROM contacts WHERE id = $1', [id]))[0];

/* ---- 8,000 contacts, written straight into PostgreSQL ------------------------------------------------------------------ */
const N = 8000;
await q(`INSERT INTO contacts (id, sub_account_id, agency_id, first_name, last_name, email, phone, status, company_name, created_at)
         SELECT 'big' || lpad(i::text, 17, '0'), 'S1', 'A1', 'Person' || i, CASE WHEN i % 1000 = 7 THEN 'Zebra' ELSE 'Import' END,
                'person' || i || '@example.com', '+91983' || lpad(i::text, 7, '0'), CASE WHEN i % 4 = 0 THEN 'customer' ELSE 'lead' END,
                CASE WHEN i % 2 = 0 THEN 'Garmin' ELSE 'Acme' END, now() - make_interval(secs => ${N} - i)
           FROM generate_series(0, ${N - 1}) AS i`);
// Firebase is for sign-in only: count every Firestore read and callable the page makes.
mock.reads.docs = 0; mock.reads.byColl = {}; mock.reads.largest = 0;
const callableNames = [];
for (const name of ['contactsQuery', 'bulkJobs', 'crmListAssignees', 'listSubAccountStaff']) mock.callables[name] = async () => { callableNames.push(name); return {}; };

let root;
const mount = async () => {
  document.body.innerHTML = '<div id="root"></div>';
  toasts.list.length = 0;
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ['/account/S1/contacts'] }, h(ConfirmHost), h(Routes, null, h(Route, { path: '/account/:accountId/contacts', element: h(AccountContacts) }))));
  });
  await settle(25);
};
const table = () => document.querySelector('table')?.closest('section, div') || document.body;
const rows = () => [...document.querySelectorAll('tbody tr')].map((r) => text(r));
const listGets = () => asked('GET', /^\/v1\/accounts\/S1\/contacts$/);

await mount();
await until(() => rows().length === 20 && text().includes('8,000'));
check('opens on one API page: the newest 20, the total and the page count', rows().length === 20 && rows()[0].includes('Person7999') && text().includes('Page 1 of 400') && text().includes('8,000 contacts'), `${rows()[0]} | ${text().match(/Page \d+ of \d+/)?.[0]}`);
check('the page asks for 20 rows, not the whole list', listGets().every((r) => /limit=20/.test(r.search)), JSON.stringify(listGets().map((r) => r.search)));

await click(btn('Next page'));
await until(() => rows()[0]?.includes('Person7979'));
check('next page (keyset cursor)', rows()[0]?.includes('Person7979') && /cursor=/.test(listGets().at(-1)?.search || ''), rows()[0]);
await click(btn('Next page'));
await until(() => rows()[0]?.includes('Person7959'));
await click(btn('Previous page'));
await until(() => rows()[0]?.includes('Person7979'));
check('and back', rows()[0]?.includes('Person7979'), rows()[0]);

await click([...document.querySelectorAll('button')].find((b) => text(b).trim() === 'Customers'));
await until(() => text().includes('2,000 contacts'));
check('Customers view: the server filters, right total', text().includes('2,000 contacts') && rows()[0]?.includes('Person7996') && /status=customer/.test(listGets().at(-1)?.search || ''), `${rows()[0]} ${text().match(/[\d,]+ contacts/)?.[0]}`);
await click([...document.querySelectorAll('button')].find((b) => text(b).trim() === 'All' || text(b).trim() === 'All Contacts'));
await until(() => text().includes('8,000 contacts'));
check('back to all contacts', text().includes('8,000 contacts'));

const search = document.querySelector('input[aria-label="Search contacts"]');
const before = listGets().length;
for (const t of ['P', 'Pe', 'Person7', 'Person77']) await setValue(search, t);
await until(() => text().includes('111 contacts'), 6000);
check('search: the server\'s answer with its total', text().includes('111 contacts') && rows().every((r) => r.includes('Person77')), text().match(/[\d,]+ contacts/)?.[0]);
check('typing asks once, for the last text', listGets().slice(before).filter((r) => /q=/.test(r.search)).length === 1 && /q=Person77/.test(listGets().at(-1).search), JSON.stringify(listGets().slice(before).map((r) => r.search)));
await setValue(search, 'zebra');
await until(() => text().includes('8 contacts'), 6000);
check('finds by last name', rows().length === 8 && rows().every((r) => r.includes('Zebra')), rows().join(' | ').slice(0, 300));
await setValue(search, '');
await until(() => text().includes('8,000 contacts'), 6000);

await click([...document.querySelectorAll('button')].find((b) => /^Sort:/.test(text(b).trim())));
await click([...document.querySelectorAll('[role="menuitemradio"]')].find((b) => text(b).includes('Oldest First')));
await until(() => rows()[0]?.includes('Person0 ') || /Person0\D/.test(rows()[0] || ''));
check('oldest first: sorted by the server', /Person0\D/.test(rows()[0] || '') && /direction=asc/.test(listGets().at(-1)?.search || ''), rows()[0]);
await click([...document.querySelectorAll('button')].find((b) => /^Sort:/.test(text(b).trim())));
await click([...document.querySelectorAll('[role="menuitemradio"]')].find((b) => text(b).includes('Newest First')));
await until(() => rows()[0]?.includes('Person7999'));

const boxes = () => [...document.querySelectorAll('tbody input[type="checkbox"], tbody [role="checkbox"]')];
await click(boxes()[0]);
await click(btn('Next page'));
await until(() => rows()[0]?.includes('Person7979'));
await click(boxes()[0]);
check('a selection over two pages is kept', text().includes('2 selected'));
const gotRowsBefore = listGets().length;
await click(btnStarting('Select All 8,000'));
await until(() => text().includes('8,000 selected'));
check('Select All selects all 8,000 (ids from the server, no rows downloaded)', text().includes('8,000 selected') && asked('GET', /\/contacts\/ids$/).length === 1 && listGets().length === gotRowsBefore, `${text().match(/[\d,]+ selected/)?.[0]}`);
await click(btn('Send Email'));
check('a bulk email to more than 5,000 says the limit instead of failing later', toasts.list.some((t) => /at most 5,000/.test(t.message)), JSON.stringify(toasts.list.slice(-2)));

// export the 8,000 selected: a server job, then the file
let downloaded = null;
w.URL.createObjectURL = (blob) => { downloaded = blob; return 'blob:x'; }; w.URL.revokeObjectURL = () => {};
globalThis.URL.createObjectURL = w.URL.createObjectURL; globalThis.URL.revokeObjectURL = w.URL.revokeObjectURL;
await click(btn('Export'));
await until(async () => (await q("SELECT 1 FROM jobs WHERE type = 'contacts_export'")).length === 1);
await drainJobs();
await until(() => downloaded !== null, 15000);
const csv = downloaded ? await downloaded.text() : '';
const lines = csv.replace(/^\uFEFF/, '').split('\r\n').filter(Boolean);
check('export: every contact once, one header (server job)', lines.length === N + 1 && new Set(lines.slice(1).map((l) => l.split(',').at(-1))).size === N, `${lines.length} lines`);

// the contact page of one of the 8,000: its place in the whole list and previous / next from the server
await act(async () => { root.unmount(); });
const ContactDetail = await load('/src/pages/account/ContactDetail.jsx');
let here_ = '';
const Probe = () => { here_ = useLocation().pathname; return null; };
const mid = 'big' + String(2500).padStart(17, '0');
document.body.innerHTML = '<div id="root"></div>';
root = createRoot(document.getElementById('root'));
await act(async () => {
  root.render(h(MemoryRouter, { initialEntries: [{ pathname: `/account/S1/contacts/${mid}`, state: { listSpec: { sortField: 'created_date', sortDirection: 'desc' } } }] }, h(Probe), h(ConfirmHost), h(Routes, null, h(Route, { path: '/account/:accountId/contacts/:contactId', element: h(ContactDetail) }))));
});
await until(() => document.querySelector('[data-testid="contact-position"]'), 8000);
check('contact page: "5,500 / 8,000" for a contact deep in the list', document.querySelector('[data-testid="contact-position"]')?.textContent.replace(/\s+/g, ' ').trim() === '5,500 / 8,000', document.querySelector('[data-testid="contact-position"]')?.textContent);
const visited = [mid];
for (let i = 0; i < 3; i++) {
  const from = here_;
  await click(btn('Next contact'));
  await until(() => here_ !== from && document.querySelector('[data-testid="contact-position"]'));
  visited.push(here_.split('/').pop());
}
check('contact page: Next goes to older contacts, none skipped', JSON.stringify(visited.map((v) => Number(v.slice(3)))) === JSON.stringify([2500, 2499, 2498, 2497]), visited.join(' '));
await act(async () => { root.unmount(); });
await mount();
await until(() => rows().length === 20);
await click(boxes()[0]);
await click(btnStarting('Select All 8,000'));
await until(() => text().includes('8,000 selected'));

// bulk delete of 8,000: a server job, the contacts go to the Recycle Bin
await click([...document.querySelectorAll('[aria-label="Bulk actions for selected contacts"] button')].find((b) => text(b).trim() === 'Delete'));
await until(() => btnStarting('Delete 8,000 Contacts'));
const confirmInput = document.querySelector('#confirm-delete-input');
if (confirmInput) await setValue(confirmInput, 'DELETE');
const confirmBtn = [...document.querySelectorAll('button')].filter((b) => /^Delete/.test(text(b).trim()) && !b.disabled).at(-1);
await click(confirmBtn);
await until(async () => (await q("SELECT 1 FROM jobs WHERE type = 'contacts_delete'")).length === 1);
const delJob = (await q("SELECT total FROM jobs WHERE type = 'contacts_delete'"))[0];
await drainJobs();
const binned = (await q("SELECT count(*)::int AS n FROM contacts WHERE sub_account_id = 'S1' AND deleted_at IS NOT NULL"))[0].n;
check('bulk delete of 8,000 runs as a server job; the contacts are in the Recycle Bin', delJob?.total === N && binned === N, `${delJob?.total} ${binned}`);

check('Firebase is used for sign-in only: no Firestore reads, no callables', (mock.reads.docs || 0) === 0 && callableNames.length === 0, `${JSON.stringify(mock.reads.byColl)} ${callableNames.join(',')}`);
await act(async () => { root.unmount(); });

// jsdom has no navigation (the CSV download's link click); this sub-account has no Twilio numbers on the test server.
const realErrors = errors.filter((e) => !/act\(|not wrapped|ReactDOMTestUtils|validateDOMNesting|navigation to another Document|Failed to load Twilio numbers/.test(e));
check('no React errors or unhandled rejections', realErrors.length === 0, realErrors.slice(0, 6).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 900)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
setEmailResolver(null);
await server.close();
await api.close();
await pgdb.stop();
process.exit(fails.length ? 1 : 0);
