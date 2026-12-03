/**
 * Integration test: the Bulk Email dialog mounted for real in jsdom against the in-memory Firebase fake, with the real
 * Media Storage picker. Checks what a person sees and what is sent:
 *   the sender from the email status (AWS SES, not "SendGrid"), the toolbar's Insert image (Media Storage, JPG / PNG /
 *   GIF only, HTML editor only) putting an <img> in the email and the preview, Attachments: Add from Media Storage
 *   (several at once, 10 MB in total), Upload from computer (saved in Media Storage, then attached; programs refused
 *   before anything is uploaded), remove; the test email and startBulkMessage carry the files by Media Storage id.
 * Run: node tests/integration/bulk-email-dialog.integration.mjs   (also part of `npm run test:pages`)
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
w.URL.createObjectURL ??= () => 'blob:x'; w.URL.revokeObjectURL ??= () => {};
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
// every sub-account is on the VPS: the dialog talks to the (fake) VPS API, never to Firestore / Firebase callables
const { backendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
const { installVpsFakeApi } = await import('./vps-fake-api.mjs');
const vpsApi = installVpsFakeApi({ mock, backendEnv, effectiveEnv });
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
const { default: BulkEmailModal } = await server.ssrLoadModule('/src/components/contacts/BulkEmailModal.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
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
const dialogs = () => [...document.querySelectorAll('[role="dialog"]')];
const bulkDialog = () => dialogs().find((d) => text(d).includes('Bulk Email'));
const pickerDialog = () => dialogs().find((d) => /from Media Storage/.test(text(d.querySelector('h2') || d)));
const lastToast = (type) => [...toasts.list].reverse().find((t) => t.type === type)?.message || '';
const attachedNames = () => [...(bulkDialog()?.querySelectorAll('ul[aria-label="Attached files"] li span[title]') || [])].map((s) => s.getAttribute('title'));
const pickFiles = async (input, files) => {
  await act(async () => {
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
  });
  await settle(14);
};

const MB = 1024 * 1024;
const { store } = mock;
store.clear();
store.set('SubAccount/acc1', { name: 'Acme', timezone: 'Asia/Kolkata', agency_id: 'ag1' });
store.set('CustomValue/v1', { sub_account_id: 'acc1', name: 'Offer Code', value: 'DIWALI20' });
const media = (id, name, content_type, size, extra = {}) => store.set(`MediaFile/${id}`, {
  sub_account_id: 'acc1', name, content_type, size, folder: 'root', storage_path: `accounts/acc1/media/root/1_${name}`,
  url: `https://firebasestorage.googleapis.com/v0/b/test.appspot.com/o/accounts%2Facc1%2Fmedia%2Froot%2F1_${encodeURIComponent(name)}?alt=media&token=t`,
  created_at: '2026-11-20T10:00:00.000Z', updated_at: '2026-11-20T10:00:00.000Z', tags: [], ...extra,
});
media('m_hero', 'hero.png', 'image/png', 240000, { width: 1200, height: 600 });
media('m_banner', 'banner.webp', 'image/webp', 90000, { width: 800, height: 300 });
media('m_menu', 'menu.pdf', 'application/pdf', 2 * MB);
media('m_zip', 'catalogue.zip', 'application/zip', 9 * MB);
const STATUS = { provider: 'ses', connected: true, mode: 'platform', platform_available: true, from_email: '', sender_name: 'Acme', effective_from: 'no-reply@nirantar.test', effective_name: 'Acme', problem: null, has_sendgrid_key: false, domain: null };
mock.callables.getEmailStatus = async () => STATUS;
mock.callables.listMailboxConnections = async () => ({ connections: [], configured: { google: true, microsoft: true } });
mock.callables.mediaLibrary = async (p) => (p.action === 'status' ? { limitBytes: null } : {});
let started = null;
let tested = null;
mock.callables.startBulkMessage = async (p) => { started = p; return { success: true, actionId: 'new1', eligible: 3, skipped: 0, status: 'in_progress', batches: 1 }; };
mock.callables.sendBulkTestEmail = async (p) => { tested = p; return { success: true, to: 'agent@example.com' }; };

const contacts = [
  { id: 'c1', sub_account_id: 'acc1', first_name: 'Troy', last_name: 'Tarantino', email: 'troy@example.com' },
  { id: 'c2', sub_account_id: 'acc1', first_name: 'Asha', last_name: 'Rao', email: 'asha@example.com' },
  { id: 'c3', sub_account_id: 'acc1', first_name: 'Ravi', last_name: 'K', email: 'ravi@example.com' },
];

document.body.innerHTML = '<div id="root"></div>';
const root = createRoot(document.getElementById('root'));
await act(async () => {
  root.render(h(MemoryRouter, { initialEntries: ['/account/acc1/contacts'] }, h(Routes, null, h(Route, { path: '/account/:accountId/*', element: h(BulkEmailModal, { open: true, onClose: () => {}, selectedContacts: contacts, accountId: 'acc1' }) }))));
});
await settle(14);

// ---- the dialog --------------------------------------------------------------------------------------------------
check('dialog opens: Bulk Email', Boolean(bulkDialog()), text().slice(0, 300));
check('the sender comes from the email status (AWS SES), never "SendGrid"', text(bulkDialog()).includes('no-reply@nirantar.test') && !/sendgrid/i.test(text(bulkDialog())), text(bulkDialog()).slice(0, 600));
check('toolbar: Insert image (Media Storage), emoji, custom values, more', ['Insert image', 'Insert emoji', 'Custom values', 'More options'].every((l) => btn(l, bulkDialog())), [...bulkDialog().querySelectorAll('button')].map((b) => b.getAttribute('aria-label')).filter(Boolean).join(','));
check('Attachments: Add from Media Storage and Upload from computer, with the limits', Boolean(btn('Add from Media Storage', bulkDialog())) && Boolean(btn('Upload from computer', bulkDialog())) && text(bulkDialog()).includes('Up to 5 files, 10 MB in total') && text(bulkDialog()).includes('Uploads are saved in Media Storage'));

await setValue(byId('bulk-email-name'), 'November newsletter');
const subject = [...bulkDialog().querySelectorAll('input')].find((i) => i.placeholder === 'Hello {{first_name}}');
await setValue(subject, 'News for {{first_name}}');
const body = byId('bulk-email-body');
await setValue(body, '<p>Hi {{first_name}}, use {{custom_values.offer_code}}</p>\n');

// ---- a picture from Media Storage into the email ---------------------------------------------------------------------
await click(btn('Insert image', bulkDialog()), 'Insert image');
check('Insert image opens Media Storage for pictures', Boolean(pickerDialog()) && /Choose an image from Media Storage/.test(text(pickerDialog())), text(pickerDialog() || document.body).slice(0, 300));
check('the picker lists the pictures, not the PDF / zip', Boolean(btn('Choose hero.png', pickerDialog())) && Boolean(btn('Choose banner.webp', pickerDialog())) && !btn('Choose menu.pdf', pickerDialog()), [...(pickerDialog()?.querySelectorAll('button[aria-label^="Choose"]') || [])].map((b) => b.getAttribute('aria-label')).join(', '));
await click(btn('Choose hero.png', pickerDialog()), 'hero.png');
await click(btn('Use Image', pickerDialog()), 'Use Image');
check('the picker closes', !pickerDialog());
check('the picture goes in the email as an <img> that fits phones (600 px wide at most)', /<p>Hi \{\{first_name\}\}, use \{\{custom_values\.offer_code\}\}<\/p>\n<img src="https:\/\/firebasestorage\.googleapis\.com\/[^"]+1_hero\.png[^"]*" alt="hero" width="600" style="display:block;max-width:100%;height:auto;border:0" \/>/.test(body.value), body.value);
const frame = bulkDialog().querySelector('iframe[title="Email preview"]');
check('the preview shows it, merge tags filled in', frame && /<img src="https:[^"]+hero\.png/.test(frame.getAttribute('srcdoc')) && frame.getAttribute('srcdoc').includes('Hi Troy, use DIWALI20'), frame?.getAttribute('srcdoc'));

const before = body.value;
await click(btn('Insert image', bulkDialog()));
await click(btn('Choose banner.webp', pickerDialog()), 'banner.webp');
await click(btn('Use Image', pickerDialog()));
check('a WebP picture is refused: email apps can\'t show it', body.value === before && /can't show WEBP pictures\. Use a JPG, PNG or GIF/.test(lastToast('error')), `${lastToast('error')} | ${body.value.length}`);

await click(btn('Plain text', bulkDialog()));
await click(btn('Insert image', bulkDialog()));
check('plain text: no picker, the person is told pictures need the HTML editor', !pickerDialog() && /Pictures need the HTML editor/.test(lastToast('info')), lastToast('info'));
await click(btn('HTML editor', bulkDialog()));

// ---- files from Media Storage ----------------------------------------------------------------------------------------
await click(btn('Add from Media Storage', bulkDialog()), 'Add from Media Storage');
check('Add from Media Storage opens the picker for any file', Boolean(pickerDialog()) && /Choose a file from Media Storage/.test(text(pickerDialog())) && Boolean(btn('Choose menu.pdf', pickerDialog())), text(pickerDialog() || document.body).slice(0, 300));
await click(btn('Choose menu.pdf', pickerDialog()), 'menu.pdf');
await click(btn('Choose catalogue.zip', pickerDialog()), 'catalogue.zip');
await click(btn('Use 2 files', pickerDialog()), 'Use 2 files');
check('menu.pdf is attached; the zip would pass 10 MB in total and is refused', JSON.stringify(attachedNames()) === '["menu.pdf"]' && /Attachments are limited to 10 MB in total; these add up to 11 MB/.test(lastToast('error')), `${JSON.stringify(attachedNames())} ${lastToast('error')}`);
check('the attached files are counted', text(bulkDialog()).includes('1 of 5 files, 2.0 MB') || /1 of 5 files, 2(\.0)? MB/.test(text(bulkDialog())), text(bulkDialog()).match(/\d of 5 files[^·]*/)?.[0]);

