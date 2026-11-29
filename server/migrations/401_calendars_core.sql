-- Calendars and bookings (DESIGN.md phase 6): BookingCalendar, CalendarGroup, CalendarSchedule, CalendarPreferences,
-- Appointment (blocked time is an Appointment with type / status "blocked", as in the Firebase version), the manage-link
-- signing key (CalendarSecrets/manage_links) and the booking pages' rate limits.
-- Ids stay the Firestore document ids. Every query filters by sub_account_id first. Settings documents keep their
-- whole Firestore document in `doc` (the pure availability engine, server/src/calendars/vendor, reads that shape);
-- the columns are what lists, lookups and the engine's queries need.

-- BookingCalendar/{id}
CREATE TABLE booking_calendars (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  name            text NOT NULL DEFAULT '',
  slug            text,
  active          boolean NOT NULL DEFAULT true,
  calendar_type   text,
  group_id        text,                          -- Firestore field `group`
  owner_uid       text,
  doc             jsonb NOT NULL DEFAULT '{}',   -- every other field of the document (hours, members, form, reminders ...)
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      text,
  updated_by      text,
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (sub_account_id, id)
);
CREATE INDEX booking_calendars_account ON booking_calendars (sub_account_id, name);
CREATE INDEX booking_calendars_slug ON booking_calendars (sub_account_id, lower(slug)) WHERE slug IS NOT NULL;
CREATE INDEX booking_calendars_slug_any ON booking_calendars (lower(slug)) WHERE slug IS NOT NULL;
CREATE INDEX booking_calendars_group ON booking_calendars (sub_account_id, group_id) WHERE group_id IS NOT NULL;

-- CalendarGroup/{id} (group booking links /book/:account/:groupSlug)
CREATE TABLE calendar_groups (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  name            text NOT NULL DEFAULT '',
  slug            text,
  active          boolean NOT NULL DEFAULT true,
  doc             jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         integer NOT NULL DEFAULT 1
);
CREATE INDEX calendar_groups_account ON calendar_groups (sub_account_id, lower(slug));

-- CalendarSchedule/{accountId}_{uid | "default"}: a team member's weekly hours, date overrides and time zone.
CREATE TABLE calendar_schedules (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  user_id         text NOT NULL,                 -- uid, or "default" for the sub-account default
  doc             jsonb NOT NULL DEFAULT '{}',   -- { timezone, weekly_hours, date_specific_hours, ... }
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (sub_account_id, user_id)
);

-- CalendarPreferences/{accountId}: widget formats, saved appointment views, list columns. id = the sub-account id.
CREATE TABLE calendar_preferences (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL UNIQUE,
  doc             jsonb NOT NULL DEFAULT '{}',
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         integer NOT NULL DEFAULT 1,
  CHECK (id = sub_account_id)
);

