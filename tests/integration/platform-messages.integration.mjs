/**
 * Integration test: platform messages (Platform events, Phase 2), mounted for real in jsdom against fake APIs.
 *   pop-up: shows once on the next page load, "Don't show again" dismisses it for good, its button opens the link
 *   banners: highlight banner with its button and Dismiss, menu highlights stay out of the banner slot,
 *     scheduled maintenance banner shown to everyone (also signed out) and hidden for the session
 *   Broadcasts composer: required fields, audience check, test send, Send Now asks first and sends, statistics,
 *     maintenance needs its window, scheduled broadcasts can be cancelled
 * Run: node tests/integration/platform-messages.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/dashboard', pretendToBeVisual: true });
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
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0); w.requestAnimationFrame = globalThis.requestAnimationFrame;
Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
const logged = [];
const errors = [];
for (const m of ['log', 'info', 'warn', 'debug']) { const was = console[m]; console[m] = (...a) => { logged.push(a.map(String).join(' ')); if (m === 'log') was(...a); }; }
console.error = (...a) => { logged.push(a.map(String).join(' ')); errors.push(String(a[0]).slice(0, 200)); };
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
    ...(await import('./vps-test-aliases.mjs')).vpsAliases(),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { toasts } = await server.ssrLoadModule(SONNER);

const { default: PlatformMessagesHost } = await server.ssrLoadModule('/src/components/platformMessages/PlatformMessagesHost.jsx');
const { default: BroadcastsSection } = await server.ssrLoadModule('/src/components/platform/settings/BroadcastsSection.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route, useLocation } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : String(detail).slice(0, 500)]);
const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await wait(12); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const click = async (el, what = '') => {
  if (!el) { results.push(['FAIL', `missing control to click ${what}`, (new Error().stack || '').split('\n')[2] || '']); return; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); });
  await settle();
};
const btn = (label, rootEl = document.body) => [...rootEl.querySelectorAll('button')].find((b) => (label instanceof RegExp ? label.test(text(b)) || label.test(b.getAttribute('aria-label') || '') : text(b) === label || b.getAttribute('aria-label') === label));
const setValue = async (el, value) => {
  if (!el) { results.push(['FAIL', 'missing field', (new Error().stack || '').split('\n')[2] || '']); return; }
  const proto = el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await settle(2);
};
const field = (label) => { const l = [...document.querySelectorAll('label')].find((x) => x.htmlFor && text(x).replace('*', '') === label); return l ? document.getElementById(l.htmlFor) : null; };
const dialog = () => document.querySelector('[role="dialog"]');
const radio = (label) => [...document.querySelectorAll('label')].find((l) => text(l).startsWith(label))?.querySelector('input');

let root = null;
let where = null;
function Where() { where = useLocation(); return null; }
const mount = async (node, path = '/dashboard') => {
  const el = document.getElementById('root');
  root = createRoot(el);
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: '*', element: h(React.Fragment, null, h(Where), node, h(ConfirmHost)) })))); });
  await settle(10);
};
const unmount = async () => { await act(async () => { root.unmount(); }); root = null; document.body.innerHTML = '<div id="root"></div>'; };

// ================================================================ pop-up + banners ====
const marks = [];
const HOUR = 3600 * 1000;
let messages = {
  popups: [
    { id: 'p1', channel: 'popup', title: 'Your ticket was resolved', body: 'We closed "Login loop". Reply to reopen it.', link: '/support', cta_label: 'View Ticket', options: { popup_mode: 'until_dismissed' } },
    { id: 'p2', channel: 'popup', title: 'Second pop-up', body: 'Shown on a later page load.', link: null, options: { popup_mode: 'once' } },
  ],
  highlights: [
    { id: 'h1', channel: 'highlight', title: 'New: Broadcast reports', body: 'See who read what.', link: '/reports', cta_label: 'Take a Look', options: { style: 'banner' } },
    { id: 'h2', channel: 'highlight', title: 'Menu only', body: '', link: null, options: { style: 'menu', menu_path: '/conversations' } },
  ],
};
let notices = { maintenance: [{ id: 'mx1', title: 'Database upgrade', body: 'Sign-ins pause for 10 minutes.', starts_at: new Date(Date.now() + 2 * HOUR).toISOString(), ends_at: new Date(Date.now() + 3 * HOUR).toISOString(), state: 'scheduled' }] };
const hostApi = {
  enabled: true,
  fetchMessages: async () => messages,
  fetchNotices: async () => notices,
  mark: async (id, what) => { marks.push(`${id}:${what}`); return { ok: true }; },
};
await mount(h(PlatformMessagesHost, { api: hostApi }));
check('pop-up: shown on page load with its title, message and buttons', Boolean(dialog()) && text(dialog()).includes('Your ticket was resolved') && text(dialog()).includes('Reply to reopen it.') && Boolean(btn('View Ticket')) && Boolean(btn("Don't show again")) && Boolean(btn('Close')), text(dialog()));
check('pop-up: marked seen when shown', marks.includes('p1:seen'), marks.join(','));
check('pop-up: only one at a time', !text().includes('Second pop-up'));
const banners = [...document.querySelectorAll('[data-testid="highlight-banner"]')];
check('banner: highlight shows title, message and its button; menu highlights stay out of it', banners.length === 1 && text(banners[0]).includes('New: Broadcast reports') && text(banners[0]).includes('Take a Look') && !text(banners[0]).includes('Menu only'), banners.map((b) => text(b)).join(' | '));
const mbanner = document.querySelector('[data-testid="maintenance-banner"]');
check('maintenance: scheduled banner with title and message', Boolean(mbanner) && /Scheduled maintenance/.test(text(mbanner)) && text(mbanner).includes('Database upgrade') && text(mbanner).includes('Sign-ins pause'), text(mbanner));
await click(btn("Don't show again"), "Don't show again");
check("pop-up: Don't show again dismisses it on the server and closes it", marks.includes('p1:dismiss') && !text().includes('Your ticket was resolved'), marks.join(','));
check('pop-up: the next one waits for the next load', Boolean(dialog()) && text(dialog()).includes('Second pop-up'), text(dialog()));
await click(btn('Close'), 'Close');
check('pop-up: Close on a show-once pop-up closes it', !dialog());
await click(btn('Dismiss: New: Broadcast reports'), 'Dismiss banner');
check('banner: Dismiss marks it and removes it', marks.includes('h1:dismiss') && document.querySelectorAll('[data-testid="highlight-banner"]').length === 0, marks.join(','));
await click(btn('Hide this notice'), 'Hide this notice');
check('maintenance: Hide this notice hides it for this session', !document.querySelector('[data-testid="maintenance-banner"]') && JSON.parse(sessionStorage.getItem('pm_hidden_maintenance') || '[]').includes('mx1'), JSON.stringify(sessionStorage));
await unmount();
sessionStorage.clear();

// banner button and pop-up button open their links
marks.length = 0;
messages = { popups: [{ id: 'p3', channel: 'popup', title: 'Big news', body: 'Try it.', link: '/reports', cta_label: 'Open Reports', options: { popup_mode: 'once' } }], highlights: [{ id: 'h3', channel: 'highlight', title: 'Trial ends in 3 days', body: 'Choose a plan.', link: '/settings?tab=billing', cta_label: 'Choose a Plan', options: { style: 'banner' } }] };
notices = { maintenance: [{ id: 'mx2', title: 'Upgrade', body: '', starts_at: new Date(Date.now() - HOUR).toISOString(), ends_at: new Date(Date.now() + HOUR).toISOString(), state: 'active' }] };
await mount(h(PlatformMessagesHost, { api: hostApi }));
check('maintenance: in progress wording', /Maintenance in progress until/.test(text(document.querySelector('[data-testid="maintenance-banner"]'))), text(document.querySelector('[data-testid="maintenance-banner"]')));
check('pop-up: a show-once pop-up has no "Don\'t show again"', Boolean(dialog()) && !btn("Don't show again"));
await click(btn('Open Reports'), 'Open Reports');
check('pop-up: its button marks a click and opens the page', marks.includes('p3:click') && where?.pathname === '/reports' && !dialog(), `${marks.join(',')} ${where?.pathname}`);
await click(btn('Choose a Plan'), 'Choose a Plan');
check('banner: its button marks a click and opens the page', marks.includes('h3:click') && where?.pathname === '/settings' && where?.search === '?tab=billing', `${marks.join(',')} ${where?.pathname}${where?.search}`);
await unmount();

// signed out / feature off: nothing fetched
let fetched = 0;
await mount(h(PlatformMessagesHost, { api: { ...hostApi, enabled: false, fetchMessages: async () => { fetched++; return messages; } } }));
check('host: nothing is fetched or shown when platform messages are off', fetched === 0 && !dialog() && !document.querySelector('[data-testid="highlight-banner"]'));
await unmount();

// ================================================================ Broadcasts composer ====
const calls = [];
let list = [
  { id: 'b-sent', type: 'feature', title: 'Smart lists', body: 'x', channels: ['in_app'], audience: { roles: [] }, status: 'sent', sent_at: new Date(Date.now() - HOUR).toISOString(), stats: { total: 4, sent: 4, read: 1 } },
  { id: 'b-sched', type: 'offer', title: 'Black Friday', body: 'y', channels: ['email'], audience: { roles: ['agency_admin'] }, status: 'scheduled', send_at: new Date(Date.now() + 24 * HOUR).toISOString() },
];
let nextId = 1;
const saved = {};
const bcApi = {
  listBroadcasts: async () => { calls.push(['list']); return { broadcasts: list }; },
  createBroadcast: async (p) => { calls.push(['create', p]); const b = { ...p, id: `b${nextId++}`, status: 'draft' }; saved[b.id] = b; return { broadcast: b }; },
  updateBroadcast: async (id, p) => { calls.push(['update', id, p]); saved[id] = { ...saved[id], ...p }; return { broadcast: saved[id] }; },
  previewAudience: async (aud) => { calls.push(['audience', aud]); return { count: 12, sample: [{ name: 'Asha Admin' }, { email: 'dev@example.com' }] }; },
  testBroadcast: async (id) => { calls.push(['test', id]); return { sent: [{ channel: 'in_app', status: 'sent' }, { channel: 'email', status: 'sent' }] }; },
  sendBroadcast: async (id) => { calls.push(['send', id]); return { recipients: 12 }; },
  cancelBroadcast: async (id) => { calls.push(['cancel', id]); list = list.map((b) => (b.id === id ? { ...b, status: 'cancelled' } : b)); return { ok: true }; },
  broadcastStats: async (id) => { calls.push(['stats', id]); return { broadcast: { id, title: 'Smart lists' }, total: { total: 4, sent: 4, read: 1 }, channels: [{ channel: 'in_app', total: 4, queued: 0, sent: 4, read: 1, failed: 0, skipped: 0, clicked: 0 }] }; },
  deleteBroadcast: async (id) => { calls.push(['delete', id]); return { ok: true }; },
};
const last = (name) => [...calls].reverse().find((c) => c[0] === name);
await mount(h(BroadcastsSection, { api: bcApi }), '/platform/settings?section=broadcasts');
check('broadcasts: list with status, type and read stats', text().includes('Smart lists') && text().includes('Black Friday') && text().includes('4 sent · 1 read (25%)') && Boolean(btn(/Statistics/)) && Boolean(btn(/^Cancel$/)), text());
await click(btn(/Statistics/), 'Statistics');
check('statistics: per channel table', Boolean(dialog()) && text(dialog()).includes('Statistics: Smart lists') && text(dialog()).includes('In-app notification'), text(dialog()));
await click(btn('Close', dialog()) || dialog()?.querySelector('button[aria-label="Close"]'), 'close stats');
await settle();

await click(btn(/New Broadcast/), 'New Broadcast');
check('composer: opens with type, audience, channels and preview', Boolean(dialog()) && text(dialog()).includes('New Broadcast') && text(dialog()).includes('Audience') && text(dialog()).includes('Channels') && Boolean(dialog().querySelector('aside[aria-label="Preview"]')), text(dialog()).slice(0, 300));
await click(btn('Send Now'), 'Send Now (empty)');
check('composer: missing title and message are said, nothing sent', text(dialog()).includes('Add a title.') && text(dialog()).includes('Add the message.') && !last('send') && !last('create'), text(dialog()).slice(0, 300));
await setValue(field('Title'), 'Workflows 2.0');
await setValue(field('Message'), 'Build automations faster with the new builder.');
await setValue(field('Button text'), 'See What\'s New');
await setValue(field('Button link'), '/automations');
check('composer: preview shows what people will see', text(dialog().querySelector('aside[aria-label="Preview"]')).includes('Workflows 2.0'), text(dialog().querySelector('aside[aria-label="Preview"]')));
const agencyBox = [...dialog().querySelectorAll('label')].find((l) => text(l) === 'Agency owners & admins')?.querySelector('input');
await click(agencyBox, 'role checkbox');
await click(btn(/Check Audience/), 'Check Audience');
const reach = document.querySelector('[data-testid="audience-count"]');
check('composer: Check Audience counts people for the chosen role', Boolean(reach) && text(reach).includes('12 people will get it') && text(reach).includes('Asha Admin') && JSON.stringify(last('audience')?.[1]?.roles) === '["agency_admin"]', `${text(reach)} ${JSON.stringify(last('audience'))}`);
const emailBox = [...dialog().querySelectorAll('label')].find((l) => text(l) === 'Email')?.querySelector('input');
await click(emailBox, 'Email channel');
check('composer: email adds a subject and says it has an unsubscribe link', Boolean(field('Email subject')) && /unsubscribe link/.test(text(dialog())), text(dialog()).slice(0, 200));
await click(btn(/Send Test to Me/), 'Send Test to Me');
check('composer: test send saves a draft then sends the test to me', last('create')?.[1]?.title === 'Workflows 2.0' && last('test')?.[1] === 'b1' && toasts.list.some((t) => t.type === 'success' && /Test sent to you/.test(t.message)), JSON.stringify(calls.slice(-3)));
check('composer: payload carries channels, audience and link', JSON.stringify(last('create')[1].channels.sort()) === JSON.stringify(['email', 'highlight', 'in_app']) && last('create')[1].cta_url === '/automations' && last('create')[1].type === 'feature', JSON.stringify(last('create')[1]));
await click(btn('Send Now'), 'Send Now');
const confirm = [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].find((d) => text(d).includes('Send this broadcast now?'));
check('composer: Send Now asks first, naming how many people and channels', Boolean(confirm) && text(confirm).includes('12 people') && !last('send'), confirm ? text(confirm) : text());
await click(btn('Send Now', confirm), 'confirm Send Now');
check('composer: confirmed send updates the draft and sends it', last('update')?.[1] === 'b1' && last('send')?.[1] === 'b1' && toasts.list.some((t) => /Broadcast sent to 12 people/.test(t.message)) && !text().includes('Workflows 2.0'), JSON.stringify(calls.slice(-3)));

// maintenance needs its window
await click(btn(/New Broadcast/), 'New Broadcast (maintenance)');
await click(radio('Maintenance notice'), 'Maintenance type');
check('composer: maintenance asks for its window', Boolean(field('Maintenance starts')) && Boolean(field('Maintenance ends')) && /including on the sign-in page/.test(text(dialog())));
await setValue(field('Title'), 'Database upgrade');
await setValue(field('Message'), 'Sign-ins pause briefly.');
await click(btn('Save Draft'), 'Save Draft');
check('composer: maintenance without a window is refused', text(dialog()).includes('Set when the maintenance starts.') && last('create')?.[1]?.title !== 'Database upgrade', text(dialog()).slice(0, 300));
const local = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
await setValue(field('Maintenance starts'), local(Date.now() + 2 * HOUR));
await setValue(field('Maintenance ends'), local(Date.now() + 3 * HOUR));
await click(btn('Save Draft'), 'Save Draft (window)');
check('composer: maintenance draft saved with its window', last('create')?.[1]?.type === 'maintenance' && Boolean(last('create')[1].starts_at) && Boolean(last('create')[1].ends_at) && toasts.list.some((t) => t.message === 'Draft saved.'), JSON.stringify(last('create')));

// cancel a scheduled broadcast
await click(btn(/^Cancel$/), 'Cancel scheduled');
const ask = [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].find((d) => text(d).includes('Cancel this broadcast?'));
check('broadcasts: cancelling a scheduled one asks first', Boolean(ask));
await click(btn('Cancel Broadcast', ask), 'Cancel Broadcast');
check('broadcasts: cancelled', last('cancel')?.[1] === 'b-sched' && toasts.list.some((t) => t.message === 'Broadcast cancelled.'), JSON.stringify(last('cancel')));
await unmount();

const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |useLayoutEffect|React Router Future Flag|Missing `Description`|DialogContent/.test(e));
check('no unexpected errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(s, '-', n, d ? `\n      ${d}` : '');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
