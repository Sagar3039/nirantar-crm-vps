/**
 * Social Planner front-end model (src/components/marketing/social/socialModel.js):
 *   - composer validation per network, and parity with the server's functions/src/social/model.js on the same inputs
 *     (both read networkRules.json; what the composer allows is what the server publishes)
 *   - time zone maths in IST, recurring / evergreen schedules (same answers as the server)
 *   - Bulk CSV: template, parsing, row validation report
 *   - the calendar model: month / week grids and day grouping in the sub-account's zone, status tabs, recurring
 *     occurrences, list titles
 *   - the invite page is a visitor page and its token is redacted from error reports
 */
import './helpers/src-loader.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const m = await import('../src/components/marketing/social/socialModel.js');
const require = createRequire(import.meta.url);
const server = require('../functions/src/social/model.js');
const { isVisitorPath } = await import('../src/lib/publicPaths.js');
const { redactPath } = await import('../src/lib/errorReporting.js');

const TZ = 'Asia/Kolkata';
const img = (o = {}) => ({ url: 'https://cdn.example.com/a.jpg', mime: 'image/jpeg', name: 'a.jpg', size: 100000, width: 1080, height: 1080, ...o });
const vid = (o = {}) => ({ url: 'https://cdn.example.com/v.mp4', mime: 'video/mp4', name: 'v.mp4', size: 5000000, width: 1080, height: 1920, duration_s: 30, ...o });
const codes = (post, n) => m.validateForNetwork({ text: '', media: [], link: '', overrides: {}, ...post }, n).map((i) => `${i.level}:${i.code}`);

const FIXTURES = [
  { text: 'Hello world' },
  { text: '' },
  { text: 'x'.repeat(301) },
  { text: '👍🏽'.repeat(300) },
  { text: 'x'.repeat(2201), media: [img()] },
  { text: 'x'.repeat(63207) },
  { text: 'Pics', media: [img(), img(), img(), img(), img()] },
  { text: 'Pics', media: Array.from({ length: 11 }, () => img()) },
  { text: 'PNG', media: [img({ mime: 'image/png', name: 'a.png' })] },
  { text: 'Tall', media: [img({ width: 1080, height: 1920 })] },
  { text: 'Big', media: [img({ size: 9000000 })] },
  { text: 'Mixed', media: [img(), vid()] },
  { text: 'Video', media: [vid()] },
  { text: 'Long video', media: [vid({ duration_s: 4000 })] },
  { text: 'Short video', media: [vid({ duration_s: 1 })] },
  { text: 'No length', media: [vid({ duration_s: null })] },
  { text: 'Titled', media: [vid()], overrides: { youtube: { title: 'My video' }, tiktok: { privacy: 'SELF_ONLY' }, pinterest: { title: 'x'.repeat(101) } } },
  { text: '#a #b #c', media: [img()] },
  { text: Array.from({ length: 31 }, (_, i) => `#t${i}`).join(' '), media: [img()] },
  { text: '', link: 'https://example.com/a' },
  { text: 'Bad link', link: 'ftp://x' },
  { text: 'Comment', overrides: { facebook: { first_comment: 'First!' }, gbp: { first_comment: 'nope' }, bluesky: { first_comment: 'y'.repeat(301) } } },
  { text: 'Override', overrides: { threads: { text: 'z'.repeat(501) }, linkedin: { text: '  ' } } },
];

describe('composer validation per network', () => {
  it('caption limits (Bluesky counts graphemes, an emoji with a skin tone is one)', () => {
    assert.deepEqual(codes({ text: '👍🏽'.repeat(300) }, 'bluesky'), []);
    assert.deepEqual(codes({ text: 'x'.repeat(301) }, 'bluesky'), ['error:text_too_long']);
    assert.deepEqual(codes({ text: 'x'.repeat(501) }, 'threads'), ['error:text_too_long']);
  });
  it('media rules: Instagram needs media and JPEG in 4:5-1.91:1; YouTube one video and a title; TikTok a privacy choice', () => {
    assert.deepEqual(codes({ text: 'hi' }, 'instagram'), ['error:needs_media']);
    assert.deepEqual(codes({ media: [img({ width: 1080, height: 1920 })] }, 'instagram'), ['error:image_aspect']);
    assert.deepEqual(codes({ media: [img()] }, 'youtube'), ['error:needs_video', 'error:no_images', 'error:needs_title']);
    assert.deepEqual(codes({ media: [vid()] }, 'tiktok'), ['error:needs_privacy']);
    assert.deepEqual(codes({ media: [img(), img()] }, 'gbp'), ['error:too_many_images']);
    assert.deepEqual(codes({ media: [img(), vid()] }, 'linkedin'), ['error:mixed_media']);
  });
  it('the counters show each network\'s own caption length', () => {
    const post = { text: 'Hello', overrides: { linkedin: { text: 'A longer LinkedIn version' } } };
    assert.deepEqual(m.captionCounters(post, ['facebook', 'linkedin']), [
      { network: 'facebook', used: 5, max: 63206, over: false },
      { network: 'linkedin', used: 25, max: 3000, over: false },
    ]);
  });
  it('a Media Storage pick becomes a media item with its type from the MIME type or name', () => {
    assert.deepEqual(m.mediaFromFile({ id: 'f1', url: 'https://x.example.com/clip', name: 'clip.mov', content_type: '', size: 10 }), { url: 'https://x.example.com/clip', type: 'video', mime: 'video/quicktime', name: 'clip.mov', size: 10, width: null, height: null, duration_s: null, media_file_id: 'f1', alt: '' });
  });
  it('gives exactly the server\'s answers for every network on the same posts', () => {
    for (const post of FIXTURES) {
      const p = { media: [], link: '', overrides: {}, ...post };
      for (const n of m.NETWORKS) {
        assert.deepEqual(m.validateForNetwork(p, n), server.validateForNetwork(p, n), `${n}: ${JSON.stringify(post).slice(0, 80)}`);
      }
    }
    assert.deepEqual(m.NETWORKS, server.NETWORKS);
  });
});

