---
title: Channels and sending numbers
nav: Channels and sending numbers
description: Which channels you can reply on, the rules for each, and which phone number an SMS or WhatsApp message is sent from.
---
# Channels and sending numbers

## Choosing a channel

The **Send as** buttons above the message box choose the channel:

| Channel | Shown when | Rules |
|---|---|---|
| SMS / MMS | Always | The contact needs a phone number. Add attachments to send MMS. The box shows characters and segments. |
| WhatsApp | Always | The contact needs a phone number. Outside the 24-hour window you must send an approved template (below). |
| Email | Always | The contact needs an email address, and the email needs a subject. CC and BCC are available. |
| Chat | The contact has used your [live chat widget](/conversations/connect-channels/#live-chat-widget) | Up to 2,000 characters and 5 attachments. |
| Facebook, Instagram | The contact has messaged your Page or account | Up to 2,000 characters and 5 attachments. Meta allows replies within 24 hours of the contact's last message (7 days for a human agent reply). |
| Internal Note | Always | Seen by your team only. |

The composer starts on the channel the contact last wrote to you from.

## Which number SMS and WhatsApp use

The **From** list shows only the numbers assigned to this sub-account in [Phone System](/phone-system/connect-twilio-and-numbers/), with the default first. Other numbers in a shared Twilio account never appear, and the server refuses any number not assigned to the sub-account.

When you reply, the number is picked in this order:

1. A number you picked by hand for this contact.
2. The contact's **conversation number** - the number they last texted or called (while it is still assigned). The composer explains: "This contact last texted or called this number, so replies go out from it."
3. The sub-account's **default sending number**.
4. The first assigned number.

Replying from the number the contact knows keeps the conversation in one thread on their phone.

### Set the default sending number

Go to **Conversations > Settings > Sending Number** and choose the **Default Sending Number** ("Used for SMS and WhatsApp unless you pick another number in the composer"). You can also star a number as the default in [Phone System](/phone-system/connect-twilio-and-numbers/#assign-numbers).

## WhatsApp's 24-hour window

A bar above the composer shows the state:

- **Reply window open for X h Y min** - send any message.
- **24-hour window closed: send an approved template** - only a template can be sent until the contact writes again.
- **No message from this contact yet: start with an approved template**.

With the WhatsApp Business Platform connected, use **Send template**. Templates are managed in **Settings > WhatsApp**.

## Email

Email goes out from your sub-account's sending address (**Workspace email**). Set up your own domain in [email sending](/settings/email-sending/) so messages come from your brand. Sending from a connected Gmail or Outlook mailbox is not available yet.

## Sending limits and opt-outs

- Up to 60 messages per minute per sub-account are sent from Conversations.
- Contacts who reply **STOP** (or your custom opt-out words) are not texted again until they reply **START**.
- Contacts marked **Do Not Disturb** for a channel are skipped.
