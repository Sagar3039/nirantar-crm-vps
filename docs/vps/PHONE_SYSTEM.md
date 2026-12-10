# Phone System: Firebase vs VPS, and GoHighLevel parity (2026-11-29, branch `phone-system`)

Owner's question: "did you check how the phone integration actually works, how we add it to a sub account and
everything? we want to make sure everything is working and just like gohighlevel". This file answers it: how the
Firebase version adds phone to a sub-account end to end, what the VPS does for each step (after this branch), a
GoHighLevel (LC Phone) parity matrix, what was built, and what still needs the owner.

Code: `server/src/phone/` (twilioRest, webhookConfig, provisioning, routes, routingModel, callRouting,
voiceWebhooks, health, repoint), `server/migrations/992_phone_system.sql`, changes in
`server/src/conversations/webhooks.js` (voice-inbound / voicemail-greeting delegate to call routing),
`deploy/vps/cutover.sh` (`repoint`, `rollback-twilio`). Front end: `src/lib/twilioCredentialsService.js` (routed),
`src/lib/conversationsApiModel.js` `phoneCallableRoute`, `src/lib/phoneSystemModel.js`,
`src/components/settings/PhoneSystemVps.jsx`, `src/components/settings/SubAccountPhoneSystem.jsx`.
Tests: `server/test/phone.test.js` (34), `tests/phone-system.test.js` (7), `tests/integration/phone-system.integration.mjs` (22 checks).

## 1. How the Firebase version adds phone to a sub-account (read-only audit)

The Firebase version is **bring-your-own Twilio only**. It never searches, buys or releases numbers, never creates
Twilio subaccounts, never calls Messaging Service, A2P, CNAM or porting APIs. The only number calls it makes are
`IncomingPhoneNumbers.list` and `IncomingPhoneNumbers(sid).update`.

| Step | Firebase (functions/src) | Notes |
| --- | --- | --- |
| Connect Twilio | `saveTwilioCredentials` (twilioCredentials.js) from Agency Settings > Phone Integration (`AgencyPhoneIntegration.jsx`): agency default (`agency_default:<agency>`) or a sub-account's own doc. Verifies with `GET /Accounts/{sid}`; auto-creates an API key ("Nirantar CRM - Browser Dialer") + a TwiML App (Voice URL = `voiceOutbound`) + a Verify service. Secrets stay server-side. | Lookup order for a sub-account: own doc, then `agency_default:<agency>`, then legacy `agency_default`. **No Twilio subaccounts.** |
| Validate | `validateTwilioCredentials` lists numbers, saves nothing. | |
| Buy number | **none**. Numbers must already exist in the Twilio account. | `BILLING.md`: number rental not built. |
| Assign | `assignTwilioNumber`: checks the number is in that Twilio account, removes it from other sub-accounts of the same agency on that account, appends to `assigned_numbers`, then **sets the number's webhooks** (`numberWebhooks()`). | Needs the sub-account's OWN credentials doc. |
| Default number | `setDefaultTwilioNumber` (assigns + configures if new). | Senders: default + assigned only. |
| Unassign | `unassignTwilioNumber`: database only, Twilio untouched. | No release. |
| Webhooks | `lib/twilioWebhooks.js numberWebhooks()`: `SmsUrl` / `StatusCallback` / `VoiceUrl` = `https://us-central1-nirantarcrm.cloudfunctions.net/{smsInbound,smsStatusCallback,voiceInbound}` (POST); TwiML App Voice URL = `.../voiceOutbound`. | |
| Repair | `numberRepair` / `repairNumberWebhooks` on every `getTwilioNumbers` and in the hourly `smsInboundHealth`: fixes only fields that are empty, Twilio demo or one of its own addresses; any other system's SMS URL -> "elsewhere", untouched. `repairVoiceApp` likewise. `syncTwilioNumberWebhooks` (old page, every load) overwrites ALL numbers of the account. | **Messaging Services not handled** (a number in a service that does not defer to the number silently loses its texts). |
| Health | `sms/inboundHealth.js` hourly: keys refused notice, "texts go elsewhere" notice, and **recovery of missed texts from Twilio's message log**; `recoverMissedTexts` callable for a date range. | |
| TwiML App | One per credentials doc; sub-accounts on the agency default share it. | |
| A2P 10DLC | `ComplianceSettings.jsx` stores business + campaign data in `SubAccount.compliance` (status draft / submitted). Nothing is sent to Twilio; link to the console. Custom opt-out keywords are honoured. | |
| Caller ID | Picked number must be the sub-account's own, else the default. No CNAM, no verified caller IDs. | |
| Inbound calls | Everyone who may take calls rings at once (browser + `call_settings.forward_calls_to: my_phone`), 20 s, then voicemail. A user's `call_settings.inbound_number` makes that number ring only them. | The page's `incoming_call_timeout`, `voicemail_message`, `auto_missed_call_text_back`, `missed_call_text_back_message` are **saved but never read** by any function. |
| Voicemail | Fixed "Sorry we missed you..." + `<Record maxLength=120>`; saved as a CallRecording, shown on the call in Conversations. | No custom greeting, no transcription, no email. |
| Missed-call text-back | Only as a workflow template (trigger `call_missed`). | |
| Recording | Modes off / inbound / outbound / all, announcement, retention, legal hold, recordings page. | |
| Release | none | |

