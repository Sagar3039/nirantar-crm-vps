/**
 * Integration test: the interface language, mounted in jsdom with the real i18n runtime, the language menu and
 * LanguageHost, plus a stand-in sidebar that labels its items the way SubAccountLayout does (t("nav:main.<path>")).
 * Run: node tests/integration/language.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html lang="en"><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/contacts', pretendToBeVisual: true });
const w = dom.window;
Object.defineProperty(w.navigator, 'languages', { value: ['en-US', 'en'], configurable: true });
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
Object.defineProperty(globalThis, 'localStorage', { get: () => w.localStorage, configurable: true });
Object.defineProperty(globalThis, 'navigator', { get: () => w.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
w.ResizeObserver = w.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
globalThis.ResizeObserver = w.ResizeObserver;
w.HTMLElement.prototype.scrollIntoView = w.HTMLElement.prototype.scrollIntoView || function scrollIntoView() {};
w.HTMLElement.prototype.hasPointerCapture = w.HTMLElement.prototype.hasPointerCapture || (() => false);
w.HTMLElement.prototype.releasePointerCapture = w.HTMLElement.prototype.releasePointerCapture || (() => {});
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
const warnings = [];
console.warn = (...a) => { warnings.push(String(a[0]).slice(0, 200)); };

const MOCK = fileURLToPath(new URL('./firebase-mock.js', import.meta.url));
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: MOCK })),
    ...(await import('./vps-test-aliases.mjs')).vpsAliases(),
  ] },
  plugins: [{ name: 'auth-mock', enforce: 'pre', resolveId: (id) => (/lib\/AuthContext(\.jsx)?$/.test(id) ? '\0auth-mock' : null), load: (id) => (id === '\0auth-mock' ? 'export const useAuth = () => ({ user: globalThis.__user });' : null) }],
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const i18n = await server.ssrLoadModule('/src/i18n/index.js');
const { default: LanguageMenu } = await server.ssrLoadModule('/src/components/i18n/LanguageMenu.jsx');
const { default: LanguageHost } = await server.ssrLoadModule('/src/components/i18n/LanguageHost.jsx');
const { useTranslation } = await server.ssrLoadModule('react-i18next');
const mock = await server.ssrLoadModule(MOCK);
const { MemoryRouter, useNavigate } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); }); };
let go = null;
const Nav = () => { go = useNavigate(); return null; };
// What SubAccountLayout does: labels from the nav namespace, the English one as the fallback.
const Side = () => {
  const { t } = useTranslation('nav', { i18n: i18n.default }); // the app's instance (this file's copy of react-i18next is not the one src/ uses)
  return h('aside', { id: 'side' },
    h('a', { id: 'contacts' }, t('main.contacts', { defaultValue: 'Contacts' })),
    h('a', { id: 'settings' }, t('settings.my-staff', { defaultValue: 'My Staff' })),
    h('span', { id: 'hint' }, t('lock_hint_plan', { label: t('main.payments') })));
};
const root = createRoot(document.getElementById('root'));
const draw = async (at = '/account/acc1/contacts') => { await act(async () => { root.render(h(MemoryRouter, { initialEntries: [at] }, h(LanguageHost, { r: Math.random() }), h('header', null, h(LanguageMenu)), h(Side), h(Nav, { r: Math.random() }))); }); await settle(); };
const html = document.documentElement;
const trigger = () => document.querySelector('[data-language-menu]');
const items = () => [...document.querySelectorAll('[role="menuitemradio"]')];
const text = (id) => document.getElementById(id)?.textContent;
const open = async () => { await act(async () => { trigger().focus(); trigger().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }); await settle(); };
const pick = async (label) => {
  await open();
  const el = items().find((x) => x.textContent.trim() === label);
  if (!el) throw new Error(`no choice "${label}": ${items().map((x) => x.textContent).join(', ')}`);
  await act(async () => { el.focus(); el.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await settle(8);
};
const stored = () => w.localStorage.getItem('nirantar:language');
const profile = () => mock.store.get('Users/u1');
async function visit(p) { await act(async () => { go(p); }); await settle(); }

mock.store.set('Users/u1', { email: 'a@x.com' });
globalThis.__user = { uid: 'u1', preferred_language: null };
await draw();
check('starts in English (browser is en-US, nothing saved)', text('contacts') === 'Contacts' && html.getAttribute('lang') === 'en', `${text('contacts')} ${html.getAttribute('lang')}`);
check('the menu button names the language and what it does', trigger().getAttribute('aria-label') === 'Language: English. Change language' && trigger().getAttribute('aria-haspopup') === 'menu', trigger()?.outerHTML.slice(0, 200));

await open();
const labels = items().map((x) => x.textContent.trim());
check('each language is offered in its own name', JSON.stringify(labels) === JSON.stringify(['English', 'Español']), JSON.stringify(labels));
check('each choice is marked with its language (screen readers read it right)', items().map((x) => x.getAttribute('lang')).join() === 'en,es');
check('the current one is checked', items().map((x) => x.getAttribute('aria-checked')).join() === 'true,false');
await act(async () => { document.querySelector('[role="menu"]').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await settle();

await pick('Español');
check('Spanish: the menu switches at once', text('contacts') === 'Contactos' && text('settings') === 'Mi equipo', `${text('contacts')} / ${text('settings')}`);
check('Spanish: messages with a value in them', text('hint') === 'Pagos no está incluido en tu plan: ábrelo para ver cómo mejorar tu plan', text('hint'));
check('<html lang="es" dir="ltr">', html.getAttribute('lang') === 'es' && html.getAttribute('dir') === 'ltr', `${html.getAttribute('lang')} ${html.getAttribute('dir')}`);
check('kept on this device', stored() === 'es', stored());
check('saved on the profile', profile()?.preferred_language === 'es', JSON.stringify(profile()));
check('the button speaks Spanish too', trigger().getAttribute('aria-label') === 'Idioma: Español. Cambiar idioma', trigger().getAttribute('aria-label'));

for (const p of ['/book/acc1/intro', '/login', '/', '/portal/acc1', '/s/acc1/site']) {
  await visit(p);
  check(`${p} keeps its own language`, html.getAttribute('lang') === 'en' && !html.hasAttribute('dir'), `${html.getAttribute('lang')} ${html.getAttribute('dir')}`);
}
await visit('/settings');
check('back in the app, as picked', html.getAttribute('lang') === 'es', html.getAttribute('lang'));

await pick('English');
check('back to English everywhere', text('contacts') === 'Contacts' && stored() === 'en' && profile().preferred_language === 'en' && html.getAttribute('lang') === 'en', `${text('contacts')} ${stored()} ${JSON.stringify(profile())}`);

// Another tab of the same browser.
await act(async () => { w.localStorage.setItem('nirantar:language', 'es'); w.dispatchEvent(new w.StorageEvent('storage', { key: 'nirantar:language', newValue: 'es' })); });
await settle(8);
check('a switch in another tab shows here', text('contacts') === 'Contactos', text('contacts'));

// The person picked a language in this visit: what their profile says doesn't undo it.
await pick('English');
globalThis.__user = { uid: 'u1', preferred_language: 'es' };
await draw();
check('a pick made here wins over the saved one', text('contacts') === 'Contacts', text('contacts'));

// Someone else signs in on this device.
globalThis.__user = null; await draw();
globalThis.__user = { uid: 'u2', preferred_language: null }; await draw();
check('someone without a saved language keeps what this device has', text('contacts') === 'Contacts', text('contacts'));
globalThis.__user = { uid: 'u2', preferred_language: 'es' }; await draw(); await settle(8);
check('their saved language is used when the profile arrives (their other device chose it)', text('contacts') === 'Contactos', text('contacts'));
globalThis.__user = { uid: 'u2', preferred_language: 'en' }; await draw();
check('once per sign-in only', text('contacts') === 'Contactos', text('contacts'));

// Values the product doesn't ship (yet) are ignored, never trusted.
globalThis.__user = null; await draw();
globalThis.__user = { uid: 'u3', preferred_language: 'klingon' }; await draw();
check('an unknown saved language is ignored', text('contacts') === 'Contactos', text('contacts'));
check('setLanguage refuses an unknown code', (await i18n.setLanguage('xx')) === false && stored() === 'es', stored());
w.localStorage.setItem('nirantar:language', 'zz');
check('a junk value on this device is not used', i18n.savedLanguage() === null);
w.localStorage.setItem('nirantar:language', 'es');

// Saving to the profile fails: the language still changes on this device.
globalThis.__user = null; await draw();
globalThis.__user = { uid: 'u1', preferred_language: null }; await draw();
mock.control.denyUpdates = true;
await pick('English');
check('works even when the profile cannot be saved', text('contacts') === 'Contacts' && stored() === 'en', `${text('contacts')} ${stored()}`);
mock.control.denyUpdates = false;

// A key nobody translated: English, never the raw key.
await pick('Español');
await act(async () => { i18n.default.addResource('en', 'nav', 'only_english', 'Only in English'); });
check('a key missing in Spanish falls back to English', i18n.t('nav:only_english') === 'Only in English', i18n.t('nav:only_english'));

check('no React errors', errors.length === 0, errors.join(' | '));
check('no i18n warnings (missing keys, unknown instance)', !warnings.some((x) => /i18n|react-i18next/i.test(x)), warnings.filter((x) => /i18n/i.test(x)).join(' | '));

await act(async () => root.unmount());
await server.close();
for (const [s, name, detail] of results) console.log(`${s}  ${name}${detail ? `\n      ${detail}` : ''}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
