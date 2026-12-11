/**
 * Integration test: the Conversations inbox of a LARGE sub-account, mounted for real in jsdom against the in-memory
 * Firebase fake (firebase-mock.js counts every document read).
 *   A  5,000 imported contacts, each with a "Contact created" activity, and a few real conversations
 *   B  a bulk campaign wrote 1,700 outbound messages after customers had written, one conversation has 450 messages
 *   C  700 pending manual actions
 * Opening the screens must read bounded amounts, list the right conversations, show whole threads, and reach everything
 * else by searching, by link, or by loading more. Opening a conversation still never marks it read.
 * Deleting a conversation is a SERVER job (functions/src/conversations/deleteJob.js through server-jobs-bridge.mjs): the
 * browser deletes nothing itself, the job finishes after the page is closed, and it deletes exactly what the inbox
 * reads for that conversation (allThreadMessageIds).
 * Run: node tests/integration/conversations-large.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/conversations', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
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
console.error = (...a) => { errors.push(String(a[0]).slice(0, 300)); };
console.warn = () => {};

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })).concat({ find: /^@\/lib\/callable$/, replacement: fileURLToPath(new URL('./callable-mock.js', import.meta.url)) }),
    { find: /^sonner$/, replacement: here('./sonner-mock.js') },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { MemoryRouter, Routes, Route } = await import('react-router-dom');
const mock = await server.ssrLoadModule(FIREBASE);
// Bulk jobs and Bulk Actions are VPS only (Firebase is sign-in only): the in-memory server answers through a fake VPS API
const { backendEnv: vpsBackendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv: vpsEffectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
const { installVpsFakeApi } = await import('./vps-fake-api.mjs');
installVpsFakeApi({ mock, backendEnv: vpsBackendEnv, effectiveEnv: vpsEffectiveEnv, accounts: [] });
const { installStoreApi } = await import('./store-api.mjs');
installStoreApi({ mock, auth: (await server.ssrLoadModule('/src/lib/firebase.js')).auth }); // Firebase-zero: contact / tag / phone reads of the VPS
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
const { default: Conversations } = await server.ssrLoadModule('/src/pages/account/Conversations.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { forgetContactCount } = await server.ssrLoadModule('/src/lib/contactsData.js');
const h = React.createElement;
const { store, log, reads } = mock;
// a connected phone number, so the composer opens on SMS (without one it starts on Email)
mock.callables.getTwilioNumbers = () => ({ assigned: ['+18005550100'], defaultNumber: '+18005550100' });

const results = [];
const check = (name, ok, detail = '') => { results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : String(detail)]); };
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
/** Waits until `cond` holds (at most ~6 s). */
const until = async (cond) => { for (let i = 0; i < 120 && !cond(); i++) await settle(3); return cond(); };
const click = async (el, n = 6) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(n); };
const typeInto = async (input, value, proto = w.HTMLInputElement) => {
  await act(async () => { Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(input, value); input.dispatchEvent(new w.Event('input', { bubbles: true })); });
  await settle(24); // the search waits for the person to stop typing
};
const pick = async (select, value) => {
  await act(async () => { Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype, 'value').set.call(select, value); select.dispatchEvent(new w.Event('change', { bubbles: true })); });
  await settle(4);
};