## 2. What the VPS does for each step (this branch)

All Twilio changes go through one **write gate** (`server/src/phone/provisioning.js writeBlock`):

1. `TWILIO_WRITES=on` in `/etc/nirantar/api.env` (default off; **always off with `NODE_ENV=staging`**: staging holds real credentials and must never point a number at itself),
2. `PUBLIC_BASE_URL` is https and not `/staging`,
3. the sub-account is in `backend_config.pg_accounts` (served from PostgreSQL),
4. the number is not also owned by a sub-account that still runs on Firebase (shared Twilio accounts).

With the gate closed the database side still works and the answer says why Twilio was not changed (the page shows
it). Every Twilio change is logged in `twilio_change_log` (who, before -> after).

| Step | VPS API (`/v1/accounts/:a/phone/...`) | Behaviour |
| --- | --- | --- |
| Status | `GET status` | masked SID, voice / WhatsApp ready, numbers, default, country, `twilio_changes {allowed, reason}`, `account_error` (keys refused), per-number health. No secrets. |
| Connect own Twilio | `POST credentials` (admin) | verified with `GET /Accounts/{sid}` (same messages as Firebase), token sealed (AES-256-GCM), then (gate open) API key + **the sub-account's own TwiML App** "Nirantar CRM - <id>" -> `/webhooks/voice-outbound`. An App shared with another sub-account is never repointed. Changing to another Twilio account while numbers are assigned is refused. |
| Validate | `POST validate` (admin) | lists numbers, saves nothing. |
| Twilio subaccount | `POST twilio-subaccount` (agency owner / platform admin) | creates a Twilio subaccount under the agency's default Twilio (`POST /Accounts.json`), stores it as the sub-account's own credentials (`parent_account_sid`), sets up the dialer. LC-Phone style isolation per sub-account. |
| Disconnect | `DELETE credentials` (admin) | database only (as Firebase). |
| Agency default credentials | stay on Firebase (Agency Settings > Phone Integration); the VPS reads the imported row. | agency-wide, shared with Firebase sub-accounts. |
| Numbers | `GET numbers` | live list, cache, and for each owned number a state: `ok`, `repaired`, `firebase`, `elsewhere`, `messaging_service`, `missing`; repairs only safe fields (empty / demo / our other address) when the gate is open. |
| Search | `GET available?country&type=local\|toll_free\|mobile&area_code&contains&sms&voice&mms&in_region` (admin) | Twilio `AvailablePhoneNumbers` + monthly price from Twilio Pricing. |
| Buy | `POST numbers/buy {phoneNumber, confirm: true, address_sid?, bundle_sid?}` (admin, gate open) | bought WITH the VPS webhooks, assigned (default if first). **whoPays**: customer's own Twilio -> Twilio bills them; a platform-managed Twilio is refused (wallet number rental not built). Account locks (paused / agency inactive) refuse it. Countries needing an address / bundle get the exact Twilio error and where to create it. |
| Assign | `POST numbers/assign` (admin) | ownership check, exclusivity (same agency, VPS sub-accounts only; a Firebase owner -> 409), then **automatic webhooks** (all three addresses). Messaging Service that does not defer -> assigned + warning, service untouched. |
| Default / unassign / country | `POST numbers/default`, `numbers/unassign`, `country` (admin) | as Firebase. |
| Release | `POST numbers/release {phoneNumber, confirm: <number typed again>}` (admin, gate open) | own numbers only, not shared with another sub-account; `DELETE IncomingPhoneNumbers/{sid}`. |
| Fix webhooks | `POST webhooks/repair` (admin, gate open) | the sub-account's OWN numbers only (never the whole account, unlike `syncTwilioNumberWebhooks`), not other systems'. |
| Hourly health | worker `startPhoneHealth` (`phone/health.js`) | VPS sub-accounts only, per Twilio account once; safe repairs; Firebase addresses reported, never moved; keys refused -> `twilio_account_health`; own TwiML App checked. **Firebase sub-accounts' Twilio accounts are not even read.** |
| Badge | page | "Receiving" (Webhooks OK) / "On the old system" / "Texts go elsewhere" / "Messaging Service" / "Not in Twilio" / "Webhooks not set", hover = the server's explanation. |
| Cutover | `cutover.sh production repoint <id> --allow-production [--dry-run]`, `rollback-twilio` | runs `server/src/phone/repoint.js` inside the api container (its sealed credentials). Repoint: own numbers' Firebase / empty / demo addresses -> VPS, own TwiML App -> voice-outbound (shared App -> a new own App), numbers another sub-account owns skipped, other systems left alone, Messaging Service warnings printed. Rollback: back to exactly `numberWebhooks()` / `voiceOutbound`, only fields that are ours. Idempotent; dry run changes nothing. Production only. |
| Call handling | `GET / PATCH call-settings` (admin to save) | section 4. |

