/**
 * Interface languages on the real Contacts and Conversations screens (jsdom, the in-memory Firebase fake and the store
 * API fake - no PostgreSQL). What a person sees:
 *   - in English the screens read exactly as before (the page suites keep asserting English);
 *   - after switching to Spanish, the Contacts list, a contact's page and the Conversations inbox show Spanish labels,
 *     with no English left in the labels checked, and the Spanish module dictionaries are fetched only when needed;
 *   - dates follow the language (Intl), the contact's data does not change (names, tags stay as typed);
 *   - switching back to English restores the English labels.
 * Run: node tests/integration/i18n-modules.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html lang="en"><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/contacts', pretendToBeVisual: true });
const w = dom.window;
Object.defineProperty(w.navigator, 'languages', { value: ['en-US', 'en'], configurable: true });
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
Object.defineProperty(globalThis, 'navigator', { get: () => w.navigator, configurable: true });
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.AbortController = w.AbortController; globalThis.AbortSignal = w.AbortSignal;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.ResizeObserver = RO; globalThis.IntersectionObserver = RO;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
const missingKeys = [];
console.warn = (...a) => { const s = String(a[0]); if (s.includes('[i18n] missing key')) missingKeys.push(s); };

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const MOCK = here('./firebase-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: MOCK })),
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
    { find: /^@\/components\/conversations\/useFilteredConversations$/, replacement: here('./filtered-conversations-mock.js') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(MOCK);
const i18n = await server.ssrLoadModule('/src/i18n/index.js');
const fb = await server.ssrLoadModule('/src/lib/firebase.js');
fb.auth.currentUser.getIdToken = async () => 'test-id-token';
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const { setTenantContext } = await server.ssrLoadModule('/src/lib/tenantScope.js');
const { useAuth } = await server.ssrLoadModule(here('./auth-context-mock.jsx'));
setTenantContext(useAuth().user);
const load = async (p) => (await server.ssrLoadModule(p)).default;
const AccountContacts = await load('/src/pages/account/AccountContacts.jsx');
const ContactDetail = await load('/src/pages/account/ContactDetail.jsx');
const Conversations = await load('/src/pages/account/Conversations.jsx');
const h = React.createElement;

// The contact page reads its contact and timeline from the VPS API; the inbox and the list read through store-api.mjs.
const { store } = mock;
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const docsOf = (coll, pred = () => true) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v })).filter(pred);
globalThis.fetch = async (url) => {
  const u = new URL(String(url), 'http://localhost');
  const m = u.pathname.match(/^\/v1\/accounts\/([^/]+)(\/.*)?$/);
  if (!m) return json({}, 404);
  const [, acc, rest = ''] = m;
  let c;
  if ((c = rest.match(/^\/contacts\/([^/]+)$/))) { const d = store.get(`Contact/${c[1]}`); return d ? json({ contact: { id: c[1], ...d } }) : json({ error: { code: 'not-found' } }, 404); }
  if ((c = rest.match(/^\/contacts\/([^/]+)\/activities$/))) return json({ activities: docsOf('Activity', (a) => a.sub_account_id === acc && a.contact_id === c[1]) });
  return json({});
};
const { installStoreApi } = await import('./store-api.mjs');
installStoreApi({ mock, auth: fb.auth });

const t0 = Date.UTC(2026, 11, 4, 10, 0, 0);
const iso = (ms) => new Date(ms).toISOString();
store.set('Users/u1', { display_name: 'Agent', email: 'agent@example.com' });
store.set('SubAccount/acc1', { name: 'Testing', agency_id: 'ag1', timezone: 'Asia/Kolkata' });
store.set('Contact/c1', { sub_account_id: 'acc1', first_name: 'Alice', last_name: 'Lead', phone: '+919800000001', email: 'alice@x.com', tags: ['VIP lead'], status: 'lead', source: 'website', created_date: iso(t0) });
store.set('Activity/a1', { sub_account_id: 'acc1', contact_id: 'c1', type: 'sms', direction: 'inbound', title: 'SMS Received', description: 'Hello there', created_date: iso(t0 + 1000), from_number: '+9198', to_number: '+1555' });

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : String(detail).slice(0, 400)]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await settle(2); } return Boolean(fn()); };
const text = () => document.body.textContent.replace(/\s+/g, ' ');
const has = (s) => text().includes(s);
const attr = (name, value) => Boolean(document.querySelector(`[${name}="${value}"]`));
let root = null;
const mount = async (url, path, el) => {
  if (root) await act(async () => { root.unmount(); });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [url] }, h(Routes, null, h(Route, { path, element: el })))); });
  await settle(15);
};
const contacts = () => mount('/account/acc1/contacts', '/account/:accountId/contacts', h(AccountContacts));
const contact = () => mount('/account/acc1/contacts/c1', '/account/:accountId/contacts/:contactId', h(ContactDetail));
const inbox = () => mount('/account/acc1/conversations', '/account/:accountId/conversations', h(Conversations));

// ---------- English: unchanged ----------
check('starts in English', i18n.currentLanguage() === 'en', i18n.currentLanguage());
await contacts();
check('Contacts list in English: title, Import, search', has('Contacts') && has('Import') && !has('Contactos'), text().slice(0, 300));
await inbox();
await until(() => has('Unread'));
check('Conversations in English: Unread / All / Recent / Starred tabs', ['Unread', 'All', 'Recent', 'Starred'].every(has) && !has('No leídos'), text().slice(0, 300));
check('no Spanish module dictionary fetched while in English', !i18n.default.hasResourceBundle('es', 'contacts') && !i18n.default.hasResourceBundle('es', 'conversations'));

// ---------- Spanish ----------
await act(async () => { await i18n.setLanguage('es'); });
await settle(10);
check('switched to Spanish', i18n.currentLanguage() === 'es', i18n.currentLanguage());

await inbox();
await until(() => has('No leídos'));
check('Conversations in Spanish: No leídos / Todos / Recientes / Destacados', ['No leídos', 'Todos', 'Recientes', 'Destacados'].every(has), text().slice(0, 400));
check('...no English tab labels left', !/\bUnread\b|\bStarred\b|\bRecent\b/.test(text()), text().slice(0, 400));
check('...the search box speaks Spanish', attr('placeholder', 'Buscar nombre, mensaje o teléfono…') || attr('aria-label', 'Buscar conversaciones'), [...document.querySelectorAll('input')].map((i) => i.placeholder).join(' | '));
check('...the contact\'s data is shown as typed', has('Alice'), text().slice(0, 300));
check('the Spanish conversations dictionary was fetched for this screen', i18n.default.hasResourceBundle('es', 'conversations'));

await contacts();
await until(() => has('Contactos'));
check('Contacts list in Spanish: title, Importar', has('Contactos') && has('Importar'), text().slice(0, 400));
check('...no English page title or Import button left', !/\bImport\b/.test(text()) && ![...document.querySelectorAll('h1')].some((x) => x.textContent.trim() === 'Contacts'), text().slice(0, 400));
check('the Spanish contacts dictionary was fetched for this screen', i18n.default.hasResourceBundle('es', 'contacts'));

await contact();
await until(() => has('Alice'));
const es = i18n.default.getResourceBundle('es', 'contacts');
const enDetail = i18n.default.getResourceBundle('en', 'contacts');
check('contact page renders the contact (data unchanged)', has('Alice') && has('VIP lead'), text().slice(0, 300));
check('contact page in Spanish: tabs, fields and composer', ['Actividad', 'Etiquetas', 'Nombre de la empresa', 'Código postal', 'Enviar'].every(has), text().slice(0, 500));
// Tasks / Notes are icons of the right rail now (GHL): their names are the buttons' labels
const railNames = [...document.querySelectorAll('[data-rail]')].map((b) => b.getAttribute('aria-label'));
check('contact page in Spanish: the right rail', ['Tareas', 'Notas'].every((n) => railNames.includes(n)), railNames.join('|'));
check('...no English labels for them', !/\bActivity\b|\bTasks\b|\bBusiness Name\b|\bPostal Code\b|\bSend\b/.test(text()), text().slice(0, 500));
check('...the date the contact was added, in Spanish (Intl)', has('4 dic 2026'), text().slice(0, 300));
check('contact page: the detail section is in both dictionaries', Boolean(es?.detail) && Boolean(enDetail?.detail));

// ---------- dates and numbers follow the language ----------
const fmt = await server.ssrLoadModule('/src/i18n/format.js');
check('dates in Spanish (Intl), the time zone passed separately', fmt.formatDate(t0, { timeZone: 'Asia/Kolkata' }) === '4 dic 2026', fmt.formatDate(t0, { timeZone: 'Asia/Kolkata' }));
check('numbers in Spanish', fmt.formatNumber(12345.5) === '12.345,5', fmt.formatNumber(12345.5));

// ---------- back to English ----------
await act(async () => { await i18n.setLanguage('en'); });
await settle(10);
await inbox();
await until(() => has('Unread'));
check('back in English: inbox tabs', ['Unread', 'Starred'].every(has) && !has('No leídos'), text().slice(0, 300));
await contacts();
check('back in English: Contacts title', has('Contacts') && !has('Contactos'), text().slice(0, 300));

check('no missing-key warnings', missingKeys.length === 0, missingKeys.slice(0, 5).join(' | '));
check('no React errors', !errors.some((e) => /Warning: (Cannot update|Each child|Invalid hook)|is not a function|Cannot read prop/.test(e)), errors.slice(0, 5).join(' | '));

await act(async () => { root.unmount(); });
await server.close();
let failed = 0;
for (const [s, name, detail] of results) { if (s === 'FAIL') failed++; console.log(`${s}  ${name}${detail ? `\n      ${detail}` : ''}`); }
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
