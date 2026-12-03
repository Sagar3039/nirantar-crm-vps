/**
 * Calendars / booking sweep (docs/audit/CALENDARS_SWEEP_2026-11-22.md): time zone defaults for schedules and custom
 * hours, the zone-mismatch hint, date-specific hours validation, upcoming list, staff moves (edit + drag) resetting
 * reminders, booking-page time zone and "slot gone" handling. Pure modules plus a few source checks for wiring.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  TIMEZONES, defaultCalendarTimezone, scheduleZoneLabel, ianaOfScheduleZone, IST_SCHEDULE_ZONE, LEGACY_DEFAULT_SCHEDULE_ZONE,
} from '../src/components/settings/calendar/constants.js';
import * as M from '../src/components/calendar/calendarModel.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(root, p), 'utf8');

describe('C1: default time zone of new schedules and custom hours', () => {
  it('Chrome on Indian PCs reports "Asia/Calcutta": that is IST, never New York', () => {
    assert.equal(defaultCalendarTimezone('Asia/Calcutta'), IST_SCHEDULE_ZONE);
    assert.equal(defaultCalendarTimezone('Asia/Kolkata'), IST_SCHEDULE_ZONE);
  });

  it('a zone missing from the short list keeps its own name instead of becoming New York', () => {
    const label = defaultCalendarTimezone('Asia/Kathmandu');
    assert.match(label, /^GMT\+05:45 Asia\/Kathmandu \(/);
    assert.equal(ianaOfScheduleZone(label), 'Asia/Kathmandu');
    assert.notEqual(defaultCalendarTimezone('Not/AZone'), LEGACY_DEFAULT_SCHEDULE_ZONE);
  });

  it('the sub-account zone comes first, then the viewer zone', () => {
    assert.equal(defaultCalendarTimezone('Asia/Dubai', 'Asia/Kolkata'), 'GMT+04:00 Asia/Dubai (GST)');
    assert.equal(defaultCalendarTimezone('', 'Asia/Kolkata'), IST_SCHEDULE_ZONE);
    assert.equal(defaultCalendarTimezone(undefined, 'Europe/London'), 'GMT+00:00 Europe/London (GMT)');
  });

  it('labels round-trip to IANA names (what the server reads)', () => {
    for (const t of TIMEZONES) assert.ok(ianaOfScheduleZone(t.value), t.value);
    assert.equal(ianaOfScheduleZone(LEGACY_DEFAULT_SCHEDULE_ZONE), 'America/New_York');
    assert.equal(ianaOfScheduleZone('Asia/Calcutta'), 'Asia/Kolkata');
    assert.equal(scheduleZoneLabel('Asia/Calcutta'), IST_SCHEDULE_ZONE);
    assert.equal(scheduleZoneLabel('nope'), '');
  });

  it('the calendar editor no longer falls back to the first list entry (New York)', () => {
    const editor = src('src/components/settings/calendar/CalendarEditorDialog.jsx');
    assert.doesNotMatch(editor, /TIMEZONES\[0\]/);
    assert.match(editor, /defaultCalendarTimezone\(/);
  });

  it('the reset dialog no longer promises New York', () => {
    assert.doesNotMatch(src('src/components/settings/CalendarSettingsTab.jsx'), /time zone to New York/);
  });
});

describe('C2: zone mismatch hint (schedule vs sub-account)', () => {
  const nov = new Date('2026-11-24T12:00:00Z');
  it('New York hours in an Indian account: 8:00 AM there is 6:30 PM IST', () => {
    assert.deepEqual(M.zoneMismatch(LEGACY_DEFAULT_SCHEDULE_ZONE, 'Asia/Kolkata', nov), { scheduleZone: 'America/New_York', accountZone: 'Asia/Kolkata', example: '6:30 PM' });
    assert.deepEqual(M.zoneMismatch(LEGACY_DEFAULT_SCHEDULE_ZONE, 'Asia/Calcutta', nov)?.example, '6:30 PM');
  });
  it('no hint when they agree or the account zone is unknown', () => {
    assert.equal(M.zoneMismatch(IST_SCHEDULE_ZONE, 'Asia/Kolkata', nov), null);
    assert.equal(M.zoneMismatch(IST_SCHEDULE_ZONE, 'Asia/Calcutta', nov), null);
    assert.equal(M.zoneMismatch(IST_SCHEDULE_ZONE, '', nov), null);
    assert.equal(M.zoneMismatch('GMT+00:00 UTC (UTC)', 'Europe/London', nov), null); // same offset in November
  });
});

describe('C4: date-specific hours', () => {
  it('an end at or before the start is refused (it used to block the whole day silently)', () => {
    assert.equal(M.overrideError({ date: '2026-12-01', unavailable: false, startTime: '05:00 PM', endTime: '09:00 AM' }), 'The end time must be after the start time.');
    assert.equal(M.overrideError({ date: '2026-12-01', unavailable: false, startTime: '09:00 AM', endTime: '09:00 AM' }), 'The end time must be after the start time.');
    assert.equal(M.overrideError({ date: '2026-12-01', unavailable: false, startTime: '09:00 AM', endTime: '01:00 PM' }), '');
    assert.equal(M.overrideError({ date: '2026-12-01', unavailable: false, startTime: '06:00 PM', endTime: '12:00 AM' }), ''); // until midnight
    assert.equal(M.overrideError({ date: '2026-12-01', unavailable: true, startTime: '05:00 PM', endTime: '09:00 AM' }), '');
    assert.equal(M.overrideError({ date: '', unavailable: true }), 'Pick a date first.');
  });
  it('both override dialogs use the check', () => {
    assert.match(src('src/components/settings/CalendarSettingsTab.jsx'), /overrideError\(/);
    assert.match(src('src/components/settings/calendar/CalendarEditorDialog.jsx'), /overrideError\(/);
  });
});

describe('C5/C6: appointments list, staff moves and drag to reschedule', () => {
  const now = Date.parse('2026-11-24T00:00:00Z');
  it('Upcoming leaves out cancelled bookings and sorts by time', () => {
    const list = [
      { id: 'b', start_time: '2026-11-26T10:00:00Z', status: 'scheduled' },
      { id: 'c', start_time: '2026-11-25T10:00:00Z', status: 'cancelled' },
      { id: 'a', start_time: '2026-11-25T09:00:00Z', status: 'rescheduled' },
      { id: 'old', start_time: '2026-11-20T09:00:00Z', status: 'scheduled' },
    ];
    assert.deepEqual(M.upcomingAppointments(list, now).map((a) => a.id), ['a', 'b']);
  });

  it('moving an appointment resets its reminders and records the move; same time changes nothing', () => {
    const before = { start_time: '2026-11-25T09:00:00.000Z', reminders_sent: { 1440: 'x' } };
    assert.deepEqual(M.movedFields(before, '2026-11-26T09:00:00.000Z', '2026-11-24T00:00:00.000Z'), {
      previous_start_time: '2026-11-25T09:00:00.000Z', rescheduled_at: '2026-11-24T00:00:00.000Z', reminders_sent: {},
    });
    assert.deepEqual(M.movedFields(before, '2026-11-25T09:00:00.000Z'), {});
    assert.deepEqual(M.movedFields({}, '2026-11-25T09:00:00.000Z'), {});
  });

  it('drop on a week/day cell moves to that hour; on a month cell keeps the time of day; length is kept', () => {
    const appt = { id: 'x', start_time: new Date(2026, 10, 25, 9, 30).toISOString(), end_time: new Date(2026, 10, 25, 10, 15).toISOString() };
    const week = M.dropTimes(appt, new Date(2026, 10, 27), 14);
    assert.equal(new Date(week.start_time).getHours(), 14);
    assert.equal(new Date(week.start_time).getMinutes(), 0);
    assert.equal(new Date(week.end_time) - new Date(week.start_time), 45 * 60000);
    const month = M.dropTimes(appt, new Date(2026, 10, 28));
    assert.equal(new Date(month.start_time).getDate(), 28);
    assert.equal(new Date(month.start_time).getHours(), 9);
    assert.equal(new Date(month.start_time).getMinutes(), 30);
    assert.equal(M.dropTimes(appt, new Date(2026, 10, 25)), null, 'same day and time: nothing to do');
  });

  it('read-only imports, cancelled, all-day and one-way synced events cannot be dragged', () => {
    const base = { id: 'x', start_time: '2026-11-25T09:00:00Z' };
    assert.equal(M.canDragAppointment(base), true);
    for (const extra of [{ source: 'calendly' }, { source: 'calcom' }, { status: 'cancelled' }, { all_day: true }, { sync_display: 'muted' }]) {
      assert.equal(M.canDragAppointment({ ...base, ...extra }), false, JSON.stringify(extra));
    }
  });

  it('the Calendars page is wired: live updates, drag and drop, honest upcoming list, moves reset reminders', () => {
    const page = src('src/pages/account/AccountCalendars.jsx');
    assert.match(page, /calWatchAppointments\(/, 'appointments update live (VPS stream)');
    assert.match(page, /upcomingAppointments\(/);
    assert.match(page, /onDrop: /);
    assert.match(page, /draggable: true/);
    assert.match(page, /\{\.\.\.dropProps\(dateObj, hour\)\}/, 'week cells accept drops');
    assert.match(page, /\{\.\.\.dropProps\(dateObj\)\}/, 'month cells accept drops');
    assert.match(page, /movedFields\(/);
    assert.match(page, /listCalendarConnections\(/, 'the "write to your connected calendar" choice is shown when a calendar is connected');
  });
});

describe('C11/C12: booking pages', () => {
  it('visitor zone: a valid ?tz= wins, aliases are canonical, junk falls back to the browser zone', () => {
    assert.equal(M.bookingPageTimezone('Europe/London', 'Asia/Calcutta'), 'Europe/London');
    assert.equal(M.bookingPageTimezone('', 'Asia/Calcutta'), 'Asia/Kolkata');
    assert.equal(M.bookingPageTimezone('Mars/Base', 'Asia/Kolkata'), 'Asia/Kolkata');
    assert.equal(M.bookingPageTimezone(null, 'nope'), 'Asia/Kolkata');
  });
  it('"just booked by someone else" sends the visitor back to the times like "no longer available"', () => {
    assert.equal(M.isSlotGoneMessage('That time was just booked by someone else. Please pick another time.'), true);
    assert.equal(M.isSlotGoneMessage('That time is no longer available. Please pick another time.'), true);
    assert.equal(M.isSlotGoneMessage('A valid email is required.'), false);
    assert.match(src('src/pages/PublicBooking.jsx'), /isSlotGoneMessage\(/);
  });
  it('the reschedule page only says a confirmation was sent when it was, and uses the calendar booking window', () => {
    const page = src('src/pages/public/AppointmentManage.jsx');
    assert.match(page, /confirmation_email_sent/);
    assert.match(page, /maxDaysAhead=\{appt\.max_days_ahead/);
  });
});
