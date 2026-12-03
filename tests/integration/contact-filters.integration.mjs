/**
 * Integration test: the Contacts filter drawer (GoHighLevel layout) and the custom field editor with every field type,
 * mounted for real in jsdom (vite SSR modules, the in-memory Firebase fake). What a person sees and does:
 *   Filters opens on the field list: "Search field", sections (Contact information, DND, Contact activity, custom
 *   field folders); picking a field adds a row (field, operator, value, trash); "+ Add nested filter" adds to the
 *   group (AND); "+ Add Filter" starts an OR group; the pencil changes a row's field; Apply hands back the groups,
 *   which the server's SQL builder accepts; Cancel keeps what was applied; Clear all filters empties the drawer.
 *   Every custom field type has a working input (CustomFieldControl) that stores the right shape.
 *   Settings > Custom Fields: GoHighLevel's types; options and text box labels; description, default value,
 *   required, placeholder; a live preview; everything saved.
 * Run: node tests/integration/contact-filters.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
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
const errors = [];
console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 300)); };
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
const { toasts } = await server.ssrLoadModule(SONNER);
const { setTenantContext } = await server.ssrLoadModule('/src/lib/tenantScope.js');
const { default: CustomFieldsManager } = await server.ssrLoadModule('/src/components/settings/CustomFieldsManager.jsx');
const { default: FilterDrawer } = await server.ssrLoadModule('/src/components/contacts/FilterDrawer.jsx');
const { default: CustomFieldControl } = await server.ssrLoadModule('/src/components/customFields/CustomFieldControl.jsx');
const S = await server.ssrLoadModule('/src/lib/smartListFilter.js');
const SQL = await import('../../server/src/lib/contactFilterSql.js');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;
setTenantContext({ uid: 'u1', isAgencyOwner: true, agency_id: 'ag1', assigned_subaccounts: [] });

// ---- the callable: the real server service on the page's own records ----
const { store } = mock;
const { createCustomSchemaService } = createRequire(import.meta.url)('../../functions/src/customSchema/service.js');
let auto = 0;
const clone = (x) => JSON.parse(JSON.stringify(x));
const docRef = (coll, id = `srv${++auto}`) => ({
  id,
  get: async () => ({ id, exists: store.has(`${coll}/${id}`), data: () => clone(store.get(`${coll}/${id}`)) }),
  set: (d, o) => store.set(`${coll}/${id}`, clone(o?.merge ? { ...store.get(`${coll}/${id}`), ...d } : d)),
  update: (d) => store.set(`${coll}/${id}`, clone({ ...store.get(`${coll}/${id}`), ...d })),
});
const db = {
  collection: (coll) => ({
    doc: (id) => docRef(coll, id),
    where: (f, _op, v) => ({ get: async () => ({ docs: [...store].filter(([k, d]) => k.startsWith(`${coll}/`) && d[f] === v).map(([k, d]) => ({ id: k.slice(coll.length + 1), data: () => clone(d) })) }) }),
  }),
  // one at a time, like the lock document does
  runTransaction: (() => {
    let queue = Promise.resolve();
    return (fn) => { const run = queue.then(() => fn({ get: (r) => r.get(), set: (r, d, o) => r.set(d, o), update: (r, d) => r.update(d) })); queue = run.catch(() => {}); return run; };
  })(),
};
const svc = createCustomSchemaService({ db });
const calls = [];
mock.callables.customSchema = async ({ action, accountId, id, data }) => {
  calls.push({ action, id, data });
  try {
    if (action === 'save_field') return { record: await svc.saveField({ accountId, id, input: data }) };
    if (action === 'save_value') return { record: await svc.saveValue({ accountId, id, input: data }) };
    if (action === 'save_folder') return { record: await svc.saveFolder({ accountId, id, input: data }) };
    return await svc.seedDefaults({ accountId });
  } catch (err) {
    throw Object.assign(new Error(err.message), { code: `functions/${err.code}`, details: err.details });
  }
};


const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const text = (el = document.body) => el.textContent.replace(/\s+/g, ' ');
const click = async (el, what = 'element') => { if (!el) { results.push(['FAIL', `click: ${what} not found`, '']); return; } await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, rootEl = document.body) => [...rootEl.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const setValue = async (el, value, proto, type) => { await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new w.Event(type, { bubbles: true })); }); await settle(3); };
const typeInto = (input, value) => setValue(input, value, input instanceof w.HTMLTextAreaElement ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype, 'input');
const choose = (select, value) => setValue(select, value, w.HTMLSelectElement.prototype, 'change');
const byLabel = (label) => document.querySelector(`[aria-label="${label}"]`);
const own = (coll) => [...store].filter(([k, v]) => k.startsWith(`${coll}/`) && v.sub_account_id === 'acc1').map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));

const container = document.getElementById('root');
let root;
const render = async (el) => {
  if (root) await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => { root.render(el); });
  await settle();
};

// ================================================================ the filter drawer ===========================
const catalog = S.buildFieldCatalog([
  { id: 'li', field_name: 'LinkedIn URL', field_type: 'url', folder: 'General Info' },
  { id: 'tier', field_name: 'Tier', field_type: 'dropdown', options: ['Gold', 'Silver'], folder: 'General Info' },
], { members: [{ id: 'u1', name: 'Asha Rao', email: 'asha@x.in' }] });
let applied = null;
let applyCount = 0;
function Harness({ initial = null }) {
  const [open, setOpen] = React.useState(true);
  const [value, setValue_] = React.useState(initial);
  return h('div', null,
    h('button', { type: 'button', onClick: () => setOpen(true) }, 'Open filters'),
    h(FilterDrawer, { open, onOpenChange: setOpen, value, onApply: (v) => { applied = v; applyCount++; setValue_(v); }, catalog, tagsList: ['vip', 'hot'] }));
}
await render(h(Harness));
const drawer = () => document.querySelector('[role="dialog"]');
const sectionButtons = () => [...drawer().querySelectorAll('button[aria-expanded]')].map((b) => text(b).trim());
check('the drawer opens titled Filters, on the field list', Boolean(drawer()) && text(drawer()).includes('Filters') && Boolean(byLabel('Search field')), text().slice(0, 200));
check('fields in GoHighLevel sections, custom fields under their folder', ['Contact information', 'DND', 'Contact activity', 'General Info'].every((s) => sectionButtons().some((b) => b.startsWith(s))), sectionButtons().join(' | '));
await typeInto(byLabel('Search field'), 'cit');
const fieldButtons = () => [...drawer().querySelectorAll('[data-testid="field-picker"] li button')].map((b) => b.textContent.trim());
check('the search narrows the fields', fieldButtons().join() === 'City', fieldButtons().join());
await click(btn('City'), 'City');
const rows = () => [...drawer().querySelectorAll('[data-testid="filter-row"]')];
check('picking a field adds a row: field, operator, value, trash', rows().length === 1 && text(rows()[0]).includes('City') && Boolean(byLabel('City operator')) && Boolean(byLabel('Value')) && Boolean(btn('Remove filter City')), text(drawer()));
await typeInto(byLabel('Value'), 'Pune');
await click(btn('Add nested filter'), 'Add nested filter');
await typeInto(byLabel('Search field'), 'tag');
await click(btn('Tag'), 'Tag');
check('nested filter: a second row in the same group, joined by AND', rows().length === 2 && drawer().querySelectorAll('section[aria-label^="Filter group"]').length === 1 && text(drawer()).includes('AND'), text(drawer()));
await typeInto(byLabel('Tags (comma separated)'), 'vip, hot');
await click(btn('Add Filter'), 'Add Filter');
await typeInto(byLabel('Search field'), 'sms');
await click(btn('SMS DND'), 'SMS DND');
check('Add Filter: a new group, joined by OR', drawer().querySelectorAll('section[aria-label^="Filter group"]').length === 2 && text(drawer()).includes('OR'), text(drawer()));
await choose(byLabel('SMS DND operator'), 'is_false');
await click(btn('Change field City'), 'pencil');
await typeInto(byLabel('Search field'), 'tier');
await click(btn('Tier'), 'Tier');
check('the pencil changes the field (operator and value start again)', text(rows()[0]).includes('Tier') && Boolean(byLabel('Tier operator')), text(rows()[0]));
await choose(byLabel('Tier operator'), 'is_any_of');
const values = byLabel('Values');
const gold = values && [...values.querySelectorAll('label')].find((l) => l.textContent.includes('Gold'))?.querySelector('input');
await click(gold, 'Gold option');
await click(btn('Apply'), 'Apply');
check('Apply hands back GoHighLevel groups: AND inside, OR between', applied && applied.match === 'any' && applied.groups.length === 2
  && JSON.stringify(applied.groups[0].conditions) === JSON.stringify([{ field: 'custom.tier', operator: 'is_any_of', value: ['Gold'] }, { field: 'tags', operator: 'has_any', value: ['vip', 'hot'] }])
  && JSON.stringify(applied.groups[1].conditions) === JSON.stringify([{ field: 'dnd_sms', operator: 'is_false', value: '' }]), JSON.stringify(applied));
check('and closes', !drawer());
let sqlOk = false;
try { const vals = []; sqlOk = Boolean(SQL.filtersSql(applied, { add: (v) => { vals.push(v); return `$${vals.length}`; } }, { customFields: { tier: { field_type: 'dropdown', options: ['Gold', 'Silver'] } } })); } catch (e) { sqlOk = String(e.message); }
check('the server builds SQL for what was applied', sqlOk === true, String(sqlOk));
await click(btn('Open filters'), 'reopen');
check('reopening shows the applied filters', rows().length === 3 && !byLabel('Search field'), text(drawer()));
await click(btn('Remove filter Tag'), 'trash');
await click(btn('Cancel'), 'Cancel');
check('Cancel keeps what was applied', applyCount === 1 && applied.groups[0].conditions.length === 2);
await click(btn('Open filters'), 'reopen');
await click(btn('Clear all filters'), 'Clear all');
check('Clear all filters empties the drawer', rows().length === 0 && Boolean(byLabel('Search field')));
await click(btn('Apply'), 'Apply empty');
check('applying nothing removes the filters', applied === null && applyCount === 2, JSON.stringify(applied));

// date presets and ranges
await render(h(Harness, { initial: { match: 'any', groups: [{ match: 'all', conditions: [{ field: 'created', operator: 'before', value: '2026-01-01' }] }] } }));
await choose(byLabel('Created operator'), 'this_month');
check('a date preset needs no value', !byLabel('Date') && !byLabel('From'));
await choose(byLabel('Created operator'), 'between');
check('"is between" has from / to dates', byLabel('From')?.type === 'date' && byLabel('To')?.type === 'date');
await typeInto(byLabel('From'), '2026-06-01');
await click(btn('Apply'));
check('the range is applied as { from, to }', JSON.stringify(applied?.groups?.[0]?.conditions?.[0]?.value) === JSON.stringify({ from: '2026-06-01', to: '' }), JSON.stringify(applied));

// ================================================================ every custom field type has an input ==========
const shapes = {};
const types = ['text', 'textarea', 'textbox_list', 'number', 'phone', 'monetary', 'dropdown', 'multiselect', 'radio', 'checkbox', 'date', 'datetime', 'file', 'signature', 'user', 'richtext', 'url', 'email'];
w.HTMLCanvasElement.prototype.getContext = () => null; // jsdom has no canvas; the signature pad then stays blank
function TypedField({ t }) {
  const [value, setValue_] = React.useState('');
  return h(CustomFieldControl, {
    id: `cf-${t}`, cf: { id: t, field_name: `F ${t}`, field_type: t, options: ['Box A', 'Box B'], currency: 'INR', max_files: 2 }, value, members: [{ id: 'u1', name: 'Asha' }],
    onDraft: setValue_, onCommit: (v) => { setValue_(v); shapes[t] = v; },
  });
}
await render(h('div', null, types.map((t) => h('div', { key: t, 'data-type': t }, h(TypedField, { t })))));
const inType = (t) => document.querySelector(`[data-type="${t}"]`);
check('every type renders an input', types.every((t) => inType(t).querySelector('input, select, textarea, canvas')), types.filter((t) => !inType(t).querySelector('input, select, textarea, canvas')).join());
const num = inType('number').querySelector('input');
await typeInto(num, '12.5');
await act(async () => { num.focus(); num.blur(); });
await settle(2);
await choose(inType('dropdown').querySelector('select'), 'Box B');
await click(inType('multiselect').querySelectorAll('input')[0], 'multi A');
await click(inType('radio').querySelectorAll('input')[1], 'radio B');
await click(inType('checkbox').querySelectorAll('input')[1], 'checkbox B');
await choose(inType('user').querySelector('select'), 'u1');
const box2 = inType('textbox_list').querySelectorAll('input')[1];
await typeInto(box2, 'second');
await act(async () => { box2.focus(); box2.blur(); });
await typeInto(inType('date').querySelector('input'), '2026-03-01');
check('values are stored in their shape', shapes.number === 12.5 && shapes.dropdown === 'Box B' && JSON.stringify(shapes.multiselect) === '["Box A"]' && shapes.radio === 'Box B'
  && JSON.stringify(shapes.checkbox) === '["Box B"]' && shapes.user === 'u1' && JSON.stringify(shapes.textbox_list) === '{"Box B":"second"}' && shapes.date === '2026-03-01', JSON.stringify(shapes));
check('monetary shows its currency', text(inType('monetary')).includes('INR'));
const link = inType('file').querySelector('input[type="url"]');
await setValue(link, 'https://files.example/cv.pdf', w.HTMLInputElement.prototype, 'input');
await act(async () => { link.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
await settle(2);
check('a file link is kept as [{ name, url }]', JSON.stringify(shapes.file) === '[{"name":"cv.pdf","url":"https://files.example/cv.pdf"}]', JSON.stringify(shapes.file));

// ================================================================ Settings > Custom Fields: types and settings =====
store.clear();
store.set('Folder/f1', { name: 'General Info', object_type: 'Contact', sub_account_id: 'acc1' });
store.set('CustomField/seed', { field_name: 'Seeded', field_type: 'text', object_type: 'Contact', sub_account_id: 'acc1', created_date: '2026-11-01T00:00:00.000Z' });
await render(h(MemoryRouter, { initialEntries: ['/account/acc1/settings'] }, h(Routes, null, h(Route, { path: '/account/:accountId/*', element: h(CustomFieldsManager) }))));
await click(btn('Create Field'), 'Create Field');
const modal = () => document.querySelector('.max-w-md');
const typeSelect = () => [...modal().querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'textbox_list'));
const nameInput = () => [...modal().querySelectorAll('input')].find((i) => i.id && document.querySelector(`label[for="${i.id}"]`)?.textContent.includes('Field name'));
check('GoHighLevel field types are offered', ['Single line', 'Multi line', 'Text box list', 'Number', 'Phone', 'Monetary', 'Dropdown (single)', 'Dropdown (multiple)', 'Radio select', 'Checkbox', 'Date picker', 'File upload', 'Date & time', 'Signature', 'User', 'Rich text', 'URL'].every((l) => [...typeSelect().options].some((o) => o.textContent === l)), [...typeSelect().options].map((o) => o.textContent).join());
await typeInto(nameInput(), 'Plan Level');
await choose(typeSelect(), 'multiselect');
check('options for a multiple dropdown', Boolean(modal().querySelector('#cf-new-option')));
for (const o of ['Basic', 'Pro', 'Enterprise']) {
  await typeInto(modal().querySelector('#cf-new-option'), o);
  await click(btn('Add', modal()), 'Add option');
}
await typeInto(modal().querySelector('#cf-new-option'), 'Pro');
await click(btn('Add', modal()), 'Add the same option again');
check('options listed once each', [...modal().querySelectorAll('button[aria-label^="Remove option"]')].length === 3);
await typeInto(modal().querySelector('#cf-description'), 'Which plan they are on');
check('description counts to 200', text(modal()).includes('22/200'), text(modal()).match(/\d+\/200/)?.[0]);
const defaultBox = modal().querySelector('[aria-labelledby="cf-default-label"]');
await click([...defaultBox.querySelectorAll('label')].find((l) => l.textContent.includes('Pro'))?.querySelector('input'), 'default Pro');
await click([...modal().querySelectorAll('label')].find((l) => l.textContent.includes('Required on forms'))?.querySelector('input'), 'required');
const preview = modal().querySelector('aside[aria-label="Live preview"]');
check('the live preview shows the field as it will look', text(preview).includes('Plan Level *') && text(preview).includes('Enterprise') && text(preview).includes('Which plan they are on') && text(preview).includes('{{contact.plan_level}}'), text(preview));
await click(btn('Create field'), 'Create field');
await settle(5);
const saved = own('CustomField').find((f) => f.field_name === 'Plan Level');
check('saved with its type, options and settings', saved && saved.field_type === 'multiselect' && saved.options.join() === 'Basic,Pro,Enterprise' && saved.required === true
  && saved.description === 'Which plan they are on' && JSON.stringify(saved.default_value) === '["Pro"]', JSON.stringify(saved));

await click(btn('Create Field'), 'Create Field again');
await typeInto(nameInput(), 'Addresses');
await choose(typeSelect(), 'textbox_list');
check('a text box list asks for its box labels', text(modal()).includes('Text boxes (one label each)'));
for (const o of ['Home', 'Office']) { await typeInto(modal().querySelector('#cf-new-option'), o); await click(btn('Add', modal())); }
await typeInto(modal().querySelector('#cf-placeholder'), 'Type an address');
check('the preview has one box per label', modal().querySelectorAll('aside input').length === 2, String(modal().querySelectorAll('aside input').length));
await click(btn('Create field'), 'Create field');
await settle(5);
const tbl = own('CustomField').find((f) => f.field_name === 'Addresses');
check('text box list saved with its labels and placeholder', tbl && tbl.options.join() === 'Home,Office' && tbl.placeholder === 'Type an address', JSON.stringify(tbl));
check('the list shows the new types by their names', text().includes('Dropdown (multiple)') && text().includes('Text box list'), text().slice(0, 600));

check('no React errors', errors.length === 0, errors.join(' | '));

await act(async () => root.unmount());
await server.close();
for (const [s, label, detail] of results) console.log(`${s}  ${label}${detail ? `\n      ${detail}` : ''}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
