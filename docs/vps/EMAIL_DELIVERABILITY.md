# Email and SMS deliverability (email & messaging agent, 2026-12-06)

What the CRM does to keep platform email and texts arriving, the DNS the domains need, and the owner steps that are
still open. Sending code: `server/src/email/{service,transport,dispatcher,events}.js`. SES events: see
`deploy/vps/README.md` "SES events". Support desk email-to-case: `docs/vps/SUPPORT_DESK.md`.

## 1. Sending domains

| Domain | Used for | DNS host |
| --- | --- | --- |
| `frannest.com` | Platform From `no-reply@frannest.com` (`WORKFLOW_EMAIL_FROM` on the VPS), SES identity in ap-southeast-2 | Hostinger (`ns1/ns2.dns-parking.com`) |
| `inasuitcase.com` | Brand domain. Sends no mail today. Proposed inbound domain `reply.inasuitcase.com` (section 4) | Hostinger (`solar/lunar.dns-parking.com`) |
| Workspace domains | Sub-accounts that verify their own domain (Settings > Email Services, `email_domains`) | the customer's |

### What the DNS says today (checked 2026-12-06 over DNS-over-HTTPS, and the headers of a real SES email)

| Check | frannest.com | inasuitcase.com |
| --- | --- | --- |
| SPF (root TXT) | `v=spf1 include:_spf.mail.hostinger.com ~all` (Hostinger mailboxes only) | none |
| DKIM | SES Easy DKIM: `w5zpnhmfnyxmwouynlmusq42h4s4bjkc._domainkey` CNAME `…dkim.amazonses.com`. Gmail: `dkim=pass header.i=@frannest.com` | none (no SES identity) |
| SPF for SES mail | passes for `amazonses.com` only: SES uses its own MAIL FROM, so SPF is **not aligned** with frannest.com | - |
| DMARC | `v=DMARC1; p=none;` (no reports). Gmail: `dmarc=pass` (through aligned DKIM) | `v=DMARC1; p=none;` |
| MX | Hostinger mail (mx1/mx2.hostinger.com) | none |

DMARC passes today only through DKIM. One broken DKIM signature (a forwarder that rewrites the body) fails DMARC
because SPF is not aligned. A custom MAIL FROM gives the second, independent pass.

### DNS records the owner adds (Hostinger > Domains > DNS / Nameservers > DNS records)

frannest.com:

| Type | Name | Value | Why |
| --- | --- | --- | --- |
| MX | `bounce` | `10 feedback-smtp.ap-southeast-2.amazonses.com` | SES custom MAIL FROM `bounce.frannest.com` (step A below) |
| TXT | `bounce` | `v=spf1 include:amazonses.com ~all` | SPF aligned with frannest.com |
| TXT | `_dmarc` | replace with `v=DMARC1; p=none; rua=mailto:dmarc@frannest.com; fo=1; adkim=r; aspf=r` | reports start (stage 1 below) |
| TXT | `@` (root) | keep `v=spf1 include:_spf.mail.hostinger.com ~all` | the root does not send through SES once MAIL FROM is set; do not add a second SPF record |

`dmarc@frannest.com` must be a real Hostinger mailbox (or use a free report service's address, e.g. a dmarcian /
Postmark DMARC address, in `rua=`).

inasuitcase.com (no mail is sent from it yet):

| Type | Name | Value | Why |
| --- | --- | --- | --- |
| TXT | `@` | `v=spf1 -all` | nobody may send as inasuitcase.com until it is set up in SES (change it then) |
| TXT | `_dmarc` | `v=DMARC1; p=reject; rua=mailto:dmarc@frannest.com; adkim=s; aspf=s` | the brand cannot be spoofed while it sends nothing. Only if no Google Workspace / other mailbox sends from inasuitcase.com: check first |
| MX / TXT / CNAME | `reply` | see section 4 | inbound email-to-case |

Step A (AWS console, owner): SES (Sydney, ap-southeast-2) > Identities > frannest.com > Custom MAIL FROM domain >
Edit > `bounce.frannest.com`, "Behavior on MX failure: Use default MAIL FROM domain" > Save. Add the two `bounce`
records above; the status turns "Successful" within ~an hour.

### DMARC rollout for frannest.com

