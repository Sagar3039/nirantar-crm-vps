/**
 * Integration test: Settings > Tags renames / deletes a tag on the contacts with a SERVER job (functions/src/contacts/
 * tagJob.js run by bulkJobs.processJob, wired to the page's in-memory store by server-jobs-bridge.mjs), not a browser
 * loop. Checks:
 *   rename: one tag_job call, the tag list is saved, a toast follows the progress and says how many contacts changed,
 *           the contacts carry the new name (written by the server, stamped "bulk action"), a Bulk Actions record
 *   the tab closed while it runs: the server finishes anyway and leaves a bell entry
 *   delete one tag and bulk delete several: one job each, the tags are off every contact
 * Run: node tests/integration/tag-jobs.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/settings', pretendToBeVisual: true });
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
console.error = (...a) => { errors.push(a.map(String).join(" ").slice(0, 400)); };
console.warn = () => {};
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })).concat({ find: /^@\/lib\/callable$/, replacement: fileURLToPath(new URL('./callable-mock.js', import.meta.url)) }),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
// Bulk jobs and Bulk Actions are VPS only (Firebase is sign-in only): the in-memory server answers through a fake VPS API
const { backendEnv: vpsBackendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv: vpsEffectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
const { installVpsFakeApi } = await import('./vps-fake-api.mjs');
installVpsFakeApi({ mock, backendEnv: vpsBackendEnv, effectiveEnv: vpsEffectiveEnv, accounts: [] });
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
const { toasts } = await server.ssrLoadModule(SONNER);
const { connectServerJobs } = await import('./server-jobs-bridge.mjs');
const serverJobs = connectServerJobs(mock, { uid: 'u1' });
const { useAuth } = await server.ssrLoadModule(here('./auth-context-mock.jsx'));
const { setTenantContext } = await server.ssrLoadModule('/src/lib/tenantScope.js');
setTenantContext(useAuth().user);
const { default: TagsManager } = await server.ssrLoadModule('/src/components/settings/TagsManager.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => el.textContent.replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const typeInto = async (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new w.Event('input', { bubbles: true })); });
  await settle(3);
};
// the job record reaches the page through the VPS live stream (a debounced reload, ~300 ms)
const idle = async () => { await act(async () => { await serverJobs.idle(); }); await settle(12); await act(async () => { await new Promise((r) => setTimeout(r, 900)); }); await settle(6); };
const rowOf = (name) => [...document.querySelectorAll('tr')].find((tr) => [...tr.querySelectorAll('button')].some((b) => b.getAttribute('aria-label') === `Change color for "${name}"`));

// ---- data: 450 contacts, tags in several spellings ------------------------------------------------------------------
const { store } = mock;
const calls = [];
const realBulkJobs = mock.callables.bulkJobs;
mock.callables.bulkJobs = async (p) => { calls.push(p); return realBulkJobs(p); };
const now = new Date().toISOString();
const meta = (id, name) => ({ id, name, color: '#3b82f6', created_at: now, updated_at: now });
store.set('Users/u1', { email: 'owner@example.com', full_name: 'Test Owner', status: 'active', role: 'agency_owner', agency_id: 'ag1' });
store.set('SubAccount/acc1', {
  agency_id: 'ag1', name: 'Acme', tags: ['VIP', 'Promo', 'Old', 'Cold'],
  tags_meta: [meta('t1', 'VIP'), meta('t2', 'Promo'), meta('t3', 'Old'), meta('t4', 'Cold')], tag_categories: [],
});
for (let i = 1; i <= 450; i++) {
  const tags = [i % 2 ? 'VIP' : 'vip', ...(i <= 100 ? ['Promo'] : []), ...(i <= 50 ? ['Old', 'cold'] : [])];
  store.set(`Contact/c${String(i).padStart(4, '0')}`, { sub_account_id: 'acc1', first_name: `Person${i}`, email: `p${i}@example.com`, tags, created_date: now });
}
const contactsWith = (tag) => [...store.entries()].filter(([k, v]) => k.startsWith('Contact/') && (v.tags || []).some((t) => t.toLowerCase() === tag.toLowerCase())).length;
const jobsOf = (type) => [...store.entries()].filter(([k, v]) => k.startsWith('BulkAction/') && v.type === type).map(([k, v]) => ({ id: k.slice(11), ...v }));

let root;
const mount = async () => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ['/account/acc1/settings'] }, h(Routes, null,
      h(Route, { path: '/account/:accountId/*', element: h(TagsManager, { accountId: 'acc1' }) }))));
  });
  await settle(25);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };

const rename = async (from, to) => {
  await click(rowOf(from).querySelector('button[aria-label="Edit tag"]'));
  const input = document.querySelector('[role="dialog"] form input');
  await typeInto(input, to);
  await click(btn('Save changes', document.querySelector('[role="dialog"]')));
  await settle(6);
};

// ---- rename -----------------------------------------------------------------------------------------------------------
await mount();
check('the tags are listed', Boolean(rowOf('VIP')) && Boolean(rowOf('Promo')), text().slice(0, 600));
serverJobs.pause();
await rename('VIP', 'Gold');
const sent = calls.filter((c) => c.action === 'tag_job').pop();
check('rename: one server job is started, not a browser loop', sent?.op === 'rename' && sent.tag === 'VIP' && sent.to === 'Gold' && contactsWith('VIP') === 450, JSON.stringify(sent));
check('rename: the tag list is saved at once', (store.get('SubAccount/acc1').tags || []).includes('Gold'), JSON.stringify(store.get('SubAccount/acc1').tags));
check('rename: a toast says it runs on the server', toasts.list.some((t) => t.type === 'loading' && /Rename tag "VIP" to "Gold".*running on the server/.test(t.message)), JSON.stringify(toasts.list.slice(-3)));
serverJobs.resume();
await idle();
check('rename: every contact carries the new name, written by the server', contactsWith('VIP') === 0 && contactsWith('Gold') === 450 && store.get('Contact/c0001').updated_by_source === 'bulk_action', `${contactsWith('VIP')} ${contactsWith('Gold')}`);
check('rename: the toast says how many contacts changed', toasts.list.some((t) => t.type === 'success' && t.message === '"VIP" renamed to "Gold" on 450 contacts.'), JSON.stringify(toasts.list.slice(-4)));
const renameJob = jobsOf('tags_rename')[0];
check('rename: a completed Bulk Actions record', renameJob?.status === 'completed' && renameJob.stats.succeeded === 450 && renameJob.total === 450, JSON.stringify(renameJob));

// ---- the tab closes while it runs ---------------------------------------------------------------------------------------
serverJobs.pause();
await rename('Gold', 'Platinum');
await unmount();
serverJobs.resume();
await act(async () => { await serverJobs.idle(); });
check('tab closed: the server finished the rename anyway', contactsWith('Gold') === 0 && contactsWith('Platinum') === 450, `${contactsWith('Gold')} ${contactsWith('Platinum')}`);
check('tab closed: a bell entry says it finished', [...store.entries()].some(([k, v]) => k.startsWith('Notification/') && v.type === 'bulk_action' && /Rename tag "Gold" to "Platinum" on contacts finished/.test(v.title)), [...store.keys()].filter((k) => k.startsWith('Notification/')).join(' '));

// ---- delete one, then several ---------------------------------------------------------------------------------------------
await mount();
toasts.list.length = 0;
await click(rowOf('Promo').querySelector('button[aria-label="Delete tag"]'));
await click(btn('Delete Tag', document.querySelector('[role="dialog"]')));
await idle();
check('delete: one server job, the tag is off every contact', calls.some((c) => c.action === 'tag_job' && c.op === 'delete' && JSON.stringify(c.tags) === '["Promo"]') && contactsWith('Promo') === 0, String(contactsWith('Promo')));
check('delete: the toast says how many', toasts.list.some((t) => t.type === 'success' && t.message === '"Promo" removed from 100 contacts.'), JSON.stringify(toasts.list.slice(-3)));

const checkbox = (name) => rowOf(name).querySelector('button[role="checkbox"], input[type="checkbox"]');
await click(checkbox('Old'));
await click(checkbox('Cold'));
const bulkDelete = [...document.querySelectorAll('button')].find((b) => /^Delete( \(\d+\))?$|Delete Selected/.test(b.textContent.trim()));
await click(bulkDelete);
await click(btn('Delete Tags', document.querySelector('[role="dialog"]')));
await idle();
const several = calls.filter((c) => c.action === 'tag_job' && c.op === 'delete').pop();
check('bulk delete: ONE server job for all the tags', JSON.stringify([...(several?.tags || [])].sort()) === '["Cold","Old"]' && contactsWith('Old') === 0 && contactsWith('Cold') === 0, `${JSON.stringify(several)} ${contactsWith('Old')} ${contactsWith('Cold')}`);
check('bulk delete: each contact counted once', jobsOf('tags_delete').some((j) => j.params.tags.length === 2 && j.stats.succeeded === 50 && j.total === 50), JSON.stringify(jobsOf('tags_delete').map((j) => [j.params.tags, j.stats, j.total])));
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
