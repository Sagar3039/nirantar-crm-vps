/**
 * Conversations inbox UX (owner requests 5-8): the tab the inbox opens on (Unread, links, the session's last choice),
 * the Filters drawer's rules (browser side; the server's SQL is tested in server/test/conversations.test.js with the
 * same cases), and the contact header's second line (company / job title, never phone or email).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../src/lib/conversationInboxTab.js';
import * as F from '../src/lib/conversationContactFilters.js';
import { contactHeaderSubline, contactCompanyName } from '../src/lib/contactHeaderModel.js';

const memStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };

describe('inbox tab (request 5)', () => {
  it('opens on Unread with no link and nothing remembered', () => {
    assert.deepEqual(T.initialInboxTab('', null), { tab: 'Unread', fromLink: false });
    assert.equal(T.DEFAULT_INBOX_TAB, 'Unread');
  });
  it('tabs are in GHL order: Unread, All, Recent, Starred', () => {
    assert.deepEqual(T.INBOX_TABS, ['Unread', 'All', 'Recent', 'Starred']);
  });
  it('the tab picked last in this session wins over the default', () => {
    assert.equal(T.initialInboxTab('', 'Recent').tab, 'Recent');
    assert.equal(T.initialInboxTab('', 'nonsense').tab, 'Unread');
  });
  it('?tab= in the link wins over the remembered tab (any case, GHL "recents")', () => {
    assert.deepEqual(T.initialInboxTab('?tab=starred', 'Recent'), { tab: 'Starred', fromLink: true });
    assert.equal(T.initialInboxTab('?tab=Recents', 'All').tab, 'Recent');
    assert.equal(T.initialInboxTab('?tab=UNREAD', 'All').tab, 'Unread');
  });
  it('a link to one conversation opens All so the conversation is listed even when read', () => {
    assert.deepEqual(T.initialInboxTab('?contactId=c1', 'Unread'), { tab: 'All', fromLink: true });
    assert.equal(T.initialInboxTab('?contactId=c1&tab=unread', 'Recent').tab, 'Unread');
  });
  it('remembers only valid tabs, in session storage, and survives blocked storage', () => {
    const s = memStorage();
    T.saveInboxTab('starred', s);
    assert.equal(s.m.get(T.INBOX_TAB_STORAGE_KEY), 'Starred');
    assert.equal(T.loadInboxTab(s), 'Starred');
    T.saveInboxTab('bogus', s);
    assert.equal(T.loadInboxTab(s), 'Starred');
    const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    assert.equal(T.loadInboxTab(broken), null);
    assert.doesNotThrow(() => T.saveInboxTab('All', broken));
  });
});

const day = (s) => new Date(`${s}T12:00:00`).getTime();
const contact = (o = {}) => ({ id: 'c1', first_name: 'Asha', tags: ['VIP', 'Franchise'], assigned_to: 'u1', status: 'lead', source: 'website', dnd_settings: {}, created_date: new Date(day('2026-11-10')).toISOString(), ...o });
const last = (o = {}) => ({ id: 'm1', type: 'sms', direction: 'inbound', timestamp: day('2026-11-20'), ...o });
const f = (conditions, match = 'all') => ({ match, conditions });
const m = (c, l, filters, opts) => F.matchesContactFilters(c, l, filters, opts);

describe('inbox filters - cleaning (request 6)', () => {
  it('drops incomplete / unknown rows and bad values, keeps the operator valid', () => {
    const x = F.normalizeContactFilters(f([
      { type: 'tag', op: 'is', value: ' VIP ' },
      { type: 'tag', op: 'is', value: '' },
      { type: 'nope', op: 'is', value: 'x' },
      { type: 'channel', op: 'is', value: 'carrier-pigeon' },
      { type: 'dnd', op: 'is_not', value: 'on' },
      { type: 'last_message', op: 'after', value: '20/11/2026' },
      { type: 'created', op: 'sideways', value: '2026-11-01' },
    ], 'any'));
    assert.deepEqual(x, { match: 'any', conditions: [{ type: 'tag', op: 'is', value: 'VIP' }, { type: 'dnd', op: 'is', value: 'on' }, { type: 'created', op: 'after', value: '2026-11-01' }] });
    assert.equal(F.countContactFilters(null), 0);
    assert.equal(F.hasContactFilters(F.emptyContactFilters()), false);
  });
  it('offers the GHL types this CRM has data for plus the contact fields', () => {
    const types = F.FILTER_TYPES.map((t) => t.type);
    for (const t of ['assigned', 'tag', 'channel', 'direction', 'status', 'source', 'dnd', 'last_message', 'created']) assert.ok(types.includes(t), t);
  });
  it('chips: one per condition, readable, each removes only itself', () => {
    const x = f([{ type: 'tag', op: 'is_not', value: 'Spam' }, { type: 'assigned', op: 'is', value: 'u2' }, { type: 'assigned', op: 'is', value: 'me' }, { type: 'channel', op: 'is', value: 'whatsapp' }]);
    const chips = F.contactFilterChips(x, { members: [{ uid: 'u2', name: 'Ravi' }] });
    assert.deepEqual(chips.map((c) => c.label), ['Tag is not Spam', 'Assigned is Ravi', 'Assigned is Me', 'Last Message Channel is WhatsApp']);
    assert.equal(chips[1].clear.conditions.length, 3);
    assert.ok(!chips[1].clear.conditions.some((c) => c.value === 'u2'));
  });
});

describe('inbox filters - matching', () => {
  it('tag is / is not, case-insensitive', () => {
    assert.equal(m(contact(), last(), f([{ type: 'tag', op: 'is', value: 'vip' }])), true);
    assert.equal(m(contact(), last(), f([{ type: 'tag', op: 'is', value: 'Cold' }])), false);
    assert.equal(m(contact(), last(), f([{ type: 'tag', op: 'is_not', value: 'FRANCHISE' }])), false);
  });
  it('assigned: a uid, Me (logged-in user, legacy owners via isMine), Unassigned', () => {
    assert.equal(m(contact(), last(), f([{ type: 'assigned', op: 'is', value: 'u1' }])), true);
    assert.equal(m(contact(), last(), f([{ type: 'assigned', op: 'is', value: 'me' }]), { myUid: 'u1' }), true);
    assert.equal(m(contact({ assigned_to: 'agent@x.com' }), last(), f([{ type: 'assigned', op: 'is', value: 'me' }]), { isMine: (a) => a === 'agent@x.com' }), true);
    assert.equal(m(contact({ assigned_to: '' }), last(), f([{ type: 'assigned', op: 'is', value: 'none' }])), true);
    assert.equal(m(contact(), last(), f([{ type: 'assigned', op: 'is_not', value: 'none' }])), true);
  });
  it('contact type, source, DND (boolean or per channel)', () => {
    assert.equal(m(contact(), last(), f([{ type: 'status', op: 'is', value: 'customer' }])), false);
    assert.equal(m(contact(), last(), f([{ type: 'status', op: 'is_not', value: 'customer' }])), true);
    assert.equal(m(contact(), last(), f([{ type: 'source', op: 'is', value: 'website' }])), true);
    assert.equal(m(contact({ dnd_settings: { sms: true } }), last(), f([{ type: 'dnd', op: 'is', value: 'on' }])), true);
    assert.equal(m(contact({ dnd: true }), last(), f([{ type: 'dnd', op: 'is', value: 'off' }])), false);
    assert.equal(F.contactHasDnd({ dnd: { all: true } }), true);
    assert.equal(F.contactHasDnd({ dnd_settings: { sms: false } }), false);
  });
  it('last message channel / direction / date, contact created date', () => {
    assert.equal(m(contact(), last({ type: 'email' }), f([{ type: 'channel', op: 'is', value: 'email' }])), true);
    assert.equal(m(contact(), last(), f([{ type: 'channel', op: 'is_not', value: 'sms' }])), false);
    assert.equal(m(contact(), last({ direction: undefined, isIncoming: false }), f([{ type: 'direction', op: 'is', value: 'outbound' }])), true);
    assert.equal(m(contact(), last(), f([{ type: 'last_message', op: 'after', value: '2026-11-20' }])), true);
    assert.equal(m(contact(), last(), f([{ type: 'last_message', op: 'before', value: '2026-11-20' }])), false);
    assert.equal(m(contact(), last(), f([{ type: 'created', op: 'before', value: '2026-11-11' }])), true);
    assert.equal(m(contact(), null, f([{ type: 'channel', op: 'is', value: 'sms' }])), false);
  });
  it('AND / OR between conditions', () => {
    const conds = [{ type: 'tag', op: 'is', value: 'Cold' }, { type: 'source', op: 'is', value: 'website' }];
    assert.equal(m(contact(), last(), f(conds, 'all')), false);
    assert.equal(m(contact(), last(), f(conds, 'any')), true);
  });
  it('a number that is not a saved contact has empty contact fields (same as the server)', () => {
    const unsaved = { id: '+919800000001', _unsaved: true };
    assert.equal(m(unsaved, last(), f([{ type: 'tag', op: 'is', value: 'VIP' }])), false);
    assert.equal(m(unsaved, last(), f([{ type: 'tag', op: 'is_not', value: 'VIP' }])), true);
    assert.equal(m(unsaved, last(), f([{ type: 'assigned', op: 'is', value: 'none' }])), true);
    assert.equal(m(unsaved, last(), f([{ type: 'channel', op: 'is', value: 'sms' }])), true);
  });
  it('no filters match everything', () => {
    assert.equal(m(null, null, F.emptyContactFilters()), true);
  });
});

describe('inbox filters - server query', () => {
  it('sends JSON with Me as the uid and dates as the start of the local day', () => {
    assert.deepEqual(F.contactFilterQuery(F.emptyContactFilters()), {});
    const q = F.contactFilterQuery(f([{ type: 'assigned', op: 'is', value: 'me' }, { type: 'last_message', op: 'after', value: '2026-11-20' }], 'any'), { myUid: 'u9' });
    const parsed = JSON.parse(q.filters);
    assert.equal(parsed.match, 'any');
    assert.deepEqual(parsed.conditions[0], { type: 'assigned', op: 'is', value: 'u9' });
    assert.equal(Date.parse(parsed.conditions[1].value), new Date(2026, 10, 20).getTime());
  });
});

describe('contact header second line (request 8)', () => {
  it('company, then job title; never phone or email', () => {
    assert.equal(contactHeaderSubline({ company: 'Acme', job_title: 'Owner', phone: '+91 98', email: 'a@x.com' }), 'Acme · Owner');
    assert.equal(contactHeaderSubline({ company_name: 'Acme' }), 'Acme');
    assert.equal(contactHeaderSubline({ business_name: { name: 'Biz' } }), 'Biz');
    assert.equal(contactHeaderSubline({ job_title: 'CEO' }), 'CEO');
    assert.equal(contactHeaderSubline({ phone: '+919800000001', email: 'a@x.com' }), '');
    assert.equal(contactHeaderSubline(null), '');
    assert.equal(contactCompanyName({ company: '  ', company_name: 'Real' }), 'Real');
  });
});
