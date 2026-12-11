/**
 * Integration test: the support desk (Phase 3) mounted for real in jsdom against a fake `support` callable and a fake fetch.
 *   widget: Free plan shows the upgrade prompt instead of the form; a paid plan shows the plan line; the severity is sent
 *     only when chosen; a resolved case shows "Case #N" and the 1-5 rating, which is sent; a closed case has no reply form
 *   console (/platform/support-desk): view tabs with counts, SLA countdown column, filters in the call, bulk actions,
 *     presence, the case panel (?case=): SLA clocks, reply with "Then", internal note, move with reason, escalate, merge,
 *     macro, customer context and timeline; Reports cards and backlog; Settings: plans, SLA policies, team, macros
 *   public pages: /help-desk/contact web form (sent, upgrade answer, bot trap) and /help-desk/feedback/:token
 * Run: node tests/integration/support-desk.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/platform/support-desk', pretendToBeVisual: true });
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
const mock = await server.ssrLoadModule(FIREBASE);
const { toasts } = await server.ssrLoadModule(SONNER);
const { default: SupportPage } = await server.ssrLoadModule('/src/pages/SupportPage.jsx');
const { default: SupportDesk } = await server.ssrLoadModule('/src/pages/platform/SupportDesk.jsx');
const { default: HelpDeskContact } = await server.ssrLoadModule('/src/pages/public/helpdesk/HelpDeskContact.jsx');
const { default: HelpDeskFeedback } = await server.ssrLoadModule('/src/pages/public/helpdesk/HelpDeskFeedback.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route, useLocation } = await server.ssrLoadModule('react-router-dom');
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
const btn = (label, rootEl = document.body) => [...(rootEl || document.body).querySelectorAll('button, [role="tab"]')].find((b) => text(b) === label || b.getAttribute('aria-label') === label || (label instanceof RegExp && (label.test(text(b)) || label.test(b.getAttribute('aria-label') || ''))));
const setValue = async (el, value) => {
  if (!el) { results.push(['FAIL', `missing field for "${value}"`, (new Error().stack || '').split('\n')[2] || '']); return; }
  const proto = el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await settle(3);
};
const submit = async (form) => {
  if (!form) { results.push(['FAIL', 'missing form to submit', (new Error().stack || '').split('\n')[2] || '']); return; }
  await act(async () => { form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); });
  await settle();
};
const dialog = () => [...document.querySelectorAll('[role="dialog"]')].at(-1);
const field = (label, rootEl = document.body) => { const l = [...(rootEl || document.body).querySelectorAll('label')].find((x) => text(x).replace('*', '') === label); return l ? document.getElementById(l.htmlFor) : null; };
const toasted = (re) => toasts.list.some((t) => re.test(t.message));
const tick = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };

// ---------------------------------------------------------------- fakes ----
const calls = [];
const last = (action) => calls.filter((c) => c.action === action).at(-1);
let handlers = {};
mock.callables.support = (payload) => { calls.push(payload); const f = handlers[payload.action]; if (!f) throw Object.assign(new Error(`no fake for ${payload.action}`), { code: 'functions/unknown' }); return f(payload); };
const fetches = [];
let fetchAnswer = () => ({ status: 200, body: {} });
const fakeFetch = async (url, init = {}) => {
  fetches.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
  const a = fetchAnswer(String(url), init);
  return { ok: a.status < 400, status: a.status, json: async () => a.body };
};
globalThis.fetch = fakeFetch; w.fetch = fakeFetch;
const ago = (min) => new Date(Date.now() - min * 60e3).toISOString();
const ahead = (min) => new Date(Date.now() + min * 60e3).toISOString();
const req = (id, subject, d = {}) => ({ id, ref: id.toUpperCase(), topic: 'question', subject, status: 'open', unread: false, message_count: 1, last_from: 'user', created_at: ago(90), updated_at: ago(30), ...d });
const msg = (id, body, d = {}) => ({ id, kind: 'user', body, team: false, mine: true, author: 'Test Owner', files: [], created_at: ago(60), ...d });
const GOLD = { tier: 'gold', plan: 'gold', status: 'active', chat_hours: 'Mon-Fri 09:00-18:00 (India time)', capabilities: { open_case: true, sla: true, chat: true } };
const FREE = { tier: 'free', plan: 'free', status: 'active', capabilities: { open_case: false, sla: false, chat: false } };
const widget = (ent) => ({
  config: () => ({ agency: null, nirantar: { email: 'care@x.test' }, unread: 0 }),
  entitlement: () => ({ entitlement: ent }),
  list: () => ({ items: [], nextCursor: null, unread: 0 }),
});

let root;
let where = null;
const Where = () => { where = useLocation(); return null; };
const mount = async (entry, pages) => {
  calls.length = 0; toasts.list.length = 0; fetches.length = 0;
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

// ---------------------------------------------------------------- widget: Free plan ----
handlers = widget(FREE);
await mount('/account/acc1/support', ACCOUNT);
check('free plan: the upgrade prompt instead of the form', text().includes('Support cases come with a paid plan') && !document.querySelector('form[aria-label="Send us a message"]') && last('entitlement')?.accountId === 'acc1', text().slice(0, 300));
check('free plan: a way to the help articles', [...document.querySelectorAll('a')].some((a) => text(a) === 'Browse Help Articles' && a.target === '_blank'));
await unmount();

// ---------------------------------------------------------------- widget: Gold plan ----
handlers = {
  ...widget(GOLD),
  create: ({ subject }) => ({ request: req('r9', subject), case: { number: 1042, severity: 'P2', status: 'new' } }),
  get: () => ({ request: req('r9', 'Calendar is down'), messages: { items: [msg('m1', 'Down')], nextCursor: null } }),
};
await mount('/account/acc1/support', ACCOUNT);
const form = () => document.querySelector('form[aria-label="Send us a message"]');
check('gold plan: the form and the plan line', Boolean(form()) && /Support hours: Mon-Fri 09:00-18:00 \(India time\)/.test(text(document.querySelector('[data-testid="support-plan"]'))), text(document.querySelector('[data-testid="support-plan"]')));
const sev = [...(form()?.querySelectorAll('select') || [])].find((s) => [...s.options].some((o) => o.value === 'P1'));
check('severity: "How much does it block you?" offers P1-P4', Boolean(field('How much does it block you?')) && Boolean(sev) && sev.options.length === 5, sev ? sev.options.length : 'none');
await setValue(field('Subject'), 'Calendar is down');
await setValue(field('Message'), 'Nothing loads.');
await submit(form());
check('severity: not sent unless chosen', Boolean(last('create')) && !('severity' in last('create')), JSON.stringify(last('create')));
await unmount();
await mount('/account/acc1/support', ACCOUNT);
await setValue(field('Subject'), 'Calendar is down');
await setValue(field('Message'), 'Nothing loads.');
await setValue([...form().querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'P1')), 'P1');
await submit(form());
check('severity: sent when chosen', last('create')?.severity === 'P1', JSON.stringify(last('create')));
await unmount();

// ---------------------------------------------------------------- widget: resolved case, rating ----
const solved = {
  request: req('r1', 'Invoices fail', { status: 'solved' }), messages: { items: [msg('m1', 'Invoices fail')], nextCursor: null },
  case: { number: 1001, status: 'resolved', status_label: 'Resolved', can_reopen: true, can_rate: true, csat_score: null, reopen_until: ahead(60 * 24 * 10), merged: false },
};
handlers = { ...widget(GOLD), get: () => solved, csat: ({ score }) => ({ case: { ...solved.case, can_rate: false, csat_score: score } }) };
await mount('/account/acc1/support?r=r1', ACCOUNT);
check('thread: "Case #N" and its stage', text().includes('Case #1001 · Resolved'), text().slice(0, 400));
check('thread: the 1-5 rating', document.querySelectorAll('[role="radiogroup"][aria-label="Rating from 1 to 5"] [role="radio"]').length === 5);
await click(btn('4 - Good'));
await click(btn('Send Rating'));
check('rating: sent and thanked', last('csat')?.score === 4 && last('csat')?.requestId === 'r1' && text().includes('Thanks for rating our support 4/5.'), JSON.stringify(last('csat')));
await unmount();

handlers = { ...widget(GOLD), get: () => ({ ...solved, case: { ...solved.case, status: 'closed', status_label: 'Closed', can_reopen: false, can_rate: false } }) };
await mount('/account/acc1/support?r=r1', ACCOUNT);
check('closed for good: no reply form, says to send a new request', !document.querySelector('form[aria-label="Reply"]') && text().includes('Send a new request if you need more help.'));
await unmount();

// ---------------------------------------------------------------- console ----
const kase = (n, d = {}) => ({
  id: `c${n}`, number: n, ref: `C${n}`, status: 'in_progress', severity: 'P2', tier: 'gold', product_module: 'calendars', channel: 'widget', language: 'en', level: 'L1',
  queue_id: 'general', assignee_uid: null, assignee_name: '', requester_uid: 'u9', requester_email: 'vera@beta.test', requester_name: 'Vera Viewer', agency_id: 'ag2',
  sub_account_id: 'subB', subject: `Case ${n} subject`, verified: true, war_room: false, manager_escalated: false, merged_into: null, migrated: false, reopen_count: 0,
  agent_replies: 0, sla_state: 'running', created_at: ago(120), updated_at: ago(10), agency_name: 'Other Agency', sub_account_name: 'Beta Gym',
  sla: { kind: 'first_response', status: 'running', due_at: ahead(95), target: '4 h' }, ...d,
});
const Q = [
  kase(1001),
  kase(1002, { severity: 'P1', war_room: true, sla: { kind: 'resolution', status: 'breached', due_at: ago(30) }, sla_state: 'breached' }),
  kase(1003, { status: 'waiting_on_customer', sla: { kind: 'resolution', status: 'paused', due_at: null } }),
];
const CAL = 'Mon-Fri 09:00-18:00 (India time)';
const detailOf = (c) => ({
  case: c,
  sla: [{ kind: 'first_response', status: 'met', target: '4 business hours', calendar: CAL, due_at: ago(10) }, { kind: 'resolution', status: 'running', target: '2 business days', calendar: CAL, due_at: ahead(600) }],
  timeline: [
    { id: '1', at: ago(120), actor_type: 'customer', actor_name: 'Vera Viewer', type: 'created', from: null, to: 'new', payload: { channel: 'widget' } },
    { id: '2', at: ago(100), actor_type: 'system', actor_name: '', type: 'assigned', from: 'new', to: 'assigned', payload: { assignee_name: 'Sagar' } },
  ],
  context: {
    agency: { id: 'ag2', name: 'Other Agency', status: 'active' }, sub_account: { id: 'subB', name: 'Beta Gym', plan: 'pro', status: 'active' },
    requester: { uid: 'u9', name: 'Vera Viewer', email: 'vera@beta.test', role: 'viewer', status: 'active' }, entitlement: GOLD,
    other_cases: [{ id: 'c900', number: 900, subject: 'Old one', status: 'closed', severity: 'P3' }], recent_errors: [{ type: 'email', error: 'Mailbox full', at: ago(60) }],
  },
  allowed: ['waiting_on_customer', 'escalated', 'resolved', 'closed'],
  messages: { items: [msg('m1', 'Calendar is down', { mine: false, author: 'Vera Viewer' })], nextCursor: null },
});
const H = (fr, res) => ({ first_response: fr, resolution: res });
const SETTINGS = {
  version: 1, default_tier: 'gold', grace_days: 14, reopen_days: 14, auto_close_days: 7, pause_cap_days: 3, warn_pct: 75, capacity_default: 8, matrix: {},
  calendars: [
    { id: 'business_in', name: 'Business hours (India)', mode: 'business', timezone: 'Asia/Kolkata', hours: { mon: [['09:00', '18:00']] }, holidays: ['2026-12-25'] },
    { id: 'always', name: '24x7', mode: '24x7', timezone: 'UTC', hours: {}, holidays: [] },
  ],
  sla: {
    gold: { calendar: 'business_in', P1: H(60, 480), P2: H(240, 1080), P3: H(540, 2700), P4: H(1080, 5400) },
    platinum: { calendar: 'always', P1: H(15, 240), P2: H(60, 720), P3: H(240, 2880), P4: H(480, 7200) },
  },
  escalation: { P1: 0, P2: 60, P3: 240, P4: 240 },
  queues: [{ id: 'general', name: 'General', modules: [], languages: [], tiers: [], level: 'L1' }],
};
const caseIn = (caseId) => Q.find((c) => c.id === caseId) || Q[0];
handlers = {
  desk_counts: () => ({ mine: 1, unassigned: 2, open: 3, breaching: 1, escalated: 0, waiting: 1, war_room: 1, presence: 'online' }),
  desk_queue: () => ({ items: Q, nextCursor: null }),
  desk_agents: () => ({
    agents: [{ uid: 'pa', name: 'Sagar', active: true, presence: 'online', levels: ['L1', 'L2'], modules: [], languages: [], tiers: [], capacity: 8, is_manager: true, open_count: 3 }],
    people: [{ uid: 'pa', name: 'Sagar' }, { uid: 'pa2', name: 'Second Admin' }],
  }),
  desk_macros: () => ({ items: [{ id: 'mac1', name: 'Ask for a screenshot', body: 'Hi {{name}}, send a screenshot please.', set_status: null, set_severity: null }] }),
  desk_bulk: ({ caseIds }) => ({ done: caseIds.length, failed: [] }),
  desk_presence: ({ presence }) => ({ presence }),
  desk_case: ({ caseId }) => detailOf(caseIn(caseId)),
  desk_reply: ({ caseId, then }) => detailOf({ ...caseIn(caseId), status: then }),
  desk_note: ({ caseId }) => detailOf(caseIn(caseId)),
  desk_transition: ({ caseId, to }) => detailOf({ ...caseIn(caseId), status: to }),
  desk_escalate: ({ caseId }) => detailOf({ ...caseIn(caseId), status: 'escalated', level: 'L2' }),
  desk_merge: ({ caseId }) => detailOf({ ...caseIn(caseId), status: 'closed', merged_into: 'c1002' }),
  desk_apply_macro: ({ caseId }) => detailOf({ ...caseIn(caseId), status: 'waiting_on_customer' }),
  desk_reports: () => ({
    first_response: { total: 20, met: 19, pct: 95 }, resolution: { total: 10, met: 9, pct: 90 }, csat: { count: 8, avg: 4.5, satisfied_pct: 87.5 },
    fcr: { resolved: 10, first_contact: 6, pct: 60 }, reopen: { resolved: 10, reopened: 1, pct: 10 }, escalation: { created: 20, escalated: 3, pct: 15 }, mttr_hours: 7.5,
    backlog: ['P1', 'P2', 'P3', 'P4'].map((s, i) => ({ severity: s, open: i + 1, breached: i === 0 ? 1 : 0, unassigned: 0 })),
  }),
  desk_settings: () => ({ settings: SETTINGS, inbox: 'support@inbound.example.test' }),
  desk_settings_save: ({ settings }) => ({ settings }),
  desk_entitlements: () => ({ items: [{ agency_id: 'ag2', agency_name: 'Other Agency', plan: 'gold', override_tier: null, past_due_since: null, grace_days: null, tier: 'gold', status: 'active' }], nextCursor: null, default_tier: 'gold' }),
  desk_entitlement_save: ({ entitlement }) => ({ entitlement }),
  desk_agent_save: ({ agent }) => ({ agent }),
  desk_macro_save: ({ macro }) => ({ macro: { id: 'mac2', ...macro } }),
};
const DESK = [['/platform/support-desk', SupportDesk]];
await mount('/platform/support-desk', DESK);
const tabsText = () => [...document.querySelectorAll('[role="tab"]')].map(text).join();
check('console: page tabs and view tabs with counts', tabsText().startsWith('Queue,Knowledge Base,Reports,Settings,My Cases1,Unassigned2,All Open3,SLA at Risk1,Escalated'), tabsText());
check('console: the open view is asked first', last('desk_queue')?.view === 'open', JSON.stringify(last('desk_queue')));
const rows = () => [...document.querySelectorAll('table tbody tr')];
check('console: rows with case number, severity, plan and status', rows().length === 3 && text(rows()[0]).includes('#1001 Case 1001 subject') && text(rows()[0]).includes('P2') && text(rows()[0]).includes('Gold') && text(rows()[0]).includes('In Progress'), rows().map(text).join(' | '));
const slaCol = (r) => text(r.querySelectorAll('td')[5]);
check('console: SLA countdowns (time left, breached, paused)', / left/.test(slaCol(rows()[0])) && /^Breached .* ago/.test(slaCol(rows()[1])) && slaCol(rows()[2]).startsWith('Paused'), rows().map(slaCol).join(' | '));
check('console: the war room is marked', Boolean(rows()[1].querySelector('[aria-label="War room"]')));
check('console: my presence', document.querySelector('select[aria-label="My presence"]')?.value === 'online');
await setValue(document.querySelector('select[aria-label="Severity"]'), 'P1');
check('filters: sent with the view', last('desk_queue')?.severity === 'P1' && last('desk_queue')?.view === 'open', JSON.stringify(last('desk_queue')));
await click(btn(/^Unassigned/));
check('views: switching asks for that view', last('desk_queue')?.view === 'unassigned' && last('desk_queue')?.severity === 'P1');
await tick(rows()[0].querySelector('input[type="checkbox"]'));
await tick(rows()[1].querySelector('input[type="checkbox"]'));
const bulkBar = () => document.querySelector('[role="region"][aria-label="Bulk actions"]');
check('bulk: the bar shows how many are selected', text(bulkBar()).startsWith('2 selected'), text(bulkBar() || document.body).slice(0, 120));
await setValue(document.querySelector('select[aria-label="Assign selected"]'), 'pa2');
check('bulk: assign the selected cases', last('desk_bulk')?.op === 'assign' && last('desk_bulk')?.value === 'pa2' && JSON.stringify(last('desk_bulk')?.caseIds) === '["c1001","c1002"]' && toasted(/2 cases changed/), JSON.stringify(last('desk_bulk')));
check('bulk: the selection is cleared after the reload', !bulkBar());
handlers.desk_bulk = () => ({ done: 1, failed: [{ id: 'c1002', message: 'Give a reason to close an open case.' }] });
await tick(rows()[0].querySelector('input[type="checkbox"]'));
await tick(rows()[1].querySelector('input[type="checkbox"]'));
await setValue(document.querySelector('select[aria-label="Close selected"]'), 'spam');
check('bulk: close as spam, a partial failure is told', last('desk_bulk')?.op === 'close' && last('desk_bulk')?.value === 'spam' && toasts.list.some((t) => /1 changed, 1 not/.test(t.message)), JSON.stringify(toasts.list.at(-1)));
await setValue(document.querySelector('select[aria-label="My presence"]'), 'away');
check('presence: changed', last('desk_presence')?.presence === 'away' && toasted(/You are away/));

// the case panel
await click(rows()[0].querySelector('td:nth-child(2) button'), 'case row');
const panel = () => dialog();
check('panel: opened from the row, in the address bar', where.search === '?case=c1001' && last('desk_case')?.caseId === 'c1001', where.search);
check('panel: header with number, subject and plan', text(panel()).includes('Case #1001') && text(panel()).includes('Case 1001 subject') && text(panel()).includes('Gold'), text(panel() || document.body).slice(0, 300));
check('panel: SLA clocks (met, time left) with the calendar', text(panel()).includes('First response · target 4 business hours') && text(panel()).includes('Met') && / left/.test(text(panel()?.querySelector('[aria-label="SLA"]'))) && text(panel()).includes(CAL), text(panel()?.querySelector('[aria-label="SLA"]')));
check('panel: customer context with recent errors and other cases', text(panel()).includes('Other Agency (active)') && text(panel()).includes('Beta Gym · plan pro') && text(panel()).includes('Mailbox full') && text(panel()).includes('#900 Old one'));
check('panel: the conversation and the timeline', text(panel()).includes('Calendar is down') && panel()?.querySelectorAll('ol[aria-label="Timeline"] li').length === 2);
const replyF = () => panel()?.querySelector('form[aria-label="Reply to the customer"]');
await setValue(field('Reply', replyF()), 'Fixed on our side.');
await setValue(field('Then', replyF()), 'resolved');
await setValue(field('Resolution summary', replyF()), 'Restarted the sync.');
await submit(replyF());
check('reply: sent with "Then" and the summary', JSON.stringify(last('desk_reply')) === '{"action":"desk_reply","caseId":"c1001","message":"Fixed on our side.","then":"resolved","summary":"Restarted the sync."}' && toasted(/Reply sent/), JSON.stringify(last('desk_reply')));
await setValue(panel()?.querySelector('textarea[aria-label="Note for the team"]'), 'Customer on old plan');
await submit(panel()?.querySelector('form[aria-label="Internal note"]'));
check('note: internal note added', last('desk_note')?.body === 'Customer on old plan' && toasted(/Note added/));
const moveF = () => panel()?.querySelector('form[aria-label="Change status"]');
await setValue(field('Move to', moveF()), 'closed');
await setValue(field('Reason', moveF()), 'spam');
await submit(moveF());
check('move: closed with a reason', last('desk_transition')?.to === 'closed' && last('desk_transition')?.reason === 'spam', JSON.stringify(last('desk_transition')));
const escF = () => panel()?.querySelector('form[aria-label="Escalate"]');
await setValue(field('Handoff summary', escF()), 'Sync broken after the update; logs attached.');
await submit(escF());
check('escalate: to L2 with the handoff summary', last('desk_escalate')?.to === 'L2' && /Sync broken/.test(last('desk_escalate')?.summary || '') && toasted(/Escalated/), JSON.stringify(last('desk_escalate')));
const mergeF = () => panel()?.querySelector('form[aria-label="Merge"]');
await setValue(field('Merge into case', mergeF()), '#1002');
await submit(mergeF());
check('merge: by case number', last('desk_merge')?.into === '#1002' && toasted(/Merged/));
await setValue(field('Macro', replyF()), 'mac1');
check('macro: applied by id', last('desk_apply_macro')?.macroId === 'mac1' && toasted(/Macro applied/));
await unmount();

// reports
await mount('/platform/support-desk', DESK);
await click(btn('Reports'));
const want = ['First-response SLA', '95%', 'Resolution SLA', '90%', 'CSAT', '4.5 / 5', 'First-contact resolution', '60%', 'Reopen rate', '10%', 'Escalation rate', '15%', 'Mean time to resolution', '7.5 h'];
check('reports: SLA compliance, CSAT, FCR, reopen and escalation rates', want.every((s) => text().includes(s)), want.filter((s) => !text().includes(s)).join());
check('reports: backlog by priority', document.querySelectorAll('table[aria-label="Backlog by priority"] tbody tr').length === 4 && text(document.querySelector('table[aria-label="Backlog by priority"]')).includes('P1 - Critical'));
await setValue(document.querySelector('select[aria-label="Period"]'), '7');
const span = last('desk_reports');
check('reports: the period is sent', Boolean(span) && Math.round((Date.parse(span.to) - Date.parse(span.from)) / 86400000) === 7, JSON.stringify(span));

// settings
await click(btn('Settings'));
await settle(20);
check('settings: plans per agency, with the inbox address', text().includes('Other Agency') && text().includes('support@inbound.example.test'), text().slice(0, 400));
await setValue(document.querySelector('select[aria-label="Override of Other Agency"]'), 'platinum');
await setValue(document.querySelector('input[aria-label="Grace days, Other Agency"]'), '10');
await click(btn('Save', document.querySelector('table[aria-label="Support plans"]')), 'save plan');
const ent = last('desk_entitlement_save');
check('settings: an admin override and grace days saved', ent?.agencyId === 'ag2' && ent?.entitlement.override_tier === 'platinum' && ent?.entitlement.grace_days === 10 && ent?.entitlement.plan === 'gold', JSON.stringify(ent));
await click(btn('SLA & Routing'));
check('settings: SLA policies in hours', document.querySelector('input[aria-label="Gold P1 first response hours"]')?.value === '1' && document.querySelector('input[aria-label="Platinum P1 resolution hours"]')?.value === '4');
check('settings: holidays of the calendar shown', [...document.querySelectorAll('textarea')].some((t) => t.value === '2026-12-25'));
await setValue(document.querySelector('input[aria-label="Gold P2 first response hours"]'), '3');
await setValue(document.querySelector('input[aria-label="P2 escalation hours"]'), '2');
await click(btn('Save Settings'));
const saved = last('desk_settings_save')?.settings;
check('settings: saved in minutes', saved?.sla.gold.P2.first_response === 180 && saved?.escalation.P2 === 120 && toasted(/settings saved/), JSON.stringify(saved?.sla?.gold?.P2));
await click(btn('Team'));
check('team: agents with levels and capacity, add another admin', text().includes('Sagar') && document.querySelector('input[aria-label="Capacity of Sagar"]')?.value === '8' && Boolean(btn('Second Admin')));
await click(btn('Second Admin'));
check('team: a platform admin added at L1', last('desk_agent_save')?.agent.uid === 'pa2' && JSON.stringify(last('desk_agent_save')?.agent.levels) === '["L1"]', JSON.stringify(last('desk_agent_save')));
await click(btn('Macros'));
check('macros: listed', text().includes('Ask for a screenshot'));
await setValue(field('Macro name'), 'Thanks');
await setValue(field('Reply text'), 'Thanks {{name}}!');
await submit(document.querySelector('form[aria-label="New macro"]'));
check('macros: saved', last('desk_macro_save')?.macro.name === 'Thanks' && last('desk_macro_save')?.macro.set_status === null, JSON.stringify(last('desk_macro_save')));
await unmount();

// ---------------------------------------------------------------- public: web form ----
fetchAnswer = (url) => (url.endsWith('/web-form') ? { status: 200, body: { ok: true, number: 1050 } } : { status: 404, body: {} });
await mount('/help-desk/contact', [['/help-desk/contact', HelpDeskContact]]);
const hf = () => document.querySelector('form[aria-label="Contact support"]');
check('web form: the brand, and the bot trap is out of the tab order', text().includes('Contact Inasuitcase Support') && document.getElementById('hd-website')?.tabIndex === -1);
await submit(hf());
check('web form: what is missing is said, nothing is sent', fetches.length === 0 && /Fill in your e-mail/.test(text(hf())));
await setValue(document.getElementById('hd-email'), 'vera@beta.test');
await setValue(document.getElementById('hd-subject'), 'Cannot sign in');
await setValue(document.getElementById('hd-message'), 'The code never arrives.');
await setValue(document.getElementById('hd-severity'), 'P2');
await submit(hf());
check('web form: sent to the public route, only what is filled in', Boolean(fetches.at(-1)?.url.endsWith('/v1/public/support/web-form')) && JSON.stringify(fetches.at(-1).body) === '{"email":"vera@beta.test","subject":"Cannot sign in","severity":"P2","message":"The code never arrives."}', JSON.stringify(fetches.at(-1)));
check('web form: the case number is shown', text().includes('Your case #1050 is with our team'));
await unmount();
fetchAnswer = () => ({ status: 200, body: { ok: false, upgrade: true } });
await mount('/help-desk/contact', [['/help-desk/contact', HelpDeskContact]]);
await setValue(document.getElementById('hd-email'), 'free@x.test');
await setValue(document.getElementById('hd-subject'), 'Help me');
await setValue(document.getElementById('hd-message'), 'Please.');
await submit(hf());
check('web form: no plan with cases says so, with the help articles', text().includes('Support cases come with a paid plan') && Boolean(btn('Try Another E-mail')));
await unmount();

// ---------------------------------------------------------------- public: survey link ----
fetchAnswer = (url, init) => (init.method === 'POST' ? { status: 200, body: { ok: true } } : { status: 200, body: { number: 1001, subject: 'Invoices fail', rated: false, score: null } });
await mount('/help-desk/feedback/c1.abc', [['/help-desk/feedback/:token', HelpDeskFeedback]]);
check('survey: the case is named', text().includes('Case #1001: Invoices fail') && Boolean(fetches[0]?.url.includes('/feedback?t=c1.abc')), JSON.stringify(fetches[0]));
await click(btn('5 - Excellent'));
await click(btn('Send Rating'));
check('survey: the rating is sent with the token and thanked', JSON.stringify(fetches.at(-1)?.body) === '{"t":"c1.abc","score":5,"comment":""}' && text().includes('Thanks for rating our support 5/5.'), JSON.stringify(fetches.at(-1)));
await unmount();
fetchAnswer = () => ({ status: 404, body: { error: { code: 'invalid-argument', message: 'This survey link is not valid any more.' } } });
await mount('/help-desk/feedback/bad', [['/help-desk/feedback/:token', HelpDeskFeedback]]);
check('survey: a bad link says so', text().includes('This link can’t be used') && text().includes('This survey link is not valid any more.'));
await unmount();

const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |useLayoutEffect|React Router Future Flag|Missing `Description`/.test(e));
check('no unexpected errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(s, '-', n, d ? `\n      ${d}` : '');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
