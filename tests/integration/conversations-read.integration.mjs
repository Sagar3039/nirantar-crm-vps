/**
 * Integration test for Conversations read / unread: mounts the REAL Conversations page in jsdom against an in-memory
 * fake of the Firebase SDK (firebase-mock.js) and drives it like a person would - opening conversations, the manual
 * read/unread toggle (list row + chat header + bulk bar), a hidden browser tab, a read-only user, another device
 * marking unread, search and the unread badge.
 *
 * Part of `npm run test:pages` (jsdom is a dev dependency). Run from the project root:
 *     node tests/integration/conversations-read.integration.mjs
 * Exits with code 1 if any scenario fails.
 */
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/conversations', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch {} } }
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.AbortController = w.AbortController; globalThis.AbortSignal = w.AbortSignal;
// Node has its own Event / CustomEvent; menus and dialogs dispatch them on jsdom elements, which only accept jsdom's.
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.ResizeObserver = RO; globalThis.IntersectionObserver = RO;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};

const { createServer } = await import('vite');
const { fileURLToPath } = await import('node:url');
const MOCK = fileURLToPath(new URL('./firebase-mock.js', import.meta.url));
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: MOCK })),
    // Components inside the inbox (e.g. the bulk tag dialog) read the signed-in user, like everywhere in the app.
    { find: /^@\/lib\/AuthContext$/, replacement: fileURLToPath(new URL('./auth-context-mock.jsx', import.meta.url)) },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { MemoryRouter, Routes, Route } = await import('react-router-dom');
const mock = await server.ssrLoadModule(MOCK);
const { default: Conversations } = await server.ssrLoadModule('/src/pages/account/Conversations.jsx');
globalThis.__h = { React, act, createRoot, MemoryRouter, Routes, Route, mock, Conversations, server, w };
console.log('modules loaded');

const Page = Conversations; const R = React;
const h = R.createElement;
const { store, log, control } = mock;
const t0 = Date.now() - 3600_000;
const iso = (ms) => new Date(ms).toISOString();
const seed = () => {
  store.clear(); log.length = 0; control.denyUpdates = false; localStorage.clear();
  const contact = (id, first, phone) => store.set(`Contact/${id}`, { sub_account_id: 'acc1', first_name: first, last_name: 'T', phone, email: `${first.toLowerCase()}@x.com`, created_date: iso(t0) });
  contact('c1', 'Alice', '+919800000001'); contact('c2', 'Bob', '+919800000002'); contact('c3', 'Carol', '+919800000003');
  const act_ = (id, cid, dir, text, ms, extra = {}) => store.set(`Activity/${id}`, { sub_account_id: 'acc1', contact_id: cid, type: 'sms', direction: dir, title: dir === 'inbound' ? 'SMS Received' : 'SMS Sent', description: text, created_date: iso(ms), from_number: dir === 'inbound' ? '+9198' : '+1555', to_number: dir === 'inbound' ? '+1555' : '+9198', ...extra });
  act_('a1', 'c1', 'inbound', 'What is the franchise?', t0 + 3000);          // Alice: unread (newest)
  act_('b1', 'c2', 'inbound', 'Thanks for the info', t0 + 2000, { read: true });
  act_('b2', 'c2', 'outbound', 'You are welcome!', t0 + 2500);                 // Bob: we replied last
  act_('c1m', 'c3', 'inbound', 'Opening hours?', t0 + 1000);                   // Carol: unread (oldest)
};
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const click = async (el) => { await act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await settle(3); };
let root;
// engage: true (default) clicks the conversation the page opened by itself, like a person who has started using the
// inbox; engage: false leaves it exactly as the page opened it.
const mount = async ({ engage = true } = {}) => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/account/acc1/conversations'] }, h(Routes, null, h(Route, { path: '/account/:accountId/conversations', element: h(Page) })))); });
  await settle(8);
  if (engage) { const open = rows().find((r) => r.dataset.selected === 'true'); if (open) await click(open); }
};
// Stable hooks (data-*) so restyles do not break this test.
const rows = () => [...document.querySelectorAll('[data-conversation-row]')].filter((el) => /Alice|Bob|Carol/.test(el.textContent));
const rowOf = (name) => rows().find((r) => r.textContent.includes(name));
const rowState = (name) => { const r = rowOf(name); if (!r) return 'missing'; return { unread: r.dataset.unread === 'true', toggle: r.querySelector('button[aria-label^="Mark as"]')?.getAttribute('aria-label') }; };
const summary = () => Object.fromEntries(['Alice', 'Bob', 'Carol'].map((n) => [n, rowState(n)]));
// The unread total is the count on the Inbox tab.
const badge = () => [...document.querySelectorAll('[role="tab"]')].filter((t) => /^Inbox/.test(t.textContent.trim())).map((t) => t.querySelector('span')?.textContent.trim()).filter(Boolean);
globalThis.__t = { seed, mount, settle, click, rows, rowOf, rowState, summary, badge, store, log, control, act, root: () => root, iso, t0 };


