# Conversations, SMS and voice on the VPS (phase 3)

Status 2026-11-29, branch `conversations`. Code: `server/migrations/101_conversations.sql`, `server/src/conversations/`
(model, repo, send, voice, routes, webhooks, scheduler), `server/test/conversations.test.js`; front end
`src/lib/conversationsApiModel.js` (pure, `tests/conversations-backend.test.js`) and `src/lib/conversationsApi.js`.
The Firebase version (functions `smsWebhooks.js`, `twilioMessaging.js`, `voiceWebhooks.js`, `twilioVoice.js`,
`recordings.js`, `conversations/*`) stays untouched and keeps serving every number that is not cut over.

## 1. Schema (101_conversations.sql)

| Table | Firestore | Notes |
| --- | --- | --- |
| `activities` | `Activity` | Ids kept (`msg_<MessageSid>`, `call_<CallSid>`, auto ids). Columns for what lists and webhooks query (type, direction, status, numbers, provider_sid, sender), the rest in `data`. Generated `party_digits` (other party, last 10 digits) and `conv_key` (contact id, else `n:<digits>`). Keyset indexes for the inbox window, customer messages, threads, numbers, provider sid. Not partitioned: the deterministic ids are the dedupe and need a global unique key; fine to ~50M rows. |
| `conversations` | (none) | One row per conversation kept by triggers (row trigger on insert/update, statement trigger with a transition table on delete): last message, last customer message, last personal reply. The inbox list and unread counts scan this, never the messages. |
| `conversation_states` | `ConversationState` | Same id (`<account>_<contact>`), `read_by {uid: ms}`, `last_read_at`, `manual_unread_at`, `starred_by`. |
| `sms_inbound_seen` | `SmsInboundSeen` | 120-day marker per MessageSid (worker housekeeping). |
| `webhook_receipts` | `CallRecordingMarker` (webhook part) | `I-Twilio-Idempotency-Token` per endpoint, 2 days. |
| `scheduled_messages` | `ScheduledMessage` | Claimed `scheduled -> sending` with `FOR UPDATE SKIP LOCKED`. |
| `twilio_credentials` | `TwilioCredentials` | One row per key (sub-account id, `agency_default:<agency>`, `agency_default`). `auth_token_enc`, `api_secret_enc`: AES-256-GCM (`src/lib/secretBox.js`) with `CREDENTIALS_KEY` from `/etc/nirantar/api.env`; never returned by the API. Unknown fields named like a secret are dropped, not stored in clear. |
| `phone_number_assignments` | `assigned_numbers` / `default_number` / `whatsapp_number` | Phone System: (sub-account, number) with flags and `webhook_target` (firebase / vps, informational). Inbound routing = one index lookup on (Twilio account, number). |
| `call_recordings` | `CallRecording` | Recordings and voicemails; status only moves forward; never moves tenant. |
| `messaging_opt_events` | (Activity notes) | STOP / START audit trail behind `contacts.dnd_settings`. |
| contacts | `Contact.conversation_number` | Kept in `contacts.extra.conversation_number` (the importer puts it there as any other Firestore-only field); kept by the webhooks and sends (as in Firebase, the rules do not stop a browser write). |

Outbox events (triggers): `message.created|updated|purged` (entity `message`), `conversation_state.*`,
`scheduled_message.*`; contacts created by webhooks emit `contact.created` through the contacts repo, so the workflow
engine can see "customer replied" / "contact created" exactly like the other modules. The worker adds
`message_last_activity` (contact last activity), the `conversations_delete` job and the scheduled sender.

## 2. API (`/v1`, Firebase ID token)

