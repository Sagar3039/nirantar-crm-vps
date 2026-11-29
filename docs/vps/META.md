# WhatsApp Cloud API, Facebook / Instagram messages and the Social Planner on the VPS

Branch `meta`. The Firebase logic is vendored unchanged (`python server/src/apps/vendor.py <functions/src>`) and runs
on the apps document store (APPS.md); Firebase stays untouched and keeps serving everything until a sub-account is cut
over. Front-end flags default to Firestore.

## Code

| Where | What |
| --- | --- |
| `server/src/meta/vendor/` | `conversations/meta/*` (graph, config, store, connect, webhook, send), `conversations/meta.js`, `conversations/whatsapp/*` (model, templates, store, cloud, send, webhook, api, secrets), `conversations/channels.js`, `leadAds/meta.js`, `automation/actions/whatsappTemplate.js` |
| `server/src/social/vendor/` | `social/*` + `social/networks/*` + `networkRules.json` (Facebook, Instagram, Threads, LinkedIn, YouTube, Google Business Profile, Pinterest, TikTok, Bluesky) |
| `server/src/meta/index.js` | `configureMeta` (points the stand-ins at the API), callables, webhooks, workflow steps, housekeeping |
| `server/src/social/index.js` | `socialPlanner` callable, public invite route, OAuth callback, browser lists, publishing / RSS sweeps |
| `server/src/meta/http.js` | callable `request` builder (auth, data, rawRequest, `vps.guard`), HttpsError -> HTTP, Express-style adapter (rawBody, redirect) |
| `server/src/apps/fb/` (new) | `guard` (the API's permission checks), `tokenCrypto` (CREDENTIALS_KEY secret box), `functionUrl`, `rateLimit`, `audit`, `billingHooks`, `credentialsStore`, `conversationsStorage` (VPS disk), `smsWebhooks` (STOP / START), `leadAdsWebhook` (-> `ingestLeadgen`), `connectionLost`, `liveChatSend`, `templateRender` (loadMergeContext from PostgreSQL), `scheduler`, `runtime` |
| `server/src/apps/docStore.cjs` | new: `sealed` collection fields (stored `sealed:<CREDENTIALS_KEY ciphertext>`, read in clear) |
| `server/src/apps/store.js` | new: `MetaConnection` = `lead_ads_pages` (virtual; Page token sealed in `page_token_enc`), Contact lookups by `whatsapp_wa_id` / `facebook_psid` / `instagram_igsid` / phone `in`, Activity lookups by `provider_sid`, Activity `set(merge)` / `update` patch the row (delivery statuses) |
| `server/src/conversations/send.js` | `registerWhatsAppRouter`: every `whatsapp:+...` send (inbox, scheduled, workflow "Send WhatsApp", AI replies) asks Meta first, exactly like `twilioMessaging.deliverSms`; null = Twilio as before |

## Schema (`961_meta.sql`)

Document-store tables (`crm_docstore_create`, outbox `<kind>.*` for live refresh): `app_whatsapp_connections`
(WhatsAppConnection/{subAccountId}), `app_whatsapp_templates`, `app_whatsapp_threads` (24-hour window),
`app_meta_pending` (Pages offered after Facebook Login, `pages` sealed), `app_meta_seen` (webhook message ids, 8 days),
`app_meta_threads` (Messenger / Instagram 24-hour rule), `app_social_accounts`, `app_social_credentials`,
`app_social_posts`, `app_social_oauth_states`, `app_social_pending`, `app_social_invites`, `app_social_categories`,
`app_social_feeds`, `app_social_feed_items`. Indexes: WhatsApp `phone_number_id` / `waba_id`, `lead_ads_pages`
`data->>'ig_account_id'`, `app_meta_seen.created_at`.

MetaConnection is not a new table: one row of `lead_ads_pages` per Facebook Page serves Messenger, Instagram DMs and
lead ads (the shared connect flow writes it; `ig_account_id`, `connected_by`, ... in `data`).

Secrets: WhatsApp `token_enc` / `app_secret_enc` and Social `*_enc` are sealed by `fb/tokenCrypto.cjs` with
CREDENTIALS_KEY ("v1.<iv>.<tag>.<data>"); PlatformSecret/meta `app_secret` and MetaPendingConnect `pages` are sealed
store fields; Page tokens are `lead_ads_pages.page_token_enc`. No token or secret is returned to a browser.

Messages are `activities` rows (types `whatsapp` / `facebook` / `instagram`, ids `wa_<hash>` / `meta_<hash>` like
Firebase), so the inbox, outbox `message.*` (workflow "customer replied", AI agents), last activity and the
conversation summary work as for SMS.

## Endpoints

| Method and path | What |
| --- | --- |
| `POST /v1/callables/whatsapp` | ops `status`, `set_provider`, `connect_embedded`, `connect_manual`, `refresh`, `disconnect`, `templates`, `sync_templates`, `create_template`, `delete_template`, `send_template`, `app_status`, `save_app_config` (same permissions as Firebase) |
| `POST /v1/callables/metaSaveAppConfig`, `metaAppStatus` | platform admin: Meta app (App ID / Secret / verify token / Graph version) |
| `POST /v1/callables/metaConnectUrl`, `metaPendingPages`, `metaConnectPages`, `metaDisconnect` | sub-account admin: Facebook Login, pick Pages, subscribe, disconnect |
| `POST /v1/callables/metaConnections` | anyone in the sub-account: names / status, `canManage` |
| `POST /v1/callables/sendChannelMessage` | inbox reply on website chat / Facebook / Instagram (Meta's 24-hour / HUMAN_AGENT 7-day rule) |
| `POST /v1/callables/socialPlanner` | every Social Planner op (status, connect, posts, CSV import, Evergreen, RSS, invites, AI caption, platform apps) |
| `POST /v1/public/social/invite` | the client's invite link (no sign-in, token-scoped) |
| `GET /v1/accounts/:a/social/accounts\|posts\|categories\|feeds` | the lists the browser read from Firestore (Marketing view) |

## Webhook / OAuth URLs (register at Meta)

Base `PUBLIC_API_URL` = `https://srv2214325.hstgr.cloud/api` (staging `https://srv2214325.hstgr.cloud/staging/api`).

| URL | Meta setting |
| --- | --- |
| `/hooks/meta` (GET verify, POST) | Webhooks product, objects **Page** (fields `messages`, `messaging_postbacks`, `leadgen`) and **Instagram** (`messages`); a `whatsapp_business_account` body is handed to the WhatsApp handler too |
| `/hooks/whatsapp` (GET verify, POST) | WhatsApp > Configuration callback (fields `messages`, `message_template_status_update`, `message_template_quality_update`, `template_category_update`) |
| `/hooks/meta/oauth` | Facebook Login valid OAuth redirect URI (Page connect) |
| `/hooks/social/oauth` | every Social Planner network's redirect URI (Meta, Threads, LinkedIn, Google, Pinterest, TikTok) |
| `/hooks/meta/leadgen` | unchanged (lead ads only, env config) |

Signature: `X-Hub-Signature-256` = HMAC-SHA256 of the raw body with the app secret (own-app WhatsApp numbers: that
app's secret, applied only to its own connections), checked timing-safe before parsing; anything else 403. Verify
token: the one saved with the Meta app. Messages are deduplicated (MetaSeen claims, deterministic Activity ids).

## Workflows

`send_whatsapp_template` (vendored step: any time, approved template, merge tags, DND, Activity marked automated)
and `send_channel_message` (auto / chat / Facebook / Instagram, the contact's latest channel, permanent vs retryable
errors as on Firebase). Both refuse with `AUTOMATED_SENDS=off`. "Send WhatsApp" (free-form) goes through the
conversations SMS service and so through Meta when the sub-account chose it.

## Metering

WhatsApp on Meta: `billing/metering.js` `assertCanSend` before each send, `recordUsage` category `whatsapp` per
message out and in (account `customer`: the customer's own WhatsApp Business account pays Meta, so the row is not
billed, like Firebase whoPays), `refundFailedMessage` on a failed status. AI captions: the AI agents' `ai_agent`
authorize / record / void. Messenger / Instagram / social posts are not charged (as on Firebase).

## Front end (flags, default Firestore)

`VITE_WHATSAPP_BACKEND`, `VITE_META_BACKEND`, `VITE_SOCIAL_BACKEND` = `postgres` (+ `VITE_CRM_API_URL`, optional
`VITE_APPS_PG_ACCOUNTS`; only after the sub-account's contacts moved): `src/lib/appsApiModel.js` routes `whatsapp`,
`meta*`, `sendChannelMessage`, `socialPlanner` to `/v1/callables/<name>`; `socialApi.js` reads the Social lists from
the VPS (refreshed by the SSE stream) and the invite page calls the public route. Tests `tests/meta-backend.test.js`.

## Importer

Step `meta` (`migration/importer/lib/meta.mjs`, verify in `verify.mjs`): WhatsAppConnection / Template / Thread,
MetaThread, SocialAccount, SocialCredential, SocialPost, SocialInvite, SocialCategory, SocialRssFeed, SocialRssItem.
Firebase-encrypted tokens are NOT copied (the VPS cannot open them): connections load as `needs_reconnect`
(`imported_status`), people reconnect after the cutover. Scheduled / recurring / queued posts load as drafts
(`imported_status`, no `due_ms`), Evergreen categories and RSS feeds switched off (`imported_active`), so the VPS
never posts what Firebase still posts. MetaConnection loads with the `intake` step (Page token sealed).

## Parity gaps / not done

- Imported connections need a reconnect (WhatsApp, social accounts): their Firebase tokens are encrypted with
  MAILBOX_TOKEN_ENCRYPTION_KEY, which the VPS does not have (no new Google credentials, DECISIONS.md #8).
- Bulk WhatsApp / bulk SMS stay on Firebase (`bulkTemplateContent` / `sendBulkTemplate` are vendored but not exposed);
  bulk delivery / reply counters are no-ops on the VPS.
- Merge tags in WhatsApp template values: contact / user / location only (no custom values / custom fields), like the
  workflow engine on the VPS.
- Instagram / Messenger profile pictures are not copied to the VPS disk; WhatsApp inbound media is (16 MB cap).
- The Meta app config lives in PlatformSecret/meta on the VPS, separate from Firebase: a platform admin saves it once
  in Platform Settings when the VPS starts serving these webhooks (the export has no PlatformSecret/meta).
- One Meta app callback URL per object: moving a Page / number to the VPS means pointing the app's webhook at the VPS,
  which moves every Page / number of that app at once (owner-run, at cutover; until then Firebase keeps them).
- The Social Planner publishing / RSS sweeps run in every worker (leases + deterministic ids prevent double posts).

## Tests

`server/test/meta.test.js` (12) and `server/test/social.test.js` (5) on embedded PostgreSQL with a fake Graph API /
fake networks; `migration/importer/test/meta.test.mjs` (2); `tests/meta-backend.test.js` (4).
