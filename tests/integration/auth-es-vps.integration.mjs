/**
 * Page test: the signed-out pages in Spanish (namespace "pages": login.*, invite.*), with the REAL AuthContext over the
 * fake Firebase (firebase-auth-fake.js) and the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL). Fails when
 * English interface text is left on the page (spanish-check.mjs).
 *   /login and /signup: the sign-in and sign-up forms, the "Email me a code" form
 *   /join/<unknown token>: the "invitation not found" page
 *   /join/<real token> (made by createSubAccountInvite on the server): the invitation, signed out
 * Run: node tests/integration/auth-es-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

// A mailer, so the server offers "Email me a code" (auth config) and the code form is shown too.
const adminMailer = { async send() { return { id: 'm1' }; } };
const { createFakeAuthAdmin } = await import(new URL('../../server/src/auth/firebaseAdmin.js', import.meta.url).href);
const t = await startVpsPage({ path: '/login', realAuth: true, quietErrors: ['not wrapped in act', 'Warning:'], config: { adminMailer, authAdmin: createFakeAuthAdmin() } });
const { h, act, check, text, click, waitFor, mount, unmount, finish, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { signOut } = await t.server.ssrLoadModule('/tests/integration/firebase-auth-fake.js');
const { AuthProvider } = await t.server.ssrLoadModule('/src/lib/AuthContext.jsx');
const { default: Login } = await t.server.ssrLoadModule('/src/pages/Login.jsx');
const { default: AcceptInvitation } = await t.server.ssrLoadModule('/src/pages/AcceptInvitation.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');

const DATA = ['Inasuitcase', 'Test Account', 'Agency', 'Google'];
const noEnglish = (name, extraAllow = []) => {
  const left = englishLeft(document.body, { allow: [...DATA, ...extraAllow] });
  check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 8)));
};
const has = (name, words) => check(`${name}: shows ${words.join(', ')}`, words.every((x) => text().includes(x)), text().slice(0, 600));
const show = async (entry) => {
  await unmount();
  await act(async () => { await signOut(); });
  await mount(h(AuthProvider, null, h(MemoryRouter, { initialEntries: [entry] }, h(Routes, null,
    h(Route, { path: '/login', element: h(Login) }),
    h(Route, { path: '/signup', element: h(Login) }),
    h(Route, { path: '/join/:token', element: h(AcceptInvitation) })))));
};
const button = (re) => [...document.querySelectorAll('button')].find((b) => re.test(b.textContent.replace(/\s+/g, ' ').trim()));

await act(async () => { await i18n.setLanguage('es'); });

/* ---- /login ---- */
await show('/login');
await waitFor(() => text().includes('Inicia sesión en tu cuenta') && Boolean(button(/^Envíame un código$/)), { tries: 90 });
has('Login', ['Inicia sesión en tu cuenta', 'Correo electrónico', 'Contraseña']);
noEnglish('Login');
await click(button(/^Envíame un código$/));
await waitFor(() => Boolean(document.getElementById('code-email')));
noEnglish('Login, email me a code');

/* ---- /signup ---- */
await show('/signup');
await waitFor(() => text().includes('Crea tu cuenta'), { tries: 90 });
noEnglish('Sign up');

/* ---- invitation: unknown token ---- */
await show('/join/no-such-token');
await waitFor(() => text().includes('Invitación no encontrada'), { tries: 90 });
noEnglish('Invitation not found');

/* ---- invitation: a real one, signed out ---- */
const made = await t.api('POST', '/v1/callables/createSubAccountInvite', { accountId: ACCOUNT, role: 'staff' });
const token = made?.token || made?.data?.token || made?.result?.token;
check('the server made an invitation for the test', Boolean(token), JSON.stringify(made));
await show(`/join/${token}`);
await waitFor(() => text().includes('Test Account'), { tries: 90 });
has('Invitation', ['Test Account']);
noEnglish('Invitation');

await finish();