| Method and path | What | Permission (Firebase) |
| --- | --- | --- |
| `GET /accounts/:a/conversations?filter=all\|unread\|starred\|inbound\|unassigned&cursor&limit&keys` | inbox list, keyset on (last message, key); contact, last message, unread, stars, state | access |
| `GET /accounts/:a/conversations/unread-count` | `{ unread }` for this person | access |
| `GET /accounts/:a/conversations/:key/messages` | thread, newest first; contact-page notes are Activity rows of the same table (migration 102) | access |
| `POST /accounts/:a/conversations/:key/read {seenUpTo}`, `/unread`, `/star {starred}` | ConversationState (receipts only move forward; unread also flags the last message) | edit (star: access) |
| `POST /accounts/:a/conversations/:key/notes`, `PATCH, DELETE /accounts/:a/notes/:id` | internal notes; edit = author or admin; delete = author or "Delete messages" | edit / delete_messages |
| `GET /accounts/:a/conversation-states?keys=` | the docs useConversationStates reads | access |
| `GET /accounts/:a/messages?contact_id&direction&numbers&unassigned&since&cursor&limit<=1500` | message feed (the inbox window queries) | access |
| `GET /accounts/:a/messages/:id` | one message + Message info (`sent_at`, `delivered_at`, `read_at`, `failed_at`, `error_code`, sender, provider) | access |
| `POST /accounts/:a/messages/patch {writes}` | read flags the inbox keeps on messages (`read`, `read_at`, `read_by`, `manual_unread_at`, ...) only | edit |
| `POST /accounts/:a/messages/sms` | send SMS / MMS / WhatsApp via Twilio REST (sendSms) | `canSendMessages` + locks |
| `GET, POST /accounts/:a/scheduled-messages`, `PATCH .../:id`, `POST .../:id/cancel` | Schedule send (sms / whatsapp) | send permission; author or admin |
| `POST /accounts/:a/jobs/conversations-delete {conversations}` | server job, BulkAction-shaped | General "delete" (explicit) |
| `GET, PATCH /accounts/:a/phone-system` | numbers (no secrets); admins set assigned / default / WhatsApp number (DB only, never Twilio) | access / admin |
| `POST /accounts/:a/voice/token` | Twilio Voice access token, identity = signed-in uid | `make_calls` (+ legacy calling switch) |
| `POST /accounts/:a/voice/invoke {action, callSid, ...}` | endCall, setCallHold, blind/warmTransfer, getCallStatus, recording start/pause/resume/stop/state | as `invoke` |
| `POST /accounts/:a/calls/log` | the dialer's after-call notes (patch the call, or create it) | edit |
| `GET /accounts/:a/recordings/:sid/audio[?dl=1]` | recording / voicemail audio proxied from Twilio | `canAccessRecordings` |

Sender rules (unchanged): only numbers assigned to the sub-account or its default; a picked number that is not one of
them is refused; without a pick, the contact's conversation number while still assigned, else the default; WhatsApp
uses the configured WhatsApp sender. The status callback of every VPS send is `PUBLIC_BASE_URL/webhooks/sms-status`.

## 3. Webhooks (public, signature-checked)

Base `https://srv2214325.hstgr.cloud` (staging: `https://srv2214325.hstgr.cloud/staging`). Caddy sends `/webhooks/*`
to the API without stripping (`deploy/vps/caddy/Caddyfile`). All `POST` with `application/x-www-form-urlencoded`.

