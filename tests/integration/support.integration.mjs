/**
 * Integration test: Customer Support (sub-account and agency page, neutral link, the platform admins' inbox, the settings
 * section) mounted for real in jsdom against a fake `support` callable.
 *   contact card: agency first, only what is set up, safe links, no card when nothing is
 *   form: checks, what is sent (topic, page without ids, app build, account), the duplicate answer, the thread opens
 *   my requests: unread marker, Load More, empty, error; thread: text is text, earlier messages, private screenshots
 *     through the callable, reply, reopen, mark solved, not mine
 *   /support/:id opens the reader's own page; inbox: tabs with counts, filters, search, panel, reply, notes, status, CSV
 *   Platform Settings: the Customer support section checks and stores the new key
 * Run: node tests/integration/support.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/support', pretendToBeVisual: true });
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
w.HTMLAnchorElement.prototype.click = () => {}; // a CSV download
const blobs = [];
const makeUrl = URL.createObjectURL.bind(URL);
URL.createObjectURL = (b) => { blobs.push(b); return makeUrl(b); };
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
// The other sections of Platform Settings have callables and tests of their own.
const stubs = /(PlatformEmailSettings|MetaConnectAppSettings|WhatsAppPlatformSettings|LeadAdsAppSettings|SocialAppsSettings|PlatformTaxProfile)$/;
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  plugins: [{ name: 'settings-stubs', enforce: 'pre', resolveId: (id) => (stubs.test(id) ? '\0settings-stub' : null), load: (id) => (id === '\0settings-stub' ? 'export default () => null;' : null) }],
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
const { default: SupportPage } = await server.ssrLoadModule('/src/pages/SupportPage.jsx');
const { default: SupportLink } = await server.ssrLoadModule('/src/pages/SupportLink.jsx');
const { default: PlatformSupport } = await server.ssrLoadModule('/src/pages/platform/PlatformSupport.jsx');
const { default: PlatformSettings } = await server.ssrLoadModule('/src/pages/platform/PlatformSettings.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route, useLocation, useNavigate } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : String(detail).slice(0, 500)]);
const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await wait(15); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const click = async (el, what = '') => {
  if (!el) { results.push(['FAIL', `missing control to click ${what}`, (new Error().stack || '').split('\n')[2] || '']); return; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); });
  await settle();
};
const btn = (label, rootEl = document.body) => [...rootEl.querySelectorAll('button, [role="tab"]')].find((b) => text(b) === label || b.getAttribute('aria-label') === label || (label instanceof RegExp && (label.test(text(b)) || label.test(b.getAttribute('aria-label') || ''))));
const setValue = async (el, value) => {
  const proto = el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await settle(3);
};
const submit = async (form) => { await act(async () => { form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); }); await settle(); };
const dialog = () => [...document.querySelectorAll('[role="dialog"]')].at(-1);
const field = (label, rootEl = document.body) => { const l = [...rootEl.querySelectorAll('label')].find((x) => text(x).replace('*', '') === label); return l ? document.getElementById(l.htmlFor) : null; };
const toasted = (re) => toasts.list.some((t) => re.test(t.message));
const visible = (el) => { for (let e = el; e; e = e.parentElement) if (e.hidden) return false; return Boolean(el); };

// ---------------------------------------------------------------- the fake callable ----
const calls = [];
const last = (action) => calls.filter((c) => c.action === action).at(-1);
let handlers = {};
mock.callables.support = (payload) => { calls.push(payload); const f = handlers[payload.action]; if (!f) throw Object.assign(new Error(`no fake for ${payload.action}`), { code: 'functions/unknown' }); return f(payload); };
const ago = (min) => new Date(Date.now() - min * 60e3).toISOString();
const req = (id, subject, d = {}) => ({ id, ref: id.toUpperCase(), topic: 'question', subject, status: 'open', unread: false, message_count: 1, last_from: 'user', created_at: ago(90), updated_at: ago(30), ...d });
const msg = (id, body, d = {}) => ({ id, kind: 'user', body, team: false, mine: true, author: 'Test Owner', files: [], created_at: ago(60), ...d });
const A = req('r1', 'Invoice e-mails are not sent', { topic: 'billing', status: 'answered', unread: true, message_count: 2, last_from: 'team' });
const B = req('r2', 'How do I add a pipeline?', { status: 'solved' });
const CONTACT = { agency: { name: 'Bright Agency', email: 'help@bright.test' }, nirantar: { email: 'care@nirantar.test', phone: '+91 98765 43210', whatsapp: '919876543210', help_url: 'https://help.nirantar.test/', hours: 'Mon to Fri, 10 to 6' }, unread: 1 };
const PNG = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
const thread = () => ({
  request: { ...A, unread: false },
  messages: { items: [
    msg('m1', 'It broke <b>yesterday</b>\nSecond line', { files: [{ id: 'f1', type: 'image/png', size: 2048, width: 10, height: 10 }] }),
    msg('m2', 'Which invoice?', { kind: 'team', team: true, mine: false, author: 'Sagar', created_at: ago(30) }),
  ], nextCursor: 'OLDER' },
});
const base = () => ({
  config: () => CONTACT,
  list: () => ({ items: [A, B], nextCursor: 'C1', unread: 1 }),
  get: () => thread(),
  messages: () => ({ items: [msg('m0', 'The very first message', { created_at: ago(80) })], nextCursor: null }),
  file: () => ({ type: 'image/png', data: PNG }),
});

let root;
let where = null;
let go = null;
const Where = () => { where = useLocation(); go = useNavigate(); return null; };
const mount = async (entry, pages) => {
  calls.length = 0; toasts.list.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(React.Fragment, null,
      h(MemoryRouter, { initialEntries: [entry] }, h(Where), h(Routes, null, ...pages.map(([p, el]) => h(Route, { key: p, path: p, element: h(el) })))),
      h(ConfirmHost)));
  });
  await settle(12);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const ACCOUNT = [['/account/:accountId/support', SupportPage]];
const AGENCY = [['/support', SupportPage], ['/support/:requestId', SupportLink]];

// ---------------------------------------------------------------- contact card ----
handlers = base();
await mount({ pathname: '/account/acc1/support', state: { from: '/account/acc1/contacts/k9XyZ?tab=notes' } }, ACCOUNT);
const card = () => document.querySelector('aside[aria-label="Contact details"]');
check('page: title and tabs, unread answers counted', text(document.querySelector('h1')) === 'Customer Support' && text(btn(/^My Requests/)) === 'My Requests1', text().slice(0, 200));
check('contact card: the agency first, then Inasuitcase', [...card().querySelectorAll('h3')].map(text).join() === 'Bright Agency,Inasuitcase support');
check('contact card: safe links', [...card().querySelectorAll('a')].map((a) => a.getAttribute('href')).join(' ') === 'mailto:help@bright.test mailto:care@nirantar.test tel:+919876543210 https://wa.me/919876543210 https://help.nirantar.test/', [...card().querySelectorAll('a')].map((a) => a.getAttribute('href')).join(' '));
check('contact card: other sites open in a new tab, without a way back', [...card().querySelectorAll('a[target="_blank"]')].length === 2 && [...card().querySelectorAll('a[target="_blank"]')].every((a) => a.rel === 'noopener noreferrer'));
check('contact card: opening hours', text(card()).includes('Mon to Fri, 10 to 6'));
check('config: asked for this sub-account', last('config').accountId === 'acc1');

// ---------------------------------------------------------------- the form ----
const form = () => document.querySelector('form[aria-label="Send us a message"]');
await submit(form());
check('form: what is missing is said under the field, nothing is sent', /at least 3 characters/.test(text(form())) && /Write your message first/.test(text(form())) && !last('create') && field('Subject').getAttribute('aria-invalid') === 'true', text(form()));
check('form: five topics', field('Topic').options.length === 5 && text(field('Topic').options[1]) === "Something isn't working");
await setValue(field('Topic'), 'billing');
await setValue(field('Subject'), 'Invoice e-mails are not sent');
await setValue(field('Message'), 'Since yesterday.\nAll of them.');
handlers.create = () => { throw Object.assign(new Error('You already sent this message.'), { code: 'functions/already-exists', details: { requestId: 'r1' } }); };
await submit(form());
check('sent before: says so with a way to open it, the text stays', text(form()).includes('You already sent this message.') && Boolean(btn('Open it')) && field('Subject').value === 'Invoice e-mails are not sent');
handlers.create = ({ subject, topic }) => ({ request: req('r9', subject, { topic }) });
await click(btn(/^My Requests/));
check('my requests: rows with status', [...document.querySelectorAll('ul[aria-label="My requests"] li')].length === 2 && text().includes('Answered') && text().includes('Solved'));
check('my requests: the new answer is marked, for screen readers too', text(document.querySelector('ul[aria-label="My requests"] li')).startsWith('New reply') && !text(document.querySelectorAll('ul[aria-label="My requests"] li')[1]).includes('New reply'));
await click(btn('Send a Message'));
check('a look at the list keeps what was typed', visible(form()) && field('Message').value === 'Since yesterday.\nAll of them.');
await submit(form());
const sent = last('create');
check('what is sent: topic, text, the page without ids, the build, this sub-account', JSON.stringify({ ...sent, version: 'v' }) === JSON.stringify({ action: 'create', topic: 'billing', subject: 'Invoice e-mails are not sent', message: 'Since yesterday.\nAll of them.', path: '/account/:id/contacts/:id', version: 'v', accountId: 'acc1' }) && Boolean(sent.version), JSON.stringify(sent));
check('sent: the thread opens, the form is empty again', where.search === '?r=r9' && last('get')?.requestId === 'r9' && toasted(/^Sent\./) && form() && field('Subject').value === '', where.search);

// ---------------------------------------------------------------- a thread ----
await act(async () => { go('/account/acc1/support?r=r1'); });
await settle();
check('thread: heading focused, subject and status', text(document.querySelector('h2[tabindex]')) === A.subject && document.activeElement === document.querySelector('h2[tabindex]') && text().includes('Answered'), text().slice(0, 200));
check('thread: text is text', text().includes('It broke <b>yesterday</b>') && !document.querySelector('ol[aria-label="Messages"] b'));
check('thread: mine is "You", the team has its badge', /^You/.test(text(document.querySelectorAll('ol[aria-label="Messages"] li')[0])) && text(document.querySelectorAll('ol[aria-label="Messages"] li')[1]).startsWith('Sagar Inasuitcase support'), text(document.querySelector('ol[aria-label="Messages"]')));
check('thread: the screenshot comes through the callable, never a link', JSON.stringify(last('file')) === '{"action":"file","requestId":"r1","messageId":"m1","fileId":"f1"}' && document.querySelector('ol[aria-label="Messages"] img')?.src.startsWith('blob:') && !document.querySelector('ol[aria-label="Messages"] a'), JSON.stringify(last('file')));
await click(btn('Open screenshot 1'));
check('screenshot: opened large in a dialog', Boolean(dialog()?.querySelector('img[alt="Screenshot 1"]')));
await click(btn('Close', dialog()));
await click(btn('Show Earlier Messages'));
check('earlier messages: put in front', last('messages').cursor === 'OLDER' && text(document.querySelector('ol[aria-label="Messages"] li')).includes('The very first message') && !btn('Show Earlier Messages'));
const replyForm = () => document.querySelector('form[aria-label="Reply"]');
await submit(replyForm());
check('reply: empty is refused', /Write your message first/.test(text(replyForm())) && !last('reply'));
handlers.reply = ({ message }) => ({ request: { ...A, unread: false, status: 'open', message_count: 3 }, message: msg('m3', message, { created_at: ago(0) }) });
const answered = thread();
handlers.get = () => ({ request: { ...answered.request, status: 'open' }, messages: { items: [...answered.messages.items, msg('m3', 'Number 42', { created_at: ago(0) })], nextCursor: null } });
await setValue(field('Your reply'), 'Number 42');
await submit(replyForm());
check('reply: sent and shown once', last('reply').message === 'Number 42' && last('reply').requestId === 'r1' && [...document.querySelectorAll('ol[aria-label="Messages"] li')].filter((li) => /Number 42/.test(text(li))).length === 1 && field('Your reply').value === '', JSON.stringify(last('reply')));
handlers.solve = () => ({ request: { ...A, unread: false, status: 'solved' } });
handlers.get = () => ({ request: { ...answered.request, status: 'solved' }, messages: { items: [...answered.messages.items, { id: 's1', kind: 'status', status: 'solved', by: 'user', body: '', team: false, mine: false, author: '', files: [], created_at: ago(0) }], nextCursor: null } });
await click(btn('Mark Solved'));
check('mark solved: the thread says so, replying would reopen it', last('solve').requestId === 'r1' && text().includes('Marked as solved by you') && text().includes('Replying reopens this request.') && !btn('Mark Solved'));
handlers.reply = () => { throw Object.assign(new Error('You can send 60 replies a day. Try again tomorrow.'), { code: 'functions/resource-exhausted' }); };
await setValue(field('Your reply'), 'Again');
await submit(replyForm());
check('a refused reply: the reason is shown, the text stays', /60 replies a day/.test(text(replyForm())) && field('Your reply').value === 'Again');
const before = calls.filter((c) => c.action === 'get').length;
await act(async () => { w.dispatchEvent(new w.Event('focus')); });
await settle();
check('coming back to the tab reads new answers, the typed reply stays', calls.filter((c) => c.action === 'get').length === before + 1 && field('Your reply').value === 'Again');
handlers.list = (p) => (p.cursor ? { items: [B, req('r3', 'Third')], nextCursor: null } : { items: [{ ...A, unread: false }, B], nextCursor: 'C1', unread: 0 });
await click(btn('My Requests'));
check('back: the list, read again, nothing unread', where.search === '?tab=requests' && !text(document.querySelector('ul[aria-label="My requests"]')).includes('New reply') && text(btn(/^My Requests/)) === 'My Requests');
await click(btn('Load More'));
check('load more: next page, nothing repeated', last('list').cursor === 'C1' && document.querySelectorAll('ul[aria-label="My requests"] li').length === 3 && !btn('Load More'));
handlers.get = () => { throw Object.assign(new Error('This request no longer exists.'), { code: 'functions/not-found' }); };
await click(document.querySelectorAll('ul[aria-label="My requests"] button')[1]);
check("somebody else's request: not found, with the way back", text().includes('This request was not found') && Boolean(btn('See My Requests')));
await unmount();

// ---------------------------------------------------------------- nothing set up, empty, errors ----
handlers = { ...base(), config: () => ({ agency: null, nirantar: null, unread: 0 }), list: () => ({ items: [], nextCursor: null, unread: 0 }) };
await mount('/support?tab=requests', AGENCY);
check('nothing set up: no contact card at all', !card() && !text().includes('Contact us'));
check('agency page: no sub-account in the call', !('accountId' in last('config')));
check('no requests yet: says what will show up here', text().includes('You have not sent a request yet'));
handlers.list = () => { throw Object.assign(new Error('Try again in a moment.'), { code: 'functions/internal' }); };
handlers.config = () => { throw Object.assign(new Error('offline'), { code: 'functions/unavailable' }); };
await unmount();
await mount('/support?tab=requests', AGENCY);
check('errors: both parts say so with a way to retry, the form still works', text().includes('Could not load your requests') && text().includes('Contact details could not be loaded.') && [...document.querySelectorAll('button')].filter((b) => text(b) === 'Try Again').length === 2 && Boolean(form()));
handlers = base();
for (const b of [...document.querySelectorAll('button')].filter((x) => text(x) === 'Try Again')) await click(b);
check('retry: there again', document.querySelectorAll('ul[aria-label="My requests"] li').length === 2 && Boolean(card()));
await unmount();

await mount('/support/r1', AGENCY);
check('/support/:id (notifications) opens the request on the reader\'s own page', where.pathname === '/support' && where.search === '?r=r1' && last('get')?.requestId === 'r1', `${where.pathname}${where.search}`);
await unmount();

// ---------------------------------------------------------------- the inbox ----
const teamRow = (r, d = {}) => ({ ...r, requester: { name: 'Vera Viewer', email: 'vera@beta.test', role: 'viewer' }, agency_name: 'Other Agency', sub_account_id: 'subB', sub_account_name: 'Beta Gym', priority: null, assignee: null, assignee_name: '', page_path: '/account/:id/payments', app_version: 'v1', browser: 'Chrome 131 on Windows', solved_at: null, ...d });
const OPEN = teamRow(req('r1', 'Invoice e-mails are not sent', { topic: 'billing', unread: true }));
const inboxThread = () => ({
  request: { ...OPEN, unread: false, requester: { ...OPEN.requester, status: 'active' } },
  messages: { items: [msg('m1', 'It broke', { mine: false, author: 'Vera Viewer' }), msg('n1', 'They are on the old plan', { kind: 'note', team: true, mine: true, author: 'Sagar' }), { id: 's1', kind: 'status', status: 'open', by: 'user', body: '', team: false, mine: false, author: '', files: [], created_at: ago(5) }], nextCursor: null },
});
handlers = {
  admin_list: () => ({ items: [OPEN, teamRow(req('r5', 'Second'))], nextCursor: null }),
  admin_counts: () => ({ statuses: { open: 2, answered: 4, solved: 7 }, all: 13 }),
  admin_people: () => ({ people: [{ uid: 'pa', name: 'Sagar' }, { uid: 'pa2', name: 'Second Admin' }] }),
  admin_get: () => inboxThread(),
  admin_update: ({ changes }) => ({ request: { ...OPEN, unread: false, ...changes, ...(changes.assignee ? { assignee_name: 'Second Admin' } : {}) }, notified: changes.status ? 1 : 0 }),
  admin_reply: ({ solve }) => ({ request: { ...OPEN, unread: false, status: solve ? 'solved' : 'answered' }, message: {}, notified: 1 }),
  admin_note: () => ({ note: {} }),
  admin_delete_note: () => ({ ok: true }),
  admin_export: () => ({ items: [OPEN], truncated: false }),
};
await mount('/platform/support', [['/platform/support', PlatformSupport]]);
const tabs = () => [...document.querySelectorAll('[role="tab"]')].map(text).join();
check('inbox: tabs with counts, open ones first', tabs() === 'Open2,Answered4,Solved7,All13' && JSON.stringify(calls.find((c) => c.action === 'admin_list')) === '{"action":"admin_list","status":"open"}', `${tabs()} ${JSON.stringify(calls.find((c) => c.action === 'admin_list'))}`);
check('inbox: who and from where, new messages marked', text(document.querySelector('tbody tr')).startsWith('New message') && text(document.querySelector('tbody tr')).includes('Vera Viewer') && text(document.querySelector('tbody tr')).includes('Beta Gym · Other Agency'), text(document.querySelector('tbody tr')));
await setValue(document.querySelector('select[aria-label="Topic"]'), 'billing');
await setValue(document.querySelector('select[aria-label="Assignee"]'), 'none');
for (const t of ['v', 've', 'vera']) await setValue(document.querySelector('input[type="search"]'), t);
await wait(420); await settle();
check('inbox: filters and search go to the server', JSON.stringify(last('admin_list')) === '{"action":"admin_list","search":"vera","status":"open","topic":"billing","assignee":"none"}', JSON.stringify(last('admin_list')));
await click([...document.querySelectorAll('tbody button')][0]);
check('panel: in the address bar, requester details', where.search === '?r=r1' && ['Vera Viewer', 'vera@beta.test', 'Viewer', 'Other Agency', 'Beta Gym', '/account/:id/payments', 'Chrome 131 on Windows'].every((t) => text(dialog()).includes(t)), text(dialog()).slice(0, 400));
check('panel: a way into the sub-account', Boolean(dialog().querySelector('a[href="/account/subB/dashboard"]')));
check('panel: notes are marked, statuses name the requester', text(dialog()).includes('Internal note') && text(dialog()).includes('They are on the old plan') && text(dialog()).includes('Reopened by the requester'));
check('inbox: opening it reads it', !text(document.querySelector('tbody tr')).startsWith('New message'));
await setValue(field('Assignee', dialog()), 'pa2');
await setValue(field('Priority', dialog()), 'urgent');
check('panel: assignee and priority', JSON.stringify(calls.filter((c) => c.action === 'admin_update').map((c) => c.changes)) === '[{"assignee":"pa2"},{"priority":"urgent"}]', JSON.stringify(calls.filter((c) => c.action === 'admin_update')));
await setValue(field('New note', dialog()), 'Ask billing');
await click(btn('Add Note', dialog()));
check('panel: note', JSON.stringify(last('admin_note')) === '{"action":"admin_note","requestId":"r1","body":"Ask billing"}');
await click(btn('Delete note', dialog()));
await click(btn('Delete Note', document.querySelector('[role="alertdialog"]') || document.body));
check('panel: note deleted after asking', last('admin_delete_note')?.noteId === 'n1', JSON.stringify(last('admin_delete_note')));
await click(btn('Send Reply', dialog()));
check('panel: an empty reply is refused', /Write your message first/.test(text(dialog())) && !last('admin_reply'));
await setValue(field('Your reply', dialog()), 'Fixed.');
await click(btn('Send and Mark Solved', dialog()));
check('panel: reply and solve; the row leaves the Open tab, counts are read again', JSON.stringify(last('admin_reply')) === '{"action":"admin_reply","requestId":"r1","message":"Fixed.","solve":true}' && document.querySelectorAll('tbody tr').length === 1 && toasted(/requester was told/) && calls.filter((c) => c.action === 'admin_counts').length >= 2, JSON.stringify(last('admin_reply')));
await setValue(field('Status', dialog()), 'answered');
check('panel: status', JSON.stringify(last('admin_update').changes) === '{"status":"answered"}');
await click(btn('Close', dialog()));
check('panel: closed, out of the address bar', where.search === '' && !dialog());
blobs.length = 0;
await click(btn('Export CSV'));
const csv = blobs.length ? await blobs.at(-1).text() : '';
check('export: the same filters, a CSV file', JSON.stringify(last('admin_export')) === '{"action":"admin_export","search":"vera","status":"open","topic":"billing","assignee":"none"}' && csv.includes('"Invoice e-mails are not sent"') && csv.includes('"vera@beta.test"') && toasted(/^1 request exported/), csv.slice(0, 200));
handlers.admin_list = () => ({ items: [], nextCursor: null });
await click(btn(/^Solved/));
check('inbox: nothing matches', last('admin_list').status === 'solved' && text().includes('No requests match') && Boolean(btn('Clear Filters')));
handlers.admin_list = () => { throw Object.assign(new Error('Only platform admins can open the support inbox.'), { code: 'functions/permission-denied' }); };
await click(btn('Clear Filters'));
check('inbox: an error is shown', text().includes('Only platform admins can open the support inbox.') && Boolean(btn('Try Again')));
await unmount();

// ---------------------------------------------------------------- platform settings ----
mock.store.set('SystemSettings/platform_config', { maintenanceMode: false, supportEmail: 'old@x.test', support_contact: { email: 'care@nirantar.test', hours: 'Always' } });
await mount('/platform/settings?section=support', [['/platform/settings', PlatformSettings]]);
check('settings: what is stored is shown', field('Support email')?.value === 'care@nirantar.test' && field('Support hours').value === 'Always' && field('Phone').value === '');
await setValue(field('Help centre link'), 'http://help.test');
await setValue(field('WhatsApp number'), '12');
await submit(document.querySelector('form'));
check('settings: what is wrong is said under the field, nothing is saved', text().includes('Enter a link that starts with https://') && text().includes('with its country code, like') && field('Help centre link').getAttribute('aria-invalid') === 'true' && !mock.store.get('SystemSettings/platform_config').support_contact.help_url);
await setValue(field('Help centre link'), 'https://help.test');
await setValue(field('WhatsApp number'), '+91 98765 43210');
await submit(document.querySelector('form'));
check('settings: stored under the new key', JSON.stringify(mock.store.get('SystemSettings/platform_config').support_contact) === '{"email":"care@nirantar.test","phone":"","whatsapp":"919876543210","help_url":"https://help.test","hours":"Always"}' && toasted(/Support details saved/), JSON.stringify(mock.store.get('SystemSettings/platform_config')));
await unmount();

const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |useLayoutEffect|React Router Future Flag|Missing `Description`/.test(e));
check('no unexpected errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(s, '-', n, d ? `\n      ${d}` : '');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
