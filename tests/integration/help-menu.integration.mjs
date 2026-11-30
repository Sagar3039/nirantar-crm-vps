/**
 * Integration test: the "?" help menu in the top bar (Help Center, Customer Support, Suggest an Improvement), mounted in jsdom.
 * Run: node tests/integration/help-menu.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/contacts', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; globalThis.ResizeObserver = RO;
w.Element.prototype.scrollIntoView = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
console.warn = () => {};

const { createServer } = await import('vite');
const server = await createServer({ root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] } });
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: HelpMenu } = await server.ssrLoadModule('/src/components/help/HelpMenu.jsx');
const { MemoryRouter, useLocation } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
let where = null;
const Where = () => { where = useLocation(); return null; };
const root = createRoot(document.getElementById('root'));
const mount = async (props) => {
  await act(async () => { root.render(h(MemoryRouter, { key: Math.random(), initialEntries: ['/account/acc1/contacts/k9XyZ'] }, h(HelpMenu, props), h(Where))); });
  await settle(4);
};
const trigger = () => document.querySelector('button[aria-label="Help"]');
const open = async () => { await act(async () => { trigger().focus(); trigger().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }); await settle(); };
const items = () => [...document.querySelectorAll('[role="menuitem"]')];
const pick = async (label) => { const el = items().find((x) => x.textContent.includes(label)); await act(async () => { el.focus(); el.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }); await settle(); };

const SUB = { supportPath: '/account/acc1/support', suggestionsPath: '/account/acc1/suggestions' };
await mount(SUB);
check('a button named Help', Boolean(trigger()) && trigger().getAttribute('aria-haspopup') === 'menu');
await open();
check('three choices, in order', items().length === 3 && /^Help Center/.test(items()[0].textContent) && /^Customer Support/.test(items()[1].textContent) && /^Suggest an Improvement/.test(items()[2].textContent), items().map((i) => i.textContent).join(' | '));
const opened = [];
w.open = (...a) => { opened.push(a); return null; };
await pick('Help Center');
check('Help Center opens the docs site in a new tab, no navigation', opened.length === 1 && opened[0][0] === 'https://docs.inasuitcase.com' && opened[0][1] === '_blank' && /noopener/.test(opened[0][2]) && where.pathname === '/account/acc1/contacts/k9XyZ', JSON.stringify(opened));
await mount(SUB);
await open();
await pick('Customer Support');
check('Customer Support opens the support page and remembers the page', where.pathname === '/account/acc1/support' && where.state?.from === '/account/acc1/contacts/k9XyZ', JSON.stringify(where));
check('the menu closes', items().length === 0);
await mount(SUB);
await open();
await pick('Suggest an Improvement');
check('Suggest an Improvement opens the board with the form', where.pathname === '/account/acc1/suggestions' && where.state?.suggest === true && where.state?.from === '/account/acc1/contacts/k9XyZ', JSON.stringify(where));
await mount({ supportPath: '/support', suggestionsPath: '/ideas' });
await open();
await pick('Suggest an Improvement');
check('agency: its own paths', where.pathname === '/ideas');
check('no React errors', errors.length === 0, errors.join(' | '));

await act(async () => root.unmount());
await server.close();
for (const [s, name, detail] of results) console.log(`${s}  ${name}${detail ? `\n      ${detail}` : ''}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
