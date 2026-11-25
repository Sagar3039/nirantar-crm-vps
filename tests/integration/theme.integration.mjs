/**
 * Integration test: light / dark mode, mounted in jsdom with the real theme store, host and toggle.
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
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
console.warn = () => {};

const MOCK = fileURLToPath(new URL('./firebase-mock.js', import.meta.url));
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: ['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: MOCK })) },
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
const root = createRoot(document.getElementById('root'));
const draw = async () => { await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/account/acc1/contacts'] }, h(ThemeHost, { r: Math.random() }), h(ThemeToggle), h(Nav, { r: Math.random() }))); }); await settle(); };
const html = document.documentElement;
const on = () => html.getAttribute('data-theme') || 'dark';
const button = () => document.querySelector('button');
const click = async () => { await act(async () => { button().click(); }); await settle(); };
const visit = async (p) => { await act(async () => { go(p); }); await settle(); };
const stored = () => w.localStorage.getItem('nirantar:theme');
const profile = () => mock.store.get('Users/u1');

mock.store.set('Users/u1', { email: 'a@x.com' });
globalThis.__user = { uid: 'u1', ui_theme: null };
await draw();
check('starts dark', on() === 'dark' && shown === 'dark', `${on()} ${shown}`);
check('the button says what a click does', button().getAttribute('aria-label') === 'Switch to light mode' && button().title === 'Switch to light mode');
await click();
check('one click: light on the whole page', on() === 'light' && shown === 'light', `${on()} ${shown}`);
check('kept on this device', stored() === 'light', stored());
check('saved on the profile', profile().ui_theme === 'light', JSON.stringify(profile()));
check('the button offers dark now', button().getAttribute('aria-label') === 'Switch to dark mode');
check('browser bar color follows', document.querySelector('meta[name="theme-color"]').content === '#f6f7f9');
check('the switch marker is gone again', !html.hasAttribute('data-theme-switching'));
await visit('/platform/settings');
check('stays light across the app', on() === 'light');
for (const p of ['/book/acc1/intro', '/login', '/', '/portal/acc1', '/s/acc1/site']) {
  await visit(p);
  check(`${p} keeps its own look`, on() === 'dark' && shown === null, `${on()} ${shown}`);
}
await visit('/dashboard');
check('light again back in the app', on() === 'light');
await click();
check('back to dark', on() === 'dark' && stored() === 'dark' && profile().ui_theme === 'dark', `${on()} ${stored()} ${JSON.stringify(profile())}`);

// Another tab of the same browser.
w.localStorage.setItem('nirantar:theme', 'light');
await act(async () => { w.dispatchEvent(new w.StorageEvent('storage', { key: 'nirantar:theme', newValue: 'light' })); });
await settle();
check('a switch in another tab shows here', on() === 'light');

// The person picked a theme in this visit: what is stored on the profile does not undo it.
await click();
globalThis.__user = { uid: 'u1', ui_theme: 'light' };
await draw();
check('a pick made here wins over the saved one', on() === 'dark', on());

// Someone else signs in on this device with a saved theme.
globalThis.__user = null; await draw();
globalThis.__user = { uid: 'u2', ui_theme: null }; await draw();
check('someone without a saved theme keeps what this device has', on() === 'dark', on());
globalThis.__user = { uid: 'u2', ui_theme: 'light' }; await draw();
check('their saved theme is used when the profile arrives', on() === 'light', on());
globalThis.__user = { uid: 'u2', ui_theme: 'dark' }; await draw();
check('once per sign-in only', on() === 'light', on());

// Saving to the profile fails: the theme still changes on this device.
mock.control.denyUpdates = true;
await click();
check('works even when the profile cannot be saved', on() === 'dark' && stored() === 'dark', `${on()} ${stored()}`);
mock.control.denyUpdates = false;
check('no React errors', errors.length === 0, errors.join(' | '));

await act(async () => root.unmount());
await server.close();
for (const [s, name, detail] of results) console.log(`${s}  ${name}${detail ? `\n      ${detail}` : ''}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
