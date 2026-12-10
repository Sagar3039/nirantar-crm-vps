/**
 * Page test: the power dialer on the real page with the real Dialer of the top bar, against the REAL VPS API
 * (vps-harness.mjs: Fastify + PostgreSQL). Only Twilio is a stand-in (power-dialer-mocks/): no call is ever placed.
 * Start, one call at a time, outcome + note, countdown, skip, pause, hours warning, another tab, reload mid-call,
 * the summary, and the dialog on the Contacts page.
 * Run: node tests/integration/power-dialer.integration.mjs   (also part of `npm run test:pages`)
 */
import { fileURLToPath } from 'node:url';
import { startVpsPage } from './vps-harness.mjs';

const mockFile = (f) => fileURLToPath(new URL(`./power-dialer-mocks/${f}`, import.meta.url));
const TWILIO = mockFile('voice-sdk.js');
const t = await startVpsPage({
  path: '/account/acc1/power-dialer',
  quietErrors: ['Twilio call error'],
  config: { dialerNow: () => new Date('2026-12-10T12:00:00Z') },
  aliases: [
    { find: /^@twilio\/voice-sdk$/, replacement: TWILIO },
    { find: /^@\/hooks\/useTwilioNumbers$/, replacement: mockFile('numbers.js') },
    { find: /^@\/lib\/twilioTokenGenerator$/, replacement: mockFile('token.js') },
  ],
});
const { h, w, act, check, settle, text, click: clickNow, btn, typeInto, waitFor, mount, unmount, api, db, toasts, finish, ACCOUNT, UID } = t;
// A person waits for a button to become usable (it is off while the page saves).
const click = async (el) => { await waitFor(() => !el?.disabled); await clickNow(el); };
globalThis.AbortController = w.AbortController;
globalThis.AbortSignal = w.AbortSignal;
const tone = () => ({ connect() {}, start() {}, stop() {}, disconnect() {}, frequency: {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } });
w.AudioContext = class { createOscillator() { return tone(); } createGain() { return tone(); } async resume() {} async close() {} get currentTime() { return 0; } };
w.HTMLMediaElement.prototype.pause = () => {};
w.HTMLMediaElement.prototype.play = async () => {};
Object.defineProperty(w.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [] }), enumerateDevices: async () => [] } });
if (!globalThis.navigator.mediaDevices) Object.defineProperty(globalThis.navigator, 'mediaDevices', { configurable: true, value: w.navigator.mediaDevices });

