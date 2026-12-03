/**
 * Integration test: the Opportunities board (PipelineBoard), mounted for real in jsdom against the in-memory Firebase
 * fake (firebase-mock.js, live onSnapshot). Checks what a person sees and what reaches the database:
 *   an Indian account without a saved currency shows ₹ totals
 *   dragging a card to another column writes the stage (id + name + last_stage_change) and the card moves (live);
 *   a refused move says so in words and the card stays where it was
 *   a teammate's change shows on the board by itself, and saving the opportunity window afterwards keeps it
 *     (only the fields changed in the window are written)
 *   the Filters panel offers only custom fields something writes (not "Deal Value", "Close Date"...)
 *   pipelines made in Settings (created_date only) are listed after the older ones
 * Run: node tests/integration/opportunities-board.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/opportunities', pretendToBeVisual: true });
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
w.requestAnimationFrame ??= (cb) => setTimeout(cb, 0); globalThis.requestAnimationFrame ??= w.requestAnimationFrame;
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
console.warn = () => {};
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  // No HMR websocket: it would need a fixed port, which another dev server or test run may hold.
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })).concat({ find: /^@\/lib\/callable$/, replacement: fileURLToPath(new URL('./callable-mock.js', import.meta.url)) }),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^canvas-confetti$/, replacement: 'data:text/javascript,export default () => {}' },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
const { toasts } = await server.ssrLoadModule(SONNER);
const { default: PipelineBoard } = await server.ssrLoadModule('/src/components/pipeline/PipelineBoard.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const column = (name) => [...document.querySelectorAll('section[aria-label]')].find((s) => s.getAttribute('aria-label').startsWith(`${name}:`));
const card = (title) => [...document.querySelectorAll('article')].find((a) => a.textContent.includes(title));
const typeInto = async (el, value) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
  await settle(3);
};
/** HTML5 drag and drop as the browser fires it (jsdom has no DataTransfer). */
const dragTo = async (cardEl, columnEl) => {
  const data = {};
  const dataTransfer = { setData: (k, v) => { data[k] = v; }, getData: (k) => data[k] || '', effectAllowed: 'all', dropEffect: 'move' };
  const fire = (el, type) => { const e = new w.Event(type, { bubbles: true, cancelable: true }); e.dataTransfer = dataTransfer; el.dispatchEvent(e); };
  await act(async () => { fire(cardEl, 'dragstart'); });
  await act(async () => { fire(columnEl, 'dragover'); });
  await act(async () => { fire(columnEl, 'drop'); });
  await act(async () => { fire(cardEl, 'dragend'); });
  await settle(6);
};

const { store, control } = mock;
const STAGES = [
  { id: 's1', name: 'New Lead', order: 0, probability: 10, color: '#3b82f6' },
  { id: 's2', name: 'Proposal', order: 1, probability: 60, color: '#f59e0b' },
  { id: 's3', name: 'Negotiation', order: 2, probability: 80, color: '#ec4899' },
];
const seed = () => {
  store.clear(); toasts.list.length = 0; localStorage.clear(); control.denyUpdates = false;
  // No business_currency saved: the country decides (India -> INR).
  store.set('SubAccount/acc1', { name: 'Smile Dental', agency_id: 'ag1', country: 'India' });
  store.set('Pipeline/p1', { sub_account_id: 'acc1', agency_id: 'ag1', name: 'Sales', is_default: true, stages: STAGES, created_at: '2026-03-01T00:00:00.000Z' });
  store.set('Pipeline/p2', { sub_account_id: 'acc1', agency_id: 'ag1', name: 'Older Pipeline', stages: [{ id: 'r1', name: 'Due', order: 0 }], created_at: '2026-01-01T00:00:00.000Z' });
  store.set('Pipeline/p3', { sub_account_id: 'acc1', agency_id: 'ag1', name: 'Made In Settings', stages: [{ id: 'm1', name: 'New', order: 0 }], created_date: '2026-11-20T00:00:00.000Z' });
  const deal = (id, extra) => store.set(`Deal/${id}`, {
    sub_account_id: 'acc1', agency_id: 'ag1', pipeline_id: 'p1', status: 'open', currency: 'INR', tags: [], follower_ids: [],
    created_at: '2026-11-01T10:00:00.000Z', updated_at: '2026-11-01T10:00:00.000Z', last_stage_change: '2026-11-01T10:00:00.000Z', ...extra,
  });
  deal('d1', { title: 'Implant plan', value: 150000, stage_id: 's1', stage: 'New Lead', contact_id: 'c1', contact_name: 'Jane Doe' });
  deal('d2', { title: 'Braces', value: 50000, stage_id: 's2', stage: 'Proposal', contact_id: 'c2', contact_name: 'Ravi Kumar' });
  store.set('Contact/c1', { sub_account_id: 'acc1', first_name: 'Jane', last_name: 'Doe', phone: '+919876543210' });
  store.set('Contact/c2', { sub_account_id: 'acc1', first_name: 'Ravi', last_name: 'Kumar' });
  // What Settings > Custom Fields creates by default for opportunities, plus one of the clinic's own.
  for (const [i, name] of ['Deal Value', 'Close Date', 'Stage', 'Lost Reason', 'Campaign'].entries()) {
    store.set(`CustomField/cf${i}`, { sub_account_id: 'acc1', object_type: 'Opportunity', field_name: name, field_type: 'text' });
  }
};

