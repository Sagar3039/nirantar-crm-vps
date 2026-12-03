/**
 * Integration test: the tag boxes (src/components/common/TagSuggestInput.jsx), mounted for real in jsdom against the
 * in-memory Firebase fake. Checks what a person sees and gets:
 *   Contacts > Add Tags dialog: typing "L" lists the sub-account's tags starting with L (saved list + Tag collection),
 *   one per name; arrow keys + Enter or a click picks one; "lead " + Enter picks the existing "Lead" (no near-duplicate);
 *   a new tag is still created with Enter; Escape closes the list but not the dialog; the job gets the right tags
 *   the suggestions never read the Contact collection (a sub-account can have ~79k contacts)
 *   a single-tag field (workflow steps, scoring rules): every tag while empty, a typed "lost" saved as "Lost"
 *   a tag just created in one tag box is suggested at once in the other tag boxes of that sub-account (this tab), with
 *   no new read and before the server adds it to the saved list; other sub-accounts do not get it
 * Run: node tests/integration/tag-suggestions.integration.mjs   (also part of `npm run test:pages`)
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
// Bulk jobs and Bulk Actions are VPS only (Firebase is sign-in only): the in-memory server answers through a fake VPS API
const { backendEnv: vpsBackendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv: vpsEffectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
const { installVpsFakeApi } = await import('./vps-fake-api.mjs');
installVpsFakeApi({ mock, backendEnv: vpsBackendEnv, effectiveEnv: vpsEffectiveEnv, accounts: [] });
const { installStoreApi } = await import('./store-api.mjs');
installStoreApi({ mock, auth: (await server.ssrLoadModule('/src/lib/firebase.js')).auth }); // Firebase-zero: contact / tag / phone reads of the VPS
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
const { default: BulkTagModal } = await server.ssrLoadModule('/src/components/contacts/BulkTagModal.jsx');
const { SingleTagInput, default: TagSuggestInput } = await server.ssrLoadModule('/src/components/common/TagSuggestInput.jsx');
const { forgetAccountTags, default: useAccountTags } = await server.ssrLoadModule('/src/hooks/useAccountTags.js');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const setValue = async (el, value) => {
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event('input', { bubbles: true })); });
  await settle(3);
};
const key = async (el, k) => { await act(async () => { el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); await settle(3); };
const focus = async (el) => { await act(async () => { el.focus(); }); await settle(2); };
const mouseDown = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true })); }); await settle(3); };
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const options = (input) => [...(document.getElementById(input.getAttribute('aria-controls'))?.querySelectorAll('[role="option"]') || [])];
const optionNames = (input) => options(input).map((o) => text(o.querySelector('span.truncate') || o));
const listOpen = (input) => input.getAttribute('aria-expanded') === 'true' && !document.getElementById(input.getAttribute('aria-controls'))?.hidden;

const { store, callables } = mock;
const calls = [];
callables.bulkJobs = (p) => { calls.push(p); return { success: true, actionId: 'job1', total: p.contactIds?.length || 0, status: 'queued', batches: 1 }; };
store.clear();
store.set('SubAccount/acc1', {
  name: 'Acme', timezone: 'Asia/Kolkata',
  tags_meta: [{ id: 't1', name: 'Lead', color: '#2563EB' }, { id: 't2', name: 'Lost', color: '#DC2626' }, { id: 't3', name: 'VIP' }],
  tags: ['Lead', 'Lost', 'VIP', 'lead ', 'Loyal'],
});
store.set('Tag/x1', { name: 'Hot lead', sub_account_id: 'acc1' });
store.set('Tag/x2', { name: 'LOYAL', sub_account_id: 'acc1' });
store.set('Tag/other', { name: 'Leak', sub_account_id: 'acc2' });
for (let i = 0; i < 5; i++) store.set(`Contact/c${i}`, { sub_account_id: 'acc1', first_name: `C${i}`, tags: ['Legacy'] });
forgetAccountTags();
mock.reads.byColl = {};

// ------------------------------------------------------------- Add Tags dialog ----
const container = document.getElementById('root');
const root = createRoot(container);
let closed = 0;
await act(async () => {
  root.render(h(BulkTagModal, { open: true, onClose: () => { closed++; }, selectedCount: 2, selectedContacts: [{ id: 'c1' }, { id: 'c2' }], accountId: 'acc1' }));
});
await settle(12);
const input = document.getElementById('bulk-tag-custom');
check('the custom tag box is an ARIA combobox', input?.getAttribute('role') === 'combobox' && input.getAttribute('aria-autocomplete') === 'list' && document.getElementById(input.getAttribute('aria-controls'))?.getAttribute('role') === 'listbox', input?.outerHTML);

await focus(input);
await setValue(input, 'L');
check('typing "L": the tags starting with L, A-Z, then those containing it', JSON.stringify(optionNames(input)) === JSON.stringify(['Lead', 'Lost', 'Loyal', 'Hot lead']), JSON.stringify(optionNames(input)));
check('one suggestion per tag whatever its case ("lead " / "LOYAL" folded), other sub-accounts\' tags left out', !optionNames(input).some((n) => /^lead $|LOYAL|Leak/.test(n)), JSON.stringify(optionNames(input)));
check('the list is open and the typed prefix is highlighted', listOpen(input) && options(input)[0]?.querySelector('strong')?.textContent === 'L', input.outerHTML);
check('the tag list never read the Contact collection', !mock.reads.byColl.Contact, JSON.stringify(mock.reads.byColl));

await key(input, 'ArrowDown');
await key(input, 'ArrowDown');
const activeId = input.getAttribute('aria-activedescendant');
check('arrow keys move the active option (aria-activedescendant, aria-selected)', activeId && document.getElementById(activeId)?.getAttribute('aria-selected') === 'true' && text(document.getElementById(activeId)).startsWith('Lost'), `${activeId} ${text(document.getElementById(activeId || 'x'))}`);
await key(input, 'Enter');
const group = () => document.querySelector('[aria-labelledby="bulk-tag-selected"]');
check('Enter on the active option picks it', text(group()).includes('Lost') && input.value === '', `${text(group())} | ${input.value}`);
check('the dialog is still open after Enter', closed === 0 && document.querySelector('[role="dialog"]'), String(closed));

await setValue(input, 'lo');
check('a picked tag is not offered again', JSON.stringify(optionNames(input)) === JSON.stringify(['Loyal']), JSON.stringify(optionNames(input)));
await mouseDown(options(input)[0]);
check('clicking a suggestion picks it', text(group()).includes('Loyal') && input.value === '', text(group()));

await setValue(input, 'lead ');
await key(input, 'Enter');
const chips = [...group().querySelectorAll('span')].map((s) => text(s)).filter(Boolean);
check('"lead " + Enter picks the existing "Lead" (no near-duplicate)', text(group()).includes('Lead') && !/lead /.test(text(group())), JSON.stringify(chips));

await setValue(input, 'LEAD');
await key(input, 'Enter');
check('typing an already-chosen tag in another case adds nothing', (text(group()).match(/Lead/g) || []).length === 1, text(group()));

await setValue(input, 'Brand new');
check('a new tag: the list says Enter creates it', /Press Enter to create .Brand new./.test(text(document.getElementById(input.getAttribute('aria-controls')))) || !listOpen(input), text(document.getElementById(input.getAttribute('aria-controls'))));
await key(input, 'Enter');
check('Enter still creates a new tag', text(group()).includes('Brand new'), text(group()));

await setValue(input, 'l');
check('list open again for "l"', listOpen(input), input.outerHTML);
await key(input, 'Escape');
check('Escape closes the list but not the dialog', !listOpen(input) && closed === 0 && document.querySelector('[role="dialog"]'), `${listOpen(input)} ${closed}`);
await setValue(input, '');

const submitBtn = [...document.querySelectorAll('button')].find((b) => text(b) === 'Add Tags');
await click(submitBtn);
await settle(6);
const start = calls.find((c) => c.action === 'start' && c.op === 'add_tags');
check('the bulk job gets the tags as the sub-account spells them, once each', JSON.stringify(start?.params?.tags) === JSON.stringify(['Lost', 'Loyal', 'Lead', 'Brand new']), JSON.stringify(start));
await act(async () => { root.unmount(); });

// ------------------------------------------------- a new tag is suggested at once elsewhere ----
const rootN = createRoot(container);
function OtherBox({ accountId, label }) {
  const { tags } = useAccountTags(accountId);
  const [v, setV] = React.useState('');
  // A list built from the hook's records (as pages do): the tag box still knows whose tags they are.
  const list = React.useMemo(() => [{ name: 'Zed' }, ...tags], [tags]);
  return h(TagSuggestInput, { 'aria-label': label, value: v, onChange: setV, onCommit: () => setV(''), suggestions: list });
}
await act(async () => { rootN.render(h('div', null, h(OtherBox, { accountId: 'acc1', label: 'Other acc1' }), h(OtherBox, { accountId: 'acc2', label: 'Other acc2' }))); });
await settle(10);
const other1 = container.querySelector('input[aria-label="Other acc1"]');
await focus(other1);
await setValue(other1, 'bra');
check('a tag created in the Add Tags dialog is suggested at once in another tag box of the sub-account', JSON.stringify(optionNames(other1)) === JSON.stringify(['Brand new']), JSON.stringify(optionNames(other1)));
check('... before the server has added it to the saved list (no refresh needed)', !(store.get('SubAccount/acc1').tags || []).includes('Brand new'), JSON.stringify(store.get('SubAccount/acc1').tags));
await setValue(other1, 'Fresh one');
await key(other1, 'Enter');
await setValue(other1, 'fre');
check('a tag created in a tag box (list built from the saved tags, no accountId prop) is suggested back in it straight away', JSON.stringify(optionNames(other1)) === JSON.stringify(['Fresh one']), JSON.stringify(optionNames(other1)));
const other2 = container.querySelector('input[aria-label="Other acc2"]');
await focus(other2);
await setValue(other2, 'bra');
check('another sub-account does not get the new tags', optionNames(other2).length === 0, JSON.stringify(optionNames(other2)));
await act(async () => { rootN.unmount(); });

// ------------------------------------------------------------- one-tag field ----
const root2 = createRoot(container);
let saved = '';
function OneTag() {
  const [v, setV] = React.useState('');
  saved = v;
  return h('div', null, h(SingleTagInput, { 'aria-label': 'Tag', value: v, onChange: setV, tags: ['Lead', 'Lost', 'VIP'] }), h('button', { type: 'button' }, 'elsewhere'));
}
await act(async () => { root2.render(h(OneTag)); });
await settle();
const one = container.querySelector('input[aria-label="Tag"]');
await focus(one);
check('single-tag field: every tag listed while empty', JSON.stringify(optionNames(one)) === JSON.stringify(['Lead', 'Lost', 'VIP']), JSON.stringify(optionNames(one)));
await setValue(one, 'lost');
await act(async () => { one.blur(); });
await settle(3);
check('single-tag field: "lost" is saved as the existing "Lost"', saved === 'Lost', saved);
await focus(one);
await setValue(one, 'v');
await mouseDown(options(one)[0]);
check('single-tag field: picking a suggestion sets it', saved === 'VIP', saved);
await act(async () => { root2.unmount(); });

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
