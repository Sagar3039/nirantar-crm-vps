/**
 * Integration test: Contacts of a LARGE sub-account (8,000 contacts and as many "Contact created" activities), mounted
 * for real in jsdom against the in-memory Firebase fake. A sub-account with 78,000 contacts froze the tab because the
 * page downloaded all of them. Checks:
 *   the page opens reading a handful of documents, shows the first page, the right total and page count
 *   next / previous page, saved views (Leads), tag filter, sort, search (quick matches, then the server's answer)
 *   "Select All 8,000" selects everyone without downloading them; bulk delete and bulk SMS limits; export in parts
 *   Duplicates, Smart Lists (counts) and Companies come from the server
 *   a small sub-account still works in the browser, without calling the server
 * Run: node tests/integration/contacts-large.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/big/contacts', pretendToBeVisual: true });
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
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
// Bulk jobs and Bulk Actions are VPS only (Firebase is sign-in only): the in-memory server answers through a fake VPS API
const { backendEnv: vpsBackendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv: vpsEffectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
const { installVpsFakeApi } = await import('./vps-fake-api.mjs');
const vpsApi = installVpsFakeApi({ mock, backendEnv: vpsBackendEnv, effectiveEnv: vpsEffectiveEnv, accounts: [] });
const vpsApiRequests = () => vpsApi.requests;
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
const { toasts } = await server.ssrLoadModule(SONNER);
const { default: AccountContacts } = await server.ssrLoadModule('/src/pages/account/AccountContacts.jsx');
const data = await server.ssrLoadModule('/src/lib/contactsData.js');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;
const model = createRequire(import.meta.url)('../../functions/src/contacts/listModel.js');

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

// ---- data -------------------------------------------------------------------------------------------------------
const { store, reads } = mock;
const N = 8000;
store.clear();
store.set('SubAccount/big', { name: 'Big', agency_id: 'ag1', timezone: 'Asia/Kolkata' });
store.set('SubAccount/small', { name: 'Small', agency_id: 'ag1', timezone: 'Asia/Kolkata' });
for (let i = 0; i < N; i++) {
  const id = `c${String(i).padStart(5, '0')}`;
  store.set(`Contact/${id}`, {
    sub_account_id: 'big', first_name: `Person${i}`, last_name: i % 1000 === 7 ? 'Zebra' : 'Smith', email: `p${i % 7990}@x.com`, phone: `+1913555${String(i).padStart(4, '0')}`,
    company: i % 2 ? 'Garmin' : 'ISPN', status: i % 4 ? 'lead' : 'customer', source: 'salesql', tags: i % 3 ? ['salesql'] : ['VIP'],
    created_date: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(), updated_at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(),
  });
  store.set(`Activity/contact_created_${id}`, { sub_account_id: 'big', type: 'contact', contact_id: id, title: 'Contact created', created_date: '2026-01-01T00:00:00.000Z' });
}
for (let i = 0; i < 30; i++) store.set(`Contact/s${i}`, { sub_account_id: 'small', first_name: `Tiny${i}`, last_name: 'Co', email: `t${i}@x.com`, status: 'lead', tags: ['x'], created_date: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString() });
store.set('SmartList/sl1', { sub_account_id: 'big', name: 'Zebras', filters: { match: 'all', groups: [{ match: 'all', conditions: [{ field: 'last_name', operator: 'is', value: 'zebra' }] }] } });

const serverCalls = [];
const bigRows = () => [...store.entries()].filter(([k, v]) => k.startsWith('Contact/') && v.sub_account_id === 'big').map(([k, v]) => ({ id: k.slice(8), ...v }));
let answerDelay = 0;
mock.callables.contactsQuery = async (p) => {
  serverCalls.push(p);
  if (answerDelay) await new Promise((r) => setTimeout(r, answerDelay));
  const list = (spec) => {
    const s = model.cleanSpec(spec);
    const saved = s.listId ? { id: s.listId, ...store.get(`SmartList/${s.listId}`) } : null;
    return model.sortContacts(bigRows().filter(model.buildMatcher(s, { list: saved })), s);
  };
  switch (p.action) {
    case 'warm': return { ready: true };
    case 'page': { const l = list(p.spec); return { total: l.length, page: p.page, contacts: l.slice((p.page - 1) * p.pageSize, p.page * p.pageSize) }; }
    case 'ids': { const l = list(p.spec); return { total: l.length, ids: l.map((c) => c.id) }; }
    case 'rows': { const l = p.ids ? p.ids.map((id) => ({ id, ...store.get(`Contact/${id}`) })) : list(p.spec); const part = p.ids ? l : l.slice(p.offset, p.offset + p.limit); return { total: l.length, rows: part.map(model.compact), next: !p.ids && p.offset + part.length < l.length ? p.offset + part.length : null }; }
    case 'full': { const l = p.ids ? p.ids.map((id) => ({ id, ...store.get(`Contact/${id}`) })) : list(p.spec); const part = p.ids ? l : l.slice(p.offset, p.offset + p.limit); return { total: l.length, contacts: part, next: !p.ids && p.offset + part.length < l.length ? p.offset + part.length : null }; }
    case 'counts': return { total: N, lists: Object.fromEntries((p.lists || []).map((id) => [id, list({ listId: id }).length])), specs: (p.specs || []).map((s) => list(s).length) };
    case 'facets': return { total: N, ...model.facets(bigRows()) };
    case 'duplicates': { const g = model.duplicateGroups(bigRows()); return { total: g.length, groups: g.slice(0, p.limit) }; }
    default: throw new Error(`unexpected ${p.action}`);
  }
};
let job = null;
mock.callables.bulkJobs = async (p) => { job = p; return { actionId: 'b1', total: p.contactIds.length, status: 'queued' }; };
mock.callables.crmListAssignees = async () => ({ assignees: [] });

const root = createRoot(document.getElementById('root'));
const open = async (acc) => {
  await act(async () => {
    root.render(h(React.Fragment, { key: acc },
      h(MemoryRouter, { initialEntries: [`/account/${acc}/contacts`] }, h(Routes, null, h(Route, { path: '/account/:accountId/*', element: h(AccountContacts) }))),
      h(ConfirmHost)));
  });
  await settle(25);
};
const resetReads = () => { reads.docs = 0; reads.byColl = {}; reads.largest = 0; };

// ---- opening ----------------------------------------------------------------------------------------------------
resetReads();
await open('big');
check('opens without downloading the contacts', (reads.byColl.Contact || 0) <= 60 && (reads.byColl.Activity || 0) === 0 && reads.largest <= 60, JSON.stringify(reads));
check('opening asks the server for nothing heavy', serverCalls.length === 0, JSON.stringify(serverCalls.map((c) => c.action)));
check('shows the newest 20, the total and the page count', rows().length === 20 && rows()[0].includes('Person7999') && text(table()).includes('8,000 contacts') && text(table()).includes('Page 1 of 400') && text(table()).includes('1–20 of 8,000'), text(table()).slice(0, 500));
check('the tab shows the real total', [...document.querySelectorAll('[role="tab"], button, a')].some((t) => /^Contacts\s*8,?000$/.test(text(t))), text().slice(0, 300));

// ---- paging -----------------------------------------------------------------------------------------------------
resetReads();
await click(btn('Next page'), 'Next page');
check('next page', rows()[0].includes('Person7979') && text(table()).includes('21–40 of 8,000'), rows()[0]);
await click(btn('Next page'), 'Next page');
await click(btn('Previous page'), 'Previous page');
check('and back', rows()[0].includes('Person7979'), rows()[0]);
check('each page reads only itself', reads.byColl.Contact <= 70, JSON.stringify(reads));

// ---- saved views and filters ------------------------------------------------------------------------------------
await click(btn('Customers'), 'Customers');
check('Customers view: right contacts and total', text(table()).includes('2,000 contacts') && rows().length === 20 && rows()[0].includes('Person7996'), `${rows()[0]} ${text(table()).match(/[\d,]+ contacts/)?.[0]}`);
await click([...document.querySelectorAll('button')].find((b) => text(b).trim() === 'Zebras'), 'Zebras list');
check('a saved list with conditions is worked out on the server', rows().length === 8 && text(table()).includes('8 contacts') && serverCalls.at(-1)?.spec?.listId === 'sl1', JSON.stringify(serverCalls.at(-1)));
await click(btn('All Contacts') || btn('All'), 'All contacts');
check('back to all contacts', text(table()).includes('8,000 contacts'));

// ---- search -----------------------------------------------------------------------------------------------------
answerDelay = 400;
const search = table().querySelector('input[aria-label="Search contacts"]');
await setValue(search, 'Person77', 'input', 1);
await settle(28);
check('quick matches show while the server looks', rows().some((r) => r.includes('Person77')) , rows().slice(0, 3).join(' | '));
await settle(40);
check('then the server\'s full answer with its total', text(table()).includes('111 contacts') && rows().length === 20, text(table()).match(/[\d,]+ contacts/)?.[0]);
answerDelay = 0;
const before = serverCalls.length;
for (const t of ['z', 'ze', 'zeb', 'zebra']) await setValue(search, t, 'input', 0);
await settle(40);
check('typing asks once, for the last text', serverCalls.slice(before).filter((c) => c.action === 'page').length === 1 && serverCalls.at(-1).spec.search === 'zebra', JSON.stringify(serverCalls.slice(before).map((c) => c.spec?.search)));
check('finds by last name', rows().length === 8 && rows().every((r) => r.includes('Zebra')));
await setValue(search, 'nobody at all', 'input', 40);
check('no match: says so, and clearing brings everyone back', text(table()).includes('No contacts match this view'), text(table()).slice(-300));
await click(btn('Clear Search and Filters'), 'clear', 30);
check('cleared', text(table()).includes('8,000 contacts') && rows().length === 20);

// ---- sort -------------------------------------------------------------------------------------------------------
await click([...document.querySelectorAll('button')].find((b) => /^Sort:/.test(text(b).trim())), 'Sort');
await click([...document.querySelectorAll('[role="menuitemradio"]')].find((b) => text(b).includes('Oldest First')), 'Oldest First', 20);
check('oldest first comes straight from the database', rows()[0].includes('Person0 ') || rows()[0].includes('Person0'), rows()[0]);
await click([...document.querySelectorAll('button')].find((b) => /^Sort:/.test(text(b).trim())), 'Sort');
await click([...document.querySelectorAll('[role="menuitemradio"]')].find((b) => text(b).includes('Business A–Z')), 'Business A-Z', 20);
check('other sorts come from the server', rows()[0].includes('Garmin') && serverCalls.at(-1).spec.sortField === 'company', JSON.stringify(serverCalls.at(-1)?.spec));
await click([...document.querySelectorAll('button')].find((b) => /^Sort:/.test(text(b).trim())), 'Sort');
await click([...document.querySelectorAll('[role="menuitemradio"]')].find((b) => text(b).includes('Newest First')), 'Newest First', 20);

// ---- selecting and bulk actions ---------------------------------------------------------------------------------
resetReads();
const boxes = () => [...table().querySelectorAll('tbody input[type="checkbox"], tbody [role="checkbox"]')];
await click(boxes()[0], 'first row');
await click(btn('Next page'), 'Next page');
await click(boxes()[0], 'first row of page 2');
check('a selection over two pages is kept', text(document.body).includes('2 selected'));
await click(btn('Select All 8,000'), 'Select All', 20);
check('Select All selects all 8,000 without downloading them', text(document.body).includes('8,000 selected') && (reads.byColl.Contact || 0) <= 60, JSON.stringify(reads));
await click(btn('Send Email'), 'Send Email', 15);
// the VPS works the recipients out itself: the dialog opens for all 8,000 and asks the server who can receive it
const preview = vpsApiRequests().filter((r) => r.path.endsWith('/email/bulk/preview')).at(-1);
check('a bulk email to all 8,000: the dialog opens and the server is asked who can receive it', Boolean(document.querySelector('[role="dialog"]')) && (preview?.body?.contactIds?.length === 8000 || Boolean(preview?.body?.filters)) && !toasts.list.some((t) => /at most 5,000/.test(t.message)), JSON.stringify({ preview: preview?.body && Object.keys(preview.body), dialog: Boolean(document.querySelector('[role="dialog"]')), toasts: toasts.list.slice(-2) }));
await click([...document.querySelectorAll('[role="dialog"] button')].find((b) => text(b).trim() === 'Cancel'), 'close the email dialog', 6);
await click([...document.querySelectorAll('button')].find((b) => text(b).trim() === 'Delete' || b.getAttribute('aria-label') === 'Delete'), 'Delete', 6);
const confirmDelete = [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find((b) => /^Delete/.test(text(b).trim()));
const typed = document.querySelector('[role="dialog"] input[type="text"], [role="alertdialog"] input');
if (typed) await setValue(typed, 'DELETE');
await click(confirmDelete, 'confirm delete', 15);
check('bulk delete gets all 8,000 ids', job?.op === 'delete' && job.contactIds.length === 8000, job ? `${job.op} ${job.contactIds.length}` : 'no job');

// ---- export -----------------------------------------------------------------------------------------------------
const more = btn('More actions') || btn('More options') || [...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /more/i.test(b.getAttribute('aria-label') || ''));
if (more) {
  await click(more, 'more menu', 4);
  await click([...document.querySelectorAll('[role="menuitem"], button')].find((b) => /Export/.test(text(b))), 'Export', 40);
  const csv = !downloaded ? '' : typeof downloaded.text === 'function' ? await downloaded.text() : await new Promise((resolve) => { const r = new w.FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(downloaded); });
  const lines = csv.split('\n');
  check('export: every contact once, one header, fetched in parts', lines.length === 8001 && lines.filter((l) => l.startsWith(lines[0].slice(0, 12))).length === 1 && serverCalls.filter((c) => c.action === 'full').length >= 16, `${lines.length} lines`);
} else check('export menu found', false, [...document.querySelectorAll('button[aria-haspopup]')].map((b) => b.getAttribute('aria-label')).join(','));

// ---- other tabs -------------------------------------------------------------------------------------------------
resetReads();
const tab = (label) => [...document.querySelectorAll('[role="tab"], nav button, button')].find((b) => text(b).replace(/[\d,]/g, '').trim() === label);
await click(tab('Duplicates'), 'Duplicates tab', 20);
check('Duplicates: found by the server', text().includes('Possible Duplicates') && text().includes('Same email') && text().includes('Merge'), text().slice(0, 500));
await click(tab('Smart Lists'), 'Smart Lists tab', 20);
check('Smart Lists: counted by the server', /Zebras.*?8/.test(text()) && serverCalls.some((c) => c.action === 'counts' && c.lists.includes('sl1')));
await click(tab('Companies'), 'Companies tab', 40);
check('Companies: grouped from compact rows', text().includes('Garmin') && text().includes('4,000 contacts') || text().includes('4000 contacts'), text().slice(0, 600));
check('none of the tabs downloads the contacts from the database', (reads.byColl.Contact || 0) <= 60 && (reads.byColl.Activity || 0) <= 300, JSON.stringify(reads.byColl));

// ---- a small sub-account ----------------------------------------------------------------------------------------
const callsBefore = serverCalls.length;
data.forgetContactCount();
await open('small');
check('small sub-account: the whole list, no server calls', text(table()).includes('30 contacts') && rows().length === 20 && rows()[0].includes('Tiny29') && serverCalls.length === callsBefore, `${text(table()).slice(0, 200)} ${serverCalls.length - callsBefore}`);
await setValue(table().querySelector('input[aria-label="Search contacts"]'), 'iny2', 'input', 8);
check('small sub-account: searches inside the words, at once', text(table()).includes('11 contacts'), text(table()).match(/[\d,]+ contacts?/)?.[0]);

check('no React errors', errors.length === 0, errors.slice(0, 5).join(' | '));
await act(async () => root.unmount());
await server.close();
for (const [s, name, detail] of results) console.log(`${s}  ${name}${detail ? `\n      ${detail}` : ''}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
