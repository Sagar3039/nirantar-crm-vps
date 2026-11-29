-- WhatsApp Business Platform (Meta Cloud API), Facebook Messenger / Instagram DMs and the Social Planner
-- (docs/vps/META.md). Document-store tables (951_apps_docstore.sql) for the vendored Firebase logic:
--   WhatsAppConnection/{subAccountId}, WhatsAppTemplate/{sub}_{templateId}, WhatsAppThread/{sub}_{waId}
--   MetaPendingConnect/{nonce} (Pages offered after Facebook Login, 15 min; `pages` sealed with CREDENTIALS_KEY),
--   MetaSeen/{hash} (webhook message ids, 7 days), MetaThread/{fb|ig}_{owner}_{user} (Meta's 24-hour rule)
--   SocialAccount, SocialCredential (tokens sealed), SocialPost, SocialOAuthState, SocialPending, SocialInvite,
--   SocialCategory, SocialRssFeed, SocialRssItem
-- MetaConnection/{pageId} is NOT a new table: it is lead_ads_pages (302_public_intake.sql), one row per Facebook Page
-- for Messenger, Instagram and lead ads, Page token sealed in page_token_enc (src/apps/store.js).
-- Messages themselves are rows of `activities` (types whatsapp / facebook / instagram), so the inbox, the workflow
-- triggers and last activity see them like SMS.
SELECT crm_docstore_create('app_whatsapp_connections', 'whatsapp_connection');
SELECT crm_docstore_create('app_whatsapp_templates', 'whatsapp_template');
SELECT crm_docstore_create('app_whatsapp_threads', 'whatsapp_thread');
SELECT crm_docstore_create('app_meta_pending', 'meta_pending');
SELECT crm_docstore_create('app_meta_seen', 'meta_seen');
SELECT crm_docstore_create('app_meta_threads', 'meta_thread');
SELECT crm_docstore_create('app_social_accounts', 'social_account');
SELECT crm_docstore_create('app_social_credentials', 'social_credential');
SELECT crm_docstore_create('app_social_posts', 'social_post');
SELECT crm_docstore_create('app_social_oauth_states', 'social_oauth_state');
SELECT crm_docstore_create('app_social_pending', 'social_pending');
SELECT crm_docstore_create('app_social_invites', 'social_invite');
SELECT crm_docstore_create('app_social_categories', 'social_category');
SELECT crm_docstore_create('app_social_feeds', 'social_feed');
SELECT crm_docstore_create('app_social_feed_items', 'social_feed_item');

-- Webhook routing: a WhatsApp number / account -> its connection; an Instagram account -> its Page.
CREATE INDEX app_whatsapp_connections_phone ON app_whatsapp_connections ((doc ->> 'phone_number_id'));
CREATE INDEX app_whatsapp_connections_waba ON app_whatsapp_connections ((doc ->> 'waba_id'));
CREATE INDEX lead_ads_pages_ig ON lead_ads_pages ((data ->> 'ig_account_id'));
-- Housekeeping (worker): message-id claims and expired sign-in attempts are deleted after they expire.
CREATE INDEX app_meta_seen_created ON app_meta_seen (created_at);
