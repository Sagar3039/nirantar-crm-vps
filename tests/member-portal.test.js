/**
 * Member portal (/portal/:accountId): the pure helpers behind the course player and sign-in, plus static guards
 *  - the portal signs members in on its own Firebase app, never the staff one (src/lib/firebase.js)
 *  - lesson HTML is never rendered raw; links and files must be http(s)
 *  - firebase.json forbids framing the portal on other sites
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  safeHref,
  safePayHref,
  parsePortalUrlState,
  portalSearch,
  normalizeEmail,
  isValidEmail,
  errorCode,
  cleanErrorMessage,
  portalErrorFrom,
  shouldRefreshToken,
  isTransientError,
  isNoMemberError,
  flattenCourse,
  groupLessons,
  orderedLessons,
  isLessonOpen,
  defaultLessonId,
  nextUnlockedLessonId,
  progressOf,
  applyLessonResult,
  formatUnlockDate,
  safeFiles,
  cooldownSecondsLeft,
  paidOffersOf,
} from '../src/pages/portal/portalModel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const L = (id, extra = {}) => ({ id, title: id.toUpperCase(), type: 'text', unlocked: true, ...extra });

describe('member portal: safe links', () => {
  it('safeHref keeps http(s) and rejects everything else', () => {
    assert.equal(safeHref('https://example.com/a.pdf'), 'https://example.com/a.pdf');
    assert.equal(safeHref('  http://example.com  '), 'http://example.com/');
    for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x', '//evil.com/x', '/relative', 'ftp://x.com/f', 'mailto:a@b.co', '', null, undefined, 42, {}]) {
      assert.equal(safeHref(bad), null, String(bad));
    }
  });

  it('safePayHref allows this app\'s /pay/ paths and http(s) only', () => {
    assert.equal(safePayHref('/pay/link/abc_123'), '/pay/link/abc_123');
    assert.equal(safePayHref('https://pay.example.com/x'), 'https://pay.example.com/x');
    for (const bad of ['//evil.com/pay/x', '/pay/../admin', '/pay/link/a?x=<script>', '/account/x', 'javascript:alert(1)', '']) {
      assert.equal(safePayHref(bad), null, bad);
    }
  });

  it('safeFiles drops attachments without an http(s) URL', () => {
    assert.deepEqual(safeFiles([{ name: 'Guide', url: 'https://x.com/g.pdf' }, { name: 'Bad', url: 'javascript:alert(1)' }, { url: 'http://x.com/n' }, null]), [
      { name: 'Guide', href: 'https://x.com/g.pdf' },
      { name: 'File', href: 'http://x.com/n' },
    ]);
    assert.deepEqual(safeFiles(undefined), []);
  });
});

describe('member portal: URL state', () => {
  it('parses ?course=&lesson= and ignores malformed ids', () => {
    assert.deepEqual(parsePortalUrlState('?course=c1&lesson=l_2'), { courseId: 'c1', lessonId: 'l_2' });
    assert.deepEqual(parsePortalUrlState(new URLSearchParams('course=c1')), { courseId: 'c1', lessonId: null });
    assert.deepEqual(parsePortalUrlState(''), { courseId: null, lessonId: null });
    assert.deepEqual(parsePortalUrlState('?lesson=l1'), { courseId: null, lessonId: null }, 'a lesson needs a course');
    assert.deepEqual(parsePortalUrlState('?course=a/b&lesson=x'), { courseId: null, lessonId: null });
    assert.deepEqual(parsePortalUrlState('?course=c1&lesson=<x>'), { courseId: 'c1', lessonId: null });
    assert.deepEqual(parsePortalUrlState(`?course=${'a'.repeat(129)}`), { courseId: null, lessonId: null });
  });

  it('portalSearch round-trips through parsePortalUrlState', () => {
    assert.equal(portalSearch({}), '');
    assert.equal(portalSearch({ lessonId: 'l1' }), '');
    assert.equal(portalSearch({ courseId: 'c1' }), '?course=c1');
    assert.equal(portalSearch({ courseId: 'c1', lessonId: 'l1' }), '?course=c1&lesson=l1');
    const state = { courseId: 'C-9', lessonId: 'L_7' };
    assert.deepEqual(parsePortalUrlState(portalSearch(state)), state);
    // The sign-in link's own parameters are dropped, the place in the course is kept.
    assert.deepEqual(parsePortalUrlState('?course=c1&lesson=l1&apiKey=k&oobCode=o&mode=signIn&lang=en'), { courseId: 'c1', lessonId: 'l1' });
  });
});

describe('member portal: lessons', () => {
  const modules = [{ id: 'm1', title: 'Intro' }, { id: 'm2', title: 'Deep Dive' }];
  const lessons = [
    L('a', { module_id: 'm1' }),
    L('b', { module_id: 'm1', unlocked: false, unlocks_at: '2027-03-03T12:00:00.000Z' }),
    L('c', { module_id: 'm2' }),
    L('d', { module_id: 'gone' }),
  ];

  it('groups lessons by module and puts orphans last', () => {
    const groups = groupLessons(modules, lessons);
    assert.deepEqual(groups.map((g) => [g.id, g.lessons.map((l) => l.id)]), [['m1', ['a', 'b']], ['m2', ['c']], ['_loose', ['d']]]);
    assert.deepEqual(orderedLessons(modules, lessons).map((l) => l.id), ['a', 'b', 'c', 'd']);
    assert.deepEqual(groupLessons(undefined, undefined), []);
  });

  it('flattenCourse turns the session shape into the player shape', () => {
    const course = { id: 'c1', modules: [{ id: 'm1', title: 'Intro', lessons: [L('a'), L('b')] }, { id: '_other', title: 'More lessons', lessons: [L('z')] }] };
    const flat = flattenCourse(course);
    assert.deepEqual(flat.modules, [{ id: 'm1', title: 'Intro' }, { id: '_other', title: 'More lessons' }]);
    assert.deepEqual(flat.lessons.map((l) => [l.id, l.module_id]), [['a', 'm1'], ['b', 'm1'], ['z', '_other']]);
    assert.deepEqual(flattenCourse(null), { modules: [], lessons: [] });
  });

  it('locked lessons stay closed for members and open in a staff preview', () => {
    assert.equal(isLessonOpen(lessons[1]), false);
    assert.equal(isLessonOpen(lessons[1], true), true);
    assert.equal(isLessonOpen({ id: 'raw' }), true, 'a lesson with no unlocked flag (staff data) is open');
    assert.equal(isLessonOpen(null), false);
  });

  it('nextUnlockedLessonId skips drip-locked lessons', () => {
    const ordered = orderedLessons(modules, lessons);
    assert.equal(nextUnlockedLessonId(ordered, 'a'), 'c');
    assert.equal(nextUnlockedLessonId(ordered, 'a', true), 'b');
    assert.equal(nextUnlockedLessonId(ordered, 'c'), 'd');
    assert.equal(nextUnlockedLessonId(ordered, 'd'), null);
    assert.equal(nextUnlockedLessonId(ordered, 'missing'), null);
    assert.equal(nextUnlockedLessonId([L('x'), L('y', { unlocked: false })], 'x'), null);
  });

  it('defaultLessonId opens the first open lesson not done yet', () => {
    const ordered = orderedLessons(modules, lessons);
    assert.equal(defaultLessonId(ordered, new Set()), 'a');
    assert.equal(defaultLessonId(ordered, new Set(['a'])), 'c');
    assert.equal(defaultLessonId(ordered, new Set(['a', 'c', 'd'])), 'a', 'all done: back to the first');
    assert.equal(defaultLessonId([L('x', { unlocked: false })], new Set()), 'x');
    assert.equal(defaultLessonId([], new Set()), null);
  });

  it('progressOf matches the server rounding', () => {
    assert.deepEqual(progressOf([L('a'), L('b'), L('c')], new Set(['a'])), { done: 1, total: 3, pct: 33 });
    assert.deepEqual(progressOf([L('a'), L('b'), L('c')], new Set(['a', 'b'])), { done: 2, total: 3, pct: 67 });
    assert.deepEqual(progressOf([], new Set()), { done: 0, total: 0, pct: 0 });
    assert.deepEqual(progressOf([L('a'), L('a')], new Set(['a', 'zzz'])), { done: 1, total: 1, pct: 100 });
  });

  it('applyLessonResult updates the lesson and the course percentage in place', () => {
    const session = {
      member: { id: 'm' },
      courses: [
        { id: 'c1', progress: 0, modules: [{ id: 'm1', lessons: [L('a', { completed: false }), L('b', { completed: false })] }] },
        { id: 'c2', progress: 50, modules: [{ id: 'm9', lessons: [L('x', { completed: true }), L('y', { completed: false })] }] },
      ],
    };
    const next = applyLessonResult(session, 'a', { completed: true, course_progress: { done: 1, total: 2, pct: 50 } });
    assert.equal(next.courses[0].modules[0].lessons[0].completed, true);
    assert.equal(next.courses[0].progress, 50);
    assert.equal(next.courses[1], session.courses[1], 'other courses untouched');
    assert.equal(session.courses[0].modules[0].lessons[0].completed, false, 'input not mutated');

    // An older server answers without course_progress: work it out from the lessons.
    const undone = applyLessonResult(session, 'x', { completed: false });
    assert.equal(undone.courses[1].progress, 0);
    assert.equal(applyLessonResult(null, 'a', { completed: true }), null);
  });
});

describe('member portal: sign-in and errors', () => {
  it('normalizes and validates emails', () => {
    assert.equal(normalizeEmail('  Ann@Example.COM '), 'ann@example.com');
    assert.ok(isValidEmail('ann@example.com'));
    for (const bad of ['', 'ann', 'ann@', 'ann@example', 'a b@example.com', null]) assert.equal(isValidEmail(bad), false, String(bad));
  });

  it('resend cooldown counts down from 60 seconds', () => {
    assert.equal(cooldownSecondsLeft(null, 1000), 0);
    assert.equal(cooldownSecondsLeft(1000, 1000), 60);
    assert.equal(cooldownSecondsLeft(1000, 1000 + 59_001), 1);
    assert.equal(cooldownSecondsLeft(1000, 1000 + 60_000), 0);
    assert.equal(cooldownSecondsLeft(1000, 999_999), 0);
  });

  it('only stale-token errors trigger a token refresh; only network blips are retried', () => {
    assert.equal(errorCode({ code: 'functions/failed-precondition' }), 'failed-precondition');
    assert.equal(errorCode({ code: 'auth/invalid-email' }), 'auth/invalid-email');
    assert.ok(shouldRefreshToken('unauthenticated'));
    assert.ok(shouldRefreshToken('failed-precondition'));
    assert.equal(shouldRefreshToken('permission-denied'), false);
    assert.equal(shouldRefreshToken(''), false);
    for (const c of ['internal', 'unavailable', 'deadline-exceeded']) assert.ok(isTransientError(c), c);
    for (const c of ['permission-denied', 'not-found', 'invalid-argument', 'failed-precondition']) assert.equal(isTransientError(c), false, c);
  });

  it('error messages read well', () => {
    // The server marks claim errors with a "refresh_token:" prefix; it must not leak to the member.
    const stale = portalErrorFrom({ code: 'functions/failed-precondition', message: 'refresh_token: your access was just granted. Reload the page.' });
    assert.equal(stale.code, 'failed-precondition');
    assert.equal(stale.message, 'Your access was just granted. Reload the page.');
    assert.match(portalErrorFrom({ code: 'functions/internal', message: 'internal' }).message, /connection/);
    assert.match(portalErrorFrom({ code: 'functions/deadline-exceeded', message: 'deadline-exceeded' }).message, /too long/);
    assert.equal(portalErrorFrom({ code: 'functions/permission-denied', message: 'No membership found for this email.' }).message, 'No membership found for this email.');
    assert.equal(cleanErrorMessage('FirebaseError: something broke (functions/internal).'), 'Something broke');
    assert.equal(cleanErrorMessage(''), 'Something went wrong. Try again.');
    assert.ok(isNoMemberError({ code: 'functions/permission-denied' }));
    assert.ok(isNoMemberError({ code: 'permission-denied' }));
    assert.ok(isNoMemberError({ message: 'No membership found for this email.' }));
    assert.equal(isNoMemberError({ code: 'internal', message: 'boom' }), false);
  });

  it('formats unlock dates', () => {
    const now = new Date('2027-01-10T00:00:00Z');
    assert.equal(formatUnlockDate('2027-03-03T12:00:00.000Z', { locale: 'en-US' }), 'March 3, 2027');
    assert.equal(formatUnlockDate('2027-03-03T12:00:00.000Z', { short: true, locale: 'en-US', now }), 'Mar 3');
    assert.equal(formatUnlockDate('2028-03-03T12:00:00.000Z', { short: true, locale: 'en-US', now }), 'Mar 3, 2028');
    assert.equal(formatUnlockDate('not a date'), '');
    assert.equal(formatUnlockDate(undefined), '');
  });
});

describe('member portal: offers', () => {
  it('lists paid offers that carry a safe checkout link, once each', () => {
    const info = {
      free_offers: [{ id: 'f1', name: 'Free' }],
      paid_offers: [
        { id: 'p1', name: 'Pro', description: 'All courses', pay_url: '/pay/link/tok1', price: 49, currency: 'usd' },
        { id: 'p2', name: 'Shady', pay_url: 'javascript:alert(1)' },
        { id: 'p3', name: 'Label', pay_url: '/pay/link/tok3', price_label: '$9 / month' },
      ],
      offers: [{ id: 'p1', name: 'Dup', pay_url: '/pay/link/tok1' }, { id: 'f2', name: 'Free', price_type: 'free' }],
    };
    const paid = paidOffersOf(info);
    assert.deepEqual(paid.map((o) => [o.id, o.href]), [['p1', '/pay/link/tok1'], ['p3', '/pay/link/tok3']]);
    assert.match(paid[0].price, /49/);
    assert.equal(paid[1].price, '$9 / month');
    assert.deepEqual(paidOffersOf(null), []);
    assert.deepEqual(paidOffersOf({ free_offers: [] }), []);
  });
});

describe('member portal: static guards', () => {
  const portal = read('src/pages/portal/MemberPortal.jsx');
  const player = read('src/pages/portal/CoursePlayer.jsx');
  const portalFirebase = read('src/lib/portalFirebase.js');

  it('signs members in on the portal\'s own Firebase app, never the staff one', () => {
    assert.match(portalFirebase, /initializeApp\(firebaseConfig,\s*APP_NAME\)/);
    assert.match(portalFirebase, /APP_NAME = "member-portal"/);
    assert.match(portalFirebase, /getAuth\(app\)/);
    assert.doesNotMatch(portalFirebase, /firebase\/functions/, 'Firebase-zero: portal calls go to the VPS');
    assert.doesNotMatch(portal, /from\s+["']@\/lib\/firebase["']/, 'MemberPortal must not import the staff auth / functions');
    assert.doesNotMatch(portal, /from\s+["']@\/lib\/callable["']/, 'callable.js routes through the staff app');
    assert.match(portal, /from\s+["']@\/lib\/portalFirebase["']/);
    for (const fn of ['signInWithEmailLink', 'sendSignInLinkToEmail', 'signOut', 'onAuthStateChanged', 'isSignInWithEmailLink']) {
      for (const m of portal.matchAll(new RegExp(`${fn}\\(([^,)]+)`, 'g'))) assert.equal(m[1].trim(), 'portalAuth', `${fn} must use portalAuth`);
    }
  });

  it('no forced token refresh on every load', () => {
    assert.doesNotMatch(portal, /getIdToken\(true\)/);
    // The one forced refresh lives in portalCall, behind shouldRefreshToken.
    assert.match(portalFirebase, /shouldRefreshToken\(code\) && user[\s\S]{0,80}getIdToken\(true\)/);
  });

  it('a free offer that already emailed a link does not send a second one', () => {
    assert.match(portal, /welcome_sent\)\s*markSent\(address\);\s*else await sendLink\(address\)/);
  });

  it('lesson bodies never render raw HTML; links open safely', () => {
    assert.doesNotMatch(player, /dangerouslySetInnerHTML|rehype-raw/);
    assert.match(player, /skipHtml/);
    assert.match(player, /body_format !== "markdown"/);
    for (const m of player.matchAll(/target="_blank"[^>]*/g)) assert.match(m[0], /rel="noopener noreferrer"/);
    assert.doesNotMatch(portal, /dangerouslySetInnerHTML/);
  });

  it('course cards put no block content inside a <button>', () => {
    for (const m of portal.matchAll(/<button[\s\S]*?<\/button>/g)) assert.doesNotMatch(m[0], /<(p|div|h\d)\b/);
    for (const m of player.matchAll(/<button[\s\S]*?<\/button>/g)) assert.doesNotMatch(m[0], /<(p|div|h\d)\b/);
  });

  it('firebase.json forbids framing the portal on other sites', () => {
    const hosting = JSON.parse(read('firebase.json')).hosting;
    const rule = hosting.headers.find((h) => h.source === '/portal/**');
    assert.ok(rule, 'a /portal/** header rule');
    const get = (k) => rule.headers.find((h) => h.key === k)?.value;
    assert.equal(get('X-Frame-Options'), 'SAMEORIGIN');
    assert.equal(get('Content-Security-Policy'), "frame-ancestors 'self'");
  });
});
