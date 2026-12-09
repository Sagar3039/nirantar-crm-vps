-- Contacts list parity with GoHighLevel (src/lib/contactFilterSql.js): the new filters stay index-backed on big
-- sub-accounts (FranNest ~79k contacts, production ~505k).
--
-- crm_extra_tokens(extra) lists the `extra` values the filters compare exactly, as  <filter key> U+001F <first 64
-- characters of lower(btrim(value))>  (the same shape as crm_cf_tokens): social ids, the email verification status,
-- followers, and the first / last attribution (lib/attribution.cjs ATTRIBUTION_KEYS). "is" / "is any of" add
--   crm_extra_tokens(c.extra) && <tokens>
-- in front of the exact comparison, which still decides: the tokens only narrow.
CREATE OR REPLACE FUNCTION crm_extra_tokens(x jsonb) RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE COST 1000 AS $$
  SELECT coalesce(array_agg(DISTINCT t.k || chr(31) || left(t.s, 64)), '{}')
  FROM (
    SELECT k, lower(btrim(x ->> k)) AS s
      FROM unnest(ARRAY['facebook_id', 'google_id', 'instagram_id', 'tiktok_lead_id']) AS k
     WHERE jsonb_typeof(x) = 'object' AND jsonb_typeof(x -> k) IN ('string', 'number')
    UNION ALL
    SELECT 'email_status', lower(btrim(x -> 'email_verification' ->> 'status'))
     WHERE jsonb_typeof(x) = 'object' AND jsonb_typeof(x -> 'email_verification') = 'object'
    UNION ALL
    SELECT 'followers', lower(btrim(e #>> '{}'))
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(x) = 'object' AND jsonb_typeof(x -> 'followers') = 'array' THEN x -> 'followers' ELSE '[]'::jsonb END) AS e
     WHERE jsonb_typeof(e) IN ('string', 'number')
    UNION ALL
    SELECT 'attr_first_' || e.key, lower(btrim(e.value #>> '{}'))
      FROM jsonb_each(CASE WHEN jsonb_typeof(x) = 'object' AND jsonb_typeof(x -> 'attribution') = 'object' THEN x -> 'attribution' ELSE '{}'::jsonb END) AS e
     WHERE jsonb_typeof(e.value) IN ('string', 'number')
       AND e.key IN ('source', 'medium', 'utm_source', 'utm_medium', 'utm_campaign', 'campaign_id', 'utm_content', 'utm_keyword', 'utm_term',
                     'utm_matchtype', 'adgroup_id', 'ad_id', 'fbclid', 'gclid')
    UNION ALL
    SELECT 'attr_last_' || e.key, lower(btrim(e.value #>> '{}'))
      FROM jsonb_each(CASE WHEN jsonb_typeof(x) <> 'object' THEN '{}'::jsonb
                           WHEN jsonb_typeof(x -> 'last_attribution') = 'object' THEN x -> 'last_attribution'
                           WHEN jsonb_typeof(x -> 'attribution') = 'object' THEN x -> 'attribution' ELSE '{}'::jsonb END) AS e
     WHERE jsonb_typeof(e.value) IN ('string', 'number')
       AND e.key IN ('source', 'medium', 'utm_source', 'utm_medium', 'utm_campaign', 'campaign_id', 'utm_content', 'utm_keyword', 'utm_term',
                     'utm_matchtype', 'adgroup_id', 'ad_id', 'fbclid', 'gclid')
  ) AS t
  WHERE t.s <> ''
$$;

-- Like contacts_cf_tokens: CREATE INDEX blocks contact writes while it builds (~10-20 s on production). To avoid that,
-- build it first outside a transaction (this migration then only finds it):
--   <the CREATE FUNCTION above>
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS contacts_extra_tokens ON contacts USING gin (public.crm_extra_tokens(extra)) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS contacts_extra_tokens ON contacts USING gin (public.crm_extra_tokens(extra)) WHERE deleted_at IS NULL;
CREATE STATISTICS IF NOT EXISTS contacts_extra_tokens_stx ON (public.crm_extra_tokens(extra)) FROM contacts;

-- Workflow (active / finished) per contact: every status, not only waiting.
CREATE INDEX IF NOT EXISTS automation_runs_contact_any ON automation_runs (sub_account_id, contact_id, automation_id) WHERE contact_id IS NOT NULL;
-- Client portal (offer / product) per contact.
CREATE INDEX IF NOT EXISTS members_contact ON members (sub_account_id, contact_id) WHERE contact_id IS NOT NULL;
