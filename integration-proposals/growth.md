# Growth agent - integration proposals

Everything below is what the lead must wire. All new Cloud Functions are exported through
`functions/src/wave/growth.js` (it merges the `cloudFunctions` object of each growth module; the
`module.exports[k]` wave loop in `functions/index.js` already picks them up).

## 1. Cloud Functions added (no index.js edits needed)

| Function | Kind | Module |
|---|---|---|
| automationOnFormSubmission | Firestore onWrite `FormSubmission/{id}` -> `form_submitted` | functions/src/automation/growthTriggers.js |
| automationOnCampaignRecipient | Firestore onWrite `CampaignRecipient/{id}` -> `email_opened` / `email_clicked` / `email_bounced` | same |
| automationOnPayTransaction | Firestore onWrite `PayTransaction/{id}` -> `payment_received` | same |
| automationOnPayInvoice | Firestore onWrite `PayInvoice/{id}` -> `invoice_paid` | same |
| sendReviewRequest, saveReputationSettings | callables | functions/src/growth/reputation.js |
| reviewWidget | public HTTP GET | same |
| sendgridEvents | public HTTP POST (SendGrid Event Webhook) | functions/src/growth/emailEvents.js |
| campaignAbWinnerScheduler | schedule, every 15 min | same |
| memberGrantAccess, memberRevokeAccess, memberPortalInfo, memberClaimFreeOffer, memberPortalSession, memberMarkLessonComplete | callables | functions/src/growth/memberships.js |
| membershipsOnPayment | Firestore onWrite `PayTransaction/{id}` | same |
| aiAgentOnInbound | Firestore onCreate `Activity/{id}` | functions/src/growth/aiAgents.js |
| aiAgentStatus, aiAgentSave, aiAgentDelete, aiAgentRefreshKnowledge, aiAgentTest, aiSuggestionSend, aiSuggestionDismiss | callables | same |

`call_missed`, `call_completed` and "Customer replied" on inbound **email** need no new function: the
existing `automationOnActivityWrite` runs `engine.detectActivityEvents`, which now covers them.

## 2. npm packages

- functions: `"@anthropic-ai/sdk": "1.8.0"` (Conversation AI; loaded lazily - without it `aiAgentStatus`
  returns `sdkInstalled: false`, no replies are generated, nothing crashes). Nothing else.
- web: none.

## 3. Secrets / env vars

| Name | Read by | Missing -> |
|---|---|---|
| `ANTHROPIC_API_KEY` (secret, `firebase functions:secrets:set ANTHROPIC_API_KEY`) | aiAgentOnInbound, aiAgentStatus, aiAgentTest (`defineSecret`) | status `configured:false`; page shows "Add your Anthropic API key"; trigger logs a warning and does nothing; test returns failed-precondition |
| `SENDGRID_WEBHOOK_PUBLIC_KEY` (functions `.env`, base64 DER or PEM; deliberately not `defineSecret` so deploy never breaks) | sendgridEvents | events accepted unsigned with a logged warning. When set: bad/missing signature or timestamp > 10 min off -> 403 |

SendGrid setup: Settings -> Mail Settings -> Event Webhook, POST URL
`https://<region>-<project>.cloudfunctions.net/sendgridEvents`, events Delivered, Bounced, Dropped,
Spam Reports, Unsubscribe, Group Unsubscribe, Opened, Clicked; enable Signed Event Webhook and put the
verification key in `SENDGRID_WEBHOOK_PUBLIC_KEY`.

## 4. Routes (src/App.jsx)

- `/portal/:accountId` -> `const MemberPortal = lazy(() => import("./pages/portal/MemberPortal"))`.
  Public, no sub-account shell. Add `location.pathname.startsWith('/portal/')` to both
  `isStaticPublicRoute` and `isPublicRoute`, and skip `FirstLoginPasswordModal`, `OnboardingGate` and the
  phone-verification redirect on `/portal/` paths.
- **Members must never get a staff profile (required):**
  - `src/lib/AuthContext.jsx` (~lines 202 and 266) calls `ensureUserProfile` on every sign-in. When
    `window.location.pathname.startsWith('/portal/')`, skip `ensureUserProfile` and the profile load; keep
    the plain Firebase user.
  - `functions/src/auth.js` `ensureUserProfile`: if there is no `Users` doc and
    `request.auth.token.member_of` is a non-empty array, return `{ member: true }` without creating one.
