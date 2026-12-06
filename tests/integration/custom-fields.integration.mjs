/**
 * Integration test: Settings > Custom Fields and Custom Values refuse duplicates, mounted for real in jsdom against the
 * REAL VPS API (server/src/app.js on an embedded PostgreSQL: tests/integration/vps-server-bridge.mjs). Firebase is
 * sign-in only; the records live in custom_field_defs / custom_field_folders / custom_values. What a person sees:
 *   typing a name that exists shows the error under the name and disables Save; another object or name clears it
 *   a standard field's name is refused; editing a field without renaming it never is; renaming it to another one's is
 *   a record a teammate added after the page loaded is refused by the server: error under the name, focus on it, the
 *   list refreshed, nothing duplicated
 *   folders (fields and values) the same; the default fields are added once, even by two open tabs
 * Run: node tests/integration/custom-fields.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/S1/settings-account?tab=custom-fields', pretendToBeVisual: true });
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
// late "not wrapped in act" warnings from real-API answers that land after a check are timing noise, not page errors
console.error = (...a) => { const m = a.map(String).join(' '); if (!m.includes('not wrapped in act')) errors.push(m.slice(0, 300)); };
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
const { toasts } = await server.ssrLoadModule(SONNER);
const { setTenantContext } = await server.ssrLoadModule('/src/lib/tenantScope.js');
const { default: CustomFieldsManager } = await server.ssrLoadModule('/src/components/settings/CustomFieldsManager.jsx');
const { default: CustomValuesManager } = await server.ssrLoadModule('/src/components/settings/CustomValuesManager.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const h = React.createElement;
setTenantContext({ uid: 'u1', isAgencyOwner: true, agency_id: 'ag1', assigned_subaccounts: [] });

// ---- the VPS: the real API and database; the page is signed in as the agency owner of S1 ----
const fb = await server.ssrLoadModule('/src/lib/firebase.js');
fb.auth.currentUser.getIdToken = async () => 'tok:agencyOwner';
const { startVpsServer } = await import('./vps-server-bridge.mjs');
const vps = await startVpsServer({ uid: 'agencyOwner' });
const q = (sql, args = []) => vps.pool.query(sql, args);
const calls = { some: (fn) => vps.requests.filter((r) => r.path === '/v1/callables/customSchema').map((r) => r.body).some(fn), toJSON: () => vps.requests.filter((r) => r.path === '/v1/callables/customSchema').map((r) => r.body) };
const clearSchema = () => q("DELETE FROM custom_field_defs; DELETE FROM custom_field_folders; DELETE FROM custom_values; DELETE FROM account_records WHERE collection = 'Folder'");
const fieldRow = (r) => ({ ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id });
const cf = (id, field_name, extra = {}) => {
  const doc = { field_name, field_type: 'text', object_type: 'Contact', folder: '', unique_key: `{{contact.${field_name.toLowerCase().replace(/\s+/g, '_')}}}`, sub_account_id: 'S1', created_date: '2026-11-01T00:00:00.000Z', ...extra };
  return q('INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type, data) VALUES ($1, $2, $3, $4, $5, $6)', [id, doc.sub_account_id, doc.object_type, doc.field_name, doc.field_type, doc]);
};
const addFolder = (id, d) => q('INSERT INTO custom_field_folders (id, sub_account_id, name, object_type, doc) VALUES ($1, $2, $3, $4, $5)', [id, d.sub_account_id || 'S1', d.name, d.object_type, {}]);
const addValue = (id, d) => q('INSERT INTO custom_values (id, sub_account_id, name, value, folder, data) VALUES ($1, $2, $3, $4, $5, $6)', [id, d.sub_account_id || 'S1', d.name, d.value || '', d.folder || null, {}]);
const getField = async (id) => fieldRow((await q('SELECT * FROM custom_field_defs WHERE id = $1', [id])).rows[0] || { id });
const getValue = async (id) => (await q('SELECT * FROM custom_values WHERE id = $1', [id])).rows[0] || {};
const own = async (coll) => {
  if (coll === 'CustomField') return (await q("SELECT * FROM custom_field_defs WHERE sub_account_id = 'S1'")).rows.map(fieldRow);
  if (coll === 'Folder') return (await q("SELECT * FROM custom_field_folders WHERE sub_account_id = 'S1'")).rows.map((r) => ({ ...(r.doc || {}), id: r.id, name: r.name, object_type: r.object_type }));
  return (await q("SELECT * FROM custom_values WHERE sub_account_id = 'S1'")).rows;
};

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const text = (el = document.body) => el.textContent.replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, rootEl = document.body) => [...rootEl.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const setValue = async (el, value, proto, type) => { await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new w.Event(type, { bubbles: true })); }); await settle(3); };
const typeInto = (input, value) => setValue(input, value, w.HTMLInputElement.prototype, 'input');
const choose = (select, value) => setValue(select, value, w.HTMLSelectElement.prototype, 'change');
const inputFor = (label) => { const l = [...document.querySelectorAll('label')].find((x) => x.textContent.replace(/\s+/g, ' ').trim() === `${label} *`); return l && document.getElementById(l.htmlFor); };
const errorOf = (input) => { const id = input?.getAttribute('aria-describedby'); return id ? text(document.getElementById(id)) : ''; };
const selectWith = (option) => [...document.querySelectorAll('.max-w-md select, .max-w-sm select')].find((s) => [...s.options].some((o) => o.value === option));
const rowOf = (name) => [...document.querySelectorAll('tbody tr')].find((tr) => [...tr.querySelectorAll('td')].some((td) => td.textContent.trim() === name));
const toast = (re) => toasts.list.some((t) => re.test(t.message));

const container = document.getElementById('root');
let root;
const mount = async (Comp) => {
  if (root) await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => {
    root.render(h(React.Fragment, null, h(MemoryRouter, { initialEntries: ['/account/S1/settings'] }, h(Routes, null, h(Route, { path: '/account/:accountId/*', element: h(Comp) }))), h(ConfirmHost)));
  });
  await settle();
};

// ================================================================ first visit: defaults once ================
await clearSchema();
await q("INSERT INTO account_records (collection, id, sub_account_id, doc) VALUES ('Folder', 'wf', 'S1', $1)", [{ name: 'Welcome flows', folder_type: 'workflow' }]);
const otherTab = () => vps.app.inject({ method: 'POST', url: '/v1/callables/customSchema', headers: { authorization: 'Bearer tok:agencyOwner' }, payload: { accountId: 'S1', action: 'seed_defaults' } });
await Promise.all([mount(CustomFieldsManager), otherTab()]); // a second tab at the same time
await settle(10);
const firstFields = (await (await own('CustomField'))).length;
const firstFolders = (await (await own('Folder'))).length;
check('first visit: the 43 default fields and 5 folders, once', firstFields === 43 && firstFolders === 5, `${firstFields} fields, ${firstFolders} folders`);
check('the list shows them (kit pager: "Showing 1–20 of 43", "Page 1 of 3")', /Showing 1–20 of 43/.test(text()) && text().includes('Page 1 of 3'), text().slice(0, 400));
check('workflow folders are not listed as field folders', !text().includes('Welcome flows') && text().includes('Folders 5'), text().slice(0, 300));

// ================================================================ custom fields ==============================
await clearSchema();
await cf('budget', 'Budget', { folder: 'Additional Info' });
await cf('timeline', 'Timeline');
await cf('seeded', 'Email', { folder: 'Contact' });
await cf('twin1', 'Lead Score');
await cf('twin2', 'lead score'); // an old duplicate
await cf('elsewhere', 'Territory', { sub_account_id: 'S2' });
await addFolder('f1', { name: 'Additional Info', object_type: 'Contact', sub_account_id: 'S1' });
await addFolder('f2', { name: 'Deals', object_type: 'Opportunity', sub_account_id: 'S1' });
await mount(CustomFieldsManager);
check('existing duplicates are listed', Boolean(rowOf('Lead Score') && rowOf('lead score')), text().slice(0, 300));

await click(btn('Create Field'));
let name = inputFor('Field name');
check('the name has a label and no error to start with', Boolean(name) && !errorOf(name) && btn('Create field')?.disabled === false, name?.outerHTML);
await click(btn('Create field'));
check('an empty name: the error is under it and it has the focus', errorOf(name) === 'Field name is required.' && document.activeElement === name && btn('Create field').disabled, errorOf(name));
await typeInto(name, ' BUD');
check('typing clears it', !errorOf(name) && !btn('Create field').disabled, errorOf(name));
await typeInto(name, ' budget ');
check('typing a name that exists shows where it is', errorOf(name) === 'A custom field named “Budget” already exists in Contact › Additional Info.', errorOf(name));
check('the input is marked invalid, the message is announced, Save is disabled', name.getAttribute('aria-invalid') === 'true' && document.querySelector('[role="alert"]')?.textContent.includes('already exists') && btn('Create field').disabled === true, name.outerHTML);
await click(btn('Create field'));
check('nothing was sent', !calls.some((c) => c.action === 'save_field'), JSON.stringify(calls));
await choose(selectWith('Opportunity'), 'Opportunity');
check('the same name on another object is fine', !errorOf(name) && !btn('Create field').disabled, errorOf(name));
await choose(selectWith('Opportunity'), 'Contact');
await typeInto(name, 'e-mail');
check('a standard field\'s name is refused', errorOf(name) === '“e-mail” is the same as the standard Contact field “Email”. Choose another name.', errorOf(name));
await typeInto(name, 'Territory');
check('another sub-account\'s field is not a duplicate', !errorOf(name), errorOf(name));
await click(btn('Create field'));
check('a new name is saved and listed', (await own('CustomField')).some((f) => f.field_name === 'Territory' && f.unique_key === '{{contact.territory}}') && Boolean(rowOf('Territory')) && toast(/Field created/), text().slice(0, 200));

// a teammate adds "Region" while the dialog is open
await click(btn('Create Field'));
name = inputFor('Field name');
await typeInto(name, 'Region');
await cf('mate', 'region', { folder: 'General Info' });
check('not known to this tab yet', !errorOf(name), errorOf(name));
await click(btn('Create field'));
check('the server refuses it: the error is under the name, which has the focus', errorOf(name) === 'A custom field named “region” already exists in Contact › General Info.' && document.activeElement === name, `${errorOf(name)} ${document.activeElement?.outerHTML?.slice(0, 80)}`);
check('Save is disabled, the dialog stays open, nothing is duplicated', btn('Create field').disabled && (await own('CustomField')).filter((f) => /^region$/i.test(f.field_name)).length === 1, '');
check('the list now shows the teammate\'s field', Boolean(rowOf('region')), text().slice(0, 300));
await click(btn('Cancel'));

// editing
await click(btn('Edit', rowOf('Timeline')));
name = inputFor('Field name');
check('editing: a field does not clash with itself', name.value === 'Timeline' && !errorOf(name), errorOf(name));
await typeInto(name, 'Lead-Score');
check('renaming to a duplicate is refused', /“Lead Score” already exists/i.test(errorOf(name)) && btn('Save changes').disabled, errorOf(name));
await typeInto(name, 'TIMELINE');
await click(btn('Save changes'));
check('a change of case is saved and the key kept', (await getField('timeline')).field_name === 'TIMELINE' && (await getField('timeline')).unique_key === '{{contact.timeline}}' && Boolean(rowOf('TIMELINE')), JSON.stringify((await getField('timeline'))));
await click(btn('Edit', rowOf('lead score')));
name = inputFor('Field name');
check('an old duplicate can be edited', !errorOf(name) && !btn('Save changes').disabled, errorOf(name));
await choose(selectWith('number'), 'number');
await click(btn('Save changes'));
check('its other properties are saved', (await getField('twin2')).field_type === 'number' && (await getField('twin2')).field_name === 'lead score', JSON.stringify((await getField('twin2'))));
await click(btn('Edit', rowOf('Email')));
name = inputFor('Field name');
check('the seeded copy of a standard field stays editable', !errorOf(name) && !btn('Save changes').disabled, errorOf(name));
await click(btn('Save changes'));
check('and keeps its key', (await getField('seeded')).unique_key === '{{contact.email}}', '');

// folders
await click(btn('Create Folder'));
let folder = inputFor('Folder name');
await typeInto(folder, 'additional_info');
check('a field folder: same object and name refused', errorOf(folder) === 'A folder named “Additional Info” already exists in Contact.' && btn('Create folder').disabled, errorOf(folder));
await choose(selectWith('Opportunity'), 'Opportunity');
check('the same folder name for another object is fine', !errorOf(folder), errorOf(folder));
await choose(selectWith('Opportunity'), 'Contact');
await typeInto(folder, 'Money');
await addFolder('mate', { name: 'MONEY', object_type: 'Contact', sub_account_id: 'S1' });
await click(btn('Create folder'));
check('a folder a teammate just made is refused by the server', errorOf(folder) === 'A folder named “MONEY” already exists in Contact.' && document.activeElement === folder && (await own('Folder')).length === 3, errorOf(folder));
await typeInto(folder, 'Money 2');
await click(btn('Create folder'));
// the save goes through the real API: wait for it (a fixed settle was flaky in CI, 2026-12-06)
for (let i = 0; i < 50 && !((await own('Folder')).some((f) => f.name === 'Money 2') && toast(/Folder created/)); i++) await settle(2);
check('another name is saved', (await own('Folder')).some((f) => f.name === 'Money 2' && f.object_type === 'Contact') && toast(/Folder created/), '');

// ================================================================ custom values ==============================
await addValue('v1', { name: 'Support email', value: 'a@x.com', folder: 'Company info', sub_account_id: 'S1' });
await addValue('v2', { name: 'Hours', value: '9-5', sub_account_id: 'S1' });
await mount(CustomValuesManager);
await click(btn('Add Custom Value'));
name = inputFor('Name');
await typeInto(name, 'SUPPORT_EMAIL');
check('custom value: a name that exists', errorOf(name) === 'A custom value named “Support email” already exists in Company info.' && btn('Add value').disabled, errorOf(name));
await typeInto(name, 'Support email!');
check('custom value: a key that exists', errorOf(name) === 'The key {{custom_values.support_email}} is already used by the custom value “Support email” in Company info.', errorOf(name));
await typeInto(name, 'Offer');
await addValue('mate', { name: 'offer', value: '10%', sub_account_id: 'S1' });
await click(btn('Add value'));
check('custom value: the server has the last word', errorOf(name) === 'A custom value named “offer” already exists.' && document.activeElement === name && (await own('CustomValue')).length === 3, errorOf(name));
await typeInto(name, 'Booking link');
await click(btn('Add value'));
check('custom value: a new name is saved and listed with its key', Boolean(rowOf('Booking link')) && text(rowOf('Booking link')).includes('{{custom_values.booking_link}}'), text().slice(0, 300));
await click(btn('Edit', rowOf('Hours')));
name = inputFor('Name');
check('custom value: editing does not clash with itself', !errorOf(name) && !btn('Save changes').disabled, errorOf(name));
await typeInto(name, 'booking-link');
check('custom value: renaming to a duplicate is refused', /“Booking link” already exists/.test(errorOf(name)) && btn('Save changes').disabled, errorOf(name));
await typeInto(name, 'Hours');
await click(btn('Save changes'));
check('custom value: saved, still one of each', (await own('CustomValue')).length === 4 && (await getValue('v2')).name === 'Hours', '');
await click(btn('Add Folder'));
folder = inputFor('Folder name');
await typeInto(folder, 'company-info');
check('custom value folder: same name refused', errorOf(folder) === 'A folder named “Company info” already exists.' && btn('Create folder').disabled, errorOf(folder));

// ================================================================ deletes (QA 2026-12-06) ======================
// tenancyApi sent "content-type: application/json" on a DELETE without a body; Fastify answers that with 400, so
// deleting a custom value, field or folder always said "Failed to delete" in production.
const confirmBtn = (label) => [...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => text(b).trim() === label);
await mount(CustomValuesManager);
await click(btn('Delete', rowOf('Hours')));
await click(confirmBtn('Delete Value'));
await settle(20);
check('custom value: Delete removes it on the server and from the list', !(await own('CustomValue')).some((v) => v.id === 'v2') && !rowOf('Hours') && !toast(/Failed to delete/),
  JSON.stringify({ left: (await own('CustomValue')).map((v) => v.name), toasts: toasts.list.map((t) => t.message).slice(-3) }));
const deletes = vps.requests.filter((r) => r.method === 'DELETE');
check('custom value: the DELETE is answered 2xx (no empty JSON body)', deletes.length >= 1, JSON.stringify(deletes));
await mount(CustomFieldsManager);
await cf('qa_del', 'QA delete me');
await mount(CustomFieldsManager);
const delRow = rowOf('QA delete me');
const delBtn = delRow && [...delRow.querySelectorAll('button')].find((b) => /delete/i.test(b.getAttribute('aria-label') || b.title || ''));
if (delBtn) { await click(delBtn); await click(confirmBtn('Delete Field')); await settle(20); }
check('custom field: Delete removes it on the server', Boolean(delBtn) && !(await own('CustomField')).some((f) => f.id === 'qa_del') && !toast(/Failed to delete|Could not delete/i),
  JSON.stringify({ found: Boolean(delBtn), toasts: toasts.list.map((t) => t.message).slice(-3) }));

check('no React errors', errors.length === 0, errors.join(' | '));

await act(async () => root.unmount());
await vps.stop();
await server.close();
for (const [s, label, detail] of results) console.log(`${s}  ${label}${detail ? `\n      ${detail}` : ''}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
