/**
 * Conversations "⋮" message menu and Message Info (src/lib/messageInfoModel.js): the info model built from every
 * message shape the thread shows (SMS in / out, failed with a carrier code, WhatsApp read, email opened / clicked,
 * bulk / workflow / campaign / AI origin, MSG91 queued, legacy minimal docs, optimistic stand-ins) and which menu
 * items apply (Copy, Reply, Resend, View in Activity, origin links).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as I from '../src/lib/messageInfoModel.js';

const T0 = Date.parse('2026-11-22T04:30:00.000Z'); // 10:00 IST
const iso = (ms) => new Date(ms).toISOString();
const TWILIO_SID = 'SM' + 'a'.repeat(32);

/** A thread message as Conversations.jsx maps an Activity doc (display fields + the stored ones in meta). */
const fromActivity = (id, a) => ({
  id,
  type: a.type,
  text: a.description,
  content: a.description,
  title: a.title,
  direction: a.direction,
  isIncoming: a.direction === 'inbound',
  status: a.status || 'delivered', // the chat's display default
  rawDate: a.created_date,
  contact_id: a.contact_id || null,
  attachments: Array.isArray(a.attachments) ? a.attachments : [],
  meta: I.pickMessageMeta(a),
});
const contact = { id: 'c1', first_name: 'Asha', phone: '+919800000001', email: 'asha@example.com' };
const keys = (items) => items.map((i) => i.key);
const step = (info, key) => info.timeline.find((s) => s.key === key);
const row = (info, key) => info.parties.find((p) => p.key === key);
const detail = (info, key) => info.details.find((d) => d.key === key);

describe('pickMessageMeta: the stored fields, as they are', () => {
  it('keeps the whitelisted fields only and drops empty values', () => {
    const meta = I.pickMessageMeta({
      type: 'sms', status: 'sent', provider_sid: TWILIO_SID, error: '', description: 'hello', recording_url: 'https://x/rec.mp3',
      created_date: iso(T0), delivered_at: null, contact_id: 'c1',
    });
    assert.deepEqual(meta, { type: 'sms', status: 'sent', provider_sid: TWILIO_SID, created_date: iso(T0), contact_id: 'c1' });
    assert.deepEqual(I.pickMessageMeta(null), {});
  });
  it('the chat display default ("delivered" for a missing status) never reaches Message Info', () => {
    const m = fromActivity('a1', { type: 'sms', direction: 'outbound', description: 'Hi', created_date: iso(T0) });
    assert.equal(m.status, 'delivered');
    assert.equal(I.messageSource(m).status, '');
    assert.equal(step(I.buildMessageInfo({ message: m }), 'delivered'), undefined);
  });
});

