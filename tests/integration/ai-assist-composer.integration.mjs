/**
 * Integration test: AI assist in the composers (docs/vps/AI_ASSIST.md), mounted for real in jsdom with a fake VPS API.
 *   1. Bulk SMS dialog: the AI button opens the actions; Shorten streams into a preview; Replace Text puts it in the
 *      message box; nothing is sent (no startBulkMessage); the request names the action, surface and channel.
 *   2. A refusal shows the message and keeps the text; Insert Below keeps the original.
 *   3. Conversations: Suggest Replies fills the composer only when a reply is picked; Analyse shows the result.
 *   4. Ctrl+J on any text box (AiAssistProvider) fixes the text in place.
 *   5. AI not set up on the server: the button stays, greyed, and says why.
 * Run: node tests/integration/ai-assist-composer.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

process.env.VITE_AI_ASSIST = 'on';
process.env.VITE_CRM_API_URL = 'https://api.example.test';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/contacts', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent; globalThis.KeyboardEvent = w.KeyboardEvent;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; globalThis.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.IntersectionObserver = RO;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
globalThis.requestAnimationFrame ??= (fn) => setTimeout(fn, 0);
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

/* ---- the fake VPS API ------------------------------------------------------------------------------------------ */
const requests = [];
let status = { configured: true, enabled: true, plan: { included: true }, available: true, model: 'claude-opus-5-5', can_manage: false, settings: { enabled: true } };
let nextText = 'Diwali offer: 20% off today!';
let refuse = false;
const sse = (events) => new Response(new ReadableStream({
  start(c) {
    const enc = new TextEncoder();
    // Split across chunks the way a network would.
    const raw = events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
    for (let i = 0; i < raw.length; i += 17) c.enqueue(enc.encode(raw.slice(i, i + 17)));
    c.close();
  },
}), { status: 200, headers: { 'content-type': 'text/event-stream' } });
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const body = init.body ? JSON.parse(init.body) : null;
  requests.push({ url: u, method: init.method || 'GET', body, auth: init.headers?.authorization });
  if (u.endsWith('/v1/accounts/acc1/ai-assist')) return new Response(JSON.stringify(status), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/ai-assist/run')) {
    if (body.stream) {
      if (refuse) return sse([['start', {}], ['refusal', { message: 'The AI declined to help with this text.' }]]);
      const parts = nextText.match(/.{1,5}/g).map((t) => ['delta', { text: t }]);
      return sse([['start', { action: body.action }], ...parts, ['done', { text: nextText }]]);
    }
    if (body.action === 'suggest_replies') return Response.json({ status: 'ok', result: { suggestions: [{ label: 'Answer', text: 'Yes, Saturday 11:00 is free.' }, { label: 'Ask', text: 'Which time suits you?' }, { label: 'Book', text: 'Shall I book it?' }] } });
    if (body.action === 'analyze_conversation') return Response.json({ status: 'ok', result: { summary: 'Asha wants a Saturday slot.', customer_intent: 'Book a facial', sentiment: 'positive', sentiment_reason: 'Friendly', urgency: 'high', open_questions: ['What is the price?'], next_steps: ['Send the price'] } });
  }
  return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
};

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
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
const fb = await server.ssrLoadModule('/src/lib/firebase.js');
fb.auth.currentUser.getIdToken = async () => 'test-id-token';
const { default: BulkSmsModal } = await server.ssrLoadModule('/src/components/contacts/BulkSmsModal.jsx');
const { default: AiConversationTools } = await server.ssrLoadModule('/src/components/ai/AiConversationTools.jsx');
const { default: AiAssistProvider } = await server.ssrLoadModule('/src/components/ai/AiAssistProvider.jsx');
const { default: AiAssistMenu } = await server.ssrLoadModule('/src/components/ai/AiAssistMenu.jsx');
const { getAiStatus } = await server.ssrLoadModule('/src/lib/aiAssistApi.js');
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
const setValue = async (el, value) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
  await settle(3);
};
const byId = (id) => document.getElementById(id);
const runs = () => requests.filter((r) => r.url.endsWith('/ai-assist/run'));

