// Run with: node --test tests/notifications-center.test.js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALERT_LIMITS, DEFAULT_ALERT_PREFS, EMPTY_ALERT_STATE, NOTIFICATION_CATEGORIES, categoryOf, claimIds, compareNewestFirst,
  createArrivalTracker, filterNotifications, groupByDay, mergeLiveWindow, mergePages, notificationsPathFor, parseAlertPrefs,
  patchRead, planAlerts, readAlertPrefs, safeLink, screenOwnsTitleCount, sortNewestFirst, staffPrefOn, stripUnreadPrefix,
  withUnreadPrefix, writeAlertPrefs, writeFailureMessage,
} from '../src/components/notifications/notificationUtils.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const iso = (ms) => new Date(ms).toISOString();

const ALL_TYPES = [
  'new_lead', 'new_deal', 'deal_assigned', 'appointment_booked', 'appointment_cancelled', 'task_assigned', 'client_reply',
  'document', 'form_submitted', 'payment_received', 'payment_failed', 'review_received', 'missed_call', 'subaccount_created',
  'access_request', 'access_request_resolved', 'workflow', 'suggestion_update', 'suggestion_answer', 'suggestion_new',
  'support_reply', 'support_status', 'support_new',
];

describe('notification types and filters', () => {
  it('maps every known type to its filter chip, unknown ones by prefix, the rest to "other"', () => {
    assert.equal(categoryOf('new_lead'), 'leads');
    assert.equal(categoryOf('form_submitted'), 'leads');
    assert.equal(categoryOf('client_reply'), 'messages');
    assert.equal(categoryOf('missed_call'), 'messages');
    assert.equal(categoryOf('appointment_cancelled'), 'appointments');
    assert.equal(categoryOf('task_assigned'), 'tasks');
    assert.equal(categoryOf('deal_assigned'), 'opportunities');
    assert.equal(categoryOf('document'), 'documents');
    assert.equal(categoryOf('document_signed'), 'documents');
    assert.equal(categoryOf('payment_failed'), 'payments');
    assert.equal(categoryOf('access_request_resolved'), 'access');
    assert.equal(categoryOf('suggestion_answer'), 'suggestions');
    assert.equal(categoryOf('support_reply'), 'support');
    assert.equal(categoryOf('bulk_action'), 'bulk');
    assert.equal(categoryOf('review_received'), 'other');
    assert.equal(categoryOf('subaccount_created'), 'other');
    assert.equal(categoryOf('workflow'), 'other');
    assert.equal(categoryOf(undefined), 'other');
    assert.deepEqual(NOTIFICATION_CATEGORIES.map((c) => c.label), [
      'Leads', 'Messages', 'Appointments', 'Tasks', 'Opportunities', 'Documents', 'Payments', 'Access requests', 'Suggestions', 'Support', 'Bulk actions', 'Other',
    ]);
  });

  it('filters loaded notifications by unread and category', () => {
    const list = [
      { id: 'a', type: 'new_lead', read: false },
      { id: 'b', type: 'new_lead', read: true },
      { id: 'c', type: 'payment_received', read: false },
      { id: 'd', type: 'mystery', read: false },
    ];
    assert.deepEqual(filterNotifications(list).map((n) => n.id), ['a', 'b', 'c', 'd']);
    assert.deepEqual(filterNotifications(list, { unreadOnly: true }).map((n) => n.id), ['a', 'c', 'd']);
    assert.deepEqual(filterNotifications(list, { category: 'leads' }).map((n) => n.id), ['a', 'b']);
    assert.deepEqual(filterNotifications(list, { unreadOnly: true, category: 'leads' }).map((n) => n.id), ['a']);
    assert.deepEqual(filterNotifications(list, { category: 'other' }).map((n) => n.id), ['d']);
  });

  it('every type has an icon, and a generic bell covers unknown ones', () => {
    const src = read('src/components/notifications/NotificationIcon.jsx');
    for (const t of ALL_TYPES) assert.match(src, new RegExp(`\\b${t}: \\w+,`), `no icon for ${t}`);
    assert.match(src, /\|\| Bell;/);
  });
});

