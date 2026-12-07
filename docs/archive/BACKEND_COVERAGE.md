> **Archived report.** A point-in-time note from the Firebase era, kept for history. It does not describe the current VPS app.

# Backend Coverage

| Feature | Frontend caller | Backend | Status |
|---|---|---|---|
| OTP send/verify | `src/lib/otpService.js` | `sendOtp`, `verifyOtp` | Implemented; rate limited |
| Google phone linking | `otpService.js` | `linkPhoneNumber` | Implemented |
| User/staff management | Team/settings components | `auth.js` callables | Implemented; remove caller verified |
| Agency management | PlatformAgencies | `agencies.js` | Implemented |
| Email send | `emailService.js`, bulk email | `sendEmail` | Implemented; provider config required |
| Mailbox OAuth | `mailboxService.js` | `mailbox.js` | Implemented; provider config required |
| SMS/WhatsApp | `smsService.js`, bulk SMS | `sendSms` | Implemented |
| Voice/call control | Dialer/recording service | `twilioVoice.invoke` | Implemented for call actions |
| Voice/SMS webhooks | Twilio callbacks | `voiceWebhooks.js`, `smsWebhooks.js` | Implemented; signature/provider config required |
| Call recordings | recording service | `recordings.js` | Implemented |
| Workflow engine | AccountAutomation | Firestore triggers + runner | Implemented; provider actions depend on credentials |
| Marketing campaign dispatch | CampaignsManagementView + legacy Campaigns | `dispatchCampaign` | Implemented; legacy caller fixed |
| Campaign recipient analytics | `CampaignStatsDialog` ("Results" button on each sent campaign) | `getCampaignStats` / `CampaignRecipient` | Implemented |
| Email opens / clicks | Open pixel + rewritten links in campaign emails | `tracking.js` (`trackOpen`, `trackClick`), `instrumentEmail` in `marketing.js` | Implemented for campaign emails (see `functions/test/marketing-tracking.test.js`); opens are estimates |
| Usage metering | Inbound SMS/WhatsApp, premium workflow actions, calls, email | `billing/hooks.js` (`recordInboundSms`, `chargePremiumAction`, ...) | Implemented |
| Email/SMS templates | Marketing template views | Firestore `EmailTemplate`/`SmsTemplate` | Implemented |
| Snippets | SnippetsView | Firestore `Snippet` | Create/read/update/delete implemented |
| Calendar sync (Google / Outlook / others) | `CalendarIntegrations`, `calendarSyncApi.js` | `calendarSync.js`, `calendar/providers.js` | Implemented (see `functions/test/calendar-sync.test.js`); provider OAuth credentials required |
| Snapshots | `AccountSnapshots` | `snapshots.js` (`deploySnapshot`) | Implemented |
| Affiliate / add-ons / marketplace | Static agency pages | No corresponding backend path | Missing/incomplete (needs product decisions) |

## Dispatch path
`CampaignsManagementView` → `httpsCallable(dispatchCampaign)` → `requireActiveUser` → `requireAccountAccess` → campaign ownership check → recipient query → SendGrid/mailbox or Twilio → Activity → batched CampaignRecipient → campaign stats update.

## Known backend gaps
- `repairTenantData` is admin migration utility without UI entry point.
- Provider integration and scheduled dispatch require deployment/secrets verification.
- Open/click tracking has not been verified against a live mailbox in production; opens are estimates (image blocking / auto-loading mail apps).
- Plan prices in `billing/core.js` are still the launch placeholders; the landing page reads `src/lib/landingPlanPrices.js`, which `tests/landing-pricing.test.js` keeps equal to them.
