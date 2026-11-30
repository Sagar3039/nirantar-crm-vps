---
title: Connect Twilio and manage numbers
nav: Twilio and numbers
description: Connect a Twilio account to a sub-account, buy, assign and release phone numbers, and read the number health badges.
---
# Connect Twilio and manage numbers

Calls, SMS, MMS and WhatsApp run on Twilio. Each sub-account uses either your agency's Twilio account or its own. Twilio bills the account owner directly for numbers, calls and messages.

Open **Settings > Phone System** in the sub-account.

## Connect Twilio

1. In the **Connect Twilio** section, enter the **Account SID** (starts with `AC`) and **Auth Token** from your Twilio Console.
2. Save. The token is checked with Twilio, stored encrypted and never shown again.
3. Browser calling is set up for you: the API key and TwiML App the dialer needs are created automatically.

The agency owner can also click **Create a Twilio subaccount** to make a separate Twilio subaccount under the agency's Twilio. A separate account keeps each client's numbers, usage and A2P registration apart, which we recommend.

The status cards at the top show **Twilio Account**, **Browser Calling**, **WhatsApp** and the **Default Country Code** ("Used when a contact's number has no country code").

## Buy a number

Buying is available when the sub-account has its own Twilio account.

1. Click **Buy number**.
2. Choose the **Country** (US, CA, GB, AU, IN, AE, SG, DE, FR), the type (**Local**, **Toll-free** or **Mobile**), and optionally an area code, digits the number should contain, and the capabilities you need (SMS, Voice, MMS).
3. Pick a number. The monthly price is shown before you buy.

> [!NOTE]
> Some countries require an approved address or regulatory bundle before you can buy a number. Create it in the Twilio Console first, then enter its SID (`AD...` or `BU...`) when buying.

## Assign numbers

- **Available Numbers** lists the numbers in the Twilio account. Click **Refresh Numbers** after buying a number in Twilio directly, then **Assign** it to this sub-account.
- **Assigned Numbers** lists the sub-account's numbers. Star one to make it the default for outgoing SMS and calls.

When a number is assigned, its webhooks are set automatically so calls and texts reach Conversations. Only assigned numbers appear in the [From list](/conversations/channels-and-sending-numbers/#which-number-sms-and-whatsapp-use).

To give a person their own line, open **Settings > My Staff**, choose the person and set **Call & Voicemail Settings > Inbound Number** ("Calls to this number ring only this person").

## Number health

Each assigned number shows a badge:

| Badge | Meaning |
|---|---|
| Receiving | Calls and texts reach the CRM. |
| Webhooks not set | Twilio does not send this number's traffic here. Click **Fix webhooks**. |
| Texts go elsewhere / Messaging Service | The number belongs to a Twilio Messaging Service that sends texts to another URL. Set the service to "Defer to sender's webhook". |
| Not in Twilio | The number was released or moved in Twilio. |

Numbers are checked every hour and safe settings are repaired automatically. Texts that arrived while a number was misconfigured are recovered when possible.

## Release a number

Click **Release** and type the number to confirm. The number goes back to Twilio and stops working. This cannot be undone.