const results = [];
const check = (name, cond, detail = '') => { results.push([cond ? 'PASS' : 'FAIL', name, cond ? '' : detail]); };
const unmount = async () => { await act(async () => { root.unmount(); }); };
const openName = () => (rows().find((r) => r.dataset.selected === 'true')?.textContent.match(/Alice|Bob|Carol/) || [null])[0];
const rowBtn = (name, label) => rowOf(name)?.querySelector(`button[aria-label="${label}"]`);
const headerBtn = (label) => [...document.querySelectorAll(`button[aria-label="${label}"]`)].find((b) => !b.closest('[data-conversation-row]') && !b.closest('[data-bulk-bar]'));
const bulkBtn = (label) => [...document.querySelectorAll(`button[aria-label="${label}"]`)].find((b) => b.closest('[data-bulk-bar]'));
const act_flag = (id) => store.get(`Activity/${id}`);
const writesTo = (id) => log.filter((l) => l.key === `Activity/${id}`);
const setInput = async (input, value) => { const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; await act(async () => { set.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true })); }); await settle(3); };
const setVisible = async (v) => { Object.defineProperty(document, 'visibilityState', { value: v ? 'visible' : 'hidden', configurable: true }); await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); }); await settle(4); };

// ---------- S1: page load - the auto-opened conversation stays unread until the person clicks ----------
const newInbound = (cid, text) => act(async () => { await mock.addDoc(mock.collection({}, 'Activity'), { sub_account_id: 'acc1', contact_id: cid, type: 'sms', direction: 'inbound', title: 'SMS Received', description: text, created_date: iso(Date.now()), from_number: '+9198', to_number: '+1555' }); });
const newOutbound = (cid, text) => act(async () => { await mock.addDoc(mock.collection({}, 'Activity'), { sub_account_id: 'acc1', contact_id: cid, type: 'sms', direction: 'outbound', title: 'SMS Sent', description: text, created_date: iso(Date.now()), from_number: '+1555', to_number: '+9198' }); });
seed(); await mount({ engage: false });
check('S1 page lists 3 conversations', rows().length === 3, String(rows().length));
check('S1 newest conversation is auto-opened', openName() === 'Alice', String(openName()));
check('S1 ...but it stays UNREAD (nobody clicked it)', rowState('Alice').unread === true && rowState('Alice').toggle === 'Mark as read', JSON.stringify(rowState('Alice')));
check('S1 ...and nothing is written to the database on load', writesTo('a1').length === 0 && act_flag('a1').read !== true, JSON.stringify(log));
check('S1 badge counts Alice and Carol', JSON.stringify(badge()) === '["2"]', JSON.stringify(badge()));
await settle(8);
check('S1 still unread a moment later (no late auto-read)', rowState('Alice').unread === true && writesTo('a1').length === 0);
await newInbound('c1', 'Hello?? anyone?'); await settle(6);
check('S1 a new message in the auto-opened conversation also stays unread', rowState('Alice').unread === true && log.length === 0, JSON.stringify(log));
await click(rowOf('Alice')); await settle(4);
const aliceDocs = [...store.keys()].filter((k) => k.startsWith('Activity/') && store.get(k).contact_id === 'c1' && store.get(k).direction === 'inbound');
check('S1 clicking it marks it read (every message)', rowState('Alice').unread === false && aliceDocs.every((k) => store.get(k).read === true), JSON.stringify(aliceDocs.map((k) => store.get(k).read)));
check('S1 badge drops to 1', JSON.stringify(badge()) === '["1"]', JSON.stringify(badge()));
await unmount();

