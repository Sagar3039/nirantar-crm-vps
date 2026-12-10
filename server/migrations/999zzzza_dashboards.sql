-- Custom dashboards of a sub-account (Dashboard page, server/src/dashboards/routes.js). One row per dashboard; its
-- widgets are the `layout` list (checked by server/src/dashboards/model.js before it is saved). `version` goes up on
-- every change of the name, sharing or widgets, so two people editing at once do not overwrite each other.
-- The built-in "Overview" is not a row: no row with is_default means the Overview opens first.
-- Like team_chats: tenant rows carry sub_account_id (a purge finds them by that column, src/billing/purge.js), the API
-- role gets its rights from the default privileges, and the routes check the sub-account on every request.
CREATE TABLE IF NOT EXISTS dashboards (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  owner_id        text NOT NULL,
  name            text NOT NULL,
  visibility      text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'people', 'everyone')),
  shared_with     text[] NOT NULL DEFAULT '{}',          -- uids, only used while visibility = 'people'
  is_default      boolean NOT NULL DEFAULT false,
  layout          jsonb NOT NULL DEFAULT '[]'::jsonb,    -- [{ id, metric, chart, title, width, height, ... }] in reading order
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      text,
  CHECK (NOT is_default OR visibility = 'everyone')
);
CREATE INDEX IF NOT EXISTS dashboards_account ON dashboards (sub_account_id, created_at, id);
CREATE UNIQUE INDEX IF NOT EXISTS dashboards_one_default ON dashboards (sub_account_id) WHERE is_default;
