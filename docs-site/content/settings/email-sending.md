---
title: Email sending and your domain
nav: Email sending
description: Choose how a sub-account sends email - platform email, your own domain or your own Amazon SES - add the DNS records and send a test.
---
# Email sending and your domain

Open **Settings > Email Services** in the sub-account. Only account admins can change these settings.

The page shows **What recipients see** (the From address, where replies go, and the service that sends) and **How emails are sent**.

## Options

| Option | Setup | Who pays |
|---|---|---|
| **Platform email** (recommended) | Nothing to set up. | Your agency wallet, at the email rate. |
| **Your own domain** | Add DNS records at your domain registrar. Once verified, send from any address at your domain. | Your agency wallet. |
| **Your own AWS account** | Enter Amazon SES access keys and the region. A guide on the page shows how to create the keys. | AWS bills you directly. |

## Send from your own domain

1. Choose **Your own domain** and enter the domain, for example `mail.example.com` or `example.com`.
2. Click **Show the DNS records** and add each one at your registrar exactly as shown.
3. Come back and check again. DNS can take up to a few hours to update.
4. When the domain is verified, set the From address, for example `hello@example.com`.

Verifying your domain improves delivery and lets emails show your brand instead of the platform's address.

## Test it

Click **Send a test email** and check that it arrives, including in the spam folder.

> [!NOTE]
> A new Amazon SES account starts in the SES "sandbox" and can only send to verified addresses. Ask AWS for production access before using your own AWS account for customers.

## Gmail and Outlook

Sending from a connected Gmail or Outlook mailbox, and syncing replies from it, is not available yet. Email in Conversations, campaigns, bulk email and workflows uses the option chosen on this page.
