/**
 * Integration test: Marketing > Social Planner (src/components/marketing/SocialPlannerView.jsx) mounted for real in
 * jsdom; the planner lists come from the in-memory store through tests/integration/store-api.mjs (live through its
 * stream) and the socialPlanner callable is answered here:
 *   landing as in the GHL reference: headline, Major networks / Also available (no Community card), set-up vs
 *     "Not set up by the platform admin" cards, the client-invite banner, the four feature cards
 *   connecting Bluesky with an app password switches to the planner (live accounts)
 *   coming back from a network's sign-in (?social_pending=...) opens the page picker
 *   the calendar shows posts on their IST day; tabs count; a failed post shows its reason and retries
 *   the composer checks per network (Bluesky's 300 characters) and schedules with the IST date and time
 * Run: node tests/integration/social-planner.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/marketing?tab=social&social_pending=nonce123456&network=facebook', pretendToBeVisual: true });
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
// Firebase-zero: the planner lists come from GET /v1/accounts/:a/social/<kind>, answered from the store (live through its stream)
const { installStoreApi } = await import("./store-api.mjs");
installStoreApi({ mock, auth: (await server.ssrLoadModule("/src/lib/firebase.js")).auth });
const { toasts } = await server.ssrLoadModule(SONNER);
const { default: SocialPlannerView } = await server.ssrLoadModule('/src/components/marketing/SocialPlannerView.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
const type = async (el, value) => {
  const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event('input', { bubbles: true })); });
  await settle(2);
};

const { store, callables } = mock;
const calls = [];
const NETWORKS = [
  ['facebook', 'Facebook', true, true], ['instagram', 'Instagram', true, true], ['linkedin', 'LinkedIn', true, false], ['tiktok', 'TikTok', true, false], ['youtube', 'YouTube', true, false],
  ['pinterest', 'Pinterest', false, false], ['threads', 'Threads', false, false], ['bluesky', 'Bluesky', false, true], ['gbp', 'Google Business Profile', false, false],
].map(([id, label, major, configured]) => ({ id, label, short_label: id === 'gbp' ? 'GBP' : label, major, configured, reason: configured ? null : `${label} isn't set up by the platform admin yet.`, connect: id === 'bluesky' ? 'app_password' : 'oauth' }));

const TZ = 'Asia/Kolkata';
const now = new Date();
const istParts = (ms) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms)).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
const today = istParts(now.getTime());
// 10:00 IST on day `d` of the current IST month
const istAt = (d, hh = 10) => Date.UTC(today.year, today.month - 1, d, hh, 0) - 5.5 * 3600 * 1000;
const dayA = today.day <= 20 ? today.day + 2 : today.day - 5;

callables.socialPlanner = async (payload) => {
  calls.push(payload);
  const { op } = payload;
  if (op === 'status') return { networks: NETWORKS, accounts: [], timezone: TZ, ai: false, can_edit: true, can_create: true, can_delete: true, csv_max_rows: 200 };
  if (op === 'pending_targets') return { network: 'facebook', label: 'Facebook', targets: [{ external_id: '111', name: 'Chai Page', connected_here: false }, { external_id: '222', name: 'Second Page', connected_here: false }] };
  if (op === 'select_targets') {
    await mock.setDoc(mock.doc({}, 'SocialAccount', 'acc1_facebook_1'), { sub_account_id: 'acc1', network: 'facebook', name: 'Chai Page', status: 'connected' });
    return { network: 'facebook', connected: [{ id: 'acc1_facebook_1', network: 'facebook', name: 'Chai Page' }] };
  }
  if (op === 'connect_bluesky') {
    await mock.setDoc(mock.doc({}, 'SocialAccount', 'acc1_bluesky_1'), { sub_account_id: 'acc1', network: 'bluesky', name: 'Chai Shop', username: 'chai.bsky.social', status: 'connected' });
    return { network: 'bluesky', connected: [{ id: 'acc1_bluesky_1', network: 'bluesky', name: 'Chai Shop' }] };
  }
  if (op === 'save_post') return { id: 'new1', status: payload.mode === 'draft' ? 'draft' : 'scheduled', scheduled_ms: istAt(dayA), validation: {} };
  if (op === 'retry_post') return { ok: true, id: payload.id, retried: 1, status: 'publishing' };
  if (op === 'list_invites') return { invites: [] };
  return {};
};

store.clear();
store.set('SocialPost/p1', { sub_account_id: 'acc1', status: 'scheduled', text: 'Chai launch day', scheduled_ms: istAt(dayA), targets: { acc1_bluesky_1: { network: 'bluesky', account_name: 'Chai Shop', status: 'pending' } } });
store.set('SocialPost/p2', { sub_account_id: 'acc1', status: 'failed', text: 'Broken post', scheduled_ms: istAt(dayA, 12), failed_count: 1, targets: { acc1_bluesky_1: { network: 'bluesky', account_name: 'Chai Shop', status: 'failed', error: 'Bluesky rejected the post: Record too large' } } });
store.set('SocialPost/other', { sub_account_id: 'acc2', status: 'scheduled', text: 'Not mine', scheduled_ms: istAt(dayA) });

document.body.innerHTML = '<div id="root"></div>';
const root = createRoot(document.getElementById('root'));
await act(async () => {
  root.render(h(React.Fragment, null, h(MemoryRouter, null, h(SocialPlannerView, { accountId: 'acc1' })), h(ConfirmHost)));
});
await settle(15);

// ---- landing (no accounts yet) -----------------------------------------------------------------
check('landing: the GHL headline', text().includes('Grow your audience by posting across platforms in minutes'), text().slice(0, 300));
check('landing: connect section with Major networks and Also available', text().includes('Connect your social accounts') && text().includes('Major networks') && text().includes('Also available'));
const cards = [...document.querySelectorAll('[data-network]')].map((el) => el.getAttribute('data-network'));
check('landing: nine network cards in the GHL order, no Community card', JSON.stringify(cards) === JSON.stringify(['facebook', 'instagram', 'linkedin', 'tiktok', 'youtube', 'pinterest', 'threads', 'bluesky', 'gbp']) && !text().includes('Community'), JSON.stringify(cards));
const card = (id) => document.querySelector(`[data-network="${id}"]`);
check('landing: a network the platform admin has not set up says so, with no Connect button', text(card('linkedin')).includes('Not set up by the platform admin') && !btn('Connect LinkedIn'));
check('landing: set-up networks offer Connect', Boolean(btn('Connect Facebook')) && Boolean(btn('Connect Bluesky')));
check('landing: the client invite banner', text().includes('Need your client to connect accounts for you?') && Boolean(btn('Send social connect invite')));
check('landing: the four feature cards', ['Bulk Scheduling with CSV', 'Evergreen Queue Post', 'Recurring Post', 'Generate Feed from RSS Post'].every((t) => text().includes(t)));

// ---- back from Facebook's sign-in: choose Pages -----------------------------------------------
check('oauth return: the page picker opens with the offered Pages', text().includes('Choose Facebook accounts') && text().includes('Chai Page') && text().includes('Second Page'), text().slice(0, 600));
check('oauth return: the ?social_pending parameter is removed from the address', !w.location.search.includes('social_pending'), w.location.search);
const secondBox = [...document.querySelectorAll('button[role="checkbox"]')].find((b) => b.getAttribute('aria-label') === 'Connect Second Page');
if (secondBox) await click(secondBox);
await click(btn('Connect Selected'));
const sel = calls.find((c) => c.op === 'select_targets');
check('oauth return: only the ticked Pages are connected', sel && JSON.stringify(sel.ids) === '["111"]' && sel.nonce === 'nonce123456', JSON.stringify(sel));
await settle(30); // the live stream reloads the lists after a short pause
check('after connecting: the planner is the main view', Boolean(btn('Create Post')) && !text().includes('Grow your audience'), text().slice(0, 300));

// ---- connect Bluesky from the Accounts view ----------------------------------------------------
await click([...document.querySelectorAll('button')].find((b) => /Accounts/.test(b.getAttribute('aria-label') || '')));
check('accounts: the connect grid is reachable from the planner, connected Page listed', text().includes('Connect your social accounts') && text(card('facebook')).includes('Chai Page'));
await click(btn('Connect Bluesky'));
check('bluesky: the app password dialog opens', text().includes('Connect Bluesky') && text().includes('App password'));
const dialog = document.querySelector('[role="dialog"]');
const [handleInput, pwInput] = dialog ? [...dialog.querySelectorAll('input')] : [];
if (handleInput && pwInput) { await type(handleInput, 'chai.bsky.social'); await type(pwInput, 'abcd-efgh-ijkl-mnop'); }
const bskyBtn = dialog && [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Connect Bluesky');
if (bskyBtn) await click(bskyBtn);
const bc = calls.find((c) => c.op === 'connect_bluesky');
check('bluesky: handle and app password go to the server', bc && bc.handle === 'chai.bsky.social' && bc.appPassword === 'abcd-efgh-ijkl-mnop', JSON.stringify(bc));
await settle(30);
check('bluesky: the account appears on its card', text(card('bluesky')).includes('Chai Shop'));
await click(btn('Back to Planner'));

// ---- calendar ----------------------------------------------------------------------------------
const dayKey = `${today.year}-${String(today.month).padStart(2, '0')}-${String(dayA).padStart(2, '0')}`;
const cell = document.querySelector(`[data-day="${dayKey}"]`);
check('calendar: posts appear on their IST day', cell && text(cell).includes('Chai launch day') && text(cell).includes('Broken post'), text(cell || document.body).slice(0, 300));
check("calendar: other sub-accounts' posts are not shown", !text().includes('Not mine'));
const failedTab = [...document.querySelectorAll('button[role="tab"]')].find((b) => b.textContent.startsWith('Failed'));
check('tabs: Failed counts the failed post', failedTab && /Failed\s*1/.test(failedTab.textContent), failedTab?.textContent);
const chip = [...(cell?.querySelectorAll('button') || [])].find((b) => text(b).includes('Broken post'));
if (chip) await click(chip);
check('detail: a failed account shows the reason in plain words', text().includes('Bluesky rejected the post: Record too large'));
await click(btn('Retry Failed (1)'));
check('detail: Retry Failed asks the server to retry', calls.some((c) => c.op === 'retry_post' && c.id === 'p2'));
await act(async () => { document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await settle(4);

// ---- composer ----------------------------------------------------------------------------------
await click(btn('Create Post'));
check('composer: opens', text().includes('Write once, adjust for each network'));
const acctBtn = [...document.querySelectorAll('button[aria-pressed]')].find((b) => text(b).includes('Chai Shop'));
if (acctBtn) await click(acctBtn);
const caption = document.getElementById('social-caption');
if (caption) await type(caption, 'x'.repeat(320));
check('composer: Bluesky over 300 characters is flagged and blocks scheduling', text().includes('Bluesky allows 300 characters; this caption has 320.') && btn('Schedule Post')?.disabled === true, text().slice(0, 200));
if (caption) await type(caption, 'Fresh chai ☕ at the shop today #chai https://chai.example.com');
check('composer: the preview shows the caption', [...document.querySelectorAll('aside')].some((a) => text(a).includes('Fresh chai')));
check('composer: the per-network counter shows Bluesky graphemes (the emoji counts as one)', text().includes('61/300'), text().match(/\d+\/300/)?.[0]);
const sched = btn('Schedule Post');
check('composer: Schedule Post is enabled once the checks pass', sched && sched.disabled === false);
if (sched) await click(sched);
const saved = calls.find((c) => c.op === 'save_post');
check('composer: saves with mode schedule, the IST date / time and the chosen account', saved && saved.mode === 'schedule' && /^\d{4}-\d{2}-\d{2}$/.test(saved.date) && /^\d{2}:\d{2}$/.test(saved.time) && JSON.stringify(saved.account_ids) === '["acc1_bluesky_1"]' && saved.post.text.startsWith('Fresh chai'), JSON.stringify(saved));
check('composer: confirms with the IST time', toasts.list.some((t) => t.type === 'success' && /Scheduled for .* IST\./.test(t.message)), JSON.stringify(toasts.list));

await act(async () => { root.unmount(); });
check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
