/**
 * Integration test: bulk SMS / email / WhatsApp of a sub-account on the VPS, mounted for real in jsdom against a fake
 * VPS API (docs/vps/PARITY_BULK.md):
 *   "Select all 170,000" of a filtered list: the dialog asks the server who can receive it (preview: counts + skip
 *   reasons), shows "+N" for the whole selection, allows more than 5,000, and sends the list's FILTER (not 170,000 ids);
 *   a brand-new sub-account sees the server's exact setup problem ("No SMS number assigned ...") and cannot send;
 *   Send test SMS (merge fields for the first contact); bulk email by filter; WhatsApp by filter;
 *   the Bulk Actions drawer: "Retry Failed" on a finished job with failures, recipients filtered by the server,
 *   "Show more recipients".
 * Run: node tests/integration/bulk-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/contacts', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent; globalThis.KeyboardEvent = w.KeyboardEvent;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; globalThis.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.IntersectionObserver = RO;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
globalThis.requestAnimationFrame ??= (fn) => setTimeout(fn, 0);
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

/* ---- the fake VPS API ------------------------------------------------------------------------------------------ */
const requests = [];
const MAIN = '+15551110001';
let setupProblem = null; // the server's answer for a brand-new sub-account
let recipientPage = 0;
const ok = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const body = init.body ? JSON.parse(init.body) : null;
  const method = init.method || 'GET';
  requests.push({ path: u.pathname, search: u.search, method, body });
  const p = u.pathname;
  if (p.endsWith('/numbers')) return ok(setupProblem ? { all: [], assigned: [], defaultNumber: null } : { all: [{ phone_number: MAIN, friendly_name: 'Main' }], assigned: [MAIN], defaultNumber: MAIN });
  if (p.endsWith('/messaging/bulk/preview') || p.endsWith('/email/bulk/preview')) {
    return ok({ total: 170000, eligible: 168500, skipped: 1500, skippedBy: { dnd_sms: 1000, opted_out_sms: 400, invalid_phone: 100 }, problem: setupProblem, max: 250000, too_many: false });
  }
  if (p.endsWith('/messaging/bulk/test')) return ok({ success: true, sid: 'SM1', to: body.to, message: 'Hi Asha' });
  if (p.endsWith('/messaging/bulk') || p.endsWith('/email/bulk')) return ok({ success: true, actionId: 'job_1', total: 170000, eligible: 168500, skipped: 1500, status: 'queued', batches: 1 }, 201);
  if (/\/bulk\/job_9\/control$/.test(p)) return ok({ success: true, job: { id: 'job_9', status: 'queued' } });
  if (/\/bulk\/job_9\/recipients$/.test(p)) {
    const status = u.searchParams.get('status') || '';
    const after = u.searchParams.get('after');
    if (after) { recipientPage += 1; return ok({ recipients: [{ id: 'r9', contact_name: 'Late Larry', phone: '+15550000009', status: 'sent' }], next: null, counts: { total: 3, sent: 2, failed: 1, skipped: 0, pending: 0 } }); }
    const rows = status === 'failed'
      ? [{ id: 'r2', contact_name: 'Ben', phone: '+15550000002', status: 'failed', error: 'The To number is not valid', reason: 'The To number is not valid' }]
      : [{ id: 'r1', contact_name: 'Asha', phone: '+15550000001', status: 'sent' }, { id: 'r2', contact_name: 'Ben', phone: '+15550000002', status: 'failed', reason: 'The To number is not valid' }];
    return ok({ recipients: rows, next: status ? null : 'r2', counts: { total: 3, sent: 2, failed: 1, skipped: 0, pending: 0 } });
  }
  return ok({ error: { message: 'not faked' } }, 404);
};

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
await server.ssrLoadModule(FIREBASE);
const { toasts } = await server.ssrLoadModule(SONNER);
// acc1 is served by the VPS (every module), through the live backend switch
const { backendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
Object.assign(backendEnv, effectiveEnv({ VITE_CRM_API_URL: 'http://api.test' }, { pgAccounts: ['acc1'], frozenAccounts: [], platformBilling: false }));
const fb = await server.ssrLoadModule('/src/lib/firebase.js');
fb.auth.currentUser.getIdToken = async () => 'test-id-token';
const { default: BulkSmsModal } = await server.ssrLoadModule('/src/components/contacts/BulkSmsModal.jsx');
const { default: BulkEmailModal } = await server.ssrLoadModule('/src/components/contacts/BulkEmailModal.jsx');
const { default: BulkWhatsAppModal } = await server.ssrLoadModule('/src/components/whatsapp/BulkWhatsAppModal.jsx');
const { BulkActionDrawer } = await server.ssrLoadModule('/src/components/contacts/tabs/BulkActionsView.jsx');
const { normalizeAction } = await server.ssrLoadModule('/src/lib/bulkActionModel.js');
const { controlBulkAction } = await server.ssrLoadModule('/src/lib/bulkMessagingApi.js');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, okv, detail = '') => results.push([okv ? 'PASS' : 'FAIL', name, okv ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el, what = 'element') => {
  if (!el) { results.push(['FAIL', `click: ${what} not found`, '']); return; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
  await settle();
};
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const setValue = async (el, value) => {
  if (!el) { results.push(['FAIL', 'setValue: field not found', '']); return; }
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
  await settle(3);
};
const tick = async (el) => {
  if (!el) { results.push(['FAIL', 'checkbox not found', '']); return; }
  await act(async () => { el.click(); });
  await settle(3);
};
let root;
const mount = async (element) => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ['/account/acc1/contacts'] }, h(Routes, null, h(Route, { path: '/account/:accountId/contacts', element: h(React.Fragment, null, element, h(ConfirmHost)) }))));
  });
  await settle(20);
};
const unmount = async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; };
const reqs = (suffix, method) => requests.filter((r) => r.path.endsWith(suffix) && (!method || r.method === method));