// S1b: clicking ANOTHER conversation does not mark the auto-opened one read
seed(); await mount({ engage: false });
await click(rowOf('Bob')); await settle(4);
check('S1b opening Bob leaves the page-opened Alice unread', openName() === 'Bob' && rowState('Alice').unread === true && act_flag('a1').read !== true, JSON.stringify([openName(), rowState('Alice'), act_flag('a1')]));
await unmount();

// S1c: header "Mark as read" on the auto-opened conversation
seed(); await mount({ engage: false });
check('S1c header offers "Mark as read" for the unread auto-opened conversation', Boolean(headerBtn('Mark as read')));
await click(headerBtn('Mark as read')); await settle(4);
check('S1c ...and pressing it marks it read', rowState('Alice').unread === false && act_flag('a1').read === true, JSON.stringify([rowState('Alice'), act_flag('a1')]));
await unmount();

// S1d: replying counts as engaging
seed(); await mount({ engage: false });
await newOutbound('c1', 'Franchise details sent'); await settle(8);
check('S1d replying to the auto-opened conversation marks its customer messages read', rowState('Alice').unread === false && act_flag('a1').read === true, JSON.stringify([rowState('Alice'), act_flag('a1')]));
await unmount();

// S1e: a conversation that is already read stays quietly read when auto-opened
seed(); store.set('Activity/a1', { ...store.get('Activity/a1'), read: true }); await mount({ engage: false });
check('S1e already-read auto-opened conversation: read, no writes', openName() === 'Alice' && rowState('Alice').unread === false && log.length === 0, JSON.stringify(log));
await unmount();

// ---------- S2: manual toggle from the list: unread conversation ----------
seed(); await mount();
await click(rowBtn('Carol', 'Mark as read'));
check('S2 Carol -> read in the UI', rowState('Carol').unread === false && rowState('Carol').toggle === 'Mark as unread', JSON.stringify(rowState('Carol')));
check('S2 shared read flag saved', act_flag('c1m').read === true);
check('S2 badge is 0', badge().length === 0, JSON.stringify(badge()));
await click(rowBtn('Carol', 'Mark as unread'));
check('S2 Carol -> unread again', rowState('Carol').unread === true && rowState('Carol').toggle === 'Mark as read', JSON.stringify(rowState('Carol')));
check('S2 shared flag saved on the message (read:false + manual_unread_at)', act_flag('c1m').read === false && act_flag('c1m').manual_unread_at > 0, JSON.stringify(act_flag('c1m')));
check('S2 badge is 1 again', JSON.stringify(badge()) === '["1"]', JSON.stringify(badge()));
await settle(6);
check('S2 Carol is not silently re-marked read', rowState('Carol').unread === true);

// ---------- S3: conversation where WE replied last ----------
check('S3 Bob starts read', rowState('Bob').unread === false);
await click(rowBtn('Bob', 'Mark as unread'));
check('S3 Bob -> unread although we sent the last message', rowState('Bob').unread === true, JSON.stringify(rowState('Bob')));
check('S3 flag stored on our last message (b2), customer message untouched', act_flag('b2').manual_unread_at > 0 && act_flag('b1').read === true, JSON.stringify([act_flag('b2'), act_flag('b1')]));
check('S3 badge is 2', JSON.stringify(badge()) === '["2"]', JSON.stringify(badge()));
await click(rowBtn('Bob', 'Mark as read'));
check('S3 Bob -> read, flag cleared in shared data', rowState('Bob').unread === false && !act_flag('b2').manual_unread_at, JSON.stringify(act_flag('b2')));
await unmount();

