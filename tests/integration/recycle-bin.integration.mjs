/**
 * Integration test: Contacts > Recycle Bin, mounted for real in jsdom; the bulkJobs callable ("recycle_bin" ops) is a
 * small in-memory server (firebase-mock.js callables). Checks what a person sees and what is sent:
 *   rows with who deleted them and the days left; search goes to the server; select some, Restore Selected
 *   Delete Forever and Empty Recycle Bin only for admins, behind a confirmation (Empty needs EMPTY typed)
 *   one bulk delete (?bulk=): its rows and Restore All; the Bulk Actions log links a finished delete to it
 *   Settings > Export & Delete Data shows the same bin with a link to the Contacts tab
 * Run: node tests/integration/recycle-bin.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/contacts', pretendToBeVisual: true });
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
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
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
const { default: RecycleBinView } = await server.ssrLoadModule('/src/components/contacts/tabs/RecycleBinView.jsx');
const { default: BulkActionsView } = await server.ssrLoadModule('/src/components/contacts/tabs/BulkActionsView.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route, useLocation } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => el.textContent.replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const typeInto = async (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new w.Event('input', { bubbles: true })); });
};

// ---- the server: a bin of five contacts, two of them from one bulk delete ----------------------------------------------
const DAY = 86_400_000;
const now = Date.now();
let bin = [];
const calls = [];
const seedBin = () => {
  bin = [
    { id: 'c1', name: 'Asha Rao', email: 'asha@x.com', phone: '+91 98765 40001', deleted_at: new Date(now - DAY).toISOString(), days_left: 29, deleted_by: 'Priya', via: 'manual' },
    { id: 'c2', name: 'Bala Iyer', email: 'bala@x.com', deleted_at: new Date(now - 2 * DAY).toISOString(), days_left: 2, deleted_by: 'Agent', via: 'bulk', bulk_action_id: 'del9', bulk_action_title: 'Delete 2 contacts' },
    { id: 'c3', name: 'Chitra Nair', email: 'chitra@x.com', deleted_at: new Date(now - 2 * DAY).toISOString(), days_left: 28, deleted_by: 'Agent', via: 'bulk', bulk_action_id: 'del9', bulk_action_title: 'Delete 2 contacts' },
    { id: 'c4', name: 'Dev Shah', deleted_at: new Date(now - 3 * DAY).toISOString(), days_left: 27, deleted_by: 'Welcome', via: 'workflow' },
    { id: 'c5', name: 'Esha Paul', deleted_at: new Date(now - 4 * DAY).toISOString(), days_left: 26, deleted_by: 'System', via: 'system' },
  ];
  calls.length = 0;
};
mock.callables.bulkJobs = async (p) => {
  calls.push(p);
  if (p.action !== 'recycle_bin' || p.accountId !== 'acc1') return { error: 'wrong call' };
  if (p.op === 'list') {
    let rows = bin.filter((r) => !p.bulkActionId || r.bulk_action_id === p.bulkActionId);
    if (p.q) rows = rows.filter((r) => r.name.toLowerCase().startsWith(p.q.toLowerCase()) || (r.email || '').startsWith(p.q.toLowerCase()));
    return { items: rows, more: false, cursor: null, total: rows.length, retention_days: 30 };
  }
  if (p.op === 'restore') {
    const back = bin.filter((r) => p.ids.includes(r.id));
    bin = bin.filter((r) => !p.ids.includes(r.id));
    return { restored: back.length, already: 0, missing: p.ids.length - back.length, failed: 0, names: back.map((r) => r.name) };
  }
  if (p.op === 'restore_bulk_action') {
    const back = bin.filter((r) => r.bulk_action_id === p.bulkActionId);
    bin = bin.filter((r) => r.bulk_action_id !== p.bulkActionId);
    return { restored: back.length, already: 0, missing: 0, failed: 0, names: back.map((r) => r.name), more: false };
  }
  if (p.op === 'purge') {
    const n = bin.filter((r) => p.ids.includes(r.id)).length;
    bin = bin.filter((r) => !p.ids.includes(r.id));
    return { deleted: n };
  }
  if (p.op === 'empty') {
    const n = bin.length;
    bin = [];
    return { deleted: n, more: false };
  }
  return {};
};

let root;
let lastPath = '';
function PathSpy() { const l = useLocation(); lastPath = `${l.pathname}${l.search}`; return null; }
const mount = async (el, path = '/account/acc1/contacts?tab=recycle-bin') => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(React.Fragment, null,
      h(MemoryRouter, { initialEntries: [path] }, h(Routes, null,
        h(Route, { path: '/account/:accountId/*', element: h(React.Fragment, null, el, h(PathSpy)) }))),
      h(ConfirmHost)));
  });
  await settle(12);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const confirmBtn = (label) => [...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent.trim() === label);

// ---- staff with "delete contacts" (no admin) ----------------------------------------------------------------------------
seedBin();
let restoredCalls = 0;
await mount(h(RecycleBinView, { accountId: 'acc1', canPurge: false, onRestored: () => { restoredCalls++; } }));
check('lists every deleted contact with the count', ['Asha Rao', 'Bala Iyer', 'Chitra Nair', 'Dev Shah', 'Esha Paul'].every((n) => text().includes(n)) && text().includes('5 contacts'), text());
check('says who deleted each one', text().includes('Priya') && text().includes('Bulk action "Delete 2 contacts" · Agent') && text().includes('Workflow "Welcome"'), text());
check('shows the days left, warning in the last days', text().includes('29 days left') && text().includes('2 days left'), text());
check('the 30-day rule is explained', text().includes('stay here for 30 days'), text());
check('no Delete Forever / Empty for non-admins', !btn('Empty Recycle Bin') && !btn('Delete Asha Rao forever'), text());

const search = document.querySelector('input[type="search"]');
await typeInto(search, 'bal');
await settle(30);
check('search asks the server', calls.some((c) => c.op === 'list' && c.q === 'bal') && text().includes('Bala Iyer') && !text().includes('Asha Rao'), JSON.stringify(calls.slice(-1)));
await typeInto(search, '');
await settle(30);

await click(btn('Restore Asha Rao'));
check('restore one: the server is asked for that contact', calls.some((c) => c.op === 'restore' && JSON.stringify(c.ids) === '["c1"]'), JSON.stringify(calls.slice(-1)));
check('restore one: it leaves the list, the page is told, and a toast names it', !text().includes('Asha Rao') && restoredCalls === 1 && toasts.list.some((t) => t.type === 'success' && t.message === 'Restored Asha Rao.'), JSON.stringify(toasts.list));

const boxes = () => [...document.querySelectorAll('button[role="checkbox"]')];
await click(boxes().find((b) => b.getAttribute('aria-label') === 'Select Dev Shah'));
await click(boxes().find((b) => b.getAttribute('aria-label') === 'Select Esha Paul'));
check('selecting shows the selection bar', text().includes('2 contacts selected') && Boolean(btn('Restore Selected')), text());
check('no Delete Forever in the selection bar for non-admins', !btn('Delete Forever'), text());
await click(btn('Restore Selected'));
const sent = calls.filter((c) => c.op === 'restore').pop();
check('Restore Selected sends both ids in one call', JSON.stringify([...sent.ids].sort()) === '["c4","c5"]', JSON.stringify(sent));
check('Restore Selected: both gone, toast with the count', !text().includes('Dev Shah') && !text().includes('Esha Paul') && toasts.list.some((t) => t.message === 'Restored 2 contacts.'), JSON.stringify(toasts.list));
await unmount();

// ---- admin --------------------------------------------------------------------------------------------------------------
seedBin();
toasts.list.length = 0;
await mount(h(RecycleBinView, { accountId: 'acc1', canPurge: true }));
check('admins get Empty Recycle Bin and Delete Forever', Boolean(btn('Empty Recycle Bin')) && Boolean(btn('Delete Asha Rao forever')), text());
await click(btn('Delete Asha Rao forever'));
check('Delete Forever asks first', text().includes('Delete Asha Rao forever?') && text().includes('can never be restored'), text());
check('nothing is deleted before the answer', !calls.some((c) => c.op === 'purge'));
await click(confirmBtn('Delete Forever'));
check('Delete Forever: the server is asked, the row goes', calls.some((c) => c.op === 'purge' && JSON.stringify(c.ids) === '["c1"]') && !text().includes('Asha Rao'), text());

await click(btn('Empty Recycle Bin'));
const emptyConfirm = confirmBtn('Empty Recycle Bin');
check('Empty needs EMPTY typed: the button starts locked', emptyConfirm && emptyConfirm.disabled, String(emptyConfirm?.disabled));
await typeInto(document.getElementById('confirm-type'), 'EMPTY');
await settle(4);
check('typing EMPTY unlocks it', confirmBtn('Empty Recycle Bin') && !confirmBtn('Empty Recycle Bin').disabled);
await click(confirmBtn('Empty Recycle Bin'));
await settle(8);
check('Empty: the server empties it and the list is empty', calls.some((c) => c.op === 'empty') && text().includes('The Recycle Bin Is Empty') && toasts.list.some((t) => t.message.includes('4 contacts deleted forever')), text());
await unmount();

// ---- one bulk delete (?bulk=) ---------------------------------------------------------------------------------------------
seedBin();
toasts.list.length = 0;
let cleared = 0;
await mount(h(RecycleBinView, { accountId: 'acc1', canPurge: false, bulkActionId: 'del9', onClearBulk: () => { cleared++; } }), '/account/acc1/contacts?tab=recycle-bin&bulk=del9');
check('bulk view: only that bulk delete\'s contacts', text().includes('Bala Iyer') && text().includes('Chitra Nair') && !text().includes('Asha Rao') && text().includes('Bulk action "Delete 2 contacts"'), text());
check('bulk view: no search box, a Restore All button with the count', !document.querySelector('input[type="search"]') && Boolean(btn('Restore All 2')), text());
await click(btn('Restore All 2'));
await click(confirmBtn('Restore All'));
await settle(8);
check('Restore All: one bulk restore call, both back', calls.some((c) => c.op === 'restore_bulk_action' && c.bulkActionId === 'del9') && toasts.list.some((t) => t.message === 'Restored 2 contacts.'), JSON.stringify(toasts.list));
check('bulk view: afterwards nothing is left to restore', text().includes('Nothing Left to Restore'), text());
await click(btn('Show Everything'));
check('"Show Everything" leaves the bulk view', cleared === 1);
await unmount();

// ---- Bulk Actions log -> the bin -----------------------------------------------------------------------------------------
const iso = (ms) => new Date(ms).toISOString();
mock.store.clear();
mock.store.set('BulkAction/delDone', {
  schema_version: 2, sub_account_id: 'acc1', module: 'contacts', type: 'contacts_delete', runner: 'server', status: 'completed', total: 2, title: 'Delete 2 contacts',
  stats: { processed: 2, succeeded: 2, failed: 0, skipped: 0, deleted: 2 }, errors: [], error_count: 0, cancellable: false,
  created_by: { uid: 'u1', name: 'Agent', email: 'agent@example.com' }, created_by_uid: 'u1',
  created_at: iso(now - DAY), started_at: iso(now - DAY), completed_at: iso(now - DAY + 5000), updated_at: iso(now - DAY + 5000), audit_ids: [],
});
mock.store.set('BulkAction/tagDone', {
  schema_version: 2, sub_account_id: 'acc1', module: 'contacts', type: 'contacts_add_tags', runner: 'server', status: 'completed', total: 2, title: 'Add tag VIP',
  stats: { processed: 2, succeeded: 2, failed: 0, skipped: 0, changed: 2 }, errors: [], error_count: 0, cancellable: false,
  created_by: { uid: 'u1', name: 'Agent' }, created_by_uid: 'u1', created_at: iso(now - DAY), completed_at: iso(now - DAY + 5000), audit_ids: [],
});
await mount(h(BulkActionsView, { accountId: 'acc1', module: 'contacts' }), '/account/acc1/contacts?tab=bulk-actions');
await click(document.querySelector('button[title="Delete 2 contacts"]'));
const restoreLink = [...document.querySelectorAll('a')].find((a) => a.textContent.trim() === 'Restore Deleted Contacts');
check('Bulk Actions: a finished delete links to its contacts in the Recycle Bin', restoreLink && restoreLink.getAttribute('href') === '/account/acc1/contacts?tab=recycle-bin&bulk=delDone', restoreLink?.getAttribute('href') || text());
await unmount();
await mount(h(BulkActionsView, { accountId: 'acc1', module: 'contacts' }), '/account/acc1/contacts?tab=bulk-actions');
await click(document.querySelector('button[title="Add tag VIP"]'));
check('Bulk Actions: the tag run opened', text().includes('Run by Agent'), text());
check('Bulk Actions: other actions have no restore link', ![...document.querySelectorAll('a')].some((a) => a.textContent.trim() === 'Restore Deleted Contacts'), text());
await unmount();

// ---- Settings > Export & Delete Data ---------------------------------------------------------------------------------------
seedBin();
await mount(h(RecycleBinView, { accountId: 'acc1', canPurge: true, embedded: true }), '/account/acc1/settings-account?tab=data');
const open = [...document.querySelectorAll('a')].find((a) => a.textContent.trim() === 'Open in Contacts');
check('Settings: the same bin, linking to the Contacts tab', text().includes('Asha Rao') && open?.getAttribute('href') === '/account/acc1/contacts?tab=recycle-bin', open?.getAttribute('href') || text());
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