- No other new routes. The Mobile App page stays in navigation; it shows "Mobile app not available yet"
  unless `Agency.mobile_app_urls = { ios, android }` holds https links (nothing edits that field yet - an
  agency settings field is needed).

## 5. Firebase Auth

Enable Email/Password with "Email link (passwordless sign-in)" and add the app domain to Authorized
domains (member portal). If off, the portal says "Email sign-in is not enabled for this portal yet".

## 6. Firestore rules

Reuse the existing helpers. Tenant docs carry `sub_account_id` + `agency_id`.

```
// Media Storage (MediaFile already has a rule)
match /MediaFolder/{docId} {
  allow read: if canReadTenantDoc(resource.data);
  allow create: if canWriteTenantDoc(request.resource.data, 'general', 'create');
  allow update: if canUpdateTenantDoc(resource.data, request.resource.data, 'general');
  allow delete: if canWriteTenantDoc(resource.data, 'general', 'delete');
}

// Reputation (the existing Review block stays; new Review docs carry sub_account_id + agency_id)
match /ReviewRequest/{docId} { allow read: if canReadTenantDoc(resource.data); allow write: if false; }
match /ReputationSettings/{accountId} { allow read: if canReadTenantDoc(resource.data); allow write: if false; } // saveReputationSettings

// Marketing
match /SendgridEvent/{id} { allow read, write: if false; } // idempotency log, functions only

// Memberships (Course/CourseModule/Lesson/Offer: same four lines as MediaFolder above)
match /Course/{docId} { ...as MediaFolder... }
match /CourseModule/{docId} { ...as MediaFolder... }
match /Lesson/{docId} { ...as MediaFolder... }
match /Offer/{docId} { ...as MediaFolder... }
match /Member/{docId} { allow read: if canReadTenantDoc(resource.data); allow write: if false; }
match /MemberAccess/{docId} { allow read: if canReadTenantDoc(resource.data); allow write: if false; }
match /LessonProgress/{docId} { allow read: if canReadTenantDoc(resource.data); allow write: if false; }

// Conversation AI (all writes through callables)
match /AIAgent/{id} { allow read: if canReadTenantDoc(resource.data); allow write: if false; }
match /AISuggestion/{id} { allow read: if canReadTenantDoc(resource.data); allow write: if false; }
match /AIUsage/{id} { allow read: if canReadTenantDoc(resource.data); allow write: if false; }
```

Field notes for existing collections (only matters if their rules use field allowlists):
- `Campaign`: the client now also writes `editor`, `content_blocks`, `design`, `preview_text`, `ab_test`
  (`enabled, subject_b, split_percent, winner_after_hours, metric, status`). Functions only: `ab_status`,
  `ab_decide_at`, `ab_test.winner/stats/sender`, `bounce_count`, `spam_count`, `delivered_count`.
- `EmailTemplate`: gains `editor`, `content_blocks`, `design`, `body_format` ("html" | "text").
- Workflow builder reads `Form` and `Campaign` by `sub_account_id` (lookups for the new triggers/actions).

`tests/firestore-rules-static.test.js` currently fails with "no rule for: ... MediaFolder,
ReputationSettings, ReviewRequest ..." (plus other agents' collections) until these blocks are added.

## 7. Storage rules (new `storage.rules`; add `"storage": { "rules": "storage.rules" }` to firebase.json)

```
rules_version = '2';
service firebase.storage {
  match /b/{bucket}/o {
    function profile() { return firestore.get(/databases/(default)/documents/Users/$(request.auth.uid)).data; }
    function active() { return request.auth != null && firestore.exists(/databases/(default)/documents/Users/$(request.auth.uid)) && profile().status == 'active'; }
    function subAgency(accountId) { return firestore.get(/databases/(default)/documents/SubAccount/$(accountId)).data.get('agency_id', null); }
    function canAccess(accountId) {
      return active() && (
        profile().get('role', '') == 'platform_admin'
        || (profile().get('role', '') == 'agency_owner' && subAgency(accountId) != null && subAgency(accountId) == profile().get('agency_id', null))
        || accountId in profile().get('assigned_subaccounts', [])
      );
    }
    function notViewer(accountId) {
      return !(profile().get('subaccount_access', {}).get(accountId, {}).get('role', profile().get('role', '')) == 'viewer');
    }
    match /accounts/{accountId}/media/{folder}/{fileName} {
      allow read: if canAccess(accountId);
      allow create: if canAccess(accountId) && notViewer(accountId)
        && request.resource.size > 0 && request.resource.size < 50 * 1024 * 1024
        && (request.resource.contentType.matches('image/.*') || request.resource.contentType.matches('video/.*')
            || request.resource.contentType.matches('audio/.*')
            || request.resource.contentType in ['application/pdf','text/plain','text/csv','application/zip',
               'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
               'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
               'application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation']);
      allow update: if false;
      allow delete: if canAccess(accountId) && notViewer(accountId);
    }
    // keep whatever currently governs attachments/** (ChatThread uploads) - check the console rules first
  }
}
```
Agency owners: the role check mirrors firestore.rules; add the legacy owner role names there if
`canReadTenantDoc` accepts them. Stored `url`s are token download URLs, so media used in emails/sites
stays public without SDK reads.

