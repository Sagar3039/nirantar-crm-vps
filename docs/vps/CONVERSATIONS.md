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
| `messaging_opt_events` | (Activity notes) | STOP / START audit trail behind `contacts.dnd_settings`; the latest SMS row per number is its opt-out state (section 5b). |
| contacts | `Contact.conversation_number` | Kept in `contacts.extra.conversation_number` (the importer puts it there as any other Firestore-only field); kept by the webhooks and sends (as in Firebase, the rules do not stop a browser write). |

Outbox events (triggers): `message.created|updated|purged` (entity `message`), `conversation_state.*`,
`scheduled_message.*`; contacts created by webhooks emit `contact.created` through the contacts repo, so the workflow
engine can see "customer replied" / "contact created" exactly like the other modules. The worker adds
`message_last_activity` (contact last activity), the `conversations_delete` job and the scheduled sender.

## 2. API (`/v1`, Firebase ID token)

| Method and path | What | Permission (Firebase) |
| --- | --- | --- |
| `GET /accounts/:a/conversations?filter=all\|unread\|starred\|inbound\|unassigned&filters=<json>&cursor&limit&keys` | inbox list, keyset on (last message, key); contact (incl. status, source, DND, job title, created), last message, unread, stars, state; `filters` = the Filters drawer (section 2b) | access |
| `GET /accounts/:a/conversations/unread-count` | `{ unread }` for this person | access |
| `GET /accounts/:a/conversations/:key/messages` | thread, newest first; contact-page notes are Activity rows of the same table (migration 102) | access |
| `POST /accounts/:a/conversations/:key/read {seenUpTo}`, `/unread`, `/star {starred}` | ConversationState (receipts only move forward; unread also flags the last message) | edit (star: access) |
| `POST /accounts/:a/conversations/:key/notes {body, mentions?}`, `PATCH, DELETE /accounts/:a/notes/:id` | internal notes; `mentions` = @mentioned uids (kept only for people who can use the sub-account; each gets a bell entry `conversation_mention`); edit = author or admin; delete = author or "Delete messages" | edit / delete_messages |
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

## 2b. Inbox UX (branch `conversations-ux`, owner requests 5-8; GHL parity checklist: PARITY_CONVERSATIONS.md)

- **Opens on Unread** (`src/lib/conversationInboxTab.js`): tabs Unread, All, Recent, Starred (GHL order). `?tab=` in a
  link wins; `?contactId=` without a tab opens All (the linked conversation is listed even when read); otherwise the tab
  picked last in this browser session (sessionStorage `inasuitcase_inbox_tab`), else Unread. Links never change the
  remembered tab.
- **Filters drawer** (`ConversationFiltersDrawer.jsx`, rules `src/lib/conversationContactFilters.js`): rows of Filter
  Type / Is, Is not (dates: After, Before) / Value joined by AND or OR; Clear, Cancel, Apply; chips under the search
  box with their own x and "Clear all". Types: Assigned (Me, Unassigned, a member), Mention, Tag, Last Message Channel,
  Last Message Direction, Contact Type (status), Source, DND (any channel), Last Message Date, Contact Created. Session
  only, like GHL. `?filters={"match":"all|any","conditions":[{type,op,value}]}` is checked by
  `model.parseConversationFilters` (400 on anything unknown, at most 12 conditions) and compiled by
  `repo.filterConditionSql`; a conversation without a contact row has empty contact fields (browser rules identical).
  The page asks the server (`useFilteredConversations`, pages of 200, "Load more matching conversations"), adds the
  contacts it returns and their last messages to the inbox, and applies the same rules to what it already holds, so
  live messages are filtered at once. Firestore sub-accounts (no server query) filter what is loaded.
  Indexes: migration `999u_conversation_filters.sql` (conversations by last type / last direction, contacts by source);
  tags use `contacts_tags` (GIN), owners `contacts_assigned`, Mention `activities_thread`. Note: the summary's last
  message may be an internal note (channel "note"), the browser's never is.