describe('notification day groups', () => {
  const now = new Date(2026, 10, 18, 15, 0, 0).getTime(); // local time
  const list = [
    { id: 'today', created_at: iso(new Date(2026, 10, 18, 9, 0).getTime()) },
    { id: 'midnight', created_at: iso(new Date(2026, 10, 18, 0, 0).getTime()) },
    { id: 'yesterday', created_at: iso(new Date(2026, 10, 17, 23, 59).getTime()) },
    { id: 'old', created_at: iso(new Date(2026, 9, 1, 12, 0).getTime()) },
  ];

  it('bell: Today / Earlier, empty groups left out', () => {
    const g = groupByDay(list, now);
    assert.deepEqual(g.map((x) => [x.label, x.items.map((n) => n.id)]), [['Today', ['today', 'midnight']], ['Earlier', ['yesterday', 'old']]]);
    assert.deepEqual(groupByDay([list[3]], now).map((x) => x.label), ['Earlier']);
    assert.deepEqual(groupByDay([], now), []);
  });

  it('page: Today / Yesterday / Earlier', () => {
    const g = groupByDay(list, now, { yesterday: true });
    assert.deepEqual(g.map((x) => [x.key, x.items.map((n) => n.id)]), [['today', ['today', 'midnight']], ['yesterday', ['yesterday']], ['earlier', ['old']]]);
  });
});

describe('notification pages and the live first page', () => {
  const at = (i) => iso(Date.parse('2026-11-18T12:00:00Z') - i * 60_000); // i minutes ago
  const page = (from, to) => Array.from({ length: to - from }, (_, k) => ({ id: `n${from + k}`, created_at: at(from + k), read: false }));

  it('merges older pages without duplicates, newest first', () => {
    const merged = mergePages(page(0, 3), [...page(2, 5)]);
    assert.deepEqual(merged.map((n) => n.id), ['n0', 'n1', 'n2', 'n3', 'n4']);
  });

  it('keeps a doc that newer arrivals pushed out of a full window', () => {
    const loaded = page(0, 3); // window of 3: n0..n2
    const win = [{ id: 'new', created_at: at(-1), read: false }, ...page(0, 2)]; // n2 pushed out
    const out = mergeLiveWindow(loaded, win, [page(2, 3)[0]], 3);
    assert.deepEqual(out.map((n) => n.id), ['new', 'n0', 'n1', 'n2']);
  });

  it('drops a doc removed from inside the window (deleted / read on the Unread query)', () => {
    const loaded = [...page(0, 3), ...page(3, 6)]; // live window n0..n2 plus an older page
    const win = [page(0, 1)[0], page(2, 3)[0], page(3, 4)[0]]; // n1 deleted, n3 slid into the window
    const out = mergeLiveWindow(loaded, win, [page(1, 2)[0]], 3);
    assert.deepEqual(out.map((n) => n.id), ['n0', 'n2', 'n3', 'n4', 'n5']);
    // A window that is not full: anything removed is gone.
    assert.deepEqual(mergeLiveWindow(page(0, 2), page(0, 1), page(1, 2), 30).map((n) => n.id), ['n0']);
  });

  it('ties on created_at follow Firestore (document id, descending) so equal timestamps are not dropped', () => {
    const t = at(10);
    const tie = (id) => ({ id, created_at: t, read: false });
    assert.deepEqual(sortNewestFirst([tie('a'), tie('c'), tie('b')]).map((n) => n.id), ['c', 'b', 'a']);
    assert.ok(compareNewestFirst(tie('c'), tie('a')) < 0);
    // Window of 2 = [c, b]; "a" (same time, sorts after b) was pushed out, not deleted: keep it.
    assert.deepEqual(mergeLiveWindow([tie('c'), tie('b'), tie('a')], [tie('c'), tie('b')], [tie('a')], 2).map((n) => n.id), ['c', 'b', 'a']);
    // Window of 2 = [c, a]; "b" sorts before the last doc "a", so it left from inside: really gone.
    assert.deepEqual(mergeLiveWindow([tie('c'), tie('b'), tie('a')], [tie('c'), tie('a')], [tie('b')], 2).map((n) => n.id), ['c', 'a']);
  });

  it('patchRead flips only the given ids', () => {
    const out = patchRead([{ id: 'a', read: false }, { id: 'b', read: false }], ['b'], true);
    assert.equal(out[0].read, false);
    assert.equal(out[1].read, true);
    assert.ok(out[1].read_at);
    assert.equal(patchRead(out, ['b'], false)[1].read_at, null);
  });
});