## 8. Indexes

Composite (equality only) for memberships:
- Member: (sub_account_id, email), (sub_account_id, uid)
- MemberAccess: (sub_account_id, member_id)
- LessonProgress: (sub_account_id, member_id)
- CourseModule: (sub_account_id, course_id); Lesson: (sub_account_id, course_id)
- Offer: (sub_account_id, status), (sub_account_id, pay_link_id)

Only if Firestore asks: Activity (sub_account_id ASC, type ASC) for the Reporting page's
`type in [...]` query. Everything else is equality-only (served by single-field index merging) or a
single field (`Campaign.ab_status`, `CampaignRecipient.provider_message_id`).

## 9. Tests to register

`tests/run-tests.js` only runs listed files - add `growth-reporting.test.js`, `growth-email-blocks.test.js`,
`growth-automation-builder.test.js`. Functions tests (`functions/test/growth-*.test.js`) run automatically.

## 10. Contracts

- **Sites agent:** `form_submitted` fires on creation of a `FormSubmission` doc with `sub_account_id`,
  `form_id` (or `formId`), `contact_id` (or `contactId`) and `answers`. Trigger config `form_id` (empty = any).
- **CRM agent:** `sendReviewRequest({accountId, contactIds (<=200), channel: "sms"|"email"})` ->
  `{sent, failed, skipped, results:[{contactId, ok, reason?, requestId?}]}` (marketing edit permission,
  DND respected, logs `ReviewRequest` + outbound Activity). `saveReputationSettings({accountId, settings, rotateToken?})`.
- **Conversations agent:**
  - Inbound email Activity (`type:"email", direction:"inbound"`, subject in `title`, body in
    `description`) now fires "Customer replied" (channel email), wakes "Wait for reply" steps and stops
    "Stop on response" workflows that emailed the contact. It also feeds Conversation AI.
  - Pending AI suggestions: query `AISuggestion where sub_account_id == accountId and contact_id == contactId
    and status == "pending"`; render with
    `import AiSuggestionCard from "@/components/marketing/ai/AiSuggestionCard"` (`{ accountId, suggestion, onDone(status), className }`);
    callables `aiSuggestionSend({accountId, suggestionId, text?})`, `aiSuggestionDismiss({accountId, suggestionId})`.
    AI-sent messages are Activity docs with `ai_generated: true`, `ai_agent_id` - label them "AI".
- **Payments agent:** `payment_received` fires when a `PayTransaction` becomes `status:"succeeded"`;
  `invoice_paid` when a `PayInvoice` becomes `status:"paid"`. The sub-account comes from `sub_account_id`
  or `account_id`; the contact from `contact_id`, else `customer_email` matched inside the same
  sub-account (no match = no enrollment). Writing `contact_id` on transactions/invoices makes this exact.
  Memberships grants paid offers when a `source:"link"` transaction succeeds for an Offer's `pay_link_id`.
- **Anyone:** `MediaPicker` (default export of `src/components/marketing/MediaPicker.jsx`):
  `<MediaPicker open onOpenChange accountId accept="image"|"video"|"any" onSelect={(file:{id,url,name,content_type,size}) => …} />`;
  `uploadMediaFile({accountId, file, folder, onProgress})` from `src/components/marketing/media/mediaApi.js`.
- **Public endpoints:** `reviewWidget/<accountId>/<token>.json|.js` (token-gated, read-only, max 50
  approved reviews, 5-min cache); `sendgridEvents` (signature-verified when the key is set, max 1000
  events/request, idempotent per `sg_event_id`).
