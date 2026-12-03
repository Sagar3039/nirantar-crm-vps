/**
 * Integration test: Settings > Audit Logs (src/components/audit/AuditLogsView.jsx), mounted for real in jsdom with the
 * auditLogs callable answered by a fake (firebase-mock.js `callables`). Checks what a person sees and what is asked:
 *   GHL layout: Export + Refresh, Audit Logs / Exports tabs, Name (+ document id) / Module / Action / Done By / Date & Time
 *   filters: last 60 days in the account's zone, ?audit_search=<id> as the document id, users multi-select, module ->
 *   action list, server-side paging with the cursor
 *   eye -> details drawer: before / after table, links, raw JSON
 *   Export -> queued job, Exports tab with status and download; staff (permission-denied) see a plain note;
 *   the agency page has a sub-account filter
 * Run: node tests/integration/audit-logs.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/settings-account?tab=audit-logs&audit_search=bulk42', pretendToBeVisual: true });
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
const opened = [];
w.open = (url) => { opened.push(url); return null; };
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
    { find: /^@\/lib\/vpsCallable$/, replacement: new URL('./vps-callable-mock.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') },
    { find: /^@\/lib\/tenancyApi$/, replacement: new URL('./tenancy-vps-mock.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') },
    { find: /^@\/lib\/tenancyWrites$/, replacement: new URL('./tenancy-vps-mock.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') },
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
const { toasts } = await server.ssrLoadModule(SONNER);
const { default: AuditLogsView } = await server.ssrLoadModule('/src/components/audit/AuditLogsView.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => el.textContent.replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const select = async (el, value) => { await act(async () => { el.value = value; el.dispatchEvent(new w.Event('change', { bubbles: true })); }); await settle(); };
const type = async (el, value) => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
  await settle(40); // the document id box is debounced
};

// ---- the fake auditLogs callable -----------------------------------------------------------------------------------
const calls = [];
let deny = false;
let exportsList = [];
const entry = (i, extra = {}) => ({
  id: `e${i}`, sub_account_id: 'acc1', agency_id: 'ag1', module: 'contacts', action: 'contact.tag_added', action_label: 'Tag Added', action_kind: 'update',
  document_id: `YlzwGuVDt5vHHUEsbrn${i}`, document_name: `Contact ${i}`, actor: { type: 'user', id: 'u1', name: 'Tuhin Das', label: 'Web User', email: 'tuhin@x.com' },
  actor_key: 'user:u1', summary: 'Tag added: vip', changes: [{ field: 'tags', label: 'Tags', before: ['lead'], after: ['lead', 'vip'] }],
  links: { bulk_action_id: 'bulk42' }, created_at: '2026-11-21T15:18:00.000Z', ...extra,
});
mock.callables.auditLogs = async (p) => {
  calls.push(JSON.parse(JSON.stringify(p)));
  if (deny) throw Object.assign(new Error('This action requires a sub-account admin.'), { code: 'functions/permission-denied' });
  switch (p.op) {
    case 'list':
      if (p.cursor === 'c1') return { items: [entry(3, { document_name: 'Page two contact' })], nextCursor: null };
      return {
        items: [
          entry(1, { document_name: 'Michel Mercurio', actor: { type: 'workflow', id: 'w1', name: '445997cc-1311-4d40-8e2a-c', label: 'Workflow' }, actor_key: 'workflow:w1' }),
          entry(2, { document_name: 'Nick Gardner, M.S.', created_at: '2026-11-21T02:36:00.000Z' }),
        ],
        nextCursor: 'c1',
      };
    case 'actors': return { actors: [{ key: 'user:u1', name: 'Tuhin Das', email: 'tuhin@x.com', type: 'user', label: 'Team member' }, { key: 'workflow:w1', name: 'Lead nurture', type: 'workflow', label: 'Workflow' }, { key: 'system:system', name: 'System', type: 'system', label: 'System' }] };
    case 'subaccounts': return { subAccounts: [{ id: 'acc1', name: 'F2 Franchising' }, { id: 'acc2', name: 'Other' }] };
    case 'export':
      exportsList = [{ id: 'x1', status: 'queued', row_count: 0, created_by: { name: 'Tuhin Das' }, created_at: '2026-11-22T06:00:00.000Z', filters: p.filters }];
      return { export: exportsList[0] };
    case 'exports': return { exports: exportsList };
    case 'download': return { url: 'https://signed.example/x1.csv', file_name: 'audit-log.csv' };
    default: return {};
  }
};
const lastList = () => [...calls].reverse().find((c) => c.op === 'list');

let root;
const mount = async (el, path = '/account/acc1/settings-account?tab=audit-logs&audit_search=bulk42') => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: '*', element: el }))));
  });
  await settle(12);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const rowOf = (name) => [...document.querySelectorAll('table[aria-label="Audit log"] tbody tr')].find((tr) => tr.textContent.includes(name));

// ---- sub-account page -------------------------------------------------------------------------------------------
await mount(h(AuditLogsView, { scope: 'sub_account', accountId: 'acc1', timeZone: 'Asia/Kolkata' }));
check('header: title, Export and Refresh', text().includes('Audit Logs') && Boolean(btn('Export')) && Boolean(btn('Refresh')), text());
check('tabs: Audit Logs and Exports', [...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent.trim()).join('|') === 'Audit Logs|Exports');
const first = lastList();
check('first request: sub-account scope, 60 days in IST, ?audit_search as the document id', first && first.scope === 'sub_account' && first.accountId === 'acc1'
  && first.filters.documentId === 'bulk42' && /T18:30:00\.000Z$/.test(first.filters.from) && /T18:29:59\.999Z$/.test(first.filters.to)
  && (Date.parse(first.filters.to) - Date.parse(first.filters.from)) > 60 * 86400000, JSON.stringify(first));
const headers = [...document.querySelectorAll('table[aria-label="Audit log"] thead th')].map((t) => t.textContent.trim());
check('columns: Name, Module, Action, Done By, Date & Time, details', headers.join('|') === 'Name|Module|Action|Done By|Date & Time|Details', headers.join('|'));
const r1 = rowOf('Michel Mercurio');
check('row: name + document id, module, action', r1 && text(r1).includes('YlzwGuVDt5vHHUEsbrn1') && text(r1).includes('Contacts') && text(r1).includes('Tag Added'), r1 ? text(r1) : text());
check('row: a workflow as Done By with its type', r1 && text(r1).includes('445997cc-1311-4d40-8e2a-c') && text(r1).includes('Workflow'), r1 ? text(r1) : '');
check('row: date + "at 8:48 PM IST"', r1 && text(r1).includes('Nov 21, 2026') && text(r1).includes('at 8:48 PM IST'), r1 ? text(r1) : '');
const r2 = rowOf('Nick Gardner');
check('row: a person as Done By ("Web User"), 8:06 AM IST', r2 && text(r2).includes('Tuhin Das') && text(r2).includes('Web User') && text(r2).includes('at 8:06 AM IST'), r2 ? text(r2) : '');

// filters
await type(document.querySelector('input[placeholder="Search by Document ID"]'), 'ABC123');
check('document id search goes to the server', lastList().filters.documentId === 'ABC123', JSON.stringify(lastList()));
await select(document.querySelector('select[aria-label="Module"]'), 'workflows');
const actionOpts = [...document.querySelector('select[aria-label="Action"]').options].map((o) => o.value);
check('action list follows the module', actionOpts[0] === 'all' && actionOpts.includes('workflow.published') && !actionOpts.includes('contact.tag_added'), actionOpts.join(','));
await select(document.querySelector('select[aria-label="Action"]'), 'workflow.published');
check('module + action go to the server', lastList().filters.module === 'workflows' && lastList().filters.action === 'workflow.published', JSON.stringify(lastList().filters));
await click(btn('Select users'));
const optTuhin = [...document.querySelectorAll('[role="option"] button')].find((b) => b.textContent.includes('Tuhin Das'));
await click(optTuhin);
const optWf = [...document.querySelectorAll('[role="option"] button')].find((b) => b.textContent.includes('Lead nurture'));
await click(optWf);
check('users multi-select: people and workflows', JSON.stringify(lastList().filters.actors) === JSON.stringify(['user:u1', 'workflow:w1']), JSON.stringify(lastList().filters));
check('users button says how many', Boolean(btn('Select users')) && text(btn('Select users')).includes('2 selected'));
await click(btn('Clear filters'));
check('Clear filters: back to the default range only', !lastList().filters.documentId && !lastList().filters.module && !lastList().filters.actors && Boolean(lastList().filters.from), JSON.stringify(lastList().filters));

// paging
await click(btn('Next page'));
check('Next page sends the cursor and shows the next entries', lastList().cursor === 'c1' && Boolean(rowOf('Page two contact')) && text().includes('Page 2'), JSON.stringify(lastList()));
await click(btn('Previous page'));
check('Previous page goes back', Boolean(rowOf('Michel Mercurio')) && text().includes('Page 1'));

// details drawer
await click(btn('View details: Tag Added Nick Gardner, M.S.'));
const drawer = document.querySelector('[role="dialog"]');
check('eye opens the details drawer', Boolean(drawer) && text(drawer).includes('Nick Gardner, M.S.') && text(drawer).includes('Tag added: vip'), drawer ? text(drawer) : 'no drawer');
const changes = drawer && drawer.querySelector('table[aria-label="Changes"]');
check('drawer: before / after table with the tag added', changes && text(changes).includes('Tags') && text(changes).includes('lead, vip') && text(changes).includes('+ vip'), changes ? text(changes) : '');
check('drawer: who, when, document id, links', drawer && text(drawer).includes('Tuhin Das') && text(drawer).includes('Nov 21, 2026 at 8:06 AM IST') && text(drawer).includes('YlzwGuVDt5vHHUEsbrn2')
  && [...drawer.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/account/acc1/contacts/YlzwGuVDt5vHHUEsbrn2') && [...drawer.querySelectorAll('a')].some((a) => a.textContent.includes('Open bulk action')), drawer ? text(drawer) : '');
await click(btn('Show raw JSON', drawer));
check('drawer: raw JSON', drawer && drawer.querySelector('pre') && drawer.querySelector('pre').textContent.includes('"action": "contact.tag_added"'));
await act(async () => { document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await settle();

// export
await click(btn('Export'));
const exp = [...calls].reverse().find((c) => c.op === 'export');
check('Export queues a CSV of the current filters in the account zone', exp && exp.timeZone === 'Asia/Kolkata' && Boolean(exp.filters.from) && exp.scope === 'sub_account', JSON.stringify(exp));
check('Export: told it started, Exports tab opens', toasts.list.some((t) => t.type === 'success' && /Export started/.test(t.message)) && text().includes('CSV files of the audit log'), text());
check('Exports tab: the job is listed as Queued by its creator', text().includes('Queued') && text().includes('Tuhin Das'), text());
exportsList = [{ ...exportsList[0], status: 'ready', row_count: 1234, size_bytes: 52000 }];
await click(btn('Refresh exports'));
check('Exports tab: a ready export shows its rows and a download', text().includes('Ready') && text().includes('1,234') && text().includes('50.8 KB'), text());
await click([...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '').startsWith('Download export')));
check('download opens the short-lived link', opened.includes('https://signed.example/x1.csv') && [...calls].some((c) => c.op === 'download' && c.exportId === 'x1'), JSON.stringify(opened));
await unmount();

// staff: permission-denied -> plain note, no export
deny = true;
await mount(h(AuditLogsView, { scope: 'sub_account', accountId: 'acc1', timeZone: 'Asia/Kolkata' }));
check('staff: a plain note, no table or Export', text().includes('Only admins can see the audit log') && !btn('Export') && !document.querySelector('table'), text());
await unmount();
deny = false;

// agency page: sub-account filter
calls.length = 0;
await mount(h(AuditLogsView, { scope: 'agency', agencyId: 'ag1', timeZone: 'Asia/Kolkata' }), '/settings?tab=audit-logs');
check('agency: agency scope', lastList() && lastList().scope === 'agency' && lastList().agencyId === 'ag1' && !lastList().filters.documentId, JSON.stringify(lastList()));
const subSel = document.querySelector('select[aria-label="Sub-account"]');
check('agency: sub-account filter lists the agency\'s sub-accounts', subSel && [...subSel.options].map((o) => o.textContent).join('|') === 'All sub-accounts|F2 Franchising|Other', subSel ? [...subSel.options].map((o) => o.textContent).join('|') : 'none');
await select(subSel, 'acc2');
check('agency: picking one narrows the log to it', lastList().filters.subAccountId === 'acc2', JSON.stringify(lastList().filters));
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
