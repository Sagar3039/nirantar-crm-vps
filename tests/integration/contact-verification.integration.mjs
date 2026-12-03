/**
 * Integration test: verifying my own email and phone (so I can reset my password with a code), and what admins see,
 * mounted for real (the whole <App/>) in jsdom against fake callables.
 *   My Profile: Verified / Not verified for email and phone, each with its button; email by code, by link (AWS test
 *     mode) and the switch to the link when the server says so; phone verify / add / change by a texted code
 *   the reminder banner: shown while neither is verified, dismissible (and stays dismissed), gone once one is verified
 *   sub-account Profile & Password: the same rows
 *   Team (agency) and Platform Users: each person's verified email / phone, read-only
 * Run: node tests/integration/contact-verification.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/settings', pretendToBeVisual: true });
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
for (const m of ['log', 'info', 'warn', 'debug']) { const was = console[m]; console[m] = (...a) => { if (m === 'log') was(...a); }; }
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const AUTH = here('./auth-context-mock.jsx');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
    { find: /^@\/lib\/vpsCallable$/, replacement: new URL('./vps-callable-mock.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') },
    { find: /^@\/lib\/tenancyApi$/, replacement: new URL('./tenancy-vps-mock.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') },
    { find: /^@\/lib\/tenancyWrites$/, replacement: new URL('./tenancy-vps-mock.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') },
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: AUTH },
    { find: /^@\/lib\/EntitlementsContext$/, replacement: here('./entitlements-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
const { toasts } = await server.ssrLoadModule(SONNER);
const { authConfig } = await server.ssrLoadModule(AUTH);
const { auth } = await server.ssrLoadModule('/src/lib/firebase.js');
const { default: App } = await server.ssrLoadModule('/src/App.jsx');
const { default: PlatformUsers } = await server.ssrLoadModule('/src/pages/platform/PlatformUsers.jsx');
const { MemoryRouter } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;
const { store } = mock;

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
const btn = (label, rootEl = document.body) => rootEl && [...rootEl.querySelectorAll('button')].find((b) => (label instanceof RegExp ? label.test(text(b)) : text(b) === label || b.getAttribute('aria-label') === label));
const setValue = async (el, value) => {
  if (!el) { results.push(['FAIL', 'missing field', (new Error().stack || '').split('\n')[2] || '']); return; }
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event('input', { bubbles: true })); });
  await settle(2);
};
const submit = async (form) => {
  if (!form) { results.push(['FAIL', 'missing form', (new Error().stack || '').split('\n')[2] || '']); return; }
  await act(async () => { form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); });
  await settle();
};
const dialog = () => document.querySelector('[role="dialog"]');
const dialogForm = () => dialog()?.querySelector('form');
const banner = () => document.querySelector('[role="region"][aria-label="Verify your email or phone"]');
const emailRow = () => document.querySelector('[data-testid="email-verification"]');
const fail = (message, code = 'invalid-argument', details) => { throw Object.assign(new Error(message), { code: `functions/${code}`, ...(details ? { details } : {}) }); };

// ---------------------------------------------------------------- fakes ----
const calls = [];
const last = (name, action) => calls.filter((c) => c.name === name && (!action || c.p.action === action)).at(-1)?.p;
const count = (name, action) => calls.filter((c) => c.name === name && (!action || c.p.action === action)).length;
let on = {};
const fake = (name, pick) => { mock.callables[name] = (p) => { calls.push({ name, p: JSON.parse(JSON.stringify(p ?? {})) }); const f = on[pick ? pick(p) : name]; return f ? f(p) : {}; }; };
fake('authEmail', (p) => `email:${p.action}:${p.step || ''}`);
fake('sendOtp');
fake('linkPhoneNumber');
fake('listUsers');

const GOOD = '246810';
const PHONE = '+919876543210';
const me = auth.currentUser;
let reloads = 0;
me.reload = async () => { reloads += 1; };
me.getIdToken = async () => 'id-token';
const profile = (extra = {}) => store.set('Users/u1', { email: 'agent@example.com', role: 'agency_owner', agency_id: 'ag1', status: 'active', ...extra });
store.set('Agency/ag1', { name: 'Test Agency', owner_uid: 'u1' });
store.set('SubAccount/acc1', { name: 'Acme Plumbing', agency_id: 'ag1', status: 'active' });

let root;
const visit = async (url) => {
  calls.length = 0; toasts.list.length = 0;
  window.history.pushState({}, '', url);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(App)); });
  // Pages load on demand: wait for the profile rows (or the page's own content) like a person would.
  for (let i = 0; i < 100 && !document.getElementById('profile-email') && !document.querySelector('[data-testid="phone-verification"]') && !url.includes('dashboard') && !url.includes('tab=team'); i++) await wait(50);
  await settle();
};
const unmount = async () => { await act(async () => { root.unmount(); }); };

// ================================================================ My Profile, nothing verified ====
authConfig.emailCodeEnabled = true; authConfig.smsEnabled = true;
me.emailVerified = false;
profile({ phone_number: PHONE }); // typed by an admin: not verified
await visit('/settings?tab=my-profile');
const phoneField = () => document.getElementById('profile-phone')?.closest('div.flex')?.parentElement;
check('profile: email shows Not verified, with Verify', text(emailRow()).includes('Not verified') && Boolean(btn('Verify', emailRow())), text(emailRow()));
check('profile: a typed phone shows Not verified, with Verify', document.getElementById('profile-phone')?.value === PHONE && text(phoneField()).includes('Not verified') && Boolean(btn('Verify', phoneField())), text(phoneField()));
check('banner: shown while neither is verified, never blocking', text(banner()).includes('Verify your email or phone so you can reset your password with a code') && Boolean(btn('Verify Email', banner())) && Boolean(btn('Verify Phone', banner())) && Boolean(document.getElementById('profile-email')));

// ---- email by code ----
on = {
  'email:verify_email_code:send': () => ({ ok: true, sent: true, expiresInSeconds: 600, resendInSeconds: 30 }),
  'email:verify_email_code:check': (p) => { if (p.code !== GOOD) fail('That code is not right or has expired. Check the newest email, or ask for a new code.'); me.emailVerified = true; return { ok: true, verified: true }; },
};
await click(btn('Verify', emailRow()), 'email Verify');
check('email: the dialog says where the code goes', text(dialog()).includes('Verify your email') && text(dialog()).includes("We'll email a 6-digit code to agent@example.com"), text(dialog()));
await submit(dialogForm());
check('email: asks the server for my own code (no address sent)', JSON.stringify(last('authEmail')) === JSON.stringify({ action: 'verify_email_code', step: 'send' }), JSON.stringify(last('authEmail')));
await setValue(document.getElementById('verify-email-code'), '111111');
await submit(dialogForm());
check('email: a wrong code says so and stays', text(dialog()).includes('That code is not right') && me.emailVerified === false);
await setValue(document.getElementById('verify-email-code'), GOOD);
const reloadsBefore = reloads;
await submit(dialogForm());
check('email: the right code confirms it; the login is read again', !dialog() && reloads > reloadsBefore && toasts.list.some((t) => t.type === 'success' && t.message.includes('agent@example.com is verified')), JSON.stringify(toasts.list));
check('email: now Verified, no button', text(emailRow()).includes('Verified') && !text(emailRow()).includes('Not verified') && !btn('Verify', emailRow()), text(emailRow()));
check('banner: gone once one is verified', !banner());
await unmount();

// ---- email by link (AWS test mode) ----
authConfig.emailCodeEnabled = false;
me.emailVerified = false;
on = { 'email:verify_email:': () => ({ ok: true, sent: true }) };
await visit('/settings?tab=my-profile');
await click(btn('Verify', emailRow()), 'email Verify');
check('link: offered when codes cannot be emailed', text(dialog()).includes("We'll email a confirmation link to agent@example.com") && Boolean(btn('Send Link', dialog())), text(dialog()));
await submit(dialogForm());
check('link: the confirmation email, back to this page', last('authEmail')?.action === 'verify_email' && /\/settings\?tab=my-profile$/.test(last('authEmail')?.continueUrl || ''), JSON.stringify(last('authEmail')));
await submit(dialogForm());
check('link: not opened yet, says so', text(dialog()).includes('Not confirmed yet'));
me.emailVerified = true;
await submit(dialogForm());
check('link: opened, verified', !dialog() && text(emailRow()).includes('Verified'));
await unmount();

// ---- the server refuses codes (AWS went into test mode): straight to the link ----
authConfig.emailCodeEnabled = true;
me.emailVerified = false;
on = {
  'email:verify_email_code:send': () => fail("Codes by email can't be sent right now. We'll email you a confirmation link instead.", 'failed-precondition', { reason: 'use_link' }),
  'email:verify_email:': () => ({ ok: true, sent: true }),
};
await visit('/settings?tab=my-profile');
await click(btn('Verify', emailRow()));
await submit(dialogForm());
check('use_link: the link goes out instead, and the dialog says so', count('authEmail', 'verify_email') === 1 && text(dialog()).includes('We sent a confirmation link to agent@example.com'), text(dialog()));
await unmount();

// ================================================================ phone ====
me.emailVerified = false;
on = {
  sendOtp: (p) => ({ success: true, status: 'pending', phoneNumber: p.phoneNumber }),
  linkPhoneNumber: async (p) => {
    if (p.code !== GOOD) fail('Invalid verification code. Please check and try again.');
    await mock.setDoc(mock.doc({}, 'Users', 'u1'), { phone_number: p.phoneNumber, phone: p.phoneNumber, phone_verified: p.phoneNumber }, { merge: true });
    return { success: true, phoneNumber: p.phoneNumber };
  },
};
await visit('/settings?tab=my-profile');
await click(btn('Verify', phoneField()), 'phone Verify');
check('phone: the dialog starts with the number on file', text(dialog()).includes('Verify your phone number') && document.getElementById('verify-phone-number')?.value === PHONE);
await submit(dialogForm());
check('phone: a code is texted to that number', last('sendOtp')?.phoneNumber === PHONE && text(dialog()).includes(`Enter the 6-digit code we texted to ${PHONE}`), JSON.stringify(last('sendOtp')));
await setValue(document.getElementById('verify-phone-code'), '111111');
await submit(dialogForm());
check('phone: a wrong code says so', text(dialog()).includes('Invalid verification code'));
await setValue(document.getElementById('verify-phone-code'), GOOD);
await submit(dialogForm());
check('phone: linked with the code; Verified, and the button becomes Change', !dialog() && JSON.stringify(last('linkPhoneNumber')) === JSON.stringify({ phoneNumber: PHONE, code: GOOD, countryCode: '91' }) && text(phoneField()).includes('Verified') && !text(phoneField()).includes('Not verified') && Boolean(btn('Change', phoneField())), text(phoneField()));
check('banner: gone with a verified phone', !banner());
await click(btn('Change', phoneField()));
check('phone: changing starts with an empty number', document.getElementById('verify-phone-number')?.value === '' && text(dialog()).includes('Change your phone number'));
await setValue(document.getElementById('verify-phone-number'), '98765 00000');
await submit(dialogForm());
check('phone: a new number without + gets +91', last('sendOtp')?.phoneNumber === '+919876500000', JSON.stringify(last('sendOtp')));
await unmount();

profile({}); // no phone at all
await visit('/settings?tab=my-profile');
check('phone: none yet offers Add Phone', Boolean(btn('Add Phone', phoneField())) && document.getElementById('profile-phone')?.placeholder === 'No phone number yet');
authConfig.smsEnabled = false;
await unmount();
await visit('/settings?tab=my-profile');
check('phone: no button while texts cannot be sent', !btn('Add Phone', phoneField()) && !btn('Verify Phone', banner()));
authConfig.smsEnabled = true;
await unmount();

// ================================================================ banner: dismiss ====
me.emailVerified = false;
profile({});
await visit('/dashboard');
check('banner: on the app pages too', Boolean(banner()));
await click(btn('Dismiss', banner()));
check('banner: dismissed', !banner() && Number(localStorage.getItem('nirantar_verify_contact_dismissed:u1')) > 0);
await unmount();
await visit('/dashboard');
check('banner: stays dismissed on this browser', !banner());
await unmount();
localStorage.removeItem('nirantar_verify_contact_dismissed:u1');

// ================================================================ sub-account Profile & Password ====
profile({ phone_number: PHONE, phone_verified: PHONE });
await visit('/account/acc1/settings-account?tab=my-profile');
const subPhone = () => document.querySelector('[data-testid="phone-verification"]');
check('sub-account: email Not verified with Verify, phone Verified with Change', text(emailRow()).includes('Not verified') && Boolean(btn('Verify', emailRow())) && text(subPhone()).includes('Verified') && Boolean(btn('Change', subPhone())), `${text(emailRow())} | ${text(subPhone())} | ${text(document.querySelector('main')).slice(0, 300)}`);
check('sub-account: the banner is not shown once the phone is verified', !banner());
await unmount();

// ================================================================ admins: read-only status ====
const PEOPLE = [
  { id: 'u1', email: 'agent@example.com', display_name: 'Agent', role: 'agency_owner', agency_id: 'ag1', status: 'active', contact_verification: { email: true, phone: false, has_email: true, has_phone: false } },
  { id: 'u2', email: 'sam@example.com', display_name: 'Sam Staff', role: 'staff', agency_id: 'ag1', status: 'active', phone_number: PHONE, contact_verification: { email: false, phone: false, has_email: true, has_phone: true } },
  { id: 'u3', email: 'riya@example.com', display_name: 'Riya', role: 'staff', agency_id: 'ag1', status: 'active', contact_verification: { email: false, phone: true, has_email: true, has_phone: true } },
];
on = { listUsers: () => ({ users: PEOPLE }) };
await visit('/settings?tab=team');
for (let i = 0; i < 40 && !text().includes('Sam Staff'); i++) await wait(50);
const teamRow = (name) => [...document.querySelectorAll('tr')].find((tr) => text(tr).includes(name));
check('team: each person\'s verified email / phone', text(teamRow('Sam Staff')).includes('Email not verified') && text(teamRow('Sam Staff')).includes('Phone not verified') && text(teamRow('Riya')).includes('Phone verified') && text(teamRow('Agent')).includes('No phone'), text(teamRow('Sam Staff')));
check('team: read-only (no verify buttons for other people)', !btn('Verify', teamRow('Sam Staff')) && !btn(/Verify/, teamRow('Riya')));
await unmount();

calls.length = 0;
document.body.innerHTML = '<div id="root"></div>';
root = createRoot(document.getElementById('root'));
await act(async () => { root.render(h(MemoryRouter, null, h(PlatformUsers))); });
for (let i = 0; i < 40 && !text().includes('Sam Staff'); i++) await wait(50);
const puRow = (name) => [...document.querySelectorAll('tr')].find((tr) => text(tr).includes(name));
check('platform users: the same, read-only', text(puRow('Sam Staff')).includes('Email not verified') && text(puRow('Riya')).includes('Phone verified') && text(puRow('Agent')).includes('Email verified'), text(puRow('Sam Staff')));
await unmount();

const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |useLayoutEffect|React Router Future Flag|Missing `Description`|DialogContent|^linkPhoneNumber error:/.test(e));
check('no unexpected errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(s, '-', n, d ? `\n      ${d}` : '');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