let root;
const mount = async () => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(React.Fragment, null,
      h(MemoryRouter, { initialEntries: ['/account/acc1/opportunities'] }, h(Routes, null,
        h(Route, { path: '/account/:accountId/*', element: h(PipelineBoard, { accountId: 'acc1', title: 'Opportunities' }) }))),
      h(ConfirmHost)));
  });
  await settle(16);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };

seed();
await mount();
check('board: both opportunities are shown', Boolean(card('Implant plan')) && Boolean(card('Braces')), text());
check('board: an Indian account without a saved currency shows ₹ totals', text().includes('₹2,00,000') || text().includes('₹200,000'), text().slice(0, 600));
check('board: no dollar sign anywhere', !text().includes('$'), text().slice(0, 600));

// ---- drag & drop -----------------------------------------------------------------------------------------------------
await dragTo(card('Implant plan'), column('Negotiation'));
const moved = store.get('Deal/d1');
check('drag: the stage id and name are written together', moved.stage_id === 's3' && moved.stage === 'Negotiation', JSON.stringify(moved));
check('drag: the time in stage restarts', moved.last_stage_change !== '2026-11-01T10:00:00.000Z');
check('drag: the card shows in its new column (live)', Boolean(column('Negotiation')?.textContent.includes('Implant plan')) && !column('New Lead')?.textContent.includes('Implant plan'), text(column('Negotiation')));
check('drag: confirmation toast', toasts.list.some((t) => t.type === 'success' && t.message.includes('Moved to "Negotiation"')), JSON.stringify(toasts.list));
check('drag: the move is logged with stage ids (Forecast reads them)', [...store.entries()].some(([k, v]) => k.startsWith('Activity/') && v.deal_id === 'd1' && v.from_stage_id === 's1' && v.to_stage_id === 's3'));

control.denyUpdates = true;
toasts.list.length = 0;
const errorsBefore = errors.length;
await dragTo(card('Braces'), column('New Lead'));
control.denyUpdates = false;
// The board logs the refused write for developers (console.error "Move failed:"); that one is expected.
errors.splice(errorsBefore, errors.length - errorsBefore, ...errors.slice(errorsBefore).filter((e) => !e.startsWith('Move failed')));
check('refused move: the card stays in its column', Boolean(column('Proposal')?.textContent.includes('Braces')) && store.get('Deal/d2').stage_id === 's2', text(column('Proposal')));
check('refused move: says why in words (no error code)', toasts.list.some((t) => t.type === 'error' && t.message === 'You do not have permission to move this opportunity.'), JSON.stringify(toasts.list));

// ---- a teammate's change + the opportunity window ---------------------------------------------------------------------
await click(btn('Braces', card('Braces')));
const dialog = () => document.querySelector('[role="dialog"]');
check('window: opens on the card', Boolean(dialog()) && text(dialog()).includes('Edit Opportunity'), text().slice(0, 300));

// Meanwhile a teammate (or a workflow) moves the deal and tags it.
await act(async () => { await mock.updateDoc(mock.doc({}, 'Deal', 'd2'), { stage_id: 's3', stage: 'Negotiation', tags: ['hot'], updated_at: new Date().toISOString() }); });
await settle(6);
check("live: the teammate's move shows on the board by itself", Boolean(column('Negotiation')?.textContent.includes('Braces')), text(column('Negotiation')));

await typeInto(dialog().querySelector('#opp-value'), '65000');
await click(btn('Save Changes', dialog()));
const saved = store.get('Deal/d2');
check('window: the new value is saved', saved.value === 65000, JSON.stringify(saved));
check("window: saving keeps the teammate's stage (no lost update)", saved.stage_id === 's3' && saved.stage === 'Negotiation', JSON.stringify(saved));
check("window: saving keeps the teammate's tag", Array.isArray(saved.tags) && saved.tags.includes('hot'), JSON.stringify(saved.tags));
check('window: closes after saving', !dialog());

// ---- filters ---------------------------------------------------------------------------------------------------------
await click(btn('Filters'));
const panel = text();
check('filters: the clinic\'s own custom field is offered', panel.includes('Campaign'), panel.slice(-800));
check('filters: built-in-named custom fields nothing writes are not offered', !/Deal Value|Close Date|Lost Reason/.test(panel), panel.slice(-800));
await act(async () => { document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await settle(3);

// ---- pipelines order ---------------------------------------------------------------------------------------------------
await click([...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.includes('Pipelines')));
const rows = [...document.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td button')?.textContent.trim());
check('pipelines: default first, then oldest first (a pipeline made in Settings is last, not first)', JSON.stringify(rows) === JSON.stringify(['Sales', 'Older Pipeline', 'Made In Settings']), JSON.stringify(rows));
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
