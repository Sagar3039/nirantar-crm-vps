/**
 * Integration test: Contacts > Recycle Bin, mounted for real in jsdom. The bulkJobs callable answers with the REAL
 * Cloud Functions code (recycleBin/service.js for the single calls, recycleBin/binJob.js + bulkJobs.processJob for the
 * bulk ones) on the same in-memory store the page reads (server-jobs-bridge.mjs). Checks what a person sees and what
 * is sent:
 *   rows with who deleted them and the days left; search goes to the server; one row's Restore is one call
 *   Restore Selected / Delete Forever (selection) / Empty / Restore All are server jobs: progress shown while they run,
 *   a toast and a reloaded list when they end, and they finish with the tab closed (bell entry, Bulk Actions record)
 *   a job started elsewhere shows on the page and the list reloads when it ends
 *   Delete Forever and Empty Recycle Bin only for admins, behind a confirmation (Empty needs EMPTY typed)
 *   one bulk delete (?bulk=): its rows and Restore All; the Bulk Actions log links a finished delete to it
 *   Settings > Export & Delete Data shows the same bin with a link to the Contacts tab
 * Run: node tests/integration/recycle-bin.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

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
// Bulk Actions (tab and running jobs) are read from the VPS API only: the fake API serves the records the mock server writes
const { backendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
const { installVpsFakeApi } = await import('./vps-fake-api.mjs');
installVpsFakeApi({ mock, backendEnv, effectiveEnv, accounts: [] });
const { installStoreApi } = await import('./store-api.mjs');
installStoreApi({ mock, auth: (await server.ssrLoadModule('/src/lib/firebase.js')).auth }); // Firebase-zero: contact / tag / phone reads of the VPS
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
const { connectServerJobs } = await import('./server-jobs-bridge.mjs');
const serverJobs = connectServerJobs(mock, { uid: 'u1' });
const { default: RecycleBinView } = await server.ssrLoadModule('/src/components/contacts/tabs/RecycleBinView.jsx');
const { default: BulkActionsView } = await server.ssrLoadModule('/src/components/contacts/tabs/BulkActionsView.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route, useLocation } = await server.ssrLoadModule('react-router-dom');
const model = createRequire(import.meta.url)('../../functions/src/recycleBin/model.js');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => el.textContent.replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const btnStarting = (label) => [...document.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim().startsWith(label));
const typeInto = async (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new w.Event('input', { bubbles: true })); });
};
// the Bulk Actions records reach the page through the VPS live stream (a debounced reload, ~300 ms)
const live = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 450)); }); await settle(4); };
const idle = async () => { await act(async () => { await serverJobs.idle(); }); await settle(12); await live(); };

// ---- the server's data: a bin of five contacts, two of them from one bulk delete -----------------------------------------
const DAY = 86_400_000;
const { store } = mock;
const calls = [];
const realBulkJobs = mock.callables.bulkJobs;
mock.callables.bulkJobs = async (p) => { calls.push(p); return realBulkJobs(p); };
const entry = (id, data, { daysAgo, actor = null, bulk = null }) => store.set(`RecycleBin/Contact_${id}`, model.buildEntry(id, { sub_account_id: 'acc1', agency_id: 'ag1', ...data }, {
  actor, bulkAction: bulk, now: Date.now() - daysAgo * DAY,
}));
const seedBin = () => {
  for (const k of [...store.keys()]) if (/^(RecycleBin|Contact|BulkAction|BulkActionChunk|AuditLog|Notification)\//.test(k)) store.delete(k);
  store.set('SubAccount/acc1', { agency_id: 'ag1', name: 'Acme' });
  store.set('Users/u1', { email: 'agent@example.com', full_name: 'Agent', status: 'active', role: 'agency_owner', agency_id: 'ag1' });
  store.set('BulkAction/del9', {
    schema_version: 2, sub_account_id: 'acc1', module: 'contacts', type: 'contacts_delete', runner: 'server', status: 'completed', total: 2, title: 'Delete 2 contacts',
    stats: { processed: 2, succeeded: 2, failed: 0, skipped: 0, deleted: 2 }, created_by_uid: 'u1', created_by: { uid: 'u1', name: 'Agent' }, created_at: new Date(Date.now() - 28 * DAY).toISOString(), audit_ids: [],
  });
  const agent = { type: 'user', id: 'u1', name: 'Agent' };
  entry('c1', { first_name: 'Asha', last_name: 'Rao', email: 'asha@x.com', phone: '+91 98765 40001' }, { daysAgo: 1, actor: { type: 'user', id: 'p1', name: 'Priya' } });
  entry('c2', { first_name: 'Bala', last_name: 'Iyer', email: 'bala@x.com' }, { daysAgo: 28, actor: agent, bulk: { id: 'del9', title: 'Delete 2 contacts' } });
  entry('c3', { first_name: 'Chitra', last_name: 'Nair', email: 'chitra@x.com' }, { daysAgo: 2, actor: agent, bulk: { id: 'del9', title: 'Delete 2 contacts' } });
  entry('c4', { first_name: 'Dev', last_name: 'Shah' }, { daysAgo: 3, actor: { type: 'workflow', id: 'wf1', name: 'Welcome' } });
  entry('c5', { first_name: 'Esha', last_name: 'Paul' }, { daysAgo: 4 });
  calls.length = 0;
  toasts.list.length = 0;
};
const jobsOf = (type) => [...store.entries()].filter(([k, v]) => k.startsWith('BulkAction/') && v.type === type).map(([k, v]) => ({ id: k.slice(11), ...v }));

let root;
function PathSpy() { useLocation(); return null; }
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
const boxes = () => [...document.querySelectorAll('button[role="checkbox"]')];

// ---- staff with "delete contacts" (no admin) ----------------------------------------------------------------------------
seedBin();
let restoredCalls = 0;
await mount(h(RecycleBinView, { accountId: 'acc1', canPurge: false, onRestored: () => { restoredCalls++; } }));
check('lists every deleted contact with the count', ['Asha Rao', 'Bala Iyer', 'Chitra Nair', 'Dev Shah', 'Esha Paul'].every((n) => text().includes(n)) && text().includes('5 contacts'), text());
// Firebase-zero: the VPS Recycle Bin rows carry who / how, not the bulk action's title (docs/vps/FIREBASE_ZERO.md gaps)
check('says who deleted each one', text().includes('Priya') && text().includes('Bulk action · Agent') && text().includes('Workflow "Welcome"'), text());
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
check('restore one: one call for that contact, no job', calls.some((c) => c.action === 'recycle_bin' && c.op === 'restore' && JSON.stringify(c.ids) === '["c1"]') && !jobsOf('contacts_restore').length, JSON.stringify(calls.slice(-1)));
check('restore one: it is back, leaves the list, the page is told, and a toast names it', store.has('Contact/c1') && !text().includes('Asha Rao') && restoredCalls === 1 && toasts.list.some((t) => t.type === 'success' && /^Restored (Asha Rao|1 contact)\.$/.test(t.message)), JSON.stringify(toasts.list));

await click(boxes().find((b) => b.getAttribute('aria-label') === 'Select Dev Shah'));
await click(boxes().find((b) => b.getAttribute('aria-label') === 'Select Esha Paul'));
check('selecting shows the selection bar', text().includes('2 contacts selected') && Boolean(btn('Restore Selected')), text());
check('no Delete Forever in the selection bar for non-admins', !btn('Delete Forever'), text());
serverJobs.pause();
await click(btn('Restore Selected'));
const sent = calls.filter((c) => c.action === 'recycle_bin_job').pop();
check('Restore Selected starts one server job with both ids', sent?.op === 'restore' && JSON.stringify([...sent.ids].sort()) === '["c4","c5"]', JSON.stringify(sent));
await settle(6);
await live();
check('while it runs: progress on the page, buttons locked, "you can close this tab"', text().includes('Restore 2 contacts from the Recycle Bin') && text().includes('closing this tab') && btnStarting('Restoring…')?.disabled === true, text());
serverJobs.resume();
await idle();
check('Restore Selected: both back and gone from the list, toast with the count', store.has('Contact/c4') && store.has('Contact/c5') && !text().includes('Dev Shah') && !text().includes('Esha Paul') && toasts.list.some((t) => t.message === 'Restored 2 contacts.'), JSON.stringify(toasts.list));
check('Restore Selected: the page is told, the progress line goes', restoredCalls === 2 && !document.querySelector('[data-bin-jobs]'), String(restoredCalls));
const restoreJob = jobsOf('contacts_restore')[0];
check('Restore Selected: a completed Bulk Actions record with the counts', restoreJob?.status === 'completed' && restoreJob.stats.succeeded === 2 && restoreJob.created_by_uid === 'u1', JSON.stringify(restoreJob));
await unmount();

// ---- admin --------------------------------------------------------------------------------------------------------------
seedBin();
await mount(h(RecycleBinView, { accountId: 'acc1', canPurge: true }));
check('admins get Empty Recycle Bin and Delete Forever', Boolean(btn('Empty Recycle Bin')) && Boolean(btn('Delete Asha Rao forever')), text());
await click(btn('Delete Asha Rao forever'));
check('Delete Forever asks first', text().includes('Delete Asha Rao forever?') && text().includes('can never be restored'), text());
check('nothing is deleted before the answer', !calls.some((c) => c.op === 'purge') && store.has('RecycleBin/Contact_c1'));
await click(confirmBtn('Delete Forever'));
check('Delete Forever (one row): one call, the row and the entry go', calls.some((c) => c.action === 'recycle_bin' && c.op === 'purge' && JSON.stringify(c.ids) === '["c1"]') && !text().includes('Asha Rao') && !store.has('RecycleBin/Contact_c1'), text());

await click(boxes().find((b) => b.getAttribute('aria-label') === 'Select Dev Shah'));
await click(boxes().find((b) => b.getAttribute('aria-label') === 'Select Esha Paul'));
await click(btn('Delete Forever'));
await click(confirmBtn('Delete Forever'));
await idle();
check('Delete Forever (selection): a server job; both gone; toast', calls.some((c) => c.action === 'recycle_bin_job' && c.op === 'purge') && !store.has('RecycleBin/Contact_c4') && !store.has('RecycleBin/Contact_c5')
  && !text().includes('Dev Shah') && toasts.list.some((t) => t.message === 'Deleted 2 contacts forever.'), JSON.stringify(toasts.list));

await click(btn('Empty Recycle Bin'));
const emptyConfirm = confirmBtn('Empty Recycle Bin');
check('Empty needs EMPTY typed: the button starts locked', emptyConfirm && emptyConfirm.disabled, String(emptyConfirm?.disabled));
await typeInto(document.getElementById('confirm-type'), 'EMPTY');
await settle(4);
check('typing EMPTY unlocks it', confirmBtn('Empty Recycle Bin') && !confirmBtn('Empty Recycle Bin').disabled);
serverJobs.pause();
await click(confirmBtn('Empty Recycle Bin'));
await settle(6);
await live();
check('Empty: a server job, shown while it runs', calls.some((c) => c.action === 'recycle_bin_job' && c.op === 'empty') && text().includes('Empty the Recycle Bin') && btnStarting('Emptying…'), text());
// the tab is closed while it runs: the server finishes it anyway
await unmount();
serverJobs.resume();
await act(async () => { await serverJobs.idle(); });
const emptyJob = jobsOf('contacts_bin_empty')[0];
check('Empty with the tab closed: the server finished it', emptyJob?.status === 'completed' && emptyJob.stats.deleted === 2 && ![...store.keys()].some((k) => k.startsWith('RecycleBin/')), JSON.stringify(emptyJob));
check('...a bell entry and an audit entry say so', [...store.entries()].some(([k, v]) => k.startsWith('Notification/') && v.type === 'bulk_action' && /Empty the Recycle Bin finished/.test(v.title))
  && store.get(`AuditLog/${emptyJob?.id}_bin_emptied`)?.action === 'contact.bin_emptied', [...store.keys()].filter((k) => /Notification|AuditLog/.test(k)).join(' '));
await mount(h(RecycleBinView, { accountId: 'acc1', canPurge: true }));
check('Empty: opening the bin again shows it empty', text().includes('The Recycle Bin Is Empty'), text());
await unmount();

// ---- a job started elsewhere ---------------------------------------------------------------------------------------------
seedBin();
serverJobs.pause();
await act(async () => { await mock.callables.bulkJobs({ action: 'recycle_bin_job', op: 'restore', accountId: 'acc1', ids: ['c1', 'c4'] }); });
await mount(h(RecycleBinView, { accountId: 'acc1', canPurge: false }));
check('a job started in another tab shows on the page', text().includes('Restore 2 contacts from the Recycle Bin') && text().includes('Asha Rao'), text());
serverJobs.resume();
await idle();
await live();
check('...and the list reloads when it ends', !text().includes('Asha Rao') && !text().includes('Dev Shah') && text().includes('Bala Iyer') && !document.querySelector('[data-bin-jobs]'), text());
await unmount();

// ---- one bulk delete (?bulk=) ---------------------------------------------------------------------------------------------
seedBin();
let cleared = 0;
await mount(h(RecycleBinView, { accountId: 'acc1', canPurge: false, bulkActionId: 'del9', onClearBulk: () => { cleared++; } }), '/account/acc1/contacts?tab=recycle-bin&bulk=del9');
check('bulk view: only that bulk delete\'s contacts', text().includes('Bala Iyer') && text().includes('Chitra Nair') && !text().includes('Asha Rao') && text().includes('Bulk action'), text());
check('bulk view: no search box, a Restore All button with the count', !document.querySelector('input[type="search"]') && Boolean(btn('Restore All 2')), text());
await click(btn('Restore All 2'));
await click(confirmBtn('Restore All'));
await idle();
check('Restore All: one server job for that bulk delete, both back', calls.some((c) => c.action === 'recycle_bin_job' && c.op === 'restore_bulk_action' && c.bulkActionId === 'del9')
  && store.has('Contact/c2') && store.has('Contact/c3') && toasts.list.some((t) => t.message === 'Restored 2 contacts.'), JSON.stringify(toasts.list));
check('Restore All: the job is named after the bulk delete', jobsOf('contacts_restore').some((j) => j.title === 'Undo bulk delete "Delete 2 contacts"' && j.status === 'completed'), JSON.stringify(jobsOf('contacts_restore')));
check('bulk view: afterwards nothing is left to restore', text().includes('Nothing Left to Restore'), text());
await click(btn('Show Everything'));
check('"Show Everything" leaves the bulk view', cleared === 1);
await unmount();

// ---- Bulk Actions log -> the bin -----------------------------------------------------------------------------------------
const iso = (ms) => new Date(ms).toISOString();
const now = Date.now();
store.clear();
store.set('BulkAction/delDone', {
  schema_version: 2, sub_account_id: 'acc1', module: 'contacts', type: 'contacts_delete', runner: 'server', status: 'completed', total: 2, title: 'Delete 2 contacts',
  stats: { processed: 2, succeeded: 2, failed: 0, skipped: 0, deleted: 2 }, errors: [], error_count: 0, cancellable: false,
  created_by: { uid: 'u1', name: 'Agent', email: 'agent@example.com' }, created_by_uid: 'u1',
  created_at: iso(now - DAY), started_at: iso(now - DAY), completed_at: iso(now - DAY + 5000), updated_at: iso(now - DAY + 5000), audit_ids: [],
});
store.set('BulkAction/tagDone', {
  schema_version: 2, sub_account_id: 'acc1', module: 'contacts', type: 'contacts_add_tags', runner: 'server', status: 'completed', total: 2, title: 'Add tag VIP',
  stats: { processed: 2, succeeded: 2, failed: 0, skipped: 0, changed: 2 }, errors: [], error_count: 0, cancellable: false,
  created_by: { uid: 'u1', name: 'Agent' }, created_by_uid: 'u1', created_at: iso(now - DAY), completed_at: iso(now - DAY + 5000), audit_ids: [],
});
store.set('BulkAction/binDone', {
  schema_version: 2, sub_account_id: 'acc1', module: 'contacts', type: 'contacts_restore', runner: 'server', status: 'completed', total: 3, title: 'Restore 3 contacts from the Recycle Bin',
  stats: { processed: 3, succeeded: 2, failed: 0, skipped: 1 }, errors: [], error_count: 1, cancellable: false,
  created_by: { uid: 'u1', name: 'Agent' }, created_by_uid: 'u1', created_at: iso(now - 2 * DAY), completed_at: iso(now - 2 * DAY + 5000), audit_ids: [],
});
await mount(h(BulkActionsView, { accountId: 'acc1', module: 'contacts' }), '/account/acc1/contacts?tab=bulk-actions');
check('Bulk Actions: a Recycle Bin restore is listed with what it did', text().includes('Restore 3 contacts from the Recycle Bin') && text().includes('2 restored'), text());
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