describe('SMS', () => {
  it('incoming: from the contact to our number, received time, Twilio SID, Reply / Copy / View in Activity', () => {
    const m = fromActivity('in1', {
      type: 'sms', direction: 'inbound', status: 'completed', description: 'What time do you open?', contact_id: 'c1',
      from_number: '+919800000001', to_number: '+15550001111', provider_sid: TWILIO_SID, created_date: iso(T0),
    });
    const info = I.buildMessageInfo({ message: m, contactName: 'Asha' });
    assert.equal(info.heading, 'Incoming SMS message');
    assert.deepEqual(row(info, 'from'), { key: 'from', label: 'From', value: '+919800000001', hint: 'Asha' });
    assert.deepEqual(row(info, 'to'), { key: 'to', label: 'To', value: '+15550001111', hint: 'Your number' });
    assert.deepEqual(info.timeline.map((s) => [s.key, s.at]), [['received', T0]]);
    assert.deepEqual(info.sender, { kind: 'contact', label: 'Asha', detail: '' });
    assert.deepEqual(info.provider, { key: 'twilio', label: 'Twilio' });
    assert.deepEqual(info.providerId, { label: 'Message SID', value: TWILIO_SID });
    assert.equal(I.replyChannelFor(m, { contact }), 'SMS');
    const items = I.messageMenuItems(m, { accountId: 'acc1', canReply: true, canViewActivity: true });
    assert.deepEqual(keys(items), ['info', 'copy', 'reply', 'activity']);
    assert.deepEqual(items.map((i) => i.label), ['Message Info', 'Copy Text', 'Reply', 'View in Activity']);
  });

  it('outgoing, delivered: sent and delivered times, length in segments, the team member who sent it', () => {
    const text = 'x'.repeat(170);
    const m = fromActivity('out1', {
      type: 'sms', direction: 'outbound', status: 'delivered', description: text, contact_id: 'c1',
      from_number: '+15550001111', to_number: '+919800000001', provider_sid: TWILIO_SID,
      sender_name: 'Ravi', sender_email: 'ravi@agency.com', created_date: iso(T0), sent_at: iso(T0 + 2000), delivered_at: iso(T0 + 9000),
    });
    const info = I.buildMessageInfo({ message: m, contactName: 'Asha' });
    assert.equal(info.heading, 'Outgoing SMS message');
    assert.deepEqual(info.timeline.map((s) => [s.key, s.at]), [['sent', T0 + 2000], ['delivered', T0 + 9000]]);
    assert.equal(row(info, 'from').hint, 'Your number');
    assert.equal(row(info, 'to').hint, 'Asha');
    assert.deepEqual(info.sender, { kind: 'person', label: 'Ravi', detail: 'ravi@agency.com' });
    assert.equal(detail(info, 'length').value, '170 characters · 2 segments (GSM-7)');
    assert.equal(info.failure, null);
    assert.equal(I.replyChannelFor(m, { contact }), null, 'Reply is for messages the contact sent');
    assert.equal(I.resendPlan(m, { contact }), null, 'delivered messages are not resent');
    assert.equal(I.buildMessageInfo({ message: { ...m, text: 'Namaste 🙏', meta: { ...m.meta } } }).details[0].value, '9 characters · 1 segment (Unicode)');
  });

  it('a status without its time says the time was not recorded (messages from before times were stored)', () => {
    const m = fromActivity('old', { type: 'sms', direction: 'outbound', status: 'delivered', description: 'Hi', provider_sid: TWILIO_SID, created_date: iso(T0) });
    const info = I.buildMessageInfo({ message: m });
    assert.deepEqual(info.timeline.map((s) => [s.key, s.at]), [['sent', T0], ['delivered', null]]);
  });

  it('failed with a carrier error code: plain reason, code, failure time; a stored failed text can be resent', () => {
    const m = fromActivity('f1', {
      type: 'sms', direction: 'outbound', status: 'undelivered', description: 'Your order is ready', contact_id: 'c1',
      to_number: '+919800000001', provider_sid: TWILIO_SID, error_code: '30007', created_date: iso(T0), failed_at: iso(T0 + 4000),
    });
    const info = I.buildMessageInfo({ message: m });
    assert.deepEqual(info.timeline.map((s) => [s.key, s.at]), [['sent', T0], ['failed', T0 + 4000]]);
    assert.equal(step(info, 'failed').label, 'Not delivered');
    assert.deepEqual(info.failure, { reason: 'the carrier filtered it as spam.', code: '30007' });
    assert.deepEqual(I.resendPlan(m, { contact }), { channel: 'sms' });
    assert.equal(I.resendPlan(m, { contact: { ...contact, phone: '' } }), null, 'no phone, nothing to send to');
    assert.deepEqual(keys(I.messageMenuItems(m, { accountId: 'acc1', canResend: true })), ['info', 'copy', 'resend']);
  });

  it('failure reasons: the server reason first, then the provider reason, then the code in words', () => {
    assert.equal(I.deliveryFailureText({ error: 'Contact has DND on.', error_message: 'x', error_code: '30007' }), 'Contact has DND on.');
    assert.equal(I.deliveryFailureText({ error_message: 'Template Id not found on DLT', error_code: '16' }), 'Template Id not found on DLT');
    assert.equal(I.deliveryFailureText({ error_code: '21610' }), "the person replied STOP, so they can't be texted.");
    assert.equal(I.deliveryFailureText({ delivery_error_code: '99999' }), "the carrier couldn't deliver it (error 99999).");
    assert.equal(I.deliveryFailureText({}), '');
  });

  it('MSG91: a promotional SMS waiting for 10:00 IST is queued, with its DLT template; the placeholder id is hidden', () => {
    const m = fromActivity('q1', {
      type: 'sms', direction: 'outbound', status: 'queued', description: 'Flat 20% off this weekend', provider: 'msg91',
      provider_sid: 'dltq_abc', dlt_template_id: '1107161234567890124', queued_until: iso(T0 + 3600_000), created_date: iso(T0),
    });
    const info = I.buildMessageInfo({ message: m });
    assert.deepEqual(info.provider, { key: 'msg91', label: 'MSG91' });
    assert.equal(info.providerId, null);
    assert.deepEqual(info.timeline.map((s) => [s.key, s.tone]), [['queued', 'amber']]);
    assert.equal(step(info, 'queued').until, T0 + 3600_000);
    assert.deepEqual(detail(info, 'dlt'), { key: 'dlt', label: 'DLT template ID', value: '1107161234567890124', mono: true });

    const sent = fromActivity('q2', { ...m.meta, description: 'Flat', status: 'delivered', provider_sid: 'req77', sent_at: iso(T0 + 3600_000), delivered_at: iso(T0 + 3605_000) });
    const info2 = I.buildMessageInfo({ message: sent });
    assert.deepEqual(info2.timeline.map((s) => [s.key, s.at]), [['queued', T0], ['sent', T0 + 3600_000], ['delivered', T0 + 3605_000]]);
    assert.deepEqual(info2.providerId, { label: 'Request ID', value: 'req77' });
  });
});

