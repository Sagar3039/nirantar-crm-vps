---
title: Troubleshooting
nav: Troubleshooting
description: Fixes for common problems - signing in, invitations, locked accounts, messages not sending, imports, large contact lists and phone numbers - and how to contact support.
---
# Troubleshooting

## Signing in

- **"Invalid email or password"** - check for typing mistakes and use **Forgot password?**. See [sign in](/getting-started/sign-up-and-sign-in/#forgot-your-password).
- **"Access temporarily disabled due to many failed login attempts"** - wait a while, then reset your password.
- **Code doesn't arrive** - you can ask for a new one after 30 seconds (up to 4 in 10 minutes). Five wrong codes lock code sign-in for 15 minutes.
- **"Your account is active, but an administrator has not assigned you to any sub-accounts yet"** - ask your agency admin to give you access to a sub-account.
- **"The platform is under maintenance"** - try again a little later; check [system status](https://status.inasuitcase.com).

## Invitations

- **"Your email is not verified yet"** - open the verification link in the email we sent, then open the invitation again.
- **Invitation Expired, Revoked or Maximum Uses Reached** - ask the person who invited you for a new link.
- **You already have a login** - sign in with it (or use **Forgot password**) and open the invitation link again.

## Account locked or paused

| Message | What to do |
|---|---|
| Your free trial has ended | The agency owner chooses a plan in **Agency Settings > Billing**. |
| Account locked: payment failed | Pay the outstanding invoice in **Billing**. Access returns once it is paid. |
| Your account is paused / This account is paused | The agency (or your agency's plan) paused it. Ask the agency owner to resume it. |
| This account is being deleted | The sub-account was deleted. It can be restored for a short time by the agency. |
| This sub-account is moving to new servers | Wait a few minutes; the page opens again by itself. |

## Messages not sending

- **"Your wallet is empty"** banner - add funds to the [wallet](/settings/agency-settings-and-billing/#wallet). SMS, calls and email through the platform are paused until then.
- **SMS fails or never arrives in the US** - register for [A2P 10DLC](/phone-system/sms-compliance/#united-states-a2p-10dlc).
- **SMS to India fails** - the text must match an approved [DLT template](/phone-system/sms-compliance/#india-dlt-and-msg91).
- **WhatsApp free text refused** - the 24-hour window is closed; send an approved template. See [WhatsApp's window](/conversations/channels-and-sending-numbers/#whatsapps-24-hour-window).
- **The number I want isn't in the From list** - only numbers assigned to the sub-account in [Phone System](/phone-system/connect-twilio-and-numbers/#assign-numbers) are listed.
- **Email not sending** - check [email sending](/settings/email-sending/): the domain must be verified, and a new Amazon SES account must have production access.
- **Contact skipped** - they have no phone or email for that channel, replied STOP, or are on Do Not Disturb.

## Calls and texts not reaching the CRM

Open **Settings > Phone System** and look at the number's badge. **Webhooks not set** - click **Fix webhooks**. **Texts go elsewhere** - set the Twilio Messaging Service to "Defer to sender's webhook". See [number health](/phone-system/connect-twilio-and-numbers/#number-health).

For browser calls, allow the microphone in your browser. Twilio trial accounts can only call verified numbers.

## Imports

- **File refused** - the file must be CSV and at most 30 MB. Re-save it from Excel or Google Sheets as CSV ("CSV file appears to be empty" usually means it was saved in another format).
- **Custom field missing from the mapping** - create the field first, then click **Refresh fields**.
- **Rows skipped** - open **Contacts > Bulk Actions** and **Download Problems (CSV)** to see why.

See [importing contacts](/contacts/importing-contacts/).

## Large contact lists

In sub-accounts with tens of thousands of contacts, the first search after a while can take up to half a minute while the list is prepared; later searches are fast. "Some matches may be missing" means part of a search failed - search again.

Bulk messages go to at most 5,000 contacts at a time. Use a [drip send](/marketing/bulk-email-and-sms/#mode-now-scheduled-or-drip) or a campaign for more.

## Permission messages

"You don't have permission to ... Ask an admin to change your role." - your role doesn't include that action. Open the locked page to send an access request, or ask an admin. See [roles](/getting-started/team-and-roles/#roles).

## Contact support

In the app, open the **?** in the top bar and choose **Customer Support**:

1. On **Send a Message**, pick a topic (Question, Something isn't working, Billing, Account access, Other), write a subject and your message, and attach up to 3 screenshots.
2. The page you came from, the app version and your browser are sent along, so you don't need to describe them.
3. Follow replies on **My Requests**. You are also notified in the app and by email when the team answers.