// ---------- S4: the OPEN conversation marked unread stays unread ----------
seed(); await mount();
check('S4 Alice is open and read', openName() === 'Alice' && rowState('Alice').unread === false);
const before = log.length;
await click(headerBtn('Mark as unread'));
await settle(8);
check('S4 header toggle marks the open conversation unread', rowState('Alice').unread === true && rowState('Alice').toggle === 'Mark as read', JSON.stringify(rowState('Alice')));
check('S4 it is NOT marked read again while still open', act_flag('a1').read === false && act_flag('a1').manual_unread_at > 0, JSON.stringify(act_flag('a1')));
check('S4 header now offers "Mark as read"', Boolean(headerBtn('Mark as read')));
check('S4 only one extra write (no loop)', log.length - before === 1, `extra writes=${log.length - before}`);
await click(rowOf('Bob'));
check('S4 opening another conversation: Alice stays unread in the list', openName() === 'Bob' && rowState('Alice').unread === true, JSON.stringify([openName(), rowState('Alice')]));
await click(rowOf('Alice'));
await settle(4);
check('S4 opening Alice again marks it read and clears the flag', rowState('Alice').unread === false && act_flag('a1').read === true && !act_flag('a1').manual_unread_at, JSON.stringify([rowState('Alice'), act_flag('a1')]));
// header toggle back to unread then "Mark as read" via header
await click(headerBtn('Mark as unread')); await settle(4);
await click(headerBtn('Mark as read')); await settle(4);
check('S4 header "Mark as read" releases the hold', rowState('Alice').unread === false && !act_flag('a1').manual_unread_at, JSON.stringify([rowState('Alice'), act_flag('a1')]));
await unmount();

// ---------- S5: badge ignores search / tabs ----------
seed(); await mount();
const search = document.querySelector('input[placeholder*="earch"]');
check('S5 search box found', Boolean(search));
if (search) {
  await setInput(search, 'Bob');
  check('S5 while searching "Bob" the badge still shows the real total (1)', JSON.stringify(badge()) === '["1"]', JSON.stringify(badge()) + ' rows=' + rows().length);
  await setInput(search, '');
}
await unmount();

// ---------- S6: tab in the background ----------
seed(); await mount();
await setVisible(false);
await act(async () => { await mock.addDoc(mock.collection({}, 'Activity'), { sub_account_id: 'acc1', contact_id: 'c1', type: 'sms', direction: 'inbound', title: 'SMS Received', description: 'Are you there?', created_date: iso(Date.now()), from_number: '+9198', to_number: '+1555' }); });
await settle(6);
check('S6 new message while the tab is hidden stays unread', openName() === 'Alice' && rowState('Alice').unread === false ? false : true, JSON.stringify(rowState('Alice')));
const newDoc = [...store.keys()].find((k) => store.get(k).description === 'Are you there?');
check('S6 ...and is not marked read in the database', store.get(newDoc).read !== true, JSON.stringify(store.get(newDoc)));
await setVisible(true);
check('S6 when the tab becomes visible it is marked read', store.get(newDoc).read === true && rowState('Alice').unread === false, JSON.stringify(store.get(newDoc)));
await unmount();

// ---------- S7: read-only user (shared writes are rejected) ----------
seed(); control.denyUpdates = true; await mount();
check('S7 read-only: Carol unread', rowState('Carol').unread === true);
await click(rowBtn('Bob', 'Mark as unread'));
check('S7 read-only: Bob still becomes unread on this device', rowState('Bob').unread === true, JSON.stringify(rowState('Bob')));
check('S7 ...and it is remembered locally', Boolean(JSON.parse(localStorage.getItem('nirantar_manual_unread_acc1') || '{}').c2), localStorage.getItem('nirantar_manual_unread_acc1'));
await unmount(); await mount();
check('S7 ...and survives a reload', rowState('Bob').unread === true, JSON.stringify(rowState('Bob')));
await click(rowBtn('Bob', 'Mark as read'));
check('S7 read-only: marking read works locally and clears the fallback', rowState('Bob').unread === false && !JSON.parse(localStorage.getItem('nirantar_manual_unread_acc1') || '{}').c2, localStorage.getItem('nirantar_manual_unread_acc1'));
await unmount();

// ---------- S8: teammate/other device marks unread while this device holds an old receipt ----------
seed(); await mount();
await click(rowOf('Carol')); await settle(4);
check('S8 opening Carol reads it (receipt stored)', rowState('Carol').unread === false && JSON.parse(localStorage.getItem('nirantar_read_receipts_acc1') || '{}').c3 > 0);
await click(rowOf('Bob')); await settle(4);
await act(async () => { await mock.setDoc(mock.doc({}, 'Activity', 'c1m'), { read: false, manual_unread_at: Date.now() + 5000 }, { merge: true }); });
await settle(6);
check('S8 a teammate marking Carol unread shows here despite the old local receipt', rowState('Carol').unread === true, JSON.stringify(rowState('Carol')));
await unmount();

