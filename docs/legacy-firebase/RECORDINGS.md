> **Legacy (Firebase era).** Written for Cloud Functions and Firestore. Calls and recordings now run on the VPS; see [docs/vps/PHONE_SYSTEM.md](../vps/PHONE_SYSTEM.md).

# Call recording

Record calls from the dialer, auto-record by policy, and manage everything on a
**Call Recordings** page. Voicemails are stored in the same place.

## What users get

| Where | What |
|---|---|
| Dialer, during a call | **Record call** button → live *Recording* bar with **Pause / Resume / Stop** and a timer. If the account auto-records, the bar shows up by itself so the agent can see (and pause) it. |
| Dialer, after a call | "This call was recorded — View recording" |
| Dialer → Recents | Red mic icon on recorded calls |
| Dialer → Voicemail tab | Real voicemail list with inline player and "Call back" |
| Sidebar → **Call Recordings** | Search, filters (calls/voicemails, inbound/outbound, date), player (seek, ±10s, speed, download MP3), stats, bulk delete |
| Call Recordings → **Settings** (admins) | Auto-record: Off / Inbound / Outbound / All · spoken "this call may be recorded" announcement + wording · auto-delete after 30 d … 1 y (or keep forever) |

Audio is recorded by Twilio in **stereo** (agent and customer on separate
channels). Automatic recordings start when the call is answered; manual ones
start when the agent presses Record.

## Who can do what

| | Admins (platform admin, agency owner/admin, sub-account admin) | Staff | Viewer |
|---|---|---|---|
| Record during a call | yes | yes, if *Make Outbound Calls* is on | no |
| See page / listen / download | yes | only with **Access Call Recordings** (Team → permissions; off by default) | no |
| Delete / change settings | yes | no | no |

Enforced in three places: Firestore rules, the Cloud Functions, and the UI.

## Deploy

```bash
cd functions && npm install
firebase deploy --only functions,firestore:rules,firestore:indexes
```

New Cloud Functions: `recordingStatus`, `recordingNotice`, `recordingAudio`,
`deleteCallRecording`, `purgeExpiredRecordings` (daily at 03:30 UTC). The
scheduled one needs Cloud Scheduler, which requires the Blaze plan; the deploy
will tell you if an API still needs enabling.

No Twilio console changes are needed: recording rides on the existing
`voiceOutbound` / `voiceInbound` webhooks, and the new status callbacks are
passed per call.

The index in `firestore.indexes.json` takes a few minutes to build. Until it is
ready the page still works (it falls back to sorting in the browser).

## Data model

Collection `CallRecording`, one document per Twilio Recording SID. Written only
by Cloud Functions; clients can only read (see `firestore.rules`).

`recording_sid, call_sid, sub_account_id, kind (call|voicemail), trigger (manual|auto|voicemail),
status, direction, from_number, to_number, contact_id, contact_name, duration_seconds,
channels, created_date, started_by_uid/email`. The call's `Activity` also gets
`has_recording: true`.

## Compliance — please read

* Laws on recording calls differ a lot by country and state, and many require
  **all** parties to be told. **Automatic** recording plays the
  announcement to the person you are talking to (on by default; wording editable).
* A recording an agent starts **by hand** is *not* announced automatically — the
  agent must say it. The app reminds them when they press Record.
* Retention is off by default ("keep forever"). Setting a period permanently
  deletes the audio from Twilio too.
* This is engineering, not legal advice — check the rules where you and your
  callers are.

## Tests

```bash
cd functions && npm test
```
