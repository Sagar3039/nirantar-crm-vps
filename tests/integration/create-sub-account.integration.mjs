/**
 * Integration test: creating a sub-account (GoHighLevel's flow), mounted for real in jsdom against the Firebase fake
 * and a faked VPS API (fetch).
 *   src/lib/subAccountCreate.js: agency owner = VPS check -> Firebase copy -> VPS create with that id -> switch re-read;
 *     platform admin = VPS id + Firestore copy written; rollback switch -> the old Firebase callable only; a refused
 *     plan limit stops before anything is written
 *   CreateSubAccountWizard: start screen (my / imported snapshots, library, start blank, what your client gets,
 *     continue label), 4-step stepper with validation, the country sets the time zone (and the phone hint), tags,
 *     review, Create sends the account payload (owner invited or not), "ready" with Add a phone number / Switch
 * Run: node tests/integration/create-sub-account.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/sub-accounts', pretendToBeVisual: true });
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
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0); w.requestAnimationFrame = globalThis.requestAnimationFrame;
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
console.warn = () => {};
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

/* ---- the VPS API ---- */
const requests = [];
let config = { pgAccounts: ['old1'], frozenAccounts: [], platformBilling: false, bornAccounts: [], defaultBackend: 'postgres', defaultBackendSince: '2026-12-03T00:00:00.000Z' };
const on = {};
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const body = init.body ? JSON.parse(init.body) : null;
  requests.push({ method: init.method || 'GET', path: u.pathname, body, auth: init.headers?.authorization || null });
  if (u.pathname === '/v1/public/backend-config') return json(config);
  const f = on[u.pathname];
  if (f) return f(body);
  return json({ error: { code: 'not-found', message: 'not faked' } }, 404);
};
const asked = (path) => requests.filter((r) => r.path === path);

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
process.env.VITE_CRM_API_URL = 'http://api.test'; // backendEnv reads the switch from this API (import.meta.env)
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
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
const { backendEnv, loadBackendConfig, currentBackendConfig } = await server.ssrLoadModule('/src/lib/backendEnv.js');
Object.assign(backendEnv, { VITE_CRM_API_URL: 'http://api.test' });
await loadBackendConfig();
const fb = await server.ssrLoadModule('/src/lib/firebase.js');
fb.auth.currentUser.getIdToken = async () => 'test-id-token';
const { createSubAccount } = await server.ssrLoadModule('/src/lib/subAccountCreate.js');
const { default: Wizard } = await server.ssrLoadModule('/src/components/subaccounts/CreateSubAccountWizard.jsx');
const h = React.createElement;

