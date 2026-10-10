# Backend rebuild — deploy guide

The frontend (`src/`) is untouched — same Cloud Function names, same call
shapes, zero changes needed. `functions/` was rebuilt from scratch:

- **Voice** — Twilio Voice (browser dialer via Access Token + TwiML App)
- **SMS** — Twilio Messaging
- **WhatsApp** — Twilio WhatsApp API (shares the same Twilio account/creds,
  just a different sender number and `whatsapp:` prefix)
- **Email** — Twilio SendGrid (replaces Resend)

Also fixed: `Dialer.jsx` was calling an `invoke` Cloud Function for
in-call hold / blind transfer / hang-up that didn't exist anywhere in the
old `functions/index.js` — those buttons silently did nothing. It's now
implemented in `functions/src/twilioVoice.js` and exported.

> **Call recording** was added later — see [RECORDINGS.md](RECORDINGS.md) for the extra deploy steps
> (`firestore:rules`, `firestore:indexes`) and how it works.

## 1. Install and deploy functions

```bash
cd functions
npm install
firebase deploy --only functions
```

## 2. Set the SendGrid fallback key (optional)

Only needed if you want a default sender before any sub-account configures
their own key in Settings → Email:

```bash
firebase functions:secrets:set SENDGRID_API_KEY
```

## 3. Configure Twilio credentials per sub-account

In-app: **Settings → Phone Integration** for each sub-account, enter:
- Account SID, Auth Token
- API Key SID (`SK...`), API Secret, TwiML App SID (`AP...`) — required for
  the browser dialer
- WhatsApp sender number — a Twilio number enabled for WhatsApp
  (Sandbox for testing, or an approved WhatsApp Business sender for
  production)

## 4. Point Twilio at your deployed URLs

After `firebase deploy`, your hosting rewrites (already in `firebase.json`)
map these paths to the functions above:

| Twilio Console setting | URL |
|---|---|
| TwiML App → Voice Request URL | `https://YOUR_DOMAIN/webhooks/voice-outbound` |
| Phone Number → A Call Comes In | `https://YOUR_DOMAIN/webhooks/voice-inbound` |
| Phone Number → A Message Comes In | `https://YOUR_DOMAIN/webhooks/sms-inbound` |
| WhatsApp Sender → Inbound webhook | `https://YOUR_DOMAIN/webhooks/sms-inbound` (same endpoint — it already branches on the `whatsapp:` prefix) |

## 5. Deploy hosting + rules

```bash
npm run build
firebase deploy --only hosting,firestore:rules
```

`firestore.rules` already denies direct client read/write on
`TwilioCredentials` and `EmailSettings` — only the callable functions can
touch them. No change needed there.

## Notes

- **WhatsApp outside the 24h session window** requires an approved
  message template (Twilio Content API) — a free-text `sendSms` call to a
  `whatsapp:` number will fail with error 63016/63018 if the customer
  hasn't messaged you in the last 24 hours and you're not using a
  template. This rebuild sends free-text only; template sends are a
  follow-up if you need proactive WhatsApp outreach.
- Call hold in `twilioVoice.js` uses Twilio's standard "redirect to a hold
  TwiML" pattern since Twilio has no native hold primitive — swap the
  placeholder hold-music URL for your own if you want branded hold music.

## Round 2 — fine-tuning changes

**Backend:**
- `sendSms`/`sendEmail` now create the Activity record server-side (single source of truth) instead of the client writing a duplicate, optimistic copy.
- Real delivery status: `smsStatusCallback` webhook updates each message's Activity from `sent` → `delivered`/`failed`/`undelivered` as Twilio reports it. Point each number's Messaging Status Callback / the WhatsApp sender's status callback isn't required to be set manually — `sendSms` passes it automatically per-send.
- **Every call now logs an Activity**, not just voicemails — outbound and inbound, with final status (`completed`/`no-answer`/`busy`/`failed`/`missed`/`voicemail`) and duration. New `outboundCallStatus` webhook finalizes outbound calls; `voicemailGreeting` now also finalizes inbound calls.
- Inbound-message webhook is deduplicated by `MessageSid` (Twilio retries slow webhooks — this stops double-logged messages). Calls are deduplicated by `CallSid`.
- Basic rate limiting (60/min for SMS and email, 120/min for call-control actions) per sub-account, to fail fast with a clear message instead of quietly hammering Twilio/SendGrid.
- Phone number and email format validation before hitting the provider APIs.
- New `validateSendGridKey` callable — verifies a SendGrid API key actually authenticates, without sending a real email.

**New webhook URLs to add in Twilio Console** (in addition to the ones from round 1):
| Setting | URL |
|---|---|
| (sent automatically by `sendSms`, nothing to configure) | `/webhooks/message-status` |
| TwiML App outbound `<Dial>` action (sent automatically) | `/webhooks/outbound-call-status` |

**Frontend:**
- Conversations: message bubbles now show a real ✓ (sent) / ✓✓ (delivered) / **Failed — tap to retry** state instead of always showing "delivered" the instant send returns.
- Settings → Email: rebranded to SendGrid, added a "Test Connection" button (verifies the key without sending mail), inline from-address validation.
- Settings → Phone Integration: added the missing **WhatsApp Sender Number** field (previously uncomfigurable in the UI despite the backend supporting it), and Voice/WhatsApp configuration status badges.
- Settings → Sub-account phone numbers: fixed a bug where a failed assign/unassign/set-default/country-code call left the button stuck in a permanent loading spinner with no error shown.
