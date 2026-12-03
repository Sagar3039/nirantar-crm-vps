-- Contacts parity with HighLevel (docs/vps/PARITY_CONTACTS.md).
--
-- "Export" of the Contacts list is a server job (jobs.type = 'contacts_export', src/jobs/contactParityHandlers.js):
-- the header row is part 0, every chunk of contacts the worker exports adds one part, and
-- GET /accounts/:a/jobs/:id/export.csv streams the parts in order. The parts go with the job row (ON DELETE CASCADE)
-- and are dropped by the worker's housekeeping after EXPORT_KEEP_DAYS (src/jobs/contactParityHandlers.js).
CREATE TABLE IF NOT EXISTS job_export_parts (
  job_id  text NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  seq     integer NOT NULL,
  body    text NOT NULL,
  PRIMARY KEY (job_id, seq)
);
