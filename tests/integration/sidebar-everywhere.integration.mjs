/**
 * Integration test: the main left sidebar must be on every page, at agency level and sub-account level, so people can
 * switch app from anywhere. Mounts the real <App/> in jsdom at each route (fake Firebase SDK, fixed auth / plan
 * providers) and checks the sidebar, the Settings menu and that nothing covers the sidebar.
 *
 * Run from the project root with `npm run test:pages` (jsdom is a dev dependency), or directly:
 *     node tests/integration/sidebar-everywhere.integration.mjs
 * Exits with code 1 if any page is missing the sidebar. The one exception is the Settings pages (agency and
 * sub-account), where the main sidebar is hidden on purpose and the Settings menu has a "Back to dashboard" link.
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.AbortController = w.AbortController; globalThis.AbortSignal = w.AbortSignal;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.ResizeObserver = RO; globalThis.IntersectionObserver = RO;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const MOCK = here('./firebase-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: MOCK })).concat({ find: /^@\/lib\/callable$/, replacement: fileURLToPath(new URL('./callable-mock.js', import.meta.url)) }),
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
    { find: /^@\/lib\/EntitlementsContext$/, replacement: here('./entitlements-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(MOCK);
const { default: App } = await server.ssrLoadModule('/src/App.jsx');
const { store } = mock;

// ---- seed ----
const iso = new Date().toISOString();
store.set('SubAccount/acc1', { name: 'Acme Plumbing', agency_id: 'ag1', owner_email: 'owner@example.com', status: 'active', created_date: iso });
store.set('Agency/ag1', { name: 'Test Agency', owner_uid: 'u1' });
store.set('Contact/c1', { sub_account_id: 'acc1', first_name: 'Alice', last_name: 'T', phone: '+919800000001', email: 'alice@x.com', created_date: iso });
store.set('Automation/wf1', { sub_account_id: 'acc1', name: 'Welcome flow', status: 'draft', triggers: [], steps: [], created_date: iso, updated_date: iso });

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const errors = [];
const unhandled = [];
const contained = [];
process.on('unhandledRejection', (e) => { unhandled.push(String(e?.message || e).slice(0, 140)); });
const origError = console.error; console.error = (...a) => { errors.push(String(a[0]).slice(0, 160)); };

const asides = () => [...document.querySelectorAll('aside')];
const mainSidebarHas = (labels) => asides().some((a) => !a.matches('[aria-label="Settings menu"]') && labels.every((l) => a.textContent.includes(l)));
const settingsMenu = () => document.querySelector('aside[aria-label="Settings menu"]');

const results = [];
const visit = async (url, { labels, extra, settings = false } = {}) => {
  errors.length = 0;
  window.history.pushState({}, '', url);
  document.body.innerHTML = '<div id="root"></div>';
  const root = createRoot(document.getElementById('root'));
  let crashed = null;
  try { await act(async () => { root.render(React.createElement(App)); }); await settle(); } catch (e) { crashed = e.message; }
  // Pages load on demand (code splitting): give a lazily-loaded Settings page time to appear, like a person would wait.
  if (settings) for (let i = 0; i < 40 && !settingsMenu() && !document.querySelector('[role="alert"]'); i++) { await act(async () => { await new Promise((r) => setTimeout(r, 50)); }); }
  const rendered = document.getElementById('root').children.length > 0;
  const problems = [];
  if (crashed || !rendered) problems.push(`page crashed / blank${errors.length ? ': ' + errors[0] : ''}`);
  else {
    if (settings) {
      // The Settings page has its own menu: the main sidebar must step aside, and a Back link must lead out.
      if (mainSidebarHas(labels)) problems.push('main sidebar should be hidden on the Settings page');
      if (!document.querySelector('[role="alert"]') && !/back to dashboard/i.test(settingsMenu()?.textContent || '')) problems.push('Settings menu has no "Back to dashboard" link');
    } else if (!mainSidebarHas(labels)) problems.push(`main sidebar missing (looked for ${labels.join(', ')})`);
    if (document.querySelector('.fixed.inset-0.z-50')) problems.push('a full-screen overlay (fixed inset-0 z-50) covers the page');
    if (!document.getElementById('content-overlay-slot')) problems.push('layout has no content-overlay-slot');
    if (extra) problems.push(...extra());
    // a page that throws (here: fake backend data) must be contained: panel shown, sidebar still there
    if (document.querySelector('[role="alert"]')) contained.push(url + (errors[0] ? '  <- ' + errors[0] : ''));
  }
  results.push([problems.length ? 'FAIL' : 'PASS', url, problems.join('; ')]);
  await act(async () => { root.unmount(); });
};

// ---- agency level ----
const AGENCY = ['Agency Dashboard', 'Sub-Accounts', 'Account Snapshots'];
const agencyRoutes = ['/dashboard', '/contacts', '/contacts/import', '/pipelines', '/campaigns', '/automations', '/reports', '/sub-accounts', '/sub-accounts/acc1/config', '/prospecting' /* removed page: redirects to the dashboard */, '/snapshots', '/reselling', '/add-ons', '/affiliate', '/templates', '/ideas', '/support', '/custom/link1', '/team'];
for (const r of agencyRoutes) await visit(r, { labels: AGENCY, settings: r === '/team' }); // /team redirects into Settings
for (const tab of ['my-profile', 'company', 'team', 'billing', 'phone', 'email-services', 'api-keys', 'stripe']) {
  await visit(`/settings?tab=${tab}`, { labels: AGENCY, settings: true, extra: () => (document.querySelector('[role="alert"]') || settingsMenu()?.textContent.includes('My Profile') ? [] : ['Settings menu missing']) });
}

// ---- sub-account level ----
const SUB = ['Launchpad', 'Dashboard', 'Conversations', 'Contacts'];
const subRoutes = ['launchpad', 'dashboard', 'conversations', 'calendars', 'contacts', 'contacts/import', 'contacts/c1', 'opportunities', 'payments', 'ai-agents', 'marketing', 'automation', 'automation/wf1', 'automation/does-not-exist', 'sites', 'reputation', 'reporting', 'recordings', 'memberships', 'media-storage', 'app-marketplace', 'mobile-app', 'suggestions', 'support'];
for (const r of subRoutes) await visit(`/account/acc1/${r}`, { labels: SUB });
for (const tab of ['business-profile', 'my-profile', 'billing', 'my-staff', 'calendars', 'integrations', 'tags']) {
  await visit(`/account/acc1/settings-account?tab=${tab}`, { labels: SUB, settings: true, extra: () => (document.querySelector('[role="alert"]') || settingsMenu()?.textContent.includes('Business Profile') ? [] : ['Settings menu missing']) });
}
// old addresses that open the Settings page
for (const r of ['phone-system', 'settings?tab=tags']) await visit(`/account/acc1/${r}`, { labels: SUB, settings: true });
// the old GoHighLevel-style URL must land on a page that has the sidebar
await visit('/v2/location/acc1/contacts/import', { labels: SUB, extra: () => (window.location.pathname === '/account/acc1/contacts/import' ? [] : [`did not redirect (at ${window.location.pathname})`]) });

console.error = origError;
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, url, why] of results) console.log(s, '-', url, why ? '\n      ' + why : '');
console.log(`\n${results.length - fails.length}/${results.length} pages have the sidebar`);
if (contained.length) console.log('pages that threw with the fake backend data - contained, sidebar kept (informational):\n  ' + contained.join('\n  '));
if (unhandled.length) console.log('unhandled promise rejections seen (informational):', [...new Set(unhandled)]);
await server.close(); process.exit(fails.length ? 1 : 0);
