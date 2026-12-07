# Unused indexes: review on 2026-12-29 (drop nothing before then)

Perf agent, 2026-12-06. Source: `pg_stat_user_indexes.idx_scan = 0` on production (`nirantar` database, read-only
query), counted since the statistics started on 2026-11-29 (cluster start after the move; `stats_reset` is empty).
Unique and primary-key indexes are left out (they enforce rules, not speed).

**211 indexes, 193 MB in all, never read in 7 days.** 12 of them are over 1 MB (182 MB); the other 199 are 16-240 kB
indexes on tables that are still empty or nearly empty (app docstore, deals, billing, payments, courses, support).

## How to use this list on 2026-12-29

1. Run the same query again (below). An index read even once since 2026-11-29 leaves the list.
2. Only the big ones are worth a decision. A 16 kB index on an empty table costs nothing; it is there for the day the
   feature gets data, and dropping it then would make that feature slow.
3. For each big one that is still unread, check the feature in the "owner feature" column is really unused by FranNest
   and the other accounts (a filter nobody chose in 30 days is not the same as a filter nobody needs).
4. Drop with `DROP INDEX CONCURRENTLY` (outside a transaction) and a migration that does `DROP INDEX IF EXISTS`, so a
   new database matches. Keep the `CREATE INDEX` text from this file to put one back.

```sql
SELECT s.relname AS tbl, s.indexrelname AS idx, pg_size_pretty(pg_relation_size(s.indexrelid)) AS size, s.idx_scan
  FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid = s.indexrelid
 WHERE s.schemaname = 'public' AND s.idx_scan = 0 AND NOT i.indisunique AND NOT i.indisprimary
 ORDER BY pg_relation_size(s.indexrelid) DESC;
```

## The 12 over 1 MB: candidates for 2026-12-29

| Index | Table | Size | Created by | Owner feature | Note for the decision |
| --- | --- | --- | --- | --- | --- |
| contacts_activity | contacts | 63 MB | 001_contacts_companies.sql | Contacts list sorted by last activity | Sort option exists in the UI; nobody used it in 7 days. Keep if the sort stays. Also costs every contact write. |
| contacts_custom_fields | contacts | 49 MB | 999u_contact_filters.sql | Smart lists: option / multi-select custom fields (`@>` jsonpath) | Unread because nobody filtered on an option field. The new contacts_cf_tokens index (perf/custom-field-filter) covers text fields only, so this one stays unless option filters move to tokens too. |
| audit_entries_document | audit_entries | 17 MB | 801_admin.sql | Audit log: history of one document | Admin screen; rare by nature. |
| audit_log_entity | audit_log | 13 MB | 002_outbox.sql | Audit log: history of one record | Same. |
| audit_entries_sub_actor | audit_entries | 11 MB | 801_admin.sql | Audit log filter by user (sub-account) | Same. |
| audit_entries_agency_actor | audit_entries | 11 MB | 801_admin.sql | Audit log filter by user (agency) | Same. |
| audit_entries_sub_action | audit_entries | 9976 kB | 801_admin.sql | Audit log filter by action | Same. |
| audit_entries_sub_module | audit_entries | 8504 kB | 801_admin.sql | Audit log filter by module | Same. |
| audit_log_account | audit_log | 2600 kB | 002_outbox.sql | Audit log of one sub-account | Same. |
| conversations_last_type | conversations | 2016 kB | 999u_conversation_filters.sql | Conversations filter by channel | Small; keep. |
| conversations_last_direction | conversations | 2008 kB | 999u_conversation_filters.sql | Conversations filter "unanswered" | Small; keep. |
| conversations_contact | conversations | 1464 kB | 101_conversations.sql | Conversations of one contact | Probably served by another index now; check with EXPLAIN before dropping. |

The audit indexes (about 73 MB) grow with every write and are read only when an admin opens the audit log with a
filter. They are the best candidates; ask the owner whether audit filters must stay fast before dropping.

## Full list (idx_scan = 0 on 2026-12-06)