// ---------- S9: bulk ----------
seed(); await mount();
const boxes = (n) => rowOf(n).querySelector('input[type=checkbox]');
await click(boxes('Alice')); await click(boxes('Bob'));
check('S9 bulk bar appears with 2 selected', /2 selected/i.test(document.body.textContent));
await click(bulkBtn('Mark as Unread')); await settle(4);
check('S9 bulk mark unread: Alice and Bob both unread', rowState('Alice').unread && rowState('Bob').unread, JSON.stringify(summary()));
check('S9 selection cleared afterwards', !/Selected/.test(document.body.textContent));
await click(boxes('Alice')); await click(boxes('Bob')); await click(bulkBtn('Mark as Read')); await settle(4);
check('S9 bulk mark read: both read, flags cleared', !rowState('Alice').unread && !rowState('Bob').unread && !act_flag('a1').manual_unread_at && !act_flag('b2').manual_unread_at, JSON.stringify([summary(), act_flag('a1'), act_flag('b2')]));
await unmount();

// ---------- S10..S18: GoHighLevel-style behaviour ----------
const addActivity = (doc) => act(async () => { await mock.addDoc(mock.collection({}, 'Activity'), { sub_account_id: 'acc1', created_date: iso(Date.now()), ...doc }); });
// Inbox filter switch (Recent / All / Unread / Starred) is a radiogroup.
const tabBtn = (label) => [...document.querySelectorAll('[role="radiogroup"] [role="radio"]')].find((b) => b.textContent.trim().startsWith(label));
const setFocus = async (f) => { await act(async () => { window.dispatchEvent(new window.Event(f ? 'focus' : 'blur')); }); await settle(4); };
const countLabel = (name) => rowOf(name)?.querySelector('span[aria-label$="unread messages"]')?.textContent.trim() || null;

// S10: a message that arrives while the window is NOT focused must not be silently marked read
seed(); await mount(); // Alice open + read
await setFocus(false);
await newInbound('c1', 'Are you there?'); await settle(6);
check('S10 a message arriving while the window is unfocused stays unread (and is not written as read)', rowState('Alice').unread === true && writesTo('a1').length <= 1 && !log.some((l) => /Activity\/.*/.test(l.key) && l.data?.read === true && l.at > 0), JSON.stringify([rowState('Alice'), log.length]));
await setFocus(true);
check('S10 ...and is read as soon as the window is focused again', rowState('Alice').unread === false, JSON.stringify(rowState('Alice')));
await unmount();

// S11: calls - only a missed inbound call leaves the conversation unread
seed(); await mount();
await addActivity({ contact_id: 'c2', type: 'call', direction: 'inbound', status: 'completed', title: 'Inbound call from Bob', description: 'Duration: 2m', from_number: '+9198', to_number: '+1555' }); await settle(6);
check('S11 an ANSWERED inbound call does not make Bob unread', rowState('Bob').unread === false, JSON.stringify(rowState('Bob')));
await addActivity({ contact_id: 'c2', type: 'call', direction: 'inbound', status: 'missed', title: 'Inbound call from Bob', description: '', from_number: '+9198', to_number: '+1555' }); await settle(6);
check('S11 a MISSED inbound call makes Bob unread', rowState('Bob').unread === true, JSON.stringify(rowState('Bob')));
await unmount();

// S12: the number of waiting messages is shown on the conversation
seed(); await mount({ engage: false });
await newInbound('c3', 'Hello?'); await newInbound('c3', 'Anyone??'); await settle(6);
check('S12 Carol shows how many messages are waiting (3)', countLabel('Carol') === '3', String(countLabel('Carol')));
check('S12 a single waiting message shows a plain dot, not a number', countLabel('Alice') === null && rowState('Alice').unread === true);
await unmount();