describe('live arrivals', () => {
  const t0 = Date.parse('2026-11-18T12:00:00Z');
  const n = (id, minutes, extra = {}) => ({ id, created_at: iso(t0 + minutes * 60_000), read: false, ...extra });

  it('the first list is the baseline; later unread, unseen, recent docs are announced once', () => {
    const tracker = createArrivalTracker();
    assert.equal(tracker.started, false);
    assert.deepEqual(tracker.take([n('a', 0), n('b', -5)]), []);
    assert.equal(tracker.started, true);
    const fresh = tracker.take([n('c', 1), n('d', 2), n('a', 0), n('b', -5)]);
    assert.deepEqual(fresh.map((x) => x.id), ['d', 'c']);
    assert.deepEqual(tracker.take([n('d', 2), n('c', 1)]), [], 'never twice');
  });

  it('ignores read docs', () => {
    const tracker = createArrivalTracker();
    tracker.take([n('a', 0)]);
    assert.deepEqual(tracker.take([n('a', 0), n('r', 3, { read: true })]), []);
  });

  it('a full window: an older doc sliding up after a delete is not new, a newer one is', () => {
    const tracker = createArrivalTracker({ windowSize: 3 });
    tracker.take([n('a', 0), n('b', -1), n('c', -2)]); // full, last = c
    // b deleted -> d (older than c) slides in: not announced.
    assert.deepEqual(tracker.take([n('a', 0), n('c', -2), n('d', -3)]), []);
    // A real arrival pushes d out.
    assert.deepEqual(tracker.take([n('new', 5), n('a', 0), n('c', -2)]).map((x) => x.id), ['new']);
    // Later another delete slides an old doc in: still not new.
    assert.deepEqual(tracker.take([n('new', 5), n('a', 0), n('e', -30)]), []);
    // A newer arrival hours after the first load is still announced.
    assert.deepEqual(tracker.take([n('later', 240), n('new', 5), n('a', 0)]).map((x) => x.id), ['later']);
  });

  it('a local delete shrinks the window before the server refills it with an older doc: still not new', () => {
    const tracker = createArrivalTracker({ windowSize: 3 });
    tracker.take([n('a', 0), n('b', -1), n('c', -2)]);
    assert.deepEqual(tracker.take([n('a', 0), n('c', -2)]), []); // pending delete of b (cache: 2 docs)
    assert.deepEqual(tracker.take([n('a', 0), n('c', -2), n('d', -3)]), []); // server refill
    assert.deepEqual(tracker.take([n('x', 1), n('a', 0), n('c', -2)]).map((m) => m.id), ['x']);
  });

  it('a window that was not full held everything: any unseen unread doc is new', () => {
    const tracker = createArrivalTracker({ windowSize: 30 });
    tracker.take([n('a', 0)]);
    assert.deepEqual(tracker.take([n('a', 0), n('late-write', -90)]).map((x) => x.id), ['late-write']);
  });

  it('an empty first load announces whatever arrives next', () => {
    const tracker = createArrivalTracker();
    tracker.take([]);
    assert.deepEqual(tracker.take([n('x', 0)]).map((x) => x.id), ['x']);
  });
});

describe('alert pacing and tabs', () => {
  const T = 1_000_000;

  it('a burst: 3 toasts + one summary, then later groups only grow the summary until the window passes', () => {
    let p = planAlerts(8, EMPTY_ALERT_STATE, T);
    assert.equal(p.toasts, 3);
    assert.equal(p.summaryCount, 5);
    p = planAlerts(2, p.state, T + 2000);
    assert.equal(p.toasts, 0);
    assert.equal(p.summaryCount, 7, 'same running summary toast');
    p = planAlerts(1, p.state, T + 2000 + ALERT_LIMITS.windowMs);
    assert.equal(p.toasts, 1);
    assert.equal(p.summaryCount, 0);
  });

  it('chime at most once per gap; nothing when the channel is off', () => {
    let p = planAlerts(1, EMPTY_ALERT_STATE, T);
    assert.equal(p.chime, true);
    p = planAlerts(1, p.state, T + 1000);
    assert.equal(p.chime, false);
    p = planAlerts(1, p.state, T + ALERT_LIMITS.chimeGapMs);
    assert.equal(p.chime, true);
    const off = planAlerts(4, EMPTY_ALERT_STATE, T, { toast: false, sound: false, desktop: false });
    assert.deepEqual([off.toasts, off.summaryCount, off.chime, off.desktop], [0, 0, false, 'none']);
  });

  it('desktop: one arrival -> single; several, or more within the window -> one running summary', () => {
    let p = planAlerts(1, EMPTY_ALERT_STATE, T);
    assert.equal(p.desktop, 'single');
    p = planAlerts(1, p.state, T + 3000);
    assert.deepEqual([p.desktop, p.desktopCount], ['summary', 2]);
    const burst = planAlerts(4, EMPTY_ALERT_STATE, T);
    assert.deepEqual([burst.desktop, burst.desktopCount], ['summary', 4]);
    const src = read('src/components/notifications/notificationAlerts.jsx');
    assert.match(src, /tag: "nirantar-summary"/);
    assert.match(src, /hasBeenActive === false\) return;/, 'no chime before the person interacted with the page');
  });

  it('only the first tab to claim an id announces it; old claims expire', () => {
    const a = claimIds({}, ['x', 'y'], T);
    assert.deepEqual(a.mine, ['x', 'y']);
    const b = claimIds(a.claims, ['y', 'z'], T + 100);
    assert.deepEqual(b.mine, ['z']);
    const c = claimIds(b.claims, ['x'], T + 11 * 60_000);
    assert.deepEqual(c.mine, ['x'], 'expired claim');
    assert.deepEqual(claimIds('garbage', ['q'], T).mine, ['q']);
  });
});