- **Read / unread on the contact page** (`src/hooks/useContactConversationRead.js`): the same "Mark as read" / "Mark as
  unread" header control, rules (`conversationReadModel`), shared writes (Activity flags + ConversationState) and device
  storage (`src/lib/conversationReadStore.js`, the keys the inbox reads, `storage` events across tabs) as the inbox.
  Opening the conversation there does not read it unless "mark read when I open them" is on.
- **Headers** (`src/lib/contactHeaderModel.js`): conversation header and contact page header show the full name, then
  "Company · Job title"; no phone or email. Each line truncates on its own; on a phone both lines are one 40px target.
  Inbox rows show the name only (GHL).
- **@mentions** (`src/lib/noteMentions.js`): "@" in an internal comment lists the team; the note stores `mentions`.
- **Team Chat** (`server/src/conversations/teamChat.js`, `src/components/conversations/chat/`): direct messages and
  channels between the sub-account's people. Only members read or post (an admin too must be a member); the live event
  carries the chat id only. Files: upload area `teamchat/<chat id>`, readable by its members.
- **Group messages** (`server/src/conversations/groupSms.js`): 2-9 contacts in one thread over Twilio Conversations
  (group MMS, US / Canada numbers), off until an admin turns it on in Conversations > Settings. Same gates as a 1:1 text
  for every recipient; kept in `group_sms_*` tables, never in the 1:1 threads. Each group registers its own Twilio
  webhook (`POST /webhooks/group-sms`). Text only outbound. Never tried against real Twilio yet.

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

## 5b. SMS opt-out (STOP / START / HELP)

Code: `src/conversations/optOut.js` (state + recording), `model.js` `classifyOptKeyword` (rules), `webhooks.js`
`saveInboundSms` (inbound) and the status callback, `send.js` `deliverSms` / `performSmsSend` (the guard).
Tests: `server/test/sms-opt-out.test.js`.
List hygiene (landline skip, paid carrier lookup with a monthly cap, auto-DND after 3 undeliverable texts in a row,
the "Reply STOP to opt out." line on bulk SMS, the 30-day STOP-rate warning): `src/conversations/smsHygiene.js`,
`docs/vps/EMAIL_DELIVERABILITY.md` section 6, tests `server/test/sms-hygiene.test.js`.