describe('WhatsApp', () => {
  it('read on the WhatsApp Business Platform: sent / delivered / read times, wamid, template', () => {
    const m = fromActivity('w1', {
      type: 'whatsapp', direction: 'outbound', status: 'read', description: 'Hi Asha, your appointment is confirmed.', provider: 'meta',
      provider_sid: 'wamid.HBgM123', from_number: 'whatsapp:+15550002222', to_number: 'whatsapp:+919800000001',
      whatsapp_template: { id: '9001', name: 'appointment_confirmed', language: 'en_US', category: 'UTILITY' },
      created_date: iso(T0), sent_at: iso(T0 + 1000), delivered_at: iso(T0 + 3000), read_at: iso(T0 + 60_000), status_failed: undefined,
    });
    const info = I.buildMessageInfo({ message: m, contactName: 'Asha' });
    assert.equal(info.heading, 'Outgoing WhatsApp message');
    assert.deepEqual(info.timeline.map((s) => [s.key, s.at]), [['sent', T0 + 1000], ['delivered', T0 + 3000], ['read', T0 + 60_000]]);
    assert.deepEqual(info.provider, { key: 'meta', label: 'WhatsApp Business Platform (Meta)' });
    assert.deepEqual(info.providerId, { label: 'WhatsApp message ID', value: 'wamid.HBgM123' });
    assert.equal(row(info, 'from').value, '+15550002222', 'the whatsapp: prefix is not shown');
    assert.equal(detail(info, 'wa_template').value, 'appointment_confirmed (en_US · Utility)');
    assert.equal(detail(info, 'length').value, '39 characters');
  });

  it('a failed template is not resent as free text; a failed free-form WhatsApp message is', () => {
    const tplFail = fromActivity('w2', { type: 'whatsapp', direction: 'outbound', status: 'failed', description: 'x', provider: 'meta', provider_sid: 'wamid.F', whatsapp_template: { name: 't' }, error_code: '131047', error_message: 'More than 24 hours have passed since Asha last replied.', created_date: iso(T0) });
    assert.equal(I.resendPlan(tplFail, { contact }), null);
    assert.equal(I.buildMessageInfo({ message: tplFail }).failure.reason, 'More than 24 hours have passed since Asha last replied.');
    const free = fromActivity('w3', { type: 'whatsapp', direction: 'outbound', status: 'failed', description: 'Hello', provider_sid: TWILIO_SID, error_code: '63016', created_date: iso(T0) });
    assert.deepEqual(I.resendPlan(free, { contact }), { channel: 'whatsapp' });
    assert.equal(I.buildMessageInfo({ message: free }).provider.label, 'Twilio');
  });
});

