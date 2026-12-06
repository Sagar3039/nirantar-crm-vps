# Calendars / booking sweep, 22 Nov 2026

The Calendars module (calendar view, appointment list, Settings > Calendars, public booking and reschedule / cancel
pages, booking callables, availability engine, Google / Outlook sync, reminders) was read end to end and compared
with GoHighLevel Calendars. Every bug below has a test that failed before the fix. Line numbers are in the code
before this sweep (commit `b89ec5c`).

Starting point (live findings):

- A calendar offered booking slots from 6:30 to 11:30 PM IST because its hours were in US Eastern time. The defaults
  for **new** schedules were changed to IST / the viewer's zone on 21 Nov, but this sweep found a second source of the
  New York default that was still live (C1), and existing schedules were still wrong (C2: migration script).
- `createPublicBooking` was slow (12.5 s); another agent parallelised it. Checked here, not redone: the rate limits
  and the calendar load run together; the per-calendar limit and the open-bookings read run together; in
  `performBooking` the live slot check, contact lookup and signing key run together, the calendar push and timeline
  entry run together, and the guest email, guest SMS and host email go out together.
- Booking confirmation honesty (`confirmation_email_sent`) was already fixed. The reschedule page still claimed an
  email it might not have sent (C7).

## Fixed

| # | Bug (what a person saw) | Cause | Fix | Test |
|---|---|---|---|---|
| C1 | **New custom-hours calendars defaulted to New York.** An Indian user creating a calendar with custom hours got "GMT-05:00 America/New_York (EST)" pre-selected; saved as is, 9 AM-5 PM became 7:30 PM-3:30 AM IST. | `src/components/settings/calendar/CalendarEditorDialog.jsx:71-77` `browserTzOption()` fell back to `TIMEZONES[0]` (New York) whenever the browser zone was not one of the 13 listed - including `Asia/Calcutta`, the name Chrome (V8) reports on many Indian PCs (`Intl.supportedValuesOf` lists only `Asia/Calcutta`). Also `:244` saved the raw browser zone. | One rule for every unsaved schedule (`constants.js` `defaultCalendarTimezone`): the sub-account's zone, then the viewer's (aliases canonicalised), then IST; any valid zone not in the list gets a label of its own instead of becoming New York. The editor's zone select shows a saved zone that is not in the list as itself. | `tests/calendars-sweep.test.js` "C1" |
| C2 | **Existing schedules still offered evening slots.** Schedules saved before 21 Nov (Availability tab) and calendars' custom hours saved before this sweep kept the New York default nobody chose. | Old defaults: `CalendarSettingsTab.jsx` (before `71b5e95`) and C1. | One-off script `functions/scripts/repairCalendarTimezones.js` (logic in `functions/src/calendar/timezoneRepair.js`), dry run by default, documented in docs/legacy-firebase/DEPLOY.md. Only the exact old default label, only Indian sub-accounts (IST zone, or no zone and country India / +91; any explicitly non-Indian zone is never touched), never a zone confirmed in the app, only docs saved before the default changed. Every repair is stamped `timezone_repair` and can be reverted (`--revert`). In the app: a schedule whose zone differs from the account's shows "These hours are in New York time, but this account is set to Asia/Kolkata: 8:00 AM here is 6:30 PM there" with **Use Asia/Kolkata**; a repaired one says what was changed and why, with **Switch Back to New York**; saving records the person's choice (`timezone_confirmed` when they keep New York, so the script never touches it again). | `functions/test/calendar-timezone-repair.test.js`, `tests/calendars-sweep.test.js` "C2" |
| C3 | **A member who never saved hours was bookable 8-5 IST whatever the account's zone**; a calendar with no zone in a sub-account with no zone used **UTC** (9-5 UTC = 2:30-10:30 PM IST). | `functions/src/calendarBooking.js:208` used `UI_DEFAULT_SCHEDULE` (fixed IST) for everyone; `functions/src/calendar/bookingCore.js:149` fell back to `"UTC"`. | The default schedule is in the sub-account's zone (`cfg.account_timezone`), IST only when it has none; the last-resort calendar zone is IST (the product's home zone, as in `src/lib/localeDefaults.js`). The Availability tab shows the same default (sub-account zone first), so what it shows is what the server uses. | `functions/test/calendars-booking.test.js` "sweep C3" (2 tests) |
| C4 | **"Custom hours" date overrides with the end before the start blocked the whole day** without a word. | Both override dialogs (`CalendarSettingsTab.jsx:1307`, `CalendarEditorDialog.jsx:500`) accepted any times; the server (`bookingCore.windowOf`) reads end <= start as no hours, i.e. unavailable. | `calendarModel.overrideError`: the dialogs refuse it with "The end time must be after the start time." (an end of 12:00 AM means midnight). | `tests/calendars-sweep.test.js` "C4" |
| C5 | **Upcoming rail counted cancelled bookings** ("3 scheduled" with one cancelled, listed among them). | `src/pages/account/AccountCalendars.jsx:600` filtered by date only. | `calendarModel.upcomingAppointments` leaves out cancelled ones. | `tests/calendars-sweep.test.js` "C5/C6", `tests/integration/calendars.integration.mjs` |
| C6 | **Moving an appointment in the CRM broke its reminders**: a "1 day before" reminder already sent for the old time meant none for the new time. There was also **no drag to reschedule** in the calendar view (GHL has it). | `AccountCalendars.jsx:494` wrote the new time without touching `reminders_sent`; no drag handlers existed. | Edit dialog and the new drag and drop (week / day grids: to the dropped hour; month grid: same time on the dropped day; length kept; read-only imports, cancelled, all-day and one-way synced events can't be dragged) write `movedFields`: `reminders_sent: {}`, `rescheduled_at`, `previous_start_time`. The existing Appointment trigger reports the move as "rescheduled" to workflows. | `tests/calendars-sweep.test.js` "C5/C6", `tests/integration/calendars.integration.mjs` (drag) |
| C7 | **The reschedule page always said "We sent you an updated confirmation"**, also when the email failed. | `src/pages/public/AppointmentManage.jsx:81`; `rescheduleAppointment` (`calendarBooking.js:1000`) returned no send result. | The callable returns `confirmation_email_sent`; the page says it only when true, otherwise tells the contact to keep the details / add the event. | `functions/test/calendars-booking.test.js` "sweep C7" |
| C8 | **Google all-day events sat at 5:30 AM** in the CRM calendar and blocked 5:30 AM to 5:30 AM the next day for IST members (an off-by-a-day block for zones west of UTC). | `functions/src/calendar/providers.js:78,82` read `{ date }` as UTC midnight; `pull` dropped the calendar's `timeZone` that Google sends. | `google.pull` returns `timeZone`; `mapGoogleEvent(ev, { timeZone })` anchors all-day dates in it (sync: `calendarSync.js:418`, live busy check: `calendarBooking.js:257-264`). The calendar view labels all-day events "All day". | `functions/test/calendar-sync.test.js` "all-day events are anchored ..." |
| C9 | **Emails and SMS to Indian contacts used US formats**: "November 25, 2026 at 6:30 PM GMT+5:30". | `bookingCore.js:298` always `en-US`. | Indian zones use `en-IN`: "Wednesday, 25 November 2026 at 6:30 pm IST"; others unchanged. | `functions/test/calendars-booking.test.js` "sweep C9" |
| C10 | **Reminder emails came from the platform's name**, confirmations from the business's. | `functions/src/calendar/reminders.js:82` passed no `senderName`. | Business name as sender, like confirmations. | `functions/test/calendars-booking.test.js` "sweep C10" |
| C11 | **"That time was just booked by someone else" left the visitor stuck on the details form** (only "no longer available" sent them back to the times). An invalid `?tz=` was shown and sent as the zone. | `src/pages/PublicBooking.jsx:232` regex; `:134` used the parameter unchecked. | `calendarModel.isSlotGoneMessage` covers both messages (back to a freshly loaded picker); `bookingPageTimezone` validates `?tz=` and canonicalises the browser zone. The phone field shows an example with country code (`+91 98765 43210` for India) and the confirmation shows the zone with the time. | `tests/calendars-sweep.test.js` "C11/C12" |
| C12 | **The reschedule picker stopped at 60 days** whatever the calendar's booking window, and ignored the booking widget's 24-hour / week-start settings; `widget_time_format: "1:30 PM"` was a hard-coded field nothing read. | `calendarBooking.js:914`; `AppointmentManage.jsx:263` passed no `maxDaysAhead` / `weekStartsOn`. | `getAppointmentByToken` returns `max_days_ahead` and the account's real widget preferences; the page uses them. | `functions/test/calendars-booking.test.js` "sweep C7", `tests/calendars-sweep.test.js` |
| C13 | **Calendar view never updated by itself**: a booking from the public page, a contact's reschedule / cancel or a synced event appeared only after a reload. | `AccountCalendars.jsx:221` read appointments once. | Live `onSnapshot` on the sub-account's appointments; the open details dialog follows changes. | `tests/integration/calendars.integration.mjs` "live" |
| C14 | **Dead control**: "Write this appointment to your connected calendar" could never appear. | `gcalConnected` (`AccountCalendars.jsx:187`) was never set. | Set from `listCalendarConnections` (the signed-in user has Google or Outlook connected). | `tests/integration/calendars.integration.mjs` |
| C15 | **Calendly / Cal.com imports showed Edit in the appointment list** (the details dialog hid it; edits are overwritten by the next sync). | `AccountCalendars.jsx:1435`. | Hidden for read-only sources, as in the dialog. | `tests/integration/calendars.integration.mjs` |
| C16 | The Availability tab's Reset dialog promised "the time zone to New York". | `CalendarSettingsTab.jsx:605` (stale since 21 Nov). | Names the zone it really resets to. | `tests/calendars-sweep.test.js` "C1" |
| C17 | Status changes from the details dialog didn't stamp `updated_at`. | `AccountCalendars.jsx:544`. | Stamped. | none (one-field write) |

## Checked, no change needed

- **Slot generation**: weekly hours, date overrides, buffers before / after, minimum notice, booking window, max per
  day, slot interval, seats (class / service), round robin (availability / equal distribution, priorities) and
  collective (intersection) are pure and tested in `functions/test/calendars-booking.test.js`. DST is handled by
  `zonedToUtc` (two-pass offset); IST has no DST.
- **No double booking**: the live check is repeated at booking time, then `claimSlotAndWrite` claims a per-host (or
  per-calendar for seats) lock in the same transaction as the appointment write; cancelled or moved holders free it.
- **Busy time from Google / Outlook**: synced events are appointments owned by the member (Free events don't block),
  plus a live check of every connected calendar at booking time (our own pushed events excluded).
- **Display in the visitor's zone**: slots are absolute times; the picker groups and formats them in the visitor's
  chosen zone and asks the server for a day either side of the month.
- **Workflow triggers** (`functions/src/automation/engine.js` `detectAppointmentEvents`): created (public and in-app
  bookings), status changed (confirmed / cancelled / no-show / showed from the details dialog, contact cancel), and a
  time change with the same status (contact reschedule, staff edit, the new drag) is reported as "rescheduled".
- **Reminders**: idempotent claim per offset, skips offsets that were due before the booking (or the latest move), DND
  respected, SMS only with consent when the calendar asks for it.
- **Errors**: booking pages show the server's plain messages (`bookingErrorMessage`), never raw codes.

## Left as is (with reason)

- **"Only assigned data" for appointments.** My Staff's switch limits opportunities only, and says so ("Contacts and
  conversations aren't limited"). Limiting appointments needs a Firestore rules change for `Appointment` reads and a
  query change on the Calendars page; it is a product decision (GHL limits calendars by assignment), not a bug.
- **Notifying the contact when staff cancel or move a booking in the CRM.** Today the "appointment status changed /
  rescheduled" workflow trigger is how accounts send that (as in GHL, where it is a calendar notification setting).
  A built-in notification would need a server callable for staff moves; out of scope for a bug sweep.
- **Max bookings per day on class / service calendars** counts each seat booked. GHL's meaning for seated calendars
  is ambiguous; unchanged.
- **Sub-account Business Profile defaults the country to "United States"** (`src/components/settings/BasicDetailsTab.jsx:156,419`).
  Outside the calendar code; the repair script relies on the sub-account's time zone first for that reason.
- **WhatsApp reminders**, payments / deposits at booking, Zoom, recurring appointments: GHL features not built (see
  `docs/audit/GHL_GAPS_2026-11-21.md`).
- Existing synced Google all-day events keep their stored UTC-midnight times until the event changes in Google
  (incremental sync only re-reads changed events); the calendar view labels them "All day" either way, and for IST
  members they still block the right working day.