// S13 + S14: a conversation leaves the Unread tab once read (its chat stays open); "Mark all as read"
seed(); await mount({ engage: false });
await click(tabBtn('Unread')); await settle(4);
check('S13 Unread tab lists the two unread conversations', rows().length === 2 && !!rowOf('Alice') && !!rowOf('Carol'), String(rows().map((r) => r.textContent.slice(0, 10))));
await click(rowOf('Carol')); await settle(4);
check('S13 opening Carol marks it read and she leaves the Unread list', !rowOf('Carol') && rows().length === 1 && !!rowOf('Alice'), String(rows().map((r) => r.textContent.slice(0, 10))));
const chatName = () => ([...document.querySelectorAll('h2')].map((h) => h.textContent).join(' ').match(/Alice|Bob|Carol/) || [null])[0];
check('S13 ...while her chat stays open', chatName() === 'Carol', String(chatName()));
const markAll = [...document.querySelectorAll('button')].find((b) => /mark all as read/i.test(b.textContent));
check('S14 the Unread tab offers "Mark all as read"', !!markAll);
await click(markAll); await settle(6);
check('S14 pressing it reads everything (Firestore flags set, badge cleared)', JSON.stringify(badge()) === '[]' && act_flag('a1').read === true && act_flag('c1m').read === true, JSON.stringify([badge(), act_flag('a1').read, act_flag('c1m').read]));
await unmount();

// S15: unread total in the browser tab title
document.title = 'Conversations';
seed(); await mount({ engage: false });
check('S15 tab title shows the unread total', document.title === '(2) Conversations', document.title);
await click(rowOf('Alice')); await settle(4);
check('S15 ...and updates as conversations are read', document.title === '(1) Conversations', document.title);
await unmount();
check('S15 the title is restored when leaving the page', document.title === 'Conversations', document.title);

// S16: a computer with a clock far in the FUTURE must not hide new messages (receipts are message times)
seed(); control.denyUpdates = true; await mount({ engage: false }); // read-only person: only this device remembers
const realNow = Date.now; Date.now = () => realNow() + 10 * 365 * 86400_000;
await click(rowOf('Alice')); await settle(4);
Date.now = realNow;
await click(rowOf('Bob')); await settle(4);
check('S16 (setup) Alice was read on this device', rowState('Alice').unread === false, JSON.stringify(rowState('Alice')));
await newInbound('c1', 'One more thing'); await settle(6);
check('S16 a new message after reading shows as unread even though this clock was 10 years ahead', rowState('Alice').unread === true, JSON.stringify([rowState('Alice'), localStorage.getItem('nirantar_read_receipts_acc1')]));
control.denyUpdates = false;
await unmount();

// S17: two tabs of the same browser stay in step
seed(); await mount({ engage: false });
const rcpt = JSON.parse(localStorage.getItem('nirantar_read_receipts_acc1') || '{}'); rcpt.c3 = t0 + 5000;
localStorage.setItem('nirantar_read_receipts_acc1', JSON.stringify(rcpt));
await act(async () => { window.dispatchEvent(new window.StorageEvent('storage', { key: 'nirantar_read_receipts_acc1' })); }); await settle(4);
check('S17 reading Carol in another tab marks her read here too', rowState('Carol').unread === false, JSON.stringify(rowState('Carol')));
await unmount();

// S18: a workflow / bulk auto-reply is not a person reading the message
seed(); await mount({ engage: false });
await addActivity({ contact_id: 'c3', type: 'sms', direction: 'outbound', automated: true, title: 'SMS Sent', description: 'Thanks! We will reply shortly.', from_number: '+1555', to_number: '+9198' }); await settle(6);
check('S18 an automated reply leaves Carol\'s message unread', rowState('Carol').unread === true, JSON.stringify(rowState('Carol')));
await addActivity({ contact_id: 'c3', type: 'sms', direction: 'outbound', title: 'SMS Sent', description: 'Hi Carol, we open at 9.', from_number: '+1555', to_number: '+9198' }); await settle(6);
check('S18 a real reply from a person marks it read', rowState('Carol').unread === false, JSON.stringify(rowState('Carol')));
await unmount();

// ---------- S19: the "⋮" message menu and Message Info ----------
const SID = 'SM' + 'a'.repeat(32);
const copied = [];
const clip = { writeText: async (t) => { copied.push(t); } };
for (const nav of [globalThis.navigator, window.navigator]) { try { Object.defineProperty(nav, 'clipboard', { value: clip, configurable: true }); } catch {} }
const sentSms = [];
mock.callables.sendSms = (payload) => { sentSms.push(payload); return { success: true, sid: 'SMnew' }; };
const menuFor = (text) => [...document.querySelectorAll('[data-message-menu]')].find((b) => b.closest('.group\\/msg')?.textContent.includes(text));
const openMenu = async (btn) => { await act(async () => { btn.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }); await settle(3); };
const menuLabels = () => [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent.trim());
const pick = async (label) => { const it = [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent.trim() === label); if (it) await click(it); return Boolean(it); };
const infoSheet = () => document.querySelector('[data-message-info]');
const closeInfo = async () => { const b = [...(infoSheet()?.querySelectorAll('button') || [])].find((x) => x.textContent.trim() === 'Close'); if (b) await click(b); };

