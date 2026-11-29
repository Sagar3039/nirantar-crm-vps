-- Sites and funnels (DESIGN.md phase 8): the builder's drafts (Firestore Site), their saved / published versions,
-- the published page snapshots the public renderer serves (SitePage), the per-sub-account slug index (SiteSlug),
-- custom-domain claims (SiteDomain), per-session view / conversion dedupe (SiteVisit) and Settings > URL Redirects
-- (UrlRedirect). Port of functions/src/sites/api.js; code in server/src/sites/.

-- Site/{id}: the builder document. `pages` is the draft page tree exactly as the editor writes it
-- ([{ id, name, slug, seo, sections: [...] }]); a legacy external link has no type and a `url`.
CREATE TABLE sites (
  id               text PRIMARY KEY,
  sub_account_id   text NOT NULL,
  agency_id        text,
  type             text,                          -- funnel | website | NULL (external link bookmark)
  name             text NOT NULL DEFAULT '',
  slug             text,
  url              text,                          -- external link only
  status           text NOT NULL DEFAULT 'draft', -- draft | published
  theme            jsonb NOT NULL DEFAULT '{}',
  pages            jsonb NOT NULL DEFAULT '[]',
  domain           jsonb,                         -- { name, requested_at }
  published_at     timestamptz,
  published_slug   text,
  published_pages  integer,
  unpublished_at   timestamptz,
  data             jsonb NOT NULL DEFAULT '{}',   -- every other field of the document
  version          integer NOT NULL DEFAULT 1,
  created_by       text,
  updated_by       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sites_account ON sites (sub_account_id, updated_at DESC);

-- Saved / published / restored copies of a site document (new on the VPS: the Firebase builder kept none).
-- The newest SITE_VERSIONS_KEEP saves are kept per site; publish versions are always kept.
CREATE TABLE site_versions (
  id              bigserial PRIMARY KEY,
  site_id         text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  sub_account_id  text NOT NULL,
  version         integer NOT NULL,
  kind            text NOT NULL,                  -- save | publish | restore
  doc             jsonb NOT NULL,                 -- { name, slug, type, theme, pages, domain }
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_versions_site ON site_versions (site_id, id DESC);

-- SiteSlug/{account}__{slug}: which site a /s/<account>/<slug> address serves and its page slugs.
CREATE TABLE site_slugs (
  sub_account_id   text NOT NULL,
  slug             text NOT NULL,
  agency_id        text,
  site_id          text NOT NULL,
  first_page_slug  text NOT NULL,
  pages            jsonb NOT NULL DEFAULT '{}',   -- { pageSlug: pageId }
  nav              jsonb NOT NULL DEFAULT '[]',   -- [{ name, slug }]
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, slug)
);
CREATE INDEX site_slugs_site ON site_slugs (site_id);

-- SitePage/{siteId}_{pageId}: the published snapshot (sanitised sections) + counters.
CREATE TABLE site_pages (
  id                  text PRIMARY KEY,           -- {siteId}_{pageId}
  sub_account_id      text NOT NULL,
  agency_id           text,
  site_id             text NOT NULL,
  page_id             text NOT NULL,
  site_slug           text,
  site_name           text,
  site_type           text,
  theme               jsonb NOT NULL DEFAULT '{}',
  name                text,
  slug                text,
  ord                 integer NOT NULL DEFAULT 0,
  seo                 jsonb NOT NULL DEFAULT '{}',
  sections            jsonb NOT NULL DEFAULT '[]',
  next_page_slug      text NOT NULL DEFAULT '',
  published           boolean NOT NULL DEFAULT false,
  published_at        timestamptz,
  published_by        text,
  unpublished_at      timestamptz,
  views               integer NOT NULL DEFAULT 0,
  conversions         integer NOT NULL DEFAULT 0,
  last_view_at        timestamptz,
  last_conversion_at  timestamptz,
  data                jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX site_pages_site ON site_pages (sub_account_id, site_id);

-- SitePage.daily.<day>.{views,conversions}
CREATE TABLE site_page_daily (
  page_row_id     text NOT NULL REFERENCES site_pages (id) ON DELETE CASCADE,
  sub_account_id  text NOT NULL,
  day             date NOT NULL,
  views           integer NOT NULL DEFAULT 0,
  conversions     integer NOT NULL DEFAULT 0,
  PRIMARY KEY (page_row_id, day)
);

-- SiteDomain/{hostname}: a site's custom domain claim. Served (and given a certificate by Caddy's on-demand TLS
-- `ask`) only once verified: its DNS points at this server (POST .../domain/verify) or it was verified on Firebase.
CREATE TABLE site_domains (
  domain            text PRIMARY KEY,
  sub_account_id    text NOT NULL,
  agency_id         text,
  site_id           text NOT NULL,
  site_slug         text NOT NULL,
  verified          boolean NOT NULL DEFAULT false,
  requested_at      timestamptz NOT NULL DEFAULT now(),
  verified_at       timestamptz,
  last_check_at     timestamptz,
  last_check_error  text,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_domains_site ON site_domains (site_id);

-- SiteVisit/{sha(site|page|session|event)}: one view / conversion per page and browser session (30 days).
CREATE TABLE site_visits (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  site_id         text NOT NULL,
  page_id         text NOT NULL,
  event           text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_visits_old ON site_visits (created_at);

-- UrlRedirect/{id} (Settings > URL Redirects): followed on a site's custom domain.
CREATE TABLE url_redirects (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  path            text NOT NULL,                  -- "/old-page"
  domain          text,                           -- NULL / '' = every domain of the sub-account
  target_url      text NOT NULL,
  code            integer NOT NULL DEFAULT 301,
  active          boolean NOT NULL DEFAULT true,
  data            jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX url_redirects_path ON url_redirects (sub_account_id, path);

-- Live updates for the Sites list / editor (SSE: ids only) and the audit trail.
CREATE TRIGGER sites_outbox AFTER INSERT OR UPDATE OR DELETE ON sites
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('site');
