-- Content-Security-Policy-Report-Only reports from the staff app (src/ops/csp.js, docs/vps/SECURITY.md), folded: one
-- row per directive + blocked origin + page path + script origin, with a count. No query strings or personal data.
CREATE TABLE csp_reports (
  key            text PRIMARY KEY,
  directive      text NOT NULL,
  blocked        text NOT NULL DEFAULT '',
  document_path  text NOT NULL DEFAULT '',
  source         text NOT NULL DEFAULT '',
  disposition    text NOT NULL DEFAULT 'report',
  sample         text,
  count          integer NOT NULL DEFAULT 1,
  first_seen     timestamptz NOT NULL DEFAULT now(),
  last_seen      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX csp_reports_count ON csp_reports (count DESC, last_seen DESC);
