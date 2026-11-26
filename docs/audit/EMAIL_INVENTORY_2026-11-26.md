# Email inventory, 26 November 2026

Every place in the product that promises, offers or should send a notification or transactional email. Marketing sends (campaigns, bulk email, workflow email steps, one-to-one email from Conversations) and sign-in emails (password, login code, invites) are listed at the end; other parts of this job own them.

How to read the table:

- **Sender.** `workspace` = `sendEmailInternal({ subAccountId })`: the workspace's own email account, else its agency's, else the platform's AWS SES (decided in `lib/emailSender.js`, nowhere else). `platform` = `platformSender: true`.
- **No settings.** Does it go out for a workspace that has set up nothing? "Yes" means it needs only the platform's AWS SES, which the owner connects once in Platform Settings > Email.
- **Switch.** The person's own switch that really stops it, or "none" (the person asked for it, or it must always arrive).
- Every email below has an HTML and a plain-text part from one layout (`functions/src/lib/emailLayout.js`), escaped content, the workspace's (or agency's) name and logo, no click tracking, and a `category`. A failed email never breaks the action that caused it and is logged through the firebase-functions logger without the address.

## 1. Bookings (`functions/src/calendarBooking.js`, `calendar/bookingCore.js`, `calendar/reminders.js`)

| Email | Trigger | Recipient | Sender | Category | No settings | Switch | State found | Now | Test |
|---|---|---|---|---|---|---|---|---|---|
| Confirmation, with calendar invite and manage link | Booked on the page or by the team | The person who booked | workspace | booking | Yes | none (Do Not Disturb on all channels stops a team-made one) | One email to the booker and all guests, every address visible, everyone got the manage link and the booker's answers; an unsubscribe stopped it | Booker only | calendars-booking: "public: book", "an unsubscribe does not stop them" |
| Invitation | Same | Each guest, one email each | workspace | booking | Yes | none | See above | Own email, no answers, no contact details, no manage link, no reason; links in the booker's name are removed; at most 100 guest bookings a day per account from the public page | calendars-booking: "guests: ..." (2) |
| Moved / cancelled | Manage link | Booker and each guest | workspace | booking | Yes | none | Guests shared the booker's email | Own email each | calendars-booking: "guests" , "sweep C7" |
| Reminders | Every 5 minutes, per calendar offsets | Booker and each guest | workspace | booking | Yes | Calendar > "Email reminders" | Guests never reminded; unsubscribe stopped it | Both fixed. Claimed once per offset | calendars-booking: "reminders", "a booking's emails" |
| New / moved / cancelled booking | Same events | The assigned host(s) | workspace | booking | Yes | Calendar > "Notify the assigned user" + the person's "Appointments with me" | Sent to the address stored on the calendar, also after the person left the workspace | Only people who still have access, their current address; contact details and a link to the calendar added | calendars-booking: "hosts need their switch on and still be on the team" |

Moving or cancelling a booking inside the CRM does not email the contact (the app never promised it, and dragging an event would mail customers). The workflow trigger "Appointment status" covers it.

## 2. Notification emails for the team (`functions/src/lib/notify.js` -> `lib/notifyEmail.js`)

One hook: every bell entry is written by `writeNotification`, which also queues the email when the person's switches say so. The minute job (`automationResumeWaiting`) sends what is queued. One event = one document, so a redelivered trigger adds nothing. The first email of a kind goes out within a minute; whatever follows within 10 minutes is collected into one ("499 contacts for you in Client One", first 15 named, "and 484 more"). Access and switches are checked again when the email goes out. Three more tries on failure, then given up with an ERROR log line. Tests: `notify-email.test.js` (8), `staff-notify.test.js`, `tests/notification-emails.test.js` (the settings screen has exactly the server's switches).

