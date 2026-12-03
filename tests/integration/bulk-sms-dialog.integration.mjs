/**
 * Integration test: the Bulk SMS dialog (GoHighLevel layout) mounted for real in jsdom against the in-memory Firebase
 * fake. Checks what a person sees and what is sent:
 *   avatars of the selected contacts and "+N", Action name with its 0 / 256 counter, From phone number (the
 *   sub-account's numbers), Pick an SMS template, SMS Message with its toolbar, Attach files (max 5 MB each), the
 *   preview for the first contact (merge tags + custom values), Mode: all at once / scheduled / drip in the sub-account's
 *   time zone (IST), the drip fields and note, the consent checkbox gating Send SMS, and the exact startBulkMessage
 *   payload; then the Bulk Actions tab shows the drip job's "next batch" and lets a paused job's schedule be edited.
 * Run: node tests/integration/bulk-sms-dialog.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/contacts', pretendToBeVisual: true });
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
globalThis.requestAnimationFrame ??= (fn) => setTimeout(fn, 0);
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
const { toasts } = await server.ssrLoadModule(SONNER);
// every sub-account is on the VPS: the dialog and the tab talk to the (fake) VPS API, never to Firestore / callables
const { backendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
const { installVpsFakeApi } = await import('./vps-fake-api.mjs');
const vpsApi = installVpsFakeApi({ mock, backendEnv, effectiveEnv });
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
const { default: BulkSmsModal } = await server.ssrLoadModule('/src/components/contacts/BulkSmsModal.jsx');
const { default: BulkActionsView } = await server.ssrLoadModule('/src/components/contacts/tabs/BulkActionsView.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => el.textContent.replace(/\s+/g, ' ');
const click = async (el, what = 'element') => {
  if (!el) { results.push(['FAIL', `click: ${what} not found`, '']); return; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
  await settle();
};
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const setValue = async (el, value, event = 'input') => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    el.dispatchEvent(new w.Event(event, { bubbles: true }));
  });
  await settle(3);
};
const byId = (id) => document.getElementById(id);
const labelled = (re) => [...document.querySelectorAll('label')].find((l) => re.test(l.textContent));

const { store } = mock;
store.clear();
store.set('SubAccount/acc1', { name: 'Acme', timezone: 'Asia/Kolkata' });
store.set('Snippet/s1', { sub_account_id: 'acc1', name: 'Diwali greeting', body: 'Hi {{first_name}}, use {{custom_values.offer_code}} today!', type: 'text' });
store.set('CustomValue/v1', { sub_account_id: 'acc1', name: 'Offer Code', value: 'DIWALI20' });
store.set('CustomField/f1', { sub_account_id: 'acc1', field_name: 'Designation', field_type: 'text', folder: 'Additional Info', object_type: 'Contact', unique_key: '{{contact.designation}}' });
store.set('CustomField/f2', { sub_account_id: 'acc1', field_name: 'Email', field_type: 'text', object_type: 'Contact', unique_key: '{{contact.email}}' });
store.set('CustomField/f3', { sub_account_id: 'acc1', field_name: 'Deal Value', field_type: 'number', object_type: 'Opportunity', unique_key: '{{opportunity.deal_value}}' });
// What getTwilioNumbers returns for a sub-account sharing its Twilio account: `all` is every number of that account
// (5 here), `assigned` the 2 given to this sub-account in Settings > Phone System.
const SHARED_ALL = [
  { phone_number: '+15550000000', friendly_name: 'Main line' }, { phone_number: '+15550000001', friendly_name: '+15550000001' },
  { phone_number: '+15550000007' }, { phone_number: '+15550000008' }, { phone_number: '+15550000009', friendly_name: 'Other branch' },
];
mock.callables.getTwilioNumbers = async () => ({
  all: SHARED_ALL, assigned: ['+15550000001', '+15550000000'], available: SHARED_ALL.slice(2), defaultNumber: '+15550000000',
});
mock.callables.smsSettings = async () => ({ provider: 'twilio', templates: [] });
let started = null;
mock.callables.startBulkMessage = async (p) => { started = p; return { success: true, actionId: 'new1', eligible: 18, skipped: 2, status: 'scheduled', batches: 4, timezone: 'Asia/Kolkata' }; };

const contacts = Array.from({ length: 20 }, (_, i) => ({ id: `c${i + 1}`, sub_account_id: 'acc1', first_name: i === 0 ? 'Troy' : `Name${i + 1}`, last_name: i === 0 ? 'Tarantino' : 'L', phone: `+9198765${String(10000 + i)}` }));
contacts[18] = { ...contacts[18], dnd_settings: { sms: true } }; // DND
contacts[19] = { ...contacts[19], phone: contacts[1].phone }; // duplicate number

let root;
const mount = async (el) => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(React.Fragment, null,
      h(MemoryRouter, { initialEntries: ['/account/acc1/contacts'] }, h(Routes, null, h(Route, { path: '/account/:accountId/*', element: el }))),
      h(ConfirmHost)));
  });
  await settle(14);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };

// ---- the dialog -------------------------------------------------------------------------------------------------
let completed = null;
await mount(h(BulkSmsModal, { open: true, onClose: () => {}, selectedContacts: contacts, accountId: 'acc1', onComplete: (r) => { completed = r; } }));
const dlg = () => document.querySelector('[role="dialog"]');
check('title and subtitle as in GoHighLevel', text(dlg()).includes('Bulk SMS') && text(dlg()).includes('Send messages to multiple contacts'), text(dlg() || document.body).slice(0, 300));
check('"Send SMS to selected contacts" with avatars and +10', text(dlg()).includes('Send SMS to selected contacts') && text(dlg()).includes('TT') && text(dlg()).includes('+10'));
check('who is skipped is said up front (DND, duplicate)', text(dlg()).includes('18 will receive it · 2 skipped') && text(dlg()).includes('SMS Do Not Disturb') && text(dlg()).includes('Duplicate address'), text(dlg()));
const name = byId('bulk-sms-name');
check('Action name: required, 0 / 256, tracking-report placeholder', Boolean(name) && name.required && name.maxLength === 256 && text(dlg()).includes('0 / 256') && /tracking report/.test(name.placeholder));
const from = byId('bulk-sms-from');
check('From phone number lists only the numbers assigned in Phone System, default first (not the shared Twilio account\'s 5)', from && [...from.options].map((o) => o.value).join() === '+15550000000,+15550000001' && from.value === '+15550000000', from ? [...from.options].map((o) => o.textContent).join(' | ') : 'missing');
check('From phone number shows the number\'s name; the unassigned numbers are not offered', from && [...from.options].map((o) => o.textContent).join(' | ') === 'Main line (+15550000000) | +15550000001' && !text(dlg()).includes('Other branch'), from ? [...from.options].map((o) => o.textContent).join(' | ') : 'missing');
check('Pick an SMS template lists templates / snippets', Boolean(labelled(/^Pick an SMS template$/)) && text(byId('bulk-sms-template')).includes('Diwali greeting'));
check('SMS Message toolbar: media, emoji, custom values, more', ['Insert media', 'Insert emoji', 'Custom values', 'More options'].every((l) => btn(l, dlg())), [...dlg().querySelectorAll('button')].map((b) => b.getAttribute('aria-label')).filter(Boolean).join(','));
check('attaching a file: one way only, in the toolbar\'s More menu', !text(dlg()).includes('Attach files (max 5 MB each)') && Boolean(btn('More options', dlg())));
const radios = [...dlg().querySelectorAll('input[type="radio"]')];
check('Mode: three choices, all at once by default', radios.length === 3 && radios[0].checked && ['Send all at once', 'Send at scheduled time', 'Send in drip mode'].every((l) => text(dlg()).includes(l)));
check('consent checkbox text', text(dlg()).includes('I confirm all in this list have consented to hear from us'));
const send = () => btn('Send SMS', dlg());
check('Send SMS is disabled until the form is complete', send() && send().disabled);

await setValue(name, 'Diwali offer - VIP list');
check('the counter follows the name', text(dlg()).includes('23 / 256'), text(dlg()).match(/\d+ \/ 256/)?.[0]);
await setValue(byId('bulk-sms-template'), 's1', 'change');
const msg = byId('bulk-sms-message');
check('picking a template fills the message', msg.value === 'Hi {{first_name}}, use {{custom_values.offer_code}} today!', msg.value);
check('preview for the first contact fills merge tags and custom values', text(document.querySelector('[data-testid="bulk-sms-preview"]')) === 'Hi Troy, use DIWALI20 today!', text(document.querySelector('[data-testid="bulk-sms-preview"]') || document.body).slice(0, 200));


await click(radios[2]); // drip
const startLabel = labelled(/Pick a start date & time/);
check('drip: start date & time labelled with the account zone (IST)', startLabel && /\(IST\)/.test(startLabel.textContent), startLabel?.textContent);
check('drip: Batch quantity, Repeat after + unit (Days), Send on, Time Window (optional)', ['Batch quantity', 'Repeat after', 'Send on', 'Time Window', '(optional)', 'Start from', 'End at'].every((l) => text(dlg()).includes(l)) && dlg().querySelector('select[aria-label="Repeat unit"]').value === 'days');
const dayBoxes = [...dlg().querySelectorAll('[role="group"] input[type="checkbox"]')];
check('drip: Mon..Sun all ticked by default', dayBoxes.length === 7 && dayBoxes.every((b) => b.checked) && text(dlg()).includes('Mon') && text(dlg()).includes('Sun'));
check('drip: the note about tracking progress on the Bulk Actions page', /performed over a period of time.*Bulk Actions page/.test(text(dlg())));

const start = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10) + 'T10:00';
// The start date & time picker: calendar + hour / minute / AM-PM, Clear / Today, Cancel / Set.
const picker = () => document.querySelector('[data-date-time-picker]');
const option = (column, label) => [...picker().querySelectorAll(`[role="listbox"][aria-label="${column}"] [role="option"]`)].find((o) => o.textContent.trim() === label);
const pickDay = async (ymd) => {
  const [y, m, d] = ymd.split('-').map(Number);
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  for (let i = 0; i < 3 && !text(picker()).includes(`${months[m - 1]} ${y}`); i++) await click(btn('Go to next month', picker()), 'next month');
  const day = [...picker().querySelectorAll('button[name="day"]')].find((b) => b.textContent.trim() === String(d) && !b.className.includes('day-outside'));
  await click(day, `day ${ymd}`);
};
const trigger = byId('bulk-sms-start');
check('drip: the start is a picker button, empty at first', trigger?.tagName === 'BUTTON' && trigger.getAttribute('aria-haspopup') === 'dialog' && trigger.dataset.value === '', trigger?.outerHTML?.slice(0, 200));
await click(trigger, 'start picker');
check('picker: calendar, time columns, Clear / Today, Cancel / Set', Boolean(picker()) && ['Hour', 'Minute', 'AM or PM'].every((c) => picker().querySelector(`[role="listbox"][aria-label="${c}"]`)) && ['Clear', 'Today', 'Cancel', 'Set'].every((l) => btn(l, picker())), text(picker() || document.body).slice(0, 300));
await pickDay(start.slice(0, 10));
await click(option('Hour', '10'), 'hour 10');
await click(option('Minute', '00'), 'minute 00');
await click(option('AM or PM', 'AM'), 'AM');
check('picker: nothing changes before Set', trigger.dataset.value === '');
await click(btn('Cancel', picker()));
check('picker: Cancel closes and keeps the previous value', !picker() && trigger.dataset.value === '', trigger.dataset.value);
await click(trigger, 'start picker');
await pickDay(start.slice(0, 10));
await click(option('Hour', '10'), 'hour 10');
await click(option('Minute', '00'), 'minute 00');
await click(option('AM or PM', 'AM'), 'AM');
await click(btn('Set', picker()));
check('picker: Set applies the date & time', !picker() && trigger.dataset.value === start && /10:00 AM/.test(trigger.textContent), `${trigger.dataset.value} ${trigger.textContent}`);
await click(trigger, 'start picker');
await click(option('Hour', '3'), 'hour 3');
await act(async () => { picker().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await settle(3);
check('picker: Escape closes it and keeps the value (the dialog stays open)', !picker() && trigger.dataset.value === start && Boolean(dlg()), `${trigger.dataset.value} ${Boolean(picker())}`);
await setValue(byId('bulk-sms-batch'), '5');
await click(btn('Increase batch quantity', dlg())); // 6
await setValue(byId('bulk-sms-repeat'), '2');
await setValue(dlg().querySelector('select[aria-label="Repeat unit"]'), 'hours', 'change');
await click(dayBoxes[5]); // untick Sat
await click(dayBoxes[6]); // untick Sun
await setValue(byId('bulk-sms-win-start'), '09:00');
await setValue(byId('bulk-sms-win-end'), '18:00');
check('drip: the note plans the batches (18 recipients in batches of 6)', /3 batches of up to 6 · first .* IST/.test(text(dlg())), text(dlg()).match(/\d+ batch[^.]*\./)?.[0]);
check('still disabled: consent not ticked', send().disabled);
await click(byId('bulk-sms-consent'));
check('consent ticked: Send SMS is enabled', !send().disabled, text(dlg().querySelector('[role="status"]') || document.body));

await click(send());
check('Send SMS posts the exact payload', started && started.accountId === 'acc1' && started.channel === 'sms' && started.action_name === 'Diwali offer - VIP list'
  && started.consent === true && started.from_number === '+15550000000' && started.template_id === 's1' && started.contactIds.length === 20
  && started.message === 'Hi {{first_name}}, use {{custom_values.offer_code}} today!', JSON.stringify(started));
check('...with the drip schedule in the account zone', started && JSON.stringify(started.schedule) === JSON.stringify({ mode: 'drip', tz: 'Asia/Kolkata', start_local: start, batch_size: 6, interval: { value: 2, unit: 'hours' }, days: [1, 2, 3, 4, 5], window: { start: '09:00', end: '18:00' } }), JSON.stringify(started?.schedule));
check('the person is told it goes out in batches and where to track it', toasts.list.some((t) => t.type === 'success' && /in 4 batches/.test(t.message) && /Bulk Actions/.test(t.message)) && completed?.actionId === 'new1', JSON.stringify(toasts.list));
await unmount();

// ---- Bulk Actions: next batch, edit a paused schedule -----------------------------------------------------------
const iso = (ms) => new Date(ms).toISOString();
const sched = { mode: 'drip', tz: 'Asia/Kolkata', start_at: iso(Date.now() - 3600000), batch_size: 6, interval: { value: 2, unit: 'hours' }, days: [0, 1, 2, 3, 4, 5, 6], window: null };
const msgRec = (id, extra) => store.set(`BulkAction/${id}`, {
  schema_version: 2, sub_account_id: 'acc1', module: 'contacts', type: 'send_sms', runner: 'messaging', channel: 'sms', status: 'in_progress', total: 20,
  title: id === 'job_drip1' ? 'Diwali offer - VIP list' : 'Paused drip', stats: { processed: 8, succeeded: 6, sent: 6, failed: 0, skipped: 2, delivered: 5, replied: 1 },
  errors: [], error_count: 2, created_by: { uid: 'u1', name: 'Agent', email: 'agent@example.com' }, created_by_uid: 'u1', cancellable: true,
  created_at: iso(Date.now() - 3600000), started_at: iso(Date.now() - 3600000), updated_at: iso(Date.now()), audit_ids: [], schedule: sched,
  consent: { confirmed: true, by: { uid: 'u1', name: 'Agent', email: 'agent@example.com' }, at: iso(Date.now() - 3600000) },
  content: { message: 'Hi {{first_name}}', from_number: '+15550000000' }, ...extra,
});
msgRec('job_drip1', { next_run_at: iso(Date.now() + 2 * 3600000), batch_progress: { current: 1, total: 3, open: false } });
msgRec('job_paused1', { status: 'paused', paused_reason: 'user', next_run_at: iso(Date.now() + 3600000), batch_progress: { current: 1, total: 3, open: false } });
store.set('BulkActionBatch/job_drip1_b1', { bulk_action_id: 'job_drip1', sub_account_id: 'acc1', n: 1, slot_at: sched.start_at, started_at: sched.start_at, finished_at: sched.start_at, size: 6, sent: 6, delivered: 5, replied: 1, failed: 0, skipped: 0 });
let controlled = null;
mock.callables.controlBulkAction = async (p) => { controlled = p; return { success: true }; };
await mount(h(BulkActionsView, { accountId: 'acc1', module: 'contacts' }));
const rowOf = (title) => [...document.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes(title));
check('tab: a drip job shows its batch and the next batch time (IST)', /Batch 1 of 3 done · next batch .* IST/.test(text(rowOf('Diwali offer - VIP list'))), text(rowOf('Diwali offer - VIP list') || document.body));
check('tab: a paused job says so', text(rowOf('Paused drip')).includes('Paused after batch 1 of 3'), text(rowOf('Paused drip') || document.body));
await click([...rowOf('Diwali offer - VIP list').querySelectorAll('button')].find((b) => b.textContent.includes('Diwali offer')));
const drawer = () => document.querySelector('[role="dialog"]');
check('drawer: mode, consent, next batch, per-batch table', /Drip: 6 every 2 hours/.test(text(drawer())) && text(drawer()).includes('Confirmed by Agent') && text(drawer()).includes('Next batch at') && text(drawer()).includes('Batches (1 of 3)') && /Replied/.test(text(drawer())), text(drawer() || document.body).slice(0, 900));
await click(btn('Pause', drawer()));
check('drawer: Pause calls the server', controlled?.op === 'pause' && controlled.actionId === 'job_drip1', JSON.stringify(controlled));
await unmount();

await mount(h(BulkActionsView, { accountId: 'acc1', module: 'contacts' }));
await click([...rowOf('Paused drip').querySelectorAll('button')].find((b) => b.textContent.includes('Paused drip')));
const edit = btn('Edit Schedule', drawer());
check('drawer: a paused job offers Edit Schedule and Resume', Boolean(edit) && Boolean(btn('Resume', drawer())));
await click(edit);
const editDialog = () => [...document.querySelectorAll('[role="dialog"]')].find((d) => text(d).includes('Save Schedule'));
check('edit: the saved schedule is filled in (IST, batch 6, 2 hours)', editDialog() && byId('edit-schedule-batch')?.value === '6' && byId('edit-schedule-repeat')?.value === '2' && /\(IST\)/.test(text(editDialog())), text(editDialog() || document.body).slice(0, 400));
await setValue(byId('edit-schedule-batch'), '10');
const save = btn('Save Schedule', editDialog());
check('edit: Save is enabled for a valid schedule', save && !save.disabled, `${save?.disabled} ${text(editDialog() || document.body).slice(-300)}`);
await act(async () => { save.closest('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); });
await settle(6);
check('edit: Save sends update_schedule with the new batch size', controlled?.op === 'update_schedule' && controlled.schedule?.batch_size === 10 && controlled.schedule?.tz === 'Asia/Kolkata', JSON.stringify(controlled));
check('edit: the person is told it stays paused until resumed', toasts.list.some((t) => t.type === 'success' && /Resume the action/.test(t.message)), JSON.stringify(toasts.list.slice(-2)));
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
check('nothing outside the VPS API was asked for', vpsApi.unknown.length === 0, vpsApi.unknown.join(', '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
