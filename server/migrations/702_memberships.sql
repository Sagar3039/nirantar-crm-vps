-- Memberships (DESIGN.md phase 8): courses -> modules -> lessons, offers, members, access grants, lesson progress.
-- Port of functions/src/growth/memberships.js + memberImport.js; code in server/src/memberships/.
-- Member portal sign-in stays on Firebase Auth (DECISIONS.md #9: email-link sign-in). The Firebase version kept the
-- portals a person may open in the `member_of` custom claim; the VPS cannot set claims (no credential), so access is
-- decided from these tables: a verified Firebase ID token whose e-mail is an active member of the sub-account.

-- Course/{id}
CREATE TABLE courses (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  title           text NOT NULL DEFAULT '',
  description     text NOT NULL DEFAULT '',
  cover_url       text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'draft',  -- draft | published
  ord             integer NOT NULL DEFAULT 0,
  data            jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX courses_account ON courses (sub_account_id);

-- CourseModule/{id}
CREATE TABLE course_modules (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  course_id       text NOT NULL,
  title           text NOT NULL DEFAULT '',
  ord             integer NOT NULL DEFAULT 0,
  data            jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX course_modules_course ON course_modules (sub_account_id, course_id);

-- Lesson/{id}: drip_days counts from the member's first grant covering the course.
CREATE TABLE lessons (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  course_id       text NOT NULL,
  module_id       text,
  title           text NOT NULL DEFAULT '',
  type            text NOT NULL DEFAULT 'text',
  ord             integer NOT NULL DEFAULT 0,
  drip_days       integer,
  video_url       text NOT NULL DEFAULT '',
  body            text NOT NULL DEFAULT '',
  body_format     text NOT NULL DEFAULT 'plain',
  files           jsonb NOT NULL DEFAULT '[]',    -- [{ name, url }]
  data            jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lessons_course ON lessons (sub_account_id, course_id);
CREATE INDEX lessons_module ON lessons (sub_account_id, module_id);

-- Offer/{id}: what a member is granted (a set of courses); paid offers name the billing payment link.
CREATE TABLE offers (
  id                      text PRIMARY KEY,
  sub_account_id          text NOT NULL,
  agency_id               text,
  name                    text NOT NULL DEFAULT '',
  description             text NOT NULL DEFAULT '',
  course_ids              text[] NOT NULL DEFAULT '{}',
  price_type              text NOT NULL DEFAULT 'free',   -- free | paid
  pay_link_id             text,
  status                  text NOT NULL DEFAULT 'active', -- active | inactive | archived
  welcome_email_enabled   boolean NOT NULL DEFAULT true,
  welcome_subject         text NOT NULL DEFAULT '',
  welcome_body            text NOT NULL DEFAULT '',
  grant_on_test_payments  boolean NOT NULL DEFAULT false,
  data                    jsonb NOT NULL DEFAULT '{}',
  created_by              text,
  updated_by              text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX offers_account ON offers (sub_account_id);
CREATE INDEX offers_pay_link ON offers (sub_account_id, pay_link_id) WHERE pay_link_id IS NOT NULL;

-- Member/{id}: one per (sub-account, e-mail); id m_<sha(account|email)> like Firebase memberDocId.
CREATE TABLE members (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  email           text NOT NULL,                  -- lower-case
  name            text NOT NULL DEFAULT '',
  uid             text,                           -- Firebase Auth uid, bound on the first verified portal visit
  contact_id      text,
  status          text NOT NULL DEFAULT 'active', -- active | revoked
  source          text,
  progress        jsonb NOT NULL DEFAULT '{}',    -- { courseId: { done, total, pct } }
  last_login_at   timestamptz,
  revoked_at      timestamptz,
  data            jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sub_account_id, email)
);
CREATE INDEX members_list ON members (sub_account_id, created_at DESC, id DESC);
CREATE INDEX members_uid ON members (uid) WHERE uid IS NOT NULL;

-- MemberAccess/{memberId}_{offerId}: one grant per member and offer, kept with its history when revoked.
CREATE TABLE member_access (
  id                  text PRIMARY KEY,
  sub_account_id      text NOT NULL,
  agency_id           text,
  member_id           text NOT NULL REFERENCES members (id) ON DELETE CASCADE,
  member_email        text,
  offer_id            text NOT NULL,
  offer_name          text NOT NULL DEFAULT '',
  course_ids          text[] NOT NULL DEFAULT '{}',   -- copy at grant time (the live offer wins while it exists)
  source              text,                           -- manual | purchase | workflow | free | import
  granted_by          text,
  status              text NOT NULL DEFAULT 'active', -- active | revoked
  revoked_at          timestamptz,
  revoked_reason      text,
  transaction_id      text,
  transaction_ids     text[] NOT NULL DEFAULT '{}',
  subscription_id     text,
  history             jsonb NOT NULL DEFAULT '[]',
  manual_override     boolean NOT NULL DEFAULT false,
  welcome_email       jsonb,                          -- { status: pending | sent | failed | disabled, at, link, error }
  bulk_action_id      text,
  bulk_action_chunk   text,
  data                jsonb NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX member_access_member ON member_access (sub_account_id, member_id);
CREATE INDEX member_access_offer ON member_access (sub_account_id, offer_id) WHERE status = 'active';
CREATE INDEX member_access_tx ON member_access USING gin (transaction_ids);
CREATE INDEX member_access_sub ON member_access (subscription_id) WHERE subscription_id IS NOT NULL;

-- LessonProgress/{memberId}_{lessonId}
CREATE TABLE lesson_progress (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  agency_id       text,
  member_id       text NOT NULL REFERENCES members (id) ON DELETE CASCADE,
  course_id       text NOT NULL,
  lesson_id       text NOT NULL,
  completed_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lesson_progress_member ON lesson_progress (sub_account_id, member_id);
CREATE INDEX lesson_progress_lesson ON lesson_progress (sub_account_id, lesson_id);

-- Outbox: member_access.* drives the welcome e-mail (src/memberships/handlers.js) and live updates; members.* the
-- staff list. Workflow triggers (membership granted / revoked / lesson / course completed) are written with
-- crm_workflow_event() in the same transaction as the change.
CREATE TRIGGER member_access_outbox AFTER INSERT OR UPDATE OR DELETE ON member_access
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('member_access');
CREATE TRIGGER members_outbox AFTER INSERT OR UPDATE OR DELETE ON members
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('member');
