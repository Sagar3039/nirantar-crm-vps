---
title: Call recordings and the dialer
nav: Recordings and dialer
description: Make calls from the browser, record calls automatically or by hand, announce recording, set retention and use legal hold.
---
# Call recordings and the dialer

## The dialer

Click the phone icon in the top bar. The dialer has **Keypad**, **Recents**, **Contacts**, **Voicemail** and **Queue** tabs.

- Your browser asks for the microphone the first time. Allow it.
- The caller ID is one of the sub-account's [assigned numbers](/phone-system/connect-twilio-and-numbers/#assign-numbers).
- During a call: hold, transfer (blind or warm), call notes with tags, quick SMS texts and call scripts.
- After a call, choose the outcome: Connected, Voicemail, Follow Up Needed, Appointment Booked, Not Interested, or Wrong / Invalid Number.

> [!TIP]
> Twilio trial accounts can only call numbers you have verified in Twilio. Upgrade the Twilio account to call anyone.

## Recording calls

**Automatic recording** is set by an admin in **Call Recordings > Settings**: Off, Inbound calls, Outbound calls, or All calls.

**Manual recording**: during a call, use **Record this call**, **Pause** / **Resume** and **Stop recording** in the dialer.

### Tell the other person

Turn on **Announce recording to the other person** to play a message such as "This call may be recorded for quality and training purposes." at the start of automatically recorded calls. Manual recordings are not announced, so the app reminds you to tell the other person yourself.

> [!WARNING]
> Recording laws differ by country and state; some require everyone's consent. Make sure your use of recording is lawful where you and your callers are.

## The Call Recordings page

Open **Call Recordings** in the sidebar to see totals (recordings, recorded time, voicemails, average length) and every recording. Filter by calls or voicemails, inbound or outbound, date and agent. **Export CSV** downloads the call log.

Staff need the **Access Call Recordings** permission to listen. It is off by default.

## Retention and legal hold

- **Delete recordings automatically after**: Keep forever (default), 30, 60 or 90 days, 6 months or 1 year. Deletion is permanent and also removes the recording from Twilio.
- **Legal hold**: place a hold on recordings that must be kept. Held recordings are never deleted, automatically or by hand, until the hold is released.
- Admins can delete recordings by hand.
