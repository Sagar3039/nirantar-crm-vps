// Run with: node --test tests/call-recordings.test.js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRecordingParams, writeRecordingParams, filtersFromParams, rangeBounds, phoneKeyOf, isPhoneQuery,
  planRecordingQuery, degradePlan, whereClausesFor, matchesClientFilters, matchesText, phoneKeysOf,
  csvCell, recordingsToCsv, CSV_COLUMNS, retentionDaysLeft, retentionBadge, isTwilioMediaUrl, sanitizeRecording,
  carryOverflow, mergeRecordings, deleteInBatches, exportFileName, summarizeRows, noticeLabel, agentLabel,
  formatRecordingDate, DAY_MS,
} from '../src/components/recordings/recordingsQuery.js';

const localIso = (y, m, d) => new Date(y, m - 1, d).toISOString();

describe('CSV export', () => {
  it('quotes commas, quotes and line breaks', () => {
    assert.equal(csvCell('plain'), 'plain');
    assert.equal(csvCell('a,b'), '"a,b"');
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
    assert.equal(csvCell(' padded '), '" padded "');
    assert.equal(csvCell(null), '');
    assert.equal(csvCell(undefined), '');
    assert.equal(csvCell(42), '42');
    assert.equal(csvCell(-5), '-5');
    assert.equal(csvCell('+1 (555) 010-0100'), '+1 (555) 010-0100');
    assert.equal(csvCell('+SUM(A1)'), "'+SUM(A1)");
    assert.equal(csvCell(Number.NaN), '');
    assert.equal(csvCell(true), 'Yes');
  });

  it('neutralises formula injection in text cells', () => {
    assert.equal(csvCell('=HYPERLINK("http://x")'), `"'=HYPERLINK(""http://x"")"`);
    assert.equal(csvCell('+15551234567'), '+15551234567'); // plain numbers keep their +
    assert.equal(csvCell('-2+3'), "'-2+3");
    assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(csvCell('\tcmd'), "'\tcmd");
    assert.equal(csvCell('Ann = Bob'), 'Ann = Bob');
  });

  it('builds a header and one line per recording', () => {
    const csv = recordingsToCsv([
      {
        id: 'RE1', recording_sid: 'RE1', call_sid: 'CA1', contact_id: 'c1', created_date: '2026-11-19T14:05:00.000Z',
        kind: 'call', direction: 'outbound', contact_name: '=cmd|"/c calc"!A0', from_number: '+15550001111', to_number: '+15550002222',
        duration_seconds: 125, trigger: 'manual', recording_notice: false, status: 'completed', legal_hold: true, agent_email: 'pat@team.test',
      },
      { id: 'RE2', created_date: '2026-11-18T09:00:00.000Z', kind: 'voicemail', direction: 'inbound', status: 'absent' },
    ], { timeZone: 'UTC' });
    const lines = csv.split('\r\n');
    assert.equal(lines.length, 3);
    assert.equal(lines[0], CSV_COLUMNS.join(','));
    assert.ok(lines[1].startsWith('2026-11-19T14:05:00.000Z,2026-11-19 14:05,Call,Outbound,'));
    assert.ok(lines[1].includes(`"'=cmd|""/c calc""!A0"`), 'formula-looking names are prefixed and quoted');
    assert.ok(lines[1].includes("+15550001111,+15550002222,125,2:05,pat@team.test,Recorded by agent,Not announced,Completed,Yes,RE1,CA1,c1"));
    assert.ok(lines[2].includes(',Voicemail,Voicemail,'));
    assert.ok(lines[2].includes(',Unknown,No audio,No,RE2,,'));
  });

  it('names the file after the account and date', () => {
    assert.equal(exportFileName('Acme Plumbing, LLC', new Date(2026, 10, 9)), 'call-recordings-acme-plumbing-llc-2026-11-09.csv');
    assert.equal(exportFileName('', new Date(2026, 0, 1)), 'call-recordings-account-2026-01-01.csv');
  });
});

