/**
 * Integration test: the AI spell check in a message box (src/components/ai/AiSpellcheck.jsx), mounted in jsdom in the
 * text snippet editor against the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL) with a fake Claude (the
 * official SDK over a fake fetch; no network). What a person sees:
 *   typing underlines the mistakes (never the merge field); the browser's own spell check is off meanwhile
 *   a click on an underlined word shows its suggestions; picking one fixes the word
 *   only the line that changed goes to the model again
 *   Add to dictionary hides the word and saves it for the sub-account; Fix all fixes every word with a suggestion
 *   in Spanish the texts are Spanish
 *   switching it off brings the browser's spell check back (saved on the profile)
 *   AI off for the sub-account or an empty wallet: the browser's spell check, silently
 * Run: node tests/integration/ai-spellcheck.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

process.env.VITE_AI_ASSIST = 'on';
process.env.ANTHROPIC_API_KEY = 'test-key-not-real';

/* ---- a fake Messages API: `answer(body)` gives the structured JSON ---------------------------------------------- */
let answer = () => ({ issues: [] });
const modelCalls = [];
let walletEmpty = false;
// The SDK refuses to start where `window` + `navigator` exist (jsdom puts them on globalThis here; the real API runs
// in Node): the fake wallet's authorize hides `navigator` just before the server builds the client, the model call
// puts it back.
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const hideWindow = () => Object.defineProperty(globalThis, 'navigator', { get: () => undefined, configurable: true });
const showWindow = () => Object.defineProperty(globalThis, 'navigator', realNavigator);
const aiFetch = async (url, init) => {
  showWindow();
  const body = JSON.parse(init.body);
  modelCalls.push(body);
  const text = JSON.stringify(answer(body));
  const ev = [
    ['message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return new Response(ev.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
};
const meter = {
  authorize: async () => {
    if (walletEmpty) { const e = new Error('The wallet balance is too low for AI. Top up in Settings → Billing.'); e.name = 'BillingError'; e.code = 'resource-exhausted'; throw e; }
    hideWindow();
  },
  record: async () => { showWindow(); },
  void: async () => { showWindow(); },
};

const step = (m) => { if (process.env.SPELL_DEBUG) process.stdout.write(`[step] ${m}
`); };
step('start');
const t = await startVpsPage({ path: '/account/acc1/conversations', config: { aiFetch, aiMaxRetries: 0, aiDeps: { checkModule: async () => null, checkCanSend: async () => ({}) }, aiAssistMeter: meter }, quietErrors: [/wallet|402/i] });
const check = (n, ok, d = '') => { step(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : ` :: ${String(d).slice(0, 300)}`}`); t.check(n, ok, d); };
const { h, text, click, btn, typeInto, waitFor, mount, unmount, db, settle, finish, act, w, openMenu, ACCOUNT } = t;
const { default: CreateTextSnippetModal } = await t.server.ssrLoadModule('/src/components/snippets/CreateTextSnippetModal.jsx');
const { MemoryRouter } = await t.server.ssrLoadModule('react-router-dom');
const { setLanguage, currentLanguage } = await t.server.ssrLoadModule('/src/i18n/index.js');
const { getAiStatus } = await t.server.ssrLoadModule('/src/lib/aiAssistApi.js');

const issue = (text, suggestions, kind = 'spelling', chunk = 1) => ({ chunk, text, occurrence: 1, kind, suggestions, note: '' });
const paragraphs = (body) => [...body.messages[0].content[0].text.matchAll(/<<<PARAGRAPH \d+\n([\s\S]*?)\nPARAGRAPH \d+>>>/g)].map((m) => m[1]);
const box = () => document.getElementById('text-snippet-body');
const marks = () => [...document.querySelectorAll('[data-spell-id]')].map((m) => m.textContent);
const control = () => document.querySelector('[data-spell-control]');
const popover = () => document.querySelector('[data-spell-popover]');
const clickAt = async (pos) => {
  await act(async () => { box().focus(); box().setSelectionRange(pos, pos); box().dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
  await settle(4);
};
const typeLike = async (value) => { await typeInto(box(), value); };
const page = () => h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/conversations`] },
  h(CreateTextSnippetModal, { open: true, onClose: () => {}, onSave: async () => {}, accountId: ACCOUNT, folders: [] }));

