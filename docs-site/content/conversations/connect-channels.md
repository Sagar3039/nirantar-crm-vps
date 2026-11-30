---
title: Connect WhatsApp, Facebook, Instagram and live chat
nav: Connect channels
description: Connect WhatsApp Business, Facebook Messenger and Instagram Direct, and add the live chat widget to your website.
---
# Connect WhatsApp, Facebook, Instagram and live chat

SMS and calls work as soon as a number is assigned in [Phone System](/phone-system/connect-twilio-and-numbers/). The channels below need a one-time connection.

## WhatsApp

WhatsApp works through Twilio (on a WhatsApp-enabled Twilio sender) or through Meta's **WhatsApp Business Platform**.

To use the WhatsApp Business Platform:

1. Go to **Settings > WhatsApp**.
2. Click **Connect with Facebook** and follow Meta's sign-up, or enter the details by hand: Phone number ID, WhatsApp Business account ID, a permanent access token and the App Secret.
3. Enter the 6-digit two-step verification PIN if your number has one.

When connected, the page shows the number, display name, quality rating and phone number ID. Meta bills your own WhatsApp Business account for conversations. **Disconnect** returns WhatsApp to Twilio.

Message templates for the [24-hour window](/conversations/channels-and-sending-numbers/#whatsapps-24-hour-window) are managed on the same page.

> [!NOTE]
> If the page says **Not available yet**, your platform administrator has not finished setting up the Meta app. Contact support.

## Facebook Messenger and Instagram Direct

1. Go to **Settings > Integrations**. Only sub-account admins can connect.
2. Click **Connect Facebook & Instagram** and choose the Facebook Pages to connect. Your Instagram professional account must be linked to the Facebook Page.
3. The cards show **Connected**, **Needs attention** or **Not connected**.

If Facebook access expires, the card says so: click **Reconnect or add Pages**.

New messages to your Page or Instagram account appear in [Conversations](/conversations/inbox/) as Facebook or Instagram threads.

## Live chat widget

The chat widget adds a chat bubble to your website. Chats arrive in Conversations as **Chat** threads.

1. Go to **Settings > Chat Widget** and click **Create Chat Widget**.
2. **Status** - turn on **Chat is on**. Turn on **Show on my sites and funnels** to add it to pages built in [Sites](/sites/funnels-and-websites/) without any code.
3. **Appearance** - widget name, window title, colour, position, agent name and photo, and the welcome message.
4. **Visitor details** - what to ask (name, email, phone) and when: **Before the chat** or **After the first message**. Visitors are matched to existing contacts by email or phone; new ones are created with the source "Website chat".
5. **Availability** - business hours, time zone and an away message.
6. **Allowed websites** - the domains where the widget may load.

### Add it to another website

Under **Add it to your website**, click **Copy Code** and paste it just before `</body>` on every page. Use **Open Test Chat** to try it.

> [!TIP]
> Test chats create real contacts. Delete them afterwards, or use your own details.