-- Appointment/{id}. Times are timestamptz (Firestore stored ISO strings; the API returns ISO strings again). No foreign
-- key to contacts or calendars: synced events have no contact, and the export holds appointments of deleted
-- calendars / contacts that are still in Firestore during the strangler period.
CREATE TABLE appointments (
  id                     text PRIMARY KEY,
  sub_account_id         text NOT NULL,
  agency_id              text,
  booking_calendar_id    text,                   -- booking pages / createBooking
  calendar_id            text,                   -- older / synced appointments
  title                  text NOT NULL DEFAULT '',
  description            text,
  location               text,
  type                   text,                   -- meeting | call | in_person | blocked | other ...
  status                 text NOT NULL DEFAULT 'scheduled', -- scheduled | confirmed | rescheduled | cancelled | completed | no_show | blocked
  start_time             timestamptz,
  end_time               timestamptz,
  all_day                boolean NOT NULL DEFAULT false,
  busy                   boolean,                -- false = "free" upstream: never blocks availability
  timezone               text,                   -- the booker's zone
  owner_uid              text,                   -- whose calendar (round robin pick / creator)
  member_uids            text[] NOT NULL DEFAULT '{}',
  assigned_to            text,                   -- the owner's email (legacy matching by email)
  contact_id             text,
  contact_name           text,
  contact_email          text,
  contact_phone          text,
  source                 text,                   -- public_booking | booking | google | outlook | calcom | calendly | local ...
  meeting_url            text,
  manage_token_hash      text,                   -- sha256 of the signed /appointment/:token link (only the hash is kept)
  manage_nonce           text,
  manage_base_url        text,
  reminders_sent         jsonb NOT NULL DEFAULT '{}',
  reschedule_count       integer NOT NULL DEFAULT 0,
  automation_skip        boolean NOT NULL DEFAULT false,
  external_provider      text,
  external_id            text,
  external_connection_id text,
  external_calendar_id   text,
  external_updated       text,
  sync_hash              text,
  last_synced_at         timestamptz,
  extra                  jsonb NOT NULL DEFAULT '{}', -- every other Firestore field (answers, guests, consent, notifications, ...)
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  created_by             text,
  updated_by             text,
  version                integer NOT NULL DEFAULT 1,
  UNIQUE (sub_account_id, id),
  CHECK (end_time IS NULL OR start_time IS NULL OR end_time >= start_time)
);
CREATE INDEX appointments_time ON appointments (sub_account_id, start_time, id);
CREATE INDEX appointments_contact ON appointments (sub_account_id, contact_id, start_time) WHERE contact_id IS NOT NULL;
CREATE INDEX appointments_calendar ON appointments (sub_account_id, booking_calendar_id, created_at) WHERE booking_calendar_id IS NOT NULL;
CREATE INDEX appointments_owner ON appointments (sub_account_id, owner_uid, start_time);
CREATE INDEX appointments_members ON appointments USING gin (member_uids);
CREATE INDEX appointments_email ON appointments (sub_account_id, lower(contact_email)) WHERE contact_email IS NOT NULL;
CREATE INDEX appointments_external ON appointments (sub_account_id, external_provider, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX appointments_connection ON appointments (external_connection_id) WHERE external_connection_id IS NOT NULL;
-- the reminder sweep: upcoming booking-calendar appointments still active
CREATE INDEX appointments_reminders ON appointments (start_time)
  WHERE booking_calendar_id IS NOT NULL AND status IN ('scheduled', 'confirmed', 'rescheduled');

-- CalendarSecrets/{id}: the manage-link signing key when APPOINTMENT_LINK_SECRET is not set (loaded from the export so
-- links in reminders of migrated appointments stay the same). Server-only; never returned by any route.
CREATE TABLE calendar_secrets (
  id          text PRIMARY KEY,
  value       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Booking-page rate limits (fixed windows of any length; RateLimits in Firebase). rate_limits (302) only keeps
-- one-minute windows; these need 10-minute and one-day windows.
CREATE TABLE calendar_rate_limits (
  bucket       text NOT NULL,
  key          text NOT NULL,
  window_start timestamptz NOT NULL,
  count        integer NOT NULL DEFAULT 0,
  expires_at   timestamptz NOT NULL,
  PRIMARY KEY (bucket, key, window_start)
);
CREATE INDEX calendar_rate_limits_expires ON calendar_rate_limits (expires_at);

-- Outbox rows (002_outbox.sql crm_outbox_row): appointment.created | updated | purged (a delete; Appointment has no
-- Recycle Bin), and the same for the settings documents (audit, live updates). The workflow engine reads
-- appointment.* (engine.detectAppointmentEvents: created, status changed, rescheduled) and wakes runs waiting relative
-- to a moved / cancelled / deleted appointment (workflows/handler.js retargetAppointmentWaits).
CREATE TRIGGER appointments_outbox AFTER INSERT OR UPDATE OR DELETE ON appointments
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('appointment');
CREATE TRIGGER booking_calendars_outbox AFTER INSERT OR UPDATE OR DELETE ON booking_calendars
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('booking_calendar');
CREATE TRIGGER calendar_groups_outbox AFTER INSERT OR UPDATE OR DELETE ON calendar_groups
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('calendar_group');
CREATE TRIGGER calendar_schedules_outbox AFTER INSERT OR UPDATE OR DELETE ON calendar_schedules
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('calendar_schedule');
CREATE TRIGGER calendar_preferences_outbox AFTER INSERT OR UPDATE OR DELETE ON calendar_preferences
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('calendar_preferences');
