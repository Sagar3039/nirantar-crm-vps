// Run with: node --test tests/suggestions-model.test.js
// Suggestions board: the pure model of the browser (src/lib/suggestionModel.js), and that it agrees with the server's
// (functions/src/agency/suggestionModel.js), plus the wiring nobody should break (routes, menus, closed rules, indexes).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as B from '../src/lib/suggestionModel.js';
import { toCsv } from '../src/lib/csv.js';

const require = createRequire(import.meta.url);
const S = require('../functions/src/agency/suggestionModel.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

describe('browser and server agree', () => {
  it('statuses, categories, priorities, places, limits, sort orders', () => {
    assert.deepEqual(B.STATUSES, S.STATUSES);
    assert.deepEqual(Object.fromEntries(B.STATUSES.map((s) => [s, B.STATUS_META[s].label])), S.STATUS_LABELS);
    assert.deepEqual(B.EDITABLE_STATUSES, S.EDITABLE_STATUSES);
    assert.deepEqual(B.CATEGORIES, S.CATEGORIES);
    assert.deepEqual(B.PRIORITIES, S.PRIORITIES);
    assert.deepEqual(Object.keys(B.BOARDS).sort(), [...S.BOARDS].sort());
    assert.deepEqual(B.SORTS.map((s) => s.key).sort(), Object.keys(S.SORTS).sort());
    for (const [k, v] of Object.entries(B.LIMITS)) assert.equal(S.LIMITS[k], v, `LIMITS.${k}`);
    assert.deepEqual(B.routeWords().sort(), [...S.ROUTE_WORDS].sort());
  });

  it('keywords are cleaned the same way', () => {
    for (const t of ['  Bulk Edit!! ', '#Invoices', 'a', '9876543210', '98765-43210', 'हिन्दी संदेश', 'Café crème', 'x'.repeat(60), '--', 'GHL/CRM', 'ui', 'A'.repeat(29) + ' b']) {
      assert.equal(B.normalizeTag(t), S.normalizeTag(t), JSON.stringify(t));
    }
    assert.equal(B.normalizeTag('  Bulk Edit!! '), 'bulk-edit');
    assert.equal(B.normalizeTag('+91 98765 43210'), '', 'a phone number is never a keyword');
  });

  it('page paths lose every id, the same way', () => {
    const cases = {
      '/account/AbC123/contacts/xYz9?tab=notes#top': '/account/:id/contacts/:id',
      '/account/contacts/contacts': '/account/:id/contacts',
      '/account/a1/settings-account': '/account/:id/settings-account',
      '/sub-accounts/acc-name/config': '/sub-accounts/:id/config',
      '/custom/my-link': '/custom/:id',
      '/ideas': '/ideas',
      '/': '/',
      '//evil.com/x': '',
      'https://evil.com': '',
      '': '',
    };
    for (const [from, to] of Object.entries(cases)) {
      assert.equal(B.stripPath(from), to, from);
      assert.equal(S.stripPath(from), to, from);
    }
  });

  it('every route of the app keeps its page name in a stripped path (a new page must be added to both lists)', () => {
    const app = read('src/App.jsx');
    const words = new Set([...app.matchAll(/<Route path="([^"]+)"/g)].flatMap((m) => m[1].split('/')).filter((w) => /^[a-z][a-z-]*$/.test(w)));
    const outside = new Set(['login', 'signup', 'join', 'invite', 'pay', 'sign', 'social-connect', 'book', 'booking', 'appointment', 'f', 's', 'portal', 'v', 'location', 'help-desk', 'contact', 'feedback', 'search', 'categories', 'articles']); // visitor pages (help-desk: support desk and help center)
    const missing = [...words].filter((w) => !outside.has(w) && !B.routeWords().includes(w));
    assert.deepEqual(missing, []);
  });
});

describe('server: text, keywords, ranking', () => {
  it('e-mails and phone numbers are taken out; dates, prices and short numbers stay', () => {
    assert.equal(S.maskPersonal('Write a.b@x.co.in or +91 98765-43210 today'), 'Write [email removed] or [number removed] today');
    assert.equal(S.maskPersonal('On 2026-11-25 10:30 order 12345 cost 1,200.50'), 'On 2026-11-25 10:30 order 12345 cost 1,200.50');
    assert.equal(S.maskPersonal('Error 0x8000 in v2.4.1 at https://x.test/a/123456789012'), 'Error 0x8000 in v2.4.1 at https://x.test/a/123456789012');
  });

  it('keywords: whole words and prefixes, bounded, no filler words', () => {
    const k = S.keywordsFor({ title: 'Bulk edit the opportunities', tags: ['bulk-edit'], body: 'x '.repeat(50) });
    for (const t of ['bulk', 'edit', 'opportunity', 'opportunitie', 'opp', 'bul']) assert.ok(k.includes(t), t);
    assert.ok(!k.includes('the'));
    const long = S.keywordsFor({ title: 'A title', body: Array.from({ length: 900 }, (_, i) => `word${i}something`).join(' ') });
    assert.ok(long.length <= S.LIMITS.keywords);
    assert.ok(long.every((t) => t.length <= 12));
    assert.ok(S.searchTokens(S.searchWords('one two three four five six seven eight nine ten eleven twelve')).length <= 30);
  });

  it('a post with every word beats one with some, whatever the votes', () => {
    const docs = [
      { id: 'a', title: 'Calendar sync', body: '', tags: [], votes: 9000 },
      { id: 'b', title: 'Outlook calendar sync', body: '', tags: [], votes: 0 },
    ];
    assert.deepEqual(S.rankIdeas(docs, S.searchWords('outlook calendar')).map((x) => x.d.id), ['b', 'a']);
  });

  it('display names never show an e-mail address or a phone number', () => {
    assert.equal(S.profileName({ full_name: 'Priya Sharma' }), 'Priya Sharma');
    assert.equal(S.profileName({ full_name: 'priya@x.test', first_name: 'Priya' }), 'Priya');
    assert.equal(S.profileName({ display_name: '+91 98765 43210' }), '');
    assert.equal(S.profileName({ display_name: 'x@y.test' }), '');
    assert.equal(S.profileName(null), '');
  });

  it('cursors survive a round trip and refuse nonsense', () => {
    assert.deepEqual(S.decodeCursor(S.encodeCursor([4.5, 'id1'])), [4.5, 'id1']);
    for (const v of ['', null, 'x', S.encodeCursor({ a: 1 }), S.encodeCursor([{}, 'x']), 'a'.repeat(500)]) assert.equal(S.decodeCursor(v), null);
  });
});

describe('browser model', () => {
  it('filters live in the address bar and come back the same', () => {
    const f = B.readFilters(new URLSearchParams('q=outlook&tag=Bulk%20Edit&status=planned&category=contacts&sort=top&view=voted&s=abc'));
    assert.deepEqual(f, { search: 'outlook', tag: 'bulk-edit', status: 'planned', category: 'contacts', sort: 'top', view: 'voted' });
    assert.deepEqual(B.readFilters(new URLSearchParams('status=x&category=y&sort=z&view=w')), { search: '', tag: '', status: '', category: '', sort: '', view: 'all' });
    const next = B.writeFilters(new URLSearchParams('q=a&s=abc&keep=1'), { search: '', tag: 'invoices' });
    assert.equal(next.toString(), 'keep=1&tag=invoices', 'changing a filter leaves the opened suggestion');
    assert.deepEqual(B.listPayload(f, 'CUR'), { search: 'outlook', tag: 'bulk-edit', status: 'planned', category: 'contacts', sort: 'top', scope: 'voted', cursor: 'CUR' });
    assert.deepEqual(B.listPayload(B.readFilters(new URLSearchParams())), {});
    assert.equal(B.hasFilters(B.readFilters(new URLSearchParams('sort=top'))), false);
  });

  it('keyword chips: several at once, no repeats, at most five; popular ones offered by what is typed', () => {
    assert.deepEqual(B.addTags(['a1'], 'Bulk Edit, invoices; a1'), ['a1', 'bulk-edit', 'invoices']);
    assert.equal(B.addTags(['a1', 'b1', 'c1', 'd1'], 'e1, f1').length, 5);
    const popular = [{ tag: 'calendars', count: 5 }, { tag: 'bulk-edit', count: 3 }, { tag: 'calls', count: 2 }];
    assert.deepEqual(B.tagSuggestions(popular, 'cal', []).map((t) => t.tag), ['calendars', 'calls']);
    assert.deepEqual(B.tagSuggestions(popular, 'edit', []).map((t) => t.tag), ['bulk-edit']);
    assert.deepEqual(B.tagSuggestions(popular, '', ['calendars']).map((t) => t.tag), ['bulk-edit', 'calls']);
  });

  it('votes flip once, pages never repeat a row', () => {
    const item = { id: 'a', votes: 3, voted: false, following: false, mine: false };
    const up = B.withVote(item, true);
    assert.deepEqual([up.votes, up.voted, up.following], [4, true, true]);
    assert.equal(B.withVote(up, true), up);
    assert.deepEqual([B.withVote(up, false).votes, B.withVote({ ...item, votes: 0, voted: true }, false).votes], [3, 0]);
    assert.deepEqual(B.appendPage([{ id: 'a' }], [{ id: 'a' }, { id: 'b' }]).map((i) => i.id), ['a', 'b']);
  });

  it('links: the share link names no account; it opens the right board for whoever follows it', () => {
    assert.equal(B.shareUrl('https://app.test/', 'abc'), 'https://app.test/suggestions/abc');
    assert.equal(B.suggestionHome({ hasAgencyAccess: true }, 'abc'), '/ideas?s=abc');
    assert.equal(B.suggestionHome({ isPlatformAdmin: true }, ''), '/ideas');
    assert.equal(B.suggestionHome({ assigned_subaccounts: ['s1', 's2'] }, 'abc'), '/account/s1/suggestions?s=abc');
    assert.equal(B.suggestionHome({ assigned_subaccounts: ['s1', 's2'], subaccount_access: { s1: { status: 'suspended' } } }, 'abc'), '/account/s2/suggestions?s=abc');
    assert.equal(B.suggestionHome({ assigned_subaccounts: [] }, 'abc'), null);
    assert.equal(B.boardPathFor('/account/a1/contacts'), '/account/a1/suggestions');
    assert.equal(B.boardPathFor('/dashboard'), '/ideas');
  });

  it('form checks and dates', () => {
    assert.deepEqual(B.draftErrors({ title: 'Bulk edit deals', body: '' }), {});
    assert.ok(B.draftErrors({ title: ' ab ' }).title);
    assert.ok(B.draftErrors({ title: '123456 789' }).title);
    assert.ok(B.draftErrors({ title: 'Bulk edit deals', body: 'x'.repeat(4001) }).body);
    assert.equal(B.similarText('ab', []), false);
    assert.equal(B.similarText('abc', []), true);
    assert.equal(B.similarText('', ['x']), true);
    const now = Date.parse('2026-11-25T12:00:00Z');
    assert.deepEqual(['2026-11-25T11:59:40Z', '2026-11-25T11:30:00Z', '2026-11-25T09:00:00Z', '2026-11-24T11:00:00Z', 'nope'].map((d) => B.relativeTime(d, now)), ['just now', '30 min ago', '3 h ago', '1 day ago', '']);
  });

  it('CSV: one row per suggestion, formulas defused', () => {
    const rows = B.suggestionCsvRows([{ id: 'i1', title: '=HYPERLINK("x")', body: 'a "b"', status: 'in_progress', priority: 'high', assignee: '', category: 'contacts', tags: ['a', 'b'], votes: 3, comment_count: 1, author: 'A user', board: 'live', page_path: '/ideas', app_version: 'v1', release: null, created_at: 'c', updated_at: 'u' }]);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].length, rows[1].length);
    const csv = toCsv(rows);
    assert.ok(csv.includes('"\'=HYPERLINK(""x"")"'));
    assert.ok(csv.includes('"In progress"') && csv.includes('"a, b"'));
  });
});