describe('URL params', () => {
  it('parses and validates', () => {
    const p = parseRecordingParams(new URLSearchParams('tab=settings&q=%20ann%20&kind=voicemail&dir=sideways&range=custom&from=2026-11-20&to=2026-11-01&agent=u1&contact=c%2F1&id=RE123'));
    assert.equal(p.tab, 'settings');
    assert.equal(p.q, 'ann');
    assert.equal(p.kind, 'voicemail');
    assert.equal(p.dir, 'all', 'unknown direction falls back');
    assert.equal(p.range, 'custom');
    assert.equal(p.from, '2026-11-01', 'reversed custom dates are swapped');
    assert.equal(p.to, '2026-11-20');
    assert.equal(p.agent, 'u1');
    assert.equal(p.contact, '', 'ids with slashes are rejected');
    assert.equal(p.id, 'RE123');
  });

  it('ignores bad dates and from/to without a custom range', () => {
    assert.equal(parseRecordingParams({ range: 'custom', from: '2026-02-30' }).from, '');
    const p = parseRecordingParams({ range: '7', from: '2026-01-01' });
    assert.equal(p.range, '7');
    assert.equal(p.from, '');
    assert.deepEqual(parseRecordingParams(null), {
      tab: 'recordings', q: '', kind: 'all', dir: 'all', range: 'all', from: '', to: '', agent: '', contact: '', id: '',
    });
  });

  it('writes patches, dropping defaults and stale dates, keeping unknown keys', () => {
    const cur = new URLSearchParams('range=custom&from=2026-11-01&to=2026-11-02&other=1&kind=call');
    const next = writeRecordingParams(cur, { range: '30', kind: 'all', q: '  bob ' });
    assert.equal(next.toString(), 'range=30&other=1&q=bob');
    assert.equal(cur.get('kind'), 'call', 'input is not mutated');
    assert.equal(writeRecordingParams(next, { range: 'all', q: '' }).toString(), 'other=1');
  });

  it('turns params into filters: phone numbers search phone_keys, names stay in the browser', () => {
    const now = new Date(2026, 10, 19, 15, 30);
    const f = filtersFromParams(parseRecordingParams({ q: '+1 (555) 000-1111', kind: 'call', dir: 'inbound', range: 'today', agent: 'u1', contact: 'c1' }), now);
    assert.deepEqual(f, {
      kind: 'call', direction: 'inbound', contactId: 'c1', agentUid: 'u1', phone: '5550001111',
      since: localIso(2026, 11, 19), until: '', text: '',
    });
    const g = filtersFromParams(parseRecordingParams({ q: 'Ann Lee' }), now);
    assert.equal(g.phone, '');
    assert.equal(g.text, 'Ann Lee');
    assert.equal(filtersFromParams(parseRecordingParams({ q: '555-01' }), now).phone, '', 'fewer than 7 digits is a text search');
  });

  it('computes date ranges in local time', () => {
    const now = new Date(2026, 10, 19, 15, 30);
    assert.deepEqual(rangeBounds({ range: '7' }, now), { since: localIso(2026, 11, 13), until: '' });
    assert.deepEqual(rangeBounds({ range: '30' }, now), { since: localIso(2026, 10, 21), until: '' });
    assert.deepEqual(rangeBounds({ range: 'custom', from: '2026-11-01', to: '2026-11-03' }, now), {
      since: localIso(2026, 11, 1), until: localIso(2026, 11, 4),
    });
    assert.deepEqual(rangeBounds({ range: 'all' }, now), { since: '', until: '' });
  });

  it('recognises phone searches', () => {
    assert.equal(phoneKeyOf('+44 20 7946 0958'), '2079460958');
    assert.equal(phoneKeyOf('555-0101'), '5550101');
    assert.equal(phoneKeyOf('12345'), '');
    assert.equal(isPhoneQuery('(555) 000-1111'), true);
    assert.equal(isPhoneQuery('Room 5550001'), false);
  });
});

