// Run with: node --test tests/data-rights.test.js
// Pure helpers of the export / deletion / legal hold screens (src/lib/dataRightsModel.js).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  exportStepLabel, exportPercent, formatBytes, exportStatusText, exportInProgress, exportDownloadable, timeLeftLabel,
  formatDeletionDate, nameMatches, windowLabel, releaseHoldConsequence, holdPlacedText, exportRetryDelay, EXPORT_RETRY_LIMIT,
  deletionConfirmWord,
} from '../src/lib/dataRightsModel.js';
import { typeToConfirmLocked, typeToConfirmWord } from '../src/lib/typeToConfirm.js';

const NOW = Date.UTC(2026, 10, 19, 12, 0, 0);
const HOUR = 3600000;
const iso = (ms) => new Date(ms).toISOString();

describe('export progress', () => {
  it('names each step in plain words', () => {
    assert.equal(exportStepLabel('Contact'), 'contacts');
    assert.equal(exportStepLabel('FormSubmission'), 'form submissions');
    assert.equal(exportStepLabel('Company'), 'companies');
    assert.equal(exportStepLabel('Deal'), 'opportunities');
    assert.equal(exportStepLabel('PayProduct'), 'payment products');
    assert.equal(exportStepLabel('ChatSession.messages'), 'website chat messages');
    assert.equal(exportStepLabel('_files'), 'list of uploaded files');
    assert.equal(exportStepLabel('LessonProgress'), 'lesson progress');
    assert.equal(exportStepLabel(''), '');
  });

  it('never shows 100% before the file is ready', () => {
    assert.equal(exportPercent(null), 0);
    assert.equal(exportPercent({ status: 'running', steps_done: 0, steps_total: 0 }), 0);
    assert.equal(exportPercent({ status: 'running', steps_done: 45, steps_total: 90 }), 50);
    assert.equal(exportPercent({ status: 'finalizing', steps_done: 90, steps_total: 90 }), 99);
    assert.equal(exportPercent({ status: 'ready', steps_done: 1, steps_total: 90 }), 100);
  });

  it('formats sizes', () => {
    assert.equal(formatBytes(0), '0 KB');
    assert.equal(formatBytes(-5), '0 KB');
    assert.equal(formatBytes(100), '1 KB');
    assert.equal(formatBytes(2048), '2 KB');
    assert.equal(formatBytes(5.5 * 1024 * 1024), '5.5 MB');
    assert.equal(formatBytes(3 * 1024 * 1024 * 1024), '3.00 GB');
  });

  it('says what is happening for every state', () => {
    assert.equal(exportStatusText(null), '');
    assert.equal(exportStatusText({ status: 'running', current: 'Contact', records: 1234 }), 'Exporting contacts. 1,234 records so far.');
    assert.equal(exportStatusText({ status: 'running', records: 1 }), 'Exporting. 1 record so far.');
    assert.equal(exportStatusText({ status: 'finalizing', records: 50000 }), 'Putting 50,000 records into one file.');
    assert.equal(
      exportStatusText({ status: 'ready', records: 10, size_bytes: 2 * 1024 * 1024, expires_at: iso(NOW + 23 * HOUR) }, NOW),
      'Ready: 10 records, 2.0 MB. The file is deleted in 23 hours.'
    );
    assert.equal(exportStatusText({ status: 'failed', error: 'Too large.' }), 'Too large.');
    assert.match(exportStatusText({ status: 'expired' }), /deleted after 24 hours/);
  });

  it('knows when to keep going and when the file can be downloaded', () => {
    assert.equal(exportInProgress({ status: 'running' }), true);
    assert.equal(exportInProgress({ status: 'finalizing' }), true);
    assert.equal(exportInProgress({ status: 'ready' }), false);
    assert.equal(exportInProgress(null), false);
    assert.equal(exportDownloadable({ status: 'ready', expires_at: iso(NOW + HOUR) }, NOW), true);
    assert.equal(exportDownloadable({ status: 'ready', expires_at: iso(NOW - 1) }, NOW), false);
    assert.equal(exportDownloadable({ status: 'running', expires_at: iso(NOW + HOUR) }, NOW), false);
  });
});

describe('deletion screens', () => {
  it('counts down in words', () => {
    assert.equal(timeLeftLabel(iso(NOW - 1), NOW), 'now');
    assert.equal(timeLeftLabel('nonsense', NOW), 'now');
    assert.equal(timeLeftLabel(iso(NOW + 30 * 60000), NOW), 'in less than an hour');
    assert.equal(timeLeftLabel(iso(NOW + HOUR), NOW), 'in 1 hour');
    assert.equal(timeLeftLabel(iso(NOW + 23.6 * HOUR), NOW), 'in 24 hours');
    assert.equal(timeLeftLabel(iso(NOW + 7 * 24 * HOUR), NOW), 'in 7 days');
    assert.equal(timeLeftLabel(iso(NOW + 13.9 * 24 * HOUR), NOW), 'in 13 days');
  });

  it('shows the deletion date with a time, in the time zone given', () => {
    assert.equal(formatDeletionDate('x'), '');
    const s = formatDeletionDate('2026-11-26T10:00:00.000Z', 'UTC');
    assert.match(s, /26 Nov 2026/);
    assert.match(s, /10:00/);
    assert.match(formatDeletionDate('2026-11-26T10:00:00.000Z', 'Asia/Kolkata'), /3:30/);
    assert.ok(formatDeletionDate('2026-11-26T10:00:00.000Z', 'Not/AZone').length > 0, 'a bad time zone falls back');
  });

  it('checks the typed name like the server does', () => {
    assert.equal(nameMatches('Acme Dental', 'Acme Dental'), true);
    assert.equal(nameMatches('  Acme Dental ', 'Acme Dental'), true);
    assert.equal(nameMatches('acme dental', 'Acme Dental'), false);
    assert.equal(nameMatches('Acme', 'Acme Dental'), false);
    assert.equal(nameMatches('', ''), false);
    assert.equal(nameMatches(undefined, null), false);
  });

  it('describes undo windows', () => {
    assert.equal(windowLabel(24), '24 hours');
    assert.equal(windowLabel(168), '7 days');
    assert.equal(windowLabel(336), '14 days');
    assert.equal(windowLabel(30), '30 hours');
    assert.equal(windowLabel(0), '');
  });
});

