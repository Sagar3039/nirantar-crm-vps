/**
 * The Reporting pages used to download every record and compute in the browser (reportData.js / ReportViews.jsx);
 * now the server computes the same figures from roll-ups (functions/src/reporting). This test feeds one set of fixture
 * records through both and requires identical figures, in several time zones (UTC, India +5:30, New York with DST,
 * Nepal +5:45) and for every range preset plus custom, one-day and open-ended ranges.
 *
 * It also checks that roll-ups kept up to date write by write (the triggers' path) equal a full rebuild.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  resolveRange, filterByRange, growthByMonth, campaignReport, attributionReport, appointmentReport, callReport,
  messagingReport, salesReport, salesByMonth, wonValueInRange, isMessageCampaign, currencyOf, sharedCurrency,
} from '../src/components/marketing/reporting/reportData.js';

const require = createRequire(import.meta.url);
const R = require('../functions/src/reporting/rollup.js');
const report = require('../functions/src/reporting/report.js');
const M = require('../functions/src/reporting/math.js');

const ACT_DATE = ['created_date', 'created_at', 'timestamp'];
const APPT_DATE = ['start_time', 'created_at', 'created_date'];
const CAMP_DATE = ['last_dispatched_at', 'created_at', 'created_date', 'updated_at'];
const DAY = 86400000;

// ---- deterministic fixture ------------------------------------------------------------------------------------------
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NOW_MS = Date.UTC(2026, 10, 21, 9, 45); // 21 Nov 2026
function fixture(seed = 7) {
  const r = rng(seed);
  const pick = (list) => list[Math.floor(r() * list.length)];
  // Any minute of the last ~16 months (and a little into the future, for upcoming appointments).
  const when = () => NOW_MS - Math.floor(r() * 480 * DAY) + Math.floor(r() * 20 * DAY) - 10 * DAY + Math.floor(r() * 1440) * 60000;
  const asDate = (ms) => {
    const k = r();
    if (k < 0.55) return new Date(ms).toISOString();
    if (k < 0.8) return { seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6 };
    if (k < 0.9) return { _seconds: Math.floor(ms / 1000) };
    return ms;
  };
  const accounts = [
    { id: 'S1', name: 'Alpha Dental', business_currency: 'INR' },
    { id: 'S2', name: 'Beta Realty', business_currency: 'INR' },
  ];
  const contacts = [];
  const activities = [];
  const appointments = [];
  const deals = [];
  const campaigns = [];
  const transactions = [];
  const pipelines = [
    { id: 'p1', sub_account_id: 'S1', name: 'Sales', is_default: true, stages: [{ id: 'st1', name: 'New', order: 0 }, { id: 'st2', name: 'Proposal', order: 1 }, { id: 'st3', name: 'Won', order: 2 }] },
    { id: 'p2', sub_account_id: 'S2', name: 'Buyers', stages: ['Lead', 'Viewing', 'Offer'] },
  ];
  const calendars = [{ id: 'cal1', sub_account_id: 'S1', name: 'Consultation' }, { id: 'cal2', sub_account_id: 'S2', title: 'Viewing' }];
  const sources = ['Website', 'Referral', 'Form: Contact us', 'Booking page', '', 'facebook', 'Google Ads', 'a.b/c %x'];
  const statuses = ['lead', 'prospect', 'customer', 'churned', 'unqualified', 'lead', undefined, 'Lead'];
  for (let i = 0; i < 420; i++) {
    const acc = pick(accounts).id;
    const c = { id: `c${i}`, sub_account_id: acc, agency_id: 'A', source: pick(sources), status: pick(statuses), first_name: `P${i}` };
    const dateField = pick(['created_at', 'created_date', 'createdAt', 'date_added', 'created_at', 'none']);
    if (dateField !== 'none') c[dateField] = asDate(when());
    const t = r();
    if (t < 0.15) c.attribution = { first_touch: { utm_source: pick(['google', 'bing']), utm_medium: pick(['cpc', '']) }, last_touch: { utm_source: pick(['facebook', 'google']), utm_campaign: pick(['spring', 'black friday', '']) } };
    else if (t < 0.3) c.attribution = { utm_source: pick(['newsletter', 'instagram']), utm_medium: 'email', utm_campaign: pick(['launch', '']), form_id: 'f1' };
    else if (t < 0.4) { c.utm_source = 'partner'; c.utm_campaign = pick(['co-op', '']); }
    else if (t < 0.45) c.utm = { source: 'tiktok', campaign: 'viral' };
    contacts.push(c);
  }
  const types = ['call', 'email', 'sms', 'whatsapp', 'note', 'task', 'call'];
  for (let i = 0; i < 520; i++) {
    const type = pick(types);
    const a = { id: `a${i}`, sub_account_id: pick(accounts).id, type, direction: pick(['inbound', 'outbound', undefined]) };
    if (type === 'call') {
      a.status = pick(['completed', 'missed', 'no-answer', 'no_answer', 'busy', 'ringing']);
      const d = pick([0, 0, 35, 120, 61, undefined, '90']);
      if (d !== undefined) a.duration_seconds = d;
    } else {
      a.status = pick(['sent', 'delivered', 'failed', 'undelivered', 'bounced', undefined]);
    }
    const f = pick(ACT_DATE.concat(['none']));
    if (f !== 'none') a[f] = asDate(when());
    activities.push(a);
  }
  for (let i = 0; i < 160; i++) {
    const acc = pick(accounts).id;
    const a = { id: `ap${i}`, sub_account_id: acc, status: pick(['scheduled', 'completed', 'showed', 'no_show', 'noshow', 'cancelled', 'canceled', 'confirmed', undefined]) };
    const k = r();
    if (k < 0.5) a.booking_calendar_id = acc === 'S1' ? 'cal1' : 'cal2';
    else if (k < 0.65) a.calendar_id = 'gone';
    else if (k < 0.75) { a.calendar_id = 'gone2'; a.calendar_name = 'Old calendar'; }
    const f = pick(APPT_DATE.concat(['none']));
    if (f !== 'none') a[f] = asDate(when());
    appointments.push(a);
  }
  for (let i = 0; i < 140; i++) {
    const acc = pick(accounts).id;
    const status = pick(['open', 'won', 'lost', 'abandoned', 'Won', undefined]);
    const created = when();
    const d = {
      id: `d${i}`, sub_account_id: acc, status, value: pick([1000, 2500, 0, 750, '300', undefined]),
      pipeline_id: pick([acc === 'S1' ? 'p1' : 'p2', '', 'p9']), stage: pick(['New', 'Proposal', 'Viewing', 'Offer', '']),
      stage_id: pick(['st1', 'st2', null]), owner_id: pick(['u1', 'u2', '']), owner_name: pick(['Asha', '', 'Ravi']),
      source: pick(['Website', 'Referral', '']), lost_reason: pick(['Price', 'price', '', 'Timing']),
    };
    d[pick(['created_at', 'created_date'])] = asDate(created);
    if (status && status !== 'open') {
      const closed = created + Math.floor(r() * 60 * DAY);
      if (r() < 0.6) d[String(status).toLowerCase() === 'won' ? 'won_at' : 'lost_at'] = asDate(closed);
      else d.last_status_change = asDate(closed);
    }
    deals.push(d);
  }
  for (let i = 0; i < 24; i++) {
    const c = { id: `cm${i}`, sub_account_id: pick(accounts).id, type: pick(['email', 'sms', 'social']), name: `Campaign ${i}`, status: 'sent', sent_count: Math.floor(r() * 500), open_count: Math.floor(r() * 200), click_count: Math.floor(r() * 50), bounce_count: Math.floor(r() * 5) };
    if (r() < 0.3) { delete c.sent_count; c.sent = 42; }
    c[pick(CAMP_DATE)] = new Date(when()).toISOString();
    campaigns.push(c);
  }
  for (let i = 0; i < 40; i++) {
    transactions.push({ id: `t${i}`, account_id: 'S1', status: pick(['succeeded', 'refunded', 'failed']), amount_cents: Math.floor(r() * 90000), mode: pick(['stripe', 'manual', 'test', undefined]), livemode: pick([true, false, undefined]), created_at: new Date(when()).toISOString() });
  }
  return { accounts, contacts, activities, appointments, deals, campaigns, transactions, pipelines, calendars };
}

// ---- the browser's old computation (AccountReporting / Reports + ReportViews.ReportBody before the change) ---------------
const nameMap = (rows) => Object.fromEntries((rows || []).map((r) => [r.id, r.name || r.title || 'Untitled']));
function oldReport(data, range) {
  const f = {
    contacts: filterByRange(data.contacts, range),
    deals: filterByRange(data.deals, range),
    campaigns: filterByRange((data.campaigns || []).filter(isMessageCampaign), range, CAMP_DATE),
    appointments: filterByRange(data.appointments, range, APPT_DATE),
    activities: filterByRange(data.activities, range, ACT_DATE),
    transactions: filterByRange(data.transactions, range, ['created_at']),
  };
  const bounded = range?.from && range?.to ? range : null;
  const contactMonths = growthByMonth(f.contacts, [], bounded);
  const dealMonths = salesByMonth(data.deals, range);
  const monthKeys = bounded ? contactMonths.map((m) => m.key) : [...new Set([...contactMonths.map((m) => m.key), ...dealMonths.map((m) => m.key)])].sort();
  const monthly = monthKeys.map((k) => {
    const c = contactMonths.find((m) => m.key === k);
    const d = dealMonths.find((m) => m.key === k);
    return { key: k, month: c?.month || d?.month || k, contacts: c?.contacts || 0, won: d?.won || 0, created: d?.created || 0 };
  });
  const camp = campaignReport(f.campaigns);
  return {
    overview: {
      contacts: f.contacts.length,
      opportunities: f.deals.length,
      wonRevenue: wonValueInRange(data.deals, range),
      monthly,
      statusData: ['lead', 'prospect', 'customer', 'churned', 'unqualified'].map((s) => ({ name: s, value: f.contacts.filter((c) => c.status === s).length })).filter((d) => d.value > 0),
      campaignRows: camp.rows,
    },
    attribution: attributionReport(f.contacts),
    appointments: appointmentReport(f.appointments, nameMap(data.calendars)),
    calls: callReport(f.activities),
    messaging: { channels: messagingReport(f.activities), campaigns: camp },
    sales: salesReport(data.deals, f.transactions, nameMap(data.pipelines), { range, pipelines: data.pipelines }),
  };
}
function oldPerAccount(data, accounts, r) {
  const contacts = filterByRange(data.contacts, r);
  const deals = filterByRange(data.deals, r);
  const appts = filterByRange(data.appointments, r, APPT_DATE);
  const acts = filterByRange(data.activities, r, ACT_DATE);
  const camps = filterByRange(data.campaigns.filter(isMessageCampaign), r, CAMP_DATE);
  const of = (rows, id) => rows.filter((x) => x.sub_account_id === id);
  return accounts.map((s) => ({
    id: s.id, name: s.name || 'Untitled', contacts: of(contacts, s.id).length, opportunities: of(deals, s.id).length, currency: currencyOf(s),
    won: wonValueInRange(of(data.deals, s.id), r), appointments: of(appts, s.id).length, calls: callReport(of(acts, s.id)).total,
    campaignSent: campaignReport(of(camps, s.id)).totals.sent,
  }));
}

// ---- the server's computation --------------------------------------------------------------------------------------
const ms = (d) => (d ? d.getTime() : null);
function serverParts(fx, rollups, range, tz, ids) {
  return ids.map((id) => {
    const docs = R.pickDocs(rollups.get(id), R.planRange(range));
    const own = (rows) => rows.filter((x) => x.sub_account_id === id);
    return {
      id, sub: fx.accounts.find((a) => a.id === id), sums: R.addDocs(R.emptySums(), docs, tz), deals: own(fx.deals), campaigns: own(fx.campaigns),
      pipelines: own(fx.pipelines), calendars: own(fx.calendars), transactions: fx.transactions.filter((t) => t.account_id === id),
    };
  });
}
function serverReport(fx, rollups, range, tz, ids, { payments = true } = {}) {
  const parts = serverParts(fx, rollups, range, tz, ids);
  return report.assembleReport({
    sums: R.mergeSums(parts.map((p) => p.sums)), deals: parts.flatMap((p) => p.deals), campaigns: parts.flatMap((p) => p.campaigns),
    pipelines: parts.flatMap((p) => p.pipelines), calendars: parts.flatMap((p) => p.calendars),
    transactions: payments && ids.length === 1 ? parts[0].transactions : null, range, tz,
  });
}

/** Rows tied on "booked" keep the browser's record order there and are sorted by name on the server. */
const byBookedThenName = (rows) => [...rows].sort((x, y) => y.booked - x.booked || x.name.localeCompare(y.name));