describe('query plan', () => {
  const since = '2026-11-01T00:00:00.000Z';

  it('kind + direction + range all run on the server', () => {
    const plan = planRecordingQuery({ kind: 'voicemail', direction: 'inbound', since });
    assert.deepEqual(plan.server, { kind: 'voicemail', direction: 'inbound', since });
    assert.equal(plan.hasClientFilters, false);
    assert.deepEqual(whereClausesFor('acct', plan.server), [
      ['sub_account_id', '==', 'acct'],
      ['kind', '==', 'voicemail'],
      ['direction', '==', 'inbound'],
      ['created_date', '>=', since],
    ]);
  });

  it('only one of contact / phone / agent goes to the server; the rest is checked in the browser', () => {
    const plan = planRecordingQuery({ contactId: 'c1', phone: '5550001111', agentUid: 'u1', kind: 'call', since, until: '2026-12-01' });
    assert.deepEqual(plan.server, { contactId: 'c1', since, until: '2026-12-01' });
    assert.deepEqual(plan.client, { phone: '5550001111', agentUid: 'u1', kind: 'call' });
    assert.equal(plan.hasClientFilters, true);
    const phonePlan = planRecordingQuery({ phone: '5550001111', direction: 'outbound' });
    assert.deepEqual(whereClausesFor('acct', phonePlan.server), [
      ['sub_account_id', '==', 'acct'],
      ['phone_keys', 'array-contains', '5550001111'],
    ]);
    assert.deepEqual(phonePlan.client, { direction: 'outbound' });
    assert.deepEqual(whereClausesFor('acct', planRecordingQuery({ agentUid: 'u9' }).server)[1], ['agent_uid', '==', 'u9']);
  });

  it('degrades to the base index while composite indexes build', () => {
    const plan = degradePlan(planRecordingQuery({ kind: 'call', direction: 'inbound', since }));
    assert.deepEqual(plan.server, { since });
    assert.deepEqual(plan.client, { kind: 'call', direction: 'inbound' });
    assert.equal(plan.hasEqualityFilters, false);
  });

  it('checks browser-side filters, including docs without phone_keys / kind', () => {
    const old = { kind: undefined, direction: 'inbound', from_number: '+1 555 000 1111', to_number: '+15559998888', contact_id: 'c1' };
    assert.deepEqual(phoneKeysOf(old), ['5550001111', '5559998888']);
    assert.equal(matchesClientFilters(old, { kind: 'call', phone: '5559998888', contactId: 'c1' }), true);
    assert.equal(matchesClientFilters(old, { agentUid: 'u1' }), false);
    assert.equal(matchesClientFilters({ phone_keys: ['1112223333'] }, { phone: '5550001111' }), false);
    assert.equal(matchesClientFilters({ created_date: '2026-10-01' }, { since }), false);
  });

  it('text search covers names, emails and partial numbers', () => {
    const rec = { contact_name: 'Ann Lee', from_number: '+1 (555) 000-1111', agent_email: 'pat@team.test' };
    assert.equal(matchesText(rec, 'ann'), true);
    assert.equal(matchesText(rec, 'PAT@'), true);
    assert.equal(matchesText(rec, '000-11'), true);
    assert.equal(matchesText(rec, 'bob'), false);
    assert.equal(matchesText(rec, ''), true);
  });
});

describe('retention, hold and labels', () => {
  const now = Date.parse('2026-11-19T12:00:00.000Z');
  const created = (daysAgo) => new Date(now - daysAgo * DAY_MS).toISOString();

  it('counts down to automatic deletion', () => {
    assert.equal(retentionDaysLeft({ created_date: created(25) }, 30, now), 5);
    assert.equal(retentionBadge({ created_date: created(25) }, 30, now), 'Deletes in 5d');
    assert.equal(retentionBadge({ created_date: created(29.5) }, 30, now), 'Deletes in 1d');
    assert.equal(retentionBadge({ created_date: created(31) }, 30, now), 'Deletes today');
    assert.equal(retentionBadge({ created_date: created(10) }, 30, now), null, 'more than a week left');
  });

  it('never counts down for keep-forever or held recordings', () => {
    assert.equal(retentionDaysLeft({ created_date: created(25) }, 0, now), null);
    assert.equal(retentionDaysLeft({ created_date: created(25), legal_hold: true }, 30, now), null);
    assert.equal(retentionDaysLeft({ created_date: 'nope' }, 30, now), null);
  });

  it('labels the caller notice and the agent', () => {
    assert.equal(noticeLabel({ recording_notice: true }), 'Announced');
    assert.equal(noticeLabel({ recording_notice: false }), 'Not announced');
    assert.equal(noticeLabel({}), 'Unknown');
    assert.equal(agentLabel({ agent_uid: 'u1' }, (uid) => (uid === 'u1' ? 'pat@team.test' : '')), 'pat@team.test');
    assert.equal(agentLabel({ started_by_email: 'old@team.test' }), 'old@team.test');
  });

  it('formats dates in the sub-account time zone and survives a bad zone', () => {
    const s = formatRecordingDate('2026-11-19T14:05:00.000Z', 'America/New_York', 'en-US');
    assert.match(s, /Nov 19, 2026/);
    assert.match(s, /9:05/);
    assert.ok(formatRecordingDate('2026-11-19T14:05:00.000Z', 'Not/AZone', 'en-US').includes('2026'));
    assert.equal(formatRecordingDate('', 'UTC'), '—');
  });
});