| Stage | When | Record |
| --- | --- | --- |
| 1 | now | `p=none; rua=...` collect reports 2-4 weeks. Every source should be SES (DKIM + SPF aligned) or Hostinger mail |
| 2 | reports clean | `p=quarantine; pct=25; rua=...` then `pct=100` after a week |
| 3 | 2-4 weeks clean | `p=reject; rua=...` |

Google / Yahoo bulk-sender rules (5,000+ a day to Gmail): SPF and DKIM, DMARC at least `p=none`, one-click unsubscribe
(the CRM sends `List-Unsubscribe` + `List-Unsubscribe-Post`), spam rate under 0.3 %. Stage 1 meets them.

## 2. Bulk email guards

| Guard | Where |
| --- | --- |
| Suppression list per sub-account (hard bounce, complaint, unsubscribe, manual), checked before every send | `service.js` `suppressed()` |
| Contact email DND / unsubscribed / no valid address: skipped | `dispatcher.js` `sendBatch` |
| `List-Unsubscribe` + RFC 8058 one-click `List-Unsubscribe-Post`, a visible unsubscribe link in every marketing email | `tracking.js` |
| SES events: hard bounce and complaint set contact DND + suppression; counted once | `events.js` |
| Round robin between sub-accounts (one big campaign does not hold back others) | `dispatcher.js` `claim` |
| At-most-once send (claim committed before sending; idempotency key per recipient) | `dispatcher.js`, `service.js` |
| **Bounce breaker**: a campaign / bulk job pauses at 4 % hard bounces after 50 sent | `dispatcher.js` `BREAKERS` |
| **Complaint breaker** (new): pauses at 0.3 % spam reports after 1,000 sent (SES reviews at 0.1 %, may pause at 0.5 %) | `dispatcher.js` `BREAKERS` |
| **SES limits re-read every hour** (new): production access, a raised quota or a pause by AWS apply without a restart | `service.js` `checkAccount` |
| **Account paused by AWS** (new): the dispatcher claims nothing and sends wait 15 min, instead of failing every recipient | `service.js`, `transport.js` `PAUSED` |

Tests: `server/test/email-guards.test.js` (no database), `server/test/email.test.js`.

### Sending rate

- The pacer allows `EMAIL_MAX_RATE` emails / s per process, else 80 % of the SES `MaxSendRate`, else 1 / s.
- **The VPS sender cannot read the SES limits today**: `nirantar-vps-ses-sender` gets 403 on `ses:GetAccount`
  (checked 2026-12-06). So the pacer runs at 1 email / s (86,400 a day at most) and the 24-hour quota is not watched
  (a "Daily message quota exceeded" answer still makes the dispatcher wait 15 min).
- Owner step B fixes it (IAM policy below). After it, the limits follow the account by themselves within an hour.
- The API and the worker each have their own pacer. Campaigns and bulk email go out from the worker; if both
  processes send a lot, set `EMAIL_MAX_RATE` to about 40 % of `MaxSendRate` in `/etc/nirantar/api.env`.

## 3. Owner steps (AWS, account 762399037917, region Asia Pacific (Sydney))

B. IAM > Users > `nirantar-vps-ses-sender` > Permissions > Add permissions > Create inline policy > JSON:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Sid": "ReadSendingLimits", "Effect": "Allow", "Action": ["ses:GetAccount"], "Resource": "*" },
    { "Sid": "ReadInboundMail", "Effect": "Allow", "Action": ["s3:GetObject"], "Resource": "arn:aws:s3:::inasuitcase-inbound-mail/*" }
  ]
}
```

Name it `nirantar-vps-ses-read`. (The second statement is for section 4; leave it out until the bucket exists.)

C. SES > Account dashboard: note "Sending quota" and "Maximum send rate" and confirm "Production access" (no
sandbox banner). Send the team lead the two numbers.

## 4. Email-to-case (support inbox)

Decision: **SES email receiving in ap-southeast-2** (Sydney has receiving: `inbound-smtp.ap-southeast-2.amazonaws.com`
resolves). Same account and region as sending, no new vendor; the code is built (`server/src/email/inbound.js`
`POST /hooks/ses-inbound`, `src/support/desk/email.js`). SendGrid Inbound Parse (`/hooks/email-inbound`) stays as the
fallback, not needed.

Inbound domain `reply.inasuitcase.com`: it carries conversation replies (`reply+<token>@`) and the support inbox
`support@reply.inasuitcase.com`. The root inasuitcase.com MX stays free for a mailbox later.

Owner steps (console, region Asia Pacific (Sydney)):

1. **SES > Identities > Create identity** > Domain `reply.inasuitcase.com`, Easy DKIM RSA 2048. Add the 3 DKIM CNAMEs
   it shows in Hostinger DNS for inasuitcase.com (names end in `._domainkey.reply`).
2. **DNS (Hostinger, inasuitcase.com)**: `MX` name `reply`, value `10 inbound-smtp.ap-southeast-2.amazonaws.com`.
3. **S3 > Create bucket** `inasuitcase-inbound-mail`, region ap-southeast-2, block all public access. Lifecycle rule:
   expire objects after 30 days. Bucket policy:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Sid": "AllowSESPuts", "Effect": "Allow", "Principal": { "Service": "ses.amazonaws.com" },
       "Action": "s3:PutObject", "Resource": "arn:aws:s3:::inasuitcase-inbound-mail/*",
       "Condition": { "StringEquals": { "AWS:SourceAccount": "762399037917" }, "StringLike": { "AWS:SourceArn": "arn:aws:ses:ap-southeast-2:762399037917:receipt-rule-set/*" } }
     }]
   }
   ```
