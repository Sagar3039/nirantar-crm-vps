# Calendars & booking - integration proposals

## Routes (src/App.jsx)

| Path | Lazy component | Access |
|---|---|---|
| `/appointment/:token` | `src/pages/public/AppointmentManage.jsx` | **Public, skip the auth gate** |

```jsx
const AppointmentManage = lazyWithRetry(() => import('./pages/public/AppointmentManage'));
// ...
<Route path="/appointment/:token" element={<AppointmentManage />} />
```

Add `location.pathname.startsWith('/appointment/')` to **both** `isStaticPublicRoute` and `isPublicRoute`
(same treatment as `/book/`). The page never reads the login state; the signed token is checked server-side.

The existing `/book/:accountId/:slug`, `/book/:slug`, `/booking/...` routes stay as they are (PublicBooking.jsx
was rewritten in place). `/book/:slug` without an account only resolves when that slug is unique across all
accounts; otherwise it shows "Calendar not found" - share `/book/:accountId/:slug` links (the app does).

## Cloud Functions

All new functions live in `functions/src/wave/calendars.js` (auto-exported). Nothing to add to index.js.
Existing exports in index.js (`getPublicBookingCalendar`, `getPublicBookingAvailability`, `createPublicBooking`,
`getBookingAvailability`, `createBooking`) keep their names; their module was rewritten.

| Name | Type | Contract |
|---|---|---|
| `getAppointmentByToken` | public callable | `{ token }` -> `{ id, calendar_name, status, start, end, timezone, location, meeting_url, host_name, business:{name,logo_url}, cancel_reason, can_reschedule, can_cancel }` |
| `getRescheduleAvailability` | public callable | `{ token, from, to }` (YYYY-MM-DD, <= 62 days) -> `{ timezone, duration_minutes, slots:[{start,end}] }` |
| `rescheduleAppointment` | public callable | `{ token, start }` -> same shape as getAppointmentByToken + `success` |
| `cancelAppointment` | public callable | `{ token, reason }` -> same shape + `success` |
| `appointmentReminders` | schedule, every 5 minutes | email/SMS reminders per calendar `reminders.offsets_minutes` |

Changed contracts:
- `getPublicBookingCalendar({ accountId, slug })` now throws `not-found` for unknown / other-account / inactive
  calendars (no preset fallback). Returns also `calendar_type`, `conference_provider`, `seats_per_slot`,
  `form_fields:[{id,label,type,required,options}]`, `consent:{text,required}|null`, `widget:{time_format,week_starts_on}`.
- `createPublicBooking({ accountId, slug, start, timezone, consent, notes, contact:{ name, email, phone, guests, answers } })`
  -> `{ success, appointment_id, start, end, location, meeting_url, host_name, manage_token, contact }`.
  Rate limited: 5 per connection / 10 min, 20 per connection / day, 300 per account / day; max 3 open future
  bookings per email per calendar.
- `getPublicBookingAvailability` slots may include `seats_left` (class / service calendars).

## Firestore rules

No new client-written collections. Server-only collections (functions use the Admin SDK); make them explicit:

```
    // HMAC key for appointment manage links (generated once by functions/src/calendarBooking.js).
    match /CalendarSecrets/{docId} {
      allow read, write: if false;
    }

    // Fixed-window counters for public booking rate limits (also used by functions/src/lib/rateLimit.js).
    match /RateLimits/{docId} {
      allow read, write: if false;
    }
```

Existing rules already cover what the client writes: `BookingCalendar` (new fields: `calendar_type`, `members`,
`member_uids`, `round_robin_strategy`, `seats_per_slot`, `availability_source`, `custom_schedule`, `timezone`,
`slot_interval_minutes`, buffers, `min_notice_minutes`, `max_days_ahead`, `max_per_day`, `conference_provider`,
`form_fields`, `consent`, `reminders`, `notify_assigned_user`, `allow_reschedule`, `allow_cancel`),
`CalendarSchedule` ("Copy Hours to Team" writes other members' docs), `CalendarPreferences`
(`appointment_views`, `appointment_list_columns` for the Appointment List), `CustomField` (read for question mapping).

Appointment docs gain server-written fields: `manage_nonce`, `manage_token_hash`, `manage_base_url`,
`reminders_sent`, `reminder_log`, `notifications`, `answers`, `consent`, `sms_consent`, `member_uids`,
`conference_provider`, `meeting_url`, `timezone`, `cancel_reason`, `cancelled_by`, `rescheduled_at`,
`previous_start_time`, `reschedule_count`. Optional hardening: forbid client writes to `manage_token_hash` /
`manage_nonce` on `Appointment` update (e.g. `!request.resource.data.diff(resource.data).affectedKeys().hasAny(['manage_token_hash','manage_nonce'])`)
so a staff user can't mint a link by editing the hash (they could only point it at a token they already hold,
so this is defence in depth, not a hole).

## Indexes (firestore.indexes.json)

```json
{
  "collectionGroup": "Appointment",
  "queryScope": "COLLECTION",
  "fields": [
    { "fieldPath": "sub_account_id", "order": "ASCENDING" },
    { "fieldPath": "start_time", "order": "ASCENDING" }
  ]
}
```

Used by availability (appointments in the requested window). Until it is deployed the code logs a warning and
falls back to scanning the account's appointments, so nothing breaks. The reminder sweep uses a single-field range
on `start_time` (automatic index). Other new queries are equality-only (no composite index needed).

## Secrets / env vars (all optional)

| Name | Read in | When missing |
|---|---|---|
| `APPOINTMENT_LINK_SECRET` | `functions/src/calendarBooking.js` (`signingKey`) | A random key is generated once and stored in `CalendarSecrets/manage_links`. Set it (>= 16 chars) only if you want to manage the key yourself; changing it invalidates existing manage links. |
| `APP_BASE_URL` | `calendarBooking.js` (`appBaseUrl`) | Links in emails use the booking page's own origin when it is localhost / `<project>.web.app` / `<project>.firebaseapp.com`, else `https://<project>.web.app`. Set (comma-separated) to allow a custom domain. |
| `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET` | not implemented | The Video Conferencing tab shows Zoom as "not set up" with what's required. Google Meet (Google connection) and Microsoft Teams (Outlook / Microsoft 365 connection) work today. |

Email uses the existing SendGrid / mailbox path (`sendEmailInternal`); SMS uses `deliverSms` (Twilio). If either
is not configured the booking still succeeds; the send is skipped and recorded on the appointment
(`notifications.*`, `reminder_log.*`).

## No npm packages needed.
