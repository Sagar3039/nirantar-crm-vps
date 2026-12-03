/**
 * Integration test: the Media Storage page (src/pages/account/AccountMediaStorage.jsx -> media/MediaLibrary.jsx)
 * mounted for real in jsdom; the VPS media routes are answered from the in-memory store (tests/integration/store-api.mjs,
 * live through its stream) and GET /media/status from `mock.control.mediaStatus`.
 *   GoHighLevel header + toolbar, empty state "No media files found"
 *   folders with breadcrumbs: open a folder, go back through "Folders"
 *   search across every folder; type filter; list view columns (dimensions, uploaded by)
 *   multi-select + "Move to…" dialog; drag a file onto a folder; delete a non-empty folder asks first
 *   outside services not set up: Connect Canva / Connect Drive / AI open the "not set up" explanation
 *   stock images (configured): search through the VPS mediaLibrary callable, "Add to My Media" imports into the open folder
 *   ⋮ menu: Storage Usage with the plan limit
 * Run: node tests/integration/media-storage.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/media-storage', pretendToBeVisual: true });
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
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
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
const { installStoreApi } = await import('./store-api.mjs');
installStoreApi({ mock, auth: (await server.ssrLoadModule('/src/lib/firebase.js')).auth });
const { toasts } = await server.ssrLoadModule(SONNER);
const { default: AccountMediaStorage } = await server.ssrLoadModule('/src/pages/account/AccountMediaStorage.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el, what = '') => {
  if (!el) { results.push(['FAIL', `missing control to click ${what}`, (new Error().stack || '').split('\n')[2] || '']); return; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
  await settle();
};
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const setValue = async (el, value) => {
  const proto = el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await settle(4);
};
const openMenu = async (b) => { await act(async () => { b.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }); await settle(3); };
const menuItem = (label) => [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent.trim() === label);
const dataTransfer = () => { const d = {}; const types = []; return { types, setData: (k, v) => { d[k] = v; if (!types.includes(k)) types.push(k); }, getData: (k) => d[k] || '', effectAllowed: 'all', dropEffect: 'none' }; };
const fire = async (el, type, dt) => {
  const ev = new w.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', { value: dt });
  await act(async () => { el.dispatchEvent(ev); });
};
const dialog = () => document.querySelector('[role="dialog"], [role="alertdialog"]');

const { store, callables } = mock;
const calls = [];
let status = { limitBytes: null, stock: { configured: false, missing: ['PEXELS_API_KEY'] }, ai: { configured: false, missing: ['OPENAI_API_KEY'] }, drive: { configured: false, missing: ['GOOGLE_PICKER_API_KEY'] }, canva: { configured: false, missing: ['CANVA_CLIENT_ID', 'CANVA_CLIENT_SECRET'] } };
mock.control.mediaStatus = status;
callables.mediaLibrary = (payload) => {
  calls.push(payload);
  if (payload.action === 'status') return status;
  if (payload.action === 'stock_search') return { items: [{ id: '77', width: 800, height: 600, alt: 'Red bicycle', author: 'Ana Lens', author_url: 'https://www.pexels.com/@ana', source_url: 'https://www.pexels.com/photo/77/', thumb: 'https://images.pexels.com/77-s.jpg' }], page: 1, total: 1, hasMore: false };
  if (payload.action === 'stock_import') {
    const doc = { sub_account_id: 'acc1', name: 'Red bicycle.jpg', folder: payload.folder, content_type: 'image/jpeg', size: 1234, source: 'stock', created_at: new Date().toISOString(), url: 'https://x/red.jpg' };
    store.set('MediaFile/stock1', doc);
    return { files: [{ id: 'stock1', ...doc }], failed: [] };
  }
  return {};
};

const day = (d) => `2026-11-${String(d).padStart(2, '0')}T10:00:00.000Z`;
const seed = (withFiles = true) => {
  store.clear(); toasts.list.length = 0; calls.length = 0;
  store.set('SubAccount/acc1', { name: 'Acme', agency_id: 'ag1' });
  if (!withFiles) return;
  store.set('MediaFolder/brand', { sub_account_id: 'acc1', agency_id: 'ag1', name: 'Brand', parent: 'root', created_at: day(1) });
  store.set('MediaFolder/logos', { sub_account_id: 'acc1', agency_id: 'ag1', name: 'Logos', parent: 'brand', created_at: day(2) });
  store.set('MediaFolder/ads', { sub_account_id: 'acc1', agency_id: 'ag1', name: 'Ads', parent: 'root', created_at: day(3) });
  store.set('MediaFile/hero', { sub_account_id: 'acc1', name: 'hero-banner.jpg', folder: 'root', content_type: 'image/jpeg', size: 2048, width: 1920, height: 1080, uploaded_by_name: 'Priya', created_at: day(5), url: 'https://x/hero.jpg' });
  store.set('MediaFile/promo', { sub_account_id: 'acc1', name: 'promo.mp4', folder: 'root', content_type: 'video/mp4', size: 9000, created_at: day(6), url: 'https://x/promo.mp4' });
  store.set('MediaFile/mark', { sub_account_id: 'acc1', name: 'Wordmark.png', folder: 'logos', content_type: 'image/png', size: 512, created_at: day(4), tags: ['brand'], url: 'https://x/wm.png' });
  store.set('MediaFile/theirs', { sub_account_id: 'acc2', name: 'not-mine.png', folder: 'root', content_type: 'image/png', size: 1, created_at: day(4) });
};

let root;
const mount = async () => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(React.Fragment, null,
      h(MemoryRouter, { initialEntries: ['/account/acc1/media-storage'] }, h(Routes, null, h(Route, { path: '/account/:accountId/media-storage', element: h(AccountMediaStorage) }))),
      h(ConfirmHost)));
  });
  await settle(12);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const grid = () => document.querySelector('ul[aria-label="Media"]');
const tileNames = () => [...(grid()?.querySelectorAll(':scope > li') || [])].map((li) => li.querySelector('p')?.textContent.trim());
const crumbs = () => [...document.querySelectorAll('nav[aria-label="Folder path"] button')].map((b) => b.textContent.trim());

// ---------- empty library ----------
seed(false);
await mount();
check('header: GoHighLevel actions are all there', ['Connect Canva', 'Connect Drive', 'Create an image with AI', 'New folder', 'More upload options', 'More actions'].every((l) => btn(l)) && Boolean(btn('Upload')), text().slice(0, 300));
check('title: "Media Storage"', document.querySelector('h1')?.textContent.trim() === 'Media Storage');
check('toolbar: source, search, sort, type, grid / list', Boolean(document.querySelector('select[aria-label="Media source"]')) && Boolean(document.querySelector('input[placeholder="Search the entire media library or explore stock images."]'))
  && document.querySelector('select[aria-label="Sort"]')?.selectedOptions[0]?.textContent === 'Modified: Newest First' && document.querySelector('select[aria-label="File type"]')?.selectedOptions[0]?.textContent === 'All'
  && Boolean(btn('Grid view')) && Boolean(btn('List view')));
check('breadcrumb starts at "Folders"', JSON.stringify(crumbs()) === '["Folders"]', JSON.stringify(crumbs()));
check('empty state: "No media files found"', text().includes('No media files found'));
check('storage used is shown (no plan limit)', text().includes('0 B used · no plan limit'), text().slice(0, 600));

// ---------- not set up: fail closed with an explanation ----------
await click(btn('Connect Canva'));
check('Connect Canva without keys explains what is missing', /Canva is not set up/.test(text(dialog())) && /CANVA_CLIENT_SECRET/.test(text(dialog())), text(dialog()).slice(0, 300));
check('Connect Canva without keys says where the platform admin adds them', /Platform Settings > Media Storage Apps/.test(text(dialog())));
await click(btn('Close', dialog()));
await click(btn('Connect Drive'));
check('Connect Drive without keys explains what is missing', /Google Drive is not set up/.test(text(dialog())) && /GOOGLE_PICKER_API_KEY/.test(text(dialog())));
await click(btn('Close', dialog()));
await click(btn('Create an image with AI'));
check('AI button without a key explains what is missing', /AI images are not set up/.test(text(dialog())) && /OPENAI_API_KEY/.test(text(dialog())));
await click(btn('Close', dialog()));
check('nothing was imported or generated', !calls.some((c) => /import|generate|start/.test(c.action)), JSON.stringify(calls.map((c) => c.action)));
await unmount();

// ---------- browsing ----------
seed(true);
await mount();
check('top level: folders first, then the files at the top level only', JSON.stringify(tileNames()) === JSON.stringify(['Ads', 'Brand', 'promo.mp4', 'hero-banner.jpg']), JSON.stringify(tileNames()));
check("other accounts' files are not shown", !text().includes('not-mine.png'));
await click(btn('Open folder Brand'));
check('open a folder: breadcrumb "Folders > Brand", its subfolder shown', JSON.stringify(crumbs()) === '["Folders","Brand"]' && JSON.stringify(tileNames()) === '["Logos"]', `${JSON.stringify(crumbs())} ${JSON.stringify(tileNames())}`);
await click(btn('Open folder Logos'));
check('nested folders: "Folders > Brand > Logos"', JSON.stringify(crumbs()) === '["Folders","Brand","Logos"]' && JSON.stringify(tileNames()) === '["Wordmark.png"]', `${JSON.stringify(crumbs())} ${JSON.stringify(tileNames())}`);
await click([...document.querySelectorAll('nav[aria-label="Folder path"] button')][0]);
check('the "Folders" crumb goes back to the top', JSON.stringify(crumbs()) === '["Folders"]');

// search across every folder (by tag too)
const search = document.querySelector('input[type="search"]');
await setValue(search, 'brand');
check('search: finds a file inside a nested folder by its tag, and the folder by name', tileNames().includes('Wordmark.png') && tileNames().includes('Brand') && text().includes('in all folders'), JSON.stringify(tileNames()));
await setValue(search, '');

// type filter + sort
await setValue(document.querySelector('select[aria-label="File type"]'), 'video');
check('type filter "Videos": only the video (folders stay to browse)', JSON.stringify(tileNames()) === '["Ads","Brand","promo.mp4"]', JSON.stringify(tileNames()));
await setValue(document.querySelector('select[aria-label="File type"]'), 'all');
await setValue(document.querySelector('select[aria-label="Sort"]'), 'name_asc');
check('sort "Name: A to Z"', JSON.stringify(tileNames()) === '["Ads","Brand","hero-banner.jpg","promo.mp4"]', JSON.stringify(tileNames()));

// list view
await click(btn('List view'));
const table = document.querySelector('table[aria-label="Media"]');
const heads = [...(table?.querySelectorAll('th') || [])].map((t) => t.textContent.trim());
check('list view: name, type, size, dimensions, modified, uploaded by', ['Name', 'Type', 'Size', 'Dimensions', 'Modified', 'Uploaded by'].every((x) => heads.includes(x)), JSON.stringify(heads));
check('list view: a row shows dimensions and who uploaded it', /1920 × 1080/.test(text(table)) && /Priya/.test(text(table)), text(table).slice(0, 400));
await click(btn('Grid view'));

// multi-select + Move to…
await click(btn('Select hero-banner.jpg'));
await click(btn('Select promo.mp4'));
check('multi-select: the selection bar counts 2', text().includes('2 selected'));
await click(btn('Move to…'));
const moveDialog = dialog();
check('Move to: lists the folder tree', /Folders \(top level\)/.test(text(moveDialog)) && /Logos/.test(text(moveDialog)));
const adsOption = [...moveDialog.querySelectorAll('[role="option"] button')].find((b) => b.textContent.trim() === 'Ads');
if (adsOption) await click(adsOption);
await click(btn('Move Here', moveDialog));
await settle(30);
check('Move to: both files moved into "Ads"', store.get('MediaFile/hero').folder === 'ads' && store.get('MediaFile/promo').folder === 'ads', JSON.stringify([store.get('MediaFile/hero').folder, store.get('MediaFile/promo').folder]));
check('Move to: they left the top level', !tileNames().includes('hero-banner.jpg'), JSON.stringify(tileNames()));

// drag a file onto a folder
await click(btn('Open folder Ads'));
const heroTile = [...grid().querySelectorAll(':scope > li')].find((li) => text(li).includes('hero-banner.jpg'));
await click([...document.querySelectorAll('nav[aria-label="Folder path"] button')][0]);
// written elsewhere (a teammate): the live library shows it without reloading
await act(async () => { await mock.setDoc(mock.doc({}, 'MediaFile', 'loose'), { sub_account_id: 'acc1', name: 'loose.png', folder: 'root', content_type: 'image/png', size: 5, created_at: day(9), url: 'https://x/l.png' }); });
await settle(30); // the live stream reloads the library after a short pause (pgWatchMedia)
check('live: a file added elsewhere appears without reloading', tileNames().includes('loose.png'), JSON.stringify(tileNames()));
const loose = [...grid().querySelectorAll(':scope > li')].find((li) => text(li).includes('loose.png'));
const brandTile = [...grid().querySelectorAll(':scope > li')].find((li) => text(li).includes('Brand'));
check('drag: files are draggable', Boolean(heroTile) && loose?.getAttribute('draggable') === 'true');
if (loose && brandTile) {
  const dt = dataTransfer();
  await fire(loose, 'dragstart', dt);
  await fire(brandTile, 'dragover', dt);
  await fire(brandTile, 'drop', dt);
  await settle(30); // the move reaches the list through the live stream
}
check('drag: dropping a file on a folder moves it there', store.get('MediaFile/loose').folder === 'brand', store.get('MediaFile/loose').folder);

// delete a non-empty folder asks first
const brandMenu = btn('Actions for Brand');
await openMenu(brandMenu);
const del = menuItem('Delete');
if (del) await click(del);
const ask = document.querySelector('[role="alertdialog"]');
check('delete folder: asks, saying what is inside', /Delete "Brand"\?/.test(text(ask)) && /2 files/.test(text(ask)) && /can't be undone/.test(text(ask)), text(ask).slice(0, 300));
const confirmBtn = ask && [...ask.querySelectorAll('button')].find((b) => /Delete 2 Files/.test(b.textContent));
if (confirmBtn) await click(confirmBtn);
await settle(8);
check('delete folder: the folder, its subfolder and the files inside are gone', !store.has('MediaFolder/brand') && !store.has('MediaFolder/logos') && !store.has('MediaFile/mark') && !store.has('MediaFile/loose'), JSON.stringify([...store.keys()].filter((k) => k.startsWith('Media'))));
check('delete folder: other files stay', store.has('MediaFile/hero') && store.has('MediaFile/promo'));

// ⋮ Storage Usage, with a plan limit
status = { ...status, limitBytes: 1024 * 1024 * 1024 };
mock.control.mediaStatus = status;
await openMenu(btn('More actions'));
const refresh = menuItem('Refresh');
if (refresh) await click(refresh);
await settle(6);
await openMenu(btn('More actions'));
check('⋮ menu: real actions only', ['Select All', 'Download All in This Folder', 'Storage Usage', 'Refresh'].every((l) => menuItem(l)), JSON.stringify([...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent.trim())));
await click(menuItem('Storage Usage'));
check('Storage usage: shows the plan limit and a bar', /Your plan includes 1\.00 GB/.test(text(dialog())) && Boolean(dialog()?.querySelector('[role="progressbar"]')), text(dialog()).slice(0, 300));
await click(btn('Close', dialog()));
await unmount();

check('library pages use the VPS media routes: no mediaLibrary callable call so far', calls.length === 0, JSON.stringify(calls.map((c) => c.action)));

// ---------- stock images (configured): through the server, "Add to My Media" ----------
status = { ...status, stock: { configured: true, missing: [] } };
mock.control.mediaStatus = status;
seed(true);
await mount();
await setValue(document.querySelector('select[aria-label="Media source"]'), 'stock');
await setValue(document.querySelector('input[type="search"]'), 'bicycle');
await settle(40);
check('stock: searched through the mediaLibrary callable', calls.some((c) => c.action === 'stock_search' && c.query === 'bicycle' && c.accountId === 'acc1'), JSON.stringify(calls.map((c) => c.action)));
check('stock: photographer credited', text().includes('Photo by Ana Lens on Pexels'));
const add = btn('Add to My Media');
if (add) await click(add);
await settle(6);
check('stock: "Add to My Media" imports into the open folder', calls.some((c) => c.action === 'stock_import' && c.ids?.[0] === '77' && c.folder === 'root' && c.accountId === 'acc1') && store.has('MediaFile/stock1'), JSON.stringify(calls.map((c) => [c.action, c.ids, c.folder])));
check('stock: no "not available on the new server" message', !/not available on the new server/i.test(text()) && !toasts.list.some((t) => /new server/i.test(JSON.stringify(t))), JSON.stringify(toasts.list).slice(0, 300));
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