describe('audio URLs', () => {
  it('treats Twilio media URLs as non-playable', () => {
    assert.equal(isTwilioMediaUrl('https://api.twilio.com/2010-04-01/Accounts/AC1/Recordings/RE1.mp3'), true);
    assert.equal(isTwilioMediaUrl('https://API.TWILIO.COM/x'), true);
    assert.equal(isTwilioMediaUrl('https://storage.googleapis.com/b/rec.mp3'), false);
    assert.equal(isTwilioMediaUrl('https://twilio.com.evil.test/x'), false);
    assert.equal(isTwilioMediaUrl(null), false);
    const rec = { id: 'RE1', recording_url: 'https://api.twilio.com/x.mp3', media_url: 'https://cdn.test/a.mp3' };
    const clean = sanitizeRecording(rec);
    assert.equal(clean.recording_url, undefined);
    assert.equal(clean.media_url, 'https://cdn.test/a.mp3');
    assert.equal(rec.recording_url, 'https://api.twilio.com/x.mp3', 'input untouched');
    const plain = { id: 'RE2' };
    assert.equal(sanitizeRecording(plain), plain);
  });
});

describe('paging helpers', () => {
  const r = (id, day) => ({ id, created_date: `2026-11-${String(day).padStart(2, '0')}T00:00:00.000Z` });

  it('merges pages by id, newest first', () => {
    assert.deepEqual(mergeRecordings([r('a', 3), r('b', 2)], [r('b', 2), r('c', 1)]).map((x) => x.id), ['a', 'b', 'c']);
  });

  it('keeps rows pushed off the live first page', () => {
    const prev = [r('a', 5), r('b', 4), r('c', 3)];
    const next = [r('new', 6), r('a', 5), r('b', 4)];
    assert.deepEqual(carryOverflow(prev, next, true).map((x) => x.id), ['c']);
    assert.deepEqual(carryOverflow(prev, next, false), [], 'a short page means nothing was pushed off');
  });

  it('summarises loaded rows', () => {
    const s = summarizeRows([{ duration_seconds: 60 }, { duration_seconds: 120, kind: 'voicemail' }, { status: 'failed' }]);
    assert.deepEqual(s, { total: 3, seconds: 180, voicemails: 1, average: 90 });
  });
});

describe('bulk delete', () => {
  it('runs batches of 100 and keeps counting after a batch fails', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `RE${i}`);
    const calls = [];
    const res = await deleteInBatches(ids, async (batch) => {
      calls.push(batch.length);
      if (calls.length === 2) throw new Error('Network down');
      return { deleted: batch.length - 1, failed: [{ recordingSid: batch[0], error: 'On hold' }] };
    });
    assert.deepEqual(calls, [100, 100, 50]);
    assert.equal(res.deleted, 99 + 49);
    assert.equal(res.failed.length, 1 + 100 + 1);
    assert.equal(res.failed.filter((f) => f.error === 'Network down').length, 100);
    assert.equal(res.deletedIds.length, 148);
    assert.ok(!res.deletedIds.includes('RE0'));
    assert.ok(!res.deletedIds.includes('RE150'));
  });
});
