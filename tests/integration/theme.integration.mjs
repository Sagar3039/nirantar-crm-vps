/**
 * Integration test: the four themes (dark, light, dark nav + light content, light nav + dark content), mounted in jsdom
 * with the real theme store, host and menu, plus a stand-in sidebar that takes the nav's look like the layouts do.
 * Run: node tests/integration/theme.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><head><meta name="theme-color" content="#08090a"></head><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/contacts', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
Object.defineProperty(globalThis, 'localStorage', { get: () => w.localStorage, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
// Radix menus measure and observe; jsdom has neither.
w.ResizeObserver = w.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
globalThis.ResizeObserver = w.ResizeObserver;
w.HTMLElement.prototype.scrollIntoView = w.HTMLElement.prototype.scrollIntoView || function scrollIntoView() {};
w.HTMLElement.prototype.hasPointerCapture = w.HTMLElement.prototype.hasPointerCapture || (() => false);
w.HTMLElement.prototype.releasePointerCapture = w.HTMLElement.prototype.releasePointerCapture || (() => {});
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
console.warn = () => {};

const MOCK = fileURLToPath(new URL('./firebase-mock.js', import.meta.url));
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: MOCK })),
    { find: /^@\/lib\/tenancyApi$/, replacement: fileURLToPath(new URL('./tenancy-vps-mock.js', import.meta.url)) },
    { find: /^@\/lib\/tenancyWrites$/, replacement: fileURLToPath(new URL('./tenancy-vps-mock.js', import.meta.url)) },
  ] },
  // The signed-in person: whatever this test put in globalThis.__user.
  plugins: [{ name: 'auth-mock', enforce: 'pre', resolveId: (id) => (/lib\/AuthContext(\.jsx)?$/.test(id) ? '\0auth-mock' : null), load: (id) => (id === '\0auth-mock' ? 'export const useAuth = () => ({ user: globalThis.__user });' : null) }],
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: ThemeToggle } = await server.ssrLoadModule('/src/components/theme/ThemeToggle.jsx');
const { default: ThemeHost } = await server.ssrLoadModule('/src/components/theme/ThemeHost.jsx');
const theme = await server.ssrLoadModule('/src/lib/theme.js');
const mock = await server.ssrLoadModule(MOCK);
const { MemoryRouter, useNavigate } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 4) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 25)); }); };
let go = null;
let shown = null;
const Nav = () => { go = useNavigate(); shown = theme.useAppliedTheme(); return null; };
// What the three layouts do: the top bar (with the menu in it) and the sidebar take the nav's look.
const Bar = () => { const navTheme = theme.useNavTheme(); return h('div', null, h('header', { 'data-theme': navTheme, id: 'bar' }, h(ThemeToggle)), h('aside', { 'data-theme': navTheme, id: 'side' }), h('main', { id: 'main' })); };
const root = createRoot(document.getElementById('root'));
const draw = async () => { await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/account/acc1/contacts'] }, h(ThemeHost, { r: Math.random() }), h(Bar), h(Nav, { r: Math.random() }))); }); await settle(); };
const html = document.documentElement;
const content = () => html.getAttribute('data-theme') || 'dark';
const nav = () => document.getElementById('side').getAttribute('data-theme');
const look = () => `${nav()}/${content()}`;
const trigger = () => document.querySelector('[data-theme-menu]');
const items = () => [...document.querySelectorAll('[role="menuitemradio"]')];
const open = async () => { await act(async () => { trigger().focus(); trigger().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }); await settle(); };
const pick = async (label) => {
  await open();
  const el = items().find((x) => x.textContent.trim() === label);
  if (!el) throw new Error(`no choice "${label}": ${items().map((x) => x.textContent).join(', ')}`);
  await act(async () => { el.focus(); el.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await settle();
};
const stored = () => w.localStorage.getItem('nirantar:theme');
const profile = () => mock.store.get('Users/u1');
const bar = () => document.querySelector('meta[name="theme-color"]').content;

mock.store.set('Users/u1', { email: 'a@x.com' });
globalThis.__user = { uid: 'u1', ui_theme: null };
await draw();
check('starts dark everywhere', look() === 'dark/dark' && shown === 'dark', `${look()} ${shown}`);
check('the menu button says what is on and what it does', trigger().getAttribute('aria-label') === 'Theme: Dark. Change theme' && trigger().getAttribute('aria-haspopup') === 'menu', trigger().outerHTML.slice(0, 200));

await open();
const labels = items().map((x) => x.textContent.trim());
check('the menu offers the four themes', JSON.stringify(labels) === JSON.stringify(['Dark', 'Light', 'Dark navigation, light content', 'Light navigation, dark content']), JSON.stringify(labels));
check('each choice has a preview of its look', items().map((x) => x.querySelector('[data-preview]')?.getAttribute('data-preview')).join() === 'dark,light,dark-nav,light-nav');
check('the current one is checked', items().map((x) => x.getAttribute('aria-checked')).join() === 'true,false,false,false');
const menu = document.querySelector('[role="menu"]');
check('the menu floats at body level (follows the content)', menu && !document.getElementById('bar').contains(menu) && !menu.closest('[data-theme]'), menu ? 'inside a region' : 'no menu');
await act(async () => { menu.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await settle();
check('Escape closes it', items().length === 0);

await pick('Light');
check('Light: light everywhere', look() === 'light/light' && shown === 'light', `${look()} ${shown}`);
check('kept on this device', stored() === 'light', stored());
check('saved on the profile', profile().ui_theme === 'light', JSON.stringify(profile()));
check('browser bar color follows', bar() === '#f6f7f9', bar());
check('the switch marker is gone again', !html.hasAttribute('data-theme-switching'));

await pick('Dark navigation, light content');
check('Dark nav + light content: sidebar and top bar dark, page light', look() === 'dark/light' && document.getElementById('bar').getAttribute('data-theme') === 'dark' && shown === 'light', `${look()} ${shown}`);
check('the page content takes the look of <html>', !document.getElementById('main').hasAttribute('data-theme'));
check('stored and saved as dark-nav', stored() === 'dark-nav' && profile().ui_theme === 'dark-nav', `${stored()} ${JSON.stringify(profile())}`);
check('the browser bar follows the top bar', bar() === '#08090a', bar());
check('the button names it', trigger().getAttribute('aria-label') === 'Theme: Dark navigation, light content. Change theme');

await pick('Light navigation, dark content');
check('Light nav + dark content: sidebar and top bar light, page dark', look() === 'light/dark' && shown === 'dark', `${look()} ${shown}`);
check('stored and saved as light-nav', stored() === 'light-nav' && profile().ui_theme === 'light-nav', `${stored()} ${JSON.stringify(profile())}`);
check('the browser bar follows the top bar', bar() === '#f6f7f9', bar());
await open();
check('the picked one is checked', items().map((x) => x.getAttribute('aria-checked')).join() === 'false,false,false,true');
await act(async () => { document.querySelector('[role="menu"]').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await settle();

await pick('Dark navigation, light content');
await visit('/platform/settings');
check('stays as picked across the app', look() === 'dark/light', look());
for (const p of ['/book/acc1/intro', '/login', '/', '/portal/acc1', '/s/acc1/site']) {
  await visit(p);
  check(`${p} keeps its own look`, content() === 'dark' && shown === null, `${content()} ${shown}`);
}
await visit('/dashboard');
check('back in the app, as picked', look() === 'dark/light', look());
await pick('Dark');
check('back to dark', look() === 'dark/dark' && stored() === 'dark' && profile().ui_theme === 'dark', `${look()} ${stored()} ${JSON.stringify(profile())}`);

// Another tab of the same browser.
w.localStorage.setItem('nirantar:theme', 'light-nav');
await act(async () => { w.dispatchEvent(new w.StorageEvent('storage', { key: 'nirantar:theme', newValue: 'light-nav' })); });
await settle();
check('a switch in another tab shows here', look() === 'light/dark', look());

// The person picked a theme in this visit: what is stored on the profile does not undo it.
await pick('Dark');
globalThis.__user = { uid: 'u1', ui_theme: 'light' };
await draw();
check('a pick made here wins over the saved one', look() === 'dark/dark', look());

// Someone else signs in on this device with a saved theme.
globalThis.__user = null; await draw();
globalThis.__user = { uid: 'u2', ui_theme: null }; await draw();
check('someone without a saved theme keeps what this device has', look() === 'dark/dark', look());
globalThis.__user = { uid: 'u2', ui_theme: 'dark-nav' }; await draw();
check('their saved theme is used when the profile arrives (split ones too)', look() === 'dark/light', look());
globalThis.__user = { uid: 'u2', ui_theme: 'light' }; await draw();
check('once per sign-in only', look() === 'dark/light', look());

// A value saved by something else is ignored.
globalThis.__user = null; await draw();
globalThis.__user = { uid: 'u3', ui_theme: 'blue' }; await draw();
check('an unknown saved theme is ignored', look() === 'dark/light', look());

// Saving to the profile fails: the theme still changes on this device.
mock.control.denyUpdates = true;
await pick('Light');
check('works even when the profile cannot be saved', look() === 'light/light' && stored() === 'light', `${look()} ${stored()}`);
mock.control.denyUpdates = false;
check('no React errors', errors.length === 0, errors.join(' | '));

async function visit(p) { await act(async () => { go(p); }); await settle(); }

await act(async () => root.unmount());
await server.close();
for (const [s, name, detail] of results) console.log(`${s}  ${name}${detail ? `\n      ${detail}` : ''}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