const { store } = mock;
store.clear();
store.set('SubAccount/acc1', { name: 'Acme', timezone: 'Asia/Kolkata' });
mock.callables.getTwilioNumbers = async () => ({ all: [{ phone_number: '+15550000000' }], assigned: ['+15550000000'], available: [], defaultNumber: '+15550000000' });
mock.callables.smsSettings = async () => ({ provider: 'twilio', templates: [] });
let started = null;
mock.callables.startBulkMessage = async (p) => { started = p; return { success: true }; };

let root;
const mount = async (el, path = '/account/acc1/contacts') => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: '/account/:accountId/*', element: el }))));
  });
  await settle(14);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };

/* ---- 1. Bulk SMS: Shorten -> Replace Text ---------------------------------------------------------------------- */
const contacts = [{ id: 'c1', sub_account_id: 'acc1', first_name: 'Troy', last_name: 'T', phone: '+919876510000' }];
await mount(h(BulkSmsModal, { open: true, onClose: () => {}, selectedContacts: contacts, accountId: 'acc1', onComplete: () => {} }));
const dlg = () => document.querySelector('[role="dialog"]');
const msg = byId('bulk-sms-message');
await setValue(msg, 'Hello everyone, this Diwali we are giving you twenty percent off on everything in the store, today only!');
const aiBtn = () => btn('AI', dlg());
check('the AI button sits beside the SMS message', Boolean(aiBtn()), text(dlg()).slice(0, 300));
check('status is read once from the VPS with the ID token', requests.some((r) => r.url.endsWith('/v1/accounts/acc1/ai-assist') && r.auth === 'Bearer test-id-token'), JSON.stringify(requests.slice(0, 3)));
await click(aiBtn(), 'AI button');
const panel = () => document.querySelector('[data-radix-popper-content-wrapper]') || document.body;
check('the actions are listed (tones, quick actions, languages)', ['Friendly', 'Professional', 'Persuasive', 'Empathetic', 'Concise', 'Fix Grammar & Spelling', 'Shorten', 'Expand', 'Continue Writing', 'English', 'Hindi', 'Bengali'].every((l) => btn(l, panel())), text(panel()).slice(0, 400));
await click(btn('Shorten', panel()), 'Shorten');
await settle(6);
const result = () => document.querySelector('[data-testid="ai-result"]');
check('the shortened text streams into the preview', text(result()) === nextText, text(result()));
const req = runs().at(-1)?.body;
check('the request: action shorten, surface bulk_sms, channel sms, stream, the text', req?.action === 'shorten' && req.surface === 'bulk_sms' && req.channel === 'sms' && req.stream === true && /twenty percent/.test(req.text), JSON.stringify(req));
check('nothing changed in the message box yet', /twenty percent/.test(msg.value), msg.value);
await click(btn('Replace Text', panel()), 'Replace Text');
check('Replace Text puts the AI text in the message box', byId('bulk-sms-message').value === nextText, byId('bulk-sms-message').value);
check('a toast says to review before sending', toasts.list.some((t) => /Review it before you send/.test(t.message)), JSON.stringify(toasts.list.slice(-2)));
check('nothing was sent: no bulk message started', started === null);

/* ---- 2. refusal; Insert Below ---------------------------------------------------------------------------------- */
refuse = true;
await click(aiBtn(), 'AI button');
await click(btn('Friendly', panel()), 'Friendly');
await settle(4);
check('a refusal is shown and Replace Text stays disabled', /declined/.test(text(panel())) && btn('Replace Text', panel())?.disabled === true, text(panel()).slice(0, 300));
check('the rewrite request carries the tone', runs().at(-1)?.body.tone === 'friendly' && runs().at(-1)?.body.action === 'rewrite');
refuse = false;
nextText = 'नमस्ते! आज 20% की छूट।';
await click(btn('Back to AI actions', panel()), 'Back');
await click(btn('Hindi', panel()), 'Hindi');
await settle(4);
await click(btn('Insert Below', panel()), 'Insert Below');
check('Insert Below keeps the original and adds the translation under it', byId('bulk-sms-message').value === `Diwali offer: 20% off today!\n\n${nextText}`, byId('bulk-sms-message').value);
check('translate request names the language', runs().at(-1)?.body.action === 'translate' && runs().at(-1)?.body.language === 'hi');
await unmount();