4. **SNS > Create topic** Standard `nirantar-vps-inbound`. Access policy: allow `ses.amazonaws.com` `SNS:Publish`
   with `AWS:SourceAccount` = 762399037917.
5. **IAM**: step B with the `ReadInboundMail` statement.
6. **Team lead** sets in `/etc/nirantar/api.env` and restarts api + worker (before step 7, the API confirms only
   allowlisted topics):
   ```
   SES_INBOUND_DOMAIN=reply.inasuitcase.com
   SES_INBOUND_TOPIC_ARN=arn:aws:sns:ap-southeast-2:762399037917:nirantar-vps-inbound
   SES_INBOUND_BUCKET=inasuitcase-inbound-mail
   SUPPORT_INBOX_ADDRESS=support@reply.inasuitcase.com
   ```
   `INBOUND_EMAIL_WEBHOOK_KEY` (route tokens) and `SUPPORT_DESK_SECRET` (plus addresses) are already set / keep them.
7. **SNS > the topic > Create subscription**: HTTPS, `https://srv2214325.hstgr.cloud/webhooks/ses-inbound`, raw
   delivery off. The API confirms it (status "Confirmed").
8. **SES > Email receiving > Rule sets > Create rule set** `nirantar-inbound`, **Set as active**. Create rule
   `reply-domain`: recipient condition `reply.inasuitcase.com`; spam and virus scanning on; actions in order:
   (1) Deliver to S3 bucket `inasuitcase-inbound-mail`, prefix `inbound/`, SNS topic `nirantar-vps-inbound`.
9. **Check**: from any mailbox write to `support@reply.inasuitcase.com` from an address that is an Inasuitcase login
   on a Gold / Platinum agency. A case opens in `/platform/support-desk` (channel email) within a minute. Senders
   without a login or plan are ignored silently (no loops), as `SUPPORT_DESK.md` says.

Optional: a friendly public address. When inasuitcase.com gets a mailbox, forward `support@inasuitcase.com` to
`support@reply.inasuitcase.com`.

## 5. SMS (Twilio, US 10DLC)

Inventory 2026-12-06 (read-only Twilio GETs through the stored credentials):

| Twilio account | Sub-accounts | US numbers | 10DLC |
| --- | --- | --- | --- |
| …85edb0 | F2 Franchising (4), Your Road To Franchise (3), FranNest LLC (4) | 18 local numbers | all in "Marketing A2P Messaging Service" (2 services, 11 + 7 numbers), campaign VERIFIED, use case MARKETING, one brand …c3dad3, 4 MPS each. 2 more services carry FAILED campaigns with no numbers; 2 empty services |
| …10a955 | Guerrilla Franchising (4), Testing (shares +13613049093), GiG Infotech | 4 local numbers | service "Franchise Scopes 1", campaign VERIFIED, MARKETING, brand …e5f85b |

No toll-free numbers, no number outside a messaging service.

Consent records: `messaging_opt_events` (keyword, source, sender, timestamp) is the source of truth for STOP / START;
see `docs/vps/CONVERSATIONS.md`. Branch `email-agent/sms-consent-history` shows it on the contact.
