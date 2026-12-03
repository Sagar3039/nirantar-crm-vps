/**
 * Page tests: opportunity and company bulk work runs on the server (functions/src/opportunities/*,
 * contacts/companyImport.js through bulkJobs.js), answered by the REAL server code through server-jobs-bridge.mjs on
 * the same in-memory store the page reads. Checks:
 *   the board's bulk status / delete start a server job, and the job finishes after the page is closed mid-way;
 *   an opportunity import planned in the browser is done by the server: new contacts once, the per-row report, and it
 *     carries on when the window stops following it;
 *   Contacts > "Create opportunities" and company imports run the same way;
 *   deleting a pipeline with opportunities (usePipelineDelete): a server job moves them all, then deletes the pipeline
 *     and makes the destination the default - also when the window is closed right after it started; the pipeline
 *     editor's stage moves / renames (startPipelineJob stage_changes) the same way.
 * Run: node tests/integration/opportunity-server-jobs.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/opportunities', pretendToBeVisual: true });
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
w.requestAnimationFrame ??= (cb) => setTimeout(cb, 0); globalThis.requestAnimationFrame ??= w.requestAnimationFrame;
const errors = [];
const realLog = console.log;
console.error = (...a) => { const m = String(a[0]); if (!m.startsWith('[bulkJobs]') && !m.startsWith('[oppImport]')) errors.push(m.slice(0, 200)); };
console.warn = () => {};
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
    { find: /^canvas-confetti$/, replacement: 'data:text/javascript,export default () => {}' },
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
installVpsFakeApi({ mock, backendEnv: vpsBackendEnv, effectiveEnv: vpsEffectiveEnv, accounts: [] });
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
const { toasts } = await server.ssrLoadModule(SONNER);
const { connectServerJobs } = await import('./server-jobs-bridge.mjs');
const jobs = connectServerJobs(mock);
const { default: PipelineBoard } = await server.ssrLoadModule('/src/components/pipeline/PipelineBoard.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const importModel = await server.ssrLoadModule('/src/components/pipeline/manage/importModel.js');
const runner = await server.ssrLoadModule('/src/components/pipeline/manage/importRunner.js');
const { startDealsJob, startPipelineJob } = await server.ssrLoadModule('/src/lib/bulkActions.js');
const { usePipelineDelete } = await server.ssrLoadModule('/src/components/pipeline/manage/DeletePipelineDialog.jsx');
const { importCompaniesOnServer } = await server.ssrLoadModule('/src/lib/companyImport.js');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el) => { if (!el) { results.push(['FAIL', 'click: element not found', new Error().stack.split('\n')[2]]); return; } await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const openMenu = async (el) => {
  await act(async () => {
    el.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, button: 0 })); // Radix opens menus on pointerdown
  });
  await settle(4);
};
const btn = (label, root = document.body) => [...(root || document.body).querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const bar = () => document.querySelector('[aria-label^="Bulk actions for"]');
const menuItem = (label) => [...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.trim() === label);
const selectCard = async (title) => {
  const box = () => document.querySelector(`[role="checkbox"][aria-label="Select ${title}"]`);
  if (!box()) await click(btn('Select')); // "Select" mode: clicks pick cards
  await click(box());
};
const { store } = mock;
const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));
const actions = () => all('BulkAction');

const STAGES = [{ id: 's1', name: 'New Lead', order: 0 }, { id: 's2', name: 'Proposal', order: 1 }];
const seed = () => {
  store.clear(); toasts.list.length = 0; localStorage.clear();
  store.set('SubAccount/acc1', { name: 'Smile Dental', agency_id: 'ag1', country: 'India' });
  store.set('Pipeline/p1', { sub_account_id: 'acc1', agency_id: 'ag1', name: 'Sales', is_default: true, stages: STAGES, created_at: '2026-03-01T00:00:00.000Z' });
  const deal = (id, title) => store.set(`Deal/${id}`, {
    sub_account_id: 'acc1', agency_id: 'ag1', pipeline_id: 'p1', status: 'open', currency: 'INR', tags: [], follower_ids: [], title, value: 100,
    stage_id: 's1', stage: 'New Lead', created_at: '2026-11-01T10:00:00.000Z', updated_at: '2026-11-01T10:00:00.000Z',
  });
  deal('d1', 'Implant plan'); deal('d2', 'Braces'); deal('d3', 'Whitening');
  store.set('Contact/c1', { sub_account_id: 'acc1', first_name: 'Jane', last_name: 'Doe', email: 'jane@x.com' });
  store.set('Contact/c2', { sub_account_id: 'acc1', first_name: 'Ravi', last_name: 'Kumar' });
};

let root;
const mount = async () => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(React.Fragment, null,
      h(MemoryRouter, { initialEntries: ['/account/acc1/opportunities'] }, h(Routes, null,
        h(Route, { path: '/account/:accountId/*', element: h(PipelineBoard, { accountId: 'acc1', title: 'Opportunities' }) }))),
      h(ConfirmHost)));
  });
  await settle(16);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };

// ---- board: bulk status on the server ---------------------------------------------------------------------------
seed();
await mount();
await selectCard('Implant plan');
await selectCard('Braces');
check('board: the bulk bar shows 2 selected', Boolean(bar()) && text(bar()).includes('2 selected'), text().slice(0, 300));
await openMenu(btn('Status', bar()) || [...bar().querySelectorAll('button')].find((b) => b.textContent.includes('Status')));
const won = menuItem('Won');
check('board: the status menu opens', Boolean(won), text().slice(-300));
if (won) await click(won);
await jobs.idle();
await settle(6);
let a = actions().find((x) => x.type === 'opportunities_update');
check('board: a server job was started (runner server, Opportunities module)', a?.runner === 'server' && a?.module === 'opportunities', JSON.stringify(a || actions()));
check('board: both deals are won, the third untouched', store.get('Deal/d1').status === 'won' && store.get('Deal/d2').status === 'won' && store.get('Deal/d3').status === 'open', JSON.stringify(all('Deal').map((d) => [d.id, d.status])));
check('board: written through the deal rules (won_at) and stamped as the bulk action', Boolean(store.get('Deal/d1').won_at) && store.get('Deal/d1').updated_by_source === 'bulk_action');
check('board: the job finished, 2 changed', a?.status === 'completed' && a?.stats?.changed === 2, JSON.stringify(a?.stats));
check('board: says it runs on the server', toasts.list.some((t) => t.type === 'success' && /on the server/.test(t.message)), JSON.stringify(toasts.list));

// ---- the page is closed while the job runs: it still finishes --------------------------------------------------------
toasts.list.length = 0;
jobs.pause();
await selectCard('Whitening');
await openMenu([...(bar() || document.body).querySelectorAll('button')].find((b) => b.textContent.includes('Status')));
await click(menuItem('Abandoned'));
a = actions().find((x) => x.type === 'opportunities_update' && x.params?.status === 'abandoned');
check('closed page: the job exists before the page goes', a && ['queued', 'in_progress'].includes(a.status), JSON.stringify(a));
await unmount();
jobs.resume();
await jobs.idle();
check('closed page: the job finished without the page', store.get('Deal/d3').status === 'abandoned' && actions().find((x) => x.id === a?.id)?.status === 'completed', JSON.stringify(store.get('Deal/d3')));

// ---- board: bulk delete on the server -----------------------------------------------------------------------------
seed(); // the deals above are closed now (won / abandoned): the board shows open ones
await mount();
await selectCard('Implant plan');
await click(btn('Delete', bar()));
const confirmBtn = [...document.querySelectorAll('button')].find((b) => /^Delete 1$/.test(b.textContent.trim()));
check('delete: asks first', Boolean(confirmBtn), text().slice(-300));
if (confirmBtn) await click(confirmBtn);
await jobs.idle();
await settle(6);
const del = actions().find((x) => x.type === 'opportunities_delete');
check('delete: a server job deleted the deal, the others stay', !store.get('Deal/d1') && Boolean(store.get('Deal/d2')) && del?.status === 'completed' && del?.stats?.deleted === 1, JSON.stringify(del));
check('delete: the card leaves the board (live)', !text().includes('Implant plan'), text().slice(0, 300));
await unmount();

// ---- opportunity import: planned here, done by the server ------------------------------------------------------------
seed();
const pipeline = { id: 'p1', name: 'Sales', stages: STAGES };
const csv = [
  ['Opportunity Name', 'Value', 'Contact Name', 'Contact Email'],
  ['Deal A', '100', 'Asha Rao', 'asha@x.com'],
  ['Deal B', '200', 'Jane Doe', 'jane@x.com'],
  ['Deal C', '300', 'Asha Rao', 'asha@x.com'],
  ['', '', '', ''],
];
const mapping = importModel.autoMapColumns(csv[0]);
const rows = importModel.buildImportRows(csv.slice(1), mapping, { pipelines: [pipeline], defaultPipelineId: 'p1' });
const plan = importModel.planImport(rows, { contacts: [{ id: 'c1', ...store.get('Contact/c1') }], deals: [], duplicateMode: 'create', createContacts: true });
const progress = [];
const res = await runner.runOpportunityImport(plan, { accountId: 'acc1', uid: 'u1', fileName: 'deals.csv', batchId: 'imp_page1', duplicateMode: 'create' }, (done, total, phase) => progress.push(phase));
const imported = all('Deal').filter((d) => d.import_batch_id === 'imp_page1');
check('import: 3 opportunities created by the server', imported.length === 3 && res.counts.created === 3, JSON.stringify(res.counts));
const asha = all('Contact').filter((c) => c.email === 'asha@x.com');
check('import: the new contact two rows share is made once', asha.length === 1 && imported.filter((d) => d.contact_id === asha[0].id).length === 2, JSON.stringify(asha));
check('import: the existing contact is linked', imported.find((d) => d.title === 'Deal B')?.contact_id === 'c1');
check('import: the report covers every row (the empty one failed with its reason)', res.results.length === 4 && res.results.find((r) => r.line === 5)?.outcome === 'failed', JSON.stringify(res.results));
check('import: progress went from sending to saving', progress[0] === 'sending' && progress.includes('saving'), progress.join());
const impRec = actions().find((x) => x.type === 'opportunities_import');
check('import: the server ran it (record runner server)', impRec?.runner === 'server' && impRec?.status === 'completed_with_errors', JSON.stringify(impRec?.status));

// The window stops following the import (closed): the server carries on.
jobs.pause();
const rows2 = importModel.buildImportRows([['Deal D', '1', 'Zed', 'zed@x.com']], mapping, { pipelines: [pipeline], defaultPipelineId: 'p1' });
const plan2 = importModel.planImport(rows2, { contacts: [], deals: [], duplicateMode: 'create', createContacts: true });
const watchRef = { current: null };
let startedId = null;
const pending = runner.runOpportunityImport(plan2, { accountId: 'acc1', uid: 'u1', fileName: 'more.csv', batchId: 'imp_page2' }, null, { watchRef, onStarted: (id) => { startedId = id; } });
for (let i = 0; i < 50 && !watchRef.current; i++) await new Promise((r) => setTimeout(r, 5));
watchRef.current?.stop();
const left = await pending;
check('import closed: the window stops following, the job is still queued', left.running === true && Boolean(startedId) && ['queued', 'in_progress'].includes(store.get(`BulkAction/${startedId}`)?.status), JSON.stringify(left));
jobs.resume();
await jobs.idle();
check('import closed: the server finished it anyway', all('Deal').some((d) => d.import_batch_id === 'imp_page2') && store.get(`BulkAction/${startedId}`)?.status === 'completed');

// ---- Contacts > Create opportunities ------------------------------------------------------------------------------
const cj = await startDealsJob({ accountId: 'acc1', op: 'create_opportunities', ids: ['c1', 'c2'], params: { pipeline_id: 'p1', stage: 'Proposal', value: 50 } });
await jobs.idle();
const fromContacts = all('Deal').filter((d) => d.created_bulk_action_id === cj.actionId);
check('create opportunities: one per contact, in the chosen stage', fromContacts.length === 2 && fromContacts.every((d) => d.stage_id === 's2' && d.value === 50), JSON.stringify(fromContacts));
check('create opportunities: listed with the contacts\' bulk actions', store.get(`BulkAction/${cj.actionId}`)?.module === 'contacts');

// ---- company import -------------------------------------------------------------------------------------------------
store.set('Company/acme', { sub_account_id: 'acc1', name: 'Acme', website: '' });
const companies = [{ name: 'acme', website: 'acme.com' }, { name: 'Globex' }, { name: 'Initech' }, { name: 'Globex' }];
const cr = await importCompaniesOnServer({ accountId: 'acc1', companies, existing: [{ name: 'Initech' }], strategy: 'skip', fileName: 'co.csv' });
check('companies: imported by the server (existing, contact-only and repeated names skipped)', cr.imported === 1 && cr.skippedDuplicates === 3 && all('Company').filter((c) => c.name === 'Globex').length === 1, JSON.stringify(cr));
check('companies: the record is a server job', store.get(`BulkAction/${cr.bulkActionId}`)?.runner === 'server' && store.get(`BulkAction/${cr.bulkActionId}`)?.type === 'companies_import');
const cu = await importCompaniesOnServer({ accountId: 'acc1', companies: [{ name: 'ACME', website: 'acme.com' }], existing: [], strategy: 'update', fileName: 'co2.csv' });
check('companies: update fills the empty website', cu.updated === 1 && store.get('Company/acme').website === 'acme.com', JSON.stringify(cu));

// ---- pipeline delete with opportunities: moved and deleted by the server --------------------------------------------
seed();
store.set('Pipeline/p2', { sub_account_id: 'acc1', agency_id: 'ag1', name: 'Partners', stages: [{ id: 'q1', name: 'Intro', order: 0 }, { id: 'q2', name: 'Signed', order: 1 }], created_at: '2026-03-02T00:00:00.000Z' });
for (let i = 0; i < 230; i++) store.set(`Deal/m${String(i).padStart(3, '0')}`, { sub_account_id: 'acc1', agency_id: 'ag1', pipeline_id: 'p1', status: 'open', title: `Bulk ${i}`, stage_id: 's2', stage: 'Proposal' });
const pipelinesNow = () => all('Pipeline').filter((x) => x.sub_account_id === 'acc1');
const deleted = [];
function Harness() {
  const { requestDelete, dialog } = usePipelineDelete({ accountId: 'acc1', pipelines: pipelinesNow(), onDeleted: (pp) => deleted.push(pp.id) });
  return h('div', null, h('button', { type: 'button', onClick: () => requestDelete(pipelinesNow().find((x) => x.id === 'p1')) }, 'Delete Sales'), dialog);
}
document.body.innerHTML = '<div id="root"></div>';
root = createRoot(document.getElementById('root'));
await act(async () => { root.render(h(React.Fragment, null, h(Harness), h(ConfirmHost))); });
await settle(6);
jobs.pause();
await click(btn('Delete Sales'));
const moveBtn = btn('Move 233 opportunities & Delete');
check('pipeline delete: asks where its 233 opportunities go', Boolean(moveBtn), text().slice(0, 400));
await click(moveBtn);
const pj = actions().find((x) => x.type === 'opportunities_stage_move');
check('pipeline delete: one server job (Opportunities module), named for what it does', pj?.runner === 'server' && pj?.module === 'opportunities' && /Move opportunities to "Partners" › Intro and delete "Sales"/.test(pj?.title || ''), JSON.stringify(pj?.title));
check('pipeline delete: nothing deleted by the browser', store.has('Pipeline/p1') && all('Deal').filter((d) => d.pipeline_id === 'p1').length === 233);
check('pipeline delete: says it runs on the server', toasts.list.some((t) => /then deleting it/.test(t.message)), JSON.stringify(toasts.list.slice(-2)));
await unmount(); // the window / tab goes away
jobs.resume();
await act(async () => { await jobs.idle(); });
await settle(6);
const pjDone = store.get(`BulkAction/${pj?.id}`);
check('pipeline delete: the server moved every opportunity and then deleted the pipeline', pjDone?.status === 'completed' && pjDone?.stats?.moved === 233 && pjDone?.pipeline_deleted === true && !store.has('Pipeline/p1'), JSON.stringify(pjDone?.stats));
check('pipeline delete: every deal is in Partners › Intro', all('Deal').every((d) => d.pipeline_id === 'p2' && d.stage_id === 'q1' && d.stage === 'Intro'));
check('pipeline delete: Partners became the default', store.get('Pipeline/p2')?.is_default === true);

// ---- pipeline editor: deleted stage + renamed stage ------------------------------------------------------------------
seed();
const sj = await startPipelineJob({ accountId: 'acc1', op: 'stage_changes', pipelineId: 'p1', moves: [{ from: { id: 's1', name: 'New Lead' }, to: { id: 's2', name: 'Proposal' } }], renamed: [{ before: { id: 's2', name: 'Proposal' }, after: { id: 's2', name: 'Quote' } }], savedIds: ['s1', 's2'] });
await act(async () => { await jobs.idle(); });
check('stage changes: the deals of the deleted stage moved, the renamed stage\'s name written, by the server', ['d1', 'd2', 'd3'].every((id) => store.get(`Deal/${id}`).stage_id === 's2' && store.get(`Deal/${id}`).stage === 'Quote') && store.get(`BulkAction/${sj.actionId}`)?.status === 'completed', JSON.stringify(store.get('Deal/d1')));

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) realLog(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
realLog(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