step('typing underlines');
// ---- typing underlines the mistakes ----
answer = (body) => ({ issues: paragraphs(body).flatMap((p, i) => [
  ...(p.includes('recieved') ? [issue('recieved', ['received'], 'spelling', i + 1)] : []),
  ...(p.includes('{{contact.first_name}}') ? [issue('{{contact.first_name}}', ['Name'], 'spelling', i + 1)] : []),
  ...(p.includes('Secnd') ? [issue('Secnd', ['Second'], 'spelling', i + 1)] : []),
  ...(p.includes('Zumbalo') ? [issue('Zumbalo', ['Zumba'], 'spelling', i + 1)] : []),
  ...(p.includes('they was') ? [issue('they was', ['they were'], 'grammar', i + 1)] : []),
]) });
await mount(page());
await getAiStatus(ACCOUNT, { force: true }).catch(() => null);
await waitFor(() => Boolean(box()) && Boolean(control()));
check('the spell check button is shown when AI assist is on', Boolean(control()), text().slice(0, 300));
await typeLike('Hi {{contact.first_name}}, we recieved your order.');
await waitFor(() => marks().length > 0, { tries: 120 });
check('typing: the misspelled word is underlined', marks().includes('recieved'), JSON.stringify(marks()));
check('typing: the merge field is never underlined', !marks().some((m) => m.includes('{{')), JSON.stringify(marks()));
check("typing: the browser's spell check is off while ours runs", box().getAttribute('spellcheck') === 'false');
check('typing: one model call with only the typed text', modelCalls.length === 1 && paragraphs(modelCalls[0]).join('|') === 'Hi {{contact.first_name}}, we recieved your order.', JSON.stringify(modelCalls.map(paragraphs)));
check('typing: the control counts the mistake', /1 possible mistake/.test(control()?.getAttribute('aria-label') || ''), control()?.getAttribute('aria-label'));

step('click an underlined');
// ---- click an underlined word: suggestions ----
await clickAt(box().value.indexOf('recieved') + 3);
await waitFor(() => Boolean(popover()));
check('click: the suggestions show', Boolean(popover()) && Boolean(btn('received', popover())), text(popover() || undefined));
check('click: Ignore and Add to dictionary are offered', Boolean(btn('Ignore', popover())) && Boolean(btn('Add to dictionary', popover())));
await click(btn('received', popover()));
check('accept: the word is replaced', box().value === 'Hi {{contact.first_name}}, we received your order.', box().value);
await waitFor(() => !marks().length, { tries: 120 });
// the corrected line is new text: it is checked once more (and cached) before the next step
await waitFor(() => modelCalls.some((c) => paragraphs(c).includes('Hi {{contact.first_name}}, we received your order.')), { tries: 120 });

step('only the changed');
// ---- only the changed line goes to the model ----
const callsBefore = modelCalls.length;
await typeLike('Hi {{contact.first_name}}, we received your order.\nSecnd line here.');
await waitFor(() => marks().includes('Secnd'), { tries: 120 });
const sentLines = modelCalls.slice(callsBefore).flatMap(paragraphs);
check('cache: only the new line was sent', sentLines.join('|') === 'Secnd line here.', JSON.stringify(sentLines));

step('Add to dictionary');
// ---- Add to dictionary ----
await typeLike('Zumbalo classes start soon.');
await waitFor(() => marks().includes('Zumbalo'), { tries: 120 });
await clickAt(2);
await waitFor(() => Boolean(popover()));
await click(btn('Add to dictionary', popover()));
await waitFor(() => !marks().includes('Zumbalo'), { tries: 60 });
check('dictionary: the word is no longer underlined', !marks().includes('Zumbalo'), JSON.stringify(marks()));
const dict = await db.pool.query('SELECT doc FROM app_ai_spell_dictionary WHERE id = $1', [ACCOUNT]);
check('dictionary: saved for the sub-account', JSON.stringify(dict.rows[0]?.doc?.words || []) === '["Zumbalo"]', JSON.stringify(dict.rows));