- **Carrier keywords get no reply from the CRM.** Twilio and the carriers act on them by themselves: on STOP the
  sender (the number, or the Messaging Service it belongs to) is blocked for that person at once and Twilio sends the
  confirmation. A reply of ours could only fail with error 21610, which is what the owner saw. That red row was the
  old TwiML `<Message>` "You have been unsubscribed ..." (2026-12-01, fixed in branch `fix-stop-optout`).
  - Opt-out: STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, OPTOUT, REVOKE (Twilio's default list).
  - Opt-in: START, UNSTOP, and YES (YES only for a number that is opted out; otherwise it is an ordinary reply).
  - Help: HELP, INFO. Twilio answers these; the CRM sends nothing and records nothing.
  - Matching ignores case, surrounding spaces and punctuation ("Stop.", " stop ", "STOP!"). "OPT OUT" / "opt-out" count
    as OPTOUT and "STOP ALL" as STOPALL. A sentence ("please stop texting me") is not a keyword.
  - With Advanced Opt-Out on, Twilio's `OptOutType` webhook parameter (STOP / START / HELP) wins whatever the words.
- **The sub-account's own opt-out words** (`SubAccount.compliance.a2p.opt_out_keywords`, A2P settings) are not
  carrier keywords. The carrier does not block them, so the CRM still answers with its confirmation.
- **What a STOP records** (one transaction with the inbound message):
  - `contacts.dnd_settings.sms = true`, plus `extra.sms_opted_out_at` and `extra.sms_opt_source`;
  - a `messaging_opt_events` row with `source` (`carrier_keyword` | `custom_keyword` | `twilio_opt_out_type` |
    `twilio_21610`) and `sender` (the number texted);
  - an internal note "<name> replied STOP — opted out of SMS ...". This is an event, not an outbound message.

  Workflow SMS steps stop as they do for DND. START does the reverse (`sms_opted_in_at`, note "SMS opt-in").
- **No send path can reach an opted-out number.** `deliverSms` refuses before MSG91 or Twilio is called, with 412
  "This contact replied STOP and can't receive SMS from this number until they reply START." (`details.opted_out`).
  `deliverSms` is the one funnel for these paths:
  - the composer and scheduled messages (also checked first in `performSmsSend`);
  - bulk SMS (the recipient is skipped as `opted_out_sms`);
  - workflow steps and missed-call text-back (a step failure, not retried);
  - AI agents, documents and reputation requests.
- **Source of truth** is the latest `messaging_opt_events` row (channel `sms`) for the number's last 10 digits in the
  sub-account, not the DND toggle. Turning DND off by hand does not unblock a number that replied STOP, because Twilio
  still would. Only START / UNSTOP / YES (or Twilio's OptOutType START) clears it.
- **Scope: per sub-account, every sender it has.** Twilio's block is per sender (the number, or the whole Messaging
  Service when the number is in one, as with MG46...). A STOP withdraws consent from that business, and our
  sub-accounts send from one Messaging Service or their assigned numbers. So the CRM blocks all of the sub-account's
  senders, a safe superset. Other sub-accounts (other businesses) are not affected, even on a shared Twilio account.
- **Twilio error 21610** ("Attempt to send to unsubscribed recipient") on any send counts as an opt-out signal. This
  covers the REST answer (the send is refused with the message above) and the status callback `ErrorCode` (the usual,
  asynchronous case). The number is recorded once (`source twilio_21610`) and never retried.
- **WhatsApp opt-out works the same way, on its own channel.** No carrier handles STOP there, so the CRM still
  confirms STOP / START itself (Twilio WhatsApp webhook and Meta Cloud API webhook alike). Each writes a
  `messaging_opt_events` row with channel `whatsapp`, `source keyword` and `sender` (our WhatsApp number). The latest
  such row per number decides (`optOut.js` `whatsappOptOutOf` / `assertWhatsappNotOptedOut`). A STOP blocks every
  WhatsApp send of the sub-account (composer, scheduled, workflow "Send WhatsApp" and "Send WhatsApp template", AI,
  template sends on Meta) with 412 "This contact replied STOP on WhatsApp. WhatsApp messages are blocked until they
  reply START." (`details { opted_out: true, channel: 'whatsapp' }`), even when WhatsApp DND is turned off by hand.
  Bulk WhatsApp skips the number as `opted_out_whatsapp`. START / UNSTOP clears it. An SMS STOP never blocks WhatsApp
  and a WhatsApp STOP never blocks SMS; other sub-accounts are not affected.
- **To check in Twilio** whether Advanced Opt-Out is on: Console → Messaging → Services → (the service, e.g. MG46...)
  → Opt-out management. If "Enable advanced opt-out" is still a button, it is off and Twilio's default English replies
  are used. Either way Twilio sends the confirmation, so the CRM does not.

### Consent history on the contact (plan task 1.9)

- `GET /v1/accounts/:a/contacts/:id/consent-history` (contacts view; `server/src/records/contactConsent.js`), read
  only. `items`: the contact's `messaging_opt_events` rows of both channels, newest first, at most 100 (`channel`,
  `keyword` stop | start, `source`, `sender` = the business number, a body excerpt, `message_sid`, `created_at`). A row
  is the contact's when it names the contact or its number's last 10 digits are the contact's phone or one of its
  additional phones, always inside the guard-checked sub-account (another sub-account's rows for the same number are
  never returned). `current.sms` / `current.whatsapp`: `{ opted_out, since, source, numbers: [...] }`, decided like
  `smsOptOutOf` (the latest row per number; a stop means opted out; `opted_out` when any of the contact's numbers is).
- The contact page's details panel shows it as **Consent history** under Do Not Disturb
  (`src/components/contacts/ContactConsentHistory.jsx`, words in `src/lib/consentHistory.js`): the current line per
  channel ("Opted out of SMS since <date> (Replied STOP)"), then each event with date and time, channel, Opted out /
  Opted in, the source in plain words (Replied STOP / START, an opt-out word of the sub-account, Twilio Advanced
  Opt-Out, "Carrier reported unsubscribed (Twilio 21610)") and the business number. Empty: "No opt-in or opt-out
  events yet."
- The DND toggles never write a history row: a later non-stop row would unblock a number Twilio still blocks.
- Tests: `server/test/contact-consent-history.test.js`, `tests/consent-history.test.js`.

## 5c. SLA, views and filters (GoHighLevel parity)

Migration `999zzy_inbox_sla_parity.sql`, code `server/src/conversations/sla.js` (pure rules, mirrored in
`src/lib/inboxSla.js`) and `server/src/conversations/inbox.js`.

- **SLA clocks.** The activities triggers keep four "waiting since" times on `conversations`, one per way of counting a
  reply: `sla_since_h` (people only), `_hw` (+ workflow / bulk), `_ha` (+ AI agent), `_hwa` (any). The clock starts
  at the customer's first message after the last counted reply and stops at the next counted reply. The sub-account's
  Settings > Set SLA (`inbox_sla_settings`) picks the column and the Due Soon / Overdue targets (common or per channel).
  Waits that began before SLA was switched on are not tracked. Dismiss sets `sla_dismissed_at` (all users or admins).
- **List.** `GET /conversations` returns `sla { status, since, due_soon_at, overdue_at }`, `last_manual_at`,
  `last_outbound_kind`; `?sort=latest|oldest|manual_latest|manual_oldest` (keyset); filter types `sla`, `follower`
  (`contacts.extra.followers`, GIN index), `outbound_type` (manual / workflow / bulk / ai).
- **Saved views** (`inbox_views`, personal, at most 30): name + rail, tab, channel, sort, filters. "Followed by me" is
  built in (Follower is me).
- **Analytics** `GET /conversations/response-stats?from&to` (at most 92 days): waits, first / average response,
  overdue, by user and channel, plus open SLAs now.
- **Thread Activities** `GET /conversations/:key/activities`: the contact's appointments, opportunities, payments,
  invoices and AI agent replies (at most 50 each), shown inline in the thread.
- **Trigger links**: merge tags after the host are filled in for the clicking contact (URL-encoded; never in the
  host); folders (`trigger_link_folders`, `trigger_links.folder_id`).
- Not done: "selected workflows only" for the SLA reply rule (all workflows count, or none).

## 6. Gaps vs the Firebase version (not ported yet)

- Billing hooks: wallet prepay / usage records / refunds of failed messages, call `timeLimit` (whoPays). Platform-paid
  Twilio sub-accounts must wait for phase 9; customer-paid ones lose only the usage totals.
- Closed in branch `gaps-messaging` (docs/vps/MESSAGING_GAPS.md): MSG91 / India DLT + promotional queue, hourly inbound
  recovery (no webhook repair), bulk SMS / WhatsApp with delivery / reply counters, "Message Sent" audit entries, merge
  tags with custom values / custom fields / trigger links, the recordings page (list, signed audio, delete, legal hold,
  retention sweep, stuck reconcile, settings).
- Email (send, inbound, scheduled email: refused on the VPS), live chat, Facebook, Instagram (phases 4 and 7).
- Number management callables (buy / assign numbers, save credentials, webhook repair) stay on Firebase; a change
  there needs a re-import of `TwilioCredentials` (or the admin `PATCH /phone-system`).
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
