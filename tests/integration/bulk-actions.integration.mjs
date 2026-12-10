/**
 * Integration test: the Bulk Actions tab and the floating Bulk Actions tray, mounted for real in jsdom against the
 * in-memory Firebase fake (firebase-mock.js, live onSnapshot). Checks what a person sees:
 *   a running job is listed with its progress the moment its record exists, and moves on its own as the record changes
 *   details drawer: counters, problems with rows and reasons, who / when, the link to the audit log
 *   filters (status), old records still listed
 *   tray: my running and just-finished actions only (everyone's for admins), progress, a chip on page load, a new
 *   action opens the panel for ~5 s then it shrinks to the chip (not while hovered), minimise / expand / Escape,
 *   completion refreshes contact lists and says so, Cancel calls the server
 * Run: node tests/integration/bulk-actions.integration.mjs   (also part of `npm run test:pages`)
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
// every sub-account is on the VPS: the tab and the tray read the (fake) VPS API and its live stream, never Firestore
const { backendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
const { installVpsFakeApi } = await import('./vps-fake-api.mjs');
const vpsApi = installVpsFakeApi({ mock, backendEnv, effectiveEnv });
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
const { default: BulkActionsView } = await server.ssrLoadModule('/src/components/contacts/tabs/BulkActionsView.jsx');
const { default: BulkActionTray } = await server.ssrLoadModule('/src/components/bulk/BulkActionTray.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route, useLocation } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => el.textContent.replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);

const { store } = mock;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const rec = (id, extra) => store.set(`BulkAction/${id}`, {
  schema_version: 2, sub_account_id: 'acc1', module: 'contacts', runner: 'server', status: 'in_progress', total: 100,
  stats: { processed: 0, succeeded: 0, failed: 0, skipped: 0 }, errors: [], error_count: 0,
  created_by: { uid: 'u1', name: 'Agent', email: 'agent@example.com' }, created_by_uid: 'u1', cancellable: true,
  created_at: iso(now - 60_000), started_at: iso(now - 60_000), updated_at: iso(now - 1000), audit_ids: [], ...extra,
});
const seed = () => {
  store.clear(); toasts.list.length = 0; localStorage.clear();
  rec('job_del1', { type: 'contacts_delete', title: 'Delete 100 contacts', stats: { processed: 40, succeeded: 40, failed: 0, skipped: 0, deleted: 40 } });
  rec('imp1', {
    type: 'contacts_import', runner: 'browser', title: 'Import leads.csv', status: 'completed_with_errors', total: 10,
    stats: { processed: 10, succeeded: 7, failed: 1, skipped: 2, created: 7, updated: 0, duplicates: 2 },
    errors: [{ row: 8, label: 'Gus Seven', reason: 'Invalid email address "not-an-email"', outcome: 'failed' }, { row: 4, label: 'Cat Three', reason: 'Duplicate of an existing contact', outcome: 'skipped' }],
    error_count: 3, created_at: iso(now - 120_000), completed_at: iso(now - 100_000), duration_ms: 20_000, audit_ids: ['imp1_started', 'imp1_finished'],
  });
  rec('job_other1', { type: 'send_sms', runner: 'messaging', title: 'Bulk SMS - Nov 22', created_by: { uid: 'u2', name: 'Bo', email: 'bo@x.com' }, created_by_uid: 'u2', total: 50, stats: { processed: 10, succeeded: 10, sent: 10, failed: 0, skipped: 0 } });
  store.set('BulkAction/legacy1', { sub_account_id: 'acc1', action_name: 'old.csv', operation: 'Import', type: 'import', channel: 'import', status: 'completed', created_by: 'Sam', created_at: iso(now - 86_400_000), completed_at: iso(now - 86_390_000), stats: { total: 5, sent: 5, failed: 0, skipped: 0 } });
  store.set('BulkAction/oppJob', { schema_version: 2, sub_account_id: 'acc1', module: 'opportunities', type: 'opportunities_update', title: 'Marked won (3 opportunities)', runner: 'browser', status: 'completed', total: 3, stats: { processed: 3, succeeded: 3, failed: 0, skipped: 0 }, created_by: { uid: 'u1', name: 'Agent' }, created_by_uid: 'u1', created_at: iso(now - 30_000), completed_at: iso(now - 29_000) });
  store.set('BulkAction/job_otherAccount', { schema_version: 2, sub_account_id: 'acc2', type: 'contacts_delete', title: 'Not mine', runner: 'server', status: 'in_progress', total: 1, stats: { processed: 0 }, created_by_uid: 'u1', created_at: iso(now) });
};
// a change reaches the page through the sub-account's live stream (outbox event), as on the VPS
const update = async (id, patch) => { await act(async () => { await mock.updateDoc(mock.doc({}, 'BulkAction', id), patch); }); vpsApi.emit('acc1', id.startsWith('job_') ? { entity_type: 'job', entity_id: id } : { entity_type: 'record', entity_id: `BulkAction:${id}` }); await act(async () => { await new Promise((r) => setTimeout(r, 400)); }); await settle(4); };

let root;
let lastPath = '';
function PathSpy() { const l = useLocation(); lastPath = `${l.pathname}${l.search}`; return null; }
const mount = async (el, path = '/account/acc1/contacts') => {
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
const rowOf = (title) => [...document.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes(title));

// ---- the Bulk Actions tab ---------------------------------------------------------------------------------------
seed();
await mount(h(BulkActionsView, { accountId: 'acc1', module: 'contacts' }));
check('tab: a running job is listed with its progress', rowOf('Delete 100 contacts') && text(rowOf('Delete 100 contacts')).includes('40 of 100 · 40%'), text());
check('tab: its status is In progress', text(rowOf('Delete 100 contacts')).includes('In progress'));
check('tab: finished import shows its result line', text(rowOf('Import leads.csv')).includes('7 created · 2 duplicates · 1 failed'), text(rowOf('Import leads.csv') || document.body));
check('tab: old records are still listed', Boolean(rowOf('old.csv')) && text(rowOf('old.csv')).includes('5 imported'), text());
check('tab: opportunity runs and other sub-accounts are not in the contacts tab', !rowOf('Marked won') && !rowOf('Not mine'));
check('tab: who ran it', text(rowOf('Bulk SMS - Nov 22')).includes('Bo'));

await update('job_del1', { stats: { processed: 80, succeeded: 80, failed: 0, skipped: 0, deleted: 80 } });
check('tab: progress moves on by itself (live)', text(rowOf('Delete 100 contacts')).includes('80 of 100 · 80%'), text(rowOf('Delete 100 contacts')));
rec('job_new1', { type: 'contacts_add_tags', title: 'Add tags: VIP (5 contacts)', status: 'queued', total: 5, created_at: iso(Date.now()) });
await update('job_new1', { updated_at: iso(Date.now()) });
check('tab: a job that just started appears right away, at the top, as Queued', rowOf('Add tags: VIP') && document.querySelector('tbody tr').textContent.includes('Add tags: VIP') && text(rowOf('Add tags: VIP')).includes('Queued'), text());

const statusSelect = document.querySelector('select[aria-label="Status"]');
await act(async () => { statusSelect.value = 'running'; statusSelect.dispatchEvent(new w.Event('change', { bubbles: true })); }); await settle(4);
check('tab: status filter "Running"', Boolean(rowOf('Delete 100 contacts')) && !rowOf('Import leads.csv'), text());
await act(async () => { statusSelect.value = 'all'; statusSelect.dispatchEvent(new w.Event('change', { bubbles: true })); }); await settle(4);

// Statistics (GoHighLevel "Bulk SMS stats"): the totals, a tab per result, the people behind it
check('tab: columns Operation, Created, Completed, Statistics', ['Operation', 'Created', 'Completed', 'Statistics'].every((x) => text(document.querySelector('thead')).includes(x)), text(document.querySelector('thead')));
for (let i = 0; i < 25; i++) store.set(`CampaignRecipient/r${String(i).padStart(2, '0')}`, { campaign_id: 'job_other1', sub_account_id: 'acc1', contact_id: `c${i}`, contact_name: `Person ${i}.`, phone: `+1555000${100 + i}`, channel: 'sms', status: i < 20 ? 'sent' : 'failed', error: i < 20 ? null : 'Landline' });
const stats = () => document.querySelector('[role="dialog"]');
await click(btn('Statistics of Bulk SMS - Nov 22'));
check('statistics: totals with their share', /All\s*25/.test(text(stats())) && /Sent\s*20\s*80%/.test(text(stats())) && /Error\s*5\s*20%/.test(text(stats())), text(stats() || document.body));
check('statistics: 20 a page', stats().querySelectorAll('tbody tr').length === 20 && text(stats()).includes('Person 0.'), text(stats()));
await click(btn('Next page', stats()) || [...stats().querySelectorAll('button[aria-label]')].find((b) => /next/i.test(b.getAttribute('aria-label'))));
check('statistics: the next page', stats().querySelectorAll('tbody tr').length === 5, text(stats()));
await click([...stats().querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim() === 'Error'));
check('statistics: a tab lists only its people, with the reason', stats().querySelectorAll('tbody tr').length === 5 && text(stats()).includes('Landline') && !text(stats()).includes('Person 0.'), text(stats()));
await click(btn('Close', stats()));
await click(btn('Statistics of Import leads.csv'));
check('statistics: an import without kept rows shows its problems', text(stats()).includes('Line 8') && /Success\s*7/.test(text(stats())), text(stats()));
await click(btn('Close', stats()));

// a message from before the move to this server has no recipient list there: its counters, not an error
rec('oldmail', { type: 'send_email', runner: 'messaging', title: 'Old newsletter', status: 'completed', total: 4, stats: { processed: 4, succeeded: 4, sent: 4, failed: 0, skipped: 0 }, completed_at: iso(now) });
vpsApi.noRecipients.add('oldmail');
await update('oldmail', { updated_at: iso(Date.now()) });
await click(btn('Statistics of Old newsletter'));
check('statistics: a message without a recipient list shows its counters', /Success\s*4\s*100%/.test(text(stats())) && !text(stats()).includes('could not be loaded'), text(stats()));
await click(btn('Close', stats()));

await click([...rowOf('Import leads.csv').querySelectorAll('button')].find((b) => b.textContent.includes('Import leads.csv')));
const drawer = () => document.querySelector('[role="dialog"]');
check('drawer: opens with the run', Boolean(drawer()) && text(drawer()).includes('Import leads.csv'), text());
check('drawer: counters by type', text(drawer()).includes('Created') && text(drawer()).includes('Duplicates skipped') && /Failed\s*1/.test(text(drawer())), text(drawer() || document.body));
check('drawer: problems with the row and the reason', text(drawer()).includes('Row 8') && text(drawer()).includes('Invalid email address "not-an-email"') && text(drawer()).includes('Problems (3)'));
check('drawer: says only the first ones are listed', text(drawer()).includes('Showing the first 2 of 3'));
check('drawer: who and when', text(drawer()).includes('Run by Agent') && text(drawer()).includes('Took') && text(drawer()).includes('20s'));
const auditBtn = [...drawer().querySelectorAll('button')].find((b) => b.textContent.includes('View in Audit Log'));
check('drawer: link to the audit-log entries', Boolean(auditBtn));
await click(auditBtn);
check('drawer: the audit link opens Settings > Audit Logs filtered to this action', lastPath === '/account/acc1/settings-account?tab=audit-logs&audit_search=imp1', lastPath);
await unmount();

// opened from a link (?bulkAction=..., as the tray and the audit log link) and the opportunities tab
seed();
await act(async () => { w.history.replaceState(null, '', '/account/acc1/opportunities?tab=bulk-actions&bulkAction=oppJob'); });
await mount(h(BulkActionsView, { accountId: 'acc1', module: 'opportunities' }), '/account/acc1/opportunities?tab=bulk-actions&bulkAction=oppJob');
check('opportunities tab: lists its runs only', Boolean(rowOf('Marked won')) && !rowOf('Delete 100 contacts'), text());
check('a bulkAction link opens its details', Boolean(drawer()) && text(drawer()).includes('Marked won'), text());
await unmount();
await act(async () => { w.history.replaceState(null, '', '/account/acc1/contacts'); });

// ---- the floating tray --------------------------------------------------------------------------------------------
seed();
store.delete('BulkAction/job_new1');
let refreshed = 0;
w.addEventListener('crm-contacts-updated', () => { refreshed++; });
const tray = () => document.querySelector('section[aria-label="Bulk actions"]');
const chip = () => document.querySelector('[data-bulk-tray-chip]');
const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); await settle(2); };
await mount(h(BulkActionTray, { accountId: 'acc1', uid: 'u1', canSeeAll: false }));
check('tray: what was already running when the page opened shows as the small chip, not the panel', !tray() && chip() && text(chip()).includes('1 bulk action running · 40%'), text());
await click(chip());
check('tray: shows my running job with its progress', Boolean(tray()) && text(tray()).includes('Delete 100 contacts') && text(tray()).includes('40 of 100') && text(tray()).includes('40%'), text());
check("tray: shows my just-finished import with its result", text(tray()).includes('Import leads.csv') && text(tray()).includes('7 created · 2 duplicates · 1 failed'));
check("tray: not someone else's job, not other sub-accounts, not old runs", !text(tray()).includes('Bulk SMS') && !text(tray()).includes('Not mine') && !text(tray()).includes('old.csv'));
check('tray: Cancel offered for my running server job', Boolean(btn('Cancel', tray())));

let cancelled = null;
mock.callables.controlBulkAction = async (p) => { cancelled = p; return { success: true, stopping: true }; };
await click(btn('Cancel', tray()));
const confirm = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel Action');
if (confirm) await click(confirm);
check('tray: Cancel asks, then calls the server', cancelled && cancelled.actionId === 'job_del1' && cancelled.op === 'cancel', JSON.stringify(cancelled));

check('tray: says the work runs on the server', text(tray()).includes('Runs on the server: you can close this tab or switch sub-account.'));
await wait(5300);
check('tray: opened by hand, it stays open (no timer)', Boolean(tray()));
await click(btn('Minimize', tray()));
check('tray: minimises to a pill with the overall progress', !tray() && text().includes('1 bulk action running · 40%'), text());

// a bulk action that starts while the page is open: the panel shows for ~5 seconds, then shrinks to the chip
rec('job_tag2', { type: 'contacts_add_tags', title: 'Add tags: Hot (30 contacts)', total: 30, created_at: iso(Date.now()), stats: { processed: 3, succeeded: 3, failed: 0, skipped: 0 } });
await update('job_tag2', { updated_at: iso(Date.now()) });
check('tray: a new bulk action opens the panel', Boolean(tray()) && text(tray()).includes('Add tags: Hot (30 contacts)') && text(tray()).includes('2 running'), text());
await wait(2500);
check('tray: still open after 2.5 s', Boolean(tray()));
await wait(3000);
check('tray: after ~5 s it shrinks to the chip by itself', !tray() && chip() && text(chip()).includes('2 bulk actions running'), text());
check('tray: shrinking is display only - the job record is untouched (nothing in the page drives it)', store.get('BulkAction/job_tag2')?.status === 'in_progress' && !cancelled?.actionId?.startsWith('job_tag2'), JSON.stringify(store.get('BulkAction/job_tag2')?.status));
rec('job_tag3', { type: 'contacts_add_tags', title: 'Add tags: Cold (8 contacts)', total: 8, created_at: iso(Date.now()) });
await update('job_tag3', { updated_at: iso(Date.now()) });
check('tray: the next new one opens it again', Boolean(tray()) && text(tray()).includes('Add tags: Cold'), text());
await act(async () => { tray().dispatchEvent(new w.MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })); });
await wait(5300);
check('tray: does not shrink while the pointer is over it', Boolean(tray()));
await act(async () => { tray().dispatchEvent(new w.MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
await wait(5300);
check('tray: shrinks once the pointer leaves', !tray() && Boolean(chip()), text());
store.delete('BulkAction/job_tag2'); store.delete('BulkAction/job_tag3');
await unmount();
await mount(h(BulkActionTray, { accountId: 'acc1', uid: 'u1', canSeeAll: false }));
check('tray: after a reload / page change it is the chip (nothing pops open)', !tray() && text().includes('1 bulk action running'), text());
await click(chip());
check('tray: expands again', Boolean(tray()));
await act(async () => { tray().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await settle(2);
check('tray: Escape shrinks it to the chip', !tray() && Boolean(chip()));
await click(chip());

await update('job_del1', { status: 'completed', completed_at: iso(Date.now()), stats: { processed: 100, succeeded: 100, failed: 0, skipped: 0, deleted: 100 } });
check('tray: a finished job shows its result', text(tray()).includes('Completed · 100 deleted'), text(tray() || document.body));
check('tray: contact lists are told to refresh', refreshed === 1, String(refreshed));
check('tray: and the person who ran it is told', toasts.list.some((t) => t.type === 'success' && t.message.includes('Delete 100 contacts') && t.message.includes('100 deleted')), JSON.stringify(toasts.list));
const viewLinks = [...tray().querySelectorAll('button')].filter((b) => b.textContent.trim() === 'View details');
await click(viewLinks[0]);
check('tray: "View details" goes to the Bulk Actions tab with the run open', /\/account\/acc1\/contacts\?tab=bulk-actions&bulkAction=(job_del1|imp1)/.test(lastPath), lastPath);
await click(btn('Clear finished', tray()));
check('tray: "Clear finished" hides finished ones (and the tray when nothing is left)', !tray() && !text().includes('bulk action'), text());
await unmount();

seed();
await mount(h(BulkActionTray, { accountId: 'acc1', uid: 'u1', canSeeAll: true }));
await click(chip());
await click(btn('Mine', tray()));
check("tray (admin): Everyone shows other people's running jobs with their name", text(tray()).includes('Bulk SMS - Nov 22') && text(tray()).includes('Bo'), text(tray() || document.body));
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
check('nothing outside the VPS API was asked for', vpsApi.unknown.length === 0, [...new Set(vpsApi.unknown)].join(', '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
