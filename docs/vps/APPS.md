# Apps modules on the VPS: documents & contracts, reputation, live chat, AI agents

Branch `apps`. Modules whose Firebase logic is small enough to vendor unchanged, on PostgreSQL through a
Firestore-compatible document store. Firebase stays untouched; every module has a front-end flag (default Firestore).

## The document store (`server/src/apps/`)

| File | What |
| --- | --- |
| `docStore.cjs` | Firestore subset over PostgreSQL: `collection / doc / add / where / orderBy / limit / startAfter / count`, `get / set (merge) / create / update (dotted paths) / delete`, `runTransaction` (SELECT ... FOR UPDATE, writes in the same PG transaction, retried on 40001 / 40P01), `batch`, `collectionGroup`, `FieldValue` (serverTimestamp, increment, arrayUnion / arrayRemove, delete), `Timestamp`. Times are stored as ISO strings. |
| `store.js` | collection -> table map (`registerCollections`), read-only views of the typed tables (SubAccount, Users, Agency, Deal, Pipeline) and write adapters for Contact (`repo/contacts.js`: outbox contact.*) and Activity (`activities`: outbox message.*, the inbox, workflow triggers) |
| `fb/*.cjs` | stand-ins for the Firebase modules the vendored files require (admin = this store, notify = `staff_notifications`, lastActivity = `contacts.last_activity_*`, appUrls, https / firestore triggers, mailbox (none on the VPS yet), logger, unavailable) |
| `vendor.py` | re-copies the vendored Firebase files, rewriting require paths only: `python server/src/apps/vendor.py <functions/src>` |
| `register.js` | registration lines for `src/app.js` / `src/worker.js` |

Tables (`951_apps_docstore.sql`: `crm_docstore_create(table, kind)`): `(parent_id, id) PRIMARY KEY, sub_account_id, doc jsonb`,
GIN `doc jsonb_path_ops` (every equality / array-contains query), `(sub_account_id, created_at)`; an outbox trigger
writes small `<kind>.created | updated | purged` rows (ids + changed keys) so open pages refresh over SSE. Workflow
events are explicit (`crm_workflow_event()`, actor `workflow` when a workflow caused them: no self-triggering).

## Modules

| Module | Schema | Endpoints | Worker / workflows |
| --- | --- | --- | --- |
| Documents & contracts (`src/documents/`, vendored `functions/src/documents/*`) | `952`: `app_documents` (e-signature documents only), `app_document_templates`, `app_document_events` | `POST /v1/callables/documentSend / documentVoid / documentRemind / documentSigningLink`; records `GET/POST /v1/accounts/:a/documents`, `GET/PATCH/DELETE .../:id`, `GET .../:id/events`, `GET/POST/PATCH/DELETE .../document-templates` (firestore.rules: drafts only, server keys refused, delete = Payments delete); public `GET/POST /v1/public/documents/doc / sign / decline / final` | hourly sweep (expire, auto reminders, invoice retry; off with `AUTOMATED_SENDS=off`), `document_payment` handler (invoice paid -> document paid), step `send_document` (one document per step execution), events document_sent / viewed / signed / completed / declined |
| Reputation (`src/reputation/`, port of `growth/reputation.js`) | `953`: `app_reviews`, `app_review_requests`, `app_reputation_settings` | `POST /v1/callables/sendReviewRequest / saveReputationSettings`; `GET/POST/PATCH/DELETE /v1/accounts/:a/reviews`, `GET .../review-requests`, `GET .../reputation-settings`; widget `GET /v1/public/reviews/:a/:token.json | .js` | step `send_review_request`; `review_received` when a review is saved with a contact / reviewer email |
| Live chat (`src/liveChat/`, vendored `conversations/liveChat*.js`) | `954`: `app_chat_widgets`, `app_chat_sessions`, `app_chat_messages` (subcollection) | public `GET /v1/public/chat/config / site`, `POST /start / message / identify / seen`, `GET /messages?after=` (VPS: polled by the chat window); staff `chat-widgets` CRUD, `chat-sessions/:id(/messages)`, `POST /v1/accounts/:a/chat/reply` | inbound chat messages are `activities` (type live_chat): the inbox, "customer replied" triggers and last activity work as for SMS |
| AI agents (`src/aiAgents/`, vendored `growth/aiAgents.js`) | `955`: `app_ai_agents`, `app_ai_suggestions`, `app_ai_usage`, `app_ai_inbound` (queue), `app_platform_secrets` | `POST /v1/callables/aiAgentStatus / aiAgentSave / aiAgentDelete / aiAgentRefreshKnowledge / aiAgentTest / aiSuggestionSend / aiSuggestionDismiss`; `GET /v1/accounts/:a/ai-agents / ai-suggestions / ai-usage` | outbox `message.created` (inbound sms / whatsapp / email, active agent) -> queue -> worker claims at most once -> auto reply or suggestion (off with `AUTOMATED_SENDS=off`); step `ai_generate` (`{{ai.output}}`, save to a custom field) |