// ---- upload from the computer: saved in Media Storage, then attached ---------------------------------------------------
const input = bulkDialog().querySelector('input[data-testid="bulk-email-upload"]');
const uploadsBefore = mock.uploads.length;
await pickFiles(input, [new w.File(['MZ'], 'tool.exe', { type: 'application/x-msdownload' })]);
check('a program is refused before anything is uploaded', mock.uploads.length === uploadsBefore && /refuse \.exe files/.test(lastToast('error')) && JSON.stringify(attachedNames()) === '["menu.pdf"]', `${mock.uploads.length - uploadsBefore} ${lastToast('error')}`);
await pickFiles(input, [new w.File(['%PDF-1.4 flyer'], 'flyer.pdf', { type: 'application/pdf' })]);
const up = mock.uploads.at(-1);
const savedId = [...store.keys()].find((k) => k.startsWith('MediaFile/') && store.get(k).name === 'flyer.pdf')?.split('/')[1];
check('the upload lands in Media Storage (its folder and a MediaFile record)', mock.uploads.length === uploadsBefore + 1 && /^accounts\/acc1\/media\/root\/\d+_flyer\.pdf$/.test(up?.path) && up.contentType === 'application/pdf' && Boolean(savedId) && store.get(`MediaFile/${savedId}`).sub_account_id === 'acc1', JSON.stringify(up));
check('...and is attached, with a note that it is in Media Storage', JSON.stringify(attachedNames()) === '["menu.pdf","flyer.pdf"]' && /"flyer\.pdf" is saved in Media Storage and attached/.test(lastToast('success')), `${JSON.stringify(attachedNames())} ${lastToast('success')}`);
check('the preview lists the attached files', /menu\.pdf, flyer\.pdf/.test(text(bulkDialog().querySelector('[data-testid="bulk-email-preview"]'))));

