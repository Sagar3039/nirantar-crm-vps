---
title: SMS compliance - A2P 10DLC and India DLT
nav: SMS compliance
description: Register for US A2P 10DLC before texting from US numbers, and send SMS in India through MSG91 with DLT templates.
---
# SMS compliance - A2P 10DLC and India DLT

Carriers block business texts that are not registered. Open **Settings > Compliance** and pick your country.

## United States: A2P 10DLC

Texts from US local (10-digit) numbers must belong to a registered brand and campaign.

1. In **Settings > Compliance**, choose **US (A2P 10DLC)** and fill in your business, use case and sample messages. This keeps your details in one place for your team.
2. Click **Open A2P 10DLC in Twilio** and file the brand and campaign in the Twilio Console with the same details.
3. When Twilio has accepted the filing, click **Mark as Submitted** in Inasuitcase.
4. Add your numbers to the campaign's Messaging Service in Twilio.

> [!WARNING]
> Keep **Defer to sender's webhook** turned on in the Twilio Messaging Service. Otherwise replies go to the Messaging Service's own URL and never reach Conversations.

Registration usually takes days to weeks; until it is approved, carriers may filter or block your texts. Toll-free numbers need a separate toll-free verification in Twilio.

## India: DLT and MSG91

SMS to Indian numbers must use a DLT-registered sender and template. Inasuitcase sends Indian SMS through MSG91.

1. **Settings > SMS Provider** - choose **MSG91**, enter your MSG91 auth key and country code, and follow the steps to add the delivery-report webhook.
2. **Settings > Compliance > India (DLT)** - enter your Entity (PE) ID and sender headers, and add your approved templates (one by one or with **Import CSV**).
3. Use **Check a Message** to test whether a message matches an approved template.

Rules:

- An SMS goes through MSG91 only if it matches an approved template.
- Promotional messages are sent only between 10:00 and 21:00 IST.
- No media (MMS) on MSG91, and replies to MSG91 messages are not received.
- Your MSG91 account pays for the messages.
- WhatsApp and calls still use Twilio.

> [!NOTE]
> MSG91 sending may not be available in every workspace yet. If you don't see the SMS Provider option, contact support.