Website-chat visitors: Firebase custom tokens cannot be minted on the VPS (DECISIONS.md #8 / #9), so the VPS signs its
own visitor tokens (`vc1.<payload>.<HMAC>`, 30 days, `CHAT_TOKEN_SECRET`, else `STREAM_SECRET`); the resume key
re-mints one. The chat window (`public/widget/frame.js`, `chat.js`) uses them with `backend=vps` and polls
`/messages` every 3 s instead of a Firestore listener. Phone OTP sign-in stays on Firebase (needs custom tokens).

Claude is called through the official SDK (`@anthropic-ai/sdk`, shared factory `server/src/ai/client.js`, also used by
AI assist: [AI_ASSIST.md](AI_ASSIST.md)); same model / parameters / beta header as Firebase. Key: `ANTHROPIC_API_KEY`, else `PlatformSecret/ai.anthropic_api_key_sealed` (sealed with `CREDENTIALS_KEY`).
Metering: billing `ai_agent` (authorize before the call, record after a reply, void on failure; ref `ai:<activity |
test | wf:<run>:<node>:<n>>`); plan gate = billing `getAccess(...).modules.ai_agents`.

## Front end (flags, default Firestore)

`VITE_DOCUMENTS_BACKEND`, `VITE_REPUTATION_BACKEND`, `VITE_LIVECHAT_BACKEND`, `VITE_AI_BACKEND` = `postgres` (+
`VITE_CRM_API_URL`, optional `VITE_APPS_PG_ACCOUNTS`; a module moves only after the sub-account's contacts did):
`src/lib/appsApiModel.js` (pure, `tests/apps-backend.test.js`), `src/lib/appsApi.js`; callables are routed in
`src/lib/callable.js`; documents lists / records / writes / events in `documentsData.js` (refreshed by the SSE
stream); the signing page via `documentsApiBase`; the chat embed snippet adds `backend=vps`.

## Importer

Step `apps` (`migration/importer/lib/apps.mjs`, verify in `verify.mjs`): Document (with blocks), DocumentTemplate,
DocumentEvent, Review, ReviewRequest, ReputationSettings, ChatWidget, ChatSession, AIAgent, AISuggestion, AIUsage.
Open documents load with automatic reminders and invoice retry off (Firebase still runs them), active agents load
paused (`imported_status`). Staging (2026-11-29 export): Document 1, DocumentTemplate 9, DocumentEvent 5, ChatWidget 2,
ChatSession 2 (no Review*, AIAgent* in the export); verify OK.

## Parity gaps / not done

- Chat messages (ChatSession/<id>/messages) are not in the export: imported sessions have no message history.
- Email AI replies and reputation / documents "send from my mailbox" need Gmail / Outlook sending (skeleton on the VPS):
  AI email replies become suggestions; review requests go through SES.
- Inbound email replies to chat transcripts (EmailReplyRoute) are not on the VPS.
- Uploaded contact files of the Document collection stay with the contacts module (not loaded here).
- Front end (branch `meta`): the AI agents, reputation, chat widget / session and dashboard pages read their lists from
  the VPS behind the same flags (`src/lib/appsListsModel.js`, `appsLists.js`, `tests/apps-lists.test.js`); conversation
  AI drafts are polled every 10 s instead of a live listener.
- WhatsApp Cloud API, Facebook / Instagram messages, the social planner and `send_whatsapp_template` /
  `send_channel_message`: branch `meta`, [META.md](META.md).