step('Fix all');
// ---- Fix all ----
await typeLike('We recieved it but they was late.');
await waitFor(() => marks().length === 2, { tries: 120 });
check('grammar: a grammar issue is underlined too', marks().includes('they was'), JSON.stringify(marks()));
await openMenu(control());
const fixAll = [...document.querySelectorAll('[role="menuitem"]')].find((m) => /^Fix all \(2\)$/.test(m.textContent.trim()));
check('Fix all: offered with the count', Boolean(fixAll), text().slice(-300));
await click(fixAll);
check('Fix all: every word with a suggestion is fixed', box().value === 'We received it but they were late.', box().value);

step('Spanish');
// ---- Spanish ----
// (a screen shows a new language's texts once mounted in it, as after the language picker's reload)
await unmount();
await act(async () => { await setLanguage('es'); });
await mount(page());
await waitFor(() => Boolean(box()) && Boolean(control()));
await typeLike('Hola, recieved.');
await waitFor(() => marks().includes('recieved'), { tries: 120 });
await clickAt(8);
await waitFor(() => Boolean(popover()));
check('Spanish: the suggestion box is in Spanish', Boolean(btn('Ignorar', popover())) && Boolean(btn('Agregar al diccionario', popover())), `${currentLanguage()}: ${text(popover() || undefined)}`);
check('Spanish: the control too', /posible error/.test(control()?.getAttribute('aria-label') || ''), control()?.getAttribute('aria-label'));
await act(async () => { document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await unmount();
await act(async () => { await setLanguage('en'); });
await mount(page());
await waitFor(() => Boolean(box()) && Boolean(control()));
await typeLike('We recieved it.');
await waitFor(() => marks().includes('recieved'), { tries: 120 });

step('switching it off');
// ---- switching it off: the browser's spell check is back ----
await openMenu(control());
const toggle = [...document.querySelectorAll('[role="menuitemcheckbox"]')].find((m) => /AI spell and grammar check/.test(m.textContent));
check('setting: the on/off switch is in the menu, on', toggle?.getAttribute('aria-checked') === 'true', text().slice(-300));
await click(toggle);
await settle(6);
check("off: no underlines and the browser's spell check is back", !marks().length && box().getAttribute('spellcheck') !== 'false', JSON.stringify(marks()));
const prof = t.requests.filter((r) => r.method === 'PATCH' && /\/v1\/me\/profile$/.test(r.path));
check('off: saved on the profile', prof.length > 0, JSON.stringify(t.requests.slice(-4)));
await unmount();

step('empty wallet');
// ---- empty wallet: silently the browser's ----
walletEmpty = true;
await mount(page());
await waitFor(() => Boolean(box()) && Boolean(control()));
// the toggle above was saved for this visit's component only; this mount starts from the profile (on)
const errorsBefore = document.querySelectorAll('[role="alert"]').length;
await typeLike('A brand new tekst for this case.');
await waitFor(() => box().getAttribute('spellcheck') !== 'false', { tries: 120 });
check("empty wallet: the browser's spell check, no underlines", box().getAttribute('spellcheck') !== 'false' && !marks().length);
check('empty wallet: no error shown', document.querySelectorAll('[role="alert"]').length === errorsBefore && !/balance|top up/i.test(text()), text().slice(0, 300));
walletEmpty = false;
await unmount();

step('AI off');
// ---- AI off for the sub-account: the browser's, no button ----
await db.pool.query("INSERT INTO app_ai_assist_settings (parent_id, id, sub_account_id, doc) VALUES ('', $1, $1, $2) ON CONFLICT (parent_id, id) DO UPDATE SET doc = EXCLUDED.doc", [ACCOUNT, { enabled: false }]);
await getAiStatus(ACCOUNT, { force: true }).catch(() => null);
const callsOff = modelCalls.length;
await mount(page());
await waitFor(() => Boolean(box()));
await typeLike('Another tekst while AI is off.');
await settle(60);
check("AI off: no button, the browser's spell check, nothing sent", !control() && box().getAttribute('spellcheck') !== 'false' && modelCalls.length === callsOff, `${Boolean(control())} ${box().getAttribute('spellcheck')} ${modelCalls.length - callsOff}`);

await finish();