| Index | Table | Size | Created by |
| --- | --- | --- | --- |
| contacts_activity | contacts | 63 MB | 001_contacts_companies.sql |
| contacts_custom_fields | contacts | 49 MB | 999u_contact_filters.sql |
| audit_entries_document | audit_entries | 17 MB | 801_admin.sql |
| audit_log_entity | audit_log | 13 MB | 002_outbox.sql |
| audit_entries_sub_actor | audit_entries | 11 MB | 801_admin.sql |
| audit_entries_agency_actor | audit_entries | 11 MB | 801_admin.sql |
| audit_entries_sub_action | audit_entries | 9976 kB | 801_admin.sql |
| audit_entries_sub_module | audit_entries | 8504 kB | 801_admin.sql |
| audit_log_account | audit_log | 2600 kB | 002_outbox.sql |
| conversations_last_type | conversations | 2016 kB | 999u_conversation_filters.sql |
| conversations_last_direction | conversations | 2008 kB | 999u_conversation_filters.sql |
| conversations_contact | conversations | 1464 kB | 101_conversations.sql |
| usage_events_sub_period | usage_events | 304 kB | 601_billing.sql |
| kb_articles_search | kb_articles | 240 kB | 999zzb_help_center.sql |
| kb_articles_title_trgm | kb_articles | 64 kB | 999zzb_help_center.sql |
| wallet_transactions_ref | wallet_transactions | 40 kB | 601_billing.sql |
| messaging_opt_events_phone | messaging_opt_events | 40 kB | 101_conversations.sql |
| app_ai_usage_doc | app_ai_usage | 32 kB | 951_apps_docstore.sql (docstore helper) |
| app_social_accounts_doc | app_social_accounts | 24 kB | 951_apps_docstore.sql (docstore helper) |
| app_document_templates_doc | app_document_templates | 24 kB | 951_apps_docstore.sql (docstore helper) |
| call_recordings_phone_keys | call_recordings | 24 kB | 981_recordings_page.sql |
| deals_search | deals | 24 kB | 301_opportunities.sql |
| app_support_requests_doc | app_support_requests | 24 kB | 951_apps_docstore.sql (docstore helper) |
| deals_tags | deals | 24 kB | 301_opportunities.sql |
| deals_followers | deals | 24 kB | 301_opportunities.sql |
| app_social_invites_doc | app_social_invites | 24 kB | 951_apps_docstore.sql (docstore helper) |
| app_chat_sessions_doc | app_chat_sessions | 24 kB | 951_apps_docstore.sql (docstore helper) |
| app_social_credentials_doc | app_social_credentials | 24 kB | 951_apps_docstore.sql (docstore helper) |
| users_assigned | users | 24 kB | 003_tenancy.sql |
| appointments_members | appointments | 24 kB | 401_calendars_core.sql |
| app_chat_widgets_doc | app_chat_widgets | 24 kB | 951_apps_docstore.sql (docstore helper) |
| app_social_posts_doc | app_social_posts | 24 kB | 951_apps_docstore.sql (docstore helper) |
| conversation_states_starred | conversation_states | 24 kB | 101_conversations.sql |
| automations_live_types | automations | 24 kB | 201_workflows.sql |
| app_social_feed_items_doc | app_social_feed_items | 16 kB | 951_apps_docstore.sql (docstore helper) |
| email_messages_recent | email_messages | 16 kB | 502_email.sql |
| app_social_categories_doc | app_social_categories | 16 kB | 951_apps_docstore.sql (docstore helper) |
| email_messages_account | email_messages | 16 kB | 502_email.sql |
| billing_invoices_open | billing_invoices | 16 kB | 601_billing.sql |
| campaigns_account | campaigns | 16 kB | 502_email.sql |
| activities_deal | activities | 16 kB | 997_deal_activity.sql |
| billing_events_agency | billing_events | 16 kB | 601_billing.sql |
| billing_events_account | billing_events | 16 kB | 601_billing.sql |
| app_support_requests_account | app_support_requests | 16 kB | 951_apps_docstore.sql (docstore helper) |
| app_support_messages_account | app_support_messages | 16 kB | 951_apps_docstore.sql (docstore helper) |
| call_recordings_kind | call_recordings | 16 kB | 981_recordings_page.sql |
| app_ideas_doc | app_ideas | 16 kB | 951_apps_docstore.sql (docstore helper) |
| billing_notices_agency | billing_notices | 16 kB | 601_billing.sql |
| app_idea_votes_doc | app_idea_votes | 16 kB | 951_apps_docstore.sql (docstore helper) |
| lessons_module | lessons | 16 kB | 702_memberships.sql |
| app_idea_tags_doc | app_idea_tags | 16 kB | 951_apps_docstore.sql (docstore helper) |
| automation_versions_of | automation_versions | 16 kB | 201_workflows.sql |
| app_idea_comments_doc | app_idea_comments | 16 kB | 951_apps_docstore.sql (docstore helper) |
| member_access_tx | member_access | 16 kB | 702_memberships.sql |
| app_idea_notes_doc | app_idea_notes | 16 kB | 951_apps_docstore.sql (docstore helper) |
| support_cases_open_due | support_cases | 16 kB | 999zz_support_desk.sql |
| support_cases_sub_account | support_cases | 16 kB | 999zz_support_desk.sql |
| support_cases_resolved | support_cases | 16 kB | 999zz_support_desk.sql |
| pay_products_account | pay_products | 16 kB | 602_payments.sql |
| pay_invoices_account | pay_invoices | 16 kB | 602_payments.sql |
| pay_invoices_contact | pay_invoices | 16 kB | 602_payments.sql |
| call_recordings_contact | call_recordings | 16 kB | 981_recordings_page.sql |
| lessons_course | lessons | 16 kB | 702_memberships.sql |
| system_workflow_rules_event | system_workflow_rules | 16 kB | 999zz_platform_events.sql |
| platform_messages_broadcast | platform_messages | 16 kB | 999zz_platform_events.sql |
| platform_messages_rule | platform_messages | 16 kB | 999zz_platform_events.sql |
| case_events_type | case_events | 16 kB | 999zz_support_desk.sql |
| call_recordings_sweep | call_recordings | 16 kB | 981_recordings_page.sql |
| pay_links_account | pay_links | 16 kB | 602_payments.sql |
| pay_transactions_account | pay_transactions | 16 kB | 602_payments.sql |
| automation_step_sends_run | automation_step_sends | 16 kB | 201_workflows.sql |
| twilio_change_log_account | twilio_change_log | 16 kB | 992_phone_system.sql |
| billing_accounts_agency | billing_accounts | 16 kB | 601_billing.sql |
| app_documents_doc | app_documents | 16 kB | 951_apps_docstore.sql (docstore helper) |
| sub_account_invitations_sub | sub_account_invitations | 16 kB | 801_admin.sql |
| scheduled_messages_contact | scheduled_messages | 16 kB | 101_conversations.sql |
| app_document_events_doc | app_document_events | 16 kB | 951_apps_docstore.sql (docstore helper) |
| calendar_connections_account | calendar_connections | 16 kB | 402_calendars_sync.sql |
| app_whatsapp_connections_doc | app_whatsapp_connections | 16 kB | 951_apps_docstore.sql (docstore helper) |
| custom_values_sub | custom_values | 16 kB | 801_admin.sql |
| booking_calendars_slug | booking_calendars | 16 kB | 401_calendars_core.sql |
| phone_number_assignments_route | phone_number_assignments | 16 kB | 101_conversations.sql |
| app_whatsapp_templates_doc | app_whatsapp_templates | 16 kB | 951_apps_docstore.sql (docstore helper) |
| app_reviews_doc | app_reviews | 16 kB | 951_apps_docstore.sql (docstore helper) |
| message_send_keys_age | message_send_keys | 16 kB | 102_activities_one_table.sql |
| app_review_requests_doc | app_review_requests | 16 kB | 951_apps_docstore.sql (docstore helper) |
| app_notification_emails_doc | app_notification_emails | 16 kB | 951_apps_docstore.sql (docstore helper) |
| call_recordings_call | call_recordings | 16 kB | 101_conversations.sql |
| deals_pipeline_created | deals | 16 kB | 301_opportunities.sql |
| deals_contact | deals | 16 kB | 301_opportunities.sql |
| deals_list | deals | 16 kB | 301_opportunities.sql |
| app_whatsapp_threads_doc | app_whatsapp_threads | 16 kB | 951_apps_docstore.sql (docstore helper) |
| deals_owner | deals | 16 kB | 301_opportunities.sql |
| app_meta_pending_doc | app_meta_pending | 16 kB | 951_apps_docstore.sql (docstore helper) |
| app_reputation_settings_doc | app_reputation_settings | 16 kB | 951_apps_docstore.sql (docstore helper) |
| booking_calendars_account | booking_calendars | 16 kB | 401_calendars_core.sql |
| courses_account | courses | 16 kB | 702_memberships.sql |
| app_ai_assist_settings_doc | app_ai_assist_settings | 16 kB | 951_apps_docstore.sql (docstore helper) |
| app_meta_seen_doc | app_meta_seen | 16 kB | 951_apps_docstore.sql (docstore helper) |
| agencies_owner_uid | agencies | 16 kB | 003_tenancy.sql |
| course_modules_course | course_modules | 16 kB | 702_memberships.sql |
| app_chat_messages_doc | app_chat_messages | 16 kB | 951_apps_docstore.sql (docstore helper) |
| stored_files_account | stored_files | 16 kB | 501_files.sql |
| app_meta_threads_doc | app_meta_threads | 16 kB | 951_apps_docstore.sql (docstore helper) |
| appointments_calendar | appointments | 16 kB | 401_calendars_core.sql |
| app_ai_agents_doc | app_ai_agents | 16 kB | 951_apps_docstore.sql (docstore helper) |
| app_ai_suggestions_doc | app_ai_suggestions | 16 kB | 951_apps_docstore.sql (docstore helper) |
| appointments_email | appointments | 16 kB | 401_calendars_core.sql |
| appointments_external | appointments | 16 kB | 401_calendars_core.sql |
| app_platform_secrets_doc | app_platform_secrets | 16 kB | 951_apps_docstore.sql (docstore helper) |
| appointments_connection | appointments | 16 kB | 401_calendars_core.sql |
| cutover_log_account | cutover_log | 16 kB | 990_ops.sql |
| csp_reports_count | csp_reports | 16 kB | 994_csp_reports.sql |
| booking_calendars_slug_any | booking_calendars | 16 kB | 401_calendars_core.sql |
| access_requests_recipients | access_requests | 16 kB | 995_tenancy_extras.sql |
| access_requests_requester | access_requests | 16 kB | 995_tenancy_extras.sql |
| app_social_pending_doc | app_social_pending | 16 kB | 951_apps_docstore.sql (docstore helper) |
| media_files_account | media_files | 16 kB | 501_files.sql |
| media_files_path | media_files | 16 kB | 501_files.sql |
| app_social_oauth_states_doc | app_social_oauth_states | 16 kB | 951_apps_docstore.sql (docstore helper) |
| email_templates_account | email_templates | 16 kB | 502_email.sql |
| companies_name_trgm | companies | 16 kB | 001_contacts_companies.sql |
| app_social_feeds_doc | app_social_feeds | 16 kB | 951_apps_docstore.sql (docstore helper) |
| app_account_snapshots_doc | app_account_snapshots | 16 kB | 951_apps_docstore.sql (docstore helper) |
| app_ai_assist_settings_account | app_ai_assist_settings | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| booking_calendars_group | booking_calendars | 8192 bytes | 401_calendars_core.sql |
| calendar_groups_account | calendar_groups | 8192 bytes | 401_calendars_core.sql |
| app_notification_emails_account | app_notification_emails | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| companies_list | companies | 8192 bytes | 001_contacts_companies.sql |
| companies_name | companies | 8192 bytes | 001_contacts_companies.sql |
| calendar_rate_limits_expires | calendar_rate_limits | 8192 bytes | 401_calendars_core.sql |
| offers_account | offers | 8192 bytes | 702_memberships.sql |
| offers_pay_link | offers | 8192 bytes | 702_memberships.sql |
| automation_runs_anchor | automation_runs | 8192 bytes | 201_workflows.sql |
| calendar_connections_due | calendar_connections | 8192 bytes | 402_calendars_sync.sql |
| calendar_push_queue_due | calendar_push_queue | 8192 bytes | 402_calendars_sync.sql |
| deal_contacts_contact | deal_contacts | 8192 bytes | 301_opportunities.sql |
| opportunity_views_account | opportunity_views | 8192 bytes | 301_opportunities.sql |
| form_submissions_form | form_submissions | 8192 bytes | 302_public_intake.sql |
| form_submissions_contact | form_submissions | 8192 bytes | 302_public_intake.sql |
| api_keys_agency | api_keys | 8192 bytes | 302_public_intake.sql |
| lead_ads_pages_account | lead_ads_pages | 8192 bytes | 302_public_intake.sql |
| lead_ads_forms_account | lead_ads_forms | 8192 bytes | 302_public_intake.sql |
| media_folders_account | media_folders | 8192 bytes | 501_files.sql |
| lead_ads_leads_due | lead_ads_leads | 8192 bytes | 302_public_intake.sql |
| lead_ads_leads_account | lead_ads_leads | 8192 bytes | 302_public_intake.sql |
| members_list | members | 8192 bytes | 702_memberships.sql |
| members_uid | members | 8192 bytes | 702_memberships.sql |
| member_access_member | member_access | 8192 bytes | 702_memberships.sql |
| member_access_offer | member_access | 8192 bytes | 702_memberships.sql |
| call_recordings_agent | call_recordings | 8192 bytes | 981_recordings_page.sql |
| call_recordings_pending | call_recordings | 8192 bytes | 981_recordings_page.sql |
| pay_estimates_account | pay_estimates | 8192 bytes | 602_payments.sql |
| support_case_emails_case | support_case_emails | 8192 bytes | 999zz_support_desk.sql |
| pay_subscriptions_account | pay_subscriptions | 8192 bytes | 602_payments.sql |
| pay_credit_notes_account | pay_credit_notes | 8192 bytes | 602_payments.sql |
| member_access_sub | member_access | 8192 bytes | 702_memberships.sql |
| lesson_progress_member | lesson_progress | 8192 bytes | 702_memberships.sql |
| lesson_progress_lesson | lesson_progress | 8192 bytes | 702_memberships.sql |
| audit_exports_scope | audit_exports | 8192 bytes | 801_admin.sql |
| verification_codes_expires | verification_codes | 8192 bytes | 801_admin.sql |
| app_whatsapp_connections_account | app_whatsapp_connections | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_documents_open | app_documents | 8192 bytes | 952_apps_documents.sql |
| app_whatsapp_templates_account | app_whatsapp_templates | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_reviews_account | app_reviews | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_review_requests_account | app_review_requests | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| site_domains_check | site_domains | 8192 bytes | 993_site_domain_checks.sql |
| site_versions_site | site_versions | 8192 bytes | 701_sites.sql |
| site_slugs_site | site_slugs | 8192 bytes | 701_sites.sql |
| site_pages_site | site_pages | 8192 bytes | 701_sites.sql |
| app_whatsapp_threads_account | app_whatsapp_threads | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_meta_pending_account | app_meta_pending | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| sites_account | sites | 8192 bytes | 701_sites.sql |
| app_reputation_settings_account | app_reputation_settings | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| site_domains_site | site_domains | 8192 bytes | 701_sites.sql |
| app_meta_seen_account | app_meta_seen | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| url_redirects_path | url_redirects | 8192 bytes | 701_sites.sql |
| app_chat_messages_account | app_chat_messages | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_chat_messages_time | app_chat_messages | 8192 bytes | 954_apps_live_chat.sql |
| app_meta_threads_account | app_meta_threads | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_ai_agents_account | app_ai_agents | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_ai_suggestions_account | app_ai_suggestions | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_ai_inbound_account | app_ai_inbound | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_platform_secrets_account | app_platform_secrets | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_ai_inbound_queued | app_ai_inbound | 8192 bytes | 955_apps_ai.sql |
| trigger_link_clicks_link | trigger_link_clicks | 8192 bytes | 984_trigger_links.sql |
| app_social_pending_account | app_social_pending | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| email_domains_pending | email_domains | 8192 bytes | 985_email_identities.sql |
| app_social_oauth_states_account | app_social_oauth_states | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_account_snapshots_account | app_account_snapshots | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_social_feeds_account | app_social_feeds | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_social_feed_items_account | app_social_feed_items | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_social_categories_account | app_social_categories | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_whatsapp_connections_phone | app_whatsapp_connections | 8192 bytes | 961_meta.sql |
| app_whatsapp_connections_waba | app_whatsapp_connections | 8192 bytes | 961_meta.sql |
| lead_ads_pages_ig | lead_ads_pages | 8192 bytes | 961_meta.sql |
| app_meta_seen_created | app_meta_seen | 8192 bytes | 961_meta.sql |
| kb_searches_uid | kb_searches | 8192 bytes | 999zzb_help_center.sql |
| kb_deflections_uid | kb_deflections | 8192 bytes | 999zzb_help_center.sql |
| kb_bot_sessions_uid | kb_bot_sessions | 8192 bytes | 999zzb_help_center.sql |
| app_ideas_account | app_ideas | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_idea_votes_account | app_idea_votes | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_idea_tags_account | app_idea_tags | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_idea_comments_account | app_idea_comments | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| app_idea_notes_account | app_idea_notes | 8192 bytes | 951_apps_docstore.sql (docstore helper) |
| saas_subscriptions_sub | saas_subscriptions | 8192 bytes | 999z1_firebase_zero_tenancy.sql |
| media_zips_expires | media_zips | 8192 bytes | 999zb_firebase_zero_leftovers.sql |
| platform_events_topic | platform_events | 8192 bytes | 999zz_platform_events.sql |
| platform_events_agency | platform_events | 8192 bytes | 999zz_platform_events.sql |
| media_connections_account | media_connections | 8192 bytes | 999zc_media_library.sql |
| media_oauth_states_expires | media_oauth_states | 8192 bytes | 999zc_media_library.sql |