| Event | Where it is raised | Recipient | Sender | Category | Switch (default) | State found | Now |
|---|---|---|---|---|---|---|---|
| New contact assigned | automation/staffNotify.js | Assignee | workspace | notification | Contacts assigned to me (on) | Sent inline, plain text, one per event | Queued, layout, contact's phone / email in it |
| Existing contact handed over (by a person or a workflow) | staffNotify.js | New assignee | workspace | notification | Contacts assigned to me (on) | Nothing at all | Bell + email; bulk actions and imports stay quiet |
| Opportunity created for / re-assigned to them | staffNotify.js | Owner | workspace | notification | Opportunities assigned to me (on) | One email per deal (a bulk re-assign sent hundreds) | Batched |
| Appointment booked / cancelled (not by the booking page) | staffNotify.js | Host | workspace | notification | Appointments with me (on) | Cancelled: bell only | Emailed; never twice with section 1 |
| Task assigned | staffNotify.js | Assignee | workspace | notification | Tasks assigned to me (on) | Bell only | Emailed |
| Customer replied (SMS, WhatsApp, email, chat, Facebook, Instagram), missed call | staffNotify.js | Contact's assignee | workspace | notification | New messages and missed calls (off) | Bell only | Emailed when switched on, at most once an hour per contact |
| Followers of a contact | staffNotify.js | Contact.followers with access | workspace | notification | As above, per kind | The contact page said "Followers are notified", nothing did it | Bell + email |
| Form / survey submitted | lib/notifyEvents.js | Admins + assignee | workspace | notification | Form submissions (off: forms have their own list, section 6) | Bell only | Emailed when switched on |
| Payment received / failed from a customer | notifyEvents.js | Admins | workspace | notification | Payments and estimates (on) | Bell only | Emailed |
| Estimate accepted / declined | billing/payments.js estimateRespond | Admins + assignee | workspace | notification | Payments and estimates (on) | Nobody was told | Bell + email |
| Document declined | documents/sign.js | Creator and sender | workspace | notification | Everything else (on) | Bell only, written past the person's switches | Through the shared writer, emailed |
| Social post did not go out | social/publisher.js | Author | workspace | notification | Everything else (on) | Nobody was told | Bell + email |
| Mailbox / calendar has to be connected again | mailbox.js, calendarSync.js -> lib/connectionLost.js | That person | mailbox: platform; calendar: workspace | notification | Everything else (on) | Only a status on the settings page | Bell + email, at most once a day |
| Facebook Page lost (leads, Messenger, Instagram) | leadAds/process.js, conversations/meta/store.js | Admins + who connected it | workspace | notification | Everything else (on) | Leads just stopped arriving | Bell + email |
| Access request sent / answered | access/requestAccess.js | Approvers / requester | workspace | notification | Everything else (on) | Bell only | Emailed |
| New sub-account (SaaS sign-up, API, snapshot) | notifyEvents.js | Agency owners, not the creator | platform | notification | Everything else (on) | Bell only | Emailed |
| Support answer / status change | support/service.js | Requester | platform | notification | Everything else (on) | Bell only | One email per answer, with the whole text |
| Suggestion changed / answered | agency/ideas.js | Followers | platform | notification | Suggestions I follow (off) | Bell only | Emailed when switched on |
| Unassigned items for admins | staffNotify.js | Admins | - | - | Unassigned items | Bell only, as the switch says | Unchanged |

Lead ads need no email of their own: a lead creates a contact, which raises "New contact assigned" or the unassigned bell entry.

## 3. Documents & Contracts (`functions/src/documents/*`)

| Email | Trigger | Recipient | Sender | Category | No settings | Switch | State found | Now | Test |
|---|---|---|---|---|---|---|---|---|---|
| Request to sign / shared with you | Send; the next signer's turn | That recipient | workspace | document | Yes | none (Do Not Disturb on all channels) | Click tracking could rewrite the signing link; no logo; "Please sign by" in UTC; an unsubscribe blocked a contract | Link as given, logo, workspace time zone, unsubscribe does not block | documents: "emails: the business's name ...", "an unsubscribe does not stop a document" |
| Reminder | By hand, or the daily job | Waiting signers | workspace | document | Yes | Document > Reminders | Same | Same | documents: "remind" |
| Signed copy | Everyone signed | Every recipient | workspace | document | Yes | none | Same | Always goes: it is their copy | documents: completed |
| Completed (to the team) | Everyone signed | Whoever sent it | workspace | document | Yes | Everything else (on) | Went to people who had left, ignored every switch | Only while on the team, once, no second email from section 2 | documents: "emails to the team" |
| Cancelled | Void with "notify" | Recipients | workspace | document | Yes | Asked for each time | No text part of the reason | Fixed | documents: void |

Viewing a document is recorded on its timeline only; nothing promises a message.

## 4. Payments of a workspace (`functions/src/billing/payments.js`, `billing/receipts.js`)

