> **Legacy (Firebase era).** Written for Cloud Functions. Current calendar docs: [docs/vps/CALENDARS.md](../vps/CALENDARS.md).

# Calendar sync (Google, Outlook / Microsoft 365, Cal.com, Calendly) + booking availability

The CRM calendar is the `Appointment` collection. External calendars are synced **into** it, so the
UI has one calendar. Synced appointments carry `source`, `external_provider`, `external_id`,
`external_connection_id`, `external_calendar_id`, `external_updated`, `sync_hash`, `busy`, `all_day`.

## Feature map (GHL parity)
| GHL feature | Here |
|---|---|
| Two-way Google / Outlook | Yes. Incremental pull (Google syncToken), Outlook window pull + deletion reconcile; CRM create/edit/delete pushed by `appointmentCalendarPush` |
| One-way / Two-way / Disable-trigger mode | Per connection: `one_way` (events grey, no contacts, no workflows), `two_way` (colour, contacts created from invitees, workflows run), `disabled_triggers` |
| Primary + conflict calendars | Pick "Bookings go here" calendar and any number of read calendars (`write_calendar_id`, `read_calendar_ids`) |
| Busy/Free respected | Google `transparent` and Outlook `showAs: free` events are imported but never block availability; shown dashed |
| All-day events setting | `all_day_blocks` per connection |
| Booking calendars: hours, buffers, notice, daily limit, round robin / collective | `BookingCalendar` docs + `getBookingAvailability` / `createBooking` (functions/src/calendar/availability.js) |
| Public booking page & embeddable widget | HighLevel / Calendly parity: `/book/:accountId/:slug`, month calendar, slot selector, guest form, add-to-calendar (Google, Outlook, iCal), responsive iframe embed |
| Custom Booking Calendars UI | Staff can create custom bookable calendars with durations, types, locations, and copy or embed links |
| Double-booking protection | `createPublicBooking` / `createBooking` re-checks members' connected calendars live, not just the last import |
| Calendly / Cal.com | Per-user import, matched to or creating contacts |

`BookingCalendar` fields: `name, sub_account_id, active, timezone, hours {mon..sun:[{start:"09:00",end:"17:00"}]},
duration_minutes, slot_interval_minutes, buffer_before, buffer_after, min_notice_minutes, max_days_ahead,
max_per_day, mode ("round_robin"|"collective"), members [{uid,email}], location, appointment_type`.

Conflicts: unpushed local edits win; otherwise the provider's version wins. Disconnecting keeps imported
appointments but stops syncing.

## Setup
Google: enable the Calendar API; authorized redirect URI `https://<region>-<project>.cloudfunctions.net/calendarOAuthCallback`;
scopes `calendar.events` + `calendar.calendarlist.readonly` (sensitive: Google verification needed for public use).
Outlook: in the Azure app registration add the same redirect URI and delegated permissions `Calendars.ReadWrite`, `User.Read`, `offline_access`.
Reuses `GOOGLE_OAUTH_*`, `MICROSOFT_OAUTH_*`, `MAILBOX_TOKEN_ENCRYPTION_KEY`.
Deploy: `firebase deploy --only functions,firestore:rules`. Existing Google connections must reconnect once to grant the calendar-list scope.

## Not built yet
Instant sync via provider webhooks (today: 15-minute poll + live check at booking), Apple/CalDAV, Zoom auto-generated link,
Calendly event-type -> calendar mapping, round-robin weights/priorities.
