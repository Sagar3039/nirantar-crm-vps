/**
 * Field sweep 2026-11-22 (docs/audit/FIELD_SWEEP_2026-11-22.md): list columns, cards, stats, filters and sorts that
 * read a field no code path wrote, or wrote under another name / format. Each block pins the reader to what the
 * writers actually store.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as C from '../src/lib/contactListModel.js';
import * as TF from '../src/lib/taskFields.js';
import { dealSearchParts } from '../src/components/search/searchUtils.js';
import * as R from '../src/components/marketing/reporting/reportData.js';
import { calendarDate } from '../src/components/pipeline/forecast/forecastMath.js';
import * as L from '../src/lib/localeDefaults.js';
import { campaignSentAt, campaignRowMetrics, sortTopPerformingEmails } from '../src/components/marketing/marketingConstants.js';
import { workflowCounts } from '../src/components/automation/list/workflowListModel.js';
import { activityIsInbound, messageRole } from '../src/lib/conversationReadModel.js';
import { CONVERSATION_ACTIVITY_TYPES } from '../src/lib/conversationChannels.js';
import * as A from '../src/components/calendar/appointmentDisplay.js';
import * as P from '../src/lib/paymentDisplay.js';
import { subAccountLifecycle, isActiveSubAccount } from '../src/lib/subAccountScope.js';
import { describePaymentMethod } from '../src/lib/billingProviderModel.js';
import * as serverDeals from '../server/src/lib/dealModel.js';

const require = createRequire(import.meta.url);
const serverCurrency = require('../functions/src/lib/accountCurrency.js');

describe('contacts table columns', () => {
  it('DND reads dnd_settings (what the server enforces) merged over the legacy dnd object', () => {
    assert.equal(C.contactDndLabel({}), 'No');
    // The inbox wrote `dnd` as an object: { all: false } used to show "Yes".
    assert.equal(C.contactDndLabel({ dnd: { all: false, sms: false } }), 'No');
    // The drawer / bulk action write only dnd_settings: it used to show "No".
    assert.equal(C.contactDndLabel({ dnd_settings: { all: true } }), 'All channels');
    assert.equal(C.contactDndLabel({ dnd_settings: { sms: true, email: true } }), 'Email, SMS');
    assert.equal(C.contactDndLabel({ dnd: { sms: true }, dnd_settings: { sms: false } }), 'No', 'dnd_settings wins');
    assert.equal(C.contactDndLabel({ dnd: true }), 'All channels');
  });

  it('LinkedIn falls back to `linkedin`, the only name any writer uses', () => {
    assert.equal(C.contactSortValue({ linkedin: 'https://linkedin.com/in/ann' }, 'linkedin_url'), 'https://linkedin.com/in/ann');
    assert.equal(C.contactSortValue({ linkedin_url: 'X' }, 'linkedin_url'), 'x');
    assert.equal(C.contactSortValue({}, 'linkedin_url'), null);
  });

  it('opportunity value sorts as a number and blanks go last', () => {
    const list = [{ id: 'a', opportunity_value: 900 }, { id: 'b' }, { id: 'c', opportunity_value: 15000 }, { id: 'd', opportunity_value: 0 }];
    assert.deepEqual(C.sortContacts(list, 'opportunity_value', 'desc').map((c) => c.id), ['c', 'a', 'd', 'b']);
    assert.deepEqual(C.sortContacts(list, 'opportunity_value', 'asc').map((c) => c.id), ['d', 'a', 'c', 'b']);
  });

  it('columns nothing writes are hidden; the fixed ones stay', () => {
    for (const k of ['total_calls', 'last_sms_date', 'notes_count', 'fax', 'follow_up_date']) assert.equal(C.isTrackedContactColumn(k), false, k);
    for (const k of ['opportunity_value', 'opportunity_stage', 'pipeline', 'dnd', 'linkedin_url', 'lead_score', 'company_size']) assert.equal(C.isTrackedContactColumn(k), true, k);
  });

  it('Top Industry is the most common one, not the alphabetically first', () => {
    const companies = [{ industry: 'Agriculture' }, { industry: 'Retail' }, { industry: 'retail ' }, { industry: '' }, { industry: 'Banking' }];
    assert.equal(C.topIndustry(companies), 'Retail');
    assert.equal(C.topIndustry([]), 'General');
  });
});

describe('task lists read every assignee / due-date form', () => {
  const team = [{ id: 'u1', name: 'Pat Lee', email: 'pat@x.com' }, { id: 'u2', name: 'Sam Roy', email: 'sam@x.com' }];
  it('assignee from assignee_id, assigned_to (contact page) or owner_email (Manual Actions)', () => {
    assert.deepEqual(TF.taskAssignee({ assignee_id: 'u1', assignee_name: 'Pat Lee' }, team), { id: 'u1', name: 'Pat Lee' });
    assert.deepEqual(TF.taskAssignee({ assigned_to: 'u2' }, team), { id: 'u2', name: 'Sam Roy' });
    assert.deepEqual(TF.taskAssignee({ owner_email: 'PAT@x.com' }, team), { id: 'u1', name: 'Pat Lee' });
    assert.deepEqual(TF.taskAssignee({ assigned_to: 'gone-uid' }, team), { id: 'gone-uid', name: 'Team member' });
    assert.deepEqual(TF.taskAssignee({ owner_email: 'ex@x.com' }, []), { id: 'ex@x.com', name: 'ex@x.com' });
    assert.deepEqual(TF.taskAssignee({ assignee_name: 'Unassigned' }, team), { id: '', name: 'Unassigned' });
  });

  it('an ISO due date becomes the local day and time; date-only values stay as they are', () => {
    assert.equal(TF.taskDueDay('2026-11-22'), '2026-11-22');
    const iso = new Date(2026, 10, 25, 9, 0).toISOString(); // Manual Actions: local 09:00 as an ISO instant
    assert.equal(TF.taskDueDay(iso), '2026-11-25');
    assert.equal(TF.taskDueTime(iso), '9:00 AM');
    assert.equal(TF.taskDueTime('2026-11-22'), '');
    assert.equal(TF.taskDueDay('soon'), '');
    const v = TF.viewTask({ due_date: iso, owner_email: 'sam@x.com' }, team);
    assert.equal(v.due_date, '2026-11-25');
    assert.equal(v.due_time, '9:00 AM');
    assert.equal(v.assignee_id, 'u2');
    assert.equal(v.assignee_name, 'Sam Roy');
    assert.equal(TF.viewTask({ due_date: '2026-11-22', due_time: '8:00 AM' }).due_time, '8:00 AM', 'a stored due_time wins');
  });
});

describe('search results read the Deal fields', () => {
  it('value / stage / pipeline_id on deals, monetary_value / stage_name / pipeline_name on legacy opportunities', () => {
    assert.deepEqual(dealSearchParts({ value: 2500, stage: 'Proposal', status: 'open', pipeline_id: 'p1' }, { p1: 'Sales' }), { value: 2500, stage: 'Proposal', pipeline: 'Sales' });
    assert.deepEqual(dealSearchParts({ monetary_value: 10, stage_name: 'New', pipeline_name: 'Old' }), { value: 10, stage: 'New', pipeline: 'Old' });
    assert.deepEqual(dealSearchParts({ value: 0, status: 'won' }), { value: null, stage: 'won', pipeline: '' });
  });
});

describe('report currency and payments', () => {
  it('a sub-account without a saved currency uses its country, then USD (like the deals on the server)', () => {
    assert.equal(R.currencyOf({ business_currency: 'eur' }), 'EUR');
    assert.equal(R.currencyOf({ country: 'India' }), 'INR');
    assert.equal(R.currencyOf({ country: 'US' }), 'USD');
    for (const unknown of [{}, { country: 'Nowhere' }, undefined]) {
      assert.equal(R.currencyOf(unknown), 'USD');
      assert.equal(serverDeals.currencyFor(unknown), R.currencyOf(unknown));
    }
    assert.equal(R.sharedCurrency([{ country: 'US' }, {}]), 'USD');
    assert.equal(R.sharedCurrency([]), 'USD');
    assert.equal(R.sharedCurrency([{ country: 'IN' }, { country: 'US' }]), null);
  });

  it('the server rule is the same (functions/src/lib/accountCurrency.js mirrors localeDefaults)', () => {
    for (const country of ['India', 'IN', 'united kingdom', 'US', 'Germany', 'AE', 'Nowhere', '', undefined]) {
      assert.equal(serverCurrency.currencyForCountry(country), L.currencyForCountry(country), String(country));
      if (L.currencyForCountry(country)) assert.equal(serverCurrency.accountCurrency({ country }), R.currencyOf({ country }), String(country));
    }
    assert.equal(serverCurrency.accountCurrency({ currency: 'gbp', country: 'IN' }), 'GBP');
  });

  it('payment amounts print in the report currency, not a hard-coded "$"', () => {
    assert.match(R.fmtCents(123456, 'INR'), /^₹/);
    assert.match(R.fmtCents(123456, 'USD'), /^\$1,234\.56$/);
    assert.equal(R.fmtCents(123456, null), (1234.56).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  });

  it('a partly refunded payment still counts as collected and its refund is counted', () => {
    const r = R.salesReport([], [
      { status: 'succeeded', amount_cents: 1000, mode: 'live' },
      { status: 'partially_refunded', amount_cents: 2000, refunded_cents: 500, mode: 'live' },
      { status: 'refunded', amount_cents: 700, refunded_cents: 700, mode: 'live' },
      { status: 'refunded', amount_cents: 300, mode: 'live' }, // older refunds have no refunded_cents
    ]);
    assert.equal(r.paymentsCount, 2);
    assert.equal(r.collectedCents, 3000);
    assert.equal(r.refundedCents, 1500);
  });
});

describe('calendar days are not shifted by UTC parsing', () => {
  it('YYYY-MM-DD is that local day (close dates, review dates, billing due dates)', () => {
    for (const f of [calendarDate, L.parseCalendarDay]) {
      const d = f('2026-11-22');
      assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()], [2026, 10, 22, 0]);
    }
    assert.equal(L.parseCalendarDay(''), null);
    assert.equal(L.parseCalendarDay('nope'), null);
    assert.equal(L.parseCalendarDay({ toDate: () => new Date(5) }).getTime(), 5);
  });

  it('localDayKey is the viewer\'s calendar day (chart buckets, "today")', () => {
    assert.equal(L.localDayKey(new Date(2026, 0, 5, 0, 10)), '2026-01-05');
    assert.equal(L.localDayKey(new Date(2026, 0, 5, 23, 50).toISOString()), '2026-01-05');
    assert.equal(L.localDayKey('garbage'), '');
    assert.equal(L.localDayKey(null), '');
  });
});

describe('campaign statistics read what the server writes', () => {
  const sent = (id, o) => ({ id, type: 'email', sent_count: 100, bounce_count: 0, ...o });
  it('rates come from open_count / click_count / delivered_count (else sent - bounced)', () => {
    assert.deepEqual(campaignRowMetrics(sent('a', { delivered_count: 80, open_count: 40, click_count: 8 })), { sent: 100, delivered: 80, opened: 40, clicked: 8, openRate: 50, clickRate: 10 });
    // No delivery events (SendGrid without its webhook): delivered stays 0 -> fall back to sent - bounced.
    assert.equal(campaignRowMetrics(sent('b', { delivered_count: 0, bounce_count: 10, open_count: 9 })).openRate, 10);
  });

  it('sorting by open rate actually sorts server-shaped campaigns', () => {
    const list = [sent('low', { open_count: 5 }), sent('high', { open_count: 60 }), sent('mid', { open_count: 30 })];
    assert.deepEqual(sortTopPerformingEmails(list, 'open_rate', 'desc').map((c) => c.id), ['high', 'mid', 'low']);
    assert.deepEqual(sortTopPerformingEmails(list, 'click_rate', 'desc').map((c) => c.id).length, 3);
  });

  it('the send date is last_dispatched_at, not the creation date', () => {
    assert.equal(campaignSentAt({ created_at: '2026-01-01T00:00:00Z', last_dispatched_at: '2026-11-20T10:00:00Z' }), '2026-11-20T10:00:00Z');
    assert.equal(campaignSentAt({ created_at: '2026-01-01T00:00:00Z' }), '2026-01-01T00:00:00Z');
    const list = [{ id: 'old', created_at: '2026-01-01T00:00:00Z', last_dispatched_at: '2026-11-20T00:00:00Z' }, { id: 'new', created_at: '2026-11-01T00:00:00Z' }];
    assert.deepEqual(sortTopPerformingEmails(list, 'execution_date', 'desc').map((c) => c.id), ['old', 'new']);
  });
});

describe('workflow list counters', () => {
  it('"Completed" is completed_count (run_count also counts failed runs); run_count only for older workflows', () => {
    assert.equal(workflowCounts({ run_count: 10, completed_count: 7, failed_count: 3 }).completed, 7);
    assert.equal(workflowCounts({ run_count: 4 }).completed, 4);
    assert.equal(workflowCounts({}).completed, 0);
  });
});

describe('conversations', () => {
  it('a stored direction beats the title guess', () => {
    assert.equal(activityIsInbound({ type: 'email', direction: 'outbound', title: 'Re: Order Received' }), false);
    assert.equal(activityIsInbound({ type: 'task', direction: 'internal', title: 'Payment Received' }), false);
    assert.equal(activityIsInbound({ type: 'sms', direction: 'inbound', title: 'SMS' }), true);
    assert.equal(activityIsInbound({ type: 'sms', title: 'SMS Received' }), true, 'old records without a direction');
    assert.equal(activityIsInbound(null), false);
  });

  it('every messaging channel the app writes is a conversation type; notes are not', () => {
    for (const t of ['sms', 'whatsapp', 'email', 'call', 'live_chat', 'facebook', 'instagram', 'voicemail']) assert.ok(CONVERSATION_ACTIVITY_TYPES.includes(t), t);
    assert.ok(!CONVERSATION_ACTIVITY_TYPES.includes('note'));
    assert.ok(!CONVERSATION_ACTIVITY_TYPES.includes('voice'), 'never written');
    assert.ok(CONVERSATION_ACTIVITY_TYPES.length <= 30, 'Firestore "in" limit');
  });

  it('an answered inbound call is not "awaiting reply"; a missed call or a text is', () => {
    assert.notEqual(messageRole({ type: 'call', direction: 'inbound', from: 'contact', status: 'completed' }), 'customer');
    assert.equal(messageRole({ type: 'call', direction: 'inbound', from: 'contact', status: 'no-answer' }), 'customer');
    assert.equal(messageRole({ type: 'sms', direction: 'inbound', from: 'contact' }), 'customer');
  });
});

describe('appointments', () => {
  it('labels the statuses and sources the server writes', () => {
    assert.equal(A.APPOINTMENT_SOURCE_LABELS.outlook, 'Outlook');
    assert.equal(A.APPOINTMENT_SOURCE_LABELS.google, 'Google');
  });

  it('an all-day event (UTC midnight of its date) shows on that date as "All day"', () => {
    const ev = { all_day: true, start_time: '2026-11-22T00:00:00.000Z' };
    const d = A.appointmentStart(ev);
    assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()], [2026, 10, 22, 0]);
    assert.equal(A.appointmentTimeLabel(ev), 'All day');
    const timed = { start_time: new Date(2026, 10, 22, 15, 30).toISOString() };
    assert.equal(A.appointmentStart(timed).getHours(), 15);
    assert.match(A.appointmentTimeLabel(timed, 'en-US'), /^3:30\sPM$/);
    assert.equal(A.appointmentStart({}), null);
  });

  it('the owner is the stored one, never the viewer', () => {
    assert.equal(A.appointmentOwner({ assigned_to: 'pat@x.com' }), 'pat@x.com');
    assert.equal(A.appointmentOwner({}), '');
  });
});

describe('payments display', () => {
  it('legacy Payment records: either method / status spelling, Timestamp or ISO dates', () => {
    assert.deepEqual(P.paymentRecordView({ method: 'bank_transfer', status: 'completed', created_date: '2026-01-02T00:00:00.000Z' }), { method: 'bank transfer', status: 'completed', paid: true, date: new Date('2026-01-02T00:00:00.000Z') });
    assert.equal(P.paymentRecordView({ payment_method: 'cash', status: 'paid' }).method, 'cash');
    assert.equal(P.paymentRecordView({ status: 'pending' }).paid, false);
    assert.equal(P.paymentRecordView({ created_date: { seconds: 10 } }).date.getTime(), 10000);
    assert.equal(P.paymentRecordView({}).date, null);
  });

  it('text-to-pay offers part-paid invoices for what is still owed', () => {
    const inv = [{ id: 'a', status: 'sent', public_token: 't' }, { id: 'b', status: 'partially_paid', public_token: 't' }, { id: 'c', status: 'paid', public_token: 't' }, { id: 'd', status: 'sent' }];
    assert.deepEqual(P.payableInvoices(inv).map((x) => x.id), ['a', 'b']);
    assert.equal(P.payItemAmount({ total_cents: 5000, amount_due_cents: 2000 }), 2000);
    assert.equal(P.payItemAmount({ total_cents: 5000 }), 5000);
  });

  it('a platform invoice paid by UPI / eMandate shows that method (server now stamps method / vpa / bank)', () => {
    assert.match(describePaymentMethod({ method: 'upi', brand: 'upi', last4: '', vpa: 'ann@okbank' }).title, /UPI AutoPay · ann@okbank/);
    assert.match(describePaymentMethod({ method: 'emandate', brand: 'emandate', last4: '1234', bank: 'HDFC' }).title, /eMandate/);
    assert.match(describePaymentMethod({ method: 'card', brand: 'visa', last4: '4242' }).title, /Visa •••• 4242/);
  });
});

describe('sub-account lifecycle on platform pages', () => {
  it('paused / pending deletion come from lifecycle_status; otherwise status (a resumed trial stays a trial)', () => {
    assert.equal(subAccountLifecycle({ status: 'trial', lifecycle_status: 'active' }), 'trial');
    assert.equal(subAccountLifecycle({ status: 'suspended', lifecycle_status: 'active' }), 'suspended');
    assert.equal(subAccountLifecycle({ status: 'active', lifecycle_status: 'paused' }), 'paused');
    assert.equal(subAccountLifecycle({}), 'active');
    assert.equal(isActiveSubAccount({ status: 'active', lifecycle_status: 'pending_deletion' }), false);
    assert.equal(isActiveSubAccount({ status: 'trial' }), true);
  });
});
