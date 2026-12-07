# AWS SES: production access

**Status 2026-12-06: production access is approved** (confirmed by the owner). The account is out of the sandbox and can mail any address. The history below is kept for reference.

Earlier state (2026-11-26, account in `ap-southeast-2`): sandbox, 200 emails per 24 hours, 1 per second, only to verified addresses; the first production access request was denied.

## Staying in good standing

AWS reviews an account whose complaint rate passes 0.1 % or bounce rate passes 5 %, and can pause sending for everyone on the platform. The CRM protects the account in two layers (email dispatcher, `server/src/email/dispatcher.js`):

- **Per campaign / bulk job:** paused when its own hard bounce rate reaches 4 % after 50 sends.
- **Per sub-account (`server/src/email/senderHealth.js`):** all of a sub-account's campaign and bulk email over the last 7 days. More than 0.1 % spam complaints (at least 2), or 4 % or more hard bounces, once it has sent at least 200: its running campaigns and bulk jobs are paused with the reason shown, and nothing more goes out until the numbers drop or the platform exempts it. One-to-one, workflow and notification email are not affected.

Settings in `/etc/nirantar/api.env` (all optional): `EMAIL_HEALTH_WINDOW_DAYS` (7), `EMAIL_HEALTH_MIN_SENT` (200), `EMAIL_HEALTH_MAX_BOUNCE_RATE` (0.04), `EMAIL_HEALTH_MAX_COMPLAINT_RATE` (0.001), `EMAIL_HEALTH_MIN_COMPLAINTS` (2), `EMAIL_HEALTH_EXEMPT_ACCOUNTS` (comma separated sub-account ids, after a review).

Sender domain: the platform sends from its own brand domain, inasuitcase.com (verified in SES with Easy DKIM, `EMAIL_FROM=no-reply@inasuitcase.com`), not frannest.com, which belongs to a customer (audit finding G, docs/audit/NEW_CLIENT_JOURNEY_2026-11-26.md). Also recommended: a custom MAIL FROM domain (`mail.inasuitcase.com`) so SPF aligns for DMARC, and a DMARC record with a `rua=` report address before moving from `p=none` to `p=quarantine`.

## Reapplying (only if access is ever withdrawn)

## What to do

1. Open the AWS console, region Sydney (ap-southeast-2) > Support Center > Your support cases, and open the denied "SES: Production Access" case. Reply on that case (do not open a new one). The reply form takes plain text.
2. Paste the text below. **Replace every [bracket] with your real numbers and addresses. Do not guess.**
3. If the case can't be replied to: SES console > Account dashboard > Request production access, mail type **Transactional**, website = the site people use, and the same text as the use case.

## Text to paste

> Hello, please review our production access request again. Here is the detail that was missing.
>
> **Who we are.** We run Nirantar CRM ([your website address]), a customer relationship platform used by [number] businesses. Company: [registered company name], [city, country].
>
> **What we send.** Mostly transactional email that a person asked for or expects: sign-in codes, password reset links, email address verification, team invitations, appointment confirmations and reminders, invoices and payment receipts, documents to sign, and replies in an ongoing conversation. Businesses on the platform can also send email to their own customers who agreed to receive it.
>
> **Volume.** About [number] emails a day now, at most [number] a day in the next three months. Peak about [number] per second.
>
> **How recipients are collected.** People sign up themselves on our site, fill in a form on a business's own site, book an appointment, or are customers of that business. We do not buy, rent or scrape lists, and our terms forbid it.
>
> **Bounces and complaints.** Every email is sent with a configuration set whose events (delivery, bounce, complaint, reject, open, click) go to an Amazon SNS topic that our application consumes. A permanent bounce or a complaint switches email off for that contact at once, so it is never mailed again. Account-level suppression for bounces and complaints is on. A business whose bounce or complaint rate becomes unsafe is stopped from sending campaigns automatically.
>
> **Unsubscribe.** Every marketing email has an unsubscribe link and the one-click List-Unsubscribe headers (RFC 8058). Unsubscribing is immediate.
>
> **Sending domain.** [frannest.com] is verified in SES with Easy DKIM. Each business verifies its own domain (DKIM plus a DNS ownership record) before it can send from it.
>
> **Example.** Subject "Your sign-in code"; body: a 6-digit code, how long it is valid, and what to do if the person did not ask for it.
>
> Please tell us if anything else is needed.

## Before you send it

- The website in the request must open, show what the business does, and have a privacy policy and terms page.
- The address in the From field should be on your own domain (not Gmail).
- Give real numbers. A small start (for example a few hundred a day) is easier to approve than a large one.

## After AWS approves

Platform Settings > Email (AWS SES) shows "Production". Nothing has to be changed in the CRM.

## How the CRM signs in to AWS

IAM role `nirantar-ses-sender`, created 2026-11-26 with the owner's approval. Trust: only the Google service account the Cloud Functions run as (`accounts.google.com`, audience `nirantar-ses-sender`). Permissions: SES send and read only. No access key is stored for the platform. To let workspaces verify their own domains and to create the second configuration set (`nirantar-crm-private`), these actions have to be added to its policy: `ses:CreateEmailIdentity`, `ses:CreateConfigurationSet`, `ses:CreateConfigurationSetEventDestination`, `ses:UpdateConfigurationSetEventDestination`.