describe('time zones and schedules (IST)', () => {
  it('wall-clock IST <-> UTC like the server', () => {
    assert.equal(new Date(m.localToUtcMs('2026-11-25', '09:30', TZ)).toISOString(), '2026-11-25T04:00:00.000Z');
    assert.deepEqual(m.utcToLocal(Date.parse('2026-11-25T18:45:00Z'), TZ), { date: '2026-11-26', time: '00:15' });
    for (const [d, t, z] of [['2026-03-08', '02:30', 'America/New_York'], ['2026-11-01', '01:30', 'America/New_York'], ['2026-12-31', '23:59', TZ]]) {
      assert.equal(m.localToUtcMs(d, t, z), server.localToUtcMs(d, t, z));
    }
    assert.equal(m.zoneLabel(TZ), 'IST');
    assert.equal(m.resolveTimeZone('Asia/Calcutta'), TZ);
  });
  it('recurring occurrences and evergreen slots match the server', () => {
    const rules = [
      { freq: 'weekly', interval: 1, weekdays: [2, 4], time: '09:00', start_date: '2026-11-23' },
      { freq: 'daily', interval: 3, time: '07:15', start_date: '2026-11-20', until: '2026-12-10' },
      { freq: 'monthly', interval: 1, time: '12:00', start_date: '2027-01-31', count: 4 },
    ];
    for (const r of rules) {
      const a = m.normalizeRecurrence(r);
      assert.deepEqual(a, server.normalizeRecurrence(r));
      let t1 = Date.parse('2026-11-22T00:00:00Z');
      let t2 = t1;
      for (let i = 0; i < 6; i++) {
        t1 = t1 === null ? null : m.nextOccurrence(a, t1, TZ);
        t2 = t2 === null ? null : server.nextOccurrence(a, t2, TZ);
        assert.equal(t1, t2);
      }
      assert.equal(m.describeRecurrence(a), server.describeRecurrence(a));
    }
    assert.deepEqual(m.upcomingOccurrences(m.normalizeRecurrence(rules[0]), Date.parse('2026-11-22T00:00:00Z'), TZ, 2).map((t) => new Date(t).toISOString()), ['2026-11-24T03:30:00.000Z', '2026-11-26T03:30:00.000Z']);
    const slots = m.normalizeSlots([{ day: 1, time: '18:00' }, { day: 5, time: '9:05' }]);
    assert.deepEqual(slots, server.normalizeSlots([{ day: 1, time: '18:00' }, { day: 5, time: '9:05' }]));
    const after = m.localToUtcMs('2026-11-23', '18:01', TZ);
    assert.equal(m.nextSlotMs(slots, after, TZ), server.nextSlotMs(slots, after, TZ));
    assert.equal(new Date(m.nextSlotMs(slots, after, TZ)).toISOString(), '2026-11-27T03:35:00.000Z');
  });
});

describe('Bulk CSV', () => {
  const NOW = m.localToUtcMs('2026-11-23', '10:00', TZ);
  it('the template parses and validates for the chosen accounts', () => {
    const table = m.parseCsv(m.csvTemplate(TZ, NOW));
    assert.deepEqual(table[0], m.CSV_COLUMNS);
    const r = m.validateCsvRows(table, { tz: TZ, now: NOW, networks: ['facebook', 'linkedin'] });
    assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
    assert.equal(r.rows.length, 2);
    assert.deepEqual(r.rows[1].networks, ['facebook'], 'the networks column limits a row to some of the accounts');
  });
  it('reports each bad row with its spreadsheet line, the same as the server', () => {
    const csv = 'date,time,content,media_urls\n2026-11-24,9:30 AM,"Quoted, with comma",\n2026-11-20,09:00,past,\n2026-11-24,9:61,bad time,\n2026-11-24,10:00,x,http://insecure.example.com/a.jpg\n';
    const table = m.parseCsv(csv);
    assert.equal(table[1][2], 'Quoted, with comma');
    const mine = m.validateCsvRows(table, { tz: TZ, now: NOW, networks: ['bluesky'] });
    const theirs = server.validateCsvRows(table, { tz: TZ, now: NOW, networks: ['bluesky'] });
    assert.deepEqual(mine.errors, theirs.errors);
    assert.deepEqual(mine.errors.map((e) => e.line), [3, 4, 5]);
    assert.equal(mine.rows[0].scheduled_ms, theirs.rows[0].scheduled_ms);
    assert.equal(new Date(mine.rows[0].scheduled_ms).toISOString(), '2026-11-24T04:00:00.000Z');
  });
});