describe('email', () => {
  it('a campaign email opened and clicked (CampaignRecipient), AWS SES, subject, the campaign as sender', () => {
    const m = fromActivity('e1', {
      type: 'email', direction: 'outbound', status: 'sent', title: 'November offers', description: 'Hello', contact_id: 'c1',
      from_email: 'hello@brand.com', email_provider: 'ses', campaign_id: 'camp1', sender_name: 'Ravi', created_date: iso(T0),
    });
    const recipient = { opened: true, opened_at: iso(T0 + 600_000), open_count: 3, last_opened_at: iso(T0 + 7200_000), clicked: true, clicked_at: iso(T0 + 660_000), click_count: 1, delivered_at: iso(T0 + 5000) };
    const info = I.buildMessageInfo({ message: m, accountId: 'acc1', recipient, origin: { kind: 'campaign', id: 'camp1', name: 'Diwali blast' } });
    assert.equal(info.heading, 'Outgoing Email');
    assert.deepEqual(info.timeline.map((s) => [s.key, s.at]), [['sent', T0], ['delivered', T0 + 5000], ['opened', T0 + 600_000], ['clicked', T0 + 660_000]]);
    assert.equal(step(info, 'opened').count, 3);
    assert.equal(step(info, 'opened').lastAt, T0 + 7200_000);
    assert.deepEqual(info.provider, { key: 'ses', label: 'AWS SES' });
    assert.equal(detail(info, 'subject').value, 'November offers');
    assert.deepEqual(row(info, 'from'), { key: 'from', label: 'From', value: 'hello@brand.com', hint: 'Your sender address' });
    assert.deepEqual(info.sender, { kind: 'campaign', label: 'Diwali blast', detail: 'Campaign sent by Ravi' });
    assert.deepEqual(info.link, { kind: 'campaign', id: 'camp1', label: 'Open Campaign', href: '/account/acc1/marketing?tab=emails&view=campaigns', resolve: false });
    // the menu resolves campaign_id when picked (it may be a bulk email)
    assert.deepEqual(I.messageMenuItems(m, { accountId: 'acc1' }).at(-1), { key: 'origin', label: 'Open Campaign', href: '/account/acc1/marketing?tab=emails&view=campaigns', resolve: true });
    assert.equal(I.resendPlan({ ...m, status: 'failed', meta: { ...m.meta, status: 'failed' } }, { contact }), null, 'campaign HTML is not stored: no resend');
  });

  it('a bulk email (campaign_id is the bulk action) opens the bulk action; a bounce shows its reason', () => {
    const m = fromActivity('e2', { type: 'email', direction: 'outbound', status: 'sent', title: 'Hi', description: 'x', campaign_id: 'bulk9', email_provider: 'sendgrid', sender_name: 'Ravi', created_date: iso(T0) });
    const info = I.buildMessageInfo({ message: m, accountId: 'acc1', recipient: { bulk: true, bounced: true, bounced_at: iso(T0 + 1000), bounce_reason: '550 mailbox unavailable' }, origin: { kind: 'bulk', id: 'bulk9', name: 'November newsletter' } });
    assert.deepEqual(info.sender, { kind: 'bulk', label: 'November newsletter', detail: 'Bulk action started by Ravi' });
    assert.equal(info.link.href, '/account/acc1/contacts?tab=bulk-actions&bulkAction=bulk9');
    assert.equal(info.link.label, 'Open Bulk Action');
    assert.deepEqual(step(info, 'bounced'), { key: 'bounced', label: 'Bounced', at: T0 + 1000, tone: 'red', detail: '550 mailbox unavailable' });
    assert.deepEqual(info.failure, { reason: '550 mailbox unavailable', code: '' });
    // the conversation entry is marked not delivered too: one step, not two
    const marked = { ...m, meta: { ...m.meta, provider_message_id: '0108019a-2', status: 'undelivered', error: '550 mailbox unavailable', bounce_type: 'Permanent' } };
    const both = I.buildMessageInfo({ message: marked, recipient: { bounced: true, hard_bounced: false, bounced_at: iso(T0 + 1000), bounce_reason: 'Mailbox full' } });
    assert.deepEqual(both.timeline.map((s) => [s.key, s.label]), [['sent', 'Sent'], ['bounced', 'Bounced (temporary)']]);
  });

  it('SendGrid is named only when it is the workspace\'s own account', () => {
    const of = (extra) => I.buildMessageInfo({ message: fromActivity('e9', { type: 'email', direction: 'outbound', status: 'sent', title: 'Hi', description: 'x', email_provider: 'sendgrid', created_date: iso(T0), ...extra }) }).provider.label;
    assert.equal(of({ email_account: 'customer' }), 'SendGrid');
    assert.equal(of({ email_account: 'platform' }), 'Email service');
    assert.equal(of({}), 'Email service');
  });

  it('a one-to-one email keeps its own reports: delayed, delivered, opened, clicked, reported, bounced', () => {
    const own = (extra) => fromActivity('e8', { type: 'email', direction: 'outbound', status: 'sent', title: 'Quote', description: 'Hi', email_provider: 'ses', provider_message_id: '0108019a-1', created_date: iso(T0), ...extra });
    const late = I.buildMessageInfo({ message: own({ delayed_at: iso(T0 + 60_000), delay_reason: 'MailboxFull' }) });
    assert.deepEqual(late.timeline.map((s) => s.key), ['sent', 'delayed']);
    assert.equal(step(late, 'delayed').detail, 'MailboxFull');
    const read = I.buildMessageInfo({ message: own({ status: 'delivered', delayed_at: iso(T0 + 60_000), delivered_at: iso(T0 + 90_000), opened_at: iso(T0 + 100_000), open_count: 2, clicked_at: iso(T0 + 120_000), click_count: 1, spam_reported_at: iso(T0 + 200_000) }) });
    assert.deepEqual(read.timeline.map((s) => [s.key, s.at]), [['sent', T0], ['delivered', T0 + 90_000], ['opened', T0 + 100_000], ['clicked', T0 + 120_000], ['spam', T0 + 200_000]]);
    assert.equal(step(read, 'opened').count, 2);
    assert.equal(step(read, 'spam').label, 'Reported as spam');
    assert.deepEqual(read.providerId, { label: 'Message ID', value: '0108019a-1' });
    const dead = own({ status: 'undelivered', failed_at: iso(T0 + 5000), error: "The email address doesn't exist.", bounce_type: 'Permanent' });
    const info = I.buildMessageInfo({ message: dead });
    assert.equal(step(info, 'failed').label, 'Bounced');
    assert.equal(info.failure.reason, "The email address doesn't exist.");
    assert.equal(I.resendPlan(dead, { contact }), null, 'the address is dead');
    const full = own({ status: 'undelivered', failed_at: iso(T0 + 5000), error: "The recipient's mailbox is full.", bounce_type: 'Transient' });
    assert.equal(step(I.buildMessageInfo({ message: full }), 'failed').label, 'Bounced (temporary)');
    assert.deepEqual(I.resendPlan(full, { contact }), { channel: 'email' });
  });

  it('incoming email: from their address to our mailbox; Reply sets up the email composer with "Re:"', () => {
    const m = fromActivity('e3', { type: 'email', direction: 'inbound', status: 'completed', title: 'Question', description: 'Do you ship?', from_email: 'asha@example.com', to_email: 'sales@brand.com', email_provider: 'google', provider_message_id: '<abc@mail.gmail.com>', created_date: iso(T0) });
    const info = I.buildMessageInfo({ message: m, contactName: 'Asha' });
    assert.deepEqual(info.parties.map((p) => [p.label, p.value]), [['From', 'asha@example.com'], ['To', 'sales@brand.com']]);
    assert.deepEqual(info.provider, { key: 'google', label: 'Gmail' });
    assert.deepEqual(info.providerId, { label: 'Message ID', value: '<abc@mail.gmail.com>' });
    assert.equal(I.replyChannelFor(m, { contact }), 'Email');
    assert.equal(I.replyChannelFor(m, { contact: { ...contact, email: '' } }), null);
    assert.equal(I.replySubject('Question'), 'Re: Question');
    assert.equal(I.replySubject('RE: Question'), 'RE: Question');
  });

  it('a failed one-to-one email can be resent; a workflow email that never left is "Failed" at once and links to the workflow', () => {
    const own = fromActivity('e4', { type: 'email', direction: 'outbound', status: 'failed', title: 'Quote', description: 'Attached.', error: 'The mailbox is disconnected.', created_date: iso(T0) });
    assert.deepEqual(I.resendPlan(own, { contact }), { channel: 'email' });
    const wf = fromActivity('e5', {
      type: 'email', direction: 'outbound', status: 'failed', title: 'Welcome', description: 'Hi', automated: true, automation_id: 'wf1', automation_name: 'New lead nurture',
      error: 'The sender address is not verified.', created_date: iso(T0),
    });
    const info = I.buildMessageInfo({ message: wf, accountId: 'acc1' });
    assert.deepEqual(info.timeline.map((s) => [s.key, s.at]), [['failed', T0]], 'never sent: no Sent step');
    assert.deepEqual(info.sender, { kind: 'workflow', label: 'New lead nurture', detail: 'Sent by a workflow' });
    assert.deepEqual(info.link, { kind: 'workflow', id: 'wf1', label: 'Open Workflow', href: '/account/acc1/automation/wf1', resolve: false });
    assert.equal(I.resendPlan(wf, { contact }), null);
    assert.deepEqual(keys(I.messageMenuItems(wf, { accountId: 'acc1' })), ['info', 'copy', 'origin']);
  });
});

