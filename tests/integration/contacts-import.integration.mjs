/**
 * Integration test: Contacts > Import (ImportWizard) with custom fields, mounted for real in jsdom against the
 * in-memory Firebase fake (firebase-mock.js). What a person sees and what gets saved:
 *   the Field picker lists standard fields, then this sub-account's CONTACT custom fields by folder with their type -
 *   never Opportunity / Business fields, never a second "Email" - and filters as you type; a field one column uses is
 *   disabled for the others; columns auto-match by name (an exact custom field name beats a standard synonym)
 *   the review step lists which columns fill which custom fields
 *   created contacts get custom values in custom_fields[<field id>] in their type; an existing contact is updated one
 *   field path at a time (other custom values untouched); values that don't fit are left out and listed with their
 *   row in the Bulk Action (outcome "warning"), the row itself is imported
 *   once a file was chosen, every way out asks first (Cancel, X, Escape, Back on step 1, a link, navigate(), browser
 *   Back, closing the tab); nothing is asked before that, or when the import was started. The same for the review
 *   windows of quick contact / company imports and the opportunity import, and for cancelling a running import
 *   a large sub-account (over 2,000 contacts) is never downloaded: only the file's own matches are read; contacts are
 *   saved in batches; a large import's smart list holds its tag, not thousands of ids
 * Run: node tests/integration/contacts-import.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/contacts/import', pretendToBeVisual: true });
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
console.warn = () => {};
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  // No HMR WebSocket: another vite holding port 24678 must not fail this test.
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
// Bulk jobs and Bulk Actions are VPS only (Firebase is sign-in only): the in-memory server answers through a fake VPS API
const { backendEnv: vpsBackendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv: vpsEffectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
const { installVpsFakeApi } = await import('./vps-fake-api.mjs');
installVpsFakeApi({ mock, backendEnv: vpsBackendEnv, effectiveEnv: vpsEffectiveEnv, accounts: [] });
const { installStoreApi } = await import('./store-api.mjs');
installStoreApi({ mock, auth: (await server.ssrLoadModule('/src/lib/firebase.js')).auth }); // Firebase-zero: contact / tag / phone reads of the VPS
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
// The import runs on the server: its callables answer with the real Cloud Functions code on the same store.
const { connectServerJobs } = await import('./server-jobs-bridge.mjs');
const serverJobs = connectServerJobs(mock);
const { default: ImportWizard } = await server.ssrLoadModule('/src/components/contacts/ImportWizard.jsx');
const { MemoryRouter, BrowserRouter, Routes, Route, Link, useNavigate, useLocation } = await server.ssrLoadModule('react-router-dom');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => el.textContent.replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const typeInto = async (input, value) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
  await settle(3);
};

const { store, log } = mock;
const cf = (id, field_name, field_type, object_type, extra = {}) => store.set(`CustomField/${id}`, {
  field_name, field_type, object_type, sub_account_id: 'acc1', unique_key: `{{${object_type.toLowerCase()}.${field_name.toLowerCase().replace(/\s+/g, '_')}}}`, ...extra,
});
store.clear();
cf('f1ind', 'Industry', 'text', 'Contact', { folder: 'Additional Info' });
cf('2desig', 'Designation', 'text', 'Contact', { folder: 'Additional Info' });
cf('tier', 'Lead Tier', 'dropdown', 'Contact', { options: ['Gold', 'Silver'] });
cf('9anniv', 'Anniversary', 'date', 'Contact');
cf('vip', 'VIP', 'checkbox', 'Contact');
cf('emailcopy', 'Email', 'text', 'Contact', { folder: 'Contact' });
cf('srccopy', 'Contact Source', 'dropdown', 'Contact', { folder: 'Contact' });
cf('dealv', 'Deal Value', 'number', 'Opportunity', { folder: 'Opportunity Details' });
cf('bizweb', 'Business Website', 'text', 'Business', { folder: 'Company Info' });
cf('other', 'Industry', 'text', 'Contact', { sub_account_id: 'acc2' }); // another sub-account's field
store.set('Contact/old1', { sub_account_id: 'acc1', first_name: 'Old', email: 'old@x.com', phone: '+919800000001', tags: [], custom_fields: { keep: 'stay', f1ind: 'Retail' } });
// The duplicate rule: a row with a new email but this contact's phone leaves it as it is (no email filled in either).
store.set('Contact/phone1', { sub_account_id: 'acc1', first_name: 'Phil', phone: '+91 98111 00002', tags: [], custom_fields: {} });

const CSV = [
  'First Name,Email,Phone,Designation,Industry,Contact Source,Tier,Anniversary,VIP,Deal Value',
  'Asha,asha@x.com,+919876543210,Owner,Dental,Website,gold,15/08/2015,Yes,5000',
  'Old,old@x.com,+919800000009,Manager,Health,,silver,31/02/2020,maybe,',
].join('\n');
// The import below also has a row matching Phil only by phone (the cancel tests further down use the two-row CSV).
const IMPORT_CSV = [CSV, 'Someone Else,someone.else@x.com,098111 00002,,,,,,,'].join('\n');

const container = document.getElementById('root');
const root = createRoot(container);
let closed = false;
await act(async () => {
  root.render(h(MemoryRouter, null, h(ImportWizard, { variant: 'page', accountId: 'acc1', onClose: () => { closed = true; }, onComplete: () => {} })));
});
await settle();

// Step 1 -> 2
await click(btn('Continue'));
const input = container.querySelector('input[type="file"]');
const file = new w.File([IMPORT_CSV], 'leads.csv', { type: 'text/csv' });
Object.defineProperty(input, 'files', { value: [file], configurable: true });
await act(async () => { input.dispatchEvent(new w.Event('change', { bubbles: true })); });
await settle(15);
check('the file is read', text().includes('leads.csv'), text().slice(0, 300));
const ruleLine = () => document.querySelector('[data-duplicate-rule]')?.textContent || '';
check('step 2: one line explains the duplicate rule (email updates, phone only leaves it unchanged)', /same email updates that contact/.test(ruleLine()) && /additional phone/.test(ruleLine()) && /same phone only leaves it unchanged/.test(ruleLine()) && /neither creates a new contact/.test(ruleLine()), ruleLine());
await click(btn('Continue'));
check('step 3: mapping table', text().includes('Mapped columns'), text().slice(0, 300));

const picker = (col) => [...container.querySelectorAll('button[aria-haspopup="listbox"]')].find((b) => (b.getAttribute('aria-label') || '').startsWith(`Field for column ${col}: `));
const label = (col) => picker(col)?.textContent.replace(/\s+/g, ' ').trim();
check('auto-match: standard fields by name', label('First Name') === 'First Name' && label('Email') === 'Email' && label('Contact Source') === 'Contact Source', [label('First Name'), label('Email'), label('Contact Source')].join(' | '));
check('auto-match: an exact custom field name beats the standard synonym (Designation is not Job Title)', label('Designation') === 'Designation · Single line', label('Designation'));
check('auto-match: custom fields show their type', label('Industry') === 'Industry · Single line' && label('Anniversary') === 'Anniversary · Date' && label('VIP') === 'VIP · Checkbox', [label('Industry'), label('Anniversary'), label('VIP')].join(' | '));
check('auto-match: an Opportunity field name is never matched for contacts', label('Deal Value') === 'Please select', label('Deal Value'));
check('a header that is not a field name stays unmapped', label('Tier') === 'Please select', label('Tier'));

// Open the picker of the unmapped "Tier" column.
await click(picker('Tier'));
const listbox = () => document.querySelector('[role="listbox"]');
const groups = () => [...(listbox()?.querySelectorAll('[role="group"]') || [])].map((g) => g.getAttribute('aria-label'));
const options = () => [...(listbox()?.querySelectorAll('[role="option"]') || [])];
const optionText = () => options().map((o) => o.textContent.replace(/\s+/g, ' ').trim());
check('picker: "Do not import" first, then Standard fields, then custom fields by folder', optionText()[0] === 'Do not import' && groups()[0] === 'Standard fields' && groups().includes('Additional Info') && groups().at(-1) === 'Custom fields', JSON.stringify(groups()));
check('picker: only this sub-account\'s Contact custom fields', ['Industry', 'Designation', 'Lead Tier', 'Anniversary', 'VIP'].every((n) => optionText().some((t) => t.startsWith(n))), JSON.stringify(optionText()));
check('picker: no Opportunity / Business fields', !optionText().some((t) => /Deal Value|Business Website/.test(t)), JSON.stringify(optionText()));
check('picker: a custom field copying a standard one is not listed twice', optionText().filter((t) => t.startsWith('Email')).length === 1 && optionText().filter((t) => t.startsWith('Contact Source')).length === 1, JSON.stringify(optionText()));
check('picker: each option shows its type', optionText().some((t) => t.startsWith('Lead Tier') && t.endsWith('Dropdown')), JSON.stringify(optionText()));
const industryOpt = options().find((o) => o.textContent.includes('Industry'));
check('picker: a field another column uses is disabled', industryOpt?.getAttribute('aria-disabled') === 'true' && industryOpt.textContent.includes('used: Industry'), industryOpt?.outerHTML?.slice(0, 200));
check('picker: "Create custom field" link and "Refresh fields"', Boolean(document.querySelector('a[href="/account/acc1/settings-account?tab=custom-fields"]')) && Boolean(btn('Refresh fields')), '');

const search = document.querySelector('input[aria-label="Search fields"]');
await typeInto(search, 'tier');
check('picker: typing filters the list', optionText().length === 1 && optionText()[0].startsWith('Lead Tier'), JSON.stringify(optionText()));
await typeInto(search, 'zzz');
check('picker: nothing matches', options().length === 0 && text(listbox()).includes('No field matches'), text(listbox() || document.body).slice(0, 120));
await typeInto(search, 'lead');
await click(options().find((o) => o.textContent.includes('Lead Tier')));
check('picking a field maps the column', label('Tier') === 'Lead Tier · Dropdown' && !listbox(), label('Tier'));

// "Don't import data in N unmapped columns" is off by default: Continue waits until every column is mapped or skipped.
const unmappedBox = () => [...container.querySelectorAll('label')].find((l) => /Don't import data in \d+ unmapped column/.test(l.textContent))?.querySelector('input');
check('unmapped columns: the box is unticked by default and Continue is blocked', unmappedBox()?.checked === false && btn('Continue').disabled && text().includes("Don't import data in 1 unmapped column") && text().includes('Map or skip 1 column to continue'), text().slice(-400));
await act(async () => { unmappedBox().click(); });
await settle(3);
check('unmapped columns: ticking the box lets you continue', !btn('Continue').disabled && !text().includes('Map or skip'), String(btn('Continue').disabled));
await act(async () => { unmappedBox().click(); });
await settle(3);
await click(picker('Deal Value'));
await click(options().find((o) => o.textContent.includes('Do not import')));
check('unmapped columns: setting the last one to "Do not import" also lets you continue', !btn('Continue').disabled && !unmappedBox() && label('Deal Value') === 'Please select', `${btn('Continue').disabled} ${label('Deal Value')}`);

// Step 4: review
await click(btn('Continue'));
check('review: custom fields count and which column fills which field', text().includes('Custom fields (5)') && text().includes('Tier') && text().includes('Lead Tier (Custom fields · Dropdown)') && text().includes('Designation (Additional Info · Single line)'), text().slice(text().indexOf('Custom fields ('), text().indexOf('Custom fields (') + 400));
const consent = [...container.querySelectorAll('input[type="checkbox"]')].at(-1);
await act(async () => { consent.click(); });
await settle(3);
await click(btn('Start Import'));
await settle(40);
await serverJobs.idle();
await settle(5);
check('the wizard closes and the import runs in the background', closed, '');

const contacts = [...store.entries()].filter(([k]) => k.startsWith('Contact/'));
const asha = contacts.find(([, v]) => v.email === 'asha@x.com')?.[1];
check('created contact: custom values under their field ids, in their type', JSON.stringify(asha?.custom_fields) === JSON.stringify({ '2desig': 'Owner', f1ind: 'Dental', tier: 'Gold', '9anniv': '2015-08-15', vip: true }), JSON.stringify(asha?.custom_fields));
check('created contact: standard fields at the top level, nothing stray', asha?.source === 'Website' && asha?.first_name === 'Asha' && !('designation' in asha) && !('industry' in asha) && !('deal_value' in asha) && !('job_title' in asha) && !Object.keys(asha).some((k) => k.startsWith('_')), JSON.stringify(asha));

const upd = log.filter((l) => l.key === 'Contact/old1').map((l) => l.data);
const patch = upd[0] || {};
check('existing contact: only the mapped custom fields, one field path each', patch['custom_fields.f1ind'] === 'Health' && patch['custom_fields.2desig'] === 'Manager' && patch['custom_fields.tier'] === 'Silver' && !('custom_fields' in patch) && !('custom_fields.keep' in patch), JSON.stringify(patch));
check('existing contact: values that don\'t fit are left out', !('custom_fields.9anniv' in patch) && !('custom_fields.vip' in patch), JSON.stringify(patch));
check('email match: the new phone replaces the old one, which is kept in additional_phones', patch.phone === '+919800000009' && JSON.stringify(patch.additional_phones) === JSON.stringify(['+919800000001']), JSON.stringify(patch));
const phil = store.get('Contact/phone1');
check('phone-only match: the existing contact is left exactly as it is, and no duplicate is made', log.every((l) => l.key !== 'Contact/phone1') && phil.first_name === 'Phil' && !phil.email && !contacts.some(([, v]) => v.email === 'someone.else@x.com'), JSON.stringify([phil, log.filter((l) => l.key === 'Contact/phone1')]));

const action = [...store.entries()].find(([k, v]) => k.startsWith('BulkAction/') && v.type === 'contacts_import')?.[1];
const warnings = (action?.errors || []).filter((e) => e.outcome === 'warning');
check('bulk action: completed, 1 created, 1 updated, 1 row with values left out', action?.status === 'completed' && action?.stats?.created === 1 && action?.stats?.updated === 1 && action?.stats?.warnings === 1 && action?.stats?.failed === 0, JSON.stringify(action?.stats) + action?.status);
check('summary counts: 1 created / 1 updated by email / 1 left unchanged by phone', action?.stats?.created === 1 && action?.stats?.updated_by_email === 1 && action?.stats?.unchanged_by_phone === 1 && !action?.stats?.duplicates, JSON.stringify(action?.stats));
check('the phone-matched row is reported: "matched existing contact by phone - left unchanged"', (action?.errors || []).some((e) => e.row === 4 && e.outcome === 'skipped' && e.reason === 'Matched existing contact by phone - left unchanged'), JSON.stringify(action?.errors));
const { statTiles, normalizeAction } = await server.ssrLoadModule('/src/lib/bulkActionModel.js');
const tiles = statTiles(normalizeAction({ id: 'x', ...action }));
const tile = (key) => tiles.find((t) => t.key === key);
check('Bulk Actions tiles: Created, Updated by email, Left unchanged (phone match)', tile('created')?.value === 1 && tile('updated_by_email')?.label === 'Updated by email' && tile('updated_by_email')?.value === 1 && tile('unchanged_by_phone')?.label === 'Left unchanged (phone match)' && tile('unchanged_by_phone')?.value === 1, JSON.stringify(tiles));
const { getActiveImport } = await server.ssrLoadModule('/src/lib/backgroundImport.js');
const importResult = getActiveImport()?.result || {};
check('import result: created / updated by email / left unchanged by phone', importResult.imported === 1 && importResult.updatedByEmail === 1 && importResult.unchangedByPhone === 1, JSON.stringify(importResult));
check('bulk action: each value left out is listed with its row and reason', warnings.length === 2 && warnings.every((e) => e.row === 3) && warnings.some((e) => /Anniversary/.test(e.reason)) && warnings.some((e) => /VIP/.test(e.reason)), JSON.stringify(action?.errors));

await act(async () => root.unmount());

// ---- cancelling ------------------------------------------------------------------------------------------------
let ui = null;
const mount = async (el) => {
  document.body.innerHTML = '<div id="root"></div>';
  ui = createRoot(document.getElementById('root'));
  await act(async () => { ui.render(h(React.Fragment, null, el, h(ConfirmHost))); });
  await settle();
};
const unmount = async () => { await act(async () => ui.unmount()); };
const dialog = () => document.querySelector('[data-confirm-host]');
const asked = () => Boolean(dialog()) && text(dialog()).includes('Cancel this import?');
const answer = async (label) => { await click(btn(label, dialog())); };
const key = async (k, el = document.activeElement || document.body) => {
  await act(async () => { el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
  await settle(4);
};
const closingTabAsks = () => { const e = new w.Event('beforeunload', { cancelable: true }); w.dispatchEvent(e); return e.defaultPrevented; };
const chooseFile = async (csv = CSV, name = 'leads.csv') => {
  const el = document.querySelector('input[type="file"]');
  Object.defineProperty(el, 'files', { value: [new w.File([csv], name, { type: 'text/csv' })], configurable: true });
  await act(async () => { el.dispatchEvent(new w.Event('change', { bubbles: true })); });
  await settle(15);
};

let closes = 0;
const IMPORT = '/account/acc1/contacts/import';
function ImportPage() {
  const navigate = useNavigate();
  return h('div', null, h(Link, { to: '/account/acc1/opportunities' }, 'Opportunities'),
    h('button', { onClick: () => navigate('/account/acc1/calendar') }, 'Calendar shortcut'),
    h('button', { onClick: () => navigate(`${IMPORT}?tip=1`) }, 'Same page'),
    h(ImportWizard, { variant: 'page', accountId: 'acc1', onClose: () => { closes += 1; navigate('/account/acc1/contacts'); }, onComplete: () => {} }));
}
function Other() { const l = useLocation(); return h('div', null, `AT ${l.pathname}`, h(Link, { to: IMPORT }, 'Open import')); }
const app = h(BrowserRouter, null, h(Routes, null, h(Route, { path: IMPORT, element: h(ImportPage) }), h(Route, { path: '*', element: h(Other) })));
const path = () => w.location.pathname;
w.history.replaceState(null, '', '/account/acc1/contacts');
await mount(app);
const openImport = async () => { await click([...document.querySelectorAll('a')].find((a) => a.textContent === 'Open import')); };
const onImport = () => path() === IMPORT && text().includes('Import Data');

await openImport();
check('cancel: the import page is open', onImport(), path());
check('cancel: nothing entered: closing the tab is not held', !closingTabAsks());
await key('Escape', document.body);
check('cancel: nothing entered: Escape on the page does nothing', onImport() && !dialog());
await click(btn('Cancel'));
check('cancel: nothing entered: Cancel closes without a question', closes === 1 && path() === '/account/acc1/contacts' && !dialog(), `${closes} ${path()}`);

await openImport();
await click(btn('Continue'));
await chooseFile();
check('cancel: the file and its rows are shown', text().includes('leads.csv') && text().includes('2 rows'), text().slice(0, 600));
await click(btn('Cancel'));
check('cancel: with a file chosen, Cancel asks', asked() && onImport(), text(dialog() || document.body).slice(0, 200));
check('cancel: it says what is lost', text(dialog()).includes('Nothing has been imported yet') && text(dialog()).includes('leads.csv') && text(dialog()).includes('2 rows') && text(dialog()).includes('will be discarded'), text(dialog()));
check('cancel: buttons "Yes, Cancel Import" and "Keep Editing"', Boolean(btn('Yes, Cancel Import', dialog())) && Boolean(btn('Keep Editing', dialog())));
check('cancel: the question is a dialog on top, with the keyboard inside', dialog().getAttribute('role') === 'alertdialog' && dialog().className.includes('z-[60]') && dialog().contains(document.activeElement), `${dialog().className} ${document.activeElement?.outerHTML?.slice(0, 80)}`);
await answer('Keep Editing');
check('cancel: Keep Editing keeps everything', !dialog() && onImport() && text().includes('leads.csv') && closes === 1);
await click(btn('Close import'));
check('cancel: X asks', asked());
await key('Escape', dialog());
check('cancel: Escape in the question keeps editing', !dialog() && onImport());
await key('Escape', document.body);
check('cancel: Escape in the wizard asks', asked());
await answer('Keep Editing');
await click(btn('Back'));
check('cancel: Back to step 1 does not ask', !dialog() && text().includes('What are you importing?'));
await click(btn('Back'));
check('cancel: Back out of step 1 asks', asked());
await answer('Keep Editing');
await click(btn('View bulk actions'));
check('cancel: leaving for the bulk actions asks', asked());
await answer('Keep Editing');

await click([...document.querySelectorAll('a')].find((a) => a.textContent === 'Opportunities'));
check('cancel: a link to another page asks and the page stays', asked() && onImport(), path());
await answer('Keep Editing');
await click(btn('Calendar shortcut'));
check('cancel: navigate() to another page asks and the page stays', asked() && onImport(), path());
await answer('Keep Editing');
await click(btn('Same page'));
check('cancel: the same page with another ?query is not held', !dialog() && onImport() && w.location.search === '?tip=1', w.location.href);
await act(async () => { w.history.go(-2); }); // past the ?query entry, off the page
await settle(12);
check('cancel: browser Back asks and the page stays', asked() && onImport() && w.location.search === '?tip=1', `${w.location.href} ${Boolean(dialog())}`);
await answer('Keep Editing');
check('cancel: closing or reloading the tab is held', closingTabAsks());

await click(btn('Continue'));
await click(btn('Continue'));
check('cancel: on the mapping step', text().includes('Mapped columns'));
await click([...document.querySelectorAll('button[aria-haspopup="listbox"]')][0]);
check('cancel: the field picker is open', Boolean(document.querySelector('[role="listbox"]')));
await key('Escape', document.querySelector('input[aria-label="Search fields"]'));
check('cancel: Escape closes the field picker, not the import', !dialog() && !document.querySelector('[role="listbox"]') && onImport());
await click(btn('Cancel'));
check('cancel: the mapping is named as lost too', asked() && text(dialog()).includes('the column mapping'), text(dialog() || document.body).slice(0, 300));
await answer('Keep Editing');

await act(async () => { w.history.go(-2); });
await settle(12);
check('cancel: browser Back asks again', asked() && onImport());
await answer('Yes, Cancel Import');
await settle(12);
check('cancel: Yes after browser Back goes back', path() === '/account/acc1/contacts' && text().includes('AT /account/acc1/contacts'), path());
check('cancel: nothing is held afterwards', !closingTabAsks());

await openImport();
await click(btn('Continue'));
await chooseFile();
await click(btn('Remove file'));
await click(btn('Cancel'));
check('cancel: with the file removed again nothing is asked', !dialog() && path() === '/account/acc1/contacts' && closes === 2, `${closes} ${path()}`);
await openImport();
await click(btn('Continue'));
await chooseFile();
await click([...document.querySelectorAll('a')].find((a) => a.textContent === 'Opportunities'));
await answer('Yes, Cancel Import');
check('cancel: Yes after a link goes where the link leads', path() === '/account/acc1/opportunities', path());
await openImport();
await click(btn('Continue'));
await chooseFile();
await click(btn('Cancel'));
await answer('Yes, Cancel Import');
check('cancel: Yes closes the import', closes === 3 && path() === '/account/acc1/contacts', `${closes} ${path()}`);
check('cancel: no contact was written by any of it', ![...store.entries()].some(([k, v]) => k.startsWith('Contact/') && v.import_file === 'leads.csv' && v.email !== 'asha@x.com'));
await unmount();

// The overlay opened on another page
closes = 0;
await mount(h(MemoryRouter, null, h(ImportWizard, { accountId: 'acc1', onClose: () => { closes += 1; } })));
await key('Escape', document.body);
check('cancel: overlay with nothing entered: Escape closes it', closes === 1 && !dialog());
await click(btn('Continue'));
await chooseFile();
await key('Escape', document.body);
check('cancel: overlay with a file: Escape asks', asked() && closes === 1);
await answer('Yes, Cancel Import');
check('cancel: overlay: Yes closes it', closes === 2);
await unmount();

// Review windows: contacts quick import, companies, opportunities
for (const [what, mod, props] of [
  ['contacts review', '/src/components/contacts/ImportConfirmModal.jsx', { contacts: [{ first_name: 'A', email: 'a@x.com' }] }],
  ['companies review', '/src/components/contacts/ImportCompanyConfirmModal.jsx', { companies: [{ name: 'Acme' }] }],
]) {
  const { default: Review } = await server.ssrLoadModule(mod);
  let cancelled = 0;
  const el = (extra = {}) => h(MemoryRouter, null, h(Review, { open: true, fileName: 'quick.csv', onConfirm: () => {}, onCancel: () => { cancelled += 1; }, ...props, ...extra }));
  await mount(el());
  const own = () => [...document.querySelectorAll('[role="dialog"]')][0];
  await click(btn('Cancel', own()));
  check(`cancel: ${what}: Cancel asks`, asked() && text(dialog()).includes('quick.csv') && cancelled === 0, text(dialog() || document.body).slice(0, 200));
  await answer('Keep Reviewing');
  await key('Escape', own());
  check(`cancel: ${what}: Escape asks`, asked() && cancelled === 0);
  await answer('Keep Reviewing');
  check(`cancel: ${what}: it stays open and closing the tab is held`, Boolean(own()) && closingTabAsks());
  await click(btn('Close', own()) || [...own().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Close'));
  check(`cancel: ${what}: X asks`, asked());
  await answer('Yes, Cancel Import');
  check(`cancel: ${what}: Yes closes it`, cancelled === 1);
  await unmount();
  await mount(el({ importing: true }));
  await click(btn('Cancel', own()));
  check(`cancel: ${what}: while it imports it can't be closed, and closing the tab is held`, !dialog() && cancelled === 1 && closingTabAsks());
  await unmount();
}

const { default: ImportOpportunitiesModal } = await server.ssrLoadModule('/src/components/pipeline/ImportOpportunitiesModal.jsx');
const oppOpens = [];
const pipeline = { id: 'pl1', name: 'Sales', stages: [{ id: 's1', name: 'New' }] };
await mount(h(MemoryRouter, null, h(ImportOpportunitiesModal, { open: true, onOpenChange: (v) => oppOpens.push(v), accountId: 'acc1', activePipeline: pipeline, pipelines: [pipeline], contacts: [], assignees: [], subAccount: { id: 'acc1' } })));
await click(btn('Cancel'));
check('cancel: opportunities with nothing chosen: no question', !dialog() && oppOpens.join() === 'false', oppOpens.join());
await chooseFile('Opportunity Name,Value\nDeal one,100\n', 'deals.csv');
check('cancel: opportunities: the columns step', text().includes('Match your columns'), text().slice(0, 200));
await click(btn('Cancel'));
check('cancel: opportunities: Cancel asks', asked() && text(dialog()).includes('deals.csv') && oppOpens.length === 1, text(dialog() || document.body).slice(0, 200));
await answer('Keep Editing');
check('cancel: opportunities: Keep Editing keeps the file', text().includes('Match your columns') && closingTabAsks());
await key('Escape', document.querySelector('[role="dialog"]'));
check('cancel: opportunities: Escape asks', asked());
await answer('Yes, Cancel Import');
check('cancel: opportunities: Yes closes it', oppOpens.length === 2 && oppOpens[1] === false);
await unmount();

// ---- a large sub-account, a running import -----------------------------------------------------------------------
store.clear();
for (let i = 0; i < 2600; i++) {
  store.set(`Contact/old${String(i).padStart(5, '0')}`, { sub_account_id: 'big', first_name: `Old ${i}`, email: `old${i}@x.com`, phone: `+91 98${String(i).padStart(8, '0').slice(0, 3)} ${String(i).padStart(8, '0').slice(3)}`, tags: ['seeded'], created_date: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z` });
}
const bg = await server.ssrLoadModule('/src/lib/backgroundImport.js');
const { forgetContactCount, countContacts } = await server.ssrLoadModule('/src/lib/contactsData.js');
const { default: BackgroundImportPopup } = await server.ssrLoadModule('/src/components/contacts/BackgroundImportPopup.jsx');
const { cancelActiveImport } = bg;
forgetContactCount();
check('large: the count is cached', (await countContacts('big')) === 2600);
Object.assign(mock.reads, { docs: 0, byColl: {}, largest: 0 });
await mount(h(MemoryRouter, null, h(ImportWizard, { accountId: 'big', onClose: () => {} })));
check('large: opening the wizard does not read every contact', (mock.reads.byColl.Contact || 0) <= 300, JSON.stringify(mock.reads));
await unmount();

Object.assign(mock.reads, { docs: 0, byColl: {}, largest: 0 });
const rowsOf = (list) => list.map((r, i) => ({ status: 'lead', tags: [], sub_account_id: 'big', ...r, _row: i + 2 }));
const small = await act(async () => bg.runBackgroundImport({
  accountId: 'big', fileName: 'small.csv', importMode: 'create_update',
  contactsToImport: rowsOf([{ first_name: 'ById', email: 'x@x.com', _contact_id: 'old00007' }, { first_name: 'ByMail', email: 'OLD9@x.com' }, { first_name: 'ByPhone', phone: '9800000012' }, { first_name: 'New', email: 'new@x.com' }, { first_name: 'Only a name' }]),
}));
check('large: matched by Contact ID, email and phone (last 10 digits; a phone-only match is left unchanged), the rest created', small?.updated === 2 && small?.updatedByEmail === 1 && small?.unchangedByPhone === 1 && small?.imported === 2 && store.get('Contact/old00007').first_name === 'ById' && store.get('Contact/old00009').first_name === 'ByMail' && store.get('Contact/old00012').first_name === 'Old 12', JSON.stringify({ ...small, at: [store.get('Contact/old00007'), store.get('Contact/old00012')] }));
check('large: only a sample and the matches were read', mock.reads.byColl.Contact <= 310 && mock.reads.largest <= 300, JSON.stringify(mock.reads));
check('large: the cached count was dropped', (await countContacts('big')) === 2602, String(await countContacts('big')));
const again = await act(async () => bg.runBackgroundImport({ accountId: 'big', fileName: 'small.csv', importMode: 'create', contactsToImport: rowsOf([{ first_name: 'New', email: 'new@x.com' }, { first_name: 'Two', email: 'two@x.com' }, { first_name: 'x' }, { first_name: 'y' }, { first_name: 'Only a name' }]) }));
check('large: the same file again adds nothing twice (also a row with only a name)', again?.skippedDuplicates === 2 && again?.imported === 3, JSON.stringify(again));

const many = Array.from({ length: 1200 }, (_, i) => ({ first_name: `N${i}`, email: `n${i}@big.com` }));
Object.assign(mock.reads, { docs: 0, byColl: {}, largest: 0 });
const phases = new Set();
let heldWhileSending = false;
let heldOnServer = null;
const unsubscribe = bg.subscribeImport((j) => {
  if (bg.importPhaseLine(j)) phases.add(bg.importPhaseLine(j).replace(/[\d,]+ of/, 'N of'));
  if (j?.phase === 'uploading') heldWhileSending = heldWhileSending || closingTabAsks();
  if (j?.onServer && heldOnServer === null) heldOnServer = closingTabAsks();
});
const running = bg.runBackgroundImport({ accountId: 'big', fileName: 'many.csv', importMode: 'create', contactsToImport: rowsOf(many), createSmartList: true, smartListName: 'Many' });
const big = await act(async () => running);
unsubscribe();
const manyContacts = [...store.entries()].filter(([k, v]) => k.startsWith('Contact/') && v.import_file === 'many.csv');
check('large: 1,200 contacts imported, with one id each', big?.imported === 1200 && manyContacts.length === 1200, JSON.stringify(big));
check('large: sending the rows shows its progress', [...phases].some((x) => x === 'Sending the rows to the server… N of 1,200'), [...phases].join(' | '));
check('large: closing the tab is held only while the rows are sent, not while the server imports them', heldWhileSending && heldOnServer === false && !closingTabAsks(), `${heldWhileSending} ${heldOnServer}`);
const smart = [...store.entries()].find(([k, v]) => k.startsWith('SmartList/') && v.name === 'Many')?.[1];
check('large: its smart list knows its contacts by a key, not by thousands of ids or a tag', smart?.import_list === 'import_many' && !smart?.tag && !('contact_ids' in (smart || {})), JSON.stringify(smart || {}).slice(0, 200));
check('large: every new contact is in that list and got no tag from the import', manyContacts.every(([, c]) => c.import_lists?.[0] === 'import_many' && !(c.tags || []).some((t) => /^import/i.test(t))));

// Closing the tab while the server imports: nothing stops it, and it is never closed as "the tab went away".
serverJobs.pause();
let closedTabRun = bg.runBackgroundImport({ accountId: 'big', fileName: 'closed-tab.csv', importMode: 'create', contactsToImport: rowsOf(Array.from({ length: 900 }, (_, i) => ({ first_name: `T${i}`, email: `t${i}@tab.com` }))) });
for (let i = 0; i < 200 && !bg.getActiveImport()?.onServer; i++) await act(async () => { await new Promise((r) => setTimeout(r, 2)); });
const closedId = bg.getActiveImport()?.bulkActionId;
check('closed tab: the rows were sent and the job is on the server before the tab closes', Boolean(closedId) && bg.getActiveImport()?.onServer === true && !closingTabAsks(), JSON.stringify(bg.getActiveImport()));
// The tab closes: its page, its popup, its listener and its promise are gone.
bg.dismissActiveImport();
closedTabRun = null;
serverJobs.resume();
await serverJobs.idle();
const closedJob = store.get(`BulkAction/${closedId}`);
const tabContacts = [...store.values()].filter((v) => v.import_file === 'closed-tab.csv');
check('closed tab: the server imported every row anyway', closedJob?.status === 'completed' && closedJob.stats.created === 900 && tabContacts.length === 900, JSON.stringify(closedJob?.stats) + closedJob?.status);
check('closed tab: no "the browser tab running it was closed" stop', !/browser tab/.test(String(closedJob?.last_error || '')) && !closedJob?.interrupted, String(closedJob?.last_error));
await serverJobs.jobs.schedulerTick({ records: [{ id: closedId, ...closedJob }], now: Date.now() + 60 * 60 * 1000 });
check('closed tab: an hour later the scheduler leaves the finished job alone', store.get(`BulkAction/${closedId}`).status === 'completed');

// Cancelling a running import from the popup (imports started outside a sub-account page)
w.history.replaceState(null, '', '/contacts');
await mount(h(MemoryRouter, null, h(BackgroundImportPopup)));
let result;
serverJobs.pause(); // the server has not started on it yet when Cancel is pressed
await act(async () => { result = bg.runBackgroundImport({ accountId: 'big', fileName: 'cancel.csv', importMode: 'create', contactsToImport: rowsOf(Array.from({ length: 20000 }, (_, i) => ({ first_name: `Z${i}`, email: `z${i}@z.com` }))) }); await new Promise((r) => setTimeout(r, 60)); });
for (let i = 0; i < 80 && !(btn('Cancel') && bg.getActiveImport()?.onServer); i++) await settle(1);
check('running: once the server runs it, the popup offers Cancel, and Close (the import goes on without this tab)', Boolean(btn('Cancel')) && Boolean(btn('Close')) && text().includes('Running on the server: you can close this tab.'), text().slice(0, 300));
await act(async () => { btn('Cancel').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await new Promise((r) => setTimeout(r, 5)); });
check('running: it asks first', asked() && Boolean(btn('Keep Importing', dialog())) && Boolean(btn('Yes, Cancel Import', dialog())), text(dialog() || document.body).slice(0, 300));
await act(async () => { btn('Keep Importing', dialog()).dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
check('running: Keep Importing goes on', bg.getActiveImport()?.status === 'importing', JSON.stringify(bg.getActiveImport()?.status));
await act(async () => { cancelActiveImport(); });
const stopped = await act(async () => result);
serverJobs.resume();
check('running: a cancelled import stops early and says so', stopped?.cancelled === true && stopped.imported < 20000 && store.get(`BulkAction/${stopped.bulkActionId}`)?.status === 'cancelled', JSON.stringify(stopped));
await unmount();

// "Additional Emails" / "Additional Phones" columns map to the built-in lists of the primary Email / Phone (GoHighLevel's
// standard fields), never to the sub-account's old TEXT custom fields of the same name.
cf('addEmailsCf', 'Additional Emails', 'text', 'Contact');
cf('addPhonesCf', 'Additional Phones', 'text', 'Contact');
await mount(h(MemoryRouter, null, h(ImportWizard, { variant: 'page', accountId: 'acc1', onClose: () => {}, onComplete: () => {} })));
await click(btn('Continue'));
const dPicker = (col) => [...document.querySelectorAll('button[aria-haspopup="listbox"]')].find((b) => (b.getAttribute('aria-label') || '').startsWith(`Field for column ${col}: `));
const dLabel = (col) => dPicker(col)?.textContent.replace(/\s+/g, ' ').trim();
await chooseFile(['First Name,Email,Phone,Additional Emails,additional  phones,Other Emails', 'Ana,ana@x.com,+14075550100,"a2@x.com; a3@x.com",+14075550111|+14075550122,a4@x.com'].join('\n'), 'extras.csv');
await click(btn('Continue'));
await settle(10);
check('additional: "Additional Emails" auto-maps to the standard list', dLabel('Additional Emails') === 'Additional Emails', dLabel('Additional Emails'));
check('additional: "additional  phones" (any case / spacing) auto-maps to the standard list', dLabel('additional  phones') === 'Additional Phones', dLabel('additional  phones'));
check('additional: never to the old custom fields of the same name', !/Custom|Single line/.test(`${dLabel('Additional Emails')} ${dLabel('additional  phones')}`), `${dLabel('Additional Emails')} | ${dLabel('additional  phones')}`);
await click(dPicker('Other Emails'));
const pickerOptions = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent.replace(/\s+/g, ' ').trim());
check('additional: the picker lists them once, as standard fields', pickerOptions.filter((t) => t.startsWith('Additional Emails')).length === 1 && pickerOptions.filter((t) => t.startsWith('Additional Phones')).length === 1, JSON.stringify(pickerOptions.filter((t) => t.startsWith('Additional'))));
await unmount();
store.delete('CustomField/addEmailsCf');
store.delete('CustomField/addPhonesCf');

// Tags from data (docs/vps/TAGS_FROM_COLUMNS.md): a GoHighLevel export's "Tags" column (several tags per cell,
// different per row) maps to Tags; any column can also "add its value as a tag", with a preview of the tags it makes.
let tagsClosed = false;
await mount(h(MemoryRouter, null, h(ImportWizard, { variant: 'page', accountId: 'acc1', onClose: () => { tagsClosed = true; }, onComplete: () => {} })));
await click(btn('Continue'));
await chooseFile([
  'First Name,Email,Tags,State',
  'Gia,gia@ghl.test,"vip, Lead,  Website Form ",Florida',
  'Hal,hal@ghl.test,"Cold Call; New York",florida ',
  'Ivy,ivy@ghl.test,,Texas',
].join('\n'), 'ghl-export.csv');
await click(btn('Continue'));
await settle(10);
check('tags: the "Tags" column auto-maps to the Tags field', dLabel('Tags') === 'Tags', dLabel('Tags'));
const fieldPreview = () => document.querySelector('[data-testid="tags-field-preview-2"]')?.textContent || '';
check('tags: the Tags column shows the tags it gives (split on commas)', /own tags from this column/.test(fieldPreview()) && /Will create 5 tags, e\.g\./.test(fieldPreview()), fieldPreview());
const stateBox = () => document.querySelector('input[aria-label="Also add State value as a tag"]');
check('tags: every column has "Also add value as a tag", off by default', Boolean(stateBox()) && stateBox().checked === false && Boolean(document.querySelector('input[aria-label="Also add Email value as a tag"]')), String(Boolean(stateBox())));
await act(async () => { stateBox().click(); });
await settle(3);
const colPreview = () => document.querySelector('[data-testid="tag-column-preview-3"]')?.textContent || '';
check('tags: ticking it shows the preview ("florida " and "Florida" are one tag)', colPreview() === 'Will create 2 tags, e.g. Florida (2), Texas (1)', colPreview());
await typeInto(document.querySelector('input[aria-label="Tag prefix for State"]'), 'State:');
check('tags: a prefix shows in the preview', colPreview() === 'Will create 2 tags, e.g. State: Florida (2), State: Texas (1)', colPreview());
check('tags: "Split on commas" is there and off by default', document.querySelector('input[aria-label="Split State on commas"]')?.checked === false);
await click(btn('Continue'));
const tagsConsent = [...document.querySelectorAll('input[type="checkbox"]')].at(-1);
await act(async () => { tagsConsent.click(); });
await settle(3);
await click(btn('Start Import'));
await settle(40);
await serverJobs.idle();
await settle(5);
const tagsOfEmail = (email) => [...store.entries()].find(([k, v]) => k.startsWith('Contact/') && v.email === email)?.[1]?.tags || null;
check('tags: the import ran', tagsClosed, '');
check('tags: each contact gets its own row\'s tags plus its State tag', JSON.stringify(tagsOfEmail('gia@ghl.test')?.map((t) => t.toLowerCase())) === JSON.stringify(['vip', 'lead', 'website form', 'state: florida'])
  && JSON.stringify(tagsOfEmail('hal@ghl.test')?.map((t) => t.toLowerCase())) === JSON.stringify(['cold call', 'new york', 'state: florida'])
  && JSON.stringify(tagsOfEmail('ivy@ghl.test')) === JSON.stringify(['State: Texas']), JSON.stringify([tagsOfEmail('gia@ghl.test'), tagsOfEmail('hal@ghl.test'), tagsOfEmail('ivy@ghl.test')]));
await unmount();

check('no React errors', errors.length === 0, errors.join(' | '));

await server.close();
for (const [s, name, detail] of results) console.log(`${s}  ${name}${detail ? `\n      ${detail}` : ''}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