const t0 = Date.parse('2026-11-01T08:00:00.000Z');
const iso = (sec) => new Date(t0 + sec * 1000).toISOString();
const phoneOf = (i) => `+9198${String(10000000 + i)}`;
const name = (i) => `Person${String(i).padStart(4, '0')}`;
const contact = (i, extra = {}) => store.set(`Contact/k${String(i).padStart(4, '0')}`, { sub_account_id: 'acc1', first_name: name(i), last_name: 'Import', phone: phoneOf(i), email: `person${i}@example.com`, created_date: iso(i), ...extra });
const kid = (i) => `k${String(i).padStart(4, '0')}`;
const sms = (id, i, dir, text, sec, extra = {}) => store.set(`Activity/${id}`, {
  sub_account_id: 'acc1', contact_id: i === null ? null : kid(i), contact_name: i === null ? '' : `${name(i)} Import`, type: 'sms', direction: dir, title: dir === 'inbound' ? 'SMS Received' : 'SMS Sent', description: text,
  from_number: dir === 'inbound' ? phoneOf(i ?? 0) : '+15550001111', to_number: dir === 'inbound' ? '+15550001111' : phoneOf(i ?? 0), created_date: iso(sec), ...extra,
});
const imported = (n) => {
  store.clear(); log.length = 0; localStorage.clear(); forgetContactCount();
  // These scenarios start on the Recent tab (the page opens on Unread by default: conversations-ux.integration.mjs).
  sessionStorage.setItem('inasuitcase_inbox_tab', 'Recent');
  store.set('Users/u1', { display_name: 'Agent', email: 'agent@example.com' });
  for (let i = 0; i < n; i++) {
    contact(i);
    store.set(`Activity/contact_created_${kid(i)}`, { sub_account_id: 'acc1', contact_id: kid(i), type: 'contact', title: 'Contact created', created_date: iso(i) });
  }
  // another sub-account's data must never show up
  store.set('Contact/other', { sub_account_id: 'acc2', first_name: 'Stranger', phone: '+10000000', created_date: iso(1) });
  store.set('Activity/other', { sub_account_id: 'acc2', contact_id: 'other', type: 'sms', direction: 'inbound', description: 'not yours', created_date: iso(999999) });
};

let root;
const mount = async (url = '/account/acc1/conversations') => {
  document.body.innerHTML = '<div id="root"></div>';
  reads.docs = 0; reads.byColl = {}; reads.largest = 0;
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [url] }, h(Routes, null, h(Route, { path: '/account/:accountId/conversations', element: h(Conversations) })), h(ConfirmHost))); });
  await settle(10);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const rows = () => [...document.querySelectorAll('[data-conversation-row]')];
