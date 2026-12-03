/**
 * Integration test: the suggestions channel (sub-account page, neutral link, platform console) mounted for real in jsdom
 * against a fake `ideas` callable.
 *   board: rows, vote and unvote, keyword click filters, search with debounce, status filter, views, Load More, empty / error
 *   form: opened from the user menu, "Already suggested - vote instead?", keyword chips, what is sent (page path without
 *         ids), the duplicate answer with a link
 *   detail: text is text (no HTML), status timeline, team badge, comments, follow, merged notice, back
 *   /suggestions/:id opens the right board; the console changes a status, opens the panel, keeps notes internal
 * Run: node tests/integration/suggestions.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/suggestions', pretendToBeVisual: true });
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
const { toasts } = await server.ssrLoadModule(SONNER);
const { default: AccountSuggestions } = await server.ssrLoadModule('/src/pages/account/AccountSuggestions.jsx');
const { default: Ideas } = await server.ssrLoadModule('/src/pages/Ideas.jsx');
const { default: SuggestionLink } = await server.ssrLoadModule('/src/pages/SuggestionLink.jsx');
const { default: PlatformSuggestions } = await server.ssrLoadModule('/src/pages/platform/PlatformSuggestions.jsx');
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
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
  await settle();
};
const btn = (label, rootEl = document.body) => [...rootEl.querySelectorAll('button, [role="tab"]')].find((b) => text(b) === label || b.getAttribute('aria-label') === label || (label instanceof RegExp && (label.test(text(b)) || label.test(b.getAttribute('aria-label') || ''))));
const setValue = async (el, value) => {
  const proto = el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await settle(3);
};
const key = async (el, k) => { await act(async () => { el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); await settle(3); };
const submit = async (form) => { await act(async () => { form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); }); await settle(); };
const dialog = () => [...document.querySelectorAll('[role="dialog"]')].at(-1);
const field = (label, rootEl = document.body) => { const l = [...rootEl.querySelectorAll('label')].find((x) => text(x).replace('*', '') === label); return l ? document.getElementById(l.htmlFor) : null; };
const rows = () => [...document.querySelectorAll('ul[aria-label="Suggestions"] > li')].map((li) => text(li.querySelector('h3')));

// ---------------------------------------------------------------- the fake callable ----
const calls = [];
const last = (action) => calls.filter((c) => c.action === action).at(-1);
let handlers = {};
mock.callables.ideas = (payload) => { calls.push(payload); const f = handlers[payload.action]; if (!f) throw Object.assign(new Error(`no fake for ${payload.action}`), { code: 'functions/unknown' }); return f(payload); };
const row = (id, title, d = {}) => ({
  id, title, body: '', category: 'calendars', status: 'new', tags: [], votes: 1, voted: false, following: false, mine: false, can_edit: false, author: 'Priya',
  comment_count: 0, pinned: false, answered: false, screenshot_count: 0, hidden: false, merged: false, created_at: new Date(Date.now() - 3600e3).toISOString(), updated_at: new Date().toISOString(), ...d,
});
const detail = (r, d = {}) => ({ ...r, status_history: [{ status: 'new', at: r.created_at, note: '' }], official_reply: null, release: null, screenshots: [], merged_into: null, duplicates: [], ...d });
const A = row('a', 'Outlook calendar sync', { tags: ['outlook', 'calendars'], votes: 7, body: 'Two-way <b>sync</b>' });
const B = row('b', 'Bulk edit opportunities', { category: 'opportunities', status: 'planned', author: 'A user', answered: true });
const base = () => ({
  list: () => ({ items: [A, B], nextCursor: 'C1' }),
  popular_tags: () => ({ tags: [{ tag: 'calendars', count: 4 }, { tag: 'outlook', count: 2 }] }),
  vote: ({ ideaId }) => ({ idea: { ...(ideaId === 'a' ? A : B), votes: 8, voted: true, following: true } }),
  unvote: () => ({ idea: { ...A, votes: 7, voted: false, following: false } }),
  similar: () => ({ items: [] }),
  get: ({ ideaId }) => ({ idea: detail(ideaId === 'a' ? A : B), comments: { items: [], nextCursor: null } }),
});

let root;
let where = null;
const Where = () => { where = useLocation(); return null; };
const mount = async (entry, pages) => {
  calls.length = 0; toasts.list.length = 0;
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
const BOARD = [['/account/:accountId/suggestions', AccountSuggestions]];

// ---------------------------------------------------------------- the board ----
handlers = base();
await mount('/account/acc1/suggestions', BOARD);
check('board: title and rows', text(document.querySelector('h1')) === 'Suggestions' && JSON.stringify(rows()) === '["Outlook calendar sync","Bulk edit opportunities"]', JSON.stringify(rows()));
check('board: authors as the server says, no more', text().includes('Priya') && text().includes('A user'));
check('board: status pills and the team-replied mark', text().includes('Planned') && text().includes('The Inasuitcase team replied'));
check('board: stored markup is shown as text', text().includes('Two-way <b>sync</b>') && !document.querySelector('li b'));
check('board: popular keywords with counts', Boolean(btn('Show suggestions about calendars, 4')));
check('board: the first call asks for nothing special', JSON.stringify(calls.find((c) => c.action === 'list')) === '{"action":"list"}', JSON.stringify(calls.find((c) => c.action === 'list')));

const voteA = () => btn(/(Vote for|Remove your vote for) Outlook calendar sync/);
check('vote button says what it does and how many', voteA()?.getAttribute('aria-label') === 'Vote for Outlook calendar sync, 7 votes' && voteA()?.getAttribute('aria-pressed') === 'false', voteA()?.getAttribute('aria-label'));
await click(voteA(), 'vote');
check('vote: counted once, pressed', last('vote')?.ideaId === 'a' && voteA()?.getAttribute('aria-pressed') === 'true' && text(voteA()) === '8', text(voteA()));
await click(voteA(), 'unvote');
check('unvote: back again', last('unvote')?.ideaId === 'a' && text(voteA()) === '7');
handlers.vote = () => { throw Object.assign(new Error('That was a lot in a short time.'), { code: 'functions/resource-exhausted' }); };
await click(voteA(), 'vote that fails');
check('vote refused: the count goes back and the reason is shown', text(voteA()) === '7' && toasts.list.some((t) => /a lot in a short time/.test(JSON.stringify(t))), JSON.stringify(toasts.list));
handlers.vote = base().vote;

handlers.list = (p) => (p.cursor ? { items: [B, row('c', 'Third one')], nextCursor: null } : { items: [A, B], nextCursor: 'C1' });
await click(btn('Load More'));
check('load more: next page appended, nothing repeated', last('list').cursor === 'C1' && JSON.stringify(rows()) === '["Outlook calendar sync","Bulk edit opportunities","Third one"]' && !btn('Load More'), JSON.stringify(rows()));

handlers.list = () => ({ items: [A], nextCursor: null });
await click([...document.querySelectorAll('ul[aria-label="Suggestions"] button')].find((b) => text(b) === 'outlook'), 'keyword');
check('clicking a keyword filters by it (and the address bar says so)', last('list').tag === 'outlook' && where.search === '?tag=outlook' && rows().length === 1, `${JSON.stringify(last('list'))} ${where.search}`);
check('the active keyword can be taken off', Boolean(btn('Stop filtering by outlook')));
await click([...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Stop filtering by outlook'), 'clear keyword');
check('keyword off again', !('tag' in last('list')) && where.search === '', JSON.stringify(last('list')));

const searchBox = () => document.querySelector('input[type="search"]');
const before = calls.filter((c) => c.action === 'list').length;
for (const t of ['o', 'ou', 'outl']) await setValue(searchBox(), t);
await wait(420); await settle();
check('search: one request after typing stops, best match by default', calls.filter((c) => c.action === 'list').length === before + 1 && last('list').search === 'outl' && !('sort' in last('list')), JSON.stringify(calls.filter((c) => c.action === 'list').slice(before)));
check('search: "Best match" is the chosen order', text(document.querySelector('select[aria-label="Sort"]')?.selectedOptions[0]) === 'Best match');
await setValue(document.querySelector('select[aria-label="Status"]'), 'planned');
check('status filter', last('list').status === 'planned' && last('list').search === 'outl' && where.search.includes('status=planned'), where.search);
handlers.list = () => ({ items: [], nextCursor: null });
await click(btn('My votes'));
check('views: my votes', last('list').scope === 'voted');
check('empty: says what to do', text().includes('No suggestions match') && Boolean(btn('Clear Filters')));
handlers.list = () => ({ items: [A, B], nextCursor: null });
await click(btn('Clear Filters'));
check('clear filters: everything again', where.search === '' && searchBox().value === '' && rows().length === 2, where.search);
handlers.list = () => { throw Object.assign(new Error('Try again in a moment.'), { code: 'functions/internal' }); };
await click(btn('My posts'));
check('error: shown with a way to retry', text().includes('Could not load suggestions') && Boolean(btn('Try Again')));
handlers.list = () => ({ items: [], nextCursor: null });
await click(btn('Try Again'));
check('my posts: empty text of its own', text().includes('You have not posted a suggestion yet') && last('list').scope === 'mine');
await unmount();

// ---------------------------------------------------------------- the form ----
handlers = { ...base(), similar: () => ({ items: [A] }) };
await mount({ pathname: '/account/acc1/suggestions', state: { suggest: true, from: '/account/acc1/contacts/k9XyZ' } }, BOARD);
check('"Suggest an Improvement" in the menu opens the form', /Suggest an improvement/.test(text(dialog())), text().slice(0, 200));
check('... once: a reload would not open it again', !where.state?.suggest);
const title = field('Title', dialog());
await setValue(title, 'Outl');
await wait(500); await settle();
check('similar suggestions while typing', last('similar')?.title === 'Outl' && text(dialog()).includes('Already suggested - vote instead?') && text(dialog()).includes('Outlook calendar sync'), text(dialog()).slice(0, 300));
await click(btn(/Vote for Outlook calendar sync/, dialog()), 'vote in the form');
check('... and a vote right there', last('vote')?.ideaId === 'a' && toasts.list.some((t) => /vote is counted/.test(JSON.stringify(t))));
const tagBox = dialog().querySelector('[role="combobox"]');
await setValue(tagBox, 'Bulk Edit');
await key(tagBox, 'Enter');
await setValue(tagBox, 'cal');
check('popular keywords are offered while typing one', [...dialog().querySelectorAll('[role="option"]')].some((o) => text(o).includes('calendars')), text(dialog()));
await key(tagBox, 'ArrowDown'); await key(tagBox, 'Enter');
check('keyword chips: typed and picked', Boolean(btn('Remove keyword bulk-edit', dialog())) && Boolean(btn('Remove keyword calendars', dialog())), text(dialog()));
check('Enter in the keyword box never posts', !last('create'));
await setValue(title, 'Ab');
await submit(dialog().querySelector('form'));
check('too short a title is explained, nothing is sent', /at least 6 characters/.test(text(dialog())) && !last('create'));
await setValue(title, 'Outlook calendars both ways');
await setValue(field('Category', dialog()), 'calendars');
await setValue(field('Description', dialog()), 'Meetings show up twice.');
handlers.create = () => { throw Object.assign(new Error('You already posted this suggestion.'), { code: 'functions/already-exists', details: { ideaId: 'b' } }); };
await submit(dialog().querySelector('form'));
check('what is sent: text, keywords, the page without ids, no account', JSON.stringify(last('create')) === JSON.stringify({ action: 'create', title: 'Outlook calendars both ways', body: 'Meetings show up twice.', category: 'calendars', tags: ['bulk-edit', 'calendars'], path: '/account/:id/contacts/:id', version: last('create')?.version }) && Boolean(last('create').version), JSON.stringify(last('create')));
check('posted before: says so with a way to open it', text(dialog()).includes('You already posted this suggestion.') && Boolean(btn('Open it', dialog())));
handlers.create = ({ title: t }) => ({ idea: detail(row('n', t, { mine: true, can_edit: true, voted: true, following: true })) });
handlers.get = () => ({ idea: detail(row('n', 'Outlook calendars both ways', { mine: true, can_edit: true, voted: true, following: true, tags: ['calendars'] })), comments: { items: [], nextCursor: null } });
await submit(dialog().querySelector('form'));
check('posted: the form closes and the suggestion opens', !dialog() && where.search === '?s=n' && text(document.querySelector('h2')) === 'Outlook calendars both ways', `${where.search} ${text(document.querySelector('h2'))}`);
check('own post: can be edited and deleted while New', Boolean(btn('Edit')) && Boolean(btn('Delete')) && text().includes('You'));
await unmount();

// ---------------------------------------------------------------- one suggestion ----
const full = detail({ ...A, status: 'planned', body: 'Line one\n<script>alert(1)</script>' }, {
  status_history: [{ status: 'new', at: A.created_at, note: '' }, { status: 'planned', at: new Date().toISOString(), note: 'Coming in January.' }],
  official_reply: { body: 'We are on it.', at: new Date().toISOString() }, release: { version: '2026.12', url: 'https://example.com/notes' }, duplicates: [{ id: 'd1', title: 'Microsoft calendar' }],
});
handlers = {
  ...base(),
  get: () => ({ idea: full, comments: { items: [
    { id: 'c1', body: 'Need this daily', author: 'Ravi', team: false, mine: false, can_delete: false, created_at: A.created_at },
    { id: 'c2', body: 'Thanks, noted', author: 'Sagar', team: true, mine: false, can_delete: false, created_at: A.created_at },
  ], nextCursor: null } }),
  comment: ({ body }) => ({ comment: { id: 'c3', body, author: 'Test', team: false, mine: true, can_delete: true, created_at: new Date().toISOString() }, comment_count: 3 }),
  delete_comment: () => ({ ok: true, comment_count: 2 }),
  follow: () => ({ idea: { ...A, following: true } }),
};
await mount('/account/acc1/suggestions?s=a', BOARD);
check('detail: full text as text', text().includes('Line one') && text().includes('<script>alert(1)</script>') && !document.querySelector('#root script'));
check('detail: status timeline with its note', text().includes('Coming in January.') && document.querySelectorAll('ol > li').length === 2);
check("detail: the team's official reply and release", text(document.querySelector('[aria-label="Reply from the Inasuitcase team"]')).includes('We are on it.') && text().includes('Released in 2026.12') && document.querySelector('a[href="https://example.com/notes"]')?.rel === 'noopener noreferrer');
check('detail: team comments carry the badge, others do not', [...document.querySelectorAll('li')].filter((li) => /Thanks, noted/.test(text(li)))[0]?.textContent.includes('Inasuitcase team') && !/Inasuitcase team/.test(text([...document.querySelectorAll('li')].find((li) => /Need this daily/.test(text(li))))));
check('detail: merged duplicates listed', Boolean(btn('Microsoft calendar')));
check('detail: focus moves to the post', document.activeElement === document.querySelector('h2'));
await setValue(document.getElementById('suggestion-comment'), 'Me too');
await submit(document.getElementById('suggestion-comment').closest('form'));
check('comment: sent and shown', last('comment')?.body === 'Me too' && last('comment')?.ideaId === 'a' && [...document.querySelectorAll('li')].some((li) => text(li).startsWith('You') && /Me too/.test(text(li))));
await click(btn('Delete comment'));
await click(btn('Delete Comment'));
check('own comment: deleted after asking', last('delete_comment')?.commentId === 'c3' && ![...document.querySelectorAll('li')].some((li) => /Me too/.test(text(li))));
await click(btn('Get Updates'));
check('follow', last('follow')?.ideaId === 'a' && Boolean(btn('Stop Updates')));
let copied = '';
Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (t) => { copied = t; } }, configurable: true });
if (globalThis.navigator !== w.navigator) Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText: async (t) => { copied = t; } }, configurable: true });
await click(btn('Copy Link'));
check('share link: neutral, no account in it', copied === 'http://localhost/suggestions/a', copied);
await click(btn('All Suggestions'));
check('back to the board', where.search === '' && rows().length === 2);
handlers.get = () => ({ idea: detail({ ...B, merged: true }, { merged_into: { id: 'a', title: 'Outlook calendar sync', status: 'planned', votes: 9 } }), comments: { items: [], nextCursor: null } });
await click([...document.querySelectorAll('h3 button')].find((b) => text(b) === 'Bulk edit opportunities'));
check('merged: notice, no voting, no comments', text().includes('merged into another one') && btn(/Vote for Bulk edit/)?.disabled && !document.getElementById('suggestion-comment'));
handlers.get = () => { throw Object.assign(new Error('This suggestion no longer exists.'), { code: 'functions/not-found' }); };
await click(btn(/Open .Outlook calendar sync/));
check('gone: explained, with the way back', text().includes('no longer on the board') && Boolean(btn('See All Suggestions')));
await unmount();

// ---------------------------------------------------------------- links ----
handlers = base();
await mount('/suggestions/a', [['/suggestions/:ideaId', SuggestionLink], ['/ideas', Ideas], ...BOARD]);
check('/suggestions/:id opens the board of whoever follows it (an agency owner: /ideas)', where.pathname === '/ideas' && where.search === '?s=a' && text(document.querySelector('h1')) === 'Ideas' && last('get')?.ideaId === 'a', `${where.pathname}${where.search}`);
await unmount();

// ---------------------------------------------------------------- the team's console ----
const teamRow = (r, d = {}) => ({ ...r, board: 'live', priority: null, assignee: '', page_path: '/account/:id/calendars', app_version: 'v1', release: null, merged_into: null, merged_count: 0, hidden_reason: '', deleted_at: null, deleted_by: null, ...d });
handlers = {
  ...base(),
  admin_list: () => ({ items: [teamRow(A), teamRow(B)], nextCursor: null }),
  admin_counts: () => ({ statuses: { new: 1, under_review: 0, planned: 1, in_progress: 0, released: 0, not_planned: 0 }, boards: { live: 2, hidden: 1, merged: 0, deleted: 0 } }),
  admin_people: () => ({ people: ['Sagar'] }),
  admin_update: ({ changes }) => ({ idea: teamRow(A, changes.hidden ? { board: 'hidden' } : changes), notified: 3 }),
  admin_get: () => ({ idea: { ...teamRow(A), status_history: [], official_reply: null, screenshots: [], merged_target: null, duplicates: [] }, notes: [{ id: 'n1', body: 'Check API limits', author: 'Sagar', mine: true, created_at: A.created_at }], comments: { items: [], nextCursor: null } }),
  admin_reply: () => ({ idea: teamRow(A), notified: 2 }),
  admin_note: () => ({ note: {} }),
};
await mount('/platform/suggestions', [['/platform/suggestions', PlatformSuggestions]]);
check('console: table with counts by status', document.querySelectorAll('tbody tr').length === 2 && text(btn(/^New/)).endsWith('1') && text(document.querySelector('select[aria-label="Place"]')).includes('Hidden (1)'), text().slice(0, 300));
await setValue(document.querySelector('select[aria-label="Status of Outlook calendar sync"]'), 'in_progress');
check('console: quick status change', last('admin_update')?.ideaId === 'a' && JSON.stringify(last('admin_update').changes) === '{"status":"in_progress"}' && toasts.list.some((t) => /3 told/.test(JSON.stringify(t))), JSON.stringify(last('admin_update')));
await setValue(document.querySelector('select[aria-label="Priority"]'), 'high');
check('console: filters go to the server', last('admin_list').priority === 'high' && last('admin_list').board === 'live', JSON.stringify(last('admin_list')));
await click([...document.querySelectorAll('tbody button')].find((b) => text(b) === 'Outlook calendar sync'));
check('console: panel with where it came from and internal notes', text(dialog()).includes('/account/:id/calendars') && text(dialog()).includes('Check API limits') && text(dialog()).includes('Never shown to users'), text(dialog()).slice(0, 300));
await setValue(field('Status', dialog()), 'planned');
await setValue(field('Note for users (optional)', dialog()), 'In the next release');
await click(btn('Update Status', dialog()));
check('console: status with a note', JSON.stringify(last('admin_update')) === JSON.stringify({ action: 'admin_update', ideaId: 'a', changes: { status: 'planned' }, note: 'In the next release' }), JSON.stringify(last('admin_update')));
await setValue(field('Reply', dialog()), 'We are building it.');
await click(btn('Post Reply', dialog()));
check('console: official reply', last('admin_reply')?.body === 'We are building it.');
await click(btn('Hide', dialog()));
await submit(document.querySelector('[role="alertdialog"] form'));
check('console: hide asks for a reason, the row leaves the table', last('admin_update').changes.hidden === true && document.querySelectorAll('tbody tr').length === 1, JSON.stringify(last('admin_update')));
await unmount();

const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |useLayoutEffect|React Router Future Flag|Missing `Description`/.test(e));
check('no unexpected errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(s, '-', n, d ? `\n      ${d}` : '');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