const onScreen = [
  { id: 'c1', first_name: 'Asha', last_name: 'Rao', phone: '+15550000001', email: 'asha@example.test', sub_account_id: 'acc1' },
  { id: 'c2', first_name: 'Ben', phone: '+15550000002', email: 'ben@example.test', sub_account_id: 'acc1' },
];
const spec = { tag: 'vip', status: 'lead' }; // the list's filter spec, as POST /contacts/query takes it
const allIds = Array.from({ length: 170000 }, (_, i) => `c${i + 1}`);
const selection = { contactIds: allIds, spec, total: 170000 };

/* ---- 1. Bulk SMS: Select all 170,000 by filter ------------------------------------------------------------------- */
await mount(h(BulkSmsModal, { open: true, onClose: () => {}, selectedContacts: onScreen, selection, accountId: 'acc1', timeZone: 'Asia/Kolkata' }));
check('the dialog asks the server who can receive it (preview by filter)', reqs('/messaging/bulk/preview', 'POST').some((r) => r.body.channel === 'sms' && r.body.spec?.tag === 'vip' && !r.body.contactIds), JSON.stringify(reqs('/messaging/bulk/preview').map((r) => r.body && Object.keys(r.body))));
check('the whole selection is counted (+169,998 next to the avatars)', text().includes('+169998') || text().includes('+169,998'), text().slice(0, 300));
check('server counts and reasons are shown', text().includes('168,500 will receive it') && text().includes('Replied STOP (SMS opt-out)'), text().slice(0, 500));
check('more than 5,000 is allowed on the VPS', !text().includes('Select at most 5,000'));
await setValue(document.getElementById('bulk-sms-name'), 'Diwali offer');
await setValue(document.getElementById('bulk-sms-message'), 'Hi {{contact.first_name}}');
// test SMS
const testField = document.getElementById('bulk-sms-test');
check('a "Send a test SMS" field is there', Boolean(testField));
await setValue(testField, '+15559990000');
await click(btn('Send test'), 'Send test');
const t = reqs('/messaging/bulk/test', 'POST').at(-1);
check('test SMS goes to the typed number with the message and the first contact for merge fields', t?.body?.to === '+15559990000' && t?.body?.message === 'Hi {{contact.first_name}}' && t?.body?.contactId === 'c1', JSON.stringify(t?.body));
check('test SMS toast', toasts.list.some((x) => x.message.includes('Test SMS sent to +15559990000')), JSON.stringify(toasts.list.slice(-2)));
await tick(document.getElementById('bulk-sms-consent'));
await click(btn('Send SMS'), 'Send SMS');
const start = reqs('/messaging/bulk', 'POST').at(-1);
check('Send SMS sends the list filter, not 170,000 ids', start?.body?.spec?.tag === 'vip' && start?.body?.contactIds === undefined && start?.body?.channel === 'sms', JSON.stringify(start?.body && Object.keys(start.body)));
check('...with the default number and the consent', start?.body?.from_number === MAIN && start?.body?.consent === true);
await unmount();