"Testing" today: its number +13613049093 already points at the VPS by hand, in Messaging Service "Franchise
Scopes 1" whose Integration is "Defer to sender's webhook" -> state `ok`. Its TwiML App AP1385... already points at
`/webhooks/voice-outbound`. A `repoint --dry-run` for Testing should print `already` for both.

## 3. GoHighLevel (LC Phone) parity matrix

have / partial / missing, for the Firebase version and the VPS after this branch.

| GHL feature | Firebase | VPS | Notes |
| --- | --- | --- | --- |
| Number purchase (search by country / area code / capabilities, price) | missing | **have** | local, toll-free, mobile; regulated countries need an Address / Bundle SID made in Twilio (owner). |
| Number pools (rotating numbers for DNI) | missing | missing | |
| Connect Twilio: own credentials | have | **have** | sealed, verified. |
| Connect Twilio: agency default | have | partial | used on the VPS; edited on Firebase (agency-wide). |
| Twilio subaccount per sub-account (LC Phone model) | missing | **have** | created under the agency's Twilio. |
| Assign / default number | have | **have** | |
| Release number | missing | **have** | typed confirmation. |
| Automatic webhook setup on assign / buy | have | **have** | VPS also explains Messaging Services. |
| Webhook health check + repair (hourly) | have | **have** | VPS: VPS sub-accounts only. |
| Missed inbound text recovery from Twilio log | have | missing | messaging work (gaps-messaging). |
| Browser dialer (TwiML App, API key) | have | **have** | VPS: one App per sub-account. |
| Call forwarding to a user's mobile | have | **have** | `call_settings.forward_calls_to`. |
| Call forwarding numbers (sub-account level) | missing | **have** | "Also ring these numbers". |
| Inbound routing: ring all | have | **have** | |
| Inbound routing: round robin / sequential | missing | **have** | per-call rotation stored in `call_routing_state`. |
| Business hours + after-hours action | missing | **have** | time zone aware; voicemail or forward. |
| IVR (press 1 / 2) | missing | partial | one level: ring people / forward / voicemail; no nested menus, no workflow branch. |
| Whisper message | missing | **have** | to the person who answers (`{{contact.name}}`). |
| Voicemail | partial | **have** | VPS: spoken or recorded (https mp3) greeting, on/off. No upload UI, no transcription. |
| Voicemail to inbox | have | have | the call in Conversations with the audio. No email notice. |
| Voicemail drop (outbound) | missing | missing | |
| Call recording (modes, notice, retention, legal hold) | have | partial | recording + notice + audio on the VPS; recordings page / retention sweep are the messaging work. |
| Missed-call text-back | partial (workflow template only) | **have** | built-in, once per call, from the dialled number, DND respected, merge tags; also still possible by workflow (`call_missed`). |
| Call tracking numbers / DNI on sites | missing | missing | needs number pools + a site script. |
| Call transfer (blind / warm) | have | have | |
| Caller ID (own numbers) | have | have | |
| CNAM (caller name) | missing | missing | Twilio Trust Hub (owner). |
| Number porting | missing | missing | Twilio porting request (owner / Twilio support). |
| A2P 10DLC brand + campaign registration (Trust Center) | partial (data form only) | partial | data form stays as is; registration is done in Twilio by the owner (below). |
| STOP / START compliance | have | have | custom opt-out words honoured (and confirmed); carrier keywords get no CRM reply, sends to an opted-out number are refused, 21610 = opt-out (CONVERSATIONS.md 5b). |
| HELP auto-reply | missing | missing | `compliance.a2p.help_keywords` is stored, never answered. |
| Usage metering / wallet for calls and texts | partial | partial | metered, charge 0 on own Twilio; platform-paid gated. |
| Number rental from the wallet | missing | missing | VPS refuses buying on a platform-managed Twilio until it exists. |
| Call queues / hold music | missing | missing | |

