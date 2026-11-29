-- Custom-domain re-verification (src/sites/repo.js sweepDomains, worker every 15 minutes): pending domains are checked
-- again until their DNS points here (they then go live without anyone pressing "Verify"); verified domains are checked
-- once a day. A domain verified ON THE VPS whose DNS points elsewhere on 7 daily checks in a row is unverified (no more
-- certificate / pages for it). Domains that came verified from Firebase (vps_verified_at NULL) are never unverified by
-- the sweep: their DNS still points at Firebase Hosting until the owner moves it at cutover.
ALTER TABLE site_domains ADD COLUMN check_failures integer NOT NULL DEFAULT 0;
ALTER TABLE site_domains ADD COLUMN vps_verified_at timestamptz;
CREATE INDEX site_domains_check ON site_domains (verified, last_check_at NULLS FIRST);
