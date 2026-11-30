-- Customer support and the suggestions board on the VPS (server/src/support, vendored functions/src/support/*.js and
-- functions/src/agency/ideas*.js). Platform-wide collections in the apps document store shape (951_apps_docstore.sql):
--   SupportRequest, SupportMessage                      the `support` callable
--   Idea, IdeaVote, IdeaTag, IdeaComment, IdeaNote      the `ideas` callable
-- sub_account_id is the request's sub-account when it has one, else NULL (no outbox row then).
SELECT crm_docstore_create('app_support_requests', 'support_request');
SELECT crm_docstore_create('app_support_messages', 'support_message');
SELECT crm_docstore_create('app_ideas', 'idea');
SELECT crm_docstore_create('app_idea_votes', 'idea_vote');
SELECT crm_docstore_create('app_idea_tags', 'idea_tag');
SELECT crm_docstore_create('app_idea_comments', 'idea_comment');
SELECT crm_docstore_create('app_idea_notes', 'idea_note');

-- Daily limits of the two callables (functions/src/lib/rateLimit.js enforceDailyLimit: RateLimits/<bucket>_<key>_<day>).
CREATE TABLE support_daily_limits (
  bucket  text NOT NULL,
  key     text NOT NULL,
  day     date NOT NULL,
  count   integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, key, day)
);
