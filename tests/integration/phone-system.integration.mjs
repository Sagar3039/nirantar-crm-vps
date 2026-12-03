/**
 * Integration test: Settings > Phone System of a sub-account, mounted for real in jsdom.
 *   VPS sub-account (on PostgreSQL): status + numbers from the VPS API, "Receiving" / "Messaging Service" badges with
 *   the server's explanation, buy a number (search by area code, monthly price, confirm), release (typed number),
 *   call handling (ring mode saved), the "Twilio changes are off" note, connect Twilio when not connected (token not
 *   kept in the page).
 *   Firebase sub-account: the callables as before, no VPS request, no buy / release / call handling.
 * Run: node tests/integration/phone-system.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/settings', pretendToBeVisual: true });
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
const SVC = '+15551110005';
let status = {
  connected: true, own_credentials: true, shared_from: null, account_sid_masked: 'AC1234••••••••abcd', voice_configured: true, whatsapp_configured: false,
  default_number: MAIN, default_country_code: '1', assigned_numbers: [MAIN, SVC], cached_numbers: [], backend: 'vps',
  twilio_changes: { allowed: true, reason: null }, account_error: null, receiving: {}, health: [],
};
const numbers = () => ({
  all: [{ phone_number: MAIN, friendly_name: 'Main' }, { phone_number: SVC, friendly_name: 'Shared' }, { phone_number: '+15551110007', friendly_name: 'Spare' }],
  assigned: status.assigned_numbers, available: [{ phone_number: '+15551110007' }], defaultNumber: MAIN,
  receiving: { [MAIN]: 'ok', [SVC]: 'messaging_service' },
  warnings: { [SVC]: 'This number is in the Twilio Messaging Service "Franchise Scopes 1", which sends incoming texts to old.example. Choose "Defer to sender\'s webhook".' },
});
const callView = {
  timezone: 'Asia/Kolkata',
  stored: { voicemail_message: '', voicemail_greeting_url: '' },
  settings: { timeout: 20, voicemail_enabled: true, missed_text: false, missed_text_message: 'Hi', routing: { mode: 'simultaneous', ring_seconds_each: 15, users: [], forward_numbers: [], business_hours: { enabled: false, timezone: 'Asia/Kolkata', hours: {} }, after_hours: { action: 'voicemail' }, ivr: { enabled: false, options: [] }, whisper: { enabled: false, text: '' } } },
  people: [{ uid: 'u1', name: 'Test Owner' }, { uid: 'u2', name: 'Asha', forwards_to_phone: true }],
};
const ok = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const body = init.body ? JSON.parse(init.body) : null;
  const method = init.method || 'GET';
  requests.push({ path: u.pathname, search: u.search, method, body });
  const p = u.pathname.replace(/^\/v1\/accounts\/acc1\/phone/, '');
  if (p === '/status') return ok(status);
  if (p === '/numbers') return ok(numbers());
  if (p === '/available') return ok({ country: 'US', type: 'local', price: { monthly: 1.15, unit: 'USD' }, numbers: [{ phone_number: '+14155550100', locality: 'San Francisco', region: 'CA', capabilities: { sms: true, mms: true, voice: true }, address_requirements: 'none' }] });
  if (p === '/numbers/buy') return ok({ success: true, state: 'ok', warning: null });
  if (p === '/numbers/release') return ok({ success: true });
  if (p === '/webhooks/repair') return ok({ success: true, receiving: { [MAIN]: 'ok' }, warnings: {} });
  if (p === '/call-settings') return ok(callView);
  if (p === '/credentials') { status = { ...status, connected: true }; return ok({ success: true, warning: null, status }); }
  return new Response('{"error":{"message":"not faked"}}', { status: 404, headers: { 'content-type': 'application/json' } });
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
const mock = await server.ssrLoadModule(FIREBASE);
const { toasts } = await server.ssrLoadModule(SONNER);
// acc1 is served by the VPS (the live backend switch); fb1 is not.
const { backendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
Object.assign(backendEnv, { VITE_CRM_API_URL: 'http://api.test', VITE_CONVERSATIONS_BACKEND: 'postgres', VITE_CONVERSATIONS_PG_ACCOUNTS: 'acc1' });
const fb = await server.ssrLoadModule('/src/lib/firebase.js');
fb.auth.currentUser.getIdToken = async () => 'test-id-token';
const { default: SubAccountPhoneSystem } = await server.ssrLoadModule('/src/components/settings/SubAccountPhoneSystem.jsx');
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
const field = (label) => document.querySelector(`[aria-label="${label}"]`);
let root;
const mount = async (accountId) => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [`/account/${accountId}/settings`] }, h(Routes, null, h(Route, { path: '/account/:accountId/settings', element: h(SubAccountPhoneSystem, { canEdit: true }) }))));
  });
  await settle(15);
};
const unmount = async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; };
const reqs = (path, method) => requests.filter((r) => r.path.endsWith(path) && (!method || r.method === method));

/* ---- 1. VPS sub-account ----------------------------------------------------------------------------------------- */
const fbCalls = [];
for (const n of ['getTwilioStatus', 'getTwilioNumbers', 'assignTwilioNumber', 'syncTwilioNumberWebhooks', 'recoverMissedTexts']) mock.callables[n] = () => { fbCalls.push(n); return {}; };
await mount('acc1');
check('status and numbers come from the VPS API', reqs('/phone/status').length >= 1 && reqs('/phone/numbers').length >= 1, JSON.stringify(requests.map((r) => r.path)));
check('no Firebase callable for the numbers', fbCalls.length === 0, fbCalls.join(','));
const badges = [...document.querySelectorAll('span[title]')];
const recv = badges.find((s) => /Receiving/.test(s.textContent));
check('"Receiving" badge with "Webhooks OK"', Boolean(recv) && /Webhooks OK/.test(recv.getAttribute('title')), badges.map((b) => b.textContent).join('|'));
const svc = badges.find((s) => /Messaging Service/.test(s.textContent));
check('Messaging Service badge carries the server explanation', Boolean(svc) && /Franchise Scopes 1/.test(svc.getAttribute('title')), svc?.getAttribute('title'));
check('VPS: no "Recover missed texts" (Firebase-only)', !btn('Recover missed texts'));

