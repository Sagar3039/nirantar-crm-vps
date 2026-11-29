-- Conversation AI (docs/vps/APPS.md; Firebase AIAgent, AISuggestion, AIUsage) + the inbound queue AIInbound (VPS only:
-- the outbox handler queues inbound messages for the worker, which answers them at most once) + PlatformSecret
-- (server-only platform config: secret values sealed with CREDENTIALS_KEY, never sent to a browser).
SELECT crm_docstore_create('app_ai_agents', 'ai_agent');
SELECT crm_docstore_create('app_ai_suggestions', 'ai_suggestion');
SELECT crm_docstore_create('app_ai_usage', 'ai_usage');
SELECT crm_docstore_create('app_ai_inbound', 'ai_inbound');
SELECT crm_docstore_create('app_platform_secrets', 'platform_secret');
CREATE INDEX app_ai_inbound_queued ON app_ai_inbound (created_at) WHERE doc ->> 'status' = 'queued';