describe('wiring', () => {
  it('routes: sub-account page, agency page, platform console behind the platform guard, neutral link', () => {
    const app = read('src/App.jsx');
    const sub = app.slice(app.indexOf('<Route path="/account/:accountId"'), app.indexOf('path="/v2/location'));
    assert.match(sub, /<Route path="suggestions" element={<AccountSuggestions \/>} \/>/);
    const platform = app.slice(app.indexOf('<Route element={<PlatformAdminGuard />}>'), app.indexOf('<Route element={<AgencyGuard />}>'));
    assert.match(platform, /<Route path="suggestions" element={<PlatformSuggestions \/>} \/>/);
    assert.match(app, /<Route path="\/suggestions\/:ideaId" element={<SuggestionLink \/>} \/>/);
    assert.match(app, /<Route path="\/ideas" element={<Ideas \/>} \/>/);
  });

  it('the "?" help menu in every top bar, beside notifications: Customer Support and Suggest an Improvement', () => {
    const help = read('src/components/help/HelpMenu.jsx');
    assert.match(help, /key: "support".*label: t\("topbar\.help\.support"\)/);
    assert.match(help, /key: "suggest".*label: t\("topbar\.help\.suggest"\)/);
    assert.match(help, /suggest: true, from: pathname/);
    assert.match(help, /aria-label=\{t\("topbar\.help\.title"\)\}/);
    assert.match(read('src/components/SubAccountLayout.jsx'), /<NotificationBell \/>\s*<HelpMenu supportPath=\{`\/account\/\$\{accountId\}\/support`\} suggestionsPath=\{`\/account\/\$\{accountId\}\/suggestions`\} \/>/);
    assert.match(read('src/components/Layout.jsx'), /<NotificationBell \/>\s*<HelpMenu supportPath="\/support" suggestionsPath="\/ideas" \/>/);
    assert.match(read('src/components/PlatformLayout.jsx'), /<HelpMenu supportPath="\/platform\/support" suggestionsPath="\/ideas" \/>/);
    const sub = read('src/components/SubAccountLayout.jsx');
    assert.match(sub, /segment !== "suggestions" && segment !== "support"/, 'the enabled_features switch never hides them');
    // One place only: not in the sidebars or the user menus any more.
    for (const f of ['SubAccountLayout', 'Layout']) {
      assert.doesNotMatch(read(`src/components/${f}.jsx`), /Suggest an Improvement|suggestionsRow|label: "Ideas"/, f);
    }
    assert.match(read('src/components/PlatformLayout.jsx'), /labelKey: "layout\.platform_nav\.suggestions", icon: Lightbulb, path: "\/platform\/suggestions"/);
  });

  it('no page of the board renders stored text as HTML', () => {
    const dir = path.join(root, 'src/components/suggestions');
    const files = [...fs.readdirSync(dir).map((f) => path.join(dir, f)), ...fs.readdirSync(path.join(dir, 'team')).map((f) => path.join(dir, 'team', f))].filter((f) => f.endsWith('.jsx'));
    assert.ok(files.length >= 7);
    for (const f of files) assert.ok(!/dangerouslySetInnerHTML|innerHTML|ReactMarkdown/.test(fs.readFileSync(f, 'utf8')), f);
  });

  it('rules keep every collection closed, and the queries have their indexes', () => {
    const rules = read('firestore.rules');
    for (const c of ['Idea', 'IdeaVote', 'IdeaComment', 'IdeaNote', 'IdeaTag']) assert.match(rules, new RegExp(`match /${c}/\\{docId\\} \\{ allow read, write: if false; \\}`), c);
    const { indexes } = JSON.parse(read('firestore.indexes.json'));
    const has = (coll, ...fields) => indexes.some((i) => i.collectionGroup === coll && i.fields.map((f) => `${f.fieldPath}:${f.arrayConfig || f.order}`).sort().join() === [...fields].sort().join()
      && `${i.fields.at(-1).fieldPath}:${i.fields.at(-1).order}` === fields.at(-1));
    for (const sort of Object.values(S.SORTS)) {
      assert.ok(has('Idea', 'board:ASCENDING', `${sort}:DESCENDING`), sort);
      for (const f of ['status:ASCENDING', 'category:ASCENDING', 'tags:CONTAINS']) assert.ok(has('Idea', 'board:ASCENDING', f, `${sort}:DESCENDING`), `${f} ${sort}`);
    }
    assert.ok(has('Idea', 'board:ASCENDING', 'keywords:CONTAINS', 'votes:DESCENDING'));
    assert.ok(has('Idea', 'created_by:ASCENDING', 'created_at:DESCENDING'));
    assert.ok(has('IdeaVote', 'uid:ASCENDING', 'vote:ASCENDING', 'voted_at:DESCENDING'));
    assert.ok(has('IdeaComment', 'idea_id:ASCENDING', 'created_at:ASCENDING'));
    assert.ok(indexes.length <= 200, 'Firestore allows 200 composite indexes');
  });
});
