/**
 * Support desk, pure parts (server/src/support/desk, docs/vps/SUPPORT_DESK.md): the case state machine and the legacy
 * status mapping, the business-hours clock (holidays, time zones, DST), SLA milestones with pauses capped at 3 business
 * days, 75% warning / 100% breach, routing (queues, skills, capacity, sticky), entitlement (plan, override, 14-day grace),
 * the support inbox addresses, and the browser copy of the lists (src/lib/supportDeskModel.js) in step with the server.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../server/src/support/desk/model.js';
import * as C from '../server/src/support/desk/clock.js';
import * as SLA from '../server/src/support/desk/sla.js';
import * as R from '../server/src/support/desk/routing.js';
import * as I from '../server/src/support/desk/inbox.js';
import * as B from '../src/lib/supportDeskModel.js';

const DAY = 86400000;
const IST = M.DEFAULT_CALENDARS[0];
const ALWAYS = M.DEFAULT_CALENDARS[1];
const at = (s) => Date.parse(s);

describe('case lifecycle', () => {
  it('has the nine states of the blueprint', () => {
    assert.deepEqual(M.STATES, ['new', 'triage', 'assigned', 'in_progress', 'waiting_on_customer', 'escalated', 'resolved', 'closed', 'reopened']);
  });
  it('allows the blueprint moves and refuses the rest', () => {
    assert.equal(M.checkTransition({ status: 'new' }, 'triage'), true);
    assert.equal(M.checkTransition({ status: 'in_progress' }, 'waiting_on_customer'), true);
    assert.equal(M.checkTransition({ status: 'escalated' }, 'in_progress'), true);
    assert.throws(() => M.checkTransition({ status: 'closed' }, 'in_progress'), /cannot move from Closed to In Progress/);
    assert.throws(() => M.checkTransition({ status: 'resolved' }, 'waiting_on_customer'), /cannot move/);
    assert.throws(() => M.checkTransition({ status: 'new' }, 'new'), /already New/);
    assert.throws(() => M.checkTransition({ status: 'new' }, 'done'), /Status must be one of/);
  });
  it('closing an open case needs a reason', () => {
    assert.throws(() => M.checkTransition({ status: 'in_progress' }, 'closed'), /reason/);
    assert.equal(M.checkTransition({ status: 'in_progress' }, 'closed', { reason: 'duplicate' }), true);
    assert.equal(M.checkTransition({ status: 'resolved' }, 'closed'), true);
  });
  it('reopen only within 14 days of resolution, never a merged case', () => {
    const now = at('2026-12-20T10:00:00Z');
    const c = (resolved, extra = {}) => ({ status: 'closed', resolved_at: new Date(now - resolved * DAY).toISOString(), ...extra });
    assert.equal(M.checkTransition(c(13), 'reopened', { now }), true);
    assert.equal(M.checkTransition(c(14), 'reopened', { now }), true);
    assert.throws(() => M.checkTransition(c(15), 'reopened', { now }), /up to 14 days/);
    assert.throws(() => M.checkTransition(c(1, { merged_into: 'x' }), 'reopened', { now }), /merged/);
    assert.equal(M.canReopen({ status: 'in_progress', resolved_at: new Date(now).toISOString() }, now), false);
  });
  it('maps the old statuses both ways', () => {
    assert.equal(M.stateFromLegacy('open'), 'new');
    assert.equal(M.stateFromLegacy('open', { worked: true }), 'in_progress');
    assert.equal(M.stateFromLegacy('answered'), 'waiting_on_customer');
    assert.equal(M.stateFromLegacy('solved'), 'resolved');
    for (const s of ['new', 'triage', 'assigned', 'in_progress', 'escalated', 'reopened']) assert.equal(M.legacyStatusOf(s), 'open', s);
    assert.equal(M.legacyStatusOf('waiting_on_customer'), 'answered');
    assert.equal(M.legacyStatusOf('resolved'), 'solved');
    assert.equal(M.legacyStatusOf('closed'), 'solved');
  });
  it('severity, priority, module, topic', () => {
    assert.deepEqual(['urgent', 'high', 'medium', 'low'].map(M.severityFromPriority), ['P1', 'P2', 'P3', 'P4']);
    assert.deepEqual(M.SEVERITIES.map(M.priorityFromSeverity), ['urgent', 'high', 'medium', 'low']);
    assert.equal(M.moduleFromPath('/account/S1/contacts/123'), 'contacts');
    assert.equal(M.moduleFromPath('/account/S1/workflows'), 'automation');
    assert.equal(M.moduleFromPath('/billing'), 'billing');
    assert.equal(M.moduleFromPath(''), 'other');
    assert.equal(M.severityForTopic('access'), 'P2');
    assert.equal(M.severityForTopic('question'), 'P4');
    assert.equal(M.bumpSeverity('P3'), 'P2');
    assert.equal(M.bumpSeverity('P1'), 'P1');
  });
});

describe('business-hours clock', () => {
  it('counts only working minutes (Mon-Fri 09:00-18:00 IST)', () => {
    // Fri 2026-12-04 17:00 IST -> Mon 2026-12-07 10:00 IST: 1 h Friday + 1 h Monday
    assert.equal(C.businessMinutesBetween(IST, at('2026-12-04T11:30:00Z'), at('2026-12-07T04:30:00Z')), 120);
    // inside one day
    assert.equal(C.businessMinutesBetween(IST, at('2026-12-07T04:30:00Z'), at('2026-12-07T05:30:00Z')), 60);
    // the weekend is nothing
    assert.equal(C.businessMinutesBetween(IST, at('2026-12-05T04:30:00Z'), at('2026-12-06T12:00:00Z')), 0);
    assert.equal(C.businessMinutesBetween(ALWAYS, 0, 90 * 60000), 90);
  });
  it('adds working minutes across nights, weekends and holidays', () => {
    // 1 business hour from Fri 17:30 IST -> Mon 09:30 IST
    assert.equal(new Date(C.addBusinessMinutes(IST, at('2026-12-04T12:00:00Z'), 60)).toISOString(), '2026-12-07T04:00:00.000Z');
    const holiday = { ...IST, holidays: ['2026-12-07'] };
    assert.equal(new Date(C.addBusinessMinutes(holiday, at('2026-12-04T12:00:00Z'), 60)).toISOString(), '2026-12-08T04:00:00.000Z');
    // before opening: starts at 09:00
    assert.equal(new Date(C.addBusinessMinutes(IST, at('2026-12-07T01:00:00Z'), 30)).toISOString(), '2026-12-07T04:00:00.000Z');
    assert.equal(C.addBusinessMinutes(ALWAYS, 1000, 15), 1000 + 15 * 60000);
  });
  it('honours daylight saving in the calendar zone', () => {
    const ny = { id: 'ny', mode: 'business', timezone: 'America/New_York', hours: { mon: [['09:00', '17:00']], fri: [['09:00', '17:00']] }, holidays: [] };
    // DST ends Sun 2026-11-01: Fri 09:00 EDT = 13:00Z, Mon 09:00 EST = 14:00Z
    assert.equal(new Date(C.addBusinessMinutes(ny, at('2026-10-30T13:00:00Z'), 480)).toISOString(), '2026-10-30T21:00:00.000Z');
    assert.equal(new Date(C.addBusinessMinutes(ny, at('2026-10-30T13:00:00Z'), 481)).toISOString(), '2026-11-02T14:01:00.000Z');
  });
  it('describes targets and calendars', () => {
    assert.equal(C.minutesPerDay(IST), 540);
    assert.equal(C.describeMinutes(IST, 60), '1 business hour');
    assert.equal(C.describeMinutes(IST, 1080), '2 business days');
    assert.equal(C.describeMinutes(ALWAYS, 15), '15 minutes');
    assert.equal(C.describeMinutes(ALWAYS, 1440), '1 day');
    assert.equal(C.describeCalendar(IST), 'Mon-Fri 09:00-18:00 (India time)');
    assert.deepEqual(['Europe/London', 'America/New_York', 'Asia/Calcutta', 'UTC'].map(C.timezoneName), ['London time', 'New York time', 'India time', 'UTC']);
    assert.equal(C.describeCalendar(ALWAYS), '24x7');
  });
});

describe('SLA milestones', () => {
  const start = at('2026-12-07T04:30:00Z'); // Mon 10:00 IST
  const m = (extra = {}) => ({ kind: 'resolution', target_minutes: 480, started_at: new Date(start).toISOString(), paused_minutes: 0, pause_started_at: null, met_at: null, ...extra });
  it('runs, warns at 75%, breaches at 100%', () => {
    assert.equal(SLA.milestoneState(IST, m(), start + 60 * 60000).status, 'running');
    assert.equal(SLA.milestoneState(IST, m(), start + 360 * 60000).status, 'warning'); // 6 of 8 h = 75%
    assert.deepEqual(SLA.dueAlerts(IST, m(), start + 360 * 60000), ['warning']);
    const late = start + DAY + 6 * 3600000; // Tue 16:00 IST: 8 h Mon + 6 h Tue = 14 h > 8 h
    assert.equal(SLA.milestoneState(IST, m(), late).status, 'breached');
    assert.deepEqual(SLA.dueAlerts(IST, m(), late), ['warning', 'breach']);
    assert.deepEqual(SLA.dueAlerts(IST, m({ warned_at: 'x' }), late), ['breach']);
    assert.equal(SLA.milestoneState(IST, m(), start).due_at, '2026-12-07T12:30:00.000Z'); // 18:00 IST the same day... 8h from 10:00 -> next day 09:00+1h
  });
  it('a met milestone stops the clock', () => {
    const s = SLA.milestoneState(IST, m({ met_at: new Date(start + 60 * 60000).toISOString() }), start + 30 * DAY);
    assert.equal(s.status, 'met');
    assert.equal(s.elapsed, 60);
    assert.deepEqual(SLA.dueAlerts(IST, m({ met_at: new Date(start).toISOString() }), start + 30 * DAY), []);
  });
  it('pauses while waiting on the customer, at most 3 business days', () => {
    const paused = SLA.pause(m(), start + 60 * 60000);
    const s = SLA.milestoneState(IST, paused, start + DAY);
    assert.equal(s.status, 'paused');
    assert.equal(s.elapsed, 60);
    assert.equal(s.due_at, null);
    // 5 business days later the cap (3 x 540 min) is used up: the clock counts again
    const later = SLA.milestoneState(IST, paused, at('2026-12-14T12:30:00Z'));
    assert.equal(later.paused, false);
    assert.equal(later.status, 'breached');
    // resume adds the pause; elapsed excludes it
    const resumed = SLA.resume(IST, paused, start + 2 * 3600000);
    assert.equal(resumed.paused_minutes, 60);
    assert.equal(resumed.pause_started_at, null);
    assert.equal(SLA.milestoneState(IST, resumed, start + 3 * 3600000).elapsed, 120);
  });
  it('re-baselines the resolution clock at half the target on reopen', () => {
    const r = SLA.rebaseline(m({ base_target_minutes: 480, met_at: 'x', breached_at: 'y' }), start);
    assert.equal(r.target_minutes, 240);
    assert.equal(r.met_at, null);
    assert.equal(r.breached_at, null);
  });
  it('policies by tier x severity default to the blueprint table', () => {
    const s = M.defaultSettings();
    assert.deepEqual([M.policyFor(s, 'gold', 'P1').first_response, M.policyFor(s, 'gold', 'P1').resolution], [60, 480]);
    assert.deepEqual([M.policyFor(s, 'platinum', 'P1').first_response, M.policyFor(s, 'platinum', 'P1').resolution], [15, 240]);
    assert.equal(M.policyFor(s, 'gold', 'P2').resolution, 2 * 540);
    assert.equal(M.policyFor(s, 'platinum', 'P4').first_response, 1440);
    assert.equal(M.policyFor(s, 'gold', 'P1').calendar.mode, 'business');
    assert.equal(M.policyFor(s, 'platinum', 'P1').calendar.mode, '24x7');
    assert.equal(M.policyFor(s, 'free', 'P1'), null);
  });
});

describe('settings', () => {
  it('cleans what an admin typed, keeps the defaults for the rest', () => {
    const s = M.cleanSettings({ default_tier: 'free', grace_days: 30, sla: { gold: { P1: { first_response: 30 } } }, escalation: { P2: 90 } });
    assert.equal(s.default_tier, 'free');
    assert.equal(s.grace_days, 30);
    assert.equal(s.sla.gold.P1.first_response, 30);
    assert.equal(s.sla.gold.P1.resolution, 480);
    assert.equal(s.escalation.P2, 90);
    assert.throws(() => M.cleanSettings({ sla: { gold: { P1: { first_response: 600, resolution: 60 } } } }), /cannot be longer/);
    assert.throws(() => M.cleanSettings({ calendars: [{ id: 'x', mode: 'business', timezone: 'Nowhere/City', hours: { mon: ['09:00', '18:00'] } }] }), /time zone/);
    assert.throws(() => M.cleanSettings({ calendars: [{ id: 'x', mode: 'business', timezone: 'Asia/Kolkata', hours: { mon: ['18:00', '09:00'] } }] }), /09:00-18:00/);
    const cal = M.cleanSettings({ calendars: [{ id: 'eu', name: 'EU', mode: 'business', timezone: 'Europe/Berlin', hours: { mon: ['08:00', '16:00'] }, holidays: ['2026-12-25', 'nope'] }] });
    assert.deepEqual(cal.calendars[0].holidays, ['2026-12-25']);
    assert.equal(cal.sla.gold.calendar, 'eu'); // the old calendar is gone: the first one
  });
});

describe('entitlement', () => {
  const s = M.defaultSettings();
  const now = at('2026-12-20T00:00:00Z');
  it('Free = docs + chatbot only, Gold = cases + business-hours chat, Platinum = 24x7', () => {
    assert.equal(M.resolveEntitlement({ plan: 'free' }, s, now).capabilities.open_case, false);
    assert.equal(M.resolveEntitlement({ plan: 'free' }, s, now).capabilities.chatbot, true);
    assert.equal(M.resolveEntitlement({ plan: 'gold' }, s, now).capabilities.live_chat, 'business_hours');
    assert.equal(M.resolveEntitlement({ plan: 'platinum' }, s, now).capabilities.live_chat, '24x7');
    assert.equal(M.resolveEntitlement({ plan: 'platinum' }, s, now).capabilities.phone, true);
  });
  it('no row: the default tier (Gold, so nobody loses support at release)', () => {
    assert.equal(M.resolveEntitlement(null, s, now).tier, 'gold');
    assert.equal(M.resolveEntitlement(null, { ...s, default_tier: 'free' }, now).tier, 'free');
  });
  it('the admin override wins; 14 days of grace when past due, then Free', () => {
    assert.equal(M.resolveEntitlement({ plan: 'free', override_tier: 'platinum' }, s, now).tier, 'platinum');
    const grace = M.resolveEntitlement({ plan: 'gold', past_due_since: new Date(now - 10 * DAY).toISOString() }, s, now);
    assert.deepEqual([grace.tier, grace.status], ['gold', 'grace']);
    const gone = M.resolveEntitlement({ plan: 'gold', past_due_since: new Date(now - 15 * DAY).toISOString() }, s, now);
    assert.deepEqual([gone.tier, gone.status, gone.capabilities.open_case], ['free', 'downgraded', false]);
    assert.equal(M.resolveEntitlement({ plan: 'gold', past_due_since: new Date(now - 15 * DAY).toISOString(), grace_days: 30 }, s, now).status, 'grace');
  });
});

describe('routing', () => {
  const c = { product_module: 'billing', language: 'en', tier: 'gold', level: 'L1', severity: 'P3' };
  it('picks the most specific matching queue for the level', () => {
    assert.equal(R.pickQueue(c, M.DEFAULT_QUEUES).id, 'billing');
    assert.equal(R.pickQueue({ ...c, product_module: 'contacts' }, M.DEFAULT_QUEUES).id, 'general');
    assert.equal(R.pickQueue({ ...c, product_module: 'contacts', tier: 'platinum' }, M.DEFAULT_QUEUES).id, 'platinum');
    assert.equal(R.pickQueue({ ...c, level: 'L2' }, M.DEFAULT_QUEUES).id, 'technical');
  });
  const agents = [
    { uid: 'a', presence: 'online', levels: ['L1'], modules: [], languages: [], tiers: [], capacity: 8, open_count: 4 },
    { uid: 'b', presence: 'online', levels: ['L1'], modules: [], languages: [], tiers: [], capacity: 8, open_count: 2 },
    { uid: 'c', presence: 'online', levels: ['L1'], modules: [], languages: [], tiers: [], capacity: 2, open_count: 2 },
    { uid: 'd', presence: 'offline', levels: ['L1'], modules: [], languages: [], tiers: [], capacity: 8, open_count: 0 },
    { uid: 'e', presence: 'online', levels: ['L2'], modules: [], languages: [], tiers: [], capacity: 8, open_count: 0 },
    { uid: 'f', presence: 'online', levels: ['L1'], modules: [], languages: ['es'], tiers: [], capacity: 8, open_count: 0 },
  ];
  it('load-balances among skilled agents with room, never offline or full ones', () => {
    assert.equal(R.pickAgent(c, agents).uid, 'b');
    assert.equal(R.pickAgent({ ...c, level: 'L2' }, agents).uid, 'e');
    assert.equal(R.pickAgent({ ...c, language: 'es' }, agents).uid, 'f');
    assert.equal(R.pickAgent(c, agents.filter((a) => ['c', 'd'].includes(a.uid))), null);
  });
  it('sticky: the previous agent when still eligible, else the queue', () => {
    assert.equal(R.pickAgent(c, agents, { sticky: 'a' }).uid, 'a');
    assert.equal(R.pickAgent(c, agents, { sticky: 'c' }).uid, 'b'); // full
    assert.equal(R.pickAgent(c, agents, { sticky: 'd' }).uid, 'b'); // offline
  });
  it('ties go to who got a case longest ago; away agents only when nobody online can', () => {
    const tie = [{ uid: 'x', presence: 'online', capacity: 8, open_count: 1, last_assigned_at: '2026-12-02T00:00:00Z' }, { uid: 'y', presence: 'online', capacity: 8, open_count: 1, last_assigned_at: '2026-12-01T00:00:00Z' }];
    assert.equal(R.pickAgent(c, tie).uid, 'y');
    assert.equal(R.pickAgent(c, [{ uid: 'z', presence: 'away', capacity: 8, open_count: 0 }]).uid, 'z');
  });
  it('escalation timers: P2 after 1 h, P3/P4 after 4 h, P1 straight to the war room', () => {
    const s = M.defaultSettings();
    assert.deepEqual(M.SEVERITIES.map((x) => R.escalationAfter(s, x)), [null, 60, 240, 240]);
    assert.ok(R.urgencyRank({ severity: 'P2', tier: 'platinum' }) < R.urgencyRank({ severity: 'P1', tier: 'gold' }));
  });
});

describe('support inbox', () => {
  const inbox = I.supportInbox({ SES_INBOUND_DOMAIN: 'reply.example.test' }, { secret: 's3cret' });
  it('support@<inbound domain> by default; signed plus addresses thread onto a case', () => {
    assert.equal(inbox.address, 'support@reply.example.test');
    const addr = I.caseReplyAddress(inbox, 'AbC123');
    assert.match(addr, /^support\+AbC123\.[0-9a-f]{10}@reply\.example\.test$/);
    assert.deepEqual(I.matchSupportRecipient(inbox, [addr]), { caseId: 'AbC123' });
    assert.deepEqual(I.matchSupportRecipient(inbox, ['Support@Reply.Example.Test']), { caseId: null });
    assert.deepEqual(I.matchSupportRecipient(inbox, ['support+AbC123.0000000000@reply.example.test']), { caseId: null }); // forged
    assert.equal(I.matchSupportRecipient(inbox, ['reply+tok@reply.example.test']), null);
    assert.equal(I.caseNumberInSubject('Re: [Case #1042] Import stuck'), 1042);
  });
  it('no secret: no plus addresses and no survey links', () => {
    const open = I.supportInbox({ SES_INBOUND_DOMAIN: 'reply.example.test' });
    assert.equal(I.caseReplyAddress(open, 'AbC123'), null);
    assert.equal(I.csatToken('', 'AbC123'), null);
  });
  it('survey tokens are signed', () => {
    const t = I.csatToken('k', 'case1');
    assert.equal(I.readCsatToken('k', t), 'case1');
    assert.equal(I.readCsatToken('other', t), null);
    assert.equal(I.readCsatToken('k', 'case1.000000000000000000000000'), null);
  });
});

describe('browser copy (src/lib/supportDeskModel.js)', () => {
  it('has the server lists and labels', () => {
    for (const k of ['STATES', 'STATE_LABELS', 'DONE_STATES', 'SEVERITIES', 'SEVERITY_LABELS', 'MODULES', 'MODULE_LABELS', 'CHANNEL_LABELS', 'TIERS', 'TIER_LABELS', 'BILLING_PLAN_LABELS', 'LEVELS', 'CLOSE_REASONS', 'TRANSITIONS']) {
      assert.deepEqual(B[k], M[k], k);
    }
  });
  it('countdown wording', () => {
    const now = at('2026-12-07T05:00:00Z');
    assert.deepEqual(B.slaCountdown({ kind: 'first_response', status: 'running', due_at: '2026-12-07T07:05:00Z' }, now), { label: 'First response', text: '2 h 05 m left', tone: 'green' });
    assert.equal(B.slaCountdown({ kind: 'resolution', status: 'warning', due_at: '2026-12-07T05:30:00Z' }, now).tone, 'amber');
    assert.equal(B.slaCountdown({ kind: 'resolution', status: 'breached', due_at: '2026-12-07T04:00:00Z' }, now).text, 'Breached 1 h 00 m ago');
    assert.equal(B.slaCountdown({ kind: 'resolution', status: 'paused' }, now).text, 'Paused (waiting on customer)');
    assert.equal(B.formatMinutes(3 * 1440 + 120), '3 d 2 h');
  });
  it('timeline lines', () => {
    assert.equal(B.eventText({ type: 'status', from: 'new', to: 'triage', payload: { reason: 'auto_triage' } }), 'New → Triage (auto-triage)');
    assert.equal(B.eventText({ type: 'escalated', payload: { from_level: 'L1', to_level: 'L2', trigger: 'timer', summary: 'P2 not resolved' } }), 'Escalated L1 → L2 (timer): P2 not resolved');
    assert.equal(B.eventText({ type: 'csat', payload: { score: 5 } }), 'Customer rated 5/5');
  });
});
