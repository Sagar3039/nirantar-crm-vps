/**
 * Platform events, the pure rules (server/src/platformEvents/model.js) and the browser model (src/lib/platformEventsModel.js):
 * catalogue, shipped System workflows, rule validation, conditions, audience roles, merge fields, broadcasts,
 * preferences, maintenance window, and the pop-up / banner / menu-highlight choices of the app shell.
 * Run: node --test tests/platform-events-rules.test.js   (also part of `npm test`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../server/src/platformEvents/model.js';
import * as B from '../src/lib/platformEventsModel.js';

const ev = (extra = {}) => ({ id: 1, topic: 'account.invited', agency_id: 'A1', sub_account_id: 'S1', user_id: 'u9', actor: { type: 'user', id: 'boss' }, payload: { role: 'staff', trial: { days_left: 3 } }, ...extra });

describe('catalogue', () => {
  it('has every whiteboard event, with payment and subscription defined but not emitted', () => {
    const types = S.CATALOGUE.map((e) => e.type);
    for (const t of ['ticket.created', 'ticket.updated', 'ticket.resolved', 'ticket.closed', 'ticket.reopened', 'ticket.open',
      'account.invited', 'account.invitation_accepted', 'account.invitation_expired', 'account.disabled', 'account.enabled', 'trial.started', 'trial.ending', 'trial.ended',
      'payment.done', 'payment.failed', 'payment.due', 'subscription.renewed', 'subscription.cancelled', 'subscription.overdue', 'subscription.failed', 'subscription.due']) {
      assert.ok(types.includes(t), t);
    }
    assert.equal(new Set(types).size, types.length);
    for (const e of S.CATALOGUE.filter((x) => ['payment', 'subscription'].includes(x.group))) assert.equal(e.emitted, false, e.type);
    for (const e of S.CATALOGUE) {
      assert.ok(S.EVENT_GROUPS.some((g) => g.id === e.group), e.type);
      assert.ok(e.label && e.description && e.subject && e.fields.includes('recipient.first_name'), e.type);
    }
    assert.equal(S.categoryOfEvent('ticket.replied'), 'support');
    assert.equal(S.categoryOfEvent('payment.failed'), 'billing');
  });

  it('the shipped workflows are valid, cover the asked-for defaults and never duplicate a built-in email', () => {
    const keys = S.DEFAULT_RULES.map((r) => r.default_key);
    assert.deepEqual(keys.sort(), ['account_disabled', 'invite_accepted', 'invite_expiring', 'invite_sent', 'ticket_reply', 'ticket_resolved', 'trial_ending_3']);
    for (const d of S.DEFAULT_RULES) {
      const { errors } = S.validateRule(d);
      assert.deepEqual(errors, [], d.default_key);
      for (const a of d.actions) for (const f of [a.title, a.body, a.subject, a.link].flatMap((x) => S.fieldsIn(x))) {
        assert.ok(S.eventInfo(d.event_type).fields.includes(f), `${d.default_key}: {{${f}}} is not a field of ${d.event_type}`);
      }
    }
    const channels = (key) => S.DEFAULT_RULES.find((r) => r.default_key === key).actions.map((a) => a.channel);
    assert.ok(!channels('invite_sent').includes('email'), 'the invite flow already emails the invitee');
    assert.ok(!channels('ticket_reply').includes('email') && !channels('ticket_reply').includes('in_app'), 'support already emails + bells the reply');
    assert.ok(!channels('trial_ending_3').includes('email'), 'billing already emails trial notices');
  });
});

describe('rules', () => {
  it('validates: name, event, actions, channels, recipients, links, menu path, delay', () => {
    const { errors } = S.validateRule({ name: '', event_type: 'nope', actions: [], delay_minutes: -1 });
    assert.equal(errors.length, 4);
    const r2 = S.validateRule({ name: 'x', event_type: 'ticket.created', actions: [{ channel: 'email', to: ['subject'], title: 'T', body: '', link: 'javascript:alert(1)' }] });
    assert.deepEqual(r2.errors, ['Action 1: add the message.', 'Action 1: the link must be an app path (/...) or an https:// address.']);
    const r3 = S.validateRule({ name: 'x', event_type: 'ticket.created', actions: [{ channel: 'highlight', to: ['subject'], title: 'T', highlight_style: 'menu' }] });
    assert.match(r3.errors[0], /menu path/);
    const ok = S.validateRule({ name: ' ok ', event_type: 'ticket.created', delay_minutes: '90', conditions: { roles: ['staff', 'bogus'], agency_ids: ['A1', 'bad id!'], match: [{ field: 'ticket.status', op: 'in', value: ['open', 'solved'] }] },
      actions: [{ channel: 'popup', to: ['subject', 'nobody'], title: 'Hi', body: 'B', link: '{{ticket.link}}', popup_mode: 'weird' }, { id: 'a1', channel: 'in_app', to: ['actor'], title: 'x' }] });
    assert.deepEqual(ok.errors, []);
    assert.equal(ok.rule.name, 'ok');
    assert.equal(ok.rule.delay_minutes, 90);
    assert.deepEqual(ok.rule.conditions, { roles: ['staff'], agency_ids: ['A1'], match: [{ field: 'ticket.status', op: 'in', value: ['open', 'solved'] }] });
    assert.deepEqual(ok.rule.actions[0].to, ['subject']);
    assert.equal(ok.rule.actions[0].popup_mode, 'once');
    assert.notEqual(ok.rule.actions[0].id, ok.rule.actions[1].id, 'action ids stay unique');
  });

  it('conditions: agency list and payload matches', () => {
    const rule = (c) => ({ conditions: c });
    assert.equal(S.conditionsMatch(rule({}), ev()), true);
    assert.equal(S.conditionsMatch(rule({ agency_ids: ['A2'] }), ev()), false);
    assert.equal(S.conditionsMatch(rule({ match: [{ field: 'trial.days_left', op: 'eq', value: '3' }] }), ev()), true);
    assert.equal(S.conditionsMatch(rule({ match: [{ field: 'trial.days_left', op: 'eq', value: '7' }] }), ev()), false);
    assert.equal(S.conditionsMatch(rule({ match: [{ field: 'trial.days_left', op: 'lte', value: '3' }, { field: 'role', op: 'in', value: 'staff, viewer' }] }), ev()), true);
    assert.equal(S.conditionsMatch(rule({ match: [{ field: 'sub_account_id', op: 'exists' }] }), ev({ sub_account_id: null })), false);
    assert.equal(S.conditionsMatch(rule({ match: [{ field: 'role', op: 'contains', value: 'STA' }] }), ev()), true);
  });

  it('recipients: audience roles (a sub-account role counts) and "not the person who did it"', () => {
    const rule = { conditions: { roles: ['sub_account_admin'], exclude_actor: true } };
    assert.equal(S.recipientAllowed(rule, { id: 'boss', role: 'sub_account_admin' }, ev()), false, 'the actor');
    assert.equal(S.recipientAllowed(rule, { id: 'x', role: 'staff', subaccount_access: { S1: { role: 'sub_account_admin' } } }, ev()), true);
    assert.equal(S.recipientAllowed(rule, { id: 'x', role: 'staff' }, ev()), false);
    assert.equal(S.recipientAllowed(rule, { id: null, email: 'a@b.c' }, ev()), false, 'an address without a profile has no role');
    assert.equal(S.recipientAllowed({ conditions: {} }, { id: null, email: 'a@b.c' }, ev()), true);
    assert.equal(S.roleGroup({ role: 'agency_owner' }), 'agency_admin');
    assert.equal(S.roleGroup({ role: 'platformAdmin' }), 'platform_admin');
    assert.equal(S.roleGroup({ role: 'viewer' }), 'staff');
  });

  it('merge fields: values, fallbacks, nothing evaluated, objects never printed', () => {
    const vars = { recipient: { first_name: 'Asha' }, ticket: { subject: 'Hi <b>' }, empty: '', obj: { a: 1 } };
    assert.equal(S.render('Hello {{recipient.first_name}}, {{ ticket.subject }}', vars), 'Hello Asha, Hi <b>');
    assert.equal(S.render('Hi {{recipient.last_name|there}} {{empty|x}} {{obj}} {{constructor.name}}', vars), 'Hi there x  ');
    assert.deepEqual(S.fieldsIn('{{a.b}} and {{c|d}}'), ['a.b', 'c']);
  });
});

describe('broadcasts and preferences', () => {
  const NOW = Date.parse('2026-12-05T10:00:00Z');
  it('validates the composer: type, text, channels, schedule, maintenance window, links', () => {
    assert.equal(S.validateBroadcast({}, NOW).errors.length, 4);
    const past = S.validateBroadcast({ type: 'offer', title: 'T', body: 'B', channels: ['email'], send_at: '2026-12-01T00:00:00Z', cta_url: 'http://x' }, NOW);
    assert.deepEqual(past.errors, ['The button link must be an app path (/...) or an https:// address.', 'The send time is in the past. Choose a later time, or send now.']);
    const m = S.validateBroadcast({ type: 'maintenance', title: 'T', body: 'B', channels: [], starts_at: '2026-12-06T10:00:00Z', ends_at: '2026-12-06T09:00:00Z' }, NOW);
    assert.deepEqual(m.errors, ['The maintenance must end after it starts.']);
    const ok = S.validateBroadcast({ type: 'maintenance', title: 'T', body: 'B', channels: [], starts_at: '2026-12-06T10:00:00Z', ends_at: '2026-12-06T12:00:00Z', audience: { roles: ['staff', 'x'], agency_ids: ['A1'], trial_status: 'any' } }, NOW);
    assert.deepEqual(ok.errors, [], 'maintenance may be banner-only');
    assert.deepEqual(ok.broadcast.audience, { roles: ['staff'], agency_ids: ['A1'] });
  });

  it('maintenance window: not announced before its send time, upcoming, active, over', () => {
    const b = { type: 'maintenance', status: 'scheduled', send_at: '2026-12-05T12:00:00Z', starts_at: '2026-12-06T00:00:00Z', ends_at: '2026-12-06T02:00:00Z' };
    assert.equal(S.maintenanceState(b, NOW), null);
    assert.equal(S.maintenanceState({ ...b, status: 'sent' }, NOW), 'upcoming');
    assert.equal(S.maintenanceState({ ...b, status: 'sent' }, Date.parse('2026-12-06T01:00:00Z')), 'active');
    assert.equal(S.maintenanceState({ ...b, status: 'sent' }, Date.parse('2026-12-06T03:00:00Z')), null);
    assert.equal(S.maintenanceState({ ...b, status: 'cancelled' }, Date.parse('2026-12-06T01:00:00Z')), null);
  });

  it('preferences: maintenance / account / billing cannot be turned off; newsletters can', () => {
    const prefs = S.cleanPrefs({ maintenance: { email: false }, account: { in_app: false }, newsletter: { email: false, in_app: 'no' }, bogus: { email: false } });
    assert.deepEqual(prefs, { newsletter: { email: false } });
    assert.equal(S.allowedByPrefs({ maintenance: { email: false } }, 'maintenance', 'email'), true);
    assert.equal(S.allowedByPrefs(prefs, 'newsletter', 'email'), false);
    assert.equal(S.allowedByPrefs(prefs, 'newsletter', 'popup'), true, 'in-app channels follow the in_app switch');
    assert.equal(S.broadcastType('maintenance').unsubscribable, false);
    assert.equal(S.broadcastType('newsletter').unsubscribable, true);
  });

  it('the browser checks agree with the server on the same forms', () => {
    const forms = [
      { type: 'offer', title: '', body: '', channels: [] },
      { type: 'maintenance', title: 'T', body: 'B', channels: [], starts_at: '2026-12-06T10:00:00Z', ends_at: '2026-12-06T09:00:00Z' },
      { type: 'feature', title: 'T', body: 'B', channels: ['highlight'], options: { highlight_style: 'menu', menu_path: '' } },
      { type: 'newsletter', title: 'T', body: 'B', channels: ['email'] },
    ];
    for (const f of forms) {
      const browser = B.broadcastErrors({ ...B.emptyBroadcast(f.type), ...f, options: { ...B.emptyBroadcast(f.type).options, ...(f.options || {}) } }, NOW);
      const server = S.validateBroadcast(B.broadcastPayload({ ...B.emptyBroadcast(f.type), ...f, options: { ...B.emptyBroadcast(f.type).options, ...(f.options || {}) } }), NOW).errors;
      assert.equal(browser.length === 0, server.length === 0, `${JSON.stringify(f)}: ${browser} / ${server}`);
    }
    for (const d of S.DEFAULT_RULES) assert.deepEqual(B.ruleErrors(B.ruleToForm(S.validateRule(d).rule)), [], d.default_key);
    assert.ok(B.ruleErrors({ ...B.emptyRule(), name: 'x' }).length > 0, 'an empty action needs a title');
  });
});

describe('app shell: pop-up, banners, menu highlights', () => {
  it('one pop-up per page load, oldest first, each once', () => {
    const p = [{ id: 'a' }, { id: 'b' }];
    assert.equal(B.nextPopup(p).id, 'a');
    assert.equal(B.nextPopup(p, new Set(['a'])).id, 'b');
    assert.equal(B.nextPopup(p, new Set(['a', 'b'])), null);
  });

  it('banners: newest two; menu highlights match the sidebar link (sub-account paths too)', () => {
    const h = [{ id: '1', options: {} }, { id: '2', options: { style: 'banner' } }, { id: '3', options: { style: 'banner' } }, { id: 'm', options: { style: 'menu', menu_path: '/conversations' } }];
    assert.deepEqual(B.bannerHighlights(h).map((x) => x.id), ['3', '2']);
    const byPath = B.menuHighlights(h);
    assert.equal(B.highlightFor(byPath, '/account/abc/conversations').id, 'm');
    assert.equal(B.highlightFor(byPath, '/conversations/123').id, 'm');
    assert.equal(B.highlightFor(byPath, '/contacts'), null);
    assert.equal(B.menuMatches('/settings', '/settings?tab=team'), true);
  });

  it('links: app paths through the router, https in a new tab, nothing else', () => {
    assert.deepEqual(B.linkTarget('/support'), { internal: true, to: '/support' });
    assert.deepEqual(B.linkTarget('https://x.test/a'), { internal: false, href: 'https://x.test/a' });
    assert.equal(B.linkTarget('javascript:alert(1)'), null);
    assert.equal(B.linkTarget('//evil.test'), null);
  });

  it('maintenance banner text', () => {
    const now = Date.parse('2026-12-05T10:00:00Z');
    const n = { title: 'Database upgrade', body: '', starts_at: '2026-12-06T22:00:00Z', ends_at: '2026-12-07T00:00:00Z', state: 'upcoming' };
    assert.match(B.maintenanceText(n, now, 'UTC'), /^Scheduled maintenance Sun 6 Dec, 22:00 – Mon 7 Dec, 00:00: Database upgrade\.$/);
    assert.match(B.maintenanceText({ ...n, state: 'active' }, Date.parse('2026-12-06T23:00:00Z'), 'UTC'), /^Maintenance in progress until Mon 7 Dec, 00:00: Database upgrade\./);
  });

  it('editor helpers: delay, merge-field insertion, ids, statistics line, audience label', () => {
    assert.deepEqual(B.splitDelay(2880), { value: 2, unit: 'days' });
    assert.equal(B.joinDelay('3', 'hours'), 180);
    assert.equal(B.delayLabel(0), 'Immediately');
    assert.equal(B.delayLabel(60), 'After 1 hour');
    assert.deepEqual(B.insertField('Hi !', 'recipient.first_name', 3), { text: 'Hi {{recipient.first_name}}!', caret: 27 });
    assert.deepEqual(B.idList('A1, A2 bad!id A1'), ['A1', 'A2']);
    assert.equal(B.statsLine({ sent: 4, read: 1, failed: 1 }), '4 sent · 1 read (25%) · 1 failed');
    assert.equal(B.statsLine({}), 'Nothing sent yet');
    assert.equal(B.audienceLabel({ roles: ['agency_admin'], agency_ids: ['a', 'b'], trial_status: 'trialing' }), 'Agency owners & admins · 2 agencies · On a free trial');
    assert.equal(B.audienceLabel({}), 'Everyone');
  });
});
