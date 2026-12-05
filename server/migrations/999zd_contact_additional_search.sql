-- Search finds a contact by its additional emails / phones too (owner, 2026-12: they are lists of the primary Email /
-- Phone, src/lib/contactAdditional.js). search_text stays as it is (rewriting that generated column would rewrite
-- every contact row); the lists get their own text, indexed only for the few contacts that have any.
-- repo/contacts.js searchConds: `crm_additional_text(...) LIKE` next to `search_text LIKE`.
-- Inner calls are schema-qualified (pg_restore runs with an empty search_path: 311_restore_safe_functions.sql).

CREATE OR REPLACE FUNCTION crm_additional_text(emails text[], phones text[]) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lower(coalesce(array_to_string(emails, ' '), '')) || ' ' ||
         coalesce((SELECT string_agg(public.crm_digits(p), ' ') FROM unnest(phones) AS p), '')
$$;

CREATE INDEX IF NOT EXISTS contacts_additional_search ON contacts
  USING gin (crm_additional_text(additional_emails, additional_phones) gin_trgm_ops)
  WHERE cardinality(additional_emails) + cardinality(additional_phones) > 0;