const tzs = ['UTC', 'Asia/Kolkata', 'America/New_York', 'Asia/Kathmandu'];
const fx = fixture();
const reportable = (rows) => rows.filter((a) => ['call', 'email', 'sms', 'whatsapp'].includes(a.type)); // the page's Activity query
const rollupsByAccount = new Map(fx.accounts.map((a) => [a.id, R.aggregate({
  contacts: fx.contacts.filter((c) => c.sub_account_id === a.id),
  activities: fx.activities.filter((c) => c.sub_account_id === a.id),
  appointments: fx.appointments.filter((c) => c.sub_account_id === a.id),
})]));

describe('server report figures equal the browser computation', () => {
  for (const tz of tzs) {
    it(`every tab and range, ${tz}`, () => {
      const prevTz = process.env.TZ;
      process.env.TZ = tz;
      try {
        const now = new Date(NOW_MS);
        const ranges = [
          ['7d'], ['30d'], ['90d'], ['year'], ['all'],
          ['custom', { from: '2026-02-27', to: '2026-04-02' }], // across month ends
          ['custom', { from: '2026-11-03', to: '2026-11-03' }], // one day
          ['custom', { from: '2026-06-15', to: '' }], // open end
          ['custom', { from: '', to: '2026-03-31' }], // open start
          ['custom', { from: '2025-07-01', to: '2026-12-31' }], // > a year, future days
        ];
        for (const [preset, custom] of ranges) {
          const range = resolveRange(preset, custom || {}, now);
          const serverRange = { from: ms(range.from), to: ms(range.to) };
          for (const ids of [['S1'], ['S2'], ['S1', 'S2']]) {
            const accounts = fx.accounts.filter((a) => ids.includes(a.id));
            // The pages read one query per sub-account and joined the results in sub-account order (loadAll).
            const perAccount = (rows) => ids.flatMap((id) => rows.filter((x) => x.sub_account_id === id));
            const data = {
              contacts: perAccount(fx.contacts),
              activities: perAccount(reportable(fx.activities)),
              appointments: perAccount(fx.appointments),
              deals: perAccount(fx.deals),
              campaigns: perAccount(fx.campaigns),
              pipelines: perAccount(fx.pipelines),
              calendars: perAccount(fx.calendars),
              transactions: ids.length === 1 ? fx.transactions.filter((t) => t.account_id === ids[0]) : null,
            };
            const label = `${tz} ${preset} ${JSON.stringify(custom || '')} ${ids.join('+')}`;
            const want = oldReport(data, range);
            const got = serverReport(fx, rollupsByAccount, serverRange, tz, ids);
            assert.deepEqual(got.overview, want.overview, `overview ${label}`);
            assert.deepEqual(got.attribution, want.attribution, `attribution ${label}`);
            assert.deepEqual({ ...got.appointments, byCalendar: byBookedThenName(got.appointments.byCalendar) }, { ...want.appointments, byCalendar: byBookedThenName(want.appointments.byCalendar) }, `appointments ${label}`);
            assert.deepEqual(got.calls, want.calls, `calls ${label}`);
            assert.deepEqual(got.messaging, want.messaging, `messaging ${label}`);
            assert.deepEqual(got.sales, want.sales, `sales ${label}`);
            assert.equal(got.paymentsAvailable, ids.length === 1);
            if (ids.length > 1) {
              const parts = serverParts(fx, rollupsByAccount, serverRange, tz, ids);
              const rows = parts.map((p) => report.accountRow({ id: p.id, subAccount: p.sub, sums: p.sums, deals: p.deals, campaigns: p.campaigns, range: serverRange }));
              assert.deepEqual(rows, oldPerAccount(data, accounts, range), `per sub-account ${label}`);
              assert.equal(M.sharedCurrency(accounts), sharedCurrency(accounts));
            }
          }
        }
      } finally {
        if (prevTz === undefined) delete process.env.TZ;
        else process.env.TZ = prevTz;
      }
    });
  }

  it('a range reads whole UTC days plus the quarter hours at its two edges', () => {
    // India: 15-21 Nov local = 14 Nov 18:30Z .. 21 Nov 18:30Z.
    const plan = R.planRange({ from: Date.UTC(2026, 10, 14, 18, 30), to: Date.UTC(2026, 10, 21, 18, 30) - 1 });
    assert.deepEqual(plan.days, ['20261115', '20261120']);
    assert.deepEqual(plan.slots, [['202611141830', '202611142345'], ['202611210000', '202611211815']]);
    // UTC: whole days only. One day in India: one stretch of quarter hours over two UTC dates.
    assert.deepEqual(R.planRange({ from: Date.UTC(2026, 10, 15), to: Date.UTC(2026, 10, 22) - 1 }), { days: ['20261115', '20261121'], slots: [] });
    assert.deepEqual(R.planRange({ from: Date.UTC(2026, 10, 20, 18, 30), to: Date.UTC(2026, 10, 21, 18, 30) - 1 }), { days: null, slots: [['202611201830', '202611211815']] });
    assert.deepEqual(R.planRange({}), { allTime: true });
  });

  it('labels survive the map-key encoding (dots, slashes, percent signs, empty, emoji)', () => {
    for (const label of ['a.b/c %x', '', '__name__', 'Form: "Contact us"', 'naïve 🙂', 'x'.repeat(400)]) {
      assert.equal(R.dec(R.enc(label)), label.slice(0, 300));
      assert.match(R.enc(label), /^k_[A-Za-z0-9 _%-]*$/);
    }
  });
});

