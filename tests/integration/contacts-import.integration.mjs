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
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
const { default: ImportWizard } = await server.ssrLoadModule('/src/components/contacts/ImportWizard.jsx');
const { MemoryRouter } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => el.textContent.replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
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
store.set('Contact/old1', { sub_account_id: 'acc1', first_name: 'Old', email: 'old@x.com', tags: [], custom_fields: { keep: 'stay', f1ind: 'Retail' } });

const CSV = [
  'First Name,Email,Phone,Designation,Industry,Contact Source,Tier,Anniversary,VIP,Deal Value',
  'Asha,asha@x.com,+919876543210,Owner,Dental,Website,gold,15/08/2015,Yes,5000',
  'Old,old@x.com,,Manager,Health,,silver,31/02/2020,maybe,',
].join('\n');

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
const file = new w.File([CSV], 'leads.csv', { type: 'text/csv' });
Object.defineProperty(input, 'files', { value: [file], configurable: true });
await act(async () => { input.dispatchEvent(new w.Event('change', { bubbles: true })); });
await settle(15);
check('the file is read', text().includes('leads.csv'), text().slice(0, 300));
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
check('the wizard closes and the import runs in the background', closed, '');

const contacts = [...store.entries()].filter(([k]) => k.startsWith('Contact/'));
const asha = contacts.find(([, v]) => v.email === 'asha@x.com')?.[1];
check('created contact: custom values under their field ids, in their type', JSON.stringify(asha?.custom_fields) === JSON.stringify({ '2desig': 'Owner', f1ind: 'Dental', tier: 'Gold', '9anniv': '2015-08-15', vip: true }), JSON.stringify(asha?.custom_fields));
check('created contact: standard fields at the top level, nothing stray', asha?.source === 'Website' && asha?.first_name === 'Asha' && !('designation' in asha) && !('industry' in asha) && !('deal_value' in asha) && !('job_title' in asha) && !Object.keys(asha).some((k) => k.startsWith('_')), JSON.stringify(asha));

const upd = log.filter((l) => l.key === 'Contact/old1').map((l) => l.data);
const patch = upd[0] || {};
check('existing contact: only the mapped custom fields, one field path each', patch['custom_fields.f1ind'] === 'Health' && patch['custom_fields.2desig'] === 'Manager' && patch['custom_fields.tier'] === 'Silver' && !('custom_fields' in patch) && !('custom_fields.keep' in patch), JSON.stringify(patch));
check('existing contact: values that don\'t fit are left out', !('custom_fields.9anniv' in patch) && !('custom_fields.vip' in patch), JSON.stringify(patch));

const action = [...store.entries()].find(([k, v]) => k.startsWith('BulkAction/') && v.type === 'contacts_import')?.[1];
const warnings = (action?.errors || []).filter((e) => e.outcome === 'warning');
check('bulk action: completed, 1 created, 1 updated, 1 row with values left out', action?.status === 'completed' && action?.stats?.created === 1 && action?.stats?.updated === 1 && action?.stats?.warnings === 1 && action?.stats?.failed === 0, JSON.stringify(action?.stats) + action?.status);
check('bulk action: each value left out is listed with its row and reason', warnings.length === 2 && warnings.every((e) => e.row === 3) && warnings.some((e) => /Anniversary/.test(e.reason)) && warnings.some((e) => /VIP/.test(e.reason)), JSON.stringify(action?.errors));

check('no React errors', errors.length === 0, errors.join(' | '));

await act(async () => root.unmount());
await server.close();
for (const [s, name, detail] of results) console.log(`${s}  ${name}${detail ? `\n      ${detail}` : ''}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