/* ---- 3. conversation tools ------------------------------------------------------------------------------------- */
let composed = '';
const Conv = () => {
  const [message, setMessage] = React.useState('');
  composed = message;
  return h('div', null,
    h(AiConversationTools, { accountId: 'acc1', contact: { id: 'c9', first_name: 'Asha' }, channel: 'SMS', message, setMessage, messages: [{ id: 'm1', type: 'sms', isIncoming: true, text: 'Is Saturday free?', rawDate: '2026-11-29T09:00:00Z' }] }),
    h('textarea', { 'aria-label': 'Message', value: message, onChange: (e) => setMessage(e.target.value) }));
};
await mount(h(Conv), '/account/acc1/conversations');
await click(btn('Suggest Replies'), 'Suggest Replies');
await settle(4);
const sreq = runs().at(-1)?.body;
check('suggestions request: Firestore sub-account sends the thread it shows', sreq?.action === 'suggest_replies' && sreq.contactId === 'c9' && sreq.messages?.[0]?.text === 'Is Saturday free?' && sreq.channel === 'sms', JSON.stringify(sreq));
check('3 suggested replies are shown; the composer is still empty', ['Yes, Saturday 11:00 is free.', 'Which time suits you?', 'Shall I book it?'].every((t) => text().includes(t)) && composed === '', text().slice(0, 400));
const pick = [...document.querySelectorAll('button')].find((b) => /Which time suits you\?/.test(b.textContent));
await click(pick, 'a suggestion');
check('picking a reply only fills the composer', composed === 'Which time suits you?' && document.querySelector('textarea[aria-label="Message"]').value === 'Which time suits you?', composed);
await click(btn('Analyse'), 'Analyse');
await settle(4);
check('analysis: summary, intent, sentiment, open questions, next steps', ['Asha wants a Saturday slot.', 'Book a facial', 'positive', 'What is the price?', 'Send the price'].every((t) => text().includes(t)), text().slice(0, 500));
await unmount();

/* ---- 4. Ctrl+J on any text box --------------------------------------------------------------------------------- */
nextText = 'We are open on Saturday.';
let plain = 'we is open saturday';
const Plain = () => {
  const [v, setV] = React.useState(plain);
  plain = v;
  return h(AiAssistProvider, { accountId: 'acc1' }, h('textarea', { 'aria-label': 'Plain note', value: v, onChange: (e) => setV(e.target.value) }));
};
await mount(h(Plain), '/account/acc1/opportunities');
const ta = document.querySelector('textarea[aria-label="Plain note"]');
await act(async () => { ta.focus(); ta.dispatchEvent(new w.FocusEvent('focusin', { bubbles: true })); });
await act(async () => { ta.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true, cancelable: true })); });
await settle(6);
check('Ctrl+J opens Ask AI for the focused text box', Boolean(document.querySelector('[data-ai-assist-dialog]')) && Boolean(btn('Fix Grammar & Spelling')), text().slice(0, 300));
await click(btn('Fix Grammar & Spelling'), 'Fix Grammar');
await settle(4);
check('the surface comes from the page (opportunities)', runs().at(-1)?.body.surface === 'opportunities' && runs().at(-1)?.body.text === 'we is open saturday', JSON.stringify(runs().at(-1)?.body));
await click(btn('Replace Text'), 'Replace Text');
await settle(4);
check('the fixed text lands in the box through React state', plain === nextText && ta.value === nextText, `${plain} | ${ta.value}`);
await unmount();

/* ---- 5. AI not set up ------------------------------------------------------------------------------------------ */
status = { configured: false, enabled: true, plan: { included: true }, available: false };
await getAiStatus('acc1', { force: true });
await mount(h(() => { const [v, setV] = React.useState('Hi'); return h(AiAssistMenu, { value: v, onChange: setV, label: 'AI' }); }));
const b = btn('AI');
check('not set up: the button stays visible and says why', Boolean(b) && /not set up/.test(b.getAttribute('title') || ''), b?.getAttribute('title'));
const before = runs().length;
await click(b, 'AI');
check('the panel explains instead of offering actions; no request is made', /not set up/.test(text(panel())) && !btn('Shorten', panel()) && runs().length === before, text(panel()).slice(0, 200));
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
