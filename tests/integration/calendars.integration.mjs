/**
 * Integration test: the Calendars page (src/pages/account/AccountCalendars.jsx) mounted for real in jsdom against the
 * in-memory Firebase fake (firebase-mock.js, live onSnapshot). docs/audit/CALENDARS_SWEEP_2026-11-22.md:
 *   the Upcoming rail leaves out cancelled bookings (it counted them as "scheduled")
 *   a booking made elsewhere (public page, sync, a teammate) appears without reloading
 *   dragging an appointment to another day moves it (same time of day), resets its reminders and records the move
 *   Calendly / Cal.com imports have no Edit button in the list (they are read-only, as in the details dialog)
 *   "Write this appointment to your connected calendar" shows when the user has a calendar connected
 * Run: node tests/integration/calendars.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/calendars', pretendToBeVisual: true });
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
  // ws: false - no HMR WebSocket (port 24678), so a dev server or another test run on the machine can't make it fail.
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
const { toasts } = await server.ssrLoadModule(SONNER);
const { default: AccountCalendars } = await server.ssrLoadModule('/src/pages/account/AccountCalendars.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
// A drag event with a working dataTransfer (jsdom has none).
const dataTransfer = () => { const d = {}; return { setData: (k, v) => { d[k] = v; }, getData: (k) => d[k] || '', effectAllowed: 'all', dropEffect: 'none' }; };
const fire = async (el, type, dt) => {
  const ev = new w.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', { value: dt });
  await act(async () => { el.dispatchEvent(ev); });
};

const { store, log, callables } = mock;
const now = new Date();
// A day in this month at 10:30 local time, and a neighbouring day in the same month to drop it on.
const dayA = now.getDate() <= 20 ? now.getDate() + 2 : now.getDate() - 3;
const dayB = dayA + 1;
const at = (d, hh, mm) => new Date(now.getFullYear(), now.getMonth(), d, hh, mm).toISOString();
const future = (days, hh = 11) => { const d = new Date(now.getTime() + days * 86400000); d.setHours(hh, 0, 0, 0); return d.toISOString(); };

const seed = () => {
  store.clear(); log.length = 0; toasts.list.length = 0; localStorage.clear();
  store.set('Appointment/drag1', { sub_account_id: 'acc1', title: 'Dragme Demo', start_time: at(dayA, 10, 30), end_time: at(dayA, 11, 15), status: 'scheduled', type: 'meeting', reminders_sent: { 1440: 'x' } });
  store.set('Appointment/up1', { sub_account_id: 'acc1', title: 'Upcoming Consult', start_time: future(3), end_time: future(3, 12), status: 'scheduled' });
  store.set('Appointment/gone1', { sub_account_id: 'acc1', title: 'Cancelled Consult', start_time: future(4), end_time: future(4, 12), status: 'cancelled' });
  store.set('Appointment/cal1', { sub_account_id: 'acc1', title: 'Calendly Import', start_time: future(5), end_time: future(5, 12), status: 'scheduled', source: 'calendly' });
  store.set('Appointment/other', { sub_account_id: 'acc2', title: 'Not Mine', start_time: future(2), end_time: future(2, 12), status: 'scheduled' });
  callables.listCalendarConnections = () => ({ connections: [{ provider: 'google', status: 'connected', email: 'agent@example.com' }], configured: {} });
};

let root;
const mount = async () => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(React.Fragment, null,
      h(MemoryRouter, { initialEntries: ['/account/acc1/calendars'] }, h(Routes, null, h(Route, { path: '/account/:accountId/calendars', element: h(AccountCalendars) }))),
      h(ConfirmHost)));
  });
  await settle(12);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const upcomingSection = () => [...document.querySelectorAll('section, div')].find((el) => el.querySelector('h2, h3') && /^Upcoming/.test(text(el.querySelector('h2, h3')).trim()) && el.querySelector('ul'));

seed();
await mount();
const rail = upcomingSection();
check('upcoming: lists scheduled future bookings', rail && text(rail).includes('Upcoming Consult'), text(rail || document.body).slice(0, 400));
check('upcoming: leaves out cancelled bookings', rail && !text(rail).includes('Cancelled Consult'), text(rail || document.body).slice(0, 400));
check("upcoming: other sub-accounts' appointments are not shown", !text().includes('Not Mine'));

// live: an appointment written elsewhere shows up without reloading
await act(async () => { await mock.setDoc(mock.doc({}, 'Appointment', 'live1'), { sub_account_id: 'acc1', title: 'Booked Online Just Now', start_time: future(6), end_time: future(6, 12), status: 'scheduled', source: 'public_booking' }); });
await settle(4);
check('live: a booking made on the booking page appears without reloading', text(upcomingSection()).includes('Booked Online Just Now'), text(upcomingSection() || document.body).slice(0, 400));

// drag to reschedule (month grid): same time of day on the new date, reminders start over
const chip = [...document.querySelectorAll('button[draggable="true"]')].find((b) => text(b).includes('Dragme Demo'));
check('drag: the appointment chip is draggable', Boolean(chip));
const target = new Date(now.getFullYear(), now.getMonth(), dayB);
const label = `Add appointment on ${target.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}`;
const cell = document.querySelector(`[aria-label="${label}"]`);
check('drag: the target day cell exists', Boolean(cell), label);
if (chip && cell) {
  const dt = dataTransfer();
  await fire(chip, 'dragstart', dt);
  await fire(cell, 'dragover', dt);
  await fire(cell, 'drop', dt);
  await settle(6);
}
const moved = store.get('Appointment/drag1');
const movedStart = new Date(moved.start_time);
check('drag: moved to the dropped day', movedStart.getDate() === dayB, moved.start_time);
check('drag: keeps its time of day and length', movedStart.getHours() === 10 && movedStart.getMinutes() === 30 && new Date(moved.end_time) - movedStart === 45 * 60000, `${moved.start_time} ${moved.end_time}`);
check('drag: reminders start over and the move is recorded', JSON.stringify(moved.reminders_sent) === '{}' && moved.previous_start_time === at(dayA, 10, 30) && Boolean(moved.rescheduled_at), JSON.stringify(moved));
check('drag: says where it moved', toasts.list.some((t) => t.type === 'success' && t.message.startsWith('Moved to')), JSON.stringify(toasts.list));
const calendlyChip = [...document.querySelectorAll('button')].find((b) => text(b).includes('Calendly Import') && b.closest('[role="button"]'));
check('drag: read-only imports are not draggable', !calendlyChip || calendlyChip.getAttribute('draggable') !== 'true');

// connected calendar: the "write to your calendar" choice is offered for internal events
await click(btn('New Appointment'));
check('new appointment: offers writing to the connected calendar', text().includes('Write this appointment to your connected calendar'), text().slice(0, 300));
await click(btn('Cancel'));

// appointment list: Calendly / Cal.com rows have no Edit (read-only, like the details dialog)
const listTab = [...document.querySelectorAll('button, a')].find((b) => text(b).trim().startsWith('Appointment List'));
check('list: the Appointment List tab exists', Boolean(listTab));
if (listTab) await click(listTab);
if (btn('All')) await click(btn('All'));
check('list: a CRM appointment can be edited', Boolean(btn('Edit Upcoming Consult')));
check('list: a Calendly import has no Edit button', !btn('Edit Calendly Import') && text().includes('Calendly Import'));
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