| URL | Twilio setting | Firebase function |
| --- | --- | --- |
| `/webhooks/sms-inbound` | number: Messaging "A message comes in" (and the WhatsApp sender's inbound URL) | smsInbound |
| `/webhooks/sms-status` (alias `/webhooks/message-status`) | number: Messaging status callback (VPS sends also set it per message) | smsStatusCallback |
| `/webhooks/voice-inbound` | number: Voice "A call comes in" | voiceInbound |
| `/webhooks/voice-outbound` | TwiML App (browser dialer) Voice Request URL | voiceOutbound |
| `/webhooks/outbound-call-status?accountId=` | set by the API in the dialer's `<Dial action>` | outboundCallStatus |
| `/webhooks/voicemail-greeting?accountId&from&callSid` | set by the API (`<Dial action>` / `<Redirect>`) | voicemailGreeting |
| `/webhooks/voicemail-recorded?accountId&callSid` | set by the API (`<Record action>`) | voicemailRecorded |
| `/webhooks/recording-status?accountId&trigger` | set by the API (recording callbacks) | recordingStatus |
| `/webhooks/recording-notice?accountId` (GET/POST) | set by the API (`<Number url>` whisper) | recordingNotice |

Signature: `X-Twilio-Signature` = HMAC-SHA1 (auth token) over `PUBLIC_BASE_URL + path + query` and the sorted POST
parameters; the Host header is never used. The token is that of a stored sub-account on the Twilio account named in
`AccountSid` (sub-accounts sharing one Twilio account share its token). Routing: inbound by (AccountSid, `To`) in
`phone_number_assignments` (several sub-accounts -> the one with the sender as a contact, then the one that texted
the sender, then the most recently updated), then default / WhatsApp number, cached number list, any sub-account of
the account. Status callbacks by the message's own sub-account (provider_sid), accepted only when that sub-account
uses the reporting Twilio account. `?accountId=` on call callbacks is accepted only when that sub-account uses the
calling Twilio account and the call record is its own. Idempotency: `msg_<sid>` + seen marker + advisory locks
(two simultaneous deliveries save once, one contact), `call_<sid>` insert-or-nothing, recording idempotency tokens,
statuses that only move forward.

## 4. Importer (read-only Firestore export -> rows; `server/src/conversations/repo.js`)

Per sub-account, inside one transaction with `crm.suppress_outbox = on` (no workflow events for history):
`upsertTwilioCredDoc(db, box, docId, doc)` for its `TwilioCredentials` (and its agency default if used),
`upsertActivityDoc(db, id, doc)` for `Activity` (ordered by id, ranges), `upsertConversationStateDoc`,
`upsertScheduledMessageDoc`, `upsertCallRecordingDoc`, and `markInboundSeen(db, sid, accountId)` for
`SmsInboundSeen`. `box = createSecretBox(process.env.CREDENTIALS_KEY)` of the target environment (staging has its
own key). The conversations summary fills itself from the activity triggers (they run even with the outbox
suppressed). Verify: counts per type / direction, 200 random messages field by field, unread counts vs the app.

## 5. Cutover of one sub-account's numbers (owner-run; this project never changes a Twilio number)

Preconditions: the sub-account's contacts are already on PostgreSQL (`VITE_CONTACTS_PG_ACCOUNTS`), its Twilio
account's auth token is in `twilio_credentials`, `PUBLIC_BASE_URL` and `CREDENTIALS_KEY` are set, and it is not
platform-paid Twilio (billing is not metered on the VPS yet, see gaps). Start with "Testing" (`nRfdfjqM3WvMGV0DmONY`).

1. Dry run on staging: import the sub-account, open Conversations with the flag, send / receive with a test number
   pointed at `https://srv2214325.hstgr.cloud/staging/webhooks/...`.
2. Announce a 15-minute window; owner sets the write freeze (TenantLock marker) and cancels the sub-account's pending
   Firebase scheduled messages (they would otherwise be sent by Firebase AND imported here).
3. Final delta import (documents updated since the first import, plus `SmsInboundSeen`); compare counts.
4. Release the web app with the sub-account in `VITE_CONVERSATIONS_PG_ACCOUNTS` (and `VITE_CONVERSATIONS_BACKEND=postgres`).
5. In the Twilio console, for **each number in that sub-account's `assigned_numbers` / default / WhatsApp number only**:
   Messaging "A message comes in" -> `https://srv2214325.hstgr.cloud/webhooks/sms-inbound` (POST); status callback ->
   `.../webhooks/sms-status`; Voice "A call comes in" -> `.../webhooks/voice-inbound` (POST). Then
   `UPDATE phone_number_assignments SET webhook_target = 'vps' WHERE sub_account_id = '<id>'`.
   Browser dialer: its TwiML App's Voice URL -> `.../webhooks/voice-outbound`. A TwiML App belongs to the Twilio
   account, so when other sub-accounts share it, create a NEW TwiML App for the cut-over sub-account and store its
   `AP...` sid in its credentials first, instead of repointing the shared one.
   Numbers of other sub-accounts (even on the same Twilio account) keep their Firebase URLs; Firebase keeps serving them.
6. Lift the freeze; send a test text and call both ways; watch `docker compose logs api | grep webhooks` and Twilio's
   debugger (signature failures answer 403 and are logged).

Rollback: point the numbers (and the TwiML App) back to the addresses `functions/src/lib/twilioWebhooks.js
numberWebhooks()` sets, take the id out of `VITE_CONVERSATIONS_PG_ACCOUNTS`, release. Messages received on the VPS
meanwhile stay in PostgreSQL; exporting them back is a deliberate owner step.

## 6. Gaps vs the Firebase version (not ported yet)

- Billing hooks: wallet prepay / usage records / refunds of failed messages, call `timeLimit` (whoPays). Platform-paid
  Twilio sub-accounts must wait for phase 9; customer-paid ones lose only the usage totals.
- SMS provider routing: MSG91 / India DLT templates and the promotional queue; WhatsApp on the Meta Cloud API
  (Twilio WhatsApp works).
- Hourly inbound recovery (`sms/inboundHealth.js`: compares Twilio's log with what was saved). A save failure answers
  500 so it shows in Twilio's debugger, but is not re-fetched.
- Bulk SMS reply / delivery counts (`CampaignRecipient`, `BulkAction.stats`); bulk messaging itself is on Firebase.
- Audit log entry "Message sent" (the outbox has `message.created`; no audit handler for messages yet).
- Merge tags: contact / user / location basics only (no custom values, custom fields, trigger links).
- Email (send, inbound, scheduled email: refused on the VPS), live chat, Facebook, Instagram (phases 4 and 7).
- Recordings page: list, delete, legal hold, retention sweep, stuck-recording reconcile, recording settings save.
- Number management (credentials, assign, buy, release, webhook setup + hourly repair, call handling) is on the VPS
  since branch `phone-system`: docs/vps/PHONE_SYSTEM.md. Agency default credentials are still edited on Firebase.
- Workflow SMS / WhatsApp on the VPS go through this module (`src/conversations/workflowSms.js`, registered with
  `registerWorkflowService("sms")`): same sender rules, the message in `activities` (automated), idempotent per step key
  (`message_send_keys`). Inbound texts and calls reach the engine as outbox `message.*` rows (Customer replied, Call
  missed / completed, wait for reply, stop on response).
- Staging (`AUTOMATED_SENDS=off` in staging-api.env): workflow texts / emails, scheduled messages and form notification
  emails are never sent from there (it holds real data and real credentials); a person's own send still works.
- Other inbox views still on Firestore: snippets, trigger links, manual actions (tasks), analytics counts, AI suggestions.
- The send rate limit (60 / minute / sub-account) is per API process; the server unread count is an approximation of
  `conversationReadModel` (the browser still decides from loaded messages); read state of contact-less threads is
  keyed `n:<digits>` on the VPS.

## 7. Tests

`cd server && npm test`: 118 tests on embedded PostgreSQL 17 (45 in `test/conversations.test.js`: signatures
valid / invalid / replayed / other host, dedupe incl. concurrent deliveries and deleted messages, STOP / START,
shared Twilio accounts for inbound and status callbacks, sender rules, permissions, list / unread / read / star,
threads, feed, Message info, notes, scheduled sender, delete job, Phone System, voice token and call control, every
voice webhook, recordings, importer round trips, 20,000-message inbox paging). Front end: `npm test` 1996 tests
(8 in `tests/conversations-backend.test.js`: flag, query mapping, snapshot shape through the inbox store, callable
routes, and a check that every Conversations / Dialer data path goes through the router).