describe('origin of outgoing messages', () => {
  it('bulk SMS: the bulk action, who started it, link; an AI agent reply; a scheduled send', () => {
    const bulk = fromActivity('b1', { type: 'sms', direction: 'outbound', status: 'sent', description: 'Sale!', automated: true, bulk_action_id: 'ba1', bulk_recipient_id: 'r1', sender_name: 'Ravi', provider_sid: TWILIO_SID, created_date: iso(T0) });
    const info = I.buildMessageInfo({ message: bulk, accountId: 'acc1', origin: { kind: 'bulk', id: 'ba1', name: 'Weekend sale' } });
    assert.deepEqual(info.sender, { kind: 'bulk', label: 'Weekend sale', detail: 'Bulk action started by Ravi' });
    assert.deepEqual(I.messageMenuItems(bulk, { accountId: 'acc1' }).at(-1), { key: 'origin', label: 'Open Bulk Action', href: '/account/acc1/contacts?tab=bulk-actions&bulkAction=ba1', resolve: false });

    const ai = fromActivity('ai1', { type: 'sms', direction: 'outbound', status: 'sent', description: 'We open at 9.', automated: true, ai_generated: true, ai_agent_id: 'ag1', sender_name: 'AI: Front desk', created_date: iso(T0) });
    assert.deepEqual(I.buildMessageInfo({ message: ai }).sender, { kind: 'ai', label: 'AI: Front desk', detail: 'Sent automatically by an AI agent' });
    assert.equal(I.messageMenuItems(ai, { accountId: 'acc1' }).at(-1).href, '/account/acc1/ai-agents');

    const sched = fromActivity('s1', { type: 'sms', direction: 'outbound', status: 'sent', description: 'Reminder', sender_name: 'Ravi', scheduled_message_id: 'sm1', created_date: iso(T0) });
    assert.deepEqual(I.buildMessageInfo({ message: sched }).sender, { kind: 'person', label: 'Ravi', detail: 'Scheduled send' });

    const oldWorkflow = fromActivity('ow', { type: 'sms', direction: 'outbound', status: 'sent', description: 'x', sender_name: 'Automation: Birthday', created_date: iso(T0) });
    assert.deepEqual(I.buildMessageInfo({ message: oldWorkflow }).sender, { kind: 'workflow', label: 'Birthday', detail: 'Sent by a workflow' });
  });
});

