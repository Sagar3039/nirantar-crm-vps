/**
 * Integration test: AI assist in the composers (docs/vps/AI_ASSIST.md), mounted for real in jsdom with a fake VPS API.
 *   1. Bulk SMS dialog: the AI button opens the actions; Shorten streams into a preview; Replace Text puts it in the
 *      message box; nothing is sent (no startBulkMessage); the request names the action, surface and channel.
 *   2. A refusal shows the message and keeps the text; Insert Below keeps the original.
 *   3. Conversations: Suggest Replies fills the composer only when a reply is picked; Analyse shows the result.
 *   4. Ctrl+J on any text box (AiAssistProvider) fixes the text in place.
 *   3b. One interaction model: the result is a floating card on the AI layer; Esc closes it and focus returns to the
 *      button; Use closes; only one AI card at a time (toolbar vs the AI assist menu); switching contact / channel
 *      closes and aborts; on an internal note Suggest / Draft are disabled with the reason.
 *   3c. AI unavailable: the toolbar is one quiet line with the full reason.
 *   5. AI not set up on the server: the button stays, greyed, and says why.
 * Layout in a real browser (on top, inside the window, nothing moves): ai-assist-layout.integration.mjs.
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

/* ---- 3b. one interaction model: Esc, Use closes, one card at a time, contact / channel switch, note channel ---------- */
let setConvContact = null; let setConvChannel = null;
const Conv2 = () => {
  const [message, setMessage] = React.useState('Hi there');
  const [cid, setCid] = React.useState('c9');
  const [ch, setCh] = React.useState('SMS');
  setConvContact = setCid; setConvChannel = setCh; composed = message;
  return h('div', null,
    h(AiConversationTools, { accountId: 'acc1', contact: { id: cid, first_name: 'Asha' }, channel: ch, message, setMessage, messages: [] }),
    h('textarea', { 'aria-label': 'Message', value: message, onChange: (e) => setMessage(e.target.value) }),
    h(AiAssistMenu, { accountId: 'acc1', value: message, onChange: setMessage, surface: 'conversations', channel: ch, side: 'top', resetKey: `${cid}|${ch}` }));
};
const card = () => document.querySelector('[data-ai-card]');
const resultCard = () => document.querySelector('[data-testid="ai-conversation-result"]');
const esc = async () => { await act(async () => { (document.activeElement || document.body).dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); }); await settle(4); };
await mount(h(Conv2), '/account/acc1/conversations');
const suggestBtn = () => btn('Suggest Replies');
await click(suggestBtn(), 'Suggest Replies');
await settle(4);
check('3b the result opens in the floating AI card, portalled out of the composer, on the AI layer', Boolean(resultCard()) && !document.getElementById('root').contains(resultCard()) && /z-\[58\]/.test(resultCard().className) && resultCard().getAttribute('role') === 'dialog', resultCard()?.outerHTML.slice(0, 300));
check('3b the card has a title and a close button', /Suggested Replies/.test(text(resultCard())) && Boolean(btn('Close AI result', resultCard())));
check('3b the toolbar button says its card is open', suggestBtn().getAttribute('aria-expanded') === 'true');
await esc();
check('3b Esc closes the card', !resultCard(), text(document.body).slice(0, 200));
check('3b ...and puts focus back on the button that opened it', document.activeElement === suggestBtn(), document.activeElement?.outerHTML.slice(0, 120));
await click(btn('Draft Reply'), 'Draft Reply');
await settle(6);
check('3b Draft Reply streams into the card (aria-live)', text(document.querySelector('[data-testid="ai-draft"]')) === nextText && document.querySelector('[data-testid="ai-draft"]').getAttribute('aria-live') === 'polite', text(resultCard()));
await click(btn('Use Draft', resultCard()), 'Use Draft');
check('3b Use Draft fills the composer and closes the card', composed === nextText && !resultCard(), `${composed} | ${Boolean(resultCard())}`);
await click(btn('Analyse'), 'Analyse');
await settle(4);
check('3b Analyse opens its card', /Conversation Analysis/.test(text(resultCard())));
await click(btn('AI assist'), 'the AI assist button');
await settle(4);
check('3b one AI card at a time: opening the AI assist menu closes the Analyse card', !resultCard() && document.querySelectorAll('[data-ai-card]').length === 1 && Boolean(btn('Shorten', card())), `${document.querySelectorAll('[data-ai-card]').length} | ${text(card()).slice(0, 120)}`);
await click(suggestBtn(), 'Suggest Replies');
await settle(4);
check('3b ...and the other way round', Boolean(resultCard()) && document.querySelectorAll('[data-ai-card]').length === 1 && !btn('Shorten'), String(document.querySelectorAll('[data-ai-card]').length));
let aborted = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init = {}) => new Promise((resolve, reject) => {
  requests.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
  init.signal?.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); });
});
await click(btn('Analyse'), 'Analyse (slow)');
check('3b while it works the card shows the shared loading state', /Reading the conversation/.test(text(resultCard())) && Boolean(resultCard().querySelector('[role="status"]')) && Boolean(resultCard().querySelector('[aria-busy="true"]')), text(resultCard()));
await act(async () => { setConvContact('c10'); });
await settle(4);
check('3b switching contact closes the card and aborts its request', !resultCard() && aborted === true, `${Boolean(resultCard())} ${aborted}`);
aborted = false;
await click(btn('Analyse'), 'Analyse (slow)');
await act(async () => { setConvChannel('WhatsApp'); });
await settle(4);
check('3b switching channel closes the card and aborts its request', !resultCard() && aborted === true, `${Boolean(resultCard())} ${aborted}`);
globalThis.fetch = realFetch;
await click(btn('AI assist'), 'the AI assist button');
check('3b the AI assist card is open', Boolean(card()));
await act(async () => { setConvChannel('SMS'); });
await settle(4);
check('3b switching channel closes the AI assist card too', !card());
await act(async () => { setConvChannel('Note'); });
await settle(4);
const before3b = runs().length;
await click(suggestBtn(), 'Suggest Replies on a note');
check('3b on an internal note Suggest / Draft are disabled (still focusable, with the reason) and do nothing', suggestBtn().getAttribute('aria-disabled') === 'true' && btn('Draft Reply').getAttribute('aria-disabled') === 'true' && !suggestBtn().disabled && !resultCard() && runs().length === before3b, suggestBtn().outerHTML.slice(0, 200));
check('3b ...Analyse still works on a note', btn('Analyse').getAttribute('aria-disabled') === null);
await act(async () => { suggestBtn().focus(); });
await settle(10);
check('3b ...and the reason shows as a tooltip on focus', /Internal notes are only for your team/.test(text(document.body)), text(document.body).slice(-300));
await unmount();