| Email | Trigger | Recipient | Sender | Category | No settings | Switch | State found | Now | Test |
|---|---|---|---|---|---|---|---|---|---|
| Invoice / estimate | Send, resend, recurring, workflow step, text-to-pay | Customer | workspace | invoice / estimate | Yes | Chosen per send (Do Not Disturb on all channels) | Sent under the platform's default name; raw provider error shown; a partly paid invoice asked for the full total | Business name, plain reason, balance due | payment-emails, payments-module |
| Payment reminder | Daily job | Customer | workspace | invoice | Yes | Payments > Reminders | Same | Same; claimed once per offset | payments-module |
| Receipt | Online payment succeeded (invoice, link, renewal) | Payer | workspace | receipt | Yes | Payments > "Email a receipt" (new, on) | Did not exist | Once per payment, never for payments typed in | payment-emails: 3 |

## 5. Platform billing (`functions/src/billing/notices.js`, `noticeEmails.js`)

Receipt, payment failed, approval needed, trial ending (7 / 3 / 1 days), plan changed (new), subscription ended, suspended, deletion reminders, low wallet, auto-recharge off, reconciliation findings. Category `billing`. Recipients: agency owners (+ billing contact), or a sub-account's admins under the agency's name and logo. Sender: platform; for a sub-account's notice the agency's own account when `resolveSender` says it works, and the platform under the agency's name when that account refuses it. Claimed in BillingNotice, so once per event. Switch: only low balance ("Low wallet balance"); the rest always arrive. Found: an agency on its own AWS SES was not recognised (only an API key counted); a refused agency send lost the notice; plan changes said nothing. Tests: `billing-notices.test.js` (22), `gst-billing.test.js`.

## 6. Sites, forms, chat

| Email | Trigger | Recipient | Sender | Category | Switch | State found | Now | Test |
|---|---|---|---|---|---|---|---|---|
| New submission (sites/api.js) | Form or survey submitted | The form's notify list | workspace | form | The list itself | One email showing everyone the others' addresses | One each; reply goes to the visitor; link to the contact | sites-api (2) |
| Reply to a visitor who left (conversations/liveChat.js) | Agent replies in chat | The visitor | workspace | chat | none (Do Not Disturb on all channels) | Platform default name; an unsubscribe hid the answer | Business name; answer goes out | live-chat |
| Offline message | Visitor writes while away | Assignee / admins | - | - | section 2, "New messages" | - | Same as any reply | staff-notify |

The chat has no transcript email and offers none.

## 7. Account, security, support

| Email | Where | Recipient | Sender | Category | Switch | State found | Now | Test |
|---|---|---|---|---|---|---|---|---|
| Support request received | support/service.js | Support address; copy to the requester (new) | platform | support | none | Team only, only when an address was set | Both | support |
| Workspace / agency scheduled for deletion | dataRights/deletion.js | Agency owners + whoever asked (new) | platform | security | none | Text only (names went into HTML unescaped), dates in raw UTC | Layout, readable dates, link | data-rights-deletion |
| Login deleted | dataRights/deletion.js | The person | platform | security | none | Nothing | New | data-rights-deletion |
| Data export ready | accountExport.js | Whoever asked | platform | account_export | none | Nothing | New, once, without a download link | data-rights-export |

## 8. Checked, no email promised or offered

Announcements (in-app banners), affiliate sign-ups, scheduled reports (Reporting has no schedule), mentions in notes (no mentions), task due (workflow trigger "Task due reminder"), conversation assignment as a separate thing (assigning a conversation assigns its contact, section 2), unread digest (covered by "New messages and missed calls"), reviews (only typed in by the team), voicemail (the missed call is announced), import / bulk action finished (shown live and in Bulk Actions), domain / DNS status (shown on the page), maintenance (banner), snapshots, recordings, media.

## 9. Owned elsewhere in this job

Password reset, set-password, login codes, invites, owner login, "you now have access", role changes (`auth.js`, `otp.js`, `lib/credentialMail.js`); membership welcome and sign-in (`growth/memberships.js`); review requests (`growth/reputation.js`); campaigns (`marketing.js`), bulk email (`bulkMessaging.js`), workflow emails and internal notifications (`automation/runner.js`, `automation/actions/tasks.js`), one-to-one email (`email.js`, `conversations/scheduled.js`).

## Rules the code now follows

- Do Not Disturb: an email unsubscribe never stops these emails. "Do Not Disturb on all channels" stops the ones the team sends (invoice, estimate, document, team-made booking, chat reply), never the ones the person caused (own booking, receipt, signed copy). `lib/transactionalEmail.js`.
- Text messages keep every Do Not Disturb rule.
- Right people only: workspace access is checked when a staff email goes out (`canSeeWorkspace`), guests and form recipients never share an email.