## 4. Call handling on the VPS (built here)

Settings live in `sub_accounts.settings` (the Firebase page's keys `incoming_call_timeout`, `voicemail_message`,
`auto_missed_call_text_back`, `missed_call_text_back_message`, imported from Firestore, now used) plus
`voicemail_enabled`, `voicemail_greeting_url` and `call_routing` (`server/src/phone/routingModel.js`):

- **Ring mode**: `simultaneous` (default, as Firebase), `sequential`, `round_robin`. Who: chosen people (empty =
  everyone who may take calls: assigned / agency owner, Make calls, not suspended) - each rings in the browser and,
  when they chose it, on their mobile - plus "also ring these numbers". A user's own line (`inbound_number`) still
  rings only them. Sequential / round robin ring each person `ring_seconds_each` (the plan is kept on the call,
  `/webhooks/voice-route-next` continues it), then voicemail.
- **Business hours** in a time zone; after hours: voicemail or forward to a number, optional message.
- **Phone menu**: `<Gather>` one key; options ring people / forward / voicemail; a wrong key asks once more; no key
  rings everyone. The pressed option is kept on the call.
- **Whisper**: `<Number url>` / `<Client url>` -> `/webhooks/call-whisper` (signed requests only) says e.g. "Call from
  Asha Rao." to whoever answers.
- **Voicemail**: spoken greeting or a recorded mp3, or off ("no one is available", hang up).
- **Missed-call text-back**: only when switched on explicitly (the Firebase page showed it "on" by default but nothing
  sent; on the VPS an untouched default stays off). Once per call (`message_send_keys` key
  `missed_call_text:<CallSid>`), from the number called, skipped for SMS DND and for browser callers, never in staging
  (`AUTOMATED_SENDS=off`). The text is a normal outbound message in Conversations.

## 5. Owner actions

1. **Switch on Twilio changes in production** when ready: `TWILIO_WRITES=on` in `/etc/nirantar/api.env`, restart api
   + worker. Until then the VPS never changes Twilio (assign works in the database only; buy / release / repair say
   why they can't).
2. **Release** this branch (migration 992; new public webhooks `/webhooks/voice-route-next`, `/webhooks/voice-ivr`,
   `/webhooks/call-whisper` go through Caddy's existing `/webhooks/*` rule).
3. For Testing: `deploy/vps/cutover.sh production repoint nRfdfjqM3WvMGV0DmONY --allow-production --dry-run` should
   show nothing to change (done by hand already).
4. **A2P 10DLC** (US texting): register the brand and campaign in the Twilio console (Messaging > Regulatory
   Compliance / Trust Hub) for each Twilio account that texts US numbers, and add the numbers to the campaign's
   Messaging Service. Keep "Defer to sender's webhook" on that service (or remove numbers from it) or texts will not
   reach the CRM. The CRM shows "Messaging Service" on numbers where this is wrong.
5. CNAM and number porting: Twilio Trust Hub / porting request (no API work in the CRM yet).
6. Regulated countries (e.g. GB, AU, IN): create the Address / Regulatory Bundle in Twilio first, paste its SID in
   the Buy dialog.

## 6. Left to do

- Missed-text recovery from Twilio's log (hourly + "Recover missed texts") on the VPS - messaging work (gaps-messaging);
  the button is hidden for VPS sub-accounts meanwhile.
- Recordings page / retention / legal hold on the VPS - messaging work.
- Multi-level IVR and IVR -> workflow branch; call queues / hold music; voicemail transcription and email notice;
  voicemail greeting upload (today an https link).
- Number pools, call tracking / DNI script on sites, voicemail drop.
- HELP keyword auto-reply; A2P brand / campaign registration through the Twilio API (Trust Hub) with a status page.
- Number rental billing from the wallet (needed before platform-managed Twilio numbers can be sold).
- Agency default Twilio credentials editing on the VPS (stays on Firebase while any sub-account of that agency is
  there).
- WhatsApp sender inbound URL is not part of repoint (Twilio WhatsApp senders are configured per sender in the
  console).

## Call reports and call tracking

- Reporting > Calls / Appointments / Agents: `server/src/admin/callReports.js` (figures), `src/components/reports/` (screens). People limited to their own data see only themselves on the Agents tab.
- Who picked up an incoming call: `<Client>` / `<Number>` send "answered" to `/webhooks/call-answered` (Twilio signature), kept as `data.answered_by` on the call. Calls from before this release have no name.
- Phone System > Call tracking (`server/src/phone/callTracking.js`): name, source and campaign per number; number pools for websites (the snippet shows each visitor one pool number, free again after 30 minutes, matched to calls for 24 hours). Nothing is bought here.