/* ---- 3c. AI not available: one quiet line with the whole reason ---------------------------------------------------- */
const longPlan = 'AI Assist is not part of the Starter plan. Upgrade to Growth or Pro in Settings, Billing to turn on reply suggestions, drafts and analysis for this sub-account.';
status = { configured: true, enabled: true, plan: { included: false, message: longPlan }, available: false };
await getAiStatus('acc1', { force: true });
await mount(h(Conv), '/account/acc1/conversations');
const tb = document.querySelector('[data-testid="ai-conversation-tools"]');
check('3c unavailable: the toolbar is one quiet line with the full plan message, no dead buttons', tb?.dataset.aiState === 'unavailable' && text(tb).includes(longPlan) && !tb.querySelector('button'), tb?.outerHTML.slice(0, 400));
await unmount();
status = { configured: true, enabled: true, plan: { included: true }, available: true, model: 'claude-opus-5-5', can_manage: false, settings: { enabled: true } };
await getAiStatus('acc1', { force: true });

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
await act(async () => { ta.focus(); ta.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true, cancelable: true })); });
await settle(6);
const cj = document.querySelector('[data-ai-assist-dialog]');
check('Ctrl+J uses the same AI card (layer, title, close)', Boolean(cj) && cj.hasAttribute('data-ai-card') && /z-\[58\]/.test(cj.className) && Boolean(btn('Close AI', cj)), cj?.outerHTML.slice(0, 200));
await act(async () => { document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
await settle(4);
check('Esc closes Ctrl+J and the cursor goes back to the text box', !document.querySelector('[data-ai-assist-dialog]') && document.activeElement === ta, document.activeElement?.outerHTML.slice(0, 100));
await unmount();

/* ---- 5. AI not set up ------------------------------------------------------------------------------------------ */
status = { configured: false, enabled: true, plan: { included: true }, available: false };
await getAiStatus('acc1', { force: true });
await mount(h(() => { const [v, setV] = React.useState('Hi'); return h(AiAssistMenu, { value: v, onChange: setV, label: 'AI' }); }));
const b = btn('AI');
check('not set up: the button stays visible and says why', Boolean(b) && /isn't available right now/.test(b.getAttribute('title') || ''), b?.getAttribute('title'));
const before = runs().length;
await click(b, 'AI');
check('the panel explains instead of offering actions; no request is made', /isn't available right now/.test(text(panel())) && !btn('Shorten', panel()) && runs().length === before, text(panel()).slice(0, 200));
await unmount();

check('no React errors or unhandled rejections', errors.length === 0, errors.join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 600)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