describe('notification links and write results', () => {
  const origin = 'https://app.nirantar.test';

  it('follows in-app paths only', () => {
    assert.equal(safeLink('/account/s1/contacts/c1', origin), '/account/s1/contacts/c1');
    assert.equal(safeLink('/settings?tab=staff&request=r1#x', origin), '/settings?tab=staff&request=r1#x');
    const BS = String.fromCharCode(92); // backslash
    const bad = [
      'https://evil.com', '//evil.com', `/${BS}evil.com`, `/${BS}/evil.com`, '/\t/evil.com', '/\n/evil.com', '/\tevil.com',
      ' /x', '/a b', '/x\u0000', '/x ', `/a${BS}b`, 'javascript:alert(1)', '', null, undefined,
    ];
    for (const link of bad) assert.equal(safeLink(link, origin), '', `should reject ${JSON.stringify(link)}`);
    assert.equal(safeLink('/account/s1'), '/account/s1', 'works without a window (tests / SSR)');
  });

  it('partial failures name what failed; "not switched on" only when every remove was refused', () => {
    assert.equal(writeFailureMessage({ done: ['a'], failed: [] }), '');
    assert.match(writeFailureMessage({ done: [], failed: [{ id: 'a', code: 'permission-denied' }] }, 'remove'), /isn't switched on yet/);
    assert.equal(
      writeFailureMessage({ done: ['a', 'b'], failed: [{ id: 'c', code: 'permission-denied' }] }, 'remove'),
      "Couldn't remove 1 of 3 notifications. Try again."
    );
    assert.equal(writeFailureMessage({ done: [], failed: [{ id: 'a', code: 'unavailable' }] }, 'remove'), "Couldn't remove the notification. Try again.");
    assert.equal(
      writeFailureMessage({ done: [], failed: [{ id: 'a', code: 'x' }, { id: 'b', code: 'x' }] }, 'read'),
      "Couldn't mark as read 2 of 2 notifications. Try again."
    );
  });

  it('a failed batch is retried one write at a time and "not-found" counts as done', () => {
    const api = read('src/components/notifications/notificationsApi.js');
    assert.match(api, /Promise\.allSettled\(chunk\.map\(\(id\) => singleOp/);
    assert.match(api, /if \(isNotFound\(err\)\) done\.push\(id\)/);
  });
});

describe('notification paths, title and preferences', () => {
  it('"View all" stays in the sub-account, else goes to the agency page', () => {
    assert.equal(notificationsPathFor('/account/abc123/contacts/c1'), '/account/abc123/notifications');
    assert.equal(notificationsPathFor('/account/abc123'), '/account/abc123/notifications');
    assert.equal(notificationsPathFor('/sub-accounts/abc123/config'), '/notifications');
    assert.equal(notificationsPathFor('/dashboard'), '/notifications');
    assert.equal(notificationsPathFor(''), '/notifications');
  });

  it('tab title gets an unread prefix, replaced or removed cleanly', () => {
    assert.equal(withUnreadPrefix('Nirantar', 3), '(3) Nirantar');
    assert.equal(withUnreadPrefix('(3) Nirantar', 4), '(4) Nirantar');
    assert.equal(withUnreadPrefix('(3) Nirantar', 0), 'Nirantar');
    assert.equal(withUnreadPrefix('Nirantar', 250), '(99+) Nirantar');
    assert.equal(stripUnreadPrefix('(99+) Nirantar'), 'Nirantar');
    assert.equal(stripUnreadPrefix('Nirantar (beta)'), 'Nirantar (beta)');
  });

  it('only Conversations keeps its own count in the title; branding saves the title without the prefix', () => {
    assert.equal(screenOwnsTitleCount('/account/a1/conversations'), true);
    assert.equal(screenOwnsTitleCount('/account/a1/conversations/c9'), true);
    assert.equal(screenOwnsTitleCount('/account/a1/contacts'), false);
    assert.equal(screenOwnsTitleCount('/dashboard'), false);
    const branding = read('src/components/settings/agency/useAgencyBranding.js');
    assert.match(branding, /const prev = stripUnreadPrefix\(document\.title\);/);
  });

  it('SMS alerts are locked for non-admins with a request-access button', () => {
    const prefs = read('src/components/notifications/NotificationPreferences.jsx');
    assert.match(prefs, /key: "sms"[^\n]*adminManaged: true/);
    assert.match(prefs, /requestKey="settings:my-staff"/);
    assert.match(prefs, /label="SMS alerts"/);
  });

  it('account switches follow the server defaults (everything on except SMS)', () => {
    assert.equal(staffPrefOn({}, 'email'), true);
    assert.equal(staffPrefOn(null, 'in_app'), true);
    assert.equal(staffPrefOn(undefined, 'unassigned'), true);
    assert.equal(staffPrefOn({ email: false }, 'email'), false);
    assert.equal(staffPrefOn({}, 'sms'), false);
    assert.equal(staffPrefOn({ sms: true }, 'sms'), true);
  });

  it('device alert prefs: defaults, bad JSON, and writes (memory fallback without localStorage)', () => {
    assert.deepEqual(parseAlertPrefs(null), DEFAULT_ALERT_PREFS);
    assert.deepEqual(parseAlertPrefs('{oops'), DEFAULT_ALERT_PREFS);
    assert.deepEqual(parseAlertPrefs('{"desktop":true,"toast":false}'), { toast: false, desktop: true, sound: false });
    assert.deepEqual(readAlertPrefs(), DEFAULT_ALERT_PREFS);
    const a = writeAlertPrefs({ sound: true });
    assert.deepEqual(a, { toast: true, desktop: false, sound: true });
    assert.equal(readAlertPrefs(), readAlertPrefs(), 'same object until it changes');
    writeAlertPrefs({ sound: false });
    assert.equal(readAlertPrefs().sound, false);
  });
});

describe('notification routes and writes', () => {
  it('the page is lazy-loaded and routed in the agency and the sub-account views', () => {
    const app = read('src/App.jsx');
    assert.match(app, /const Notifications = lazyWithRetry\(\(\) => import\('\.\/pages\/Notifications'\)\);/);
    const agency = app.slice(app.indexOf('<Route element={<Layout />}>'), app.indexOf('{/* Sub-account scoped routes */}'));
    assert.match(agency, /<Route path="\/notifications" element={<Notifications \/>} \/>/);
    const sub = app.slice(app.indexOf('<Route path="/account/:accountId" element={<SubAccountLayout />}>'));
    assert.match(sub.slice(0, sub.indexOf('</Route>')), /<Route path="notifications" element={<Notifications \/>} \/>/);
    assert.ok(fs.existsSync(path.join(root, 'src/pages/Notifications.jsx')));
  });

  it('the browser only ever writes read / read_at on a notification', () => {
    const api = read('src/components/notifications/notificationsApi.js');
    assert.match(api, /const data = \{ read: Boolean\(read\), read_at: read \? new Date\(\)\.toISOString\(\) : null \};/);
    const updates = api.match(/(batch\.update|updateDoc)\(.*?\)/g) || [];
    assert.deepEqual(updates, ['batch.update(ref, data)', 'updateDoc(ref, data)']);
    assert.ok(!/batch\.set\(|addDoc\(|setDoc\(/.test(api), 'notifications are created by the server only');
  });

  it('the bell keeps its default export and optional className prop (used by both layouts)', () => {
    const bell = read('src/components/notifications/NotificationBell.jsx');
    assert.match(bell, /export default function NotificationBell\(\{ className \}\)/);
  });
});
