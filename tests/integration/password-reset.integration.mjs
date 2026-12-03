/**
 * Integration test: resetting a password with a one-time code, mounted for real in jsdom against fake callables.
 *   sign-in page: "Forgot password?" by email code, by text (only the last 2 digits ever shown), the reset link, a wrong
 *     code, the new password checks, signed in afterwards / two-step verification sends you back to the password form,
 *     only the codes that can be sent are offered
 *   sign-up page: an email that already has an account offers "Reset password with a code" instead of a dead end
 *   texted sign-in code for a typed email: the number is never shown
 *   Settings ("self"): my own masked channels, the code, the new password, this browser signed in again
 *   invite page: "Forgot password?" next to the password when signing in
 * Run: node tests/integration/password-reset.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/login', pretendToBeVisual: true });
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
w.document.elementFromPoint = () => null; globalThis.document.elementFromPoint = () => null;
const logged = [];
const errors = [];
for (const m of ['log', 'info', 'warn', 'debug']) { const was = console[m]; console[m] = (...a) => { logged.push(a.map(String).join(' ')); if (m === 'log') was(...a); }; }
console.error = (...a) => { logged.push(a.map(String).join(' ')); errors.push(String(a[0]).slice(0, 200)); };
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const AUTH = here('./auth-signed-out-mock.jsx');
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
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
const { toasts } = await server.ssrLoadModule(SONNER);
const { authState } = await server.ssrLoadModule(AUTH);
const { default: Login } = await server.ssrLoadModule('/src/pages/Login.jsx');
const { default: AcceptInvitation } = await server.ssrLoadModule('/src/pages/AcceptInvitation.jsx');
const { default: ResetPasswordDialog } = await server.ssrLoadModule('/src/components/auth/ResetPasswordDialog.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : String(detail).slice(0, 500)]);
const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await wait(12); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const click = async (el, what = '') => {
  if (!el) { results.push(['FAIL', `missing control to click ${what}`, (new Error().stack || '').split('\n')[2] || '']); return; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); });
  await settle();
};
const btn = (label, rootEl = document.body) => [...rootEl.querySelectorAll('button')].find((b) => (label instanceof RegExp ? label.test(text(b)) : text(b) === label));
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
const radio = (title) => [...document.querySelectorAll('input[type="radio"]')].find((r) => text(r.closest('label')).startsWith(title));
const radios = () => [...document.querySelectorAll('input[type="radio"][name="reset-channel"]')].map((r) => text(r.closest('label')));
const fail = (message, code = 'invalid-argument', details) => { throw Object.assign(new Error(message), { code: `functions/${code}`, ...(details ? { details } : {}) }); };

// ---------------------------------------------------------------- the fake callables ----
const calls = [];
const last = (name, action) => calls.filter((c) => c.name === name && (!action || c.p.action === action)).at(-1)?.p;
const count = (name, action) => calls.filter((c) => c.name === name && (!action || c.p.action === action)).length;
let on = {};
const fake = (name, pick) => { mock.callables[name] = (p) => { calls.push({ name, p: JSON.parse(JSON.stringify(p)) }); const f = on[pick ? pick(p) : name]; return f ? f(p) : fail(`no fake for ${name} ${p?.action || ''}`, 'unknown'); }; };
fake('passwordReset', (p) => `reset:${p.action}`);
fake('requestPasswordReset');
fake('getSubAccountInvite');
mock.callables.getPlatformStatus = () => ({});

const TOKEN = 'T'.repeat(43);
const GOOD = '135790';
const NEW_PW = 'page-test-only-7Lp';
const happy = (sentTo) => ({
  'reset:start': () => ({ ok: true, sentTo, expiresInSeconds: 600, resendInSeconds: 30 }),
  'reset:verify': (p) => (p.code === GOOD ? { ok: true, resetToken: TOKEN } : fail('That code is not right or has expired. Check the newest message, or ask for a new code.')),
  'reset:complete': () => ({ ok: true, customToken: 'custom-1', reason: null }),
  requestPasswordReset: () => ({ ok: true, sent: true }),
});

let root;
const mount = async (el, path = '/login', route = '/login') => {
  calls.length = 0; toasts.list.length = 0; mock.customTokens.length = 0; authState.calls.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: route, element: el }), h(Route, { path: '*', element: el })))); });
  await settle(10);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const openForgot = async (email = '') => {
  if (email) await setValue(document.getElementById('email'), email);
  await click(btn('Forgot password?'), 'Forgot password?');
};

// ================================================================ sign-in: email code ====
on = happy('pat@corp.com');
await mount(h(Login));
await openForgot('pat@corp.com');
check('forgot password: the dialog opens with what was typed', text(dialog()).includes('Reset your password') && document.getElementById('reset-identifier')?.value === 'pat@corp.com', text(dialog()));
check('forgot password: email code, text code and the reset link are offered', JSON.stringify(radios()) === JSON.stringify(['Email me a code', 'Text me a code', 'Email me a reset link']), JSON.stringify(radios()));
await submit(dialogForm());
check('email code: asked for by address and channel only', JSON.stringify(last('passwordReset', 'start')) === JSON.stringify({ action: 'start', identifier: 'pat@corp.com', channel: 'email' }), JSON.stringify(last('passwordReset', 'start')));
check('email code: says where, without saying an account exists', text(dialog()).includes('If an account matches, we sent a 6-digit code to pat@corp.com') && text(dialog()).includes('expires in 10 minutes'), text(dialog()));
check('email code: resend waits', Boolean(btn(/^Resend in \d+s$/, dialog())) && btn(/^Resend in/, dialog()).disabled);
await setValue(document.getElementById('reset-code'), '111111');
await submit(dialogForm());
check('wrong code: the server says so, and the dialog stays on the code', text(dialog()).includes('That code is not right or has expired') && Boolean(document.getElementById('reset-code')));
await setValue(document.getElementById('reset-code'), GOOD);
await submit(dialogForm());
check('right code: on to the new password', text(dialog()).includes('Choose a new password') && Boolean(document.getElementById('reset-new-password')), text(dialog()));
await setValue(document.getElementById('reset-new-password'), 'short');
await setValue(document.getElementById('reset-confirm-password'), 'short');
await submit(dialogForm());
check('new password: at least 8 characters, checked before asking the server', text(dialog()).includes('Use at least 8 characters') && count('passwordReset', 'complete') === 0);
await setValue(document.getElementById('reset-new-password'), NEW_PW);
await setValue(document.getElementById('reset-confirm-password'), `${NEW_PW}x`);
await submit(dialogForm());
check('new password: the two must match', text(dialog()).includes('do not match') && count('passwordReset', 'complete') === 0);
await setValue(document.getElementById('reset-confirm-password'), NEW_PW);
await submit(dialogForm());
check('complete: the token and the new password, nothing else', JSON.stringify(last('passwordReset', 'complete')) === JSON.stringify({ action: 'complete', resetToken: TOKEN, newPassword: NEW_PW }));
check('complete: this browser is signed in with the token the server gave', JSON.stringify(mock.customTokens) === JSON.stringify(['custom-1']));
check('complete: says so', text(dialog()).includes("Your password was changed and you're signed in. Every other device was signed out."), text(dialog()));
check('the new password never reached the console or a toast', !logged.some((l) => l.includes(NEW_PW)) && !toasts.list.some((t) => t.message.includes(NEW_PW)));
await unmount();

// ================================================================ sign-in: text ====
on = happy('•••• ••10');
await mount(h(Login));
await openForgot();
await setValue(document.getElementById('reset-identifier'), '+91 98765 43210');
await click(radio('Text me a code'));
await submit(dialogForm());
check('text: asked for with the typed number', last('passwordReset', 'start')?.channel === 'sms' && last('passwordReset', 'start')?.identifier === '+91 98765 43210');
check('text: only the last 2 digits are shown', text(dialog()).includes('the phone number ending in 10') && !text(dialog()).includes('3210'), text(dialog()));
await unmount();

on = happy(null);
await mount(h(Login));
await openForgot('pat@corp.com');
await click(radio('Text me a code'));
await submit(dialogForm());
check('text for a typed email: nothing about the number at all', text(dialog()).includes('If an account matches, we sent a 6-digit code to the verified phone number on that account'), text(dialog()));
await unmount();

// ================================================================ sign-in: the reset link ====
on = happy(null);
await mount(h(Login));
await openForgot();
await setValue(document.getElementById('reset-identifier'), '9876543210');
await click(radio('Email me a reset link'));
await submit(dialogForm());
check('link: needs an email address', text(dialog()).includes('Enter your email address to get a reset link.') && count('requestPasswordReset') === 0);
await setValue(document.getElementById('reset-identifier'), 'Pat@Corp.com');
await submit(dialogForm());
check('link: the existing reset email, for the typed address', last('requestPasswordReset')?.email === 'pat@corp.com' && !dialog() && toasts.list.some((t) => t.type === 'success' && t.message.includes('If there is an account for pat@corp.com, we sent it a reset link')), JSON.stringify(toasts.list));
await unmount();

// ================================================================ only what can be sent ====
authState.config = { smsEnabled: false, emailCodeEnabled: false, needsBootstrap: false };
await mount(h(Login));
await openForgot('pat@corp.com');
check('codes that cannot be sent (AWS test mode, no SMS) are not offered; the link always is', JSON.stringify(radios()) === JSON.stringify(['Email me a reset link']), JSON.stringify(radios()));
await unmount();
authState.config = { smsEnabled: true, emailCodeEnabled: true, needsBootstrap: false };

// ================================================================ two-step verification ====
on = { ...happy('pat@corp.com'), 'reset:complete': () => ({ ok: true, customToken: null, reason: 'two_factor_required' }) };
await mount(h(Login));
await openForgot('pat@corp.com');
await submit(dialogForm());
await setValue(document.getElementById('reset-code'), GOOD);
await submit(dialogForm());
await setValue(document.getElementById('reset-new-password'), NEW_PW);
await setValue(document.getElementById('reset-confirm-password'), NEW_PW);
await submit(dialogForm());
check('two-step verification: changed, but not signed in; the authenticator app is still needed', mock.customTokens.length === 0 && text(dialog()).includes('Sign in with your new password and the code from your authenticator app'), text(dialog()));
await click(btn('Back to Sign In'));
check('two-step verification: back on the password form with the email filled in', !dialog() && document.getElementById('email')?.value === 'pat@corp.com' && Boolean(document.getElementById('password')));
await unmount();

// ================================================================ expired reset ====
on = { ...happy('pat@corp.com'), 'reset:complete': () => fail('This reset has expired or was already used. Start again to get a new code.', 'failed-precondition', { reason: 'reset_expired' }) };
await mount(h(Login));
await openForgot('pat@corp.com');
await submit(dialogForm());
await setValue(document.getElementById('reset-code'), GOOD);
await submit(dialogForm());
await setValue(document.getElementById('reset-new-password'), NEW_PW);
await setValue(document.getElementById('reset-confirm-password'), NEW_PW);
await submit(dialogForm());
check('expired reset: back to the start, saying why', text(dialog()).includes('This reset has expired') && Boolean(document.getElementById('reset-identifier')), text(dialog()));
await unmount();

// ================================================================ sign-up: not a dead end ====
authState.answers.signupWithEmail = () => { throw Object.assign(new Error('Firebase: Error (auth/email-already-in-use).'), { code: 'auth/email-already-in-use' }); };
on = happy('pat@corp.com');
await mount(h(Login, { defaultMode: 'signup' }), '/signup', '/signup');
await setValue(document.getElementById('su-first'), 'Pat');
await setValue(document.getElementById('su-email'), 'pat@corp.com');
await setValue(document.getElementById('su-pass'), NEW_PW);
await setValue(document.getElementById('su-pass2'), NEW_PW);
await submit(document.getElementById('su-email').closest('form'));
check('sign-up: an email with an account says so and offers a reset', text().includes('An account with this email already exists') && Boolean(btn('Reset password with a code →')), text().slice(0, 600));
await click(btn('Reset password with a code →'));
check('sign-up: the offer opens the reset with that email', text(dialog()).includes('Reset your password') && document.getElementById('reset-identifier')?.value === 'pat@corp.com');
await unmount();
delete authState.answers.signupWithEmail;

// ================================================================ texted sign-in code for a typed email ====
authState.answers.sendOtp = () => ({ success: true, status: 'pending', phoneNumber: null, phoneHint: null, message: 'If this email address has an account with a phone number, we texted that number a 6-digit code.' });
await mount(h(Login));
await click(btn('Text me a code'));
await setValue(document.getElementById('email'), 'pat@corp.com');
await submit(document.getElementById('email').closest('form'));
check('text sign-in by email: the page never shows a number', text().includes('If this email address has an account with a phone number, we texted that number a 6-digit code.') && !/•{2,}|\d{4}/.test(text(document.querySelector('form'))), text().slice(0, 500));
await unmount();
delete authState.answers.sendOtp;

// ================================================================ Settings (signed in) ====
const SelfHost = () => {
  const [open, setOpen] = React.useState(true);
  return h(ResetPasswordDialog, { mode: 'self', open, onOpenChange: setOpen });
};
on = { ...happy('•••• ••10'), 'reset:options': () => ({ ok: true, email: 'p**@corp.com', sms: '•••• ••10' }) };
await mount(h(SelfHost), '/settings', '/settings');
check('self: my own channels, masked', JSON.stringify(radios()) === JSON.stringify(['Email a code to p**@corp.com', 'Text a code to •••• ••10']) && !document.getElementById('reset-identifier'), JSON.stringify(radios()));
await click(radio('Text a code to'));
await submit(dialogForm());
check('self: asks for my own code, never by address', JSON.stringify(last('passwordReset', 'start')) === JSON.stringify({ action: 'start', self: true, channel: 'sms' }), JSON.stringify(last('passwordReset', 'start')));
check('self: where it went', text(dialog()).includes('We sent a 6-digit code to the phone number ending in 10'), text(dialog()));
await setValue(document.getElementById('reset-code'), GOOD);
await submit(dialogForm());
check('self: verify is for my own login too', JSON.stringify(last('passwordReset', 'verify')) === JSON.stringify({ action: 'verify', self: true, channel: 'sms', code: GOOD }));
await setValue(document.getElementById('reset-new-password'), NEW_PW);
await setValue(document.getElementById('reset-confirm-password'), NEW_PW);
await submit(dialogForm());
check('self: changed, this browser signed in again, other devices told', JSON.stringify(mock.customTokens) === JSON.stringify(['custom-1']) && !dialog() && toasts.list.some((t) => t.type === 'success' && t.message.includes('Every other device was signed out')), JSON.stringify(toasts.list));
await unmount();

on = { ...happy(null), 'reset:options': () => ({ ok: true, email: null, sms: null }) };
await mount(h(SelfHost), '/settings', '/settings');
check('self: nowhere to send a code, says so', text(dialog()).includes('There is no verified email address or phone number on your account') && btn('Send Code', dialog())?.disabled === true, text(dialog()));
await unmount();

// ================================================================ invite page ====
on = { ...happy('pat@corp.com'), getSubAccountInvite: () => ({ valid: true, sub_account_name: 'Emu Clinic', role: 'staff', email_restricted: false }) };
await mount(h(AcceptInvitation), '/join/tok1', '/join/:token');
await click(btn('Already have an account? Sign In'));
const inviteEmail = document.querySelector('input[type="email"]');
await setValue(inviteEmail, 'pat@corp.com');
await click(btn('Forgot password?'));
check('invite page: "Forgot password?" opens the same reset, with the typed email', text(dialog()).includes('Reset your password') && document.getElementById('reset-identifier')?.value === 'pat@corp.com', text().slice(0, 400));
check('invite page: the invite is remembered for after the reset', sessionStorage.getItem('nirantar_pending_invite') === 'tok1');
await unmount();

const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |useLayoutEffect|React Router Future Flag|Missing `Description`|DialogContent/.test(e));
check('no unexpected errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(s, '-', n, d ? `\n      ${d}` : '');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