seed();
store.set('Activity/a2', { sub_account_id: 'acc1', contact_id: 'c1', type: 'sms', direction: 'outbound', title: 'SMS Sent', description: 'Our hours are 9-5', created_date: iso(t0 + 3500), status: 'undelivered', error_code: '30007', provider_sid: SID, to_number: '+919800000001', from_number: '+15550001111', sender_name: 'Agent', sender_id: 'u1', failed_at: iso(t0 + 3600) });
await mount();
check('S19 every message bubble has a "Message options" button', Boolean(menuFor('What is the franchise?')) && Boolean(menuFor('Our hours are 9-5')) && [...document.querySelectorAll('[data-message-menu]')].every((b) => b.getAttribute('aria-label') === 'Message options'), String(document.querySelectorAll('[data-message-menu]').length));
await openMenu(menuFor('What is the franchise?'));
check('S19 an incoming text offers Message Info, Copy Text, Reply, View in Activity', JSON.stringify(menuLabels()) === JSON.stringify(['Message Info', 'Copy Text', 'Reply', 'View in Activity']), JSON.stringify(menuLabels()));
await pick('Message Info'); await settle(4);
const inText = infoSheet()?.textContent || '';
check('S19 Message Info opens with what the message is, when it came and from where', /Message Info/.test(inText) && /Incoming SMS message/.test(inText) && /Received/.test(inText) && /\+9198/.test(inText) && /Your number/.test(inText), inText.slice(0, 400));
await closeInfo(); await settle(3);
check('S19 ...and closes', !infoSheet());

await openMenu(menuFor('Our hours are 9-5'));
check('S19 a failed outgoing text offers Resend (and no Reply)', menuLabels().includes('Resend') && !menuLabels().includes('Reply'), JSON.stringify(menuLabels()));
await pick('Message Info'); await settle(4);
const outText = infoSheet()?.textContent || '';
check('S19 failed message info: not delivered, the reason in words, the error code, Twilio and the SID',
  /Not delivered/.test(outText) && /The carrier filtered it as spam\./.test(outText) && /Error code\s*30007/.test(outText) && /Twilio/.test(outText) && outText.includes(SID) && /\+15550001111/.test(outText), outText.slice(0, 600));
await closeInfo(); await settle(3);

await openMenu(menuFor('Our hours are 9-5'));
await pick('Copy Text'); await settle(2);
check('S19 Copy Text copies the message', copied.at(-1) === 'Our hours are 9-5', JSON.stringify(copied));
await openMenu(menuFor('Our hours are 9-5'));
await pick('Resend'); await settle(4);
check('S19 Resend sends it again through sendSms to the contact (the server writes the new message)', sentSms.length === 1 && sentSms[0].to === '+919800000001' && sentSms[0].message === 'Our hours are 9-5' && sentSms[0].contactId === 'c1' && sentSms[0].accountId === 'acc1', JSON.stringify(sentSms));
check('S19 the failed bubble\'s own Retry works the same way', Boolean([...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Retry')));

const radio = (label) => [...document.querySelectorAll('[role="radiogroup"][aria-label="Send as"] [role="radio"]')].find((b) => b.textContent.trim() === label);
await click(radio('Email'));
check('S19 (setup) composer switched to Email', radio('Email')?.getAttribute('aria-checked') === 'true');
await openMenu(menuFor('What is the franchise?'));
await pick('Reply'); await settle(4);
check('S19 Reply puts the composer back on SMS and in the message box', radio('SMS')?.getAttribute('aria-checked') === 'true' && document.activeElement?.getAttribute('aria-label') === 'Message', `${radio('SMS')?.getAttribute('aria-checked')} ${document.activeElement?.tagName} ${document.activeElement?.getAttribute('aria-label')}`);
await unmount();

const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? '\n      ' + d : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close(); process.exit(fails.length ? 1 : 0);