describe('legal hold', () => {
  const created = (daysAgo) => ({ created_date: iso(NOW - daysAgo * 24 * HOUR) });

  it('says what releasing a hold will do, given the retention period', () => {
    assert.match(releaseHoldConsequence(created(10), 0, NOW), /Nothing deletes it automatically/);
    assert.match(releaseHoldConsequence(created(10), 30, NOW), /deletes it in 20 days/);
    assert.match(releaseHoldConsequence(created(29.5), 30, NOW), /deletes it in 1 day\./);
    assert.match(releaseHoldConsequence(created(40), 30, NOW), /deleted automatically within a day/);
    assert.match(releaseHoldConsequence({}, 30, NOW), /30-day retention period/);
  });

  it('says who placed the hold and when', () => {
    assert.equal(holdPlacedText({ legal_hold: false, legal_hold_set_by_email: 'a@b.c' }), '');
    assert.equal(holdPlacedText({ legal_hold: true }), '');
    assert.equal(holdPlacedText({ legal_hold: true, legal_hold_set_by_email: 'ada@x.test' }), 'Placed by ada@x.test');
    assert.match(holdPlacedText({ legal_hold: true, legal_hold_set_at: '2026-11-03T09:00:00.000Z', legal_hold_set_by_email: 'ada@x.test' }, 'UTC'), /^Placed 3 Nov 2026, .* by ada@x\.test$/);
  });
});

describe('export keeps going when the server is busy', () => {
  const err = (code) => Object.assign(new Error(code), { code: `functions/${code}` });

  it('waits and asks again, longer each time, when the function is busy, unreachable or had a passing error', () => {
    const half = () => 0.5;
    assert.equal(exportRetryDelay(err('resource-exhausted'), 1, half), 1500);
    assert.equal(exportRetryDelay(err('resource-exhausted'), 2, half), 3000);
    assert.equal(exportRetryDelay(err('unavailable'), 3, half), 6000);
    assert.equal(exportRetryDelay(err('deadline-exceeded'), 5, half), 22500, 'capped at 30 s');
    assert.equal(exportRetryDelay(err('internal'), 1, () => 0), 1000);
    assert.equal(exportRetryDelay(err('internal'), 1, () => 1), 2000);
    assert.equal(exportRetryDelay({ code: 'unavailable' }, 1, half), 1500, 'a code without the functions/ prefix too');
  });

  it('stops at once for errors that waiting cannot fix, and after the last retry', () => {
    for (const code of ['permission-denied', 'failed-precondition', 'not-found', 'invalid-argument', 'unauthenticated']) {
      assert.equal(exportRetryDelay(err(code), 1), null, code);
    }
    assert.equal(exportRetryDelay(new Error('no code'), 1), null);
    assert.equal(exportRetryDelay(null, 1), null);
    assert.ok(exportRetryDelay(err('unavailable'), EXPORT_RETRY_LIMIT) > 0);
    assert.equal(exportRetryDelay(err('unavailable'), EXPORT_RETRY_LIMIT + 1), null);
    assert.equal(exportRetryDelay(err('unavailable'), 0), null);
  });
});

describe('type-to-confirm', () => {
  it('a workspace without a name is confirmed with its id, never with nothing', () => {
    assert.equal(deletionConfirmWord('Acme Dental', 's1'), 'Acme Dental');
    assert.equal(deletionConfirmWord('  Acme Dental  ', 's1'), 'Acme Dental');
    for (const blank of ['', '   ', null, undefined]) assert.equal(deletionConfirmWord(blank, 's1'), 's1');
  });

  it('the confirm dialog compares trimmed words on both sides, and a blank word asks for nothing', () => {
    assert.equal(typeToConfirmWord('  Acme  '), 'Acme');
    assert.equal(typeToConfirmLocked('  Acme  ', 'Acme'), false, 'a name with spaces around it can be confirmed');
    assert.equal(typeToConfirmLocked('Acme', '  Acme '), false);
    assert.equal(typeToConfirmLocked('Acme', 'acme'), true);
    assert.equal(typeToConfirmLocked('Acme', ''), true);
    assert.equal(typeToConfirmLocked('ada@x.test', 'ada@x.test'), false);
    assert.equal(typeToConfirmLocked('ada@x.test', 'ada@x.tes'), true);
    assert.equal(typeToConfirmLocked('   ', ''), false, 'blank: nothing to type (callers pass a name or an id)');
    assert.equal(typeToConfirmLocked(undefined, ''), false);
    assert.equal(typeToConfirmLocked(deletionConfirmWord('  ', 'sub_42'), ''), true, 'an unnamed workspace still needs its id');
    assert.equal(typeToConfirmLocked(deletionConfirmWord('  ', 'sub_42'), 'sub_42'), false);
  });
});
