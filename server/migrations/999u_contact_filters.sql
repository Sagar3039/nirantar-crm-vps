-- Contact filters / smart lists on the server (src/lib/contactFilterSql.js, docs/vps/FILTERS_CUSTOM_FIELDS.md).
-- Idempotent: every statement can run again. Nothing stored changes: custom field values stay in contacts.custom_fields
-- ({ <CustomField id>: value }), exactly as before; these helpers only READ them.

-- Text -> number, NULL when it is not a number ("1,200.50" and " 42 " work; "abc" is NULL, never an error).
CREATE OR REPLACE FUNCTION crm_try_num(v text) RETURNS numeric
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE WHEN replace(btrim(v), ',', '') ~ '^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d{1,3})?$' AND length(v) < 60
                    THEN replace(btrim(v), ',', '')::numeric END $$;

-- Text -> date from its first 10 characters ("2026-03-01", "2026-03-01T10:00:00Z"); NULL for anything else.
CREATE OR REPLACE FUNCTION crm_try_date(v text) RETURNS date
  LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
  AS $$
BEGIN
  IF v IS NULL OR btrim(v) !~ '^\d{4}-\d{2}-\d{2}' THEN RETURN NULL; END IF;
  RETURN left(btrim(v), 10)::date;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

-- A custom field value (string, number, boolean, list, or { label: value } of a text box list) as one text.
CREATE OR REPLACE FUNCTION crm_jsonb_text(v jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE jsonb_typeof(v)
    WHEN 'string' THEN v #>> '{}'
    WHEN 'number' THEN v #>> '{}'
    WHEN 'boolean' THEN v #>> '{}'
    WHEN 'array' THEN (SELECT string_agg(coalesce(e #>> '{}', ''), ', ') FROM jsonb_array_elements(v) AS e)
    WHEN 'object' THEN (SELECT string_agg(coalesce(e.value #>> '{}', ''), ', ') FROM jsonb_each(v) AS e)
    ELSE NULL END $$;

-- The value's parts, trimmed and lower case (a list -> its items, one value -> [value], empty -> {}).
CREATE OR REPLACE FUNCTION crm_jsonb_texts(v jsonb) RETURNS text[]
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT coalesce(array_agg(x) FILTER (WHERE x <> ''), '{}') FROM (
    SELECT lower(btrim(e #>> '{}')) AS x FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v) = 'array' THEN v ELSE '[]'::jsonb END) AS e
    UNION ALL
    SELECT lower(btrim(v #>> '{}')) WHERE jsonb_typeof(v) IN ('string', 'number', 'boolean')
  ) AS t $$;

-- Is a custom field value empty? (missing, null, "", [], {} or only blanks)
CREATE OR REPLACE FUNCTION crm_jsonb_blank(v jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT v IS NULL OR jsonb_typeof(v) = 'null' OR coalesce(btrim(crm_jsonb_text(v)), '') = '' $$;

-- Option fields (dropdown, radio, multi-select, checkbox options): "is" / "has any of" use this index through
-- jsonpath equality (custom_fields @? '$."<id>" ? (@ == "Gold")'), which also matches inside a stored list.
CREATE INDEX IF NOT EXISTS contacts_custom_fields ON contacts USING gin (custom_fields jsonb_path_ops) WHERE deleted_at IS NULL;
-- "Source is ..." and "Owner is ..." are common smart-list conditions.
CREATE INDEX IF NOT EXISTS contacts_source ON contacts (sub_account_id, source, created_at DESC, id DESC) WHERE deleted_at IS NULL;
-- Import lists ("Import" filter, lists made by an import).
CREATE INDEX IF NOT EXISTS contacts_import_lists ON contacts USING gin (import_lists) WHERE deleted_at IS NULL;
