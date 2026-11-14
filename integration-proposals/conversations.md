# Conversations (unified inbox): what the lead must wire

Agent: conversations. No npm packages added (web or functions). No route changes.

## 1. Firestore rules (firestore.rules)

`tests/firestore-rules-static.test.js` ("every collection the app uses has a rule") fails until `ScheduledMessage` and
`SnippetFolder` have blocks (it does not see `ConversationState` because the name is held in a constant, add it anyway).

```
    // Team-shared read receipts + personal stars per conversation. Doc id = `${sub_account_id}_${contact_id}`.
    // Anyone who can read the sub-account's conversations may record that they read / starred one (viewers included).
    match /ConversationState/{docId} {
      allow read: if canReadTenantDoc(resource.data);
      allow create: if canReadTenantDoc(request.resource.data)
        && docId == request.resource.data.sub_account_id + '_' + request.resource.data.contact_id;
      allow update: if canReadTenantDoc(resource.data)
        && preservesTenantScope(resource.data, request.resource.data)
        && request.resource.data.contact_id == resource.data.contact_id
        && request.resource.data.diff(resource.data).affectedKeys()
             .hasOnly(['read_by', 'last_read_at', 'last_read_by', 'starred_by', 'updated_at', 'sub_account_id', 'contact_id']);
      allow delete: if canFullyWriteTenantDoc(resource.data);
    }

    // Scheduled messages: written ONLY by the scheduleMessage callable and the sendScheduledMessages job.
    match /ScheduledMessage/{docId} {
      allow read: if canReadTenantDoc(resource.data);
      allow write: if false;
    }

    // Snippet folders (folders can exist before they hold a snippet).
    match /SnippetFolder/{docId} {
      allow read: if canReadTenantDoc(resource.data);
      allow create: if canWriteTenantDoc(request.resource.data, 'conversations', 'create');
      allow update: if canUpdateTenantDoc(resource.data, request.resource.data, 'conversations');
      allow delete: if canWriteTenantDoc(resource.data, 'conversations', 'delete');
    }

    // Reply-To routing tokens for inbound email (reply+<token>@INBOUND_EMAIL_DOMAIN). Functions only.
    match /EmailReplyRoute/{docId} {
      allow read, write: if false;
    }
```

`Activity` rules are unchanged. Outbound SMS / WhatsApp / email Activities are written only by the server now; the
browser still creates `note` (internal comment) and `task` (manual action) Activities, which the existing rule allows.

## 2. Indexes (firestore.indexes.json)

```json
{ "collectionGroup": "ScheduledMessage", "queryScope": "COLLECTION",
  "fields": [ { "fieldPath": "status", "order": "ASCENDING" }, { "fieldPath": "send_at", "order": "ASCENDING" } ] }
```
(used by `sendScheduledMessages`: `status == "scheduled" && send_at <= now orderBy send_at`). Every other new query is
equality-only (no composite index needed).

## 3. Storage rules (storage.rules does not exist yet) + firebase.json

Composer uploads go to `accounts/{accountId}/conversations/{contactId}/{ts}_{name}`; inbound email attachments are
stored by the server under `accounts/{accountId}/conversations/inbound/...`. Recipients (Twilio MMS fetch, email
viewers) use the token download URL, which bypasses rules, so rules only need to cover signed-in team members.

```
rules_version = '2';
service firebase.storage {
  match /b/{bucket}/o {
    function profile() { return firestore.get(/databases/(default)/documents/Users/$(request.auth.uid)).data; }
    function sub(accountId) { return firestore.get(/databases/(default)/documents/SubAccount/$(accountId)).data; }
    function canUseAccount(accountId) {
      let p = profile();
      return request.auth != null && p.get('status', 'active') == 'active' && (
        p.role in ['platform_admin', 'platformAdmin']
        || (p.role in ['agency_owner', 'agency_admin', 'admin', 'owner'] && p.get('agency_id', '') == sub(accountId).get('agency_id', '-'))
        || accountId in p.get('assigned_subaccounts', [])
        || accountId in p.get('subaccount_access', {})
        || sub(accountId).get('owner_uid', '') == request.auth.uid
      );
    }
    match /accounts/{accountId}/conversations/{allPaths=**} {
      allow read: if canUseAccount(accountId);
      allow create: if canUseAccount(accountId) && request.resource.size < 10 * 1024 * 1024;
      allow update, delete: if false;
    }
  }
}
```
firebase.json: add `"storage": { "rules": "storage.rules" }`, and (optional, nicer URL for SendGrid) a hosting rewrite
`{ "source": "/webhooks/email-inbound", "function": "emailInbound" }` before the `**` catch-all.
The old composer path `attachments/{accountId}/...` is no longer used.

## 4. Env vars / secrets (all optional, everything degrades gracefully)