describe('calendar model', () => {
  const NOW = Date.parse('2026-11-23T06:00:00Z'); // Monday 11:30 IST
  const posts = [
    { id: 'a', status: 'scheduled', scheduled_ms: Date.parse('2026-11-24T20:00:00Z'), text: 'Late UTC, next day IST' },
    { id: 'b', status: 'published', scheduled_ms: Date.parse('2026-11-24T05:00:00Z'), text: 'Morning', targets: { x: { network: 'facebook', status: 'published' }, y: { network: 'linkedin', status: 'published' } } },
    { id: 'c', status: 'draft', scheduled_ms: null, created_at: '2026-11-22T10:00:00Z', text: '' , media: [{ url: 'https://x.example.com/v.mp4', name: 'promo.mp4' }] },
    { id: 'd', status: 'failed', scheduled_ms: Date.parse('2026-11-20T05:00:00Z'), text: 'Broken', failed_count: 1 },
    { id: 'e', status: 'partial', scheduled_ms: Date.parse('2026-11-21T05:00:00Z'), text: 'Half', failed_count: 1 },
    { id: 'q', status: 'queued', category_id: 'cat', text: 'Library item' },
    { id: 'r', status: 'recurring', recurrence: m.normalizeRecurrence({ freq: 'weekly', interval: 1, weekdays: [3], time: '09:00', start_date: '2026-11-23' }), recurrence_next_ms: Date.parse('2026-11-25T03:30:00Z'), occurrences_created: 0, text: 'Weekly' },
  ];
  it('a month grid in IST covers whole weeks and marks today', () => {
    const g = m.monthGrid(2026, 11, TZ, NOW);
    assert.equal(g.length, 35, 'November 2026 starts on a Sunday: 5 weeks');
    assert.equal(g[0].key, '2026-11-01');
    assert.equal(g.find((c) => c.isToday).key, '2026-11-23');
    assert.equal(m.monthGrid(2027, 1, TZ, NOW).length, 42);
  });
  it('the week view starts on Sunday', () => {
    const w = m.weekDays(NOW, TZ, NOW);
    assert.deepEqual(w.map((d) => d.key), ['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28']);
  });
  it('posts land on their IST day', () => {
    const byDay = m.groupByDay(posts.filter((p) => p.status !== 'recurring'), TZ);
    assert.deepEqual(byDay.get('2026-11-25').map((p) => p.id), ['a'], '20:00 UTC is 01:30 IST the next day');
    assert.deepEqual(byDay.get('2026-11-24').map((p) => p.id), ['b']);
    assert.deepEqual(byDay.get('2026-11-22').map((p) => p.id), ['c'], 'an unscheduled draft sits on the day it was written');
  });
  it('status tabs: library items stay out; partial posts are under Published and Failed', () => {
    assert.deepEqual(m.postsForTab(posts, 'drafts').map((p) => p.id), ['c']);
    assert.deepEqual(m.postsForTab(posts, 'scheduled').map((p) => p.id), ['a', 'r']);
    assert.deepEqual(m.postsForTab(posts, 'published').map((p) => p.id), ['b', 'e']);
    assert.deepEqual(m.postsForTab(posts, 'failed').map((p) => p.id), ['d', 'e']);
    assert.ok(!m.postsForTab(posts, 'all').some((p) => p.id === 'q'));
    assert.deepEqual(m.tabCounts(posts), { all: 6, drafts: 1, scheduled: 2, published: 2, failed: 2 });
  });
  it('a recurring series shows its upcoming occurrences in the visible range', () => {
    const from = m.localToUtcMs('2026-11-22', '00:00', TZ);
    const ghosts = m.recurringGhosts(posts, from, from + 14 * 86400000, TZ);
    assert.deepEqual(ghosts.map((g) => new Date(g.scheduled_ms).toISOString()), ['2026-11-25T03:30:00.000Z', '2026-12-02T03:30:00.000Z']);
    assert.ok(ghosts.every((g) => g.ghost && g.series_id === 'r'));
  });
  it('list titles and networks', () => {
    assert.equal(m.postTitle(posts[2]), 'promo.mp4');
    assert.equal(m.postTitle({ text: 'x'.repeat(200) }).length, 90);
    assert.deepEqual(m.postNetworks(posts[1]), ['facebook', 'linkedin']);
  });
});

describe('client invite page', () => {
  it('is a visitor page (no CRM login) and its token never reaches error reports', () => {
    assert.ok(isVisitorPath('/social-connect/AbCdEf0123456789AbCdEf0123456789AbCdEf01234'));
    assert.equal(redactPath('/social-connect/short-token'), '/social-connect/[redacted]');
  });
});
