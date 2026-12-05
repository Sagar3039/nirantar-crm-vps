/**
 * Integration test: Platform Settings, mounted for real in jsdom against fake callables and the fake Firestore.
 *   menu: grouped sections, ?section= deep links, search (Enter opens the best match), phone picker
 *   overview: every service's status, what needs attention (worst first) with a way to fix it, recent changes
 *   unsaved changes: the save bar says so, switching section asks first (and can be cancelled), Discard
 *   sign-ups & maintenance, legal links (checks, what is stored), new agency defaults (trial length, founding places)
 *   secrets: the Meta App Secret shows "Saved" + Replace, is sent once, and is never in the page, a field, storage or
 *     the console afterwards
 *   payments: test mode named, the webhook URL; SMS: masked status only; change history: who changed what
 * Run: node tests/integration/platform-settings.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/platform/settings', pretendToBeVisual: true });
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
Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
const logged = [];
const errors = [];
for (const m of ['log', 'info', 'warn', 'debug']) { const was = console[m]; console[m] = (...a) => { logged.push(a.map(String).join(' ')); if (m === 'log') was(...a); }; }
console.error = (...a) => { logged.push(a.map(String).join(' ')); errors.push(String(a[0]).slice(0, 200)); };
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
    ...(await import('./vps-test-aliases.mjs')).vpsAliases(),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
const { toasts } = await server.ssrLoadModule(SONNER);
const { default: PlatformSettings } = await server.ssrLoadModule('/src/pages/platform/PlatformSettings.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route, useLocation } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : String(detail).slice(0, 500)]);
const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await wait(12); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const click = async (el, what = '') => {
  if (!el) { results.push(['FAIL', `missing control to click ${what}`, (new Error().stack || '').split('\n')[2] || '']); return; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); });
  await settle();
};
const btn = (label, rootEl = document.body) => [...rootEl.querySelectorAll('button')].find((b) => (label instanceof RegExp ? label.test(text(b)) || label.test(b.getAttribute('aria-label') || '') : text(b) === label || b.getAttribute('aria-label') === label));
const setValue = async (el, value) => {
  if (!el) { results.push(['FAIL', 'missing field', (new Error().stack || '').split('\n')[2] || '']); return; }
  const proto = el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await settle(2);
};
const key = async (el, k) => { await act(async () => { el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); await settle(); };
const submit = async (form) => { await act(async () => { form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); }); await settle(); };
const field = (label) => { const l = [...document.querySelectorAll('label')].find((x) => x.htmlFor && text(x).replace('*', '') === label); return l ? document.getElementById(l.htmlFor) : null; };
const nav = () => document.querySelector('nav[aria-label="Platform settings sections"]');
const menuItem = (label) => [...nav().querySelectorAll('button')].find((b) => text(b).startsWith(label));
const pills = () => [...document.querySelectorAll('section h2')].map((x) => text(x));
const toasted = (re) => toasts.list.some((t) => re.test(t.message));
const dialog = () => document.querySelector('[role="alertdialog"]');
const fail = (message, code = 'failed-precondition') => { throw Object.assign(new Error(message), { code: `functions/${code}` }); };

// ---------------------------------------------------------------- the fake callables ----
const calls = [];
const last = (name) => calls.filter((c) => c.name === name).at(-1)?.p;
const on = {};
const fake = (name, pick = (p) => p?.action || p?.op || '') => {
  mock.callables[name] = (p) => {
    calls.push({ name, p: JSON.parse(JSON.stringify(p || {})) });
    const f = on[`${name}:${pick(p)}`] || on[name];
    return f ? f(p) : fail(`no fake for ${name} ${pick(p)}`, 'unknown');
  };
};
for (const n of ['platformHealth', 'billing', 'getTwilioStatus', 'metaAppStatus', 'metaSaveAppConfig', 'whatsapp', 'leadAds', 'socialPlanner', 'mediaLibrary', 'auditLogs', 'getPlatformStatus', 'platformEmail']) fake(n);

const HEALTH = {
  checked_at: new Date().toISOString(),
  config: { maintenance: false, signups_open: true },
  email: { provider: 'ses', configured: true, sandbox: true, sending_enabled: true, from_domain: 'frannest.com', events_on: false },
  sms: { platform_default: true, verify: true, default_number: true, voice: false, inbound_error: null },
  webhooks: { scanned: 4, failed: 1, last_received_at: new Date(Date.now() - 3600e3).toISOString(), last_failure: { type: 'refund.processed', error: 'Account missing', at: new Date(Date.now() - 7200e3).toISOString() } },
  reconciliation: { date: '2026-11-25', findings: 0, high: 0, complete: true },
  apps: { meta: { configured: true, lead_ads: false }, whatsapp: { embedded_signup: false }, social: { linkedin: true } },
  gst: { enabled: false, registration: null },
  trial: { trial_days: 14, founding_enabled: true, founding_left: 6 },
  payments: { provider: 'razorpay', key_mode: 'test', key_set: true },
  ai: { anthropic: true },
  // the daily production watchdog (server/src/ops/watchdog.js)
  watchdog: { checked_at: new Date(Date.now() - 3600e3).toISOString(), ok: false, failing: 1, checks: [
    { id: 'blank_location', title: 'New contacts without a country or time zone', ok: true, count: 0, accounts: [] },
    { id: 'sms_plus91_non_india', title: 'Texts sent to +91 numbers from a sub-account outside India', ok: false, count: 3, accounts: [{ name: 'Guerrilla Franchising', count: 3 }] },
    { id: 'phones_without_plus', title: 'New contacts with a phone stored without a country code (+)', ok: true, count: 0, disabled: 'enabled once phone-default ships', accounts: [] },
  ] },
};
const CATALOG = { currency: 'INR', trial_days: 14, provider: { name: 'razorpay', mode: 'test', configured: true, keyId: 'rzp_test_abc123' }, plans: [{ id: 'starter', name: 'Starter', limits: { sub_accounts: 3, users: 10, contacts: -1, media_storage_gb: -1 } }, { id: 'unlimited', name: 'Unlimited', limits: { sub_accounts: -1, users: -1, contacts: -1, media_storage_gb: -1 } }] };
let policy = { trial: { trial_days: 14 }, founding: { enabled: true, seats: 10, claimed: 4, left: 6, days: 365 }, limits: { min_days: 1, max_days: 60, max_seats: 100000, default_days: 14, founding_days: 365 } };
Object.assign(on, {
  platformHealth: () => HEALTH,
  'billing:catalog': () => CATALOG,
  'billing:trial_policy': () => policy,
  'billing:trial_policy_save': (p) => { policy = { ...policy, trial: { trial_days: p.trial_days }, founding: { ...policy.founding, enabled: p.founding_enabled, seats: p.founding_seats, left: p.founding_seats - 4 } }; return { trial: policy.trial, founding: policy.founding }; },
  getTwilioStatus: () => ({ connected: true, account_sid_masked: 'AC••••••••4f2a', default_number: '+15550001111', default_country_code: '1', voice_configured: false, whatsapp_configured: false, cached_numbers: ['+15550001111'] }),
  'auditLogs:list': () => ({ items: [{ id: 'e1', action: 'platform.settings_updated', document_id: 'platform_config', actor: { type: 'platform_admin', id: 'pa', name: 'Asha Admin' }, created_at: new Date().toISOString(), changes: [{ field: 'maintenanceMode', label: 'Maintenance mode', before: false, after: true }], summary: 'Platform settings: maintenance mode on' }], nextCursor: null }),
  getPlatformStatus: () => ({ maintenanceMode: false, allowSelfRegistration: true, legal: { terms_url: '/terms', privacy_url: '/privacy', refund_url: '' } }),
});

let root;
let where = '';
const Where = () => { const l = useLocation(); where = `${l.pathname}${l.search}`; return null; };
const mount = async (path = '/platform/settings') => {
  calls.length = 0; toasts.list.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(React.Fragment, null, h(MemoryRouter, { initialEntries: [path] }, h(Where), h(Routes, null, h(Route, { path: '/platform/settings', element: h(PlatformSettings) }))), h(ConfirmHost))); });
  await settle(12);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };

// ================================================================ menu + overview ====
mock.store.set('SystemSettings/platform_config', { maintenanceMode: false, allowSelfRegistration: true, support_contact: { email: 'care@nirantar.test' }, twilioAuthToken: 'old-plain-token' });
await mount();
const groups = [...nav().querySelectorAll('.eyebrow')].map(text);
check('menu: grouped sections', JSON.stringify(groups) === JSON.stringify(['Platform', 'Messaging', 'Apps', 'Billing', 'Security']), groups.join(','));
check('menu: Overview is open by default and marked current', menuItem('Overview')?.getAttribute('aria-current') === 'page' && pills()[0] === 'Overview');
check('overview: one card per service with its status', text().includes('Email') && text().includes('Test mode') && text().includes('AWS sandbox: only verified addresses receive mail.') && text().includes('Connected') && text().includes('1 failed'), text().slice(0, 600));
const attention = document.querySelector('ul[aria-label="Needs attention"]');
const firstProblem = text(attention?.querySelector('li'));
check('overview: what needs attention, worst first', Boolean(attention) && /^Problem: Payment webhooks: 1 failed/.test(firstProblem) && text(attention).includes('Email: Test mode'), firstProblem);
check('overview: recent changes name who changed what', text().includes('Recent changes') && text().includes('Asha Admin') && text().includes('changed the platform settings') && text().includes('Maintenance mode'));
check('overview: the data watchdog lists failing checks with their sub-accounts', text().includes('Data watchdog') && text().includes('Texts sent to +91 numbers from a sub-account outside India: 3') && text().includes('Guerrilla Franchising 3') && !text().includes('phone stored without a country code'), text().slice(0, 200));
check('overview: no secret or key in the page', !document.documentElement.outerHTML.includes('old-plain-token'));
await click(btn('Fix', attention?.querySelector('li')), 'Fix');
check('overview: Fix opens the section (deep link)', where === '/platform/settings?section=payments' && pills()[0] === 'Payments (Razorpay)', where);
check('payments: provider and mode, never a secret key', text().includes('rzp_test_abc123') && text().includes('Test') && text().includes('/v1/hooks/payments/razorpay') && text().includes('refund.processed'), text().slice(0, 400));
check('payments: the events to tick are listed', text().includes('payment.captured') && text().includes('token.paused'));

// Search: Enter opens the best match.
const search = nav().querySelector('input[type="search"]');
await setValue(search, 'twilio');
check('search: finds by keyword and says how many', text(nav()).includes('1 section found') && Boolean(menuItem('SMS & Calls')) && !menuItem('Email (AWS SES)'), text(nav()));
await key(search, 'Enter');
check('search: Enter opens the first match and clears the box', where === '/platform/settings?section=sms' && search.value === '' && text().includes('AC••••••••4f2a'), where);
check('sms: status only, plus a warning about the old plain-text keys', text().includes('+15550001111') && text().includes('Old Twilio keys are stored in plain text') && last('getTwilioStatus').accountId === 'agency_default');
await setValue(search, 'zzzz');
check('search: nothing found says what to try', text(nav()).includes('No section matches') && text(nav()).includes('Try another word'));
await setValue(search, '');
await unmount();

// ================================================================ unsaved changes + sign-ups ====
await mount('/platform/settings?section=access');
const maint = document.getElementById('ps-maint');
await click(maint, 'maintenance switch');
check('access: turning maintenance on warns what happens', text().includes('Every agency and sub-account is locked out when you save') && text().includes('You have unsaved changes.'));
check('menu: the section with changes is marked', Boolean(menuItem('Sign-ups & Maintenance')?.querySelector('[aria-label="Unsaved changes"]')));
await click(menuItem('Legal Links'), 'Legal Links');
check('unsaved: switching section asks first', Boolean(dialog()) && text(dialog()).includes('Leave without saving?'), text(dialog()));
await click(btn('Keep Editing', dialog()), 'Keep Editing');
check('unsaved: Keep Editing stays, nothing lost', where === '/platform/settings?section=access' && document.getElementById('ps-maint')?.getAttribute('aria-checked') === 'true', where);
await setValue(field('Maintenance message'), 'Back at 6 pm IST.');
await submit(document.querySelector('form[aria-label="Sign-ups and maintenance"]'));
const cfg = mock.store.get('SystemSettings/platform_config');
check('access: saved as before (same fields and names)', cfg.maintenanceMode === true && cfg.maintenanceMessage === 'Back at 6 pm IST.' && cfg.allowSelfRegistration === true && cfg.support_contact.email === 'care@nirantar.test' && toasted(/Maintenance mode is on/), JSON.stringify(cfg));
check('access: saved means no unsaved warning', text().includes('All changes saved') && !menuItem('Sign-ups & Maintenance')?.querySelector('[aria-label="Unsaved changes"]'));
await click(menuItem('SMS & Calls'), 'SMS');
check('unsaved: nothing to save, no question', !dialog() && where === '/platform/settings?section=sms', where);
check('access: saving removed the old plain-text keys (deleteField), so no warning any more', !text().includes('Old Twilio keys are stored in plain text'));
await click(menuItem('Legal Links'), 'Legal Links');

// ================================================================ legal links ====
await setValue(field('Terms of service'), 'http://terms.test');
await setValue(field('Refund & cancellation policy'), 'https://nirantar.test/refunds');
await submit(document.querySelector('form[aria-label="Legal links"]'));
check('legal: a wrong link is said under its field and nothing is saved', text().includes('Enter a link that starts with https://') && field('Terms of service').getAttribute('aria-invalid') === 'true' && !mock.store.get('SystemSettings/platform_config').legal && document.activeElement === field('Terms of service'));
await setValue(field('Terms of service'), '');
await submit(document.querySelector('form[aria-label="Legal links"]'));
check('legal: stored clean; empty means the site page', JSON.stringify(mock.store.get('SystemSettings/platform_config').legal) === '{"terms_url":"","privacy_url":"","refund_url":"https://nirantar.test/refunds"}' && toasted(/Legal links saved/), JSON.stringify(mock.store.get('SystemSettings/platform_config').legal));
check('legal: shows what agencies see', text().includes('Refunds & cancellations') && Boolean(document.querySelector('a[href="/terms"]')));

// ================================================================ new agency defaults ====
await click(menuItem('New Agency Defaults'), 'defaults');
check('defaults: trial length, founding places and plan limits', field('Free trial (days)')?.value === '14' && field('Founding-member places')?.value === '10' && text().includes('4 claimed so far') && text().includes('Starter') && text().includes('Unlimited'), text().slice(0, 500));
await setValue(field('Free trial (days)'), '0');
await setValue(field('Founding-member places'), '3');
await submit(document.querySelector('form[aria-label="New agency defaults"]'));
check('defaults: checks before sending', text().includes('Enter a whole number of days from 1 to 60') && !calls.some((c) => c.p.action === 'trial_policy_save'));
await setValue(field('Free trial (days)'), '30');
await submit(document.querySelector('form[aria-label="New agency defaults"]'));
check('defaults: places never below those claimed', text().includes('4 places are already taken') && !calls.some((c) => c.p.action === 'trial_policy_save'));
await setValue(field('Founding-member places'), '25');
await submit(document.querySelector('form[aria-label="New agency defaults"]'));
const saved = calls.find((c) => c.p.action === 'trial_policy_save')?.p;
check('defaults: saved through the billing callable', saved && saved.trial_days === 30 && saved.founding_seats === 25 && saved.founding_enabled === true && toasted(/New agencies get these/), JSON.stringify(saved));
await unmount();

// ================================================================ Meta app: write-only secret ====
const SECRET = 'abcdef0123456789abcdef0123456789';
let metaState = { configured: true, app_id: '1234567890', has_secret: true, verify_token: 'verify-token-1', graph_version: 'v21.0', webhook_url: 'https://x.test/metaWebhook', oauth_redirect_uri: 'https://x.test/metaOAuthCallback' };
on.metaAppStatus = () => metaState;
on.metaSaveAppConfig = (p) => { metaState = { ...metaState, app_id: p.app_id }; return metaState; };
await mount('/platform/settings?section=meta');
check('meta: a saved secret is never shown: "Saved" and Replace, no field', text().includes('Saved') && Boolean(btn('Replace')) && !document.getElementById('meta-app-secret'));
await click(btn('Replace'), 'Replace');
const secretField = document.getElementById('meta-app-secret');
check('meta: Replace gives an empty password field, kept out of autofill', secretField?.type === 'password' && secretField.value === '' && secretField.getAttribute('autocomplete') === 'new-password');
await act(async () => { secretField.value = 'short'; secretField.dispatchEvent(new w.Event('input', { bubbles: true })); });
await settle(2);
check('meta: typing a secret counts as an unsaved change', text().includes('You have unsaved changes.'));
await submit(document.querySelector('form[aria-label="Meta app settings"]'));
check('meta: a wrong secret is said before sending', text().includes("That App Secret doesn't look right") && !calls.some((c) => c.name === 'metaSaveAppConfig'));
await act(async () => { document.getElementById('meta-app-secret').value = SECRET; document.getElementById('meta-app-secret').dispatchEvent(new w.Event('input', { bubbles: true })); });
await settle(2);
await submit(document.querySelector('form[aria-label="Meta app settings"]'));
check('meta: the secret is sent once', last('metaSaveAppConfig')?.app_secret === SECRET && toasted(/Meta app settings saved/));
const leaked = [
  document.documentElement.outerHTML.includes(SECRET) && 'page',
  [...document.querySelectorAll('input')].some((i) => i.value.includes(SECRET)) && 'field',
  JSON.stringify({ ...localStorage, ...sessionStorage }).includes(SECRET) && 'storage',
  logged.some((l) => l.includes(SECRET)) && 'console',
  toasts.list.some((t) => t.message.includes(SECRET)) && 'toast',
].filter(Boolean);
check('meta: after saving the secret is nowhere to be read back', leaked.length === 0, leaked.join(','));
check('meta: back to "Saved", nothing unsaved', Boolean(btn('Replace')) && text().includes('All changes saved'));
await unmount();

// ================================================================ media storage apps ====
const PICKER = 'AIzaSyA-test_key_0123456789abcdefghijkl';
const CANVA_SECRET = 'cnvca-SECRET-1234567890';
let mediaView = { token_key: true, redirect_uri: 'https://us-central1-demo.cloudfunctions.net/mediaOAuthCallback', canva: { client_id: '', has_secret: false, source: null }, drive: { has_picker_key: false, source: null }, updated_at: null };
on['mediaLibrary:platform_apps'] = () => mediaView;
on['mediaLibrary:platform_apps_save'] = (p) => {
  if (p.app === 'drive') mediaView = { ...mediaView, drive: { has_picker_key: true, source: 'saved' } };
  if (p.app === 'canva') mediaView = { ...mediaView, canva: { client_id: p.client_id, has_secret: true, source: 'saved' } };
  return mediaView;
};
await mount('/platform/settings?section=media');
check('media: loads through mediaLibrary with no sub-account; shows the redirect URI', last('mediaLibrary')?.action === 'platform_apps' && !('accountId' in (last('mediaLibrary') || {})) && text().includes('mediaOAuthCallback') && text().includes('0 of 2 set up'), JSON.stringify(last('mediaLibrary')));
const typeInto = async (el, v) => { await act(async () => { el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); }); await settle(2); };
await typeInto(document.getElementById('media-picker-key'), 'not-a-key');
await submit(document.querySelector('form[aria-label="Google Drive"]'));
check('media: a wrong Picker key is said before sending', text().includes('A Google API key starts with AIza') && !calls.some((c) => c.name === 'mediaLibrary' && c.p.action === 'platform_apps_save'));
await typeInto(document.getElementById('media-picker-key'), PICKER);
await submit(document.querySelector('form[aria-label="Google Drive"]'));
check('media: the Picker key is sent once and the card says Set up', last('mediaLibrary')?.app === 'drive' && last('mediaLibrary')?.picker_api_key === PICKER && toasted(/Google Picker key saved/) && text().includes('1 of 2 set up'));
await setValue(document.getElementById('media-canva-id'), 'wrong');
await typeInto(document.getElementById('media-canva-secret'), CANVA_SECRET);
await submit(document.querySelector('form[aria-label="Canva app"]'));
check('media: a wrong Canva Client ID is said before sending', text().includes('The Canva Client ID starts with OC-') && last('mediaLibrary')?.app !== 'canva');
await setValue(document.getElementById('media-canva-id'), 'OC-AZabc123def456');
await submit(document.querySelector('form[aria-label="Canva app"]'));
check('media: the Canva app is saved', last('mediaLibrary')?.app === 'canva' && last('mediaLibrary')?.client_secret === CANVA_SECRET && toasted(/Canva saved/) && text().includes('2 of 2 set up'));
const mediaLeak = [PICKER, CANVA_SECRET].filter((v) => document.documentElement.outerHTML.includes(v) || [...document.querySelectorAll('input')].some((i) => i.value.includes(v)) || toasts.list.some((t) => t.message.includes(v)));
check('media: neither the key nor the secret can be read back from the page', mediaLeak.length === 0, mediaLeak.join(','));
await unmount();

// ================================================================ change history ====
await mount('/platform/settings?section=history');
check('history: entries with who and which fields', text().includes('Asha Admin') && text().includes('changed the platform settings') && last('auditLogs').agencyId === 'platform' && last('auditLogs').filters.action === 'platform.settings_updated', JSON.stringify(last('auditLogs')));
await setValue(document.getElementById('ps-history-filter'), 'all');
check('history: Show filter asks the server again', calls.filter((c) => c.name === 'auditLogs').length >= 2 && JSON.stringify(last('auditLogs').filters) === '{}');
on['auditLogs:list'] = () => fail('Only platform admins can read this.', 'permission-denied');
await setValue(document.getElementById('ps-history-filter'), 'settings');
check('history: refusal is explained, with a way to retry', text().includes('Only platform admins can see the change history.') && Boolean(btn('Try Again')));
await unmount();

// ================================================================ overview when the status can't be loaded ====
on.platformHealth = () => fail('Platform admins only.', 'permission-denied');
await mount('/platform/settings');
check('overview: an error is said, cards say they could not check', text().includes('Platform admins only.') && text().includes("Couldn't check") && Boolean(btn(/Check Again/)));
await unmount();

const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |useLayoutEffect|React Router Future Flag|Missing `Description`|DialogContent/.test(e));
check('no unexpected errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(s, '-', n, d ? `\n      ${d}` : '');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