describe('chat channels, notes, calls, legacy and optimistic messages', () => {
  it('Facebook incoming: Reply only when the composer can answer on Facebook', () => {
    const m = fromActivity('fb1', { type: 'facebook', direction: 'inbound', status: 'completed', description: 'Hi page', provider_message_id: 'm_1', created_date: iso(T0) });
    const info = I.buildMessageInfo({ message: m, contactName: 'Asha' });
    assert.deepEqual(info.parties.map((p) => [p.label, p.value]), [['From', 'Asha'], ['To', 'Your Facebook page']]);
    assert.deepEqual(info.provider, { key: 'meta', label: 'Facebook Messenger (Meta)' });
    assert.equal(I.replyChannelFor(m, { contact, chatChannels: ['facebook'] }), 'Facebook');
    assert.equal(I.replyChannelFor(m, { contact, chatChannels: [] }), null);
  });

  it('internal note: who wrote it and when; calls have no Copy Text', () => {
    const note = fromActivity('n1', { type: 'note', direction: 'internal', status: 'completed', description: 'VIP', sender_name: 'Ravi', created_date: iso(T0) });
    const info = I.buildMessageInfo({ message: note });
    assert.equal(info.heading, 'Internal note');
    assert.deepEqual(info.parties, []);
    assert.deepEqual(info.timeline.map((s) => s.key), ['added']);
    assert.equal(info.sender.label, 'Ravi');
    const call = fromActivity('call_CA1', { type: 'call', direction: 'outbound', status: 'completed', description: 'Duration: 1m', call_sid: 'CA' + 'b'.repeat(32), duration_seconds: 75, from_number: '+15550001111', to_number: '+919800000001', created_date: iso(T0) });
    const ci = I.buildMessageInfo({ message: call });
    assert.equal(ci.heading, 'Outgoing call');
    assert.equal(ci.providerId.label, 'Call SID');
    assert.equal(detail(ci, 'duration').value, '1m 15s');
    assert.deepEqual(keys(I.messageMenuItems(call, { accountId: 'acc1' })), ['info']);
  });

  it('legacy minimal doc (ContactDetail casing, no status, no ids): sent at its time, nothing invented', () => {
    const m = { id: 'leg1', type: 'SMS', text: 'Hello', direction: 'outbound', status: 'delivered', rawDate: iso(T0), meta: I.pickMessageMeta({ type: 'sms', direction: 'outbound', created_date: iso(T0), title: 'SMS Sent' }) };
    const info = I.buildMessageInfo({ message: m });
    assert.equal(info.type, 'sms');
    assert.deepEqual(info.timeline.map((s) => [s.key, s.at]), [['sent', T0]]);
    assert.equal(info.provider, null);
    assert.equal(info.providerId, null);
    assert.deepEqual(info.parties, []);
    assert.equal(info.sender.label, 'Team member');
  });

  it('optimistic stand-in that failed (no stored doc): failed at once with the reason; resend goes back to the page', () => {
    const m = { id: 1763786400000, type: 'whatsapp', text: 'Hi', direction: 'outbound', status: 'failed', error: 'WhatsApp is not connected.', timestamp: T0, retry: { channel: 'WhatsApp', text: 'Hi' } };
    const info = I.buildMessageInfo({ message: m });
    assert.deepEqual(info.timeline.map((s) => [s.key, s.at]), [['failed', T0]]);
    assert.equal(info.failure.reason, 'WhatsApp is not connected.');
    assert.equal(I.resendPlan(m, { contact }), null, 'only stored messages are resent from the menu itself');
    assert.deepEqual(keys(I.messageMenuItems(m, { accountId: 'acc1', canViewActivity: true })), ['info', 'copy'], 'no Activity link for a message that was never stored');
  });

  it('attachments only resend when they are this sub-account\'s conversation uploads', () => {
    const base = { type: 'sms', direction: 'outbound', status: 'failed', description: '', provider_sid: TWILIO_SID, created_date: iso(T0) };
    const ok = fromActivity('mm1', { ...base, attachments: [{ path: 'accounts/acc1/conversations/c1/1_a.png', url: 'https://firebasestorage.googleapis.com/x', name: 'a.png', size: 10 }] });
    assert.deepEqual(I.resendPlan(ok, { contact }), { channel: 'sms' });
    const ext = fromActivity('mm2', { ...base, attachments: [{ url: 'https://example.com/a.png', name: 'a.png' }] });
    assert.equal(I.resendPlan(ext, { contact }), null);
    assert.deepEqual(I.buildMessageInfo({ message: ok }).attachments, [{ name: 'a.png', url: 'https://firebasestorage.googleapis.com/x', size: 10, content_type: '' }]);
  });
});

describe('when a thread message happened', () => {
  it('the real time fields win over the text made for people', () => {
    assert.equal(I.messageTimeMs({ timestamp: T0, time: '11/12/2026, 3:07:00 pm' }), T0);
    assert.equal(I.messageTimeMs({ rawDate: iso(T0), time: '11/12/2026' }), T0);
    assert.equal(I.messageTimeMs({ created_date: iso(T0) }), T0);
    assert.equal(I.messageTimeMs({}), 0);
  });
});

describe('times in the viewer\'s time zone', () => {
  it('formats with the zone name and copes with Firestore timestamps', () => {
    const s = I.formatInfoTime(T0, 'Asia/Kolkata');
    assert.match(s, /Nov 22, 2026/);
    assert.match(s, /10:00\s?AM/);
    assert.match(s, /(IST|GMT\+5:30)$/);
    assert.equal(I.formatInfoTime(null, 'Asia/Kolkata'), '');
    assert.equal(I.toMs({ seconds: T0 / 1000, nanoseconds: 0 }), T0);
    assert.equal(I.toMs({ toDate: () => new Date(T0) }), T0);
    assert.equal(I.toMs('not a date'), null);
  });
});
