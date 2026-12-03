-- Conversations inbox Filters drawer (docs/vps/CONVERSATIONS.md section 2b): "Last Message Channel" and "Last Message
-- Direction" read the conversations summary newest first, so each is an index range read like the plain list
-- (conversations_recent). Contact conditions join contacts by primary key; Tag uses contacts_tags (GIN on tag_keys),
-- Assigned contacts_assigned, Contact Type contacts_status. Source gets its own index here for selective sources.
CREATE INDEX IF NOT EXISTS conversations_last_type ON conversations (sub_account_id, last_type, last_message_at DESC, conv_key DESC);
CREATE INDEX IF NOT EXISTS conversations_last_direction ON conversations (sub_account_id, last_direction, last_message_at DESC, conv_key DESC);
CREATE INDEX IF NOT EXISTS contacts_source ON contacts (sub_account_id, source) WHERE deleted_at IS NULL AND source IS NOT NULL;
