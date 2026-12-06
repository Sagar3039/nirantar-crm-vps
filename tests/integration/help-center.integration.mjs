/**
 * Integration test: the help center and support assistant (Phase 5, docs/vps/HELP_CENTER.md) mounted for real in jsdom
 * against a fake `support` callable and a fake fetch.
 *   public help center (/help-desk): home with topics, popular articles and the assistant (citations link articles);
 *     search results are noindex; a category page; an article page is indexable with a canonical and Article JSON-LD,
 *     "Was this helpful?" is sent; a missing article is noindex
 *   widget (Customer Support page): article suggestions while the subject is typed, the article opens with the form's
 *     session, "This Answers My Question" records the deflection, the case carries kbSession; "Ask the Assistant" and
 *     "Talk to a Person" (a case with the transcript); Free plan gets no person
 *   editor (Platform > Support Desk > Knowledge Base): list, New Article, the rich-text editor, Save Draft, Publish;
 *     Reports shows the Help Center numbers
 * Run: node tests/integration/help-center.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/help-desk', pretendToBeVisual: true });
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
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
    ...(await import('./vps-test-aliases.mjs')).vpsAliases(),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^react-quill-new$/, replacement: here('./react-quill-mock.jsx') },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
const { toasts } = await server.ssrLoadModule(SONNER);
const { default: HelpCenter } = await server.ssrLoadModule('/src/pages/public/helpdesk/HelpCenter.jsx');
const { default: SupportPage } = await server.ssrLoadModule('/src/pages/SupportPage.jsx');
const { default: SupportDesk } = await server.ssrLoadModule('/src/pages/platform/SupportDesk.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route, useLocation } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : String(detail).slice(0, 500)]);
const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await wait(15); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const click = async (el, what = '') => {
  if (!el) { results.push(['FAIL', `missing control to click ${what}`, (new Error().stack || '').split('\n')[2] || '']); return; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); });
  await settle();
};
const btn = (label, rootEl = document.body) => [...(rootEl || document.body).querySelectorAll('button, [role="tab"]')].find((b) => text(b) === label || b.getAttribute('aria-label') === label || (label instanceof RegExp && (label.test(text(b)) || label.test(b.getAttribute('aria-label') || ''))));
const link = (label, rootEl = document.body) => [...(rootEl || document.body).querySelectorAll('a')].find((a) => text(a) === label);
const setValue = async (el, value) => {
  if (!el) { results.push(['FAIL', `missing field for "${value}"`, (new Error().stack || '').split('\n')[2] || '']); return; }
  const proto = el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await settle(3);
};
const submit = async (form) => {
  if (!form) { results.push(['FAIL', 'missing form to submit', (new Error().stack || '').split('\n')[2] || '']); return; }
  await act(async () => { form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); });
  await settle();
};
const dialog = () => [...document.querySelectorAll('[role="dialog"]')].at(-1);
const field = (label, rootEl = document.body) => { const l = [...(rootEl || document.body).querySelectorAll('label')].find((x) => text(x).replace('*', '') === label); return l ? document.getElementById(l.htmlFor) : null; };
const toasted = (re) => toasts.list.some((t) => re.test(t.message));
const meta = (name) => document.head.querySelector(`meta[name="${name}"]`)?.getAttribute('content');
const canonical = () => document.head.querySelector('link[rel="canonical"]')?.getAttribute('href');

// ---------------------------------------------------------------- fakes ----
const calls = [];
const last = (action) => calls.filter((c) => c.action === action).at(-1);
let handlers = {};
mock.callables.support = (payload) => { calls.push(payload); const f = handlers[payload.action]; if (!f) throw Object.assign(new Error(`no fake for ${payload.action}`), { code: 'functions/unknown' }); return f(payload); };
const fetches = [];
let fetchAnswer = () => ({ status: 200, body: {} });
const fakeFetch = async (url, init = {}) => {
  fetches.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
  const a = fetchAnswer(String(url), init);
  return { ok: a.status < 400, status: a.status, json: async () => a.body };
};
globalThis.fetch = fakeFetch; w.fetch = fakeFetch;
const ago = (min) => new Date(Date.now() - min * 60e3).toISOString();

const ART = (id, title, d = {}) => ({ id, slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), title, summary: `About ${title.toLowerCase()}.`, ...d });
const IMPORT = ART('a1', 'Import contacts from a CSV file');
const TAGS = ART('a2', 'Tag contacts');
const CATS = [{ id: 'k1', slug: 'contacts', name: 'Contacts', description: 'People and companies.', count: 2 }, { id: 'k2', slug: 'calendars', name: 'Calendars', description: '', count: 1 }];
const FULL = { ...IMPORT, html: '<h2>Steps</h2><p>Open <strong>Contacts</strong>, then Import.</p><script>alert(1)</script>', category: { slug: 'contacts', name: 'Contacts' }, published_at: ago(60 * 24), related: [TAGS], internal: false, plans: [] };
const REPLY = { text: 'Open Contacts and choose Import [1]. Tags are set on the next step [2].', articles: [IMPORT, TAGS], ai: true, confident: true, handoff_suggested: false };

let root;
let where = null;
const Where = () => { where = useLocation(); return null; };
const mount = async (entry, pages) => {
  calls.length = 0; toasts.list.length = 0; fetches.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(React.Fragment, null,
      h(MemoryRouter, { initialEntries: [entry] }, h(Where), h(Routes, null, ...pages.map(([p, el]) => h(Route, { key: p, path: p, element: h(el) })))),
      h(ConfirmHost)));
  });
  await settle(12);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const view = (v) => function HelpCenterView() { return h(HelpCenter, { view: v }); };
const PUBLIC = [['/help-desk', view('home')], ['/help-desk/search', view('search')], ['/help-desk/categories/:slug', view('category')], ['/help-desk/articles/:slug', view('article')]];
const askForm = () => document.querySelector('form[aria-label="Ask the assistant"]');
const ask = async (q) => { await setValue(document.getElementById('assistant-question'), q); await submit(askForm()); };

// ---------------------------------------------------------------- public: home and the assistant ----
fetchAnswer = (url) => {
  if (url.endsWith('/home')) return { status: 200, body: { categories: CATS, popular: [IMPORT, TAGS] } };
  if (url.includes('/search?')) return { status: 200, body: { results: url.includes('nothing') ? [] : [IMPORT] } };
  if (url.includes('/categories/contacts')) return { status: 200, body: { category: CATS[0], sections: [{ id: 's1', name: 'Importing', description: '', articles: [IMPORT] }], articles: [TAGS] } };
  if (url.includes('/articles/missing')) return { status: 404, body: { error: { code: 'not-found', message: 'Not found.' } } };
  if (url.endsWith('/vote')) return { status: 200, body: { ok: true } };
  if (url.endsWith('/assistant')) return { status: 200, body: { session_id: 'b1', reply: REPLY, can_handoff: false } };
  if (url.endsWith('/assistant/feedback')) return { status: 200, body: { ok: true } };
  if (url.includes('/articles/')) return { status: 200, body: { article: FULL } };
  return { status: 404, body: {} };
};
await mount('/help-desk', PUBLIC);
check('home: Inasuitcase help center header', text().includes('Inasuitcase Help Center') && link('Contact Support')?.getAttribute('href') === '/help-desk/contact', text().slice(0, 200));
check('home: "How can we help?" with topics and counts', text().includes('How can we help?') && text().includes('Browse by topic') && text().includes('Contacts') && text().includes('2 articles') && text().includes('1 article'), text().slice(0, 600));
check('home: popular articles link the article pages', [...document.querySelectorAll('ul[aria-label="Popular articles"] a')].map((a) => a.getAttribute('href')).join() === '/help-desk/articles/import-contacts-from-a-csv-file,/help-desk/articles/tag-contacts');
check('home: indexable with a canonical', meta('robots') === 'index, follow' && Boolean(canonical()), `${meta('robots')} ${canonical()}`);
check('home: "Ask the Assistant"', text().includes('Ask the Assistant') && Boolean(askForm()));
await ask('How do I import contacts?');
const asked = fetches.find((f) => f.url.endsWith('/v1/public/help/assistant'));
check('assistant: the question goes to the public assistant', asked?.method === 'POST' && asked.body.question === 'How do I import contacts?' && !('sessionId' in asked.body), JSON.stringify(fetches));
const conv = document.querySelector('[aria-label="Conversation with the assistant"]');
check('assistant: the answer with citation links', text(conv).includes('Open Contacts and choose Import') && [...(conv?.querySelectorAll('sup a') || [])].map((a) => `${text(a)}=${a.getAttribute('href')}`).join() === '[1]=/help-desk/articles/import-contacts-from-a-csv-file,[2]=/help-desk/articles/tag-contacts', conv ? conv.innerHTML.slice(0, 400) : 'none');
check('assistant: visitors get no "Talk to a Person"', !btn(/Talk to a Person/) && text().includes('Did this answer your question?'));
await click(btn('No', document.querySelector('[data-testid="assistant"]')), 'No');
const fb = fetches.find((f) => f.url.endsWith('/assistant/feedback'));
check('assistant: "No" is recorded and points to sign-in or the contact form', fb?.body?.sessionId === 'b1' && fb.body.helpful === false && text().includes('sign in and open Customer Support') && text().includes('use the contact form'), JSON.stringify(fb));
await ask('And tags?');
check('assistant: a follow-up keeps the conversation', fetches.filter((f) => f.url.endsWith('/assistant')).at(-1)?.body?.sessionId === 'b1');
await unmount();

// ---------------------------------------------------------------- public: search, category, article ----
await mount('/help-desk/search?q=import', PUBLIC);
check('search: results for the words, noindex', text().includes('Results for “import”') && document.querySelectorAll('ul[aria-label="Search results"] li').length === 1 && meta('robots') === 'noindex, follow' && fetches[0]?.url.endsWith('/search?q=import'), `${meta('robots')} ${fetches[0]?.url}`);
await unmount();
await mount('/help-desk/search?q=nothing%20here', PUBLIC);
check('search: no results says so and offers the assistant', text().includes('No articles match your search.') && Boolean(document.querySelector('[data-testid="assistant"]')));
await unmount();
await mount('/help-desk/categories/contacts', PUBLIC);
check('category: breadcrumb, sections and articles', text().includes('Help Center') && document.querySelector('h1')?.textContent === 'Contacts' && Boolean(document.querySelector('ul[aria-label="Importing"]')) && Boolean(document.querySelector('ul[aria-label="Contacts articles"]')), text().slice(0, 400));
check('category: indexable', meta('robots') === 'index, follow' && canonical() === 'http://localhost/help-desk/categories/contacts', `${meta('robots')} ${canonical()}`);
await unmount();
await mount('/help-desk/articles/import-contacts-from-a-csv-file', PUBLIC);
const body = document.querySelector('[data-testid="article-content"]');
check('article: title, updated date and the cleaned text', document.querySelector('h1')?.textContent === 'Import contacts from a CSV file' && /Updated /.test(text()) && body?.querySelector('h2')?.textContent === 'Steps' && !body.querySelector('script'), body ? body.innerHTML : 'none');
check('article: indexable, canonical and Article JSON-LD', meta('robots') === 'index, follow' && canonical() === 'http://localhost/help-desk/articles/import-contacts-from-a-csv-file' && JSON.parse(document.getElementById('help-center-jsonld')?.textContent || '{}')['@type'] === 'Article' && document.title.includes('Inasuitcase Help Center'), `${document.title} ${canonical()}`);
check('article: related articles and "Still need help?"', Boolean(document.querySelector('ul[aria-label="Related articles"] a[href="/help-desk/articles/tag-contacts"]')) && text().includes('Still need help?'));
await click(btn('Yes', document.querySelector('[role="group"][aria-label="Was this helpful?"]')), 'Yes');
const voted = fetches.find((f) => f.url.endsWith('/vote'));
check('article: "Was this helpful?" Yes is sent and thanked', Boolean(voted?.url.endsWith('/articles/import-contacts-from-a-csv-file/vote')) && voted.body.helpful === true && text().includes('Thanks for letting us know.'), JSON.stringify(voted));
await unmount();
await mount('/help-desk/articles/missing', PUBLIC);
check('article: a missing one says so and is noindex', text().includes('This article is not available') && meta('robots') === 'noindex, follow' && !canonical(), meta('robots'));
await unmount();

// ---------------------------------------------------------------- widget: suggestions and deflection ----
const GOLD = { tier: 'gold', plan: 'gold', status: 'active', chat_hours: 'Mon-Fri 09:00-18:00 (Asia/Kolkata)', capabilities: { open_case: true, sla: true, chat: true } };
const FREE = { tier: 'free', plan: 'free', status: 'active', capabilities: { open_case: false, sla: false, chat: false } };
const widget = (ent) => ({
  config: () => ({ agency: null, nirantar: { email: 'care@x.test' }, unread: 0 }),
  entitlement: () => ({ entitlement: ent }),
  list: () => ({ items: [], nextCursor: null, unread: 0 }),
  kb_suggest: ({ q }) => ({ results: /import/i.test(q) ? [IMPORT, TAGS] : [] }),
  kb_article: () => ({ article: FULL }),
  kb_deflect: () => ({ ok: true }),
  kb_vote: () => ({ ok: true }),
  bot_ask: ({ sessionId }) => ({ session_id: sessionId || 'bs1', reply: REPLY, can_handoff: ent.tier !== 'free' }),
  bot_feedback: () => ({ ok: true }),
  bot_handoff: () => ({ request: { id: 'r77' }, case: { number: 1077 } }),
  create: ({ subject }) => ({ request: { id: 'r9', ref: 'R9', subject, status: 'open' }, case: { number: 1042, severity: 'P3', status: 'new' } }),
  get: () => ({ request: { id: 'r9', ref: 'R9', topic: 'question', subject: 'Import fails', status: 'open', unread: false, message_count: 1, created_at: ago(1), updated_at: ago(1) }, messages: { items: [], nextCursor: null } }),
});
const ACCOUNT = [['/account/:accountId/support', SupportPage]];
handlers = widget(GOLD);
await mount('/account/acc1/support', ACCOUNT);
const form = () => document.querySelector('form[aria-label="Send us a message"]');
await setValue(field('Subject'), 'Import of contacts fails');
await wait(600); await settle();
const sugg = document.querySelector('[data-testid="article-suggestions"]');
check('suggestions: shown while the subject is typed', text(sugg).includes('These articles might answer your question') && text(sugg).includes('Import contacts from a CSV file'), text(sugg) || text().slice(0, 300));
const session = last('kb_suggest')?.session;
check('suggestions: asked with the words, the form session and the account', last('kb_suggest')?.q === 'Import of contacts fails' && /^[A-Za-z0-9_-]{8,}$/.test(session || '') && last('kb_suggest')?.accountId === 'acc1', JSON.stringify(last('kb_suggest')));
await click(btn('Import contacts from a CSV file', sugg || document.body), 'suggested article');
check('suggestions: the article opens in a dialog with the session (a deflection is counted)', text(dialog()).includes('Steps') && last('kb_article')?.articleId === 'a1' && last('kb_article')?.session === session, JSON.stringify(last('kb_article')));
check('suggestions: related articles and the help center link', text(dialog()).includes('Related articles') && Boolean(link('Open in the Help Center', dialog())));
await click(btn('This Answers My Question', dialog()), 'This Answers My Question');
check('deflection: "This Answers My Question" is recorded and thanked', last('kb_deflect')?.session === session && last('kb_deflect')?.solved === true && toasted(/Glad that helped/) && !dialog(), JSON.stringify(last('kb_deflect')));
await setValue(field('Message'), 'Still stuck.');
await submit(form());
check('deflection: the case carries the form session', Boolean(session) && last('create')?.kbSession === session, JSON.stringify(last('create')));
await unmount();

// ---------------------------------------------------------------- widget: the assistant and a person ----
handlers = widget(GOLD);
await mount('/account/acc1/support', ACCOUNT);
check('assistant: on the Customer Support page', text().includes('Ask the Assistant') && Boolean(document.querySelector('[data-testid="assistant"]')));
await ask('How do I import contacts?');
check('assistant: asked for this account', last('bot_ask')?.question === 'How do I import contacts?' && last('bot_ask')?.accountId === 'acc1', JSON.stringify(last('bot_ask')));
await click(btn('[1]'), '[1]');
check('assistant: a citation opens the article in the app', last('kb_article')?.articleId === 'a1' && text(dialog()).includes('Steps'), JSON.stringify(last('kb_article')));
await click(btn('Close', dialog() || document.body), 'Close');
await click(btn(/Talk to a Person/), 'Talk to a Person');
const region = document.querySelector('[role="region"][aria-label="Talk to a person"]');
check('handoff: "Talk to a Person" asks for an optional note', Boolean(region) && text(region).includes("you don't have to repeat yourself"));
await setValue(document.getElementById('assistant-handoff-note'), 'Urgent, launch today.');
await click(btn('Send to Support'), 'Send to Support');
check('handoff: a case with the conversation', last('bot_handoff')?.sessionId === 'bs1' && last('bot_handoff')?.message === 'Urgent, launch today.' && last('bot_handoff')?.accountId === 'acc1' && text().includes('Case #1077 is open with our support team.') && toasted(/Case #1077 is open/), JSON.stringify(last('bot_handoff')));
await unmount();

handlers = widget(FREE);
await mount('/account/acc1/support', ACCOUNT);
await ask('How do I import contacts?');
check('free plan: the assistant answers, no person', text().includes('Open Contacts and choose Import') && !btn(/Talk to a Person/));
await click(btn('No', document.querySelector('[data-testid="assistant"]')), 'No');
check('free plan: "No" explains that a person comes with Gold and Platinum', text().includes('Talking to a person comes with Gold and Platinum support.') && last('bot_feedback')?.helpful === false);
await unmount();

// ---------------------------------------------------------------- editor: Knowledge Base ----
const LIST = [
  { id: 'a1', title: 'Import contacts from a CSV file', slug: 'import-contacts-from-a-csv-file', status: 'published', stale: false, has_changes: false, category_id: 'k1', internal: false, plans: [], views: 40, helpful_yes: 9, helpful_no: 1, updated_at: ago(60) },
  { id: 'a3', title: 'Billing for agencies', slug: 'billing-for-agencies', status: 'draft', stale: false, has_changes: true, category_id: null, internal: true, plans: [], views: 0, helpful_yes: 0, helpful_no: 0, updated_at: ago(5) },
];
const saved = (article, d = {}) => ({ article: { id: 'a9', version: 1, status: 'draft', published_version: null, has_changes: true, stale: false, related_ids: [], tags: [], plans: [], internal: false, module: 'other', ...article, ...d } });
handlers = {
  desk_counts: () => ({ mine: 0, unassigned: 0, open: 0, breaching: 0, escalated: 0, waiting: 0, war_room: 0, presence: 'online' }),
  desk_queue: () => ({ items: [], nextCursor: null }),
  desk_agents: () => ({ agents: [], people: [] }),
  desk_kb_taxonomy: () => ({ categories: [{ id: 'k1', slug: 'contacts', name: 'Contacts', sections: [{ id: 's1', name: 'Importing' }] }] }),
  desk_kb_list: () => ({ items: LIST, counts: { draft: 1, published: 1, in_review: 0, stale: 0, retired: 0 }, nextCursor: null }),
  desk_kb_get: ({ articleId }) => saved({ title: 'Reset a password', slug: 'reset-a-password', body_html: '<p>Use the link.</p>' }, { id: articleId }),
  desk_kb_save: ({ article }) => saved(article),
  desk_kb_publish: ({ articleId }) => saved({ title: 'Reset a password', slug: 'reset-a-password', body_html: '<p>Use the link.</p>' }, { id: articleId, status: 'published', published_version: 1, has_changes: false }),
  desk_reports: () => ({
    first_response: { total: 0, met: 0, pct: null }, resolution: { total: 0, met: 0, pct: null }, csat: { count: 0, avg: null, satisfied_pct: null },
    fcr: { resolved: 0, first_contact: 0, pct: null }, reopen: { resolved: 0, reopened: 0, pct: null }, escalation: { created: 0, escalated: 0, pct: null }, mttr_hours: null, backlog: [],
  }),
  desk_kb_reports: () => ({
    views: 120, helpful: { yes: 30, no: 10, pct: 75 }, searches: { total: 50, no_results: 5, no_results_pct: 10 }, deflection: { deflected: 6, cases: 4, rate: 60 },
    assistant: { sessions: 20, resolved: 9, resolved_pct: 45, handed_off: 3, handed_off_pct: 15, unresolved: 8 },
    top_articles: [{ id: 'a1', title: 'Import contacts from a CSV file', views: 40, helpful_pct: 90 }], no_result_queries: [{ query: 'whatsapp templates', times: 3 }],
  }),
};
const DESK = [['/platform/support-desk', SupportDesk]];
await mount('/platform/support-desk', DESK);
await click(btn('Knowledge Base'), 'Knowledge Base');
const table = () => document.querySelector('table[aria-label="Articles"]');
check('knowledge base: the tab lists the articles', Boolean(table()) && table().querySelectorAll('tbody tr').length === 2 && text(table()).includes('Published') && text(table()).includes('Support team only') && text(table()).includes('90%'), text(table()).slice(0, 400));
const tabNames = () => [...document.querySelectorAll('[role="tab"]')].map(text);
check('knowledge base: status views with counts', ['All', 'Drafts1', 'In Review0', 'Published1', 'Needs Review0', 'Retired0'].every((t) => tabNames().includes(t)), tabNames().join());
check('knowledge base: toolbar', Boolean(link('View Help Center')) && ['Categories', 'Import Docs Site Articles', 'New Article'].every((l) => btn(l)));
await click(btn('New Article'), 'New Article');
check('editor: opens from New Article', where?.search === '?article=new' && text().includes('Readers see nothing until you publish.') && Boolean(document.querySelector('[data-testid="kb-editor"] [role="toolbar"][aria-label="Text formatting"]')), where?.search);
await setValue(field('Title'), 'Reset a password');
check('editor: the address follows the title', field('Address')?.value === 'reset-a-password' && text().includes('/help-desk/articles/reset-a-password'), field('Address')?.value);
await setValue(document.querySelector('[data-quill-mock]'), '<p>Use the <strong>Forgot password</strong> link.</p>');
await setValue(field('Tags'), 'login, Password');
await setValue(field('Category'), 'k1');
await click(document.querySelectorAll('input[name="kb-audience"]')[1], 'Selected plans');
await click(btn('Save Draft'), 'Save Draft');
const s1 = last('desk_kb_save')?.article;
check('editor: Save Draft sends the article', s1?.title === 'Reset a password' && s1.slug === 'reset-a-password' && s1.body_html.includes('<strong>Forgot password</strong>') && s1.category_id === 'k1' && JSON.stringify(s1.plans) === '["gold","platinum"]' && s1.internal === false && Array.isArray(s1.tags) && s1.tags.length === 2 && !('id' in s1) && toasted(/Draft saved/), JSON.stringify(s1));
await settle(6);
check('editor: the saved draft gets its address', where?.search === '?article=a9', where?.search);
await setValue(field('Summary'), 'Get back in.');
await click(btn('Publish'), 'Publish');
check('editor: Publish saves the change first, then publishes', last('desk_kb_save')?.article?.id === 'a9' && last('desk_kb_save')?.article?.summary === 'Get back in.' && last('desk_kb_publish')?.articleId === 'a9' && toasted(/Published/), JSON.stringify(calls.slice(-4).map((c) => c.action)));
await click(btn('Back to Articles'), 'Back to Articles');
check('editor: back to the list', Boolean(table()) && where?.search === '', where?.search);
await click(btn('Reports'), 'Reports');
await settle(6);
const flat = () => text().replace(/\s/g, '');
check('reports: Help Center numbers', ['Articleviews120', 'Helpful75%', 'Searcheswithnoresults10%', 'Deflectionrate60%', 'Assistantresolved45%', 'Assistanthandedoff15%'].every((t) => flat().includes(t)), text().slice(0, 900));
check('reports: top articles and searches with no results', text(document.querySelector('table[aria-label="Top articles"]')).includes('Import contacts from a CSV file') && text(document.querySelector('table[aria-label="Searches with no results"]')).includes('whatsapp templates'));
await unmount();

const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |useLayoutEffect|React Router Future Flag|Missing `Description`/.test(e));
check('no unexpected errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(s, '-', n, d ? `\n      ${d}` : '');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
