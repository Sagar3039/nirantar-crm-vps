-- Reputation (docs/vps/APPS.md; Firebase collections Review, ReviewRequest, ReputationSettings (id = sub-account id)).
SELECT crm_docstore_create('app_reviews', 'review');
SELECT crm_docstore_create('app_review_requests', 'review_request');
SELECT crm_docstore_create('app_reputation_settings', 'reputation_settings');
