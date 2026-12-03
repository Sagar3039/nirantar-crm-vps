/**
 * Integration test: Memberships > Import Members runs on the SERVER (functions/src/growth/memberImport.js through
 * bulkJobs.js, wired to the page's in-memory store by server-jobs-bridge.mjs), not as one importMembers call per 200
 * rows. memberships.grantAccess is a fake here (it writes the Member / MemberAccess the real one writes; the real one is
 * tested in functions/test/growth-memberships-staff.test.js). Checks:
 *   the dialog sends the parsed rows once (members_import_start / _rows / _commit) and never calls importMembers;
 *   the server grants every row; the dialog follows it and lists the rows it did not import, with the reason;
 *   the window closed right after the rows were sent: the server finishes anyway and leaves a Bulk Actions record.
 * Run: node tests/integration/members-import.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/memberships', pretendToBeVisual: true });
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
const realLog = console.log;
console.error = (...a) => { const m = a.map(String).join(' '); if (!m.startsWith('[bulkJobs]')) errors.push(m.slice(0, 400)); };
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
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })).concat({ find: /^@\/lib\/callable$/, replacement: fileURLToPath(new URL('./callable-mock.js', import.meta.url)) }),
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
installVpsFakeApi({ mock, backendEnv: vpsBackendEnv, effectiveEnv: vpsEffectiveEnv, accounts: [] });
const { installStoreApi } = await import('./store-api.mjs');
installStoreApi({ mock, auth: (await server.ssrLoadModule('/src/lib/firebase.js')).auth }); // Firebase-zero: contact / tag / phone reads of the VPS
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
const { toasts } = await server.ssrLoadModule(SONNER);
const { connectServerJobs } = await import('./server-jobs-bridge.mjs');
const serverJobs = connectServerJobs(mock, { uid: 'u1' });
// memberships.grantAccess: a fake that writes what the real one writes (memberImport.js requires it lazily).
const ff = createRequire(import.meta.url)('../../functions/test/helpers/fakeFirestore.js');
const granted = [];
ff.stub('../src/growth/memberships.js', {
  deps: { checkPlan: async () => {} },
  async grantAccess({ subAccount, offer, email, bulkAction }) {
    granted.push(email);
    const memberId = `m_${email}`;
    const key = `MemberAccess/${memberId}_${offer.id}`;
    if (mock.store.get(key)?.status === 'active') return { memberId, newGrant: false };
    mock.store.set(`Member/${memberId}`, { sub_account_id: subAccount.id, email, status: 'active' });
    mock.store.set(key, { sub_account_id: subAccount.id, member_id: memberId, offer_id: offer.id, status: 'active', revoked_at: null, bulk_action_id: bulkAction?.id, bulk_action_chunk: bulkAction?.chunk });
    return { memberId, newGrant: true };
  },
});
const { useAuth } = await server.ssrLoadModule(here('./auth-context-mock.jsx'));
const { setTenantContext } = await server.ssrLoadModule('/src/lib/tenantScope.js');
setTenantContext(useAuth().user);
const { default: ImportMembersDialog } = await server.ssrLoadModule('/src/components/marketing/memberships/ImportMembersDialog.jsx');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el) => { if (!el) { results.push(['FAIL', 'click: element not found', new Error().stack.split('\n')[2]]); return; } await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); }); await settle(); };
const btn = (re) => [...document.querySelectorAll('button')].find((b) => re.test(b.textContent.replace(/\s+/g, ' ').trim()));
const pickFile = async (csv) => {
  const input = document.querySelector('input[type="file"]');
  const file = new w.File([csv], 'members.csv', { type: 'text/csv' });
  if (typeof file.text !== 'function') file.text = async () => csv;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new w.Event('change', { bubbles: true })); });
  await settle(6);
};
const pickOffer = async (id) => {
  const select = document.querySelector('[role="dialog"] select');
  await act(async () => { Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype, 'value').set.call(select, id); select.dispatchEvent(new w.Event('change', { bubbles: true })); });
  await settle(3);
};

const { store } = mock;
const calls = [];
const realBulkJobs = mock.callables.bulkJobs;
mock.callables.bulkJobs = async (p) => { calls.push({ action: p.action, rows: Array.isArray(p.rows) ? p.rows.length : p.rows }); return realBulkJobs(p); };
let staffCalls = 0;
mock.callables.membershipsStaff = async () => { staffCalls++; throw new Error('importMembers must not be called'); };
store.set('Users/u1', { email: 'owner@example.com', full_name: 'Test Owner', status: 'active', role: 'agency_owner', agency_id: 'ag1' });
store.set('SubAccount/acc1', { agency_id: 'ag1', name: 'Acme Academy' });
store.set('Offer/o1', { sub_account_id: 'acc1', name: 'Gold', status: 'active' });
store.set('Member/m_old@x.com', { sub_account_id: 'acc1', email: 'old@x.com', status: 'active' });
store.set('MemberAccess/m_old@x.com_o1', { sub_account_id: 'acc1', offer_id: 'o1', status: 'active', revoked_at: null });
const offers = [{ id: 'o1', name: 'Gold' }];
const jobsOf = () => [...store.entries()].filter(([k, v]) => k.startsWith('BulkAction/') && v.type === 'members_import').map(([k, v]) => ({ id: k.slice(11), ...v }));

let root;
let doneCalls = 0;
function Page() {
  const [open, setOpen] = React.useState(true);
  return h(ImportMembersDialog, { open, onOpenChange: setOpen, accountId: 'acc1', offers, onDone: () => { doneCalls++; } });
}
const mount = async () => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(Page)); });
  await settle(6);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };

// ---- 450 rows: sent once, granted by the server, followed while the window stays open --------------------------------
const lines = ['email,name', ...Array.from({ length: 450 }, (_, i) => `p${i}@x.com,P ${i}`), 'old@x.com,Old', 'nope,Bad'];
await mount();
await pickFile(lines.join('\n'));
check('preview: 451 valid emails, 1 invalid row', /451 valid emails/.test(text()) && /1 invalid row/.test(text()), text().slice(0, 400));
await pickOffer('o1');
serverJobs.pause();
await click(btn(/^Import 451 Members$/));
await settle(10);
check('the rows go to the server once: start, one part, commit; importMembers is never called', JSON.stringify(calls.map((c) => c.action)) === JSON.stringify(['members_import_start', 'members_import_rows', 'members_import_commit']) && calls[1].rows === 451 && staffCalls === 0, JSON.stringify(calls));
const job = jobsOf()[0];
check('a server job, listed under Bulk Actions', job?.runner === 'server' && job?.status === 'queued' && /Import members to "Gold"/.test(job?.title || '') && job?.total === 452, JSON.stringify(job && { runner: job.runner, status: job.status, title: job.title, total: job.total }));
check('the dialog says the import runs on the server and may be closed', /Importing on the server/.test(text()) && /You can close this window/.test(text()), text().slice(-300));
serverJobs.resume();
await act(async () => { await serverJobs.idle(); });
await settle(10);
// the job record reaches the dialog through the VPS live stream (a debounced reload, ~300 ms)
await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
await settle(6);
const finished = store.get(`BulkAction/${job?.id}`);
check('the server granted every new row once', finished?.status === 'completed' && finished?.stats?.granted === 450 && granted.length === 451, JSON.stringify(finished?.stats));
check('the result lists the rows not imported, with the reason', /450 members got “Gold”/.test(text()) && /old@x\.com/.test(text()) && /Already has this offer/.test(text()) && /nope/.test(text()) && /Not a valid email address/.test(text()), text().slice(0, 500));
check('the import says it finished', toasts.list.some((t) => t.type === 'success' && /450 members imported, 2 not imported/.test(t.message)), JSON.stringify(toasts.list.slice(-3)));
await unmount();

// ---- the window is closed once the rows are sent: the server carries on --------------------------------------------
calls.length = 0; granted.length = 0; toasts.list.length = 0;
await mount();
await pickFile(['email', 'q1@x.com', 'q2@x.com', 'q3@x.com'].join('\n'));
await pickOffer('o1');
serverJobs.pause();
await click(btn(/^Import 3 Members$/));
await settle(6);
await click(btn(/^Cancel$/));
check('closing after the rows were sent: allowed, and it says the import carries on', !document.querySelector('[role="dialog"]') && toasts.list.some((t) => /carries on on the server/.test(t.message)) && doneCalls === 1, `${text().slice(0, 200)} ${JSON.stringify(toasts.list)}`);
await unmount();
serverJobs.resume();
await act(async () => { await serverJobs.idle(); });
const second = jobsOf().find((j) => j.id !== job?.id);
check('the server finished it without the window', second?.status === 'completed' && second?.stats?.granted === 3 && ['q1@x.com', 'q2@x.com', 'q3@x.com'].every((e) => store.get(`MemberAccess/m_${e}_o1`)?.status === 'active'), JSON.stringify(second?.stats));

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) realLog(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
realLog(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