/* ---- 2. A brand-new sub-account: the server says exactly what is missing ----------------------------------------- */
setupProblem = 'No SMS number assigned to this sub-account — add one in Settings → Phone System.';
const before = reqs('/messaging/bulk', 'POST').length;
await mount(h(BulkSmsModal, { open: true, onClose: () => {}, selectedContacts: onScreen, selection: { contactIds: ['c1', 'c2'], spec: null, total: 2 }, accountId: 'acc1', timeZone: 'Asia/Kolkata' }));
check('new sub-account: the exact setup message is shown', text().includes('No SMS number assigned to this sub-account — add one in Settings → Phone System.'), text().slice(0, 600));
await setValue(document.getElementById('bulk-sms-name'), 'Hello');
await setValue(document.getElementById('bulk-sms-message'), 'Hi');
await tick(document.getElementById('bulk-sms-consent'));
check('new sub-account: Send SMS stays off', btn('Send SMS')?.disabled === true);
check('new sub-account: nothing was started', reqs('/messaging/bulk', 'POST').length === before);
await unmount();
setupProblem = null;

/* ---- 3. Bulk email and WhatsApp by filter ------------------------------------------------------------------------- */
await mount(h(BulkEmailModal, { open: true, onClose: () => {}, selectedContacts: onScreen, selection, accountId: 'acc1', timeZone: 'Asia/Kolkata' }));
check('bulk email: preview by filter', reqs('/email/bulk/preview', 'POST').some((r) => r.body.spec?.tag === 'vip'));
check('bulk email: 168,500 will receive it', text().includes('168,500 will receive it'), text().slice(0, 400));
await unmount();
await mount(h(BulkWhatsAppModal, { accountId: 'acc1', contactIds: allIds, contacts: onScreen, selection, onClose: () => {}, onStarted: () => {}, timeZone: 'Asia/Kolkata' }));
check('bulk WhatsApp: preview by filter and the whole count in the title', reqs('/messaging/bulk/preview', 'POST').some((r) => r.body.channel === 'whatsapp' && r.body.spec) && /170[,.  ]?000 selected contacts/.test(text()), text().slice(0, 300));
await unmount();

/* ---- 4. Bulk Actions drawer: retry failed, recipients from the server --------------------------------------------- */
const raw = {
  id: 'job_9', schema_version: 2, backend: 'postgres', runner: 'server', sub_account_id: 'acc1', type: 'send_sms', module: 'contacts', title: 'Promo', status: 'completed_with_errors',
  total: 3, stats: { total: 3, eligible: 3, sent: 2, failed: 1, skipped: 0, processed: 3, succeeded: 2 }, errors: [{ contact_id: 'c2', label: 'Ben', reason: 'The To number is not valid', outcome: 'failed' }], error_count: 1,
  params: { channel: 'sms', mode: 'now', content: { message: 'Hi' } }, created_by: { uid: 'u1', name: 'Owner' }, created_by_uid: 'u1', created_at: new Date().toISOString(), started_at: new Date().toISOString(), completed_at: new Date().toISOString(),
};
const view = normalizeAction(raw);
const ops = [];
await mount(h(BulkActionDrawer, { view, accountId: 'acc1', busy: false, onClose: () => {}, onControl: async (v, op) => { ops.push(op); await controlBulkAction('acc1', v.id, op); }, onDownload: () => {}, onAudit: () => {} }));
check('drawer: "Retry Failed" on a finished job with failures', Boolean(btn('Retry Failed')), text().slice(0, 300));
await click(btn('Retry Failed'), 'Retry Failed');
check('drawer: retry_failed sent to the job', ops.includes('retry_failed') && reqs('/bulk/job_9/control', 'POST').some((r) => r.body.op === 'retry_failed'));
check('drawer: recipients come from the server with counts', text().includes('Asha') && /failed\s*1/i.test(text()), text().slice(-500));
await click([...document.querySelectorAll('button')].find((b) => /^failed/i.test(b.textContent.trim())), 'failed filter');
check('drawer: the failed filter asks the server (status=failed)', requests.some((r) => r.path.endsWith('/bulk/job_9/recipients') && r.search.includes('status=failed')));
await click([...document.querySelectorAll('button')].find((b) => /^all/i.test(b.textContent.trim())), 'all filter');
await click(btn('Show more recipients'), 'Show more recipients');
check('drawer: "Show more recipients" loads the next page (after=...)', recipientPage === 1 && text().includes('Late Larry'));
await unmount();

check('no React errors', errors.length === 0, errors.slice(0, 3).join(' | '));

for (const [s, n, d] of results) console.log(`${s}  ${n}${d ? `\n      ${d}` : ''}`);
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
await server.close();
process.exit(failed ? 1 : 0);
