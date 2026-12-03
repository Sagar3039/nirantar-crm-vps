# Calendars and bookings on the VPS (phase 6)

Branch `calendars`. Code: `server/migrations/401_calendars_core.sql`, `402_calendars_sync.sql`, `server/src/calendars/`,
tests `server/test/calendars.test.js` (real PostgreSQL), importer step `migration/importer/lib/calendars.mjs`,
front end `src/lib/calendarsApi*.js`, `src/lib/calendarsStore.js` behind `VITE_CALENDARS_BACKEND=postgres`.

## Same decisions as Firebase

The pure Firebase files are vendored unchanged into `server/src/calendars/vendor/*.cjs` (only require paths differ):
`calendar/availability.js` (slots, time zones, buffers, notice, window, daily limit, seats, round robin / collective,
equal distribution), `calendar/bookingCore.js` (calendar normalisation, schedules, intake form, manage tokens,
reminder due logic, message texts, .ics), `calendar/providers.js` (Google / Outlook / Cal.com / Calendly adapters),
`lib/emailLayout.js`. Re-copy them when the Firebase version changes. Everything around them (reads, writes,
locking, sends) is in `booking.js`, `reminders.js`, `notify.js`, `sync.js`.

## Schema

| Table | Firestore | Notes |
| --- | --- | --- |
| `booking_calendars` | BookingCalendar | columns name, slug, active, calendar_type, group_id (`group`), owner_uid; the whole document in `doc` |
| `calendar_groups` | CalendarGroup | group booking pages |
| `calendar_schedules` | CalendarSchedule `<account>_<uid \| default>` | member hours, overrides, zone |
| `calendar_preferences` | CalendarPreferences `<account>` | widget formats, saved views |
| `appointments` | Appointment | blocked time = type / status `blocked`; times are timestamptz; tokens: only `manage_token_hash` + `manage_nonce`; every other field in `extra` |
| `calendar_secrets` | CalendarSecrets/manage_links | manage-link key when `APPOINTMENT_LINK_SECRET` is unset |
| `calendar_rate_limits` | RateLimits (booking buckets) | 10-minute and one-day windows |
| `calendar_connections` | CalendarConnections | tokens sealed with `CREDENTIALS_KEY`; no outbox trigger |
| `calendar_oauth_states` | OAuthStates (kind calendar) | single use, 10 minutes |
| `calendar_push_queue` | (the appointmentCalendarPush trigger) | pushes queued in the outbox transaction, sent by the worker |

