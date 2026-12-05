/**
 * Help center + assistant, pure parts (server/src/support/kb/model.js, docs/vps/HELP_CENTER.md): search ranking (title
 * first, phrase, tags, a stray match dropped, votes only break ties), the deflection outcome of a support form visit
 * and the deflection rate, visibility (status, internal, plans) and its SQL twin, account-specific questions, the
 * assistant's answer parsing (citations required), article input cleaning (sanitized HTML), and the browser copy
 * (src/lib/helpCenterModel.js): lists, citation markers, page SEO tags.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as K from '../server/src/support/kb/model.js';
import * as B from '../src/lib/helpCenterModel.js';

const row = (id, title, extra = {}) => ({ id, title, summary: '', tags: [], rank: 0, title_sim: 0, helpful_yes: 0, helpful_no: 0, views: 0, ...extra });

describe('search ranking', () => {
  it('a title match beats a body-only match of the same strength', () => {
    const rows = [
      row('body', 'Getting started with your agency', { rank: 0.3, summary: 'You can also import contacts here.' }),
      row('title', 'Import contacts from a CSV file', { rank: 0.3, title_sim: 0.35 }),
    ];
    assert.deepEqual(K.rankArticles(rows, 'import contacts').map((r) => r.id), ['title', 'body']);
  });

  it('the whole query in the title (phrase) and a tag hit lift an article', () => {
    const rows = [
      row('a', 'Contacts overview', { rank: 0.2 }),
      row('b', 'Bulk actions on contacts', { rank: 0.2, tags: ['bulk actions'] }),
      row('c', 'How bulk actions work', { rank: 0.2 }),
    ];
    const ranked = K.rankArticles(rows, 'bulk actions');
    assert.equal(ranked[0].id, 'b');
    assert.ok(ranked.findIndex((r) => r.id === 'c') < ranked.findIndex((r) => r.id === 'a'));
  });

  it('weak candidates (a stray word) are dropped', () => {
    const ranked = K.rankArticles([row('x', 'Calendars and bookings', { rank: 0.01 })], 'refund invoice');
    assert.equal(ranked.length, 0);
  });

  it('helpful votes only break near-ties, they never beat relevance', () => {
    const loved = row('loved', 'Email sending settings', { rank: 0.2, helpful_yes: 50, helpful_no: 0 });
    const relevant = row('relevant', 'Import contacts', { rank: 0.5, title_sim: 0.6 });
    assert.equal(K.rankArticles([loved, relevant], 'import contacts')[0].id, 'relevant');
    const tieA = row('a', 'Tags', { rank: 0.3, helpful_yes: 9, helpful_no: 1 });
    const tieB = row('b', 'Tags', { rank: 0.3, helpful_yes: 1, helpful_no: 9 });
    assert.deepEqual(K.rankArticles([tieB, tieA], 'tags').map((r) => r.id), ['a', 'b']);
  });

  it('normalizeQuery / queryWords', () => {
    assert.equal(K.normalizeQuery('  How do I   IMPORT\ncontacts? '), 'how do i import contacts?');
    assert.deepEqual(K.queryWords('How do I import my contacts from a CSV?'), ['import', 'contacts', 'csv']);
    assert.equal(K.normalizeQuery('x'.repeat(500)).length, 200);
  });

  it('limit', () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(`r${i}`, `Import ${i}`, { rank: 0.5 }));
    assert.equal(K.rankArticles(rows, 'import', { limit: 5 }).length, 5);
  });
});

describe('deflection', () => {
  it('outcome of one support form visit', () => {
    assert.equal(K.deflectionOutcome({ shown: 3, opened: [], solved: false, case_id: null }), 'abandoned');
    assert.equal(K.deflectionOutcome({ shown: 3, opened: ['a1'], solved: false, case_id: null }), 'deflected');
    assert.equal(K.deflectionOutcome({ shown: 3, opened: [], solved: true, case_id: null }), 'deflected');
    assert.equal(K.deflectionOutcome({ shown: 3, opened: ['a1'], solved: true, case_id: 'c1' }), 'case', 'a case sent anyway is never a deflection');
    assert.equal(K.deflectionOutcome({ shown: 0, opened: [], case_id: null }), 'none');
    assert.equal(K.deflectionOutcome(null), 'none');
  });

  it('rate = deflected / (deflected + cases); abandoned visits are shown but not in the rate', () => {
    const s = K.deflectionStats([
      { shown: 2, opened: ['a'], case_id: null }, { shown: 2, opened: [], solved: true }, { shown: 2, opened: ['a'], case_id: 'c' },
      { shown: 2, opened: [] }, { shown: 0, opened: [] },
    ]);
    assert.deepEqual(s, { sessions: 4, deflected: 2, cases: 1, abandoned: 1, rate: 66.7 });
    assert.equal(K.deflectionStats([]).rate, null);
  });
});

describe('visibility', () => {
  const pub = { status: 'published', published_title: 'T', internal: false, plans: [] };
  const visitor = K.viewerOf({});
  const free = K.viewerOf({ signedIn: true, tier: 'free' });
  const gold = K.viewerOf({ signedIn: true, tier: 'gold' });
  const agent = K.viewerOf({ staff: true });

  it('drafts, in review and retired articles: nobody (agents read them in the editor only)', () => {
    for (const status of ['draft', 'in_review', 'retired']) {
      for (const v of [visitor, free, gold, agent]) assert.equal(K.canSee({ ...pub, status }, v), false, `${status} ${v.kind}`);
    }
    assert.equal(K.canSee({ ...pub, published_title: null }, gold), false, 'never published');
  });
  it('internal: the support team only', () => {
    const a = { ...pub, internal: true };
    assert.deepEqual([visitor, free, gold, agent].map((v) => K.canSee(a, v)), [false, false, false, true]);
  });
  it('plans: signed-in people on those plans; visitors never', () => {
    const a = { ...pub, plans: ['gold', 'platinum'] };
    assert.deepEqual([visitor, free, gold, agent].map((v) => K.canSee(a, v)), [false, false, true, true]);
    assert.deepEqual([visitor, free, gold].map((v) => K.canSee(pub, v)), [true, true, true]);
  });
  it('an unknown tier counts as Free', () => assert.equal(K.viewerOf({ signedIn: true, tier: 'diamond' }).tier, 'free'));
  it('the SQL twin', () => {
    assert.equal(K.visibilitySql(agent).params.length, 0);
    assert.match(K.visibilitySql(visitor).sql, /NOT a\.internal AND cardinality\(a\.plans\) = 0/);
    const g = K.visibilitySql(gold, 3);
    assert.match(g.sql, /\$3 = ANY \(a\.plans\)/);
    assert.deepEqual(g.params, ['gold']);
  });
  it('stale after 180 days', () => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    assert.equal(K.isStale({ status: 'published', stale_after: '2026-11-30T00:00:00Z' }, now), true);
    assert.equal(K.isStale({ status: 'published', stale_after: '2027-01-30T00:00:00Z' }, now), false);
    assert.equal(K.isStale({ status: 'draft', stale_after: '2026-11-30T00:00:00Z' }, now), false);
  });
});

describe('the assistant', () => {
  const arts = [{ id: 'a1', slug: 's1', title: 'Import' }, { id: 'a2', slug: 's2', title: 'Tags' }];
  it('account-specific questions are recognised (never answered from articles)', () => {
    for (const q of ['Why was I charged twice?', 'I need a refund', 'my invoice is wrong', 'Our contacts were deleted!', 'cancel my subscription', 'delete my account']) assert.equal(K.isAccountSpecific(q), true, q);
    for (const q of ['How do I import contacts?', 'How do invoices work?', 'Where is the billing page?']) assert.equal(K.isAccountSpecific(q), false, q);
  });
  it('a grounded answer cites a given article; no citation means not confident', () => {
    const ok = K.parseBotAnswer('{"answer":"Open Contacts [1], then tag them [2].","citations":[1,2],"confident":true}', arts);
    assert.deepEqual(ok.cited.map((a) => a.id), ['a1', 'a2']);
    assert.equal(ok.confident, true);
    assert.equal(K.parseBotAnswer({ answer: 'Sure.', citations: [], confident: true }, arts).confident, false);
    assert.deepEqual(K.parseBotAnswer({ answer: 'See [2] and [9].', citations: [7], confident: true }, arts).cited.map((a) => a.id), ['a2'], 'out-of-range numbers are ignored');
    assert.equal(K.parseBotAnswer('not json', arts), null);
    assert.equal(K.parseBotAnswer({ answer: '  ', citations: [1] }, arts), null);
  });
  it('the prompt carries the numbered articles, the conversation and the question', () => {
    const u = K.botUserContent('How to import?', [{ title: 'Import "CSV"', text: 'Steps' }], [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello' }]);
    assert.match(u, /<article n="1" title="Import 'CSV'">\nSteps/);
    assert.match(u, /Person: hi\nAssistant: hello/);
    assert.match(u, /<question>\nHow to import\?/);
    assert.match(K.BOT_SYSTEM, /ONLY from the help articles/);
  });
});

describe('editing', () => {
  it('cleanArticle: title, address, sanitized HTML, text, lists', () => {
    const a = K.cleanArticle({ title: '  Import Contacts!  ', body_html: '<h2>Steps</h2><p onclick="x()">Go <a href="javascript:alert(1)">here</a></p><script>alert(1)</script>', tags: ['CSV', 'csv', ' Import '], plans: ['gold', 'diamond'], related_ids: ['ok_1', 'bad id'], internal: 'yes' });
    assert.equal(a.title, 'Import Contacts!');
    assert.equal(a.slug, 'import-contacts');
    assert.doesNotMatch(a.body_html, /onclick|javascript|<script/);
    assert.match(a.body_html, /<h2>Steps<\/h2>/);
    assert.equal(a.body_text, 'Steps\nGo here');
    assert.equal(a.summary, 'Steps Go here');
    assert.deepEqual(a.tags, ['csv', 'import']);
    assert.deepEqual(a.plans, ['gold']);
    assert.deepEqual(a.related_ids, ['ok_1']);
    assert.equal(a.internal, false, 'only true is true');
    assert.throws(() => K.cleanArticle({ title: 'ab' }), /at least 3/);
  });
  it('slugify', () => {
    assert.equal(K.slugify('Café & Bookings: 2026!'), 'cafe-and-bookings-2026');
    assert.equal(K.slugOk('import-contacts'), true);
    assert.equal(K.slugOk('-x'), false);
  });
  it('categories and sections', () => {
    assert.equal(K.cleanCategory({ name: 'Getting Started' }).slug, 'getting-started');
    assert.throws(() => K.cleanSection({ name: 'Importing' }), /category/);
  });
});

describe('browser copy (src/lib/helpCenterModel.js)', () => {
  it('lists equal the server', () => {
    assert.deepEqual(B.STATUSES, K.STATUSES);
    assert.deepEqual(B.STATUS_LABELS, K.STATUS_LABELS);
    for (const k of ['titleMin', 'titleMax', 'summaryMax', 'tags', 'tagMax', 'related', 'questionMax']) assert.equal(B.LIMITS[k], K.LIMITS[k], k);
    assert.equal(B.slugify('Café & Bookings: 2026!'), K.slugify('Café & Bookings: 2026!'));
  });
  it('citation markers become article links', () => {
    const parts = B.citationParts('Open Contacts [1]. See [3].', [{ id: 'a1', title: 'Import' }]);
    assert.deepEqual(parts.map((p) => (p.article ? `#${p.cite}` : p.text)), ['Open Contacts ', '#1', '. See ', '[3]', '.']);
  });
  it('audience, tags, addresses, suggestion threshold, session ids', () => {
    assert.equal(B.audienceLabel({ internal: true }), 'Support team only');
    assert.equal(B.audienceLabel({ plans: [] }), 'Everyone');
    assert.equal(B.audienceLabel({ plans: ['gold', 'platinum'] }), 'Gold and Platinum');
    assert.deepEqual(B.parseTags('CSV, import ,csv,'), ['csv', 'import']);
    assert.equal(B.articlePath('a b'), '/help-desk/articles/a%20b');
    assert.equal(B.searchPath(' csv '), '/help-desk/search?q=csv');
    assert.equal(B.worthSuggesting('csv'), false);
    assert.equal(B.worthSuggesting('import csv'), true);
    assert.match(B.newSessionId(), /^s[0-9a-f]{24}$/);
    assert.notEqual(B.newSessionId(), B.newSessionId());
  });
  it('page SEO tags: robots, canonical, JSON-LD (escaped)', async () => {
    const { JSDOM } = await import('jsdom');
    const doc = new JSDOM('<!doctype html><html><head></head><body></body></html>').window.document;
    B.setPageSeo({ title: 'T', description: 'D', canonical: 'https://x.test/help-desk/articles/a', jsonLd: { headline: '</script><b>' } }, doc);
    assert.equal(doc.title, 'T');
    assert.equal(doc.head.querySelector('meta[name="robots"]').content, 'index, follow');
    assert.equal(doc.head.querySelector('link[rel="canonical"]').href, 'https://x.test/help-desk/articles/a');
    assert.doesNotMatch(doc.getElementById('help-center-jsonld').textContent, /<\/script>/);
    B.setPageSeo({ title: 'S', robots: 'noindex, follow' }, doc);
    assert.equal(doc.head.querySelector('meta[name="robots"]').content, 'noindex, follow');
    assert.equal(doc.head.querySelector('link[rel="canonical"]'), null);
    assert.equal(doc.getElementById('help-center-jsonld'), null);
  });
});
