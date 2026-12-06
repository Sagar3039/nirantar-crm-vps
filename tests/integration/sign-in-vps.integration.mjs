/**
 * Page test: signing in on /login with the REAL AuthContext, against a fake Firebase (firebase-auth-fake.js: logins
 * with passwords, custom tokens) and the REAL sign-in API (server/src/admin/signIn.js: sendOtp / verifyOtp on
 * PostgreSQL, with the fake Firebase admin and a mailer that keeps the emails). What a person sees:
 *   a wrong password: "Invalid email or password ...", still on the sign-in page
 *   the right password: signed in, the profile comes from the API, on to the dashboard
 *   "Email me a code": the code is emailed, typed in, signed in (custom token from the server), on to the dashboard
 *   5 wrong codes lock the code sign-in: the 6th try and even a new, right code are refused ("Too many wrong codes")
 * Run: node tests/integration/sign-in-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const mails = [];
const adminMailer = { async send(m) { mails.push(m); return { id: `m${mails.length}` }; } };
const { createFakeAuthAdmin } = await import(new URL('../../server/src/auth/firebaseAdmin.js', import.meta.url).href);
const authAdmin = createFakeAuthAdmin();
const t = await startVpsPage({ path: '/login', realAuth: true, quietErrors: ['not wrapped in act', 'Password login error', 'Email Sign-In Error'], config: { adminMailer, authAdmin } });
const { w, h, act, check, settle, text, click, typeInto, waitFor, mount, unmount, finish, UID } = t;

w.document.elementFromPoint = () => null; // input-otp asks where its badge would go
const OWNER = 'owner@example.com';
const MATE = 'mate@example.com';
await authAdmin.createUser({ uid: UID, email: OWNER, emailVerified: true });
await authAdmin.createUser({ uid: 'teammate', email: MATE, emailVerified: true });
const { fakeAuth, signOut } = await t.server.ssrLoadModule('/tests/integration/firebase-auth-fake.js');
fakeAuth.logins.set(OWNER, { uid: UID, password: 'correct horse 42' });
fakeAuth.logins.set(MATE, { uid: 'teammate', password: 'mate pass 42' });

const { AuthProvider } = await t.server.ssrLoadModule('/src/lib/AuthContext.jsx');
const { default: Login } = await t.server.ssrLoadModule('/src/pages/Login.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const page = () => h(AuthProvider, null, h(MemoryRouter, { initialEntries: ['/login'] }, h(Routes, null,
  h(Route, { path: '/login', element: h(Login) }),
  h(Route, { path: '/dashboard', element: h('main', null, 'DASHBOARD HOME') }),
  h(Route, { path: '/platform', element: h('main', null, 'PLATFORM HOME') }))));
const btnText = (re) => [...document.querySelectorAll('button')].find((b) => re.test(b.textContent.replace(/\s+/g, ' ').trim()));
const submit = async (re) => {
  const b = [...document.querySelectorAll('form button[type="submit"]')].find((x) => re.test(x.textContent.replace(/\s+/g, ' ').trim()));
  if (!b) { check(`button ${re} not found`, false, text().slice(0, 400)); return; }
  await act(async () => { b.closest('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); });
  await settle(10);
};
const fresh = async () => { await unmount(); await act(async () => { await signOut(); }); await mount(page()); await waitFor(() => Boolean(btnText(/^Sign In with Password$/) && btnText(/^Email me a code$/)), { tries: 90 }); };
const codeOf = (to) => { const m = [...mails].reverse().find((x) => x.to === to); return m ? /\b(\d{6})\b/.exec(m.text || m.html || '')?.[1] : null; };
const typeCode = async (code) => {
  const input = document.querySelector('#otp-input, input[data-input-otp], input[autocomplete="one-time-code"]') || [...document.querySelectorAll('input')].find((i) => i.maxLength === 6);
  if (!input) { check('code field not found', false, text().slice(0, 400)); return; }
  await typeInto(input, code);
};
const askCode = async (email) => {
  await click(btnText(/^Email me a code$/));
  await typeInto(document.getElementById('code-email'), email);
  await submit(/^(Send code|Email me a code|Send Code|Email Code)/i);
  await waitFor(() => text().includes('Enter 6-digit verification code'));
};

/* ---- password ---- */
await mount(page());
await waitFor(() => Boolean(btnText(/^Sign In with Password$/) && btnText(/^Email me a code$/)), { tries: 90 });
check('sign-in page: password and "Email me a code" are offered (the server can email codes)', Boolean(btnText(/^Sign In with Password$/)) && Boolean(btnText(/^Email me a code$/)), text().slice(0, 400));
await typeInto(document.getElementById('email'), OWNER);
await typeInto(document.getElementById('password'), 'wrong password');
await submit(/^Sign In with Password$/);
await waitFor(() => /Invalid email or password/.test(text()));
check('wrong password: "Invalid email or password", still on the sign-in page', /Invalid email or password/.test(text()) && !text().includes('DASHBOARD HOME'), text().slice(0, 500));
await typeInto(document.getElementById('password'), 'correct horse 42');
await submit(/^Sign In with Password$/);
await waitFor(() => text().includes('DASHBOARD HOME'), { tries: 90 });
check('right password: signed in and on to the dashboard', text().includes('DASHBOARD HOME'), text().slice(0, 500));
check('right password: the API saw the signed-in person (profile read with their token)', t.requests.some((r) => r.path === '/v1/me' || r.path.startsWith('/v1/me') || r.path.includes('ensureUserProfile')), JSON.stringify(t.requests.slice(-6).map((r) => r.path)));

/* ---- emailed code ---- */
await fresh();
await askCode(OWNER);
const code = codeOf(OWNER);
check('email code: the server emails a 6-digit code to the person', Boolean(code) && mails.at(-1)?.subject === 'Your sign-in code', JSON.stringify(mails.map((m) => [m.to, m.subject])));
await typeCode(code);
await submit(/^Verify & Continue$/);
await waitFor(() => text().includes('DASHBOARD HOME'), { tries: 90 });
check('email code: signed in with the server\'s custom token, on to the dashboard', text().includes('DASHBOARD HOME') && fakeAuth.calls.some((c) => c.name === 'signInWithCustomToken' && c.token === `custom-token-${UID}`), text().slice(0, 400));

/* ---- 5 wrong codes lock it ---- */
await fresh();
await askCode(MATE);
const mateCode = codeOf(MATE);
const wrong = mateCode === '000000' ? '111111' : '000000';
for (let i = 0; i < 5; i++) { await typeCode(wrong); await submit(/^Verify & Continue$/); }
check('wrong codes: "That code is not right"', /That code is not right or has expired/.test(text()), text().slice(0, 500));
await typeCode(mateCode);
await submit(/^Verify & Continue$/);
check('after 5 wrong codes the right code is refused: "Too many wrong codes"', /Too many wrong codes/.test(text()) && !text().includes('DASHBOARD HOME'), text().slice(0, 500));
await act(async () => { btnText(/^Edit$/)?.click(); });
await settle(5);
await submit(/^(Send code|Email me a code|Send Code|Email Code)/i);
await waitFor(() => text().includes('Enter 6-digit verification code'));
const fresher = codeOf(MATE);
await typeCode(fresher);
await submit(/^Verify & Continue$/);
check('the lock holds for a new code too (asking again does not reset it)', /Too many wrong codes/.test(text()) && !text().includes('DASHBOARD HOME'), text().slice(0, 500));
check('nobody was signed in by the locked attempts', !fakeAuth.calls.some((c) => c.name === 'signInWithCustomToken' && c.token === 'custom-token-teammate'));
await finish();
