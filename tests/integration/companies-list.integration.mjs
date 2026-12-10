/**
 * Integration test: Contacts > Companies list (GHL parity): Filters (all / any rules), Sort by any column (menu and
 * header clicks), the column chooser (kept per sub-account) and bulk select with Export and Delete. Mounted for real in
 * jsdom; companies come from an in-memory stand-in for the VPS API.
 * Run: node tests/integration/companies-list.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/contacts', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.localStorage = w.localStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; globalThis.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.IntersectionObserver = RO;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
w.URL.createObjectURL = () => 'blob:x'; w.URL.revokeObjectURL = () => {};
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
console.warn = () => {};

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const API = here('./companies-api-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: here('./firebase-mock.js') })),
    { find: /^sonner$/, replacement: here('./sonner-mock.js') },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
    { find: /^@\/lib\/contactsApi$/, replacement: API },
    { find: /^@\/lib\/contactsWrite$/, replacement: API },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { db } = await server.ssrLoadModule(API);
const { toasts } = await server.ssrLoadModule(here('./sonner-mock.js'));
const { default: CompaniesView } = await server.ssrLoadModule('/src/components/contacts/tabs/CompaniesView.jsx');
const { MemoryRouter } = await server.ssrLoadModule('react-router-dom');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); }); await settle(); };
const open = async (el) => { // Radix triggers open on pointerdown
  await act(async () => { el.dispatchEvent(new w.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
  await settle();
};
const btn = (label) => [...document.querySelectorAll('button')].find((b) => norm(b.textContent) === label || b.getAttribute('aria-label') === label);
const setValue = async (el, value) => {
  const proto = el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : w.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
  await settle(3);
};
const rowNames = () => [...document.querySelectorAll('tbody tr')].map((tr) => norm(tr.querySelectorAll('td')[1]?.querySelector('button')?.textContent || ''));
const headers = () => [...document.querySelectorAll('thead th')].map((th) => norm(th.textContent)).filter(Boolean);

db.companies = [
  { id: 'c1', name: 'Acme', industry: 'Retail', city: 'Austin', state: 'TX', country: 'US', website: 'acme.test' },
  { id: 'c2', name: 'Beta Health', industry: 'Health', city: 'Boston', state: 'MA', country: 'US', custom_fields: { f1: 'Gold' } },
  { id: 'c3', name: 'Cobalt', industry: 'Retail', city: 'Austin', state: 'TX', country: 'US' },
];
const contacts = [
  { id: 'p1', first_name: 'Ann', company: 'Acme' }, { id: 'p2', first_name: 'Bo', company: 'Acme' },
  { id: 'p3', first_name: 'Cy', company: 'Cobalt' },
];
const root = createRoot(document.getElementById('root'));
await act(async () => { root.render(h(MemoryRouter, null, h(React.Fragment, null, h(CompaniesView, { accountId: 'acc1', contacts, companyFields: [{ id: 'f1', field_name: 'Account Tier', field_type: 'Text' }, { id: 'f2', field_name: 'Business Website', field_type: 'Text' }] }), h(ConfirmHost)))); });
await settle(15);

check('table lists the companies, most contacts first', JSON.stringify(rowNames()) === JSON.stringify(['Acme', 'Cobalt', 'Beta Health']), JSON.stringify(rowNames()));

// Sort: header click on Company sorts A-Z, again Z-A
const companyHeader = [...document.querySelectorAll('thead th button')].find((b) => norm(b.textContent).startsWith('Company'));
await click(companyHeader);
check('header click sorts by name ascending', JSON.stringify(rowNames()) === JSON.stringify(['Acme', 'Beta Health', 'Cobalt']), JSON.stringify(rowNames()));
await click([...document.querySelectorAll('thead th button')].find((b) => norm(b.textContent).startsWith('Company')));
check('second click sorts descending', JSON.stringify(rowNames()) === JSON.stringify(['Cobalt', 'Beta Health', 'Acme']), JSON.stringify(rowNames()));
const sortSelect = document.querySelector('select[aria-label="Sort"]');
check('sort menu offers every column both ways', sortSelect && sortSelect.options.length >= 2 * 14 + 1, String(sortSelect?.options.length));
await setValue(sortSelect, '');
check('sort menu back to most contacts first', rowNames()[0] === 'Acme' && rowNames()[2] === 'Beta Health', JSON.stringify(rowNames()));

// Filters: city is Austin AND industry is Retail -> Acme, Cobalt; then "any" with industry Health
await open(btn('Filters'));
await click(btn('Add filter'));
let selects = [...document.querySelectorAll('select[aria-label="Field"]')];
await setValue(selects[0], 'city');
await setValue(document.querySelector('select[aria-label="Condition"]'), 'is');
await setValue(document.querySelector('input[aria-label="Value"]'), 'austin');
check('one filter: city is Austin', JSON.stringify(rowNames().sort()) === JSON.stringify(['Acme', 'Cobalt']), JSON.stringify(rowNames()));
await click(btn('Add filter'));
selects = [...document.querySelectorAll('select[aria-label="Field"]')];
await setValue(selects[1], 'industry');
await setValue([...document.querySelectorAll('select[aria-label="Condition"]')][1], 'is');
await setValue([...document.querySelectorAll('input[aria-label="Value"]')][1], 'Health');
check('all filters: nothing is in Austin and Health', document.body.textContent.includes('No companies match') || rowNames().length === 0, JSON.stringify(rowNames()));
await setValue(document.querySelector('select[aria-label="Show companies that match"]'), 'any');
check('any filter: all three', rowNames().length === 3, JSON.stringify(rowNames()));
check('Filters button counts the rules', norm(btn('Filters')?.textContent || '').includes('2'), norm(btn('Filters')?.textContent || ''));
await click(btn('Clear filters'));
check('clear filters shows all', rowNames().length === 3, JSON.stringify(rowNames()));
await act(async () => { document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await settle();

// Columns: add Industry and Country, hide Phone; kept in localStorage per sub-account
await open(btn('Columns 6/14') || [...document.querySelectorAll('button')].find((b) => norm(b.textContent).startsWith('Columns')));
const colItem = (label) => [...document.querySelectorAll('[role="menuitemcheckbox"]')].find((b) => norm(b.textContent) === label);
await click(colItem('Industry'));
await click(colItem('Country'));
await click(colItem('Phone'));
check('column chooser shows Industry and Country, hides Phone', headers().includes('Industry') && headers().includes('Country') && !headers().includes('Phone'), JSON.stringify(headers()));
check('Company cannot be hidden', colItem('Company')?.disabled === true);
check('columns saved per sub-account', JSON.parse(localStorage.getItem('companies.columns.acc1') || '[]').includes('country'));
const cobaltRow = [...document.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes('Cobalt'));
check('plain column shows the value', cobaltRow?.textContent.includes('US'));
await act(async () => { document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await settle();

// Bulk select: tick two, Export, Delete
const tick = async (name) => { const cb = document.querySelector(`input[aria-label="Select ${name}"]`); await click(cb); };
await tick('Acme');
await tick('Cobalt');
check('bulk bar shows the count', document.body.textContent.includes('2 selected'));
check('select all offered', !!btn('Select all 3'));
toasts.list.length = 0;
await click([...document.querySelectorAll('[role="toolbar"] button')].find((b) => norm(b.textContent) === 'Export'));
check('export selected', toasts.list.some((t) => t.type === 'success' && /2/.test(t.message)), JSON.stringify(toasts.list));
await click([...document.querySelectorAll('[role="toolbar"] button')].find((b) => norm(b.textContent) === 'Delete'));
check('delete asks first', document.body.textContent.includes('Delete 2 companies?'));
const confirmBtn = [...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => /delete/i.test(norm(b.textContent)) && !/cancel/i.test(norm(b.textContent)));
await click(confirmBtn);
await settle(10);
check('delete removes the selected companies', db.deleted.sort().join(',') === 'c1,c3', db.deleted.join(','));
check('selection cleared', !document.body.textContent.includes('2 selected'));

// Edit: saved custom fields are shown and kept; a custom field that repeats the form's own input is left out
await click(btn('Edit Beta Health'));
check('edit form leaves out "Business Website" (the form has Website)', !document.body.textContent.includes('Business Website') && document.body.textContent.includes('Account Tier'));
await setValue(document.querySelector('#biz-domain'), 'beta.test');
await act(async () => { document.querySelector('#biz-domain').closest('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); });
await settle(10);
check('editing a company keeps its custom fields', db.updated[0]?.custom_fields?.f1 === 'Gold', JSON.stringify(db.updated));
check('domain is saved', db.updated[0]?.domain === 'beta.test', JSON.stringify(db.updated));

// Add: "Save and add another" saves and stays open, empty; a failed save never says "added"
const nameInput = () => document.querySelector('#biz-domain')?.closest('form').querySelector('input');
await click(btn('Add Company'));
check('titled Company', document.body.textContent.includes('Add New Company'));
await setValue(nameInput(), 'Delta');
await setValue(document.querySelector('#biz-country'), 'Canada');
await click(btn('Save and add another'));
await settle(10);
check('save and add another saves', db.created[0]?.name === 'Delta' && db.created[0]?.country === 'Canada', JSON.stringify(db.created));
check('and leaves an empty form open', nameInput()?.value === '', String(nameInput()?.value));
db.failCreate = true;
toasts.list.length = 0;
await setValue(nameInput(), 'Echo');
await click(btn('Save Company'));
await settle(10);
check('a failed save is reported as failed', !toasts.list.some((t) => t.type === 'success') && toasts.list.some((t) => t.type === 'error'), JSON.stringify(toasts.list));
await act(async () => { document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await settle();
check('Escape closes the form', !nameInput());

// Saved lists: save the view as a list, change it, save the change, back to All, delete it
await setValue(document.querySelector('select[aria-label="Sort"]'), document.querySelector('select[aria-label="Sort"]').options[1].value);
await click(btn('List'));
await setValue(document.querySelector('input[aria-label="List name"]'), 'By name');
await act(async () => { document.querySelector('input[aria-label="List name"]').closest('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); });
await settle(10);
check('a list is saved with its sort', db.lists[0]?.name === 'By name' && !!db.lists[0]?.sort?.key, JSON.stringify(db.lists));
check('and opened, with nothing left to save', btn('By name')?.getAttribute('aria-pressed') === 'true' && !btn('Save changes to list'));
await setValue(document.querySelector('select[aria-label="Sort"]'), '');
check('changing the view offers to save it', !!btn('Save changes to list'));
await click(btn('Save changes to list'));
check('the change is saved', db.lists[0]?.sort === null, JSON.stringify(db.lists));
await open(btn('Options for the list By name'));
await click([...document.querySelectorAll('[role="menuitem"]')].find((b) => norm(b.textContent) === 'Delete list'));
await click([...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => norm(b.textContent) === 'Delete list'));
await settle(10);
check('the list is deleted, the companies stay', db.lists.length === 0 && !btn('By name') && rowNames().length > 0, JSON.stringify(db.lists));

const page = await server.ssrLoadModule('/src/components/contacts/tabs/CompaniesView.jsx');
check('module loaded', !!page.default);
check('no React errors', !errors.some((e) => /Warning|Error/.test(e)), errors.join(' | '));

await act(async () => root.unmount());
await server.close();
let failed = 0;
for (const [s, n, d] of results) { if (s === 'FAIL') failed += 1; console.log(`${s}  ${n}${d ? `  -> ${d}` : ''}`); }
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