const rowOf = (n) => rows().find((r) => r.textContent.includes(n));
const names = () => rows().map((r) => (r.textContent.match(/Person\d{4}/) || [r.getAttribute('aria-label')])[0]);
const inboxCount = () => parseInt(document.querySelector('h2 span.tabular-nums')?.textContent || '', 10); // "1503+" while there are older ones
const tabBtn = (label) => [...document.querySelectorAll('[role="radiogroup"] [role="radio"]')].find((b) => b.textContent.trim().startsWith(label));
const pageTab = (label) => [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.trim().startsWith(label));
const btn = (label) => [...document.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const searchBox = () => document.querySelector('input[aria-label="Search conversations"]');
const bubbles = () => [...document.querySelectorAll('[data-message-menu]')].length;
const openName = () => (rows().find((r) => r.dataset.selected === 'true')?.textContent.match(/Person\d{4}/) || [null])[0];
const chatText = () => document.body.textContent;
const chatHeader = () => [...document.querySelectorAll('h2')].map((x) => x.textContent).join(' ');
const unreadBadge = () => Number(pageTab('Inbox')?.querySelector('span')?.textContent.trim() || 0);

// ------------------------------------------------------------------------------------------------------------------
// A. 5,000 imported contacts, 5,000 "Contact created" activities, 20 conversations
// ------------------------------------------------------------------------------------------------------------------
imported(5000);
for (let c = 0; c < 20; c++) {
  sms(`in${c}`, 100 + c, 'inbound', `Question ${c}`, 100000 + c * 10);
  if (c % 2) sms(`out${c}`, 100 + c, 'outbound', `Answer ${c}`, 100000 + c * 10 + 5);
}
contact(110, { company: 'Acme Ltd' }); contact(3000, { company: 'Acme Ltd' }); // colleagues, one of them without messages
sms('lone', null, 'inbound', 'Who is this?', 99000, { from_number: '+447700900123' });         // a number nobody saved
sms('early', null, 'outbound', 'Voice call before they were a contact', 98000, { to_number: phoneOf(4000) }); // ...whose number IS contact 4000
await mount();
await until(() => rows().length === 22 && rowOf('Person4000'));

check('A lists the 20 conversations, the unsaved number and the number of a contact - no other contact', rows().length === 22 && inboxCount() === 22, `${rows().length} rows, ${inboxCount()}`);
check('A newest conversation first, with the contact\'s name', names()[0] === 'Person0119', names().slice(0, 3));
check('A a number without a contact has its own row', Boolean(rowOf('+447700900123')), rows().map((r) => r.textContent.slice(0, 25)).join(' | '));
check('A a message saved without a contact shows under the contact that has its number', Boolean(rowOf('Person4000')), names().join(','));
check('A the newest conversation is opened and stays unread; nothing is written', openName() === 'Person0118' || openName() === 'Person0119', openName());
check('A nothing is marked read by opening', log.length === 0 && ![...store.keys()].some((k) => k.startsWith('ConversationState/')), JSON.stringify(log.slice(0, 2)));
check('A unread badge counts the customers without an answer (10) and the unsaved number', unreadBadge() === 11, unreadBadge());
check('A reads few contacts: the newest 50 for pickers and the ones the messages name (never 5,000)', reads.byColl.Contact <= 110, reads.byColl.Contact);
check('A reads only messages from Activity (never the 5,000 "Contact created" entries)', reads.byColl.Activity <= 400, reads.byColl.Activity);
check('A no single query returned more than 100 documents', reads.largest <= 100, reads.largest);
check('A everything fits: no "Load older conversations"', !document.querySelector('[data-load-older]'));

await click(tabBtn('All'));
check('A the All tab lists conversations, not thousands of contacts', rows().length === 22, rows().length);
await click(tabBtn('Unread'));
check('A the Unread tab lists the 11 unread conversations', rows().length === 11 && inboxCount() === 11, rows().length);
await click(tabBtn('Recent'));

reads.docs = 0; reads.byColl = {}; reads.largest = 0;
await typeInto(searchBox(), 'person3456');
await until(() => Boolean(rowOf('Person3456')));
check('A the search box finds a contact with no conversation (server search)', rows().length === 1 && Boolean(rowOf('Person3456')), names().join(','));
check('A ...reading only what matches', (reads.byColl.Contact || 0) <= 60, reads.byColl.Contact);
await click(rowOf('Person3456'));
check('A ...and it opens, ready to write to', /Person3456/.test(chatHeader()) && /No Messages Yet/.test(chatText()), chatHeader());
await typeInto(searchBox(), '');
check('A clearing the search lists the conversations again', rows().length === 22, rows().length);
const sentTo = [];
mock.callables.sendSms = (p) => { sentTo.push(p); return { success: true, sid: 'SM1' }; };
await typeInto(document.querySelector('textarea[aria-label="Message"]'), 'Hello there', w.HTMLTextAreaElement);
await click(btn('Send'));
check('A a message to them goes to that contact', sentTo.length === 1 && sentTo[0].contactId === kid(3456) && sentTo[0].to === phoneOf(3456), JSON.stringify(sentTo));

await typeInto(searchBox(), phoneOf(2222));
check('A searching a phone number finds its contact', rows().length === 1 && Boolean(rowOf('Person2222')), names().join(','));
await typeInto(searchBox(), '');

// live: a message from a contact that is not loaded
reads.docs = 0; reads.byColl = {}; reads.largest = 0;
await act(async () => { await mock.addDoc(mock.collection({}, 'Activity'), { sub_account_id: 'acc1', contact_id: kid(77), type: 'whatsapp', direction: 'inbound', title: 'WhatsApp Received', description: 'Fresh message', created_date: iso(200000), from_number: `whatsapp:${phoneOf(77)}`, to_number: '+1555' }); });
await until(() => names()[0] === 'Person0077');
check('A a new message from any contact appears at the top with the contact\'s name', names()[0] === 'Person0077' && /Fresh message/.test(rows()[0].textContent) && rows()[0].dataset.unread === 'true', names().slice(0, 2));
check('A ...after reading one contact, not the list again', (reads.byColl.Contact || 0) <= 2, reads.byColl.Contact);
await unmount();

// the other tabs of the page
await mount();
await until(() => Boolean(rowOf('Person0110')));
reads.docs = 0; reads.byColl = {}; reads.largest = 0;
await click(rowOf('Person0110'));
// The contact's business is the rail's Associations panel now (GHL "Manage associations": the contact's company,
// read for this one contact on the server); the old context-panel "Business" tab with its colleagues list is gone.
const railButton = document.querySelector('button[data-rail="associations"]');
check('A the right rail offers Associations (the contact\'s business)', Boolean(railButton));
if (railButton) await click(railButton, 40);
check('A ...opening it shows the Associations panel', railButton?.getAttribute('aria-pressed') === 'true' && /Associations/.test(document.body.textContent), document.body.textContent.slice(-300));
check('A ...reading only this contact, not the list', (reads.byColl.Contact || 0) <= 10, reads.byColl.Contact);
check('A ...colleagues are not listed as conversations', !rowOf('Person3000'));
await click(pageTab('Business'), 12);
check('A the Business tab lists the businesses of the inbox\'s contacts and says so', /Acme Ltd/.test(document.body.textContent) && /Search to find any other business/.test(document.body.textContent));
await click(pageTab('Analytics'), 12);
check('A Analytics counts every contact without reading them', /Total Contacts\s*5,?000/.test(document.body.textContent.replace(/\s+/g, ' ')) && !/cover the newest/.test(document.body.textContent), document.body.textContent.slice(0, 600));
check('A none of these tabs read a large list', reads.largest <= 100, reads.largest);
await unmount();

// deep links
await mount(`/account/acc1/conversations?contactId=${kid(4567)}`);
await until(() => /Person4567/.test(chatHeader()));
check('A a link to a contact without messages opens it', /Person4567/.test(chatHeader()), chatHeader());
await click(rowOf('Person0110'));
await act(async () => { await mock.addDoc(mock.collection({}, 'Activity'), { sub_account_id: 'acc1', contact_id: kid(78), type: 'sms', direction: 'inbound', description: 'Another', created_date: iso(200100), from_number: phoneOf(78), to_number: '+1555' }); });
await until(() => Boolean(rowOf('Person0078')));
check('A ...once: a new message does not pull the person back to it', /Person0110/.test(chatHeader()), chatHeader());
await unmount();
await mount('/account/acc1/conversations?contact=nobody');
await until(() => Boolean(openName()));
check('A a link to a contact that does not exist falls back to the newest conversation', openName() === 'Person0078', openName());

// New Conversation
await click(btn('New Conversation'));
const modalSearch = () => document.querySelector('[role="dialog"] input');
const modalRows = () => [...document.querySelectorAll('[role="dialog"] button')].filter((b) => /Person\d{4}/.test(b.textContent));
check('A New Conversation starts with the newest contacts', modalRows().length === 50 && /Person4999/.test(modalRows()[0].textContent), modalRows().length);
await typeInto(modalSearch(), 'Person1234');
check('A ...and finds any other by typing', modalRows().length === 1, modalRows().length);
await click(modalRows()[0]);
check('A ...which opens', /Person1234/.test(chatHeader()), chatHeader());
await unmount();

// ------------------------------------------------------------------------------------------------------------------
// B. a campaign of 1,700 messages on top of older conversations
// ------------------------------------------------------------------------------------------------------------------
imported(2500);
// k0001: 450 messages long before everything else
for (let i = 0; i < 450; i++) sms(`long${i}`, 1, i % 2 ? 'outbound' : 'inbound', `Long message ${i}.`, 1000 + i);
// customers who wrote before the campaign: 2 unread, 1 answered (by a colleague elsewhere: no read flag)
sms('w2', 2, 'inbound', 'Are you open?', 5000);
sms('w3', 3, 'inbound', 'Price please', 5010);
sms('w4', 4, 'inbound', 'Thanks!', 5020); sms('w4r', 4, 'outbound', 'You are welcome', 5030);
sms('w5', 5, 'outbound', 'Old note to a customer', 4000); // outbound only, before the campaign
// two customers who wrote before it and got the campaign too: one had been answered, one had not
sms('w1000', 1000, 'inbound', 'Can I order two?', 6000); sms('w1000r', 1000, 'outbound', 'Yes, done', 6010);
sms('w1100', 1100, 'inbound', 'Is it in stock?', 6100);
for (let i = 0; i < 1700; i++) sms(`camp${i}`, 500 + i, 'outbound', 'Sale this week', 10000 + i, { automated: true });
const starredAt = { sub_account_id: 'acc1', contact_id: kid(5), starred_by: ['u1'], updated_at: iso(20000) };
store.set(`ConversationState/acc1_${kid(5)}`, starredAt);
await mount();
await until(() => names()[0] === 'Person2199' && document.querySelector('[data-load-older], button') && inboxCount() >= 1500);
await settle(20);
check('B the inbox holds the newest messages and the customers who wrote before the campaign', inboxCount() >= 1503 && inboxCount() <= 1505, inboxCount());
check('B it draws 60 rows, not 1,500', rows().length === 60, rows().length);
check('B the largest read is the 1,500 message window', reads.largest === 1500, reads.largest);
check('B contacts are only the ones those messages name', reads.byColl.Contact <= 1600, reads.byColl.Contact);
check('B the unread badge counts the three unanswered customers, not the answered ones (their answers are read too)', unreadBadge() === 3, unreadBadge());
await click(btn('Show 60 more'));
check('B "Show more" draws the next rows', rows().length === 120, rows().length);

await click(tabBtn('Unread'));
check('B the Unread tab still lists the customers the campaign buried', names().join() === 'Person1100,Person0003,Person0002', names().join());
await click(tabBtn('Starred'));
await until(() => /Old note to a customer/.test(rows()[0]?.textContent || ''));
check('B the Starred tab shows a starred conversation from before the window, with its last message', names().join() === 'Person0005' && /Old note to a customer/.test(rows()[0].textContent), rows().map((r) => r.textContent).join());
await click(tabBtn('Recent'));

// the whole history of a long conversation
await typeInto(searchBox(), 'Person0001');
await until(() => Boolean(rowOf('Person0001')));
check('B search reaches a conversation far outside the window', Boolean(rowOf('Person0001')), names().join());
reads.docs = 0; reads.byColl = {}; reads.largest = 0;
await click(rowOf('Person0001'));
await until(() => bubbles() === 200);
check('B opening it shows its newest 200 messages', bubbles() === 200 && /Long message 449\./.test(chatText()) && /Long message 250\./.test(chatText()) && !/Long message 249\./.test(chatText()), bubbles());
check('B ...reading only those', reads.largest <= 200 && reads.byColl.Activity <= 450, `${reads.largest} / ${reads.byColl.Activity}`);
check('B ...and it is the unread tail that decides: last message is ours, so it is read', rowOf('Person0001').dataset.unread === 'false');
await click(document.querySelector('[data-load-older-messages]'));
await until(() => bubbles() === 400);
check('B "Load older messages" shows 400', bubbles() === 400, bubbles());
await click(document.querySelector('[data-load-older-messages]'));
await until(() => bubbles() === 450);
check('B ...then all 450, and the button goes', bubbles() === 450 && /Long message 0\./.test(chatText()) && !document.querySelector('[data-load-older-messages]'), bubbles());
await act(async () => { await mock.addDoc(mock.collection({}, 'Activity'), { sub_account_id: 'acc1', contact_id: kid(1), type: 'sms', direction: 'inbound', description: 'I am back', created_date: iso(90000), from_number: phoneOf(1), to_number: '+1555' }); });
await until(() => /I am back/.test(chatText()));
check('B the open conversation is live', bubbles() === 451 && rowOf('Person0001').dataset.unread === 'true', bubbles());
await typeInto(searchBox(), '');
check('B ...and moved to the top of the inbox', names()[0] === 'Person0001', names()[0]);

// totals are counted by the server while not every message is loaded
await click(pageTab('Analytics'), 12);
const stat = (label) => Number((document.body.textContent.match(new RegExp(`${label}\\s*([\\d,]+)`)) || [])[1]?.replace(/,/g, ''));
const messagesSaved = (dir) => [...store.values()].filter((d) => d.sub_account_id === 'acc1' && d.type === 'sms' && d.direction === dir).length;
check('B Analytics: sent / received are the real totals, and it says what the rest covers', stat('Messages Sent') === messagesSaved('outbound') && stat('Messages Received') === messagesSaved('inbound') && /cover the newest/.test(document.body.textContent), `${stat('Messages Sent')} / ${stat('Messages Received')}`);
await click(pageTab('Inbox'), 12);

// older conversations
check('B the row of an old outbound-only conversation is not in the list yet', inboxCount() < 1700, inboxCount());
const scrollToEnd = async () => { for (let i = 0; i < 40 && btn('Show 60 more'); i++) await click(btn('Show 60 more'), 1); const last = [...document.querySelectorAll('button')].find((b) => /^Show \d+ more$/.test(b.textContent.trim())); if (last) await click(last, 1); };
await scrollToEnd();
check('B the end of the list offers "Load older conversations"', Boolean(document.querySelector('[data-load-older]')));
reads.docs = 0; reads.byColl = {}; reads.largest = 0;
await click(document.querySelector('[data-load-older]'));
await until(() => inboxCount() >= 1705);
check('B it brings the rest of the campaign and everything before it', inboxCount() === 1705, inboxCount());
check('B ...in one page of at most 1,500', reads.largest <= 1500, reads.largest);
await settle(10);
await scrollToEnd();
check('B ...and then there is nothing older', !document.querySelector('[data-load-older]') && Boolean(rowOf('Person0005')), names().slice(-3));

// deleting a conversation deletes all of it, not only what is loaded
const { allThreadMessageIds } = await server.ssrLoadModule('/src/components/conversations/useInboxMessages.js');
store.set('Activity/nocontact', { sub_account_id: 'acc1', contact_id: null, type: 'call', direction: 'inbound', status: 'missed', from_number: phoneOf(1), to_number: '+1555', created_date: iso(10) });
const whole = await allThreadMessageIds('acc1', { contactIds: [kid(1)], numbers: [phoneOf(1)] });
check('B every message of a conversation is found to delete it: 451 and the missed call of its number, nothing else', whole.size === 452 && whole.has('nocontact') && !whole.has(`contact_created_${kid(1)}`), whole.size);
const { connectServerJobs } = await import('./server-jobs-bridge.mjs');
const serverJobs = connectServerJobs(mock, { uid: 'u1' });
const bulkCalls = [];
const realBulkJobs = mock.callables.bulkJobs;
mock.callables.bulkJobs = async (payload) => { bulkCalls.push(payload); return realBulkJobs(payload); };
const deleteRecords = () => [...store.entries()].filter(([k, v]) => k.startsWith('BulkAction/') && v.type === 'conversations_delete').map(([k, v]) => ({ id: k.slice(11), ...v }));
await click(tabBtn('Unread'));
await click(rowOf('Person0002'));
serverJobs.pause(); // look at it before the "server" runs it
await click(btn('Delete conversation'));
const confirmBtn = [...document.querySelectorAll('[role="alertdialog"] button, [data-confirm-host] button')].find((b) => b.textContent.trim() === 'Delete Conversation');
check('B (setup) deleting asks first', Boolean(confirmBtn));
if (confirmBtn) await click(confirmBtn, 20);
const delJob = deleteRecords()[0];
check('B deleting starts ONE server job naming the conversation (its contact records and number), the browser deletes nothing', bulkCalls.length === 1 && bulkCalls[0].action === 'conversation_delete_job' && bulkCalls[0].conversations?.[0]?.contactIds?.includes(kid(2)) && delJob?.runner === 'server' && delJob?.title === 'Delete 1 conversation' && store.has('Activity/w2'), JSON.stringify(bulkCalls[0]));
await unmount(); // the tab is closed before the server got to it
serverJobs.resume();
await act(async () => { await serverJobs.idle(); });
check('B the server finished it without the page: the messages are gone, the contact stays', !store.has('Activity/w2') && store.has(`Contact/${kid(2)}`) && store.get(`BulkAction/${delJob?.id}`)?.status === 'completed' && store.get(`BulkAction/${delJob?.id}`)?.stats?.deleted === 1, JSON.stringify(store.get(`BulkAction/${delJob?.id}`)?.stats));
await mount();
await click(tabBtn('Unread'));
check('B a deleted conversation leaves the inbox', !rowOf('Person0002'), names().join());
await unmount();
// The server deletes exactly what the inbox reads for a conversation (the 452 found above), in pages.
reads.largest = 0;
const big = await mock.callables.bulkJobs({ action: 'conversation_delete_job', accountId: 'acc1', conversations: [{ contactIds: [kid(1)], numbers: [phoneOf(1)] }] });
await act(async () => { await serverJobs.idle(); });
const bigRec = store.get(`BulkAction/${big.actionId}`);
check('B the server job deletes the same 452 messages, one page of at most 200 at a time', bigRec?.status === 'completed' && bigRec?.stats?.deleted === 452 && [...whole].every((id) => !store.has(`Activity/${id}`)) && store.has(`Activity/contact_created_${kid(1)}`) && reads.largest <= 200, `${bigRec?.stats?.deleted} / ${reads.largest}`);

// ------------------------------------------------------------------------------------------------------------------
// C. manual actions
// ------------------------------------------------------------------------------------------------------------------
imported(2500);
for (let i = 0; i < 700; i++) store.set(`Activity/task${String(i).padStart(3, '0')}`, { sub_account_id: 'acc1', contact_id: kid(i), contact_name: '', type: 'task', task_type: 'call', title: `Call ${i}`, status: 'pending', created_date: iso(i) });
for (let i = 0; i < 300; i++) store.set(`Activity/done${i}`, { sub_account_id: 'acc1', contact_id: kid(i), type: 'task', title: 'Done', status: 'completed', created_date: iso(i) });
await mount();
reads.docs = 0; reads.byColl = {}; reads.largest = 0;
await click(pageTab('Manual Actions'), 12);
const taskRows = () => [...document.querySelectorAll('tbody tr')];
await until(() => /Person0000 Import/.test(taskRows()[0]?.textContent || ''));
check('C lists the oldest pending actions with their contacts\' names (fetched by id)', taskRows().length === 10 && /Person0000 Import/.test(taskRows()[0].textContent) && /Person0009 Import/.test(taskRows()[9].textContent), taskRows().map((r) => r.textContent.slice(0, 20)).join(' | '));
check('C reads the contacts of the tasks on screen only', (reads.byColl.Contact || 0) <= 12, reads.byColl.Contact);
// the VPS answers every pending task at once (GET /activities?type=task&status=pending, up to 1,000): no "Load more"
check('C every pending action is there at once (700), no "Load more"', !btn('Load more') && /Showing 1.10 of 700(?!\d)/.test(document.body.textContent.replace(/\s+/g, ' ')), document.body.textContent.replace(/\s+/g, ' ').match(/.{0,60}700.{0,60}/)?.[0] || document.body.textContent.slice(-400));
reads.docs = 0; reads.byColl = {}; reads.largest = 0;
await click(btn('New Manual Action'), 12);
check('C the new-action dialog reads the newest contacts only', (reads.byColl.Contact || 0) <= 200, reads.byColl.Contact);
await typeInto(document.querySelector('[role="dialog"] input[aria-label="Search contacts"]'), 'Person0042');
const contactSelect = () => document.querySelector('[role="dialog"] select');
check('C ...and finds any contact by typing', [...contactSelect().options].some((o) => o.value === kid(42)), [...contactSelect().options].map((o) => o.textContent).slice(0, 3));
await pick(contactSelect(), kid(42));
await click(btn('Add Action'), 12);
const created = [...store.entries()].find(([k, d]) => k.startsWith('Activity/auto') && d.type === 'task');
check('C ...and the action is saved for that contact', created?.[1].contact_id === kid(42) && created[1].status === 'pending', JSON.stringify(created?.[1]));
await unmount();

const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? '\n      ' + d : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
const bad = errors.filter((e) => !/act\(|Future Flag|inside a test was not wrapped/i.test(e));
if (bad.length) console.log('console.error:', [...new Set(bad)].slice(0, 8));
await server.close(); process.exit(fails.length ? 1 : 0);
