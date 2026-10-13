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
| Campaign recipient analytics | `getCampaignStats` | `CampaignRecipient` | Backend implemented; frontend stats caller missing |
| Email/SMS templates | Marketing template views | Firestore `EmailTemplate`/`SmsTemplate` | Implemented |
| Snippets | SnippetsView | Firestore `Snippet` | Create/read/update/delete implemented |
| Google Calendar | Google Calendar service | No backend | Partial; browser token/localStorage design |
| Affiliate/add-ons/marketplace/snapshots | Static agency pages | No corresponding backend path | Missing/incomplete |

## Dispatch path
`CampaignsManagementView` → `httpsCallable(dispatchCampaign)` → `requireActiveUser` → `requireAccountAccess` → campaign ownership check → recipient query → SendGrid/mailbox or Twilio → Activity → batched CampaignRecipient → campaign stats update.

## Known backend gaps
- `getCampaignStats` lacks a production frontend caller.
- `repairTenantData` is admin migration utility without UI entry point.
- Provider integration and scheduled dispatch require deployment/secrets verification.
- No verified webhook pipeline for email opens/clicks; recipient rows initially contain false engagement flags.