describe('roll-ups kept up to date write by write equal a full rebuild', () => {
  it('creates, edits that change what is counted, moves between days, and deletes', () => {
    const r = rng(99);
    const store = new Map();
    const live = { Contact: new Map(), Activity: new Map(), Appointment: new Map() };
    const write = (kind, id, after) => {
      const before = live[kind].get(id) || null;
      R.applyDelta(store, R.deltaForWrite(kind, before, after));
      if (after) live[kind].set(id, after);
      else live[kind].delete(id);
    };
    const sample = (list, n) => list.slice(0, n);
    for (const c of sample(fx.contacts, 150)) write('Contact', c.id, c);
    for (const a of sample(fx.activities, 200)) write('Activity', a.id, a);
    for (const a of sample(fx.appointments, 80)) write('Appointment', a.id, a);
    // Edits: status / source / attribution changes, a date moved, a call finished, a message failing, deletions.
    for (const c of sample(fx.contacts, 150)) {
      const k = r();
      if (k < 0.2) write('Contact', c.id, { ...live.Contact.get(c.id), status: 'customer' });
      else if (k < 0.3) write('Contact', c.id, { ...live.Contact.get(c.id), source: 'Changed source' });
      else if (k < 0.35) write('Contact', c.id, { ...live.Contact.get(c.id), created_at: '2026-01-31T23:50:00.000Z', created_date: undefined });
      else if (k < 0.45) write('Contact', c.id, null);
      else if (k < 0.5) write('Contact', c.id, { ...live.Contact.get(c.id), first_name: 'Only a name change' });
    }
    for (const a of sample(fx.activities, 200)) {
      const k = r();
      if (k < 0.2 && a.type === 'call') write('Activity', a.id, { ...live.Activity.get(a.id), status: 'completed', duration_seconds: 300 });
      else if (k < 0.3) write('Activity', a.id, { ...live.Activity.get(a.id), status: 'failed' });
      else if (k < 0.35) write('Activity', a.id, null);
    }
    for (const a of sample(fx.appointments, 80)) {
      if (r() < 0.3) write('Appointment', a.id, { ...live.Appointment.get(a.id), status: 'cancelled' });
    }
    const rebuilt = R.aggregate({ contacts: [...live.Contact.values()], activities: [...live.Activity.values()], appointments: [...live.Appointment.values()] });
    const strip = (docs) => {
      const zero = (o) => {
        if (typeof o === 'number') return o === 0 ? undefined : o;
        if (!o || typeof o !== 'object') return o;
        const out = {};
        for (const [k, v] of Object.entries(o)) {
          const z = zero(v);
          if (z !== undefined && !(typeof z === 'object' && z && !Object.keys(z).length)) out[k] = z;
        }
        return out;
      };
      const out = {};
      for (const [id, d0] of docs) {
        const { agency_id: _agency, ...d } = d0; // which record named the agency first differs; the counts must not
        const z = zero(d);
        const counted = ['contacts', 'calls', 'messages', 'appointments'].some((k) => z[k] && Object.keys(z[k]).length);
        if (counted) out[id] = z;
      }
      return out;
    };
    assert.deepEqual(strip(store), strip(rebuilt));
  });

  it('a write that changes nothing counted touches no roll-up', () => {
    const c = fx.contacts.find((x) => x.created_at || x.created_date);
    assert.equal(R.deltaForWrite('Contact', c, { ...c, first_name: 'Renamed', phone: '+911234' }).size, 0);
    assert.equal(R.deltaForWrite('Activity', { type: 'note', sub_account_id: 'S1' }, { type: 'note', sub_account_id: 'S1', description: 'x' }).size, 0);
    const call = { type: 'call', sub_account_id: 'S1', created_date: '2026-11-21T10:00:00.000Z', status: 'sent', direction: 'outbound' };
    assert.equal(R.deltaForWrite('Activity', call, { ...call, status: 'delivered' }).size, 0);
    // A new contact touches its day and its quarter hour.
    assert.deepEqual([...R.deltaForWrite('Contact', null, { sub_account_id: 'S1', created_at: '2026-11-21T10:07:00.000Z' }).keys()].sort(), ['S1_20261121', 'S1_20261121T1000']);
  });
});
