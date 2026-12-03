-- Tasks (activities of type 'task') get a real due instant, so the Tasks tab filters / sorts / pages on the server and
-- the worker reminds assignees when a task falls due (server/src/records/tasks.js, docs/vps/PARITY_CRM.md).
--   due_at      timestamptz worked out from data.due_date (+ data.due_time) in the sub-account's time zone, the same
--               rules as the workflow engine's taskDueAt (date only -> 09:00 local unless due_time says otherwise;
--               "YYYY-MM-DDTHH:MM" local; an ISO instant as is). Set by a BEFORE trigger, so every writer (Tasks tab,
--               contact page, workflow "Create task" step, importer) agrees.
--   due_notified_at   when the due reminder for the current due_at was sent (the sweep's claim; reset when due_at moves)

ALTER TABLE activities ADD COLUMN IF NOT EXISTS due_at timestamptz;
ALTER TABLE activities ADD COLUMN IF NOT EXISTS due_notified_at timestamptz;

CREATE OR REPLACE FUNCTION crm_task_done(st text, d jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(st, '') IN ('completed', 'done') OR coalesce(d ->> 'completed', '') = 'true'
$$;

CREATE OR REPLACE FUNCTION crm_task_due_at(due text, due_time text, tz text) RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$
DECLARE
  d text := btrim(coalesce(due, ''));
  t text := upper(btrim(coalesce(due_time, '')));
  z text := coalesce(nullif(btrim(coalesce(tz, '')), ''), 'UTC');
  hh int := 9;
  mm int := 0;
  m text[];
  m2 text[];
BEGIN
  IF d = '' THEN RETURN NULL; END IF;
  BEGIN
    PERFORM now() AT TIME ZONE z;
  EXCEPTION WHEN others THEN
    z := 'UTC';
  END;
  m := regexp_match(d, '^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$');
  IF m IS NOT NULL THEN
    IF m[2] IS NOT NULL THEN
      hh := m[2]::int; mm := m[3]::int;
    ELSE
      m2 := regexp_match(t, '^(\d{1,2}):(\d{2})\s*(AM|PM)?$');
      IF m2 IS NOT NULL THEN
        hh := m2[1]::int; mm := m2[2]::int;
        IF m2[3] = 'PM' AND hh < 12 THEN hh := hh + 12; END IF;
        IF m2[3] = 'AM' AND hh = 12 THEN hh := 0; END IF;
      END IF;
    END IF;
    IF hh > 23 OR mm > 59 THEN hh := 9; mm := 0; END IF;
    RETURN (m[1]::date + make_time(hh, mm, 0)) AT TIME ZONE z;
  END IF;
  RETURN d::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION crm_task_due_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.data -> 'due_date' IS NOT DISTINCT FROM OLD.data -> 'due_date'
     AND NEW.data -> 'due_time' IS NOT DISTINCT FROM OLD.data -> 'due_time' AND NEW.type = OLD.type THEN
    RETURN NEW;
  END IF;
  NEW.due_at := crm_task_due_at(NEW.data ->> 'due_date', NEW.data ->> 'due_time', (SELECT timezone FROM sub_accounts WHERE id = NEW.sub_account_id));
  -- a new due time is a new reminder
  IF TG_OP = 'INSERT' OR NEW.due_at IS DISTINCT FROM OLD.due_at THEN NEW.due_notified_at := NULL; END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS activities_task_due ON activities;
CREATE TRIGGER activities_task_due BEFORE INSERT OR UPDATE ON activities
  FOR EACH ROW WHEN (NEW.type = 'task') EXECUTE FUNCTION crm_task_due_row();

-- Existing tasks: no outbox / conversation rows for this one-off fill (nothing a workflow or a page cares about changed).
ALTER TABLE activities DISABLE TRIGGER activities_outbox;
ALTER TABLE activities DISABLE TRIGGER activities_conversation;
UPDATE activities a SET due_at = crm_task_due_at(a.data ->> 'due_date', a.data ->> 'due_time', s.timezone),
       -- already past (or done): no reminder for it now; future ones are reminded when they fall due
       due_notified_at = CASE WHEN crm_task_done(a.status, a.data)
                                OR coalesce(crm_task_due_at(a.data ->> 'due_date', a.data ->> 'due_time', s.timezone), now()) <= now()
                              THEN now() END
  FROM sub_accounts s
 WHERE a.type = 'task' AND s.id = a.sub_account_id AND coalesce(a.data ->> 'due_date', '') <> '';
ALTER TABLE activities ENABLE TRIGGER activities_outbox;
ALTER TABLE activities ENABLE TRIGGER activities_conversation;

-- The Tasks tab (sorted by due) and the reminder sweep (open tasks whose reminder is not sent yet).
CREATE INDEX IF NOT EXISTS activities_tasks_due ON activities (sub_account_id, due_at, id) WHERE type = 'task';
CREATE INDEX IF NOT EXISTS activities_task_reminders ON activities (due_at) WHERE type = 'task' AND due_at IS NOT NULL AND due_notified_at IS NULL;