const { calls } = await t.server.ssrLoadModule(TWILIO);
const { default: PowerDialer } = await t.server.ssrLoadModule('/src/pages/account/PowerDialer.jsx');
const { default: Dialer } = await t.server.ssrLoadModule('/src/components/Dialer.jsx');
const { default: NewSessionDialog } = await t.server.ssrLoadModule('/src/components/powerDialer/NewSessionDialog.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { getPhone, publishPhone, requestDialer } = await t.server.ssrLoadModule('/src/lib/dialerStore.js');
const { MemoryRouter, Routes, Route, Outlet } = await t.server.ssrLoadModule('react-router-dom');

const base = `/account/${ACCOUNT}/power-dialer`;
const A = `/v1/accounts/${ACCOUNT}/dialer-sessions`;
const layout = h('div', null, h(Dialer), h(Outlet, { context: { subAccountAccess: { isAdmin: true }, account: { name: 'Test Account' } } }), h(ConfirmHost));
const page = (url = base) => h(MemoryRouter, { initialEntries: [url] }, h(Routes, null, h(Route, { path: '/account/:accountId', element: layout }, h(Route, { path: 'power-dialer', element: h(PowerDialer) }), h(Route, { path: '*', element: h('p', null, 'elsewhere') }))));
const status = () => text(document.querySelector('[role="status"]'));
const contact = async (first, phone, extra = {}) => (await api('POST', `/v1/accounts/${ACCOUNT}/contacts`, { first_name: first, phone, tags: ['vip'], ...extra }));
const newSession = async (extra = {}) => (await api('POST', A, { spec: { tag: 'vip' }, settings: { hours_from: '00:00', hours_to: '23:59', countdown: 3, recent_hours: 0 }, ...extra })).session;
const radio = (label) => [...document.querySelectorAll('input[type="radio"]')].find((r) => r.parentElement.textContent.trim() === label);
const pick = async (label) => { await waitFor(() => radio(label)); await act(async () => { radio(label).click(); }); await settle(2); };
const note = () => [...document.querySelectorAll('textarea')].find((x) => x.maxLength === 20000);
const fire = async (call, ev, arg) => { await act(async () => { call.emit(ev, arg); }); await settle(4); };
const last = () => calls[calls.length - 1];

await contact('Asha', '+15550100001');
await contact('Ben', '+15550100002');
await contact('Chen', '+15550100003');
await contact('Nophone', '', { email: 'n@example.com' });

/* ---- 1. the home screen, making a session from a tag ---- */
await mount(page());
check('no sessions yet: says what to do', await waitFor(() => text().includes('No calling sessions yet')), text().slice(0, 300));
await click(btn('New session'));
check('the dialog asks who to call', await waitFor(() => text().includes('Who to call')));
await click(btn('Create session'));
check('nothing picked: told so', await waitFor(() => text(document.querySelector('[role="alert"]')).includes('Pick a tag first')), text().slice(-400));
await typeInto(document.querySelector('[role="dialog"] input[aria-label="Tag"]'), 'vip');
await typeInto([...document.querySelectorAll('[role="dialog"] input[type="time"]')][0], '00:00');
await typeInto([...document.querySelectorAll('[role="dialog"] input[type="time"]')][1], '23:59');
await typeInto(document.querySelector('[role="dialog"] textarea'), 'Hello {{contact.first_name}}, how are you?');
await click(btn('Create session'));
check('the session opens: 3 to call', await waitFor(() => text().includes('0 of 3 done')), text().slice(0, 400));
check('the one without a phone is left out, and said', text().includes('Left out: 1 without a phone number'), text().slice(0, 400));
check('nothing is called by opening it', calls.length === 0 && text().includes('Nothing is called until'));

/* ---- 2. one call at a time ---- */
await click(btn('Start calling'));
check('one call goes out through the Dialer', await waitFor(() => calls.length === 1), JSON.stringify(toasts));
const first = last();
check('to the first contact, from the sub-account number', /^\+1555010000\d$/.test(first.params.To) && first.params.From === '+15550009999', JSON.stringify(first.params));
check('the page says it is calling', await waitFor(() => status().startsWith('Calling ')), status());
check('the script has the name filled in', /Hello (Asha|Ben|Chen), how are you\?/.test(text()), text().slice(0, 900));
check('no save during the call', btn('Save and go on')?.disabled === true);
await act(async () => { requestDialer('+15559990000', true); });
await settle();
check('a second call cannot start meanwhile', calls.length === 1, `${calls.length} calls`);
await fire(first, 'accept');
check('answered: on a call, with a timer', status().startsWith('On a call with') && /0:0\d/.test(text()), status());
await click(btn('Mute'));
check('mute reaches the call', first.muted === true && Boolean(btn('Unmute')));
await pick('Interested');
await typeInto(note(), 'Wants a demo');
await fire(first, 'disconnect');
check('the call ended: choose the outcome; what was typed is kept', await waitFor(() => status() === 'Choose the outcome') && note().value === 'Wants a demo' && radio('Interested').checked, status());
check("the Dialer's own after-call form stays away", getPhone().phase === 'idle', JSON.stringify(getPhone()));

/* ---- 3. outcome on the call record, countdown ---- */
await db.pool.query("INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, from_number, to_number, provider_sid, sender_id, data) SELECT $1, $2, id, 'call', 'outbound', 'completed', '+15550009999', phone, $3, $4, '{}' FROM contacts WHERE phone = $5", [`call_${first.parameters.CallSid}`, ACCOUNT, first.parameters.CallSid, UID, first.params.To]);
await click(btn('Save and go on'));
check('a countdown to the next call', await waitFor(() => /Next call in \d second/.test(status())), status());
const saved = (await db.pool.query('SELECT data FROM activities WHERE id = $1', [`call_${first.parameters.CallSid}`])).rows[0].data;
check('outcome and note are on the call record', saved.disposition === 'Interested' && saved.notes === 'Wants a demo', JSON.stringify(saved));
await click(btn('Wait'));
await settle(60);
check('Wait stops the countdown: nobody is called', calls.length === 1 && Boolean(btn('Continue calling')), status());
await click(btn('Continue calling'));
check('the second contact is called', await waitFor(() => calls.length === 2) && last().params.To !== first.params.To, last().params.To);
await click(btn('Hang up'));
check('Hang up ends the call', last().ended === true && await waitFor(() => status() === 'Choose the outcome'), status());
await click(btn('Call again'));
check('Call again calls the same person', await waitFor(() => calls.length === 3) && calls[2].params.To === calls[1].params.To);

/* ---- 4. the page is reloaded during the call ---- */
await unmount();
await settle();
check('leaving the app ends the call', calls[2].ended === true && getPhone().phase === 'idle', JSON.stringify([calls[2].ended, getPhone()]));
publishPhone({ ended: null }); // a reload forgets it
const sid = (await api('GET', A)).sessions[0].id;
await mount(page(`${base}?session=${sid}`));
check('after a reload: no call by itself, the outcome is asked', await waitFor(() => text().includes('This contact was already called')) && calls.length === 3, text().slice(0, 500));
await pick('No answer');
await click(btn('Save and go on'));
check('the countdown runs and calls the last one by itself', await waitFor(() => calls.length === 4, { tries: 150 }), status());
await fire(last(), 'disconnect');
await pick('Call back');
check('Call back asks when', await waitFor(() => Boolean(document.querySelector('input[type="datetime-local"]'))));
await typeInto(document.querySelector('input[type="datetime-local"]'), '2026-12-12T10:30');
await click(btn('Save'));
check('the session ends with a summary', await waitFor(() => text().includes('Summary') && text().includes('Everyone on the list is done')), text().slice(0, 500));
check('the outcomes are counted', text(document.querySelector('[aria-label="Outcomes"]')).includes('Interested1') && text(document.querySelector('[aria-label="Outcomes"]')).includes('No answer1'), text(document.querySelector('[aria-label="Outcomes"]')));
check('a call back task was made', (await db.pool.query("SELECT 1 FROM activities WHERE type = 'task' AND title LIKE 'Call back%'")).rows.length === 1);
await unmount();

/* ---- 5. calling hours, skip, pause ---- */
const s2 = await newSession({ settings: { hours_from: '08:00', hours_to: '09:00', countdown: 3, recent_hours: 0, auto_next: false } });
await mount(page(`${base}?session=${s2.id}`));
await waitFor(() => btn('Start calling'));
await click(btn('Start calling'));
check('outside the hours: asks, does not call', await waitFor(() => text(document.querySelector('[role="alert"]')).includes('outside your calling hours of 08:00 to 09:00')) && calls.length === 4, text().slice(0, 600));
await click(btn('Skip', document.querySelector('[role="alert"]') || undefined));
check('skipped; automatic calling is off, so it waits', await waitFor(() => text().includes('1 of 3 done') && Boolean(btn('Continue calling'))), status());
await click(btn('Continue calling'));
await waitFor(() => document.querySelector('[role="alert"]'));
await click(btn('Call anyway'));
check('Call anyway calls', await waitFor(() => calls.length === 5));
await fire(last(), 'disconnect');
await pick('Busy');
await click(btn('Save and go on'));
await waitFor(() => btn('Pause'));
await click(btn('Pause'));
check('paused', await waitFor(async () => (await api('GET', `${A}/${s2.id}`)).session.status === 'paused') && status() === 'Paused', status());

/* ---- 6. another tab, and ending ---- */
await api('PATCH', `${A}/${s2.id}`, { status: 'active' });
await api('POST', `${A}/${s2.id}/next`, { tab: 'other' });
await unmount();
await mount(page(`${base}?session=${s2.id}`));
check('open in another tab: says so, no Call button', await waitFor(() => text().includes('open in another tab')) && !btn('Call'));
await click(btn('Use it here'));
check('Use it here takes it over, without calling', await waitFor(() => Boolean(btn('Call'))) && calls.length === 5);
await click(btn('End session'));
const dialog = () => document.querySelector('[role="alertdialog"]');
check('End asks first', await waitFor(() => text(dialog()).includes('End this session?')));
await waitFor(() => dialog());
await click(dialog() ? btn('End session', dialog()) : null);
check('ended, can be continued later', await waitFor(() => text().includes('1 contact was not called')) && Boolean(btn('Continue calling')), text().slice(0, 500));
await click(btn('All sessions'));
check('both sessions are listed', await waitFor(() => document.querySelectorAll('ul li button').length === 2), text().slice(0, 500));
await unmount();

/* ---- 7. from the Contacts page's selection; errors are shown ---- */
let made = null;
const ids = (await db.pool.query("SELECT id FROM contacts WHERE first_name IN ('Asha', 'Nophone') ORDER BY first_name")).rows.map((r) => r.id);
await mount(h(NewSessionDialog, { accountId: ACCOUNT, open: true, onOpenChange() {}, selection: { contactIds: ids, spec: null, total: 2 }, onCreated: (s) => { made = s; } }));
check('picked contacts: no tag question', text().includes('2 contacts selected') && !text().includes('Who to call'), text().slice(0, 300));
await click(btn('Create session'));
check('the session is made from them', await waitFor(() => made?.total === 1), JSON.stringify(made));
await unmount();
await mount(h(NewSessionDialog, { accountId: ACCOUNT, open: true, onOpenChange() {}, selection: { contactIds: [ids[1]], spec: null, total: 1 }, onCreated() {} }));
await click(btn('Create session'));
check('nobody can be called: says so', await waitFor(() => text(document.querySelector('[role="alert"]')).includes('None of these contacts can be called')), text().slice(0, 300));

await finish();
