---
title: Call routing, voicemail and missed-call text-back
nav: Call handling
description: Decide who rings for incoming calls, set business hours and a phone menu, take voicemail and send an automatic text after a missed call.
---
# Call routing, voicemail and missed-call text-back

Incoming calls are set up in **Settings > Phone System > Call handling**. Click **Save call handling** when you are done.

## Who rings

- **Ring mode**:
  - **Ring everyone at once**.
  - **One after the other (same order)**.
  - **Round robin (the next person first each call)**.
- **Ring seconds** - how long each attempt rings (5 to 120 seconds).
- **Who rings** - tick team members. None ticked means everyone who can take calls.
- **Also ring** - outside phone numbers to forward to.
- **Whisper** - a short message read to whoever answers, for example "Call from {{contact.name}}."

People need the **Make & Receive Calls** permission to take calls. Each person chooses where their calls ring under **My Staff > Call & Voicemail Settings > Forward Calls to**: **Web App**, **My Phone Number**, or both.

## Business hours

Set your opening hours and time zone. After hours, calls can **Go to voicemail** or **Forward to a number**, with an optional message.

## Phone menu (IVR)

Add a menu such as "Press 1 for sales, 2 for support". Each of up to 9 options can ring chosen people, forward to a number, or go to voicemail. Menus have one level.

## Voicemail

Turn on **Take voicemail** to record a message when nobody answers. The greeting is either spoken from text you type, or a recording you host as an https link to an MP3 file.

Voicemails appear in the contact's conversation and in [Call Recordings](/phone-system/recordings-and-dialer/).

## Missed-call text-back

Turn on **Missed-call text-back** and write the message. After a missed call, the caller gets one text from the number they called, for example "Sorry we missed your call - how can we help?". Contacts on SMS Do Not Disturb are skipped.

> [!NOTE]
> Not available yet: voicemail transcription and voicemail email notices, call queues with hold music, number pools for call tracking, caller name (CNAM), and number porting.