await click(btn('Buy number'), 'Buy number');
await setValue(field('Area code'), '415');
await click(btn('Search'), 'Search');
const search = reqs('/phone/available')[0];
check('search asks by country, type and area code', Boolean(search) && /country=US/.test(search.search) && /area_code=415/.test(search.search) && /type=local/.test(search.search), search?.search);
const radio = document.querySelector('input[name="buy-number"]');
await act(async () => { radio?.click(); });
await settle(3);
check('the monthly price is shown before buying', /\$1\.15 \/ month/.test(text()), text().slice(0, 400));
await click(btn('Buy +14155550100'), 'Buy +14155550100');
const buy = reqs('/phone/numbers/buy', 'POST')[0];
check('buy sends the number with confirm', buy?.body?.phoneNumber === '+14155550100' && buy.body.confirm === true && buy.body.country === 'US' && buy.body.type === 'local', JSON.stringify(buy?.body));
check('bought: success toast', JSON.stringify(toasts).includes('is yours'), JSON.stringify(toasts).slice(0, 300));

await click([...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Release'), 'Release');
const releaseBtn = btn('Release number');
check('release needs the number typed', Boolean(releaseBtn) && releaseBtn.disabled === true);
await setValue(field('Type the number to confirm'), MAIN);
await click(btn('Release number'), 'Release number');
const rel = reqs('/phone/numbers/release', 'POST')[0];
check('release posts the typed confirmation', rel?.body?.phoneNumber === MAIN && rel.body.confirm === MAIN, JSON.stringify(rel?.body));

check('call handling loads from the VPS', reqs('/phone/call-settings', 'GET').length >= 1 && Boolean(field('Ring mode')));
await setValue(field('Ring mode'), 'round_robin');
await click(btn('Save call handling'), 'Save call handling');
const save = reqs('/phone/call-settings', 'PATCH')[0];
check('call handling saves the ring mode', save?.body?.call_routing?.mode === 'round_robin' && save.body.incoming_call_timeout === 20, JSON.stringify(save?.body)?.slice(0, 300));
await click(btn('Fix webhooks'), 'Fix webhooks');
check('"Fix webhooks" asks the VPS to repair', reqs('/phone/webhooks/repair', 'POST').length === 1);
await unmount();

/* ---- 2. server may not change Twilio; not connected ------------------------------------------------------------------- */
status = { ...status, twilio_changes: { allowed: false, reason: 'Automatic Twilio changes are switched off on this server (TWILIO_WRITES).' } };
await mount('acc1');
check('the "Twilio changes off" note says why', /TWILIO_WRITES/.test(text()));
await unmount();
status = { ...status, connected: false, own_credentials: false, account_sid_masked: null, assigned_numbers: [] };
await mount('acc1');
check('not connected: connect form on the page', Boolean(btn('Connect Twilio')) && /Account SID/.test(text()));
const inputs = [...document.querySelectorAll('input')];
await setValue(inputs.find((i) => i.placeholder === 'AC...'), 'AC00000000000000000000000000000001');
await setValue(inputs.find((i) => i.type === 'password'), 'tok-secret-value');
await click(btn('Connect Twilio'), 'Connect Twilio');
const cred = reqs('/phone/credentials', 'POST')[0];
check('connect posts SID + token', cred?.body?.account_sid === 'AC00000000000000000000000000000001' && cred.body.auth_token === 'tok-secret-value', JSON.stringify(cred?.body));
check('the token is not left in the page', !document.body.innerHTML.includes('tok-secret-value'));
await unmount();

/* ---- 3. Firebase sub-account -------------------------------------------------------------------------------------------- */
const before = requests.length;
mock.callables.getTwilioStatus = () => ({ connected: true, account_sid_masked: 'ACfb••', voice_configured: false, whatsapp_configured: false, default_number: '+15550001111', default_country_code: '91', assigned_numbers: ['+15550001111'], cached_numbers: [] });
mock.callables.getTwilioNumbers = () => ({ all: [{ phone_number: '+15550001111' }], receiving: { '+15550001111': 'ok' } });
await mount('fb1');
check('the VPS page never called a Firebase phone callable', fbCalls.length === 0, fbCalls.join(','));
// Tenancy is VPS-only (firebase-zero-tenancy): the sub-account document itself is read there; nothing phone-related is.
const phoneRequests = requests.slice(before).filter((r) => !(r.method === 'GET' && r.path === '/v1/accounts/fb1'));
check('Firebase sub-account: no VPS phone request', phoneRequests.length === 0, JSON.stringify(phoneRequests));
check('Firebase sub-account: old badge, no buy / release / call handling', /Receiving texts/.test(text()) && !btn('Buy number') && !btn('Save call handling') && Boolean(btn('Save Voice Settings')));
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
