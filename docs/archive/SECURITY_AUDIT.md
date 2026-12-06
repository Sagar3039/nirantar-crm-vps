> **Archived report.** A point-in-time note from the Firebase era, kept for history. It does not describe the current VPS app.

# Security Audit

## Positive controls verified
- Callable functions generally use `requireActiveUser`, `requireAccountAccess`, role checks, and input validators.
- Firestore rules default deny and explicitly deny secret collections (`TwilioCredentials`, `EmailSettings`, `OAuthConnections`, `OAuthStates`).
- Tenant document rules resolve agency through the referenced `SubAccount`, avoiding trust in a stamped client `agency_id`.
- Twilio webhooks use signature validation paths; SMS inbound/status and voice routes are tenant-aware in inspected code.
- OTP send and verify rate limiting exists.
- Provider credentials remain backend-side in inspected email/Twilio/mailbox paths.

## Confirmed risks

### SEC-001 — Google Calendar bearer token in localStorage — Medium
`src/lib/googleCalendarService.js:6-95` stores OAuth access token in browser localStorage and calls Google APIs directly. XSS or compromised browser extension can exfiltrate token. No server refresh/revocation flow. Move token handling server-side.

### SEC-002 — Legacy campaign dispatch path — Critical, fixed
`src/pages/Campaigns.jsx` called voice-only `invoke` with unsupported action. Fixed to authorized `dispatchCampaign` with account scope.

### SEC-003 — CampaignRecipient batch persistence — Critical, fixed
`functions/src/marketing.js` failed to add writes to batch. Fixed with `batch.set`.

### SEC-004 — Placeholder actions advertise unavailable capabilities — High
Affiliate, add-on, marketplace, snapshot, desktop, and SubAccountConfig placeholder screens expose actions without confirmed backend. Hide or clearly label preview states to avoid false operational assurances.

## Configuration risks requiring environment verification
- Google/Firebase OAuth authorized domains and redirect URIs are deployment configuration, not source-verifiable.
- Twilio, SendGrid, Google OAuth, Microsoft OAuth, and token encryption secrets must be present in deployed Functions.
- Firestore/Storage rules deployment state was not verified against live project.
- No destructive or real-provider security tests run.

## Not found in static scan scope
No verified `eval`, `new Function`, or client private-key material was established. Firebase web config is public client configuration; it is not a private secret.
