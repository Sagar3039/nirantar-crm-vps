/**
 * Call recording client helpers: player status classification, seek-slider text, keyboard shortcuts, recording SID
 * extraction (never URLs), Twilio-link stripping, paging dedupe, the in-call elapsed counter and the after-call log.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as P from '../src/lib/recordingPlayback.js';
import * as L from '../src/lib/callLog.js';

const NOW = Date.parse('2026-11-19T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3600000).toISOString();
const SID = 'RE0123456789abcdef0123456789abcdef';

describe('classifyRecordingStatus', () => {
  it('plays completed recordings and Activity-derived entries without a status', () => {
    assert.equal(P.classifyRecordingStatus({ status: 'completed' }, NOW), 'ready');
    assert.equal(P.classifyRecordingStatus({}, NOW), 'ready');
    assert.equal(P.classifyRecordingStatus(null, NOW), 'ready');
  });

  it('treats absent and failed as "no audio" (no spinner)', () => {
    assert.equal(P.classifyRecordingStatus({ status: 'absent', created_date: hoursAgo(1) }, NOW), 'failed');
    assert.equal(P.classifyRecordingStatus({ status: 'failed' }, NOW), 'failed');
    assert.equal(P.classifyRecordingStatus({ status: 'FAILED' }, NOW), 'failed');
  });

  it('shows recording / processing while recent', () => {
    assert.equal(P.classifyRecordingStatus({ status: 'in-progress', created_date: hoursAgo(1) }, NOW), 'recording');
    assert.equal(P.classifyRecordingStatus({ status: 'paused', created_date: hoursAgo(1) }, NOW), 'recording');
    assert.equal(P.classifyRecordingStatus({ status: 'processing', created_date: hoursAgo(2) }, NOW), 'processing');
    assert.equal(P.classifyRecordingStatus({ status: 'mystery', created_date: hoursAgo(2) }, NOW), 'processing');
  });

  it('gives up on stale or undatable unknown statuses', () => {
    assert.equal(P.classifyRecordingStatus({ status: 'in-progress', created_date: hoursAgo(25) }, NOW), 'failed');
    assert.equal(P.classifyRecordingStatus({ status: 'processing', created_date: hoursAgo(48) }, NOW), 'failed');
    assert.equal(P.classifyRecordingStatus({ status: 'mystery', created_date: hoursAgo(30) }, NOW), 'failed');
    assert.equal(P.classifyRecordingStatus({ status: 'mystery' }, NOW), 'failed');
    // a completed recording never goes stale
    assert.equal(P.classifyRecordingStatus({ status: 'completed', created_date: hoursAgo(500) }, NOW), 'ready');
  });
});

describe('seek slider text', () => {
  it('speaks durations', () => {
    assert.equal(P.formatSpokenDuration(0), '0 seconds');
    assert.equal(P.formatSpokenDuration(1), '1 second');
    assert.equal(P.formatSpokenDuration(65), '1 minute 5 seconds');
    assert.equal(P.formatSpokenDuration(180), '3 minutes');
    assert.equal(P.formatSpokenDuration(3725.9), '1 hour 2 minutes 5 seconds');
    assert.equal(P.formatSpokenDuration('junk'), '0 seconds');
  });

  it('builds aria-valuetext "X of Y"', () => {
    assert.equal(P.seekValueText(65, 180), '1 minute 5 seconds of 3 minutes');
    assert.equal(P.seekValueText(12.7, 0), '12 seconds');
  });
});

describe('player keyboard shortcuts', () => {
  const act = (key, extra = {}) => P.playerKeyAction({ key, ...extra });
  it('maps play/pause, skip and speed keys', () => {
    assert.deepEqual(act(' '), { type: 'toggle' });
    assert.deepEqual(act('k'), { type: 'toggle' });
    assert.deepEqual(act('K'), { type: 'toggle' });
    assert.deepEqual(act('ArrowLeft'), { type: 'seek', delta: -10 });
    assert.deepEqual(act('j'), { type: 'seek', delta: -10 });
    assert.deepEqual(act('ArrowRight'), { type: 'seek', delta: 10 });
    assert.deepEqual(act('l'), { type: 'seek', delta: 10 });
    assert.deepEqual(act('<', { shiftKey: true }), { type: 'speed', direction: -1 });
    assert.deepEqual(act('>', { shiftKey: true }), { type: 'speed', direction: 1 });
    assert.deepEqual(act(',', { shiftKey: true }), { type: 'speed', direction: -1 });
    assert.deepEqual(act('.', { shiftKey: true }), { type: 'speed', direction: 1 });
  });

  it('leaves browser shortcuts, buttons and other keys alone', () => {
    assert.equal(act(' ', { targetTag: 'button' }), null); // the button activates itself
    assert.deepEqual(act(' ', { targetTag: 'INPUT' }), { type: 'toggle' });
    assert.equal(act('l', { ctrlKey: true }), null);
    assert.equal(act('ArrowLeft', { metaKey: true }), null);
    assert.equal(act('ArrowLeft', { shiftKey: true }), null);
    assert.equal(act('a'), null);
    assert.equal(act('Tab'), null);
  });

  it('steps speed within bounds', () => {
    assert.equal(P.stepSpeed(1, 1), 1.25);
    assert.equal(P.stepSpeed(1, -1), 0.75);
    assert.equal(P.stepSpeed(2, 1), 2);
    assert.equal(P.stepSpeed(0.75, -1), 0.75);
    assert.equal(P.stepSpeed(3, 1), 1.25); // unknown speed restarts from 1x
  });
});

describe('recording SIDs and Twilio links', () => {
  it('takes the SID from the fields, else from an old description - never a URL', () => {
    assert.equal(P.activityRecordingSid({ recording_sid: SID }), SID);
    assert.equal(P.activityRecordingSid({ last_recording_sid: ` ${SID} ` }), SID);
    const description = `https://api.twilio.com/2010-04-01/Accounts/AC1/Recordings/${SID}.mp3 (14s)`;
    assert.equal(P.activityRecordingSid({ description }), SID);
    assert.equal(P.activityRecordingSid({ recording_url: 'https://evil.example/a.mp3', description: 'no sid here' }), null);
    assert.equal(P.activityRecordingSid(null), null);
    assert.equal(P.isRecordingSid(SID), true);
    assert.equal(P.isRecordingSid('CA0123456789abcdef0123456789abcdef'), false);
  });

  it('strips recording links from text', () => {
    const description = `https://api.twilio.com/2010-04-01/Accounts/AC1/Recordings/${SID}.mp3 (14s)`;
    assert.equal(P.stripRecordingUrls(description), 'Recording (14s)');
    assert.equal(P.stripRecordingUrls('Left a message: http://cdn.example.com/x/vm.wav?sig=1 thanks'), 'Left a message: Recording thanks');
    assert.equal(P.stripRecordingUrls('Duration: 1m 5s. Status: completed.'), 'Duration: 1m 5s. Status: completed.');
    assert.equal(P.stripRecordingUrls('See https://example.com/pricing'), 'See https://example.com/pricing');
    assert.equal(P.stripRecordingUrls(undefined), undefined);
  });
});

describe('paging dedupe', () => {
  it('appends only new ids', () => {
    const out = P.mergeUniqueById([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }, null, { id: 'c' }]);
    assert.deepEqual(out.map((r) => r.id), ['a', 'b', 'c']);
  });
});

describe('in-call recording control', () => {
  it('counts elapsed time from the server start time, else 0', () => {
    assert.equal(P.elapsedSince(new Date(NOW - 65000).toISOString(), NOW), 65);
    assert.equal(P.elapsedSince(NOW - 5000, NOW), 5);
    assert.equal(P.elapsedSince(null, NOW), 0);
    assert.equal(P.elapsedSince('not a date', NOW), 0);
    assert.equal(P.elapsedSince(NOW + 10000, NOW), 0);
    assert.equal(P.recordingStartFrom({ startTime: 'x' }), 'x');
    assert.equal(P.recordingStartFrom({ state: 'recording' }), null);
  });

  it('surfaces the server refusal message', () => {
    assert.equal(P.recordingErrorMessage(new Error('Only an admin can stop an automatic recording.')), 'Only an admin can stop an automatic recording.');
    assert.equal(P.recordingErrorMessage(new Error('FAILED_PRECONDITION: The recording notice did not play.')), 'The recording notice did not play.');
    assert.equal(P.recordingErrorMessage(new Error('internal')), 'Recording action failed. Please try again.');
    assert.equal(P.recordingErrorMessage(null, 'x'), 'x');
  });
});

describe('after-call log', () => {
  it('only adds what the agent entered to the existing Activity', () => {
    const patch = L.afterCallPatch({ disposition: 'Interested', notes: 'Call back Friday', hadRecording: true, now: NOW });
    assert.deepEqual(patch, { disposition: 'Interested', notes: 'Call back Friday', has_recording: true, updated_date: new Date(NOW).toISOString() });
    const plain = L.afterCallPatch({ disposition: '', notes: '', hadRecording: false, now: NOW });
    assert.equal('has_recording' in plain, false); // never clears a recording the server marked
    for (const field of ['status', 'created_date', 'duration_seconds', 'description']) assert.equal(field in plain, false);
    assert.equal(plain.disposition, 'Completed');
  });

  it('builds a full Activity when the server has none', () => {
    const a = L.newCallActivity({
      dialed: '+919876543210', fromNumber: '+15550001111', callSid: 'CA1', contact: { id: 'c1', first_name: 'Ann', last_name: 'Lee' },
      ownerEmail: 'me@x.com', accountId: 'acc', durationSeconds: 65, formattedDuration: '1m 5s', disposition: 'Interested',
      notes: 'hi', hadRecording: true, now: NOW,
    });
    assert.equal(a.has_recording, true);
    assert.equal(a.contact_id, 'c1');
    assert.equal(a.contact_name, 'Ann Lee');
    assert.equal(a.description, 'Duration: 1m 5s. Disposition: Interested. Notes: hi');
    assert.equal(a.created_date, new Date(NOW).toISOString());
  });

  it('looks contacts up by a bounded set of phone formats', () => {
    const c = L.phoneLookupCandidates('+91 98765 43210');
    assert.ok(c.includes('+919876543210'));
    assert.ok(c.includes('9876543210'));
    assert.ok(c.includes('+91 9876543210'));
    assert.ok(c.length <= 30);
    const local = L.phoneLookupCandidates('09876543210');
    assert.ok(local.includes('+919876543210'));
    assert.ok(local.includes('9876543210'));
    assert.deepEqual(L.phoneLookupCandidates('123'), []);
    assert.deepEqual(L.phoneLookupCandidates(''), []);
  });
});

// ---- Source checks for the wiring that can't run under node (React components / Firebase) ----
describe('call recording wiring (source)', () => {
  const read = (rel) => fs.readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
  const between = (src, start, end) => {
    const from = src.indexOf(start);
    assert.ok(from >= 0, `found ${start}`);
    const to = src.indexOf(end, from + start.length);
    assert.ok(to > from, `found ${end} after ${start}`);
    return src.slice(from, to);
  };

  it('dialer: a new call forgets the previous CallSid, and notes are never logged on the previous call', () => {
    const src = read('components/Dialer.jsx');
    const dial = between(src, 'const dialNumber = async', 'const dial = () =>');
    const reset = dial.indexOf('currentCallSidRef.current = null');
    assert.ok(reset >= 0 && reset < dial.indexOf('getTwilioVoiceToken('), 'cleared before anything can fail');
    assert.ok(dial.lastIndexOf('currentCallSidRef.current = null') < dial.indexOf('device.connect('), 'and again right before connecting');
    const done = between(src, 'const doneAfterCall = async', 'useEffect(() => () => {');
    assert.match(done, /const callSid = currentCallSidRef\.current;[\s\S]*?currentCallSidRef\.current = null;/);
    assert.match(done, /Couldn't save call notes - copy them before closing/);
    assert.match(done, /\} catch \(err\) \{\s*reportNotSaved\(err\);/, 'a failed fallback save is shown, not only logged');
    assert.match(src, /onRecordingStateChange=\{markCallRecorded\}/);
    assert.match(src, /const markCallRecorded = useCallback\(/);
  });

  it('recording control: the state sync does not restart when the parent re-renders', () => {
    const src = read('components/recordings/CallRecordingControl.jsx');
    assert.match(src, /onStateChangeRef\.current\?\.\(next\)/);
    assert.match(src, /const apply = useCallback\(\(next\) => \{[\s\S]*?\}, \[\]\);/);
    assert.match(src, /if \(!retryFinished\) syncedRef\.current = false;/, 'an interrupted sync runs again');
  });

  it('recording details show only the typed notes, never the Activity description', () => {
    const fn = between(read('lib/recordingService.js'), 'export async function fetchCallActivity', '// ---- Delete ----');
    assert.match(fn, /notes: typeof a\.notes === "string" \? a\.notes : ""/);
    assert.doesNotMatch(fn, /a\.description/);
  });

  it('dialer voicemail tab: live first page + "Load more", deduped by id', () => {
    const tab = between(read('components/DialerTabs.jsx'), 'export function VoicemailTab', 'export function QueueTab');
    assert.match(tab, /subscribeFirstPage\(\s*\{ accountId, kind: "voicemail", pageSize: VOICEMAIL_PAGE \}/);
    assert.match(tab, /fetchRecordingsPage\(\{[\s\S]*?cursor/);
    assert.match(tab, /mergeUniqueById\(page1\.items, more\.items\)/);
  });

  it('onboarding saves the recording notice through the saveRecordingSettings callable (admins only)', () => {
    const src = read('components/onboarding/OnboardingWizard.jsx');
    assert.doesNotMatch(src, /"settings\.call_recording_notice"/, 'no browser write of the recording policy');
    const save = between(src, 'const saveTelephonyPreferences = async', 'const handleNext = async');
    assert.match(save, /updateDoc\(doc\(db, "SubAccount", accountId\), \{\s*"settings\.auto_missed_call_text_back"/);
    assert.match(save, /if \(!canManageRecordings\(getScopedUser\(user, accountId\)\)\) return;/);
    assert.match(save, /await loadRecordingSettings\(accountId\)[\s\S]*?saveRecordingSettings\(accountId, \{ \.\.\.current, notice: callRecordingEnabled \}\)/);
    assert.match(save, /toast\.error\(/);
  });

  it('editing a sub-account keeps the stored call-recording settings', () => {
    const src = read('pages/SubAccounts.jsx');
    const edit = between(src, 'if (editing) {', 'toast.success("Sub-account updated successfully")');
    assert.ok(edit.indexOf('withCurrentRecordingSettings(editing') >= 0);
    assert.ok(edit.indexOf('withCurrentRecordingSettings(editing') < edit.indexOf('_updateDoc("SubAccount", editing'));
  });
});
