/**
 * Conversations inbox UX, the owner's requests 5-8, on the REAL pages in jsdom (Firebase SDK faked by firebase-mock.js;
 * the VPS filter query played by filtered-conversations-mock.js):
 *   5  the inbox opens on Unread; ?tab= and ?contactId= links; the tab picked last is kept for the session
 *   6  the Filters drawer (type / operator / value rows, AND / OR, Apply / Cancel / Clear), chips with their own x and
 *      "Clear all", and conversations the server found joining the list
 *   7  the contact page's conversation panel: "Mark as read" / "Mark as unread" exactly like the inbox (shared flags,
 *      team receipt, this device's receipts that the inbox reads)
 *   8  the conversation header and the contact page header: full name, company / job title under it, no phone / email
 *
 * Part of `npm run test:pages`. Run from the project root: node tests/integration/conversations-ux.integration.mjs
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
console.warn = () => {};

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const MOCK = here('./firebase-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: MOCK })),
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
    { find: /^@\/components\/conversations\/useFilteredConversations$/, replacement: here('./filtered-conversations-mock.js') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { MemoryRouter, Routes, Route } = await import('react-router-dom');
const mock = await server.ssrLoadModule(MOCK);
const { default: Conversations } = await server.ssrLoadModule('/src/pages/account/Conversations.jsx');
const { default: ContactDetail } = await server.ssrLoadModule('/src/pages/account/ContactDetail.jsx');
console.log('modules loaded');
const h = React.createElement;
const { store, log, control } = mock;
const TAB_KEY = 'inasuitcase_inbox_tab';

// The contact page is VPS-only (Firebase for sign-in only, docs/vps/PARITY_CONTACTS.md): its contact and timeline come
// from the VPS API. This fake API answers from the same in-memory store the inbox reads, so both pages see one truth.
const docsOf = (coll, pred = () => true) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v })).filter(pred);
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
globalThis.fetch = async (url) => {
  const u = new URL(String(url), 'http://localhost');
  const m = u.pathname.match(/^\/v1\/accounts\/([^/]+)(\/.*)?$/);
  if (!m) return json({}, 404);
  const [, acc, rest = ''] = m;
  let c;
  if ((c = rest.match(/^\/contacts\/([^/]+)$/))) { const d = store.get(`Contact/${c[1]}`); return d ? json({ contact: { id: c[1], ...d } }) : json({ error: { code: 'not-found' } }, 404); }
  if ((c = rest.match(/^\/contacts\/([^/]+)\/activities$/))) return json({ activities: docsOf('Activity', (a) => a.sub_account_id === acc && a.contact_id === c[1]) });
  if (rest === '/activities') { const types = (u.searchParams.get('type') || '').split(',').filter(Boolean); const cid = u.searchParams.get('contact_id'); return json({ activities: docsOf('Activity', (a) => a.sub_account_id === acc && (!cid || a.contact_id === cid) && (!types.length || types.includes(a.type))) }); }
  return json({});
};
// Firebase-zero: the inbox's contact / tag / phone reads go to the VPS too; this answers them from the store (then the fake above)
const { installStoreApi } = await import('./store-api.mjs');
installStoreApi({ mock, auth: (await server.ssrLoadModule('/src/lib/firebase.js')).auth }); // Firebase-zero: contact / tag / phone reads of the VPS

const t0 = Date.now() - 3600_000;
const iso = (ms) => new Date(ms).toISOString();
const seed = () => {
  store.clear(); log.length = 0; control.denyUpdates = false; localStorage.clear(); sessionStorage.clear();
  delete globalThis.__fakeFilterMatches;
  store.set('Users/u1', { display_name: 'Agent', email: 'agent@example.com' });
  const contact = (id, first, phone, extra = {}) => store.set(`Contact/${id}`, { sub_account_id: 'acc1', first_name: first, last_name: 'T', phone, email: `${first.toLowerCase()}@x.com`, created_date: iso(t0), ...extra });
  contact('c1', 'Alice', '+919800000001', { tags: ['VIP'], assigned_to: 'u1', company: 'Acme Franchises Private Limited', job_title: 'Founder', status: 'customer', source: 'website' });
  contact('c2', 'Bob', '+919800000002', { tags: ['cold'], status: 'lead' });
  contact('c3', 'Carol', '+919800000003', { tags: [], status: 'lead', dnd_settings: { sms: true } });
  const act_ = (id, cid, dir, text, ms, extra = {}) => store.set(`Activity/${id}`, { sub_account_id: 'acc1', contact_id: cid, type: 'sms', direction: dir, title: dir === 'inbound' ? 'SMS Received' : 'SMS Sent', description: text, created_date: iso(ms), from_number: dir === 'inbound' ? '+9198' : '+1555', to_number: dir === 'inbound' ? '+1555' : '+9198', ...extra });
  act_('a1', 'c1', 'inbound', 'What is the franchise?', t0 + 3000);           // Alice: unread (newest)
  act_('b1', 'c2', 'inbound', 'Thanks for the info', t0 + 2000, { read: true });
  act_('b2', 'c2', 'outbound', 'You are welcome!', t0 + 2500);                  // Bob: read (we replied last)
  act_('c1m', 'c3', 'inbound', 'Opening hours?', t0 + 1000, { type: 'whatsapp' }); // Carol: unread, WhatsApp
};
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const click = async (el) => { await act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await settle(3); };
const pointerClick = async (el) => {
  await act(async () => {
    el.dispatchEvent(new window.PointerEvent ? new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }) : new window.MouseEvent('mousedown', { bubbles: true }));
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  });
  await settle(3);
};
const setSelect = async (el, value) => {
  const set = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
  await act(async () => { set.call(el, value); el.dispatchEvent(new window.Event('change', { bubbles: true })); });
  await settle(2);
};
const setInput = async (el, value) => {
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  await act(async () => { set.call(el, value); el.dispatchEvent(new window.Event('input', { bubbles: true })); });
  await settle(2);
};
let root;
const mount = async (url = '/account/acc1/conversations', path = '/account/:accountId/conversations', el = h(Conversations)) => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [url] }, h(Routes, null, h(Route, { path, element: el })))); });
  await settle(10);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const results = [];
const check = (name, cond, detail = '') => { results.push([cond ? 'PASS' : 'FAIL', name, cond ? '' : detail]); };

const names = () => [...document.querySelectorAll('[data-conversation-row]')].map((r) => (r.textContent.match(/Alice|Bob|Carol/) || ['?'])[0]);
const tabs = () => [...document.querySelectorAll('[role="radiogroup"] [role="radio"]')].filter((b) => /^(Unread|All|Recent|Starred)/.test(b.textContent.trim()));
const tabBtn = (label) => tabs().find((b) => b.textContent.trim().startsWith(label));
const activeTab = () => (tabs().find((b) => b.getAttribute('aria-checked') === 'true')?.textContent.trim().match(/^(Unread|All|Recent|Starred)/) || [null])[0];
const btn = (label) => [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent.trim() === label);
const chips = () => [...document.querySelectorAll('[data-filter-chip]')].map((c) => c.textContent.trim());
const drawer = () => document.querySelector('[data-conversation-filters]');
const openDrawer = async () => { await click(document.querySelector('[data-open-filters]')); await settle(3); };
const inDrawer = (sel) => drawer()?.querySelector(sel);
const drawerBtn = (label) => [...(drawer()?.querySelectorAll('button') || [])].find((b) => b.textContent.trim() === label);

// ---------- 5: opens on Unread ----------
seed(); await mount();
check('5.1 the tabs are Unread, All, Recent, Starred (GHL order)', JSON.stringify(tabs().map((b) => b.textContent.trim().replace(/\d+$/, ''))) === '["Unread","All","Recent","Starred"]', JSON.stringify(tabs().map((b) => b.textContent)));
check('5.2 the inbox opens on Unread', activeTab() === 'Unread', String(activeTab()));
check('5.3 ...listing only the unread conversations (Bob is read)', JSON.stringify(names()) === '["Alice","Carol"]', JSON.stringify(names()));
check('5.4 ...and opening the page remembers nothing', sessionStorage.getItem(TAB_KEY) === null);
await click(tabBtn('Recent'));
check('5.5 picking Recent shows every conversation', activeTab() === 'Recent' && names().length === 3, `${activeTab()} ${names()}`);
check('5.6 ...and is remembered for the session', sessionStorage.getItem(TAB_KEY) === 'Recent');
await unmount(); await mount();
check('5.7 coming back in the same session opens Recent again', activeTab() === 'Recent', String(activeTab()));
await unmount(); await mount('/account/acc1/conversations?tab=starred');
check('5.8 a ?tab=starred link opens Starred', activeTab() === 'Starred', String(activeTab()));
check('5.9 ...without changing the remembered tab', sessionStorage.getItem(TAB_KEY) === 'Recent');
await unmount(); sessionStorage.clear(); await mount('/account/acc1/conversations?contactId=c2');
check('5.10 a link to a read conversation (Bob) opens All with Bob listed and open', activeTab() === 'All' && names().includes('Bob') && document.querySelector('[data-conversation-row][data-selected="true"]')?.textContent.includes('Bob'), `${activeTab()} ${names()}`);
await unmount(); sessionStorage.clear(); await mount();
check('5.11 a new session opens on Unread again', activeTab() === 'Unread');
check('5.12 the first unread conversation is the one open', document.querySelector('[data-conversation-row][data-selected="true"]')?.textContent.includes('Alice'));

// ---------- 8: conversation header ----------
const header = () => document.querySelector('[data-contact-header]');
check('8.1 conversation header: full name on line 1', header()?.querySelector('h2')?.textContent.trim() === 'Alice T', header()?.textContent);
check('8.2 ...company and job title on line 2', header()?.querySelector('[data-contact-company]')?.textContent.trim() === 'Acme Franchises Private Limited · Founder', header()?.textContent);
check('8.3 ...no phone or email in the header', !/9800000001|alice@x\.com/.test(header()?.textContent || ''), header()?.textContent);
check('8.4 ...each line truncates on its own (no overlap at any width)', header()?.className.includes('min-w-0') && header()?.querySelector('h2')?.className.includes('truncate') && header()?.querySelector('[data-contact-company] span.truncate'));
check('8.5 conversation rows show the name only, not the company crowding it', !document.querySelector('[data-conversation-row]')?.textContent.includes('Acme'));
await click(tabBtn('All'));
const rowBob = [...document.querySelectorAll('[data-conversation-row]')].find((r) => r.textContent.includes('Bob'));
await click(rowBob);
check('8.6 a contact without a company: name only and an "Add Business" link, still no phone / email', header()?.querySelector('h2')?.textContent.trim() === 'Bob T' && !header()?.querySelector('[data-contact-company]') && /Add Business/.test(header()?.textContent) && !/9800000002|bob@x\.com/.test(header()?.textContent), header()?.textContent);

// ---------- 6: Filters drawer (Firestore sub-account: what is loaded is filtered here) ----------
await openDrawer();
check('6.1 the Filters button opens the "Filters" drawer with Clear, Cancel and Apply', drawer() && /Filters/.test(drawer().textContent) && drawerBtn('Clear') && drawerBtn('Cancel') && drawerBtn('Apply'));
const typeSel = (i = 1) => inDrawer(`select[aria-label="Filter type ${i}"]`);
const opSel = (i = 1) => inDrawer(`select[aria-label="Operator ${i}"]`);
const valueEl = (i = 1) => inDrawer(`[aria-label="Value of filter ${i}"]`);
const typeLabels = [...(typeSel()?.options || [])].map((o) => o.textContent);
check('6.2 filter types include GHL\'s and the contact fields', ['Assigned', 'Tag', 'Last Message Channel', 'Last Message Direction', 'Contact Type', 'Source', 'DND', 'Last Message Date', 'Contact Created'].every((t) => typeLabels.includes(t)), JSON.stringify(typeLabels));
await setSelect(typeSel(), 'tag');
check('6.3 the operator is Is / Is not', JSON.stringify([...opSel().options].map((o) => o.textContent)) === '["Is","Is not"]');
await setInput(valueEl(), 'vip');
await click(drawerBtn('Cancel')); await settle(3);
check('6.4 Cancel applies nothing', chips().length === 0 && names().length === 3, `${chips()} ${names()}`);
await openDrawer();
await setSelect(typeSel(), 'tag'); await setInput(valueEl(), 'vip');
await click(drawerBtn('Apply')); await settle(4);
check('6.5 Tag is vip (any case) -> only Alice', JSON.stringify(names()) === '["Alice"]', JSON.stringify(names()));
check('6.6 ...shown as a chip, and the Filters button counts it', JSON.stringify(chips()) === '["Tag is vip"]' && document.querySelector('[data-open-filters]')?.getAttribute('aria-label') === 'Filters, 1 applied', `${chips()} ${document.querySelector('[data-open-filters]')?.getAttribute('aria-label')}`);
await openDrawer();
check('6.7 the drawer shows what is applied', typeSel()?.value === 'tag' && valueEl()?.value === 'vip');
await click(drawerBtn('Add filter'));
await setSelect(inDrawer('select[aria-label="Join conditions with"]'), 'any');
await setSelect(typeSel(2), 'channel'); await setSelect(valueEl(2), 'whatsapp');
await click(drawerBtn('Apply')); await settle(4);
check('6.8 Tag is vip OR Last Message Channel is WhatsApp -> Alice and Carol', JSON.stringify(names().sort()) === '["Alice","Carol"]' && chips().length === 2, `${names()} ${chips()}`);
const chipX = (label) => [...document.querySelectorAll('[data-filter-chip] button')].find((b) => b.getAttribute('aria-label') === `Remove filter: ${label}`);
await click(chipX('Tag is vip'));
check('6.9 a chip\'s x removes only that condition', JSON.stringify(chips()) === '["Last Message Channel is WhatsApp"]' && JSON.stringify(names()) === '["Carol"]', `${chips()} ${names()}`);
await click(btn('Clear all'));
check('6.10 Clear all removes every filter', chips().length === 0 && names().length === 3 && !document.querySelector('[data-filter-chips]'));
await openDrawer();
await setSelect(typeSel(), 'assigned');
check('6.11 Assigned offers Me (logged-in user) and Unassigned', ['me', 'none'].every((v) => [...valueEl().options].some((o) => o.value === v)));
await setSelect(valueEl(), 'me');
await click(drawerBtn('Apply')); await settle(4);
check('6.12 Assigned is Me -> the signed-in user\'s conversations (Alice)', JSON.stringify(names()) === '["Alice"]' && JSON.stringify(chips()) === '["Assigned is Me"]', `${names()} ${chips()}`);
await openDrawer();
await setSelect(opSel(), 'is_not');
await click(drawerBtn('Apply')); await settle(4);
check('6.13 Assigned is not Me -> Bob and Carol', JSON.stringify(names().sort()) === '["Bob","Carol"]', JSON.stringify(names()));
await openDrawer();
await setSelect(typeSel(), 'dnd'); await setSelect(valueEl(), 'on');
await click(drawerBtn('Apply')); await settle(4);
check('6.14 DND is On -> Carol (SMS DND)', JSON.stringify(names()) === '["Carol"]', JSON.stringify(names()));
await openDrawer();
await setSelect(typeSel(), 'status'); await setSelect(valueEl(), 'lead');
await click(drawerBtn('Apply')); await settle(4);
check('6.15 Contact Type is Lead -> Bob and Carol', JSON.stringify(names().sort()) === '["Bob","Carol"]', JSON.stringify(names()));
await click(tabBtn('Unread'));
check('6.16 filters and tabs combine: Unread + Lead -> Carol', JSON.stringify(names()) === '["Carol"]', JSON.stringify(names()));
await openDrawer();
await click(drawerBtn('Clear')); await settle(3);
await click(drawerBtn('Cancel')); await settle(3);
check('6.17 the drawer\'s Clear removes every filter at once', chips().length === 0 && JSON.stringify(names().sort()) === '["Alice","Carol"]', `${chips()} ${names()}`);
await unmount();

// ---------- 6: a sub-account on the VPS - the server's matches join the list ----------
seed();
sessionStorage.setItem(TAB_KEY, 'All');
// The server says Bob matches (e.g. his tags changed on another device and this page holds the old ones), and there are more pages.
globalThis.__fakeFilterMatches = { keys: ['c2'], contacts: [], hasMore: true };
await mount();
await openDrawer();
await setSelect(typeSel(), 'tag'); await setInput(valueEl(), 'franchise-lead');
await click(drawerBtn('Apply')); await settle(4);
check('6.18 conversations the server found are listed', JSON.stringify(names()) === '["Bob"]', JSON.stringify(names()));
const lastCall = (globalThis.__filterHookCalls || []).at(-1);
check('6.19 ...the hook is asked with the applied filters and the signed-in uid', lastCall?.accountId === 'acc1' && lastCall?.filters?.conditions?.[0]?.value === 'franchise-lead' && lastCall?.myUid === 'u1', JSON.stringify(lastCall));
const more = document.querySelector('[data-load-more-matches]');
check('6.20 more server pages: "Load more matching conversations"', Boolean(more));
if (more) await click(more);
check('6.21 ...which asks the server for the next page', globalThis.__fakeFilterMatches.loadMoreCalls === 1);
await unmount();
delete globalThis.__fakeFilterMatches;

// ---------- 7: contact page conversation panel - read / unread like the inbox ----------
seed();
await mount('/account/acc1/contacts/c1', '/account/:accountId/contacts/:contactId', h(ContactDetail));
await settle(10);
const readBtn = () => [...document.querySelectorAll('button[data-read-toggle]')][0];
check('7.1 the contact page\'s conversation shows "Mark as read" for an unread conversation', readBtn()?.getAttribute('aria-label') === 'Mark as read', readBtn()?.outerHTML?.slice(0, 120));
check('7.2 opening it there did not mark it read (like the inbox)', store.get('Activity/a1').read !== true && !store.has('ConversationState/acc1_c1'));
if (readBtn()) await click(readBtn());
await settle(6);
check('7.3 "Mark as read" saves the shared flag on the message', store.get('Activity/a1').read === true, JSON.stringify(store.get('Activity/a1')));
check('7.4 ...and the team receipt (ConversationState)', Number(store.get('ConversationState/acc1_c1')?.last_read_at) > 0, JSON.stringify(store.get('ConversationState/acc1_c1')));
check('7.5 ...and the device receipt the inbox reads', Number(JSON.parse(localStorage.getItem('nirantar_read_receipts_acc1') || '{}').c1) > 0);
check('7.6 the button turns into "Mark as unread"', readBtn()?.getAttribute('aria-label') === 'Mark as unread', readBtn()?.getAttribute('aria-label'));
if (readBtn()) await click(readBtn());
await settle(6);
check('7.7 "Mark as unread" flags the last message for the team', Number(store.get('Activity/a1').manual_unread_at) > 0 && store.get('Activity/a1').read === false, JSON.stringify(store.get('Activity/a1')));
check('7.8 ...and the button is "Mark as read" again', readBtn()?.getAttribute('aria-label') === 'Mark as read');
const cHeader = document.querySelector('h1')?.closest('[data-contact-header]');
check('8.7 contact page header: full name, then company and job title; no phone / email', cHeader?.querySelector('h1')?.textContent.trim() === 'Alice T' && cHeader?.querySelector('[data-contact-company]')?.textContent.trim() === 'Acme Franchises Private Limited · Founder' && !/9800000001|alice@x\.com/.test(cHeader?.textContent || ''), cHeader?.textContent);
await unmount();

// The inbox agrees with what the contact page did: Alice is unread there too (shared flag), then read after the panel marks it read.
await mount('/account/acc1/conversations?tab=unread');
check('7.9 the inbox lists Alice as unread after the contact page marked her unread', names().includes('Alice'), JSON.stringify(names()));
await unmount();
await mount('/account/acc1/contacts/c1', '/account/:accountId/contacts/:contactId', h(ContactDetail));
await settle(8);
if (readBtn()?.getAttribute('aria-label') === 'Mark as read') await click(readBtn());
await settle(6);
await unmount();
await mount('/account/acc1/conversations?tab=unread');
check('7.10 ...and drops her from Unread (and its count) once the contact page marks her read', !names().includes('Alice') && /Unread\s*1$/.test(tabBtn('Unread')?.textContent.trim() || ''), `${names()} ${tabBtn('Unread')?.textContent}`);
await unmount();

// Read-only person: the shared writes fail -> unread is kept on this device, like the inbox.
seed(); control.denyUpdates = true;
store.set('Activity/b3', { sub_account_id: 'acc1', contact_id: 'c2', type: 'sms', direction: 'outbound', title: 'SMS Sent', description: 'ok', created_date: iso(t0 + 2600), from_number: '+1555', to_number: '+9198' });
await mount('/account/acc1/contacts/c2', '/account/:accountId/contacts/:contactId', h(ContactDetail));
await settle(8);
if (readBtn()?.getAttribute('aria-label') === 'Mark as unread') await click(readBtn());
await settle(6);
check('7.11 a person who cannot save the flag still gets "unread" on this device', Number(JSON.parse(localStorage.getItem('nirantar_manual_unread_acc1') || '{}').c2) > 0 && readBtn()?.getAttribute('aria-label') === 'Mark as read', `${localStorage.getItem('nirantar_manual_unread_acc1')} ${readBtn()?.getAttribute('aria-label')}`);
await unmount();

// ---------- parity: internal comment @mentions (GHL "Mention") ----------
seed(); sessionStorage.setItem(TAB_KEY, 'Recent');
await mount();
const radio = (label) => [...document.querySelectorAll('[role="radiogroup"][aria-label="Send as"] [role="radio"]')].find((b) => b.textContent.trim() === label);
const noteBox = () => document.querySelector('textarea[aria-label="Internal note"]');
const setText = async (ta, value) => {
  const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  await act(async () => { set.call(ta, value); ta.setSelectionRange?.(value.length, value.length); ta.dispatchEvent(new window.Event('input', { bubbles: true })); });
  await settle(2);
};
await click(radio('Internal Note'));
await setText(noteBox(), 'Please call her @Ag');
const options = () => [...document.querySelectorAll('[data-mention-list] [role="option"]')];
check('M.1 typing @ in an internal comment lists teammates', options().some((o) => o.textContent.includes('Agent')), document.querySelector('[data-mention-list]')?.textContent || 'no list');
if (options()[0]) await click(options()[0]);
check('M.2 picking one writes "@Agent " into the note', noteBox()?.value === 'Please call her @Agent ', JSON.stringify(noteBox()?.value));
check('M.3 ...and closes the list', options().length === 0);
await setText(noteBox(), 'Please call her @Agent today');
const send = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add Note');
if (send) await click(send);
await settle(6);
const note = [...store.entries()].find(([k, v]) => k.startsWith('Activity/') && v.type === 'note')?.[1];
check('M.4 the saved note carries the mentioned uid', JSON.stringify(note?.mentions) === '["u1"]', JSON.stringify(note));
await openDrawer();
await setSelect(typeSel(), 'mention'); await setSelect(valueEl(), 'me');
await click(drawerBtn('Apply')); await settle(4);
check('M.5 the Mention filter (Mention is Me) lists the conversation with that note', JSON.stringify(names()) === '["Alice"]', JSON.stringify(names()));
await unmount();

// ---------- parity: the inbox views and the Contact Details panel render with data ----------
seed(); sessionStorage.setItem(TAB_KEY, 'Recent');
await mount();
const panel = document.querySelector('aside#conversation-side-panel');
check('P.1 the right-hand Contact Details panel shows Owner, Followers and Tags of the open contact', panel && /Owner/.test(panel.textContent) && /Followers/.test(panel.textContent) && /VIP/.test(panel.textContent), panel?.textContent?.slice(0, 200));
// GHL's Contact Details: All fields / DND / Actions; Business and Notes moved to the right rail (Associations, Notes).
check('P.2 ...with its All fields / DND / Actions tabs, and the right rail beside it', panel && ['All fields', 'DND', 'Actions'].every((t) => [...panel.querySelectorAll('[role="tab"]')].some((b) => b.textContent.trim() === t))
  && ['contact', 'associations', 'notes'].every((id) => document.querySelector(`[data-testid="right-rail"] [data-rail="${id}"]`)));
const pageTab = (label) => [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.trim().startsWith(label));
check('P.3 the rail has Team inbox (All Messages) and My inbox (Assigned to Me)', Boolean(btn('All Messages')) && Boolean(btn('Assigned to Me')));
if (btn('Assigned to Me')) await click(btn('Assigned to Me'));
check('P.4 Assigned to Me lists only the signed-in user\'s conversations', JSON.stringify(names()) === '["Alice"]', JSON.stringify(names()));
if (btn('All Messages')) await click(btn('All Messages'));
for (const [label, re] of [['Manual Actions', /Manual|call|task|queue/i], ['Snippets', /Snippet/i], ['Trigger Links', /Trigger Link/i], ['Analytics', /Analytics|Messages|Conversations/i], ['Settings', /read when I open|Mark conversations as read/i]]) {
  const t = pageTab(label);
  if (t) await click(t);
  await settle(4);
  check(`P.5 the ${label} view opens and renders`, Boolean(t) && re.test(document.body.textContent), `${Boolean(t)} ${document.body.textContent.slice(0, 160)}`);
}
await unmount();

// ---------- parity: composer and thread actions are there and wired ----------
seed(); sessionStorage.setItem(TAB_KEY, 'Recent');
await mount();
const sendAs = () => [...document.querySelectorAll('[role="radiogroup"][aria-label="Send as"] [role="radio"]')].map((b) => b.textContent.trim());
check('C.1 composer channels: SMS, WhatsApp, Email and Internal Note', ['SMS', 'WhatsApp', 'Email', 'Internal Note'].every((c) => sendAs().includes(c)), JSON.stringify(sendAs()));
check('C.2 composer tools: emoji, snippet, contact details, attachment, more send options (Schedule Send)', ['Insert emoji', 'Insert snippet', 'Insert contact details', 'Attach file', 'More send options'].every((l) => document.querySelector(`button[aria-label="${l}"]`)), ['Insert emoji', 'Insert snippet', 'Insert contact details', 'Attach file', 'More send options'].filter((l) => !document.querySelector(`button[aria-label="${l}"]`)).join(','));
check('C.2b no phone number connected: the composer opens on Email; SMS says what to do and cannot be sent', await (async () => {
  const on = (label) => [...document.querySelectorAll('[role="radiogroup"][aria-label="Send as"] [role="radio"]')].find((b) => b.textContent.trim() === label);
  const startsOnEmail = on('Email').getAttribute('aria-checked') === 'true' && !document.querySelector('[data-needs-number]');
  await click(on('SMS'));
  const notice = document.querySelector('[data-needs-number]');
  const send = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Send');
  return startsOnEmail && /phone number/.test(notice?.textContent || '') && send?.disabled === true;
})());
const radioC = (label) => [...document.querySelectorAll('[role="radiogroup"][aria-label="Send as"] [role="radio"]')].find((b) => b.textContent.trim() === label);
await click(radioC('Email'));
check('C.3 email: subject and CC / BCC', Boolean(document.querySelector('input[aria-label="Email subject"]')) && [...document.querySelectorAll('button')].some((b) => /CC \/ BCC/.test(b.textContent)));
check('C.4 thread header: Call, Star, Mark as read / unread', Boolean(btn('Call')) && Boolean(document.querySelector('button[aria-label="Star conversation"], button[aria-label="Unstar conversation"]')) && Boolean(document.querySelector('button[data-read-toggle]')));
await unmount();

// ---------- parity: Select all -> bulk Assign Staff saves the owner ----------
seed(); sessionStorage.setItem(TAB_KEY, 'Recent');
await mount();
const rowCheck = (n) => [...document.querySelectorAll('[data-conversation-row]')].find((r) => r.textContent.includes(n))?.querySelector('input[type="checkbox"]');
await click(rowCheck('Bob'));
const assignBtn = document.querySelector('[data-bulk-bar] button[aria-label="Assign Staff"]');
if (assignBtn) await click(assignBtn);
const assignSel = document.getElementById('assign-staff-select');
if (assignSel) await setSelect(assignSel, 'u1');
const doAssign = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Assign Staff');
if (doAssign) await click(doAssign);
await settle(6);
check('B.1 Select a conversation -> bulk Assign Staff -> the contact\'s owner is saved', store.get('Contact/c2')?.assigned_to === 'u1', JSON.stringify({ bar: Boolean(assignBtn), sel: Boolean(assignSel), btn: Boolean(doAssign), c2: store.get('Contact/c2')?.assigned_to }));
await unmount();

const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? '\n      ' + d : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close(); process.exit(fails.length ? 1 : 0);