// ---- test email and send ---------------------------------------------------------------------------------------------
await click(btn('Send Test to Me', bulkDialog()), 'Send Test to Me');
check('the test email carries the files, the editor and the picture', tested && JSON.stringify(tested.attachments) === JSON.stringify([{ media_id: 'm_menu' }, { media_id: savedId }]) && tested.format === 'html' && /<img src=/.test(tested.body) && tested.accountId === 'acc1', JSON.stringify(tested));
check('...and says where it went', /Test email sent to agent@example\.com/.test(lastToast('success')));

await click(btn('Remove menu.pdf', bulkDialog()), 'Remove menu.pdf');
check('a file can be removed', JSON.stringify(attachedNames()) === '["flyer.pdf"]', JSON.stringify(attachedNames()));
check('Send Email waits for the consent', btn('Send Email', bulkDialog()).disabled);
await click(byId('bulk-email-consent'));
check('consent ticked: Send Email is enabled', !btn('Send Email', bulkDialog()).disabled, text(bulkDialog().querySelector('[role="status"]')));
await click(btn('Send Email', bulkDialog()), 'Send Email');
check('startBulkMessage gets the email with the picture and the file by Media Storage id', started && started.channel === 'email' && started.action_name === 'November newsletter' && started.subject === 'News for {{first_name}}'
  && /<img src="https:[^"]+hero\.png/.test(started.body) && JSON.stringify(started.attachments) === JSON.stringify([{ media_id: savedId }]) && started.contactIds.join() === 'c1,c2,c3' && started.consent === true, JSON.stringify(started));
check('the person is told it is on its way', /Sending Email to 3 contacts/.test(lastToast('success')), lastToast('success'));

await act(async () => { root.unmount(); });
check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
check('nothing outside the VPS API was asked for', vpsApi.unknown.length === 0, [...new Set(vpsApi.unknown)].join(', '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
