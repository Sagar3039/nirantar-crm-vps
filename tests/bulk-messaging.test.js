/** Bulk SMS / email / WhatsApp dialogs: SMS length, who will receive it (must match the server), the dialog model (validation, preview, payload), log helpers. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as B from '../src/lib/bulkMessagingModel.js';
import * as S from '../src/lib/bulkScheduleModel.js';
import * as A from '../src/lib/emailAttachmentModel.js';

const require = createRequire(import.meta.url);
const server = require('../functions/src/bulkMessaging.js'); // loads firebase-functions; no network needed
const scheduleServer = require('../functions/src/lib/bulkSchedule.js');
const serverFiles = require('../functions/src/lib/emailAttachments.js');

describe('SMS length / segments', () => {
  it('GSM-7 text: 160 in one segment, 153 per segment when split', () => {
    assert.deepEqual(B.smsSegments(''), { encoding: 'GSM-7', characters: 0, units: 0, segments: 0, perSegment: 160 });
    assert.equal(B.smsSegments('a'.repeat(160)).segments, 1);
    assert.equal(B.smsSegments('a'.repeat(161)).segments, 2);
    assert.equal(B.smsSegments('a'.repeat(306)).segments, 2);
    assert.equal(B.smsSegments('a'.repeat(307)).segments, 3);
    assert.equal(B.smsSegments('a'.repeat(161)).perSegment, 153);
  });
  it('extension characters (€ [ ] { } | ~ ^ \\) count double', () => {
    assert.equal(B.smsSegments('€'.repeat(80)).units, 160);
    assert.equal(B.smsSegments('€'.repeat(80)).segments, 1);
    assert.equal(B.smsSegments('€'.repeat(81)).segments, 2);
  });
  it('one emoji / curly quote switches the whole message to Unicode: 70 / 67 per segment', () => {
    const u = B.smsSegments('Hello 😀');
    assert.equal(u.encoding, 'Unicode');
    assert.equal(u.perSegment, 70);
    assert.equal(B.smsSegments('a'.repeat(69) + '😀').segments, 2); // emoji = 2 units -> 71
    assert.equal(B.smsSegments('é'.repeat(5) + '“quoted”').encoding, 'Unicode');
    assert.equal(B.smsSegments('नमस्ते'.repeat(20)).encoding, 'Unicode');
    assert.equal(B.smsSegments('x'.repeat(70) + '😀').segments, 2);
    assert.equal(B.smsSegments('😀'.repeat(36)).segments, 2); // 72 units
  });
});

describe('who will receive it - identical to the server rules', () => {
  const contacts = [
    { id: 'a', phone: '+1 555 000 1001', email: 'A@x.com' },
    { id: 'b', phone: '(555) 000-1001', email: 'a@x.com' }, // duplicate of a (both channels)
    { id: 'c', phone: '', email: '' },
    { id: 'd', phone: '+15550002222', email: 'd@x.com', dnd_settings: { sms: true } },
    { id: 'e', phone: '+15550003333', email: 'e@x.com', dnd_settings: { email: true } },
    { id: 'f', phone: '+15550004444', email: 'f@x.com', dnd_settings: { all: true } },
    { id: 'g', phone: '12345', email: 'not-an-email' },
    { id: 'h', phone: '+15550005555', email: 'h@x.com' },
    { id: 'i', phone: '+1 555 000 6666 777 888', email: 'i@x.com' }, // longer than any E.164 number
  ];
  it('SMS: skips no phone, short / over-long numbers, DND (sms / all) and duplicate numbers', () => {
    const s = B.summarizeRecipients('sms', contacts);
    assert.deepEqual(s.eligible.map((c) => c.id), ['a', 'e', 'h']);
    assert.deepEqual(s.counts, { duplicate_address: 1, no_phone: 2, dnd_sms: 2, invalid_phone: 1 });
  });
  it('Email: skips invalid addresses, email DND (email / all) and duplicates', () => {
    const s = B.summarizeRecipients('email', contacts);
    assert.deepEqual(s.eligible.map((c) => c.id), ['a', 'd', 'h', 'i']);
    assert.deepEqual(s.counts, { duplicate_address: 1, no_valid_email: 2, unsubscribed_or_dnd_email: 2 });
  });
  it('matches the server classify() for every contact and both channels', () => {
    for (const channel of ['sms', 'email', 'whatsapp']) {
      for (const c of contacts) {
        const mine = B.classifyContact(channel, c);
        const theirs = server.classify(channel, c);
        assert.equal(mine.ok, theirs.ok, `${channel} ${c.id}`);
        assert.equal(mine.reason, theirs.reason, `${channel} ${c.id}`);
        assert.equal(mine.address, theirs.address, `${channel} ${c.id}`);
        assert.equal(mine.key, theirs.key, `${channel} ${c.id}`);
      }
    }
    assert.equal(B.classifyContact('sms', null).reason, server.classify('sms', null).reason);
    for (const k of Object.keys(server.SKIP_LABELS)) assert.equal(B.SKIP_LABELS[k], server.SKIP_LABELS[k]);
    assert.equal(B.MAX_RECIPIENTS, server.MAX_RECIPIENTS);
    assert.equal(B.MAX_ACTION_NAME, server.MAX_ACTION_NAME);
  });
});

describe('the Bulk SMS dialog model (GoHighLevel layout)', () => {
  const tz = 'Asia/Kolkata';
  const now = Date.parse('2026-11-23T06:00:00Z'); // Mon 11:30 IST
  const drip = { mode: 'drip', startLocal: '2026-11-23T12:00', batchSize: 100, repeatValue: 2, repeatUnit: 'hours', days: [1, 2, 3, 4, 5], windowStart: '09:00', windowEnd: '17:00' };
  const ok = { channel: 'sms', actionName: 'Diwali offer', message: 'Hi {{first_name}}', consent: true, schedule: S.defaultScheduleForm(), tz, now, selectedCount: 20, eligibleCount: 18 };

  it('validation: action name (required, max 256), message, consent, schedule, files, provider, recipients', () => {
    assert.deepEqual(B.validateBulkMessage(ok), []);
    assert.match(B.validateBulkMessage({ ...ok, actionName: '  ' })[0], /name/);
    assert.match(B.validateBulkMessage({ ...ok, actionName: 'x'.repeat(257) })[0], /max 256/);
    assert.deepEqual(B.validateBulkMessage({ ...ok, actionName: 'x'.repeat(256) }), []);
    assert.match(B.validateBulkMessage({ ...ok, message: '' })[0], /Write the message/);
    assert.match(B.validateBulkMessage({ ...ok, message: 'x'.repeat(1601) })[0], /1600/);
    assert.match(B.validateBulkMessage({ ...ok, consent: false }).at(-1), /consent/);
    assert.match(B.validateBulkMessage({ ...ok, schedule: { ...drip, batchSize: 0 } })[0], /Batch quantity/);
    assert.match(B.validateBulkMessage({ ...ok, schedule: { ...drip, days: [] } })[0], /at least one day/);
    assert.match(B.validateBulkMessage({ ...ok, schedule: { ...drip, windowStart: '18:00' } })[0], /end after it starts/);
    assert.match(B.validateBulkMessage({ ...ok, schedule: { ...S.defaultScheduleForm(), mode: 'scheduled', startLocal: '2026-11-23T11:00' } })[0], /future/);
    assert.match(B.validateBulkMessage({ ...ok, attachments: [{ name: 'big.mov', size: 6 * 1024 * 1024 }] })[0], /5 MB/);
    assert.match(B.validateBulkMessage({ ...ok, attachments: Array.from({ length: 6 }, () => ({ size: 1 })) })[0], /at most 5/);
    assert.match(B.validateBulkMessage({ ...ok, providerProblem: 'No phone number is assigned' })[0], /No phone number/);
    assert.match(B.validateBulkMessage({ ...ok, eligibleCount: 0 })[0], /None of the selected contacts can receive this SMS/);
    assert.match(B.validateBulkMessage({ ...ok, selectedCount: 5001 })[0], /at most 5,000/);
    assert.deepEqual(B.validateBulkMessage({ ...ok, schedule: drip }), []);
    // email and WhatsApp templates need their own fields
    assert.match(B.validateBulkMessage({ ...ok, channel: 'email', subject: '', body: 'x' })[0], /subject/);
    assert.match(B.validateBulkMessage({ ...ok, channel: 'whatsapp', waTemplate: { template_id: 't' }, waReady: false })[0], /approved template/);
    assert.deepEqual(B.validateBulkMessage({ ...ok, channel: 'whatsapp', message: '', waTemplate: { template_id: 't' }, waReady: true }), []);
  });

  it('preview: merge tags and custom values filled in for the first contact', () => {
    const values = B.toCustomValues([{ id: 'v1', name: 'Offer Code', value: 'DIWALI20' }, { id: 'v2', key: '{{custom_values.store_city}}', value: 'Pune' }, { id: 'v3', name: '' }]);
    assert.deepEqual(values.map((v) => v.key), ['offer_code', 'store_city']);
    const contact = { first_name: 'Asha', last_name: 'Rao', phone: '+919876500001' };
    assert.equal(B.previewText('Hi {{first_name}} {{contact.last_name}}, use {{custom_values.offer_code}} in {{custom_values.store_city}}', contact, values), 'Hi Asha Rao, use DIWALI20 in Pune');
  });

  it('avatars: the first 10 selected contacts and "+N"', () => {
    const contacts = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, first_name: `Troy${i}`, last_name: 'Tarantino' }));
    const a = B.avatarsOf(contacts);
    assert.equal(a.shown.length, 10);
    assert.equal(a.more, 10);
    assert.equal(a.shown[0].initials, 'TT');
    assert.equal(B.initialsOf({ email: 'sam@x.com' }), 'SA');
    assert.equal(B.avatarsOf([{ id: 'x' }]).more, 0);
  });

  it('payload: what startBulkMessage gets - and the server accepts its schedule as the same instants', () => {
    const p = B.buildBulkMessagePayload({
      ...ok, accountId: 's1', actionName: '  Diwali offer ', fromNumber: '+15550000000', templateId: 'snip1', schedule: drip, contactIds: ['c1', 'c2'],
      attachments: [{ media_id: 'm1', url: 'https://x/flyer.png', name: 'flyer.png', size: 10 }, { path: 'accounts/s1/conversations/bulk/a.pdf', url: 'https://x/a.pdf', name: 'a.pdf', content_type: 'application/pdf', size: 20 }],
    });
    assert.deepEqual(p, {
      accountId: 's1', channel: 'sms', action_name: 'Diwali offer', contactIds: ['c1', 'c2'], consent: true,
      schedule: { mode: 'drip', tz, start_local: '2026-11-23T12:00', batch_size: 100, interval: { value: 2, unit: 'hours' }, days: [1, 2, 3, 4, 5], window: { start: '09:00', end: '17:00' } },
      message: 'Hi {{first_name}}', from_number: '+15550000000', template_id: 'snip1',
      attachments: [{ media_id: 'm1' }, { path: 'accounts/s1/conversations/bulk/a.pdf', url: 'https://x/a.pdf', name: 'a.pdf', content_type: 'application/pdf', size: 20 }],
    });
    const accepted = scheduleServer.normalizeSchedule(p.schedule, { tz: p.schedule.tz, now });
    assert.equal(accepted.start_at, '2026-11-23T06:30:00.000Z'); // 12:00 IST
    assert.deepEqual(accepted.window, { start: '09:00', end: '17:00' });
    assert.equal(server.cleanActionName(p.action_name), 'Diwali offer');
    // email / WhatsApp
    const e = B.buildBulkMessagePayload({ ...ok, accountId: 's1', channel: 'email', subject: 'Hi', body: '<p>x</p>', format: 'html', fromName: 'Acme', mailboxProvider: 'google', contactIds: ['c1'] });
    assert.deepEqual([e.subject, e.format, e.from_name, e.mailbox_provider, e.schedule], ['Hi', 'html', 'Acme', 'google', { mode: 'now', tz }]);
    assert.equal(e.message, undefined);
    const w = B.buildBulkMessagePayload({ ...ok, accountId: 's1', channel: 'whatsapp', waTemplate: { template_id: 't1', values: { 1: '{{first_name}}' } }, contactIds: ['c1'] });
    assert.deepEqual(w.wa_template, { template_id: 't1', values: { 1: '{{first_name}}' } });
    assert.equal(w.message, undefined);
    assert.equal(B.buildBulkMessagePayload({ ...ok, consent: 'yes' }).consent, false, 'only a real tick counts');
    // the opt-out line ("Reply STOP to opt out."): the SMS composer's choice goes to the server; MSG91 / DLT sends none
    assert.equal(B.buildBulkMessagePayload({ ...ok, accountId: 's1', contactIds: ['c1'], optOutFooter: 'always' }).opt_out_footer, 'always');
    assert.equal(B.buildBulkMessagePayload({ ...ok, accountId: 's1', contactIds: ['c1'], optOutFooter: '' }).opt_out_footer, undefined);
    assert.match(B.skipSummary({ landline: 2, invalid_number: 1 }), /2 × Landline .*1 × Not a working mobile number/);
  });

  it('the toast after starting says how it goes out', () => {
    assert.match(B.startedMessage({ eligible: 18, skipped: 2, status: 'in_progress', batches: 1 }, 'SMS'), /Sending SMS to 18 contacts \(2 skipped\)/);
    assert.match(B.startedMessage({ eligible: 300, status: 'scheduled', batches: 3 }, 'SMS'), /in 3 batches/);
    assert.match(B.startedMessage({ eligible: 1, status: 'scheduled', batches: 1 }, 'Email'), /Email scheduled for 1 contact\./);
  });
});

describe('Bulk email: pictures and files from Media Storage (what AWS SES / Outlook accept)', () => {
  const MB = 1024 * 1024;
  const tz = 'Asia/Kolkata';
  const now = Date.parse('2026-11-23T06:00:00Z');
  const ok = { channel: 'email', actionName: 'Newsletter', subject: 'Hi', body: '<p>x</p>', consent: true, schedule: S.defaultScheduleForm(), tz, now, selectedCount: 2, eligibleCount: 2 };
  const file = (name, size, extra = {}) => ({ id: `m_${name}`, name, size, url: `https://firebasestorage.googleapis.com/v0/b/x/o/${name}`, content_type: 'application/pdf', ...extra });

  it('the same rules as the server (functions/src/lib/emailAttachments.js)', () => {
    assert.deepEqual([...A.SES_BLOCKED_EXTENSIONS].sort(), [...serverFiles.SES_BLOCKED_EXTENSIONS].sort());
    assert.equal(A.SES_BLOCKED_EXTENSIONS.size, 90, 'the 90 extensions on the SES page');
    assert.equal(A.MAX_EMAIL_ATTACHMENTS, serverFiles.MAX_EMAIL_ATTACHMENTS);
    assert.equal(A.MAX_EMAIL_ATTACHMENT_BYTES, serverFiles.MAX_EMAIL_ATTACHMENT_BYTES);
    assert.equal(A.OUTLOOK_ATTACHMENT_BYTES, serverFiles.OUTLOOK_ATTACHMENT_BYTES);
    const cases = [[], [file('a.pdf', MB)], [file('setup.EXE', 10)], [file('a.pdf', 6 * MB), file('b.zip', 5 * MB)], [file('a.pdf', 2 * MB), file('b.pdf', 2 * MB)], Array.from({ length: 6 }, (_, i) => file(`${i}.pdf`, 1))];
    for (const list of cases) {
      for (const provider of [null, 'google', 'microsoft']) assert.deepEqual(A.attachmentProblems(list, provider), serverFiles.attachmentProblems(list, provider), `${list.map((f) => f.name)} ${provider}`);
    }
  });

  it('attaching: at most 5 files, 10 MB in total (Outlook 3 MB), no programs or scripts, no file twice', () => {
    assert.equal(A.canAttach(file('price list.pdf', 2 * MB), []), '');
    assert.match(A.canAttach(file('tool.exe', 10), []), /refuse \.exe/);
    assert.match(A.canAttach(file('macro.vbs', 10), []), /\.vbs/);
    assert.equal(A.canAttach(file('photos.zip', 10), []), '', 'a zip is fine');
    assert.match(A.canAttach(file('b.pdf', 4 * MB), [{ media_id: 'x', name: 'a.pdf', size: 7 * MB }]), /10 MB in total; these add up to 11 MB/);
    assert.match(A.canAttach(file('b.pdf', 2 * MB), [{ media_id: 'x', name: 'a.pdf', size: 2 * MB }], 'microsoft'), /Outlook mailboxes take up to 3 MB/);
    assert.equal(A.canAttach(file('b.pdf', 2 * MB), [{ media_id: 'x', name: 'a.pdf', size: 2 * MB }], 'google'), '');
    assert.match(A.canAttach(file('a.pdf', 1), [{ media_id: 'm_a.pdf', name: 'a.pdf', size: 1 }]), /attached already/);
    assert.match(A.canAttach(file('f.pdf', 1), Array.from({ length: 5 }, (_, i) => ({ media_id: `k${i}`, name: `${i}.pdf`, size: 1 }))), /at most 5/);
    assert.deepEqual(A.toAttachment(file('a.pdf', 12)), { media_id: 'm_a.pdf', url: 'https://firebasestorage.googleapis.com/v0/b/x/o/a.pdf', name: 'a.pdf', content_type: 'application/pdf', size: 12 });
    assert.match(A.attachmentLimitText(null), /5 files, 10 MB in total/);
    assert.match(A.attachmentLimitText('microsoft'), /3 MB in total \(Outlook/);
  });

  it('pictures in the body: JPG / PNG / GIF from Media Storage, as an <img> that fits phones', () => {
    const png = file('Spring Sale.png', 300000, { content_type: 'image/png', width: 1200 });
    assert.equal(A.emailImageProblem(png), '');
    assert.equal(A.emailImageProblem({ ...png, content_type: 'image/gif' }), '');
    assert.match(A.emailImageProblem({ ...png, content_type: 'image/webp' }), /can't show WEBP pictures\. Use a JPG, PNG or GIF/);
    assert.match(A.emailImageProblem({ ...png, content_type: 'image/svg+xml' }), /SVG\+XML|Use a JPG/);
    assert.match(A.emailImageProblem({ ...png, url: '' }), /no web link/);
    assert.equal(A.emailImageProblem({ ...png, url: 'http://127.0.0.1:9399/v0/b/x/o/a.png?alt=media' }), '', 'Storage emulator links are http');
    assert.equal(A.emailImageHtml(png), '<img src="https://firebasestorage.googleapis.com/v0/b/x/o/Spring Sale.png" alt="Spring Sale" width="600" style="display:block;max-width:100%;height:auto;border:0" />');
    assert.match(A.emailImageHtml({ ...png, width: 240 }), / width="240" /);
    assert.doesNotMatch(A.emailImageHtml({ ...png, width: undefined }), /width="/, 'unknown size: never stretched');
    assert.match(A.emailImageHtml({ ...png, name: 'a"b<c>.jpg', url: 'https://x/a.jpg?a=1&b=2' }), /src="https:\/\/x\/a\.jpg\?a=1&amp;b=2" alt="a&quot;b&lt;c&gt;"/);
  });

  it('validation and payload carry the files (by Media Storage id)', () => {
    assert.deepEqual(B.validateBulkMessage({ ...ok, attachments: [file('a.pdf', 6 * MB)] }), [], 'email allows one 6 MB file (SMS: 5 MB each)');
    assert.match(B.validateBulkMessage({ ...ok, attachments: [file('a.pdf', 6 * MB), file('b.pdf', 5 * MB)] })[0], /10 MB in total/);
    assert.match(B.validateBulkMessage({ ...ok, attachments: [file('a.pdf', 2 * MB), file('b.pdf', 2 * MB)], mailboxProvider: 'microsoft' })[0], /Outlook/);
    assert.match(B.validateBulkMessage({ ...ok, attachments: [file('run.bat', 1)] })[0], /\.bat/);
    const p = B.buildBulkMessagePayload({ ...ok, accountId: 's1', format: 'plain', contactIds: ['c1'], attachments: [A.toAttachment(file('a.pdf', 5))] });
    assert.deepEqual([p.format, p.attachments], ['plain', [{ media_id: 'm_a.pdf' }]]);
    assert.equal(B.buildBulkMessagePayload({ ...ok, accountId: 's1', contactIds: ['c1'] }).attachments, undefined);
  });
});

describe('Bulk Actions log helpers', () => {
  const a = (status, extra = {}) => ({ status, runner: 'messaging', ...extra });
  it('Pending vs Completed toggle (cancelled / failed count as completed)', () => {
    const list = ['preparing', 'scheduled', 'in_progress', 'paused', 'completed', 'failed', 'cancelled'].map((s) => a(s));
    assert.deepEqual(B.filterActions(list, 'pending').map((x) => x.status), ['preparing', 'scheduled', 'in_progress', 'paused']);
    assert.deepEqual(B.filterActions(list, 'completed').map((x) => x.status), ['completed', 'failed', 'cancelled']);
  });
  it('which controls are offered when: messages any time, contacts jobs only on a schedule, edit only while paused', () => {
    assert.ok(B.canPause(a('in_progress')) && B.canPause(a('scheduled')) && !B.canPause(a('paused')) && !B.canPause(a('completed')));
    assert.ok(B.canResume(a('paused')) && !B.canResume(a('in_progress')));
    assert.ok(B.canCancel(a('paused')) && !B.canCancel(a('completed')) && !B.canCancel(a('cancelled')));
    assert.ok(B.canRunNow(a('scheduled', { mode: 'scheduled' })) && B.canRunNow(a('in_progress', { schedule: { mode: 'drip' } })));
    assert.ok(!B.canRunNow(a('in_progress', { mode: 'now' })) && !B.canRunNow(a('completed', { mode: 'drip' })));
    const job = (status, schedule) => ({ status, runner: 'server', ...(schedule ? { schedule: { mode: schedule } } : {}) });
    assert.ok(!B.canPause(job('in_progress')) && !B.canResume(job('paused')), 'a contacts job that runs at once: cancel only');
    assert.ok(B.canPause(job('queued', 'drip')) && B.canPause(job('scheduled', 'scheduled')) && B.canResume(job('paused', 'drip')));
    assert.ok(B.canEditSchedule(job('paused', 'drip')) && !B.canEditSchedule(job('in_progress', 'drip')) && !B.canEditSchedule(job('paused')));
    assert.ok(B.canEditSchedule(a('paused', { schedule: { mode: 'now' } })) && !B.canEditSchedule(a('paused')), 'messages: any mode, records with a schedule');
    assert.ok(!B.canPause({ status: 'in_progress', runner: 'browser' }));
  });
  it('progress is capped and safe with no data', () => {
    assert.deepEqual(B.progressOf(a('in_progress', { stats: { eligible: 8, sent: 3, failed: 1 } })), { eligible: 8, done: 4, percent: 50 });
    assert.equal(B.progressOf(a('in_progress', { stats: { eligible: 2, sent: 5 } })).percent, 100);
    assert.deepEqual(B.progressOf({}), { eligible: 0, done: 0, percent: 0 });
  });
});

