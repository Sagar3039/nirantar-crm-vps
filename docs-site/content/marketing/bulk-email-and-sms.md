---
title: Bulk email and SMS
nav: Bulk email and SMS
description: Send an email or SMS to many contacts at once - now, at a scheduled time or in drip batches - and follow delivery on the Bulk Actions tab.
---
# Bulk email and SMS

Bulk messages go to contacts you select in **Contacts** (or **Conversations**). For a designed newsletter with statistics, use an [email campaign](/marketing/email-campaigns/) instead.

## Send a bulk email

1. In **Contacts**, select the contacts (use **Select All** to include every page). At most 5,000 recipients per send.
2. Click **Send Email**.
3. Fill in the **From name** and **From address**, **Subject** and **Preview text**.
4. Write the message, or **Pick an email template**. Merge fields such as `{{contact.first_name}}` personalise each email. You can attach files from Media Storage.
5. Choose the **Mode** (below) and send.

## Send a bulk SMS

1. Select contacts and choose **More > Send SMS**.
2. Pick the **sender number**. Only numbers assigned to the sub-account are listed.
3. Write the **SMS Message** or pick a saved one. You can add media (MMS), emoji, merge fields and [trigger links](/marketing/media-storage-and-trigger-links/#trigger-links).
4. Choose the **Mode** and send.

Contacts without a phone number, on Do Not Disturb, or who replied STOP are skipped and listed in the job's problems.

## Mode: now, scheduled or drip

- **Send all at once** - starts immediately.
- **Send at scheduled time** - pick a date and time.
- **Send in drip mode** - send in batches: the **batch quantity** (up to 10,000), how often to **repeat** (minutes, hours or days), which **days of the week**, and a daily **time window**. Drip sending protects your sender reputation and spreads replies over time.

## Follow the send

Every bulk send is a job on **Contacts > Bulk Actions**. You can see each batch and recipient, **Pause**, **Resume**, **Run Next Batch Now**, **Edit Schedule** or **Cancel**. See [bulk actions](/contacts/bulk-actions/).

> [!NOTE]
> Bulk WhatsApp sending is not available in every workspace yet. SMS in India must match an approved DLT template; see [SMS compliance](/phone-system/sms-compliance/#india-dlt-and-msg91).
