-- Website chat (docs/vps/APPS.md; Firebase ChatWidget, ChatSession, ChatSession/<id>/messages). Contacts and the
-- inbox entries (Activity type live_chat) live in the typed contacts / activities tables.
SELECT crm_docstore_create('app_chat_widgets', 'chat_widget');
SELECT crm_docstore_create('app_chat_sessions', 'chat_session');
SELECT crm_docstore_create('app_chat_messages', 'chat_message');
CREATE INDEX app_chat_messages_time ON app_chat_messages (parent_id, (doc ->> 'created_at'));
