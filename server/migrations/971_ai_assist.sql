-- AI assist (docs/vps/AI_ASSIST.md): one settings document per sub-account (id = sub-account id): on/off, brand voice,
-- business description, default language, email sign-off. Usage rows go to app_ai_usage (kind "assist", 955); the
-- token counts, never message text.
SELECT crm_docstore_create('app_ai_assist_settings', 'ai_assist_settings');