const results = [];
const check = (name, okv, detail = '') => results.push([okv ? 'PASS' : 'FAIL', name, okv ? '' : String(detail).slice(0, 500)]);
const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await wait(10); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const click = async (el, what = '') => {
  if (!el) { results.push(['FAIL', `missing control to click ${what}`, '']); return; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); });
  await settle();
};
const btn = (label) => [...document.querySelectorAll('button')].find((b) => (label instanceof RegExp ? label.test(text(b)) || label.test(b.getAttribute('aria-label') || '') : text(b) === label || b.getAttribute('aria-label') === label));
const setValue = async (el, value) => {
  if (!el) { results.push(['FAIL', 'missing field', (new Error().stack || '').split('\n')[2] || '']); return; }
  const proto = el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await settle(2);
};
const key = async (el, k) => { await act(async () => { el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); await settle(); };

/* ================================================================ create: the steps ==== */
const firebaseCalls = [];
mock.callables.createSubAccount = (p) => { firebaseCalls.push(p); return { id: 'FSCOPY00000000000001', ...p.account, agency_id: p.agencyId }; };
on['/v1/callables/createSubAccount'] = (b) => {
  if (b.check) return json({ ok: true, check: true });
  const id = b.mirrorId || 'VPSNEW00000000000001';
  config = { ...config, pgAccounts: [...config.pgAccounts, id], bornAccounts: [...config.bornAccounts, id] };
  return json({ id, ...b.account, agency_id: b.agencyId || 'ag1', onVps: true, mirrored: Boolean(b.mirrorId) });
};

const owner = await createSubAccount({ agencyId: 'ag1', account: { name: 'Guerrilla Three', email: 'o@example.com', owner_email: 'o@example.com', timezone: 'Australia/Sydney' }, isPlatformAdmin: false });
const createCalls = asked('/v1/callables/createSubAccount');
check('agency owner: the VPS checks first (nothing written)', createCalls[0]?.body?.check === true && createCalls[0].auth === 'Bearer test-id-token', JSON.stringify(createCalls[0]));
check('agency owner: then the Firebase copy', firebaseCalls.length === 1 && firebaseCalls[0].account.name === 'Guerrilla Three', JSON.stringify(firebaseCalls));
check('agency owner: then the VPS create with that copy\'s id', createCalls[1]?.body?.mirrorId === 'FSCOPY00000000000001' && !createCalls[1].body.check, JSON.stringify(createCalls[1]?.body));
check('the result is the VPS sub-account with the Firebase id', owner.id === 'FSCOPY00000000000001' && owner.onVps === true && owner.mirrored === true && owner.warnings.length === 0, JSON.stringify(owner));
check('the backend switch is read again: the new id is a VPS sub-account at once', currentBackendConfig().pgAccounts.includes('FSCOPY00000000000001') && backendEnv.VITE_CONTACTS_PG_ACCOUNTS.split(',').includes('FSCOPY00000000000001'), backendEnv.VITE_CONTACTS_PG_ACCOUNTS);

requests.length = 0;
const pa = await createSubAccount({ agencyId: 'ag1', account: { name: 'By the platform', email: 'p@example.com', owner_email: 'p@example.com' }, isPlatformAdmin: true });
check('platform admin: no Firebase callable, the VPS picks the id', firebaseCalls.length === 1 && pa.id === 'VPSNEW00000000000001' && !asked('/v1/callables/createSubAccount')[1]?.body?.mirrorId);
check('platform admin: the Firestore copy is written with the VPS id', mock.store.get('SubAccount/VPSNEW00000000000001')?.name === 'By the platform' && mock.store.get('SubAccount/VPSNEW00000000000001')?.onVps === undefined, JSON.stringify(mock.store.get('SubAccount/VPSNEW00000000000001')));

// The Firebase copy fails: the create goes on without one (warning).
mock.callables.createSubAccount = () => { throw Object.assign(new Error('Your Starter plan includes 3 sub-accounts.'), { code: 'functions/resource-exhausted' }); };
on['/v1/callables/createSubAccount'] = (b) => (b.check ? json({ ok: true, check: true }) : json({ id: 'NOCOPY00000000000001', ...b.account, onVps: true, mirrored: false }));
const noCopy = await createSubAccount({ agencyId: 'ag1', account: { name: 'No copy' }, isPlatformAdmin: false });
check('Firebase refusing the copy does not stop the VPS create (a warning)', noCopy.id === 'NOCOPY00000000000001' && noCopy.mirrored === false && /Firebase copy could not be made/.test(noCopy.warnings[0] || ''), JSON.stringify(noCopy));

// A plan limit on the VPS stops everything before Firebase is asked.
const fbBefore = firebaseCalls.length;
let created = 0;
mock.callables.createSubAccount = (p) => { firebaseCalls.push(p); return { id: 'X' }; };
on['/v1/callables/createSubAccount'] = (b) => (b.check ? json({ error: { code: 'resource-exhausted', message: 'Your Starter plan includes 3 sub-accounts.' } }, 429) : (created++, json({ id: 'Y' })));
let refused = null;
try { await createSubAccount({ agencyId: 'ag1', account: { name: 'Fourth' } }); } catch (e) { refused = e; }
check('plan limit: refused with the reason, nothing created anywhere', refused && /Starter plan includes 3/.test(refused.message) && firebaseCalls.length === fbBefore && created === 0, refused?.message);

// Rollback switch: new sub-accounts on Firebase again.
on['/v1/callables/createSubAccount'] = (b) => (b.check ? json({ error: { code: 'failed-precondition', message: 'New sub-accounts are created on Firebase right now.' } }, 400) : (created++, json({ id: 'Y' })));
const rolled = await createSubAccount({ agencyId: 'ag1', account: { name: 'Old way' } });
check('rollback switch: the Firebase callable only', rolled.id === 'X' && rolled.onVps === false && created === 0, JSON.stringify(rolled));
config = { ...config, defaultBackend: 'firestore' };
await loadBackendConfig();
const before = requests.length;
await createSubAccount({ agencyId: 'ag1', account: { name: 'Old way 2' } });
check('default_backend = firestore served: the VPS is not even asked', !requests.slice(before).some((r) => r.path === '/v1/callables/createSubAccount'));
config = { ...config, defaultBackend: 'postgres' };
await loadBackendConfig();

/* ================================================================ the wizard ==== */
const root = createRoot(document.getElementById('root'));
const seen = { create: null, phone: null, switch: null, open: true };
const snapshots = { loading: false, error: '', items: [
  { id: 'my1', name: 'Dental funnel', description: 'Our dental setup' },
  { id: 'imp1', name: 'Shared franchise kit', imported_from: 'otherAgency' },
  { id: 'dental-starter', name: 'Dental Starter', is_prebuilt: true, category: 'Healthcare' },
] };
const render = () => act(async () => {
  root.render(h(Wizard, {
    open: seen.open, onOpenChange: (o) => { seen.open = o; }, snapshots, canUseSnapshots: true, defaultTimezone: 'Asia/Kolkata', agencyId: 'ag1',
    onCreate: async (x) => { seen.create = x; return { id: 'NEWSUB00000000000001', name: x.account.name }; },
    onAddPhone: (c) => { seen.phone = c; }, onSwitch: (c) => { seen.switch = c; },
  }));
});
await render();
await settle();
check('start screen: title and subtitle', text().includes('Create a sub-account') && text().includes("Your client's own workspace, kept separate from your other clients. Choose how it starts."));
check('start screen: my and imported snapshots, start blank', text().includes('Dental funnel') && text().includes('My snapshot') && text().includes('Imported snapshot') && text().includes('Start blank') && text().includes('Add a snapshot anytime.'));
check('start screen: what your client gets', text().includes('WHAT YOUR CLIENT GETS'.toLowerCase()) || /what your client gets/i.test(text()));
check('start screen: the included modules', ['Conversations', 'Contacts', 'Calendars', 'Payments', 'Opportunities', 'Funnels', 'Website builder', 'Forms', 'Marketing', 'Automation', 'Reputation', 'Reporting'].every((m) => text().includes(m)) && text().includes("You're not locked in."));
check('start screen: blank by default', Boolean(btn('Continue with a blank account')));
check('library hidden until asked', !text().includes('Dental Starter'));
await click(btn('Browse all snapshots'), 'browse');
check('library by industry', text().includes('Healthcare') && text().includes('Dental Starter'));
await click([...document.querySelectorAll('[role="radio"]')].find((b) => text(b).includes('Dental funnel')), 'pick snapshot');
check('picking a snapshot changes the preview and the button', Boolean(btn('Continue with Dental funnel')) && text().includes('Our dental setup'));
await click(btn('Continue with Dental funnel'), 'continue');

check('wizard: New sub-account with the 4 steps', text().includes('New sub-account') && ['Name and category', 'Business details', 'Business owner', 'Review'].every((s) => text().includes(s)) && text().includes('Snapshot: Dental funnel'));
check('wizard: no Google search box without a Places key', !document.getElementById('cw-places'));
await click(btn('Next'), 'next without name');
check('name is required', text().includes('Enter the business name.') && Boolean(document.getElementById('cw-name')));
await setValue(document.getElementById('cw-name'), 'Smile Dental');
await setValue(document.getElementById('cw-category'), 'Dentist');
check('business categories are offered', document.querySelectorAll('#cw-categories option').length > 100);
const tagInput = document.getElementById('cw-tags');
await setValue(tagInput, 'Sydney');
await key(tagInput, 'Enter');
await setValue(tagInput, 'Dental');
await key(tagInput, 'Enter');
check('tags become chips', Boolean(btn('Remove tag Sydney')) && Boolean(btn('Remove tag Dental')));
await click(btn('Next'), 'to details');
check('step 2: business details', Boolean(document.getElementById('cw-address')) && Boolean(document.getElementById('cw-timezone')) && document.querySelector('[aria-current="step"]')?.textContent.includes('Business details'));
check('time zone starts at the default', document.getElementById('cw-timezone').value === 'Asia/Kolkata');
await setValue(document.getElementById('cw-country'), 'Australia');
check('the country sets the time zone', document.getElementById('cw-timezone').value === 'Australia/Sydney', document.getElementById('cw-timezone').value);
check('the time zone shows the default phone number', text().includes('Sets the default phone number: AU, area code 2 (New South Wales).'), text().slice(0, 300));
await setValue(document.getElementById('cw-timezone'), 'America/Chicago');
await setValue(document.getElementById('cw-country'), 'United States');
check('a time zone the person picked is kept when the country changes', document.getElementById('cw-timezone').value === 'America/Chicago');
check('Chicago: area code 312', text().includes('area code 312 (Chicago)'));
await setValue(document.getElementById('cw-city'), 'Chicago');
await setValue(document.getElementById('cw-bemail'), 'not-an-email');
await click(btn('Next'), 'details with bad email');
check('business e-mail is checked', text().includes("That e-mail address doesn't look valid."));
await setValue(document.getElementById('cw-bemail'), 'hello@smile.example');
await click(btn('Next'), 'to owner');
check('step 3: business owner, invite on by default', Boolean(document.getElementById('cw-email')) && text().includes('Invite them as the sub-account admin') && document.querySelector('input[type="checkbox"]').checked);
await click(btn('Next'), 'owner without email');
check('owner e-mail is required', text().includes("Enter the owner's e-mail address."));
await setValue(document.getElementById('cw-first'), 'Sam');
await setValue(document.getElementById('cw-last'), 'Smile');
await setValue(document.getElementById('cw-email'), 'Sam@Smile.example');
await click(btn('Next'), 'to review');
check('step 4: review summary', ['Smile Dental', 'Dentist', 'Sydney, Dental', 'Chicago, United States', 'America/Chicago', 'hello@smile.example', 'Sam Smile', 'Sam@Smile.example', 'Yes, as the sub-account admin', 'Snapshot: Dental funnel'].every((s) => text().includes(s)), text().slice(0, 600));
await click(btn('Back'), 'back');
check('Back goes to the previous step with the values kept', document.getElementById('cw-email')?.value === 'Sam@Smile.example');
await click(btn('Next'), 'review again');
await click(btn('Create'), 'create');
const acc = seen.create?.account || {};
check('Create sends the account', acc.name === 'Smile Dental' && acc.business_niche === 'Dentist' && acc.timezone === 'America/Chicago' && acc.country === 'United States' && acc.city === 'Chicago' && acc.business_email === 'hello@smile.example', JSON.stringify(acc));
check('owner invited: main e-mail = owner e-mail (lower case)', acc.email === 'sam@smile.example' && acc.owner_email === 'sam@smile.example' && acc.first_name === 'Sam', JSON.stringify(acc));
check('tags saved as labels', JSON.stringify(acc.labels) === JSON.stringify(['Sydney', 'Dental']));
check('the snapshot goes with it', seen.create?.snapshot?.id === 'my1');
check('ready: the phone number nudge from the time zone', text().includes('Smile Dental is ready') && text().includes('Add a phone number') && text().includes('area code 312'), text().slice(0, 400));
await click(btn('Add a phone number'), 'add phone');
check('Add a phone number hands over the new sub-account', seen.phone?.id === 'NEWSUB00000000000001');
await click(btn(/Switch to Sub-Account/), 'switch');
check('Switch to Sub-Account hands over the new sub-account', seen.switch?.id === 'NEWSUB00000000000001');

// Not inviting the owner: no owner_email.
seen.open = false; await render(); seen.open = true; await render(); await settle();
await click(btn('Continue with a blank account'), 'blank');
await setValue(document.getElementById('cw-name'), 'Quiet Co');
await click(btn('Next'));
await click(btn('Next'));
await setValue(document.getElementById('cw-email'), 'boss@quiet.example');
await click(document.querySelector('input[type="checkbox"]'), 'invite off');
await click(btn('Next'));
check('review says the owner is not invited', text().includes('Invite the owner') && text().includes('No') && text().includes('A blank account'));
await click(btn('Create'));
check('not invited: main e-mail kept, no owner_email, no snapshot', seen.create.account.email === 'boss@quiet.example' && !('owner_email' in seen.create.account) && seen.create.snapshot === null, JSON.stringify(seen.create));

/* ================================================================ fixes from the live test (2026-12-03) ==== */
const { deletionBannerText } = await server.ssrLoadModule('/src/lib/dataRightsModel.js');
seen.open = false; await render();
let made = null;
await act(async () => {
  root.render(h(Wizard, {
    open: true, onOpenChange: () => {}, snapshots, canUseSnapshots: true, defaultTimezone: 'Asia/Kolkata', agencyId: 'gig',
    agencies: [{ id: 'gig', name: 'GiG Infotech Pty Ltd' }, { id: 'sagar', name: "Sagar's Agency" }],
    onCreate: async (x) => { made = x; return { id: 'N2', name: x.account.name }; },
  }));
});
await settle();
await click(btn('Continue with a blank account'), 'blank');
check('agency: defaults to the header agency', document.getElementById('cw-agency')?.value === 'gig');
await setValue(document.getElementById('cw-agency'), 'sagar');
await setValue(document.getElementById('cw-name'), 'Agency pick');
// a page re-render (new header agency / profile refresh) while the wizard is open must not reset the pick
await act(async () => {
  root.render(h(Wizard, {
    open: true, onOpenChange: () => {}, snapshots, canUseSnapshots: true, defaultTimezone: 'Asia/Kolkata', agencyId: 'other-header-agency',
    agencies: [{ id: 'gig', name: 'GiG Infotech Pty Ltd' }, { id: 'sagar', name: "Sagar's Agency" }],
    onCreate: async (x) => { made = x; return { id: 'N2', name: x.account.name }; },
  }));
});
await settle();
check('agency: a page re-render keeps the pick', document.getElementById('cw-agency')?.value === 'sagar' && document.getElementById('cw-name')?.value === 'Agency pick');
await click(btn('Next'), 'to details');
const flagText = () => document.getElementById('cw-phone')?.parentElement.querySelector('select[aria-label="Country Code"]')?.value || '';
check('business phone starts in the default country', flagText() === 'IN', flagText());
await setValue(document.getElementById('cw-country'), 'United States');
check('business phone follows the chosen country (US +1)', flagText() === 'US', flagText());
await setValue(document.getElementById('cw-phone'), '2125550100');
await setValue(document.getElementById('cw-country'), 'Australia');
check('a typed number moves with the country until a code is picked', flagText() === 'AU', flagText());
await setValue(document.getElementById('cw-phone').parentElement.querySelector('select[aria-label="Country Code"]'), 'GB');
await setValue(document.getElementById('cw-country'), 'Canada');
check('a code the person picked is kept', flagText() === 'GB', flagText());
await click(btn('Next'), 'to owner');
await setValue(document.getElementById('cw-email'), 'a@b.example');
await click(btn('Next'), 'to review');
check('review shows the chosen agency', text().includes("Agency Sagar's Agency") || (text().includes('Agency') && text().includes("Sagar's Agency")), text().slice(0, 300));
await click(btn('Create'), 'create');
check('Create sends the chosen agency', made?.agencyId === 'sagar' && made?.form?.agency_id === 'sagar' && made?.account?.agency_id === 'sagar', JSON.stringify({ a: made?.agencyId, f: made?.form?.agency_id }));
check('the business phone sent has the picked code', made?.account?.phone === '+442125550100', made?.account?.phone);

const NOW = Date.parse('2026-12-03T10:00:00Z');
check('delete banner: the real purge date and time left', /will be permanently deleted on 4 Dec 2026, 10:00 am \(in 24 hours\)\./i.test(deletionBannerText('Test - delete me', '2026-12-04T10:00:00Z', { now: NOW, timeZone: 'UTC' })), deletionBannerText('Test - delete me', '2026-12-04T10:00:00Z', { now: NOW, timeZone: 'UTC' }));
check('delete banner: never "on (now)" without a purge time', !/\(now\)|on \(/.test(deletionBannerText('X', undefined, { now: NOW })) && /24 hours after/.test(deletionBannerText('X', undefined, { requestedAt: '2026-12-03T09:00:00Z', now: NOW, timeZone: 'UTC' })));
check('delete banner: a passed purge time says it is being deleted', /is being permanently deleted/.test(deletionBannerText('X', '2026-12-03T09:00:00Z', { now: NOW, timeZone: 'UTC' })));
await act(async () => root.unmount());

const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |useLayoutEffect|React Router Future Flag|Missing `Description`|DialogContent/.test(e));
check('no unexpected errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(s, '-', n, d ? `\n      ${d}` : '');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