Outbox: `appointment.created | updated | purged` (a delete), `booking_calendar.*`, `calendar_group.*`,
`calendar_schedule.*`, `calendar_preferences.*` (audit-ready, SSE live updates). The workflow engine reads
`appointment.*` (registered source + record loader in `server/src/calendars/index.js`): "appointment booked",
"status changed" (incl. "rescheduled"), the calendar filter, `{{appointment.*}}`, waits relative to an appointment
(moved / cancelled / deleted appointments wake the waiting runs: `workflows/handler.js retargetAppointmentWaits`).
Workflow action "Update appointment status" (`workflows/actions.js`, same rules and texts as Firebase: the triggering
appointment else the contact's latest, or the next upcoming one; blocked time never) writes in the run's transaction
with the workflow as actor, so other workflows' "status changed" triggers fire and its own do not.
Every booking / reminder email carries an idempotency key (`appt:<id>:<kind>[:<offset>]:<reschedules>:<address>`) on
the one email service (suppression list honoured).

## Endpoints

Staff (`/v1`, Firebase ID token, module `calendars`: view / `book_appointments` / `cancel_appointments` = delete, an
explicit grant): `GET, POST /accounts/:a/calendars` (`?slug=`), `GET, PATCH (If-Match), DELETE .../calendars/:id`,
`POST .../calendars/:id/availability` (getBookingAvailability), `POST .../calendars/:id/bookings` (createBooking),
`GET, POST .../calendar-groups`, `PATCH, DELETE .../calendar-groups/:id`, `GET .../calendar-schedules`,
`GET, PUT .../calendar-schedules/:userId`, `GET, PATCH .../calendar-preferences`, `GET, POST .../appointments`
(`from, to, contact_id, calendar_id, owner, status, type=blocked|appointments, cursor`), `GET, PATCH (If-Match), DELETE
.../appointments/:id`, `GET, POST .../blocked-times`, `GET .../contacts/:id/appointments`, calendar connections
(`GET .../calendar-connections`, `POST .../oauth`, `POST .../api-key`, `POST .../sync`, `GET .../:provider/calendars`,
`PATCH .../:provider`, `DELETE .../:provider`).

Public (no sign-in, CORS open, rate limited like Firebase): `GET /v1/public/booking/:accountId/:slug` (or the group
page; `_` = no sub-account in the link), `GET .../slots?from&to`, `POST .../book` (`{ warmup: true }` answers at once),
`GET /v1/public/appointments/:token`, `GET .../slots`, `POST .../reschedule`, `POST .../cancel`,
`GET /v1/calendar-oauth/callback`. Public REST API: `GET /v1/appointments` (`limit, cursor, from, to`, as Firebase).

## Double booking

A booking, a reschedule and a staff create / edit take transaction-scoped advisory locks per host of the calendar
(plus one per seated calendar), always in the same order. A booking and a contact's reschedule compute the slots again
inside the transaction from committed rows; the slot must still be offered. A staff create / edit on the Calendars page
(plain `POST` / `PATCH /appointments`) is not checked against the slots: the team may double-book on purpose, as in GHL. Stronger than Firebase's BookingSlotLock (same start time only): any
overlap incl. buffers, the daily limit and the seats count. Tested with 10 simultaneous bookings (personal: 1 wins;
round robin with 2 hosts: 2 win, one each; class with 3 seats: 3 win).

## Reminders and messages

Reminders: worker sweep every 5 minutes (`reminders.js`), offsets claimed with one conditional UPDATE (no double
sends), older offsets marked `skipped:<time>`. **Off by default**: `CALENDAR_REMINDERS_ACCOUNTS` lists the
sub-accounts the VPS sends for (`*` = all); while Firebase still sends a sub-account's reminders, keep it off there.
Email through the SES service the workflows use (`WORKFLOW_EMAIL_FROM` + AWS credentials), SMS through the workflow
`sms` service (registered by conversations). Confirmation / reschedule / cancel messages to the booker, guests and
hosts as in Firebase.

Staff changes (2026-12-03, docs/vps/PARITY_CRM.md C22 / C23): a staff move (drag, edit dialog) of a booking-calendar
appointment raises `reschedule_count`, starts the reminders over (so the reminders of the new time are not taken for
duplicates of the old ones: the count is part of every reminder key) and sends the "rescheduled" notice with a fresh
manage link; setting the status to Cancelled sends the "cancelled" notice. `notify: false` in the PATCH body sends
nothing. A new `start_time` without `end_time` keeps the appointment's length.

## Google / Outlook sync

Port of `calendarSync.js` (`sync.js`), off unless `CALENDAR_SYNC_ENABLED=true` and the OAuth clients are set
(`GOOGLE_CALENDAR_CLIENT_ID/_SECRET`, `MICROSOFT_CALENDAR_CLIENT_ID/_SECRET`, redirect
`CALENDAR_OAUTH_REDIRECT_URI` = `PUBLIC_API_URL/v1/calendar-oauth/callback`, register it in both apps). PKCE,
single-use state, tokens sealed at rest, never returned. Pull every 15 minutes (Google syncToken, Outlook reconcile),
push of CRM appointments through `calendar_push_queue` (loop prevention by `sync_hash`), live busy check during
bookings, Meet / Teams link created with the event, Cal.com / Calendly API-key imports. Tested only against a fake
provider; nobody's calendar was connected.

## Parity gaps

- Imported connections need a reconnect (Firebase tokens are sealed with `MAILBOX_TOKEN_ENCRYPTION_KEY`, not on the VPS).
- Booking emails carry no `.ics` attachment (the SES service sends Simple content); no owner-mailbox sender.
- Staff bell notifications for bookings come from `workflows/staffNotify.js` (appointment.* events); their email copies
  wait for the email module (`email_status = 'pending'`).
- The OAuth popup page posts to the return URL's origin (Firebase used `*`).
- Report roll-ups of appointments (`reporting/rollup.js`) and the timezone repair script are not ported.
- The pipeline board's card signals (`useCardSignals.js`: next appointment per card, `in` queries per 30 contacts)
  still read Firestore; the contact page, pipeline modal Appointments tab, global / nav search, workflow lookups and the
  site editor's calendar picker go through `src/lib/appointmentsStore.js` (the calendars flag).
