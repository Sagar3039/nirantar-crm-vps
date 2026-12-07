-- Support desk, the daily manager digest (src/support/desk/digest.js): one row per local day it went out, so the worker
-- sends it once a day even with several workers or restarts.
CREATE TABLE IF NOT EXISTS support_digests (
  day         date PRIMARY KEY,
  sent_at     timestamptz NOT NULL DEFAULT now(),
  recipients  integer NOT NULL DEFAULT 0,
  summary     jsonb NOT NULL DEFAULT '{}'::jsonb
);
