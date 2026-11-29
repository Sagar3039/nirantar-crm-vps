-- pg_restore runs with an empty search_path, so an IMMUTABLE helper that calls another helper unqualified fails
-- while a generated column is filled ("function crm_digits(text) does not exist"; restore.sh test, 2026-11-29).
-- Same bodies, the inner calls schema-qualified (still inlinable; the results are identical, nothing is recomputed).
CREATE OR REPLACE FUNCTION crm_tag_keys(tags text[]) RETURNS text[]
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT coalesce(array_agg(DISTINCT public.crm_tag_key(t)) FILTER (WHERE public.crm_tag_key(t) <> ''), '{}') FROM unnest(coalesce(tags, '{}')) AS t $$;

CREATE OR REPLACE FUNCTION crm_party_digits(direction text, from_number text, to_number text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT right(public.crm_digits(CASE WHEN direction = 'inbound' THEN coalesce(nullif(from_number, ''), to_number)
                                      ELSE coalesce(nullif(to_number, ''), from_number) END), 10)
$$;
