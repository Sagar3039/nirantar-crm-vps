/**
 * Integration test for Conversations read / unread: mounts the REAL Conversations page in jsdom against an in-memory
 * fake of the Firebase SDK (firebase-mock.js) and drives it like a person would - opening conversations (which never
 * marks them read), the "Mark as read" button in the chat header, replying, the manual read/unread toggle (list row +
 * chat header + bulk bar + Shift+I / Shift+U), the Unread tab, a hidden browser tab, a read-only user, another device
 * marking unread, search, the unread badge / tab title and the "mark read when I open them" preference.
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
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: MOCK })).concat({ find: /^@\/lib\/callable$/, replacement: fileURLToPath(new URL('./callable-mock.js', import.meta.url)) }),
    // Components inside the inbox (e.g. the bulk tag dialog) read the signed-in user, like everywhere in the app.
    { find: /^@\/lib\/AuthContext$/, replacement: fileURLToPath(new URL('./auth-context-mock.jsx', import.meta.url)) },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { MemoryRouter, Routes, Route } = await import('react-router-dom');
const mock = await server.ssrLoadModule(MOCK);
const { installStoreApi } = await import('./store-api.mjs');
installStoreApi({ mock, auth: (await server.ssrLoadModule('/src/lib/firebase.js')).auth }); // Firebase-zero: contact / tag / phone reads of the VPS
const { default: Conversations } = await server.ssrLoadModule('/src/pages/account/Conversations.jsx');
globalThis.__h = { React, act, createRoot, MemoryRouter, Routes, Route, mock, Conversations, server, w };
console.log('modules loaded');

const Page = Conversations; const R = React;
const h = R.createElement;
const { store, log, control } = mock;
// a connected phone number, so the composer opens on SMS (without one it starts on Email)
mock.callables.getTwilioNumbers = () => ({ assigned: ['+18005550100'], defaultNumber: '+18005550100' });
const t0 = Date.now() - 3600_000;
const iso = (ms) => new Date(ms).toISOString();
const seed = () => {
  store.clear(); log.length = 0; control.denyUpdates = false; localStorage.clear();
  // These scenarios start on the Recent tab (the page opens on Unread by default: conversations-ux.integration.mjs).
  sessionStorage.setItem('inasuitcase_inbox_tab', 'Recent');
  // The signed-in person's profile (the mock's auth user is u1): where the inbox preference is stored.
  store.set('Users/u1', { display_name: 'Agent', email: 'agent@example.com' });
  const contact = (id, first, phone) => store.set(`Contact/${id}`, { sub_account_id: 'acc1', first_name: first, last_name: 'T', phone, email: `${first.toLowerCase()}@x.com`, created_date: iso(t0) });
  contact('c1', 'Alice', '+919800000001'); contact('c2', 'Bob', '+919800000002'); contact('c3', 'Carol', '+919800000003');
  const act_ = (id, cid, dir, text, ms, extra = {}) => store.set(`Activity/${id}`, { sub_account_id: 'acc1', contact_id: cid, type: 'sms', direction: dir, title: dir === 'inbound' ? 'SMS Received' : 'SMS Sent', description: text, created_date: iso(ms), from_number: dir === 'inbound' ? '+9198' : '+1555', to_number: dir === 'inbound' ? '+1555' : '+9198', ...extra });
  act_('a1', 'c1', 'inbound', 'What is the franchise?', t0 + 3000);          // Alice: unread (newest)
  act_('b1', 'c2', 'inbound', 'Thanks for the info', t0 + 2000, { read: true });
  act_('b2', 'c2', 'outbound', 'You are welcome!', t0 + 2500);                 // Bob: we replied last
  act_('c1m', 'c3', 'inbound', 'Opening hours?', t0 + 1000);                   // Carol: unread (oldest)
};
// 60 ms a tick: new messages reach the page through the live stream, which reloads after a short pause (watchMessages).
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 60)); }); };
const click = async (el) => { await act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await settle(3); };
let root;
// The page opens the newest conversation by itself; nothing is clicked here (opening never marks anything read anyway).
const mount = async () => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/account/acc1/conversations'] }, h(Routes, null, h(Route, { path: '/account/:accountId/conversations', element: h(Page) })))); });
  await settle(8);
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
const receipts = () => JSON.parse(localStorage.getItem('nirantar_read_receipts_acc1') || '{}');
const setInput = async (input, value) => { const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; await act(async () => { set.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true })); }); await settle(3); };
const setText = async (ta, value) => { const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set; await act(async () => { set.call(ta, value); ta.dispatchEvent(new window.Event('input', { bubbles: true })); }); await settle(2); };
const setVisible = async (v) => { Object.defineProperty(document, 'visibilityState', { value: v ? 'visible' : 'hidden', configurable: true }); await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); }); await settle(4); };
const setFocus = async (f) => { await act(async () => { window.dispatchEvent(new window.Event(f ? 'focus' : 'blur')); }); await settle(4); };
// Composer: channel switch ("Send as" radios), message box, Send / Add Note.
const radio = (label) => [...document.querySelectorAll('[role="radiogroup"][aria-label="Send as"] [role="radio"]')].find((b) => b.textContent.trim() === label);
const composerBox = () => document.querySelector('textarea[aria-label="Message"], textarea[aria-label="Internal note"]');
const sendBtn = () => [...document.querySelectorAll('button')].find((b) => ['Send', 'Add Note'].includes(b.textContent.trim()));
const typeAndSend = async (text) => { await setText(composerBox(), text); await click(sendBtn()); await settle(6); };
// Page sections (Inbox / Settings ...) and the inbox filter switch (Recent / All / Unread / Starred, a radiogroup).
const pageTab = (label) => [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.trim().startsWith(label));
const tabBtn = (label) => [...document.querySelectorAll('[role="radiogroup"] [role="radio"]')].find((b) => b.textContent.trim().startsWith(label));
const chatName = () => ([...document.querySelectorAll('h2')].map((x) => x.textContent).join(' ').match(/Alice|Bob|Carol/) || [null])[0];
const pressKey = async (el, key, extra = {}) => { await act(async () => { el.dispatchEvent(new window.KeyboardEvent('keydown', { key, shiftKey: true, bubbles: true, cancelable: true, ...extra })); }); await settle(4); };
const newInbound = (cid, text) => act(async () => { await mock.addDoc(mock.collection({}, 'Activity'), { sub_account_id: 'acc1', contact_id: cid, type: 'sms', direction: 'inbound', title: 'SMS Received', description: text, created_date: iso(Date.now()), from_number: '+9198', to_number: '+1555' }); });
const newOutbound = (cid, text) => act(async () => { await mock.addDoc(mock.collection({}, 'Activity'), { sub_account_id: 'acc1', contact_id: cid, type: 'sms', direction: 'outbound', title: 'SMS Sent', description: text, created_date: iso(Date.now()), from_number: '+1555', to_number: '+9198' }); });

// ---------- S1: opening a conversation never marks it read ----------
seed(); await mount();
check('S1 page lists 3 conversations', rows().length === 3, String(rows().length));
check('S1 newest conversation is opened by the page', openName() === 'Alice', String(openName()));
check('S1 ...and it stays UNREAD', rowState('Alice').unread === true && rowState('Alice').toggle === 'Mark as read', JSON.stringify(rowState('Alice')));
check('S1 ...and nothing is written to the database on load', log.length === 0 && act_flag('a1').read !== true && !store.has('ConversationState/acc1_c1'), JSON.stringify(log));
check('S1 badge counts Alice and Carol', JSON.stringify(badge()) === '["2"]', JSON.stringify(badge()));
await settle(8);
check('S1 still unread a moment later (no late auto-read)', rowState('Alice').unread === true && writesTo('a1').length === 0);
await click(rowOf('Alice')); await settle(4);
check('S1 CLICKING the conversation does not mark it read either (no shared flag, no team receipt, no device receipt)',
  rowState('Alice').unread === true && writesTo('a1').length === 0 && act_flag('a1').read !== true && !store.has('ConversationState/acc1_c1') && !receipts().c1,
  JSON.stringify([rowState('Alice'), log, receipts()]));
await click(rowOf('Carol')); await settle(4);
check('S1 clicking another unread conversation opens it and leaves both unread', openName() === 'Carol' && rowState('Carol').unread === true && rowState('Alice').unread === true && log.length === 0 && !store.has('ConversationState/acc1_c3'), JSON.stringify([openName(), summary(), log]));
check('S1 the badge is unchanged by opening conversations (2)', JSON.stringify(badge()) === '["2"]', JSON.stringify(badge()));
await newInbound('c3', 'Hello?? anyone?'); await settle(6);
check('S1 a new message in the open conversation stays unread too', rowState('Carol').unread === true && log.length === 0, JSON.stringify([rowState('Carol'), log]));
await unmount();

// S1b: a conversation that is already read stays quietly read when opened
seed(); store.set('Activity/a1', { ...store.get('Activity/a1'), read: true }); await mount();
check('S1b already-read opened conversation: read, no writes', openName() === 'Alice' && rowState('Alice').unread === false && log.length === 0, JSON.stringify(log));
await unmount();

// ---------- S2: the prominent "Mark as read" button in the chat header ----------
seed(); await mount();
const markReadHeader = headerBtn('Mark as read');
check('S2 the open unread conversation shows a labelled "Mark as read" button in the chat header (Shift+I)', Boolean(markReadHeader) && markReadHeader.textContent.trim() === 'Mark as read' && markReadHeader.getAttribute('aria-keyshortcuts') === 'Shift+I', markReadHeader?.outerHTML?.slice(0, 200));
check('S2 ...and no "Mark as unread" while it is unread', !headerBtn('Mark as unread'));
await click(markReadHeader); await settle(4);
check('S2 pressing it marks it read: shared flag, team receipt and this device', rowState('Alice').unread === false && act_flag('a1').read === true && store.get('ConversationState/acc1_c1')?.last_read_at > 0 && receipts().c1 > 0, JSON.stringify([rowState('Alice'), act_flag('a1'), store.get('ConversationState/acc1_c1'), receipts()]));
check('S2 badge drops to 1 and the chat moves on to the next unread conversation (Carol)', JSON.stringify(badge()) === '["1"]' && openName() === 'Carol' && Boolean(headerBtn('Mark as read')), JSON.stringify([badge(), openName()]));
await newInbound('c1', 'One more question'); await settle(6);
check('S2 a new customer message makes it unread again (badge 2, header back to "Mark as read")', rowState('Alice').unread === true && Boolean(headerBtn('Mark as read')) && JSON.stringify(badge()) === '["2"]', JSON.stringify([rowState('Alice'), badge()]));
await unmount();

// ---------- S3: replying from the composer marks it read (GoHighLevel); a note or a failed send does not ----------
seed(); const sentSmsS3 = []; mock.callables.sendSms = (p) => { sentSmsS3.push(p); return { success: true, sid: 'SMreply' }; };
await mount();
await typeAndSend('Here are the franchise details');
check('S3 (setup) the reply went out through sendSms to Alice', sentSmsS3.length === 1 && sentSmsS3[0].contactId === 'c1' && sentSmsS3[0].message === 'Here are the franchise details', JSON.stringify(sentSmsS3));
check('S3 sending a reply marks the conversation read (shared flag saved)', rowState('Alice').unread === false && act_flag('a1').read === true, JSON.stringify([rowState('Alice'), act_flag('a1')]));
await newOutbound('c1', 'Here are the franchise details'); await settle(4); // the server writes the stored reply
check('S3 ...and it stays read once the stored reply arrives', rowState('Alice').unread === false && JSON.stringify(badge()) === '["1"]', JSON.stringify([rowState('Alice'), badge()]));
await click(rowOf('Carol')); await settle(4);
await click(radio('Internal Note')); await typeAndSend('Ask Ravi about the hours');
const noteSaved = [...store.values()].some((d) => d.type === 'note' && d.description === 'Ask Ravi about the hours');
check('S3 an internal note is not a reply: Carol stays unread', noteSaved && rowState('Carol').unread === true && act_flag('c1m').read !== true, JSON.stringify([noteSaved, rowState('Carol')]));
mock.callables.sendSms = () => { const e = new Error('The carrier rejected the message.'); e.code = 'internal'; throw e; };
await click(radio('SMS')); await typeAndSend('We open at 9');
const retryShown = [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Retry');
check('S3 a reply that failed to send (its bubble offers Retry) does not mark it read', retryShown && rowState('Carol').unread === true && act_flag('c1m').read !== true && !receipts().c3, JSON.stringify([retryShown, rowState('Carol'), receipts()]));
await unmount();
delete mock.callables.sendSms;

// ---------- S4: manual toggle from the list ----------
seed(); await mount();
await click(rowBtn('Carol', 'Mark as read'));
check('S4 Carol -> read in the UI', rowState('Carol').unread === false && rowState('Carol').toggle === 'Mark as unread', JSON.stringify(rowState('Carol')));
check('S4 shared read flag saved', act_flag('c1m').read === true);
check('S4 badge is 1 (Alice, opened but not read)', JSON.stringify(badge()) === '["1"]', JSON.stringify(badge()));
await click(rowBtn('Carol', 'Mark as unread'));
check('S4 Carol -> unread again', rowState('Carol').unread === true && rowState('Carol').toggle === 'Mark as read', JSON.stringify(rowState('Carol')));
check('S4 shared flag saved on the message (read:false + manual_unread_at)', act_flag('c1m').read === false && act_flag('c1m').manual_unread_at > 0, JSON.stringify(act_flag('c1m')));
check('S4 badge is 2 again', JSON.stringify(badge()) === '["2"]', JSON.stringify(badge()));
await settle(6);
check('S4 Carol is not silently re-marked read', rowState('Carol').unread === true);
// a conversation where WE replied last
check('S4 Bob starts read', rowState('Bob').unread === false);
await click(rowBtn('Bob', 'Mark as unread'));
check('S4 Bob -> unread although we sent the last message', rowState('Bob').unread === true, JSON.stringify(rowState('Bob')));
check('S4 flag stored on our last message (b2), customer message untouched', act_flag('b2').manual_unread_at > 0 && act_flag('b1').read === true, JSON.stringify([act_flag('b2'), act_flag('b1')]));
check('S4 badge is 3', JSON.stringify(badge()) === '["3"]', JSON.stringify(badge()));
await click(rowBtn('Bob', 'Mark as read'));
check('S4 Bob -> read, flag cleared in shared data', rowState('Bob').unread === false && !act_flag('b2').manual_unread_at, JSON.stringify(act_flag('b2')));
await unmount();

// ---------- S5: the OPEN conversation marked unread stays unread, also when opened again ----------
seed(); await mount();
await click(headerBtn('Mark as read')); await settle(4);
check('S5 marking the open conversation read moves on to the next unread one', openName() !== 'Alice' && rowState(openName()).unread === true, String(openName()));
await click(rowOf('Alice')); await settle(4);
check('S5 (setup) Alice is open and read', openName() === 'Alice' && rowState('Alice').unread === false);
const before = log.length;
await click(headerBtn('Mark as unread'));
await settle(8);
check('S5 header toggle marks the open conversation unread', rowState('Alice').unread === true && rowState('Alice').toggle === 'Mark as read', JSON.stringify(rowState('Alice')));
check('S5 it is NOT marked read again while still open', act_flag('a1').read === false && act_flag('a1').manual_unread_at > 0, JSON.stringify(act_flag('a1')));
check('S5 header now offers "Mark as read"', Boolean(headerBtn('Mark as read')));
check('S5 only one extra write (no loop)', log.length - before === 1, `extra writes=${log.length - before}`);
await click(rowOf('Bob'));
check('S5 opening another conversation: Alice stays unread in the list', openName() === 'Bob' && rowState('Alice').unread === true, JSON.stringify([openName(), rowState('Alice')]));
await click(rowOf('Alice')); await settle(4);
check('S5 opening Alice again keeps her unread (the flag stays)', rowState('Alice').unread === true && act_flag('a1').manual_unread_at > 0, JSON.stringify([rowState('Alice'), act_flag('a1')]));
await click(headerBtn('Mark as read')); await settle(4);
check('S5 header "Mark as read" reads it and clears the flag', rowState('Alice').unread === false && act_flag('a1').read === true && !act_flag('a1').manual_unread_at, JSON.stringify([rowState('Alice'), act_flag('a1')]));
await unmount();

// ---------- S6: badge ignores search / tabs ----------
seed(); await mount();
const search = document.querySelector('input[placeholder*="earch"]');
check('S6 search box found', Boolean(search));
if (search) {
  await setInput(search, 'Bob');
  check('S6 while searching "Bob" the badge still shows the real total (2)', JSON.stringify(badge()) === '["2"]', JSON.stringify(badge()) + ' rows=' + rows().length);
  await setInput(search, '');
}
await unmount();

// ---------- S7: a background tab or an unfocused window never reads anything either ----------
seed(); await mount();
await click(headerBtn('Mark as read')); await settle(4); // Alice open and read
const beforeHidden = log.length;
await setVisible(false);
await newInbound('c1', 'Are you there?'); await settle(6);
const newDoc = [...store.keys()].find((k) => store.get(k).description === 'Are you there?');
check('S7 a new message while the tab is hidden is unread', rowState('Alice').unread === true && store.get(newDoc).read !== true, JSON.stringify(rowState('Alice')));
await setVisible(true);
check('S7 ...and stays unread when the tab comes back (no auto-read on return)', rowState('Alice').unread === true && store.get(newDoc).read !== true && log.length === beforeHidden, JSON.stringify([rowState('Alice'), store.get(newDoc)]));
await setFocus(false); await setFocus(true);
check('S7 ...nor when the window is focused again', rowState('Alice').unread === true && log.length === beforeHidden, JSON.stringify(rowState('Alice')));
await unmount();

// ---------- S8: read-only user (shared writes are rejected) ----------
seed(); control.denyUpdates = true; await mount();
check('S8 read-only: Carol unread', rowState('Carol').unread === true);
await click(rowBtn('Bob', 'Mark as unread'));
check('S8 read-only: Bob still becomes unread on this device', rowState('Bob').unread === true, JSON.stringify(rowState('Bob')));
check('S8 ...and it is remembered locally', Boolean(JSON.parse(localStorage.getItem('nirantar_manual_unread_acc1') || '{}').c2), localStorage.getItem('nirantar_manual_unread_acc1'));
await unmount(); await mount();
check('S8 ...and survives a reload', rowState('Bob').unread === true, JSON.stringify(rowState('Bob')));
await click(rowBtn('Bob', 'Mark as read'));
check('S8 read-only: marking read works locally and clears the fallback', rowState('Bob').unread === false && !JSON.parse(localStorage.getItem('nirantar_manual_unread_acc1') || '{}').c2, localStorage.getItem('nirantar_manual_unread_acc1'));
await unmount();

// ---------- S9: teammate/other device marks unread while this device holds an old receipt ----------
seed(); await mount();
await click(rowBtn('Carol', 'Mark as read')); await settle(4);
check('S9 marking Carol read stores a receipt', rowState('Carol').unread === false && receipts().c3 > 0);
await click(rowOf('Bob')); await settle(4);
await act(async () => { await mock.setDoc(mock.doc({}, 'Activity', 'c1m'), { read: false, manual_unread_at: Date.now() + 5000 }, { merge: true }); });
await settle(6);
check('S9 a teammate marking Carol unread shows here despite the old local receipt', rowState('Carol').unread === true, JSON.stringify(rowState('Carol')));
await unmount();

// ---------- S10: bulk ----------
seed(); await mount();
const boxes = (n) => rowOf(n).querySelector('input[type=checkbox]');
await click(boxes('Alice')); await click(boxes('Bob'));
check('S10 bulk bar appears with 2 selected', /2 selected/i.test(document.body.textContent));
await click(bulkBtn('Mark as Unread')); await settle(4);
check('S10 bulk mark unread: Alice and Bob both unread', rowState('Alice').unread && rowState('Bob').unread, JSON.stringify(summary()));
check('S10 selection cleared afterwards', !/Selected/.test(document.body.textContent));
await click(boxes('Alice')); await click(boxes('Bob')); await click(bulkBtn('Mark as Read')); await settle(4);
check('S10 bulk mark read: both read, flags cleared', !rowState('Alice').unread && !rowState('Bob').unread && !act_flag('a1').manual_unread_at && !act_flag('b2').manual_unread_at, JSON.stringify([summary(), act_flag('a1'), act_flag('b2')]));
await unmount();

// ---------- S11..S18: GoHighLevel-style behaviour ----------
const addActivity = (doc) => act(async () => { await mock.addDoc(mock.collection({}, 'Activity'), { sub_account_id: 'acc1', created_date: iso(Date.now()), ...doc }); });
const countLabel = (name) => rowOf(name)?.querySelector('[data-unread-count]')?.textContent.trim() || null;

// S11: calls - only a missed inbound call leaves the conversation unread
seed(); await mount();
await addActivity({ contact_id: 'c2', type: 'call', direction: 'inbound', status: 'completed', title: 'Inbound call from Bob', description: 'Duration: 2m', from_number: '+9198', to_number: '+1555' }); await settle(6);
check('S11 an ANSWERED inbound call does not make Bob unread', rowState('Bob').unread === false, JSON.stringify(rowState('Bob')));
await addActivity({ contact_id: 'c2', type: 'call', direction: 'inbound', status: 'missed', title: 'Inbound call from Bob', description: '', from_number: '+9198', to_number: '+1555' }); await settle(6);
check('S11 a MISSED inbound call makes Bob unread', rowState('Bob').unread === true, JSON.stringify(rowState('Bob')));
await unmount();

// S12: the number of waiting messages is shown on the conversation
seed(); await mount();
await newInbound('c3', 'Hello?'); await newInbound('c3', 'Anyone??'); await settle(6);
check('S12 Carol shows how many messages are waiting (3)', countLabel('Carol') === '3', String(countLabel('Carol')));
check('S12 a single waiting message shows the badge "1" (like "3" for three)', countLabel('Alice') === '1' && rowState('Alice').unread === true, String(countLabel('Alice')));
check('S12 a read conversation shows no badge', countLabel('Bob') === null && rowState('Bob').unread === false, String(countLabel('Bob')));
await unmount();

// S12b: unread count badge - 1 unread -> "1"; marked unread by hand -> "1"; 3 unread -> "3"; read -> none.
// The badge sits in the fixed right column under the time, and the preview truncates before it.
seed(); await mount();
check('S12b 1 unread message: badge "1" (Alice)', countLabel('Alice') === '1', String(countLabel('Alice')));
check('S12b read conversation: no badge (Bob)', countLabel('Bob') === null, String(countLabel('Bob')));
await click(rowBtn('Bob', 'Mark as unread'));
check('S12b manually marked unread with no counted unread messages: badge "1" (Bob)', rowState('Bob').unread === true && countLabel('Bob') === '1', JSON.stringify([rowState('Bob'), countLabel('Bob')]));
await click(rowBtn('Bob', 'Mark as read'));
check('S12b ...and marked read again: no badge', rowState('Bob').unread === false && countLabel('Bob') === null, String(countLabel('Bob')));
await newInbound('c3', 'Second'); await newInbound('c3', 'Third'); await settle(6);
check('S12b 3 unread messages: badge "3" (Carol)', countLabel('Carol') === '3', String(countLabel('Carol')));
const meta = rowOf('Carol')?.querySelector('[data-row-meta]');
const preview = rowOf('Carol')?.querySelector('[data-row-preview]');
check('S12b the badge is in the fixed right column under the time, outside the truncating preview',
  Boolean(meta && preview) && meta.contains(rowOf('Carol').querySelector('[data-unread-count]')) && !preview.parentElement.contains(meta)
    && meta.className.includes('shrink-0') && /w-\[/.test(meta.className) && preview.className.includes('truncate') && preview.className.includes('min-w-0')
    && meta.firstElementChild?.textContent.trim().length > 0,
  meta?.outerHTML?.slice(0, 300));
await unmount();

// S13 + S14: the Unread tab keeps an opened conversation until it is marked read; "Mark all as read"
seed(); await mount();
await click(tabBtn('Unread')); await settle(4);
check('S13 Unread tab lists the two unread conversations', rows().length === 2 && !!rowOf('Alice') && !!rowOf('Carol'), String(rows().map((r) => r.textContent.slice(0, 10))));
await click(rowOf('Carol')); await settle(4);
check('S13 opening Carol keeps her in the Unread list, still unread', !!rowOf('Carol') && rowState('Carol').unread === true && rows().length === 2, JSON.stringify(summary()));
check('S13 ...with her chat open', chatName() === 'Carol' && openName() === 'Carol', String(chatName()));
await click(headerBtn('Mark as read')); await settle(4);
check('S13 "Mark as read" takes her off the Unread list and opens the remaining unread one (Alice)', !rowOf('Carol') && rows().length === 1 && !!rowOf('Alice') && chatName() === 'Alice', String(rows().map((r) => r.textContent.slice(0, 10))) + ' chat=' + chatName());
const markAll = [...document.querySelectorAll('button')].find((b) => /mark all as read/i.test(b.textContent));
check('S14 the Unread tab offers "Mark all as read"', !!markAll);
await click(markAll); await settle(6);
check('S14 pressing it reads everything (Firestore flags set, badge cleared)', JSON.stringify(badge()) === '[]' && act_flag('a1').read === true && act_flag('c1m').read === true, JSON.stringify([badge(), act_flag('a1').read, act_flag('c1m').read]));
await unmount();

// S15: unread total in the browser tab title
document.title = 'Conversations';
seed(); await mount();
check('S15 tab title shows the unread total', document.title === '(2) Conversations', document.title);
await click(rowOf('Alice')); await click(rowOf('Carol')); await settle(4);
check('S15 ...opening conversations does not change it', document.title === '(2) Conversations', document.title);
await click(headerBtn('Mark as read')); await settle(4);
check('S15 ...marking one read does', document.title === '(1) Conversations', document.title);
await unmount();
check('S15 the title is restored when leaving the page', document.title === 'Conversations', document.title);

// S16: a computer with a clock far in the FUTURE must not hide new messages (receipts are message times)
seed(); control.denyUpdates = true; await mount(); // read-only person: only this device remembers
const realNow = Date.now; Date.now = () => realNow() + 10 * 365 * 86400_000;
await click(headerBtn('Mark as read')); await settle(4);
Date.now = realNow;
await click(rowOf('Bob')); await settle(4);
check('S16 (setup) Alice was read on this device', rowState('Alice').unread === false, JSON.stringify(rowState('Alice')));
await newInbound('c1', 'One more thing'); await settle(6);
check('S16 a new message after reading shows as unread even though this clock was 10 years ahead', rowState('Alice').unread === true, JSON.stringify([rowState('Alice'), localStorage.getItem('nirantar_read_receipts_acc1')]));
control.denyUpdates = false;
await unmount();

// S17: two tabs of the same browser stay in step
seed(); await mount();
const rcpt = receipts(); rcpt.c3 = t0 + 5000;
localStorage.setItem('nirantar_read_receipts_acc1', JSON.stringify(rcpt));
await act(async () => { window.dispatchEvent(new window.StorageEvent('storage', { key: 'nirantar_read_receipts_acc1' })); }); await settle(4);
check('S17 reading Carol in another tab marks her read here too', rowState('Carol').unread === false, JSON.stringify(rowState('Carol')));
await unmount();

// S18: a workflow / bulk auto-reply is not a person reading the message
seed(); await mount();
await addActivity({ contact_id: 'c3', type: 'sms', direction: 'outbound', automated: true, title: 'SMS Sent', description: 'Thanks! We will reply shortly.', from_number: '+1555', to_number: '+9198' }); await settle(6);
check('S18 an automated reply leaves Carol\'s message unread', rowState('Carol').unread === true, JSON.stringify(rowState('Carol')));
await addActivity({ contact_id: 'c3', type: 'sms', direction: 'outbound', title: 'SMS Sent', description: 'Hi Carol, we open at 9.', from_number: '+1555', to_number: '+9198' }); await settle(6);
check('S18 a real reply from a person (e.g. a teammate) marks it read', rowState('Carol').unread === false, JSON.stringify(rowState('Carol')));
await unmount();

// ---------- S20: the personal preference "Mark conversations as read when I open them" (off by default) ----------
seed(); await mount();
await click(pageTab('Settings')); await settle(4);
const prefSwitch = () => document.getElementById('conv-mark-read-on-open');
check('S20 Settings offers "Mark conversations as read when I open them", OFF by default', Boolean(prefSwitch()) && prefSwitch().getAttribute('aria-checked') === 'false' && /Mark conversations as read when I open them/.test(document.body.textContent), prefSwitch()?.outerHTML);
await click(prefSwitch()); await settle(4);
check('S20 switching it on saves it to the person\'s own profile (Users/u1.conversation_prefs)', store.get('Users/u1').conversation_prefs?.mark_read_on_open === true && prefSwitch()?.getAttribute('aria-checked') === 'true', JSON.stringify(store.get('Users/u1')));
await click(pageTab('Inbox')); await settle(4);
check('S20 with it on, the conversation the page opened by itself is still unread (nobody clicked it)', openName() === 'Alice' && rowState('Alice').unread === true && act_flag('a1').read !== true, JSON.stringify(rowState('Alice')));
await click(rowOf('Carol')); await settle(4);
check('S20 ...and clicking a conversation marks it read', rowState('Carol').unread === false && act_flag('c1m').read === true, JSON.stringify([rowState('Carol'), act_flag('c1m')]));
await click(pageTab('Settings')); await settle(4);
await click(prefSwitch()); await settle(4);
check('S20 switching it off again is saved', store.get('Users/u1').conversation_prefs?.mark_read_on_open === false && prefSwitch()?.getAttribute('aria-checked') === 'false', JSON.stringify(store.get('Users/u1')));
await click(pageTab('Inbox')); await settle(4);
await click(rowOf('Alice')); await settle(4);
check('S20 off: clicking leaves the conversation unread', rowState('Alice').unread === true && act_flag('a1').read !== true, JSON.stringify(rowState('Alice')));
await unmount();

// ---------- S21: keyboard - Shift+I reads, Shift+U unreads the open conversation; never while typing ----------
seed(); await mount();
await pressKey(document.body, 'I');
check('S21 Shift+I marks the open conversation read', rowState('Alice').unread === false && act_flag('a1').read === true, JSON.stringify(rowState('Alice')));
check('S21 ...and moves on to the next unread conversation', openName() === 'Carol', String(openName()));
await click(rowOf('Alice')); await settle(4);
await pressKey(document.body, 'U');
check('S21 Shift+U marks it unread again', rowState('Alice').unread === true && act_flag('a1').manual_unread_at > 0, JSON.stringify([rowState('Alice'), act_flag('a1')]));
await pressKey(composerBox(), 'I');
check('S21 typing a capital I in the composer does nothing', rowState('Alice').unread === true, JSON.stringify(rowState('Alice')));
await pressKey(document.body, 'I', { ctrlKey: true });
check('S21 Ctrl+Shift+I (browser developer tools) does nothing', rowState('Alice').unread === true, JSON.stringify(rowState('Alice')));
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