| Name | Where read | When missing |
|---|---|---|
| `INBOUND_EMAIL_DOMAIN` (plain env, `functions/.env`) | `email.js` (adds `Reply-To: reply+<token>@domain` to SendGrid sends), `conversations/inboundEmail.js` | No Reply-To is added; `emailInbound` answers 200 "not configured" and stores nothing. |
| `INBOUND_EMAIL_WEBHOOK_KEY` (plain env) | `emailInbound` requires `?key=<value>`; also salts the routing token | Webhook accepts posts without a key (routing tokens are still unguessable HMACs). |

SendGrid setup: MX record of `INBOUND_EMAIL_DOMAIN` -> `mx.sendgrid.net`; Settings -> Inbound Parse -> URL
`https://<project>.web.app/webhooks/email-inbound?key=<INBOUND_EMAIL_WEBHOOK_KEY>` (or the direct function URL);
leave "POST the raw, full MIME message" OFF (the parser reads the default multipart fields + attachments).

Mailbox read access: `mailbox.js` now also requests `gmail.readonly` (Google: a restricted scope, add it to the OAuth
consent screen; production use needs Google verification) and `Mail.Read` (Microsoft: add the delegated permission in
the Azure app). Existing connections keep sending; `pollMailboxInbound` skips them until the user reconnects
(My Profile -> Email Synchronization). No new secrets: it uses the existing `MAILBOX_SECRETS`.

## 5. Contracts

Callables (all require an active user with access to the sub-account):
- `sendSms({ accountId, to, from?, message, contactId?, attachments? })` -> `{ success, sid, status, channel, activityId }`.
  `to` = `whatsapp:+...` for WhatsApp; the configured WhatsApp sender is always used. `attachments` =
  `[{ path, url, name, content_type, size }]` uploaded under `accounts/{accountId}/conversations/` (sent as MMS /
  WhatsApp media; `message` may be empty then). Throws `failed-precondition` when the contact has DND for the channel
  or `dnd_settings.all`.
- `sendEmail({ subAccountId, to, subject, text|html, contactId?, mailboxProvider?, transport?, attachments? })` ->
  `{ success, id, from, to, provider, activityId }`. The server writes the ONLY Activity (the browser no longer writes
  a second one). Same DND refusal (`email` / `all`).
- `scheduleMessage({ accountId, op: "create", contactId, channel: "sms"|"whatsapp"|"email", body, subject?, send_at (ISO), attachments?, from?, mailboxProvider? })`
  -> `{ id, status: "scheduled", send_at }`; `op: "update", id, send_at?, body?, subject?`; `op: "cancel", id`.
Server helpers other modules may reuse: `twilioMessaging.performSmsSend(accountId, sender, data)`,
`email.performEmailSend(accountId, sender, data)` (`sender = { uid, profile, token }`), both enforce DND and write
the Activity. Activity additions: `attachments[]`, `scheduled_message_id`, `to_number` on outbound SMS,
`contact_email` / `provider_message_id` on email. Inbound email Activity: `type "email", direction "inbound", title
= subject, description = reply text without quoted history, from_email, email_provider "inbound_parse"|"google"|"microsoft"`,
id `email_in_<hash(accountId:Message-ID)>` (deduped across webhook + poll).

Scheduled functions: `sendScheduledMessages` (every 1 min), `pollMailboxInbound` (every 5 min). HTTPS: `emailInbound`.

## 6. For other agents

- **crm (ContactDetail.jsx)**: stars/read state now live in Firestore. Use
  `useConversationStateDoc(accountId, contactId)` + `writeConversationStar(accountId, contactId, state, starred)` from
  `src/lib/useConversationState.js` (pure model in `src/lib/conversationStateModel.js`; `isStarredBy(state, uid)`).
  Until then the inbox mirrors the starred list into the old `nirantar_starred_<accountId>` localStorage key so
  ContactDetail keeps showing the same stars on this browser.
- **growth (automation/engine.js `detectActivityEvents`)**: "customer replied" (`inbound_message_received`) only fires for
  `sms` / `whatsapp`. Add `email`: `if (!before && after.direction === "inbound" && ["sms","whatsapp","email"].includes(after.type))`
  with `payload: { channel: after.type }`, so email replies (inbound parse + mailbox poll) trigger workflows. The
  Conversation AI trigger already handles inbound email Activities.
- STOP / UNSUBSCRIBE / CANCEL / END / QUIT (SMS or WhatsApp) set `dnd_settings.sms` / `.whatsapp` true on the contact
  (fires the existing `contact_dnd` trigger), auto-reply a confirmation via TwiML and log an internal note; START /
  UNSTOP clear it.

## 7. Tests

- New: `functions/test/conversations-helpers.test.js`, `functions/test/conversations-flows.test.js` (picked up by
  `npm --prefix functions test`), `tests/conversation-state.test.js` - please add it to the file list in
  `tests/run-tests.js` (it is not globbed).
- `tests/integration/conversations-read.integration.mjs`: 68/68 pass (data-* hooks unchanged).
