# Live audit, 21 Nov 2026

Production (`nirantarcrm.web.app`), signed in as platform admin. Write tests ran only in the dummy agency
"Sagar Karmakar's Agency" and its sub-account "Add Sub-Account" (`jOAKdu9uNCReUAdGiAJN`).

## How it was checked

- Every platform, agency and sub-account page, including all inner tabs (and tabs inside tabs), was opened by a crawler.
- On each tab the crawler:
  - pressed every non-destructive button (Add, Edit, Filters and similar) and closed what opened;
  - recorded JS errors, failed requests and error toasts;
  - listed visible buttons that have no click handler at all.
- Write flows were then tried by hand in the dummy agency: contact, note, deal, wallet top-up, platform balance adjustment, AI agent, email send.
- Two code audits ran alongside: server and rules permissions, and feature gaps against GoHighLevel.

## Needs the owner (can't be fixed in code)

1. **The platform SendGrid account is out of credits.**
   - Every email on the platform key fails with "SendGrid: Maximum credits exceeded" (seen since 16 Nov).
   - Affected so far: staff invites, membership welcome emails, billing receipts.
   - To fix: upgrade the SendGrid plan, or provide another provider's key (Amazon SES, Brevo, Resend), and set it as `SENDGRID_API_KEY` or a new provider.
2. **`ANTHROPIC_API_KEY` is not set.** AI agents and the workflow AI step never draft or send anything.
3. **Razorpay keys and INR prices** (already listed in `docs/billing/README.md`).

## Fixed in code (deployed with the next release)

| # | Where | What |
|---|---|---|
| 1 | Payments hub, legacy `payments` callable, Reports, Memberships > Members | A platform admin or agency owner who still had an old per-sub-account staff entry with Payments off got a 403. Admin roles now pass first (commit `5307dae`, test `functions/test/payments-access.test.js`). |
| 2 | Billing > Plan | The copy said the wallet pays for SMS and calls. It now says AI, premium actions and platform email; SMS and calls on your own Twilio are billed by Twilio. |
| 3 | Usage and rates | "Email (LC Email)" (GoHighLevel's name) renamed to "Email (platform)". |

## Being fixed now (agents on their own branches)

### Security and permissions (server and rules audit)

- **HIGH:** an agency owner invited into another agency's sub-account as a viewer passed every `staffCan` check there. They could:
  - send SMS and email;
  - make calls;
  - send documents;
  - edit workflows;
  - download recordings.
- **HIGH:** staff could write admin-only SubAccount fields, including `external_tracking`, which is script injected into the client's published sites.
- **MEDIUM:**
  - Scheduled and bulk messages ignored the Send SMS and Send email permissions.
  - Suspended members' queued messages still went out.
- **MEDIUM:** scheduled campaigns used the account-wide role instead of the per-sub-account role.
- **MEDIUM:** several places checked a stale per-sub-account entry before admin roles. The same bug class as fix #1 above: messaging, voice and recordings, and rules for publish, import and assigned-only.
- **MEDIUM-LOW:** a Twilio number could be taken over across agencies, because Account SIDs were not validated.
- **LOW:** runner viewer check, three different permission fallbacks, old role names in the rules, and storage rules ignoring TenantLock.

### Buttons with no action, and other UI bugs

- **Phone Integration > Sub-Accounts:**
  - Export, Move Numbers, Filter and the row menu do nothing.
  - The "Number intelligence" and "Rebilling" switches never save.
- **Agency Contacts:** Filters, Sort, Manage fields and both "More actions" menus do nothing.
- **Custom Fields:** the toolbar "More options" does nothing.
- **My Profile > Set Up 2FA:** shows the raw Firebase error "MFA is not available for the given first factor" to people who sign in with Google, email link or OTP.
- **Times:** shown in EDT (US) instead of the user's own time zone (IST).
- **Accessibility:** a dialog without a title (screen readers).
- **Speed:**
  - Every page load waits about 3 s for `authConfig` and then `ensureUserProfile`, called one after the other.
  - Contacts and Pipelines take 6–15 s to show data.
- **Agency > Sub-Accounts:** says "Across your agency" while counting every agency (for a platform admin).
- **Static sweep:** the whole front end is being searched for other buttons that have no action.

## Still open (found by hand, not yet assigned)

- **AI Agents:** the plan lock shows only after the form is filled ("AI agents is not included in this account's plan… [403]"). The page should show the lock first and never show "[403]".
- **Contact notes:** the note box keeps its text after "Save Note", so a second click saves a duplicate.
- **Contact > Activity:** says "No activity yet" right after the contact is created (no "contact created" entry).
- **Deal value:** labelled "Value (USD)"; it should follow the account currency (₹).
- **Phone placeholder:** "555 000-0000" (US format).
- **Wallet amounts:** shown with 4 decimals ("$25.0000").
- **Email send errors:** SendGrid's raw error goes to the end user ("SendGrid: Maximum credits exceeded (400)"). Show a plain message, and alert the platform admin.
- **Public forms are slow:** the `form` callable took 4.2 s to load the form and `submitForm` took 6.1 s (cold starts). Consider a warm instance for the public site and form endpoints.

## Found in the second session

- **Booking:** the page said "A confirmation was sent" while both emails had failed (SendGrid credits). Fixed (`4cfd90f`): it now says so honestly.
- **Booking speed:** `createPublicBooking` took 12.5 s. Guest email, SMS and host email now go out in parallel.
- **Email failure logs:** written without a severity, so the error alert never fired. They now go through the functions logger at ERROR severity (`63cbeac`).
- **Calendar hours:** the "Property Showing" calendar offers 6:30 to 11:30 PM IST, because its hours are set in US time. This is the same time-zone default issue (UI agent).
- **Document recipients:** shown as "Sent" even though the emails failed (SendGrid credits).
- **Workflow names:** a new workflow is named "New Workflow : 1795252635839" (a raw timestamp).
- **Add Contact tags:** a tag typed without pressing Enter is silently dropped on save.

## Not yet tested by hand

- Payments (invoice, part payment, void, checkout): blocked for this login until fix #1 is deployed.
- Campaign send, membership grant, bulk actions. Their emails can't be delivered until SendGrid is fixed.

## Checked and working

- **Platform:**
  - Overview, Agencies, Sub-Accounts, Users and Settings all load.
  - The Adjust Balance dialog validates input; a +$5 adjustment was recorded with reason, admin and balance after.
- **Agency:**
  - Pages: Dashboard, Contacts (6 tabs), Pipelines (4), Campaigns, Automations, Reports (6), Sub-Accounts, Snapshots, Reselling, Add-Ons, Affiliate, Templates, Ideas, Notifications.
  - All 15 Settings tabs (Billing has 9 inner tabs).
- **Sub-account:**
  - Pages: Launchpad, Dashboard, Conversations (7 tabs), Calendars (3), Contacts (7), Opportunities (4), Documents, AI Agents (3), Marketing (9), Automation, Sites (3), Reputation (3), Reporting (6), Memberships (3), Recordings, Media, Marketplace, Mobile App, Notifications.
  - All 26 Settings tabs.
- **Write flows in the dummy agency:**
  - create contact, then edit fields, add note, create deal ($50k shows on the agency dashboard);
  - wallet top-up ($25, test card): toast, ledger row and balance all correct;
  - email send on the platform key: $0.0007 charged before sending and refunded automatically when SendGrid refused it;
  - public form `/f/<account>/<form>`: a two-step submission created contact "Audit Form Lead" (source "Form: Test");
  - public booking `/book/<account>/property-showing`: appointment created (23 Nov, 6:30 PM IST); visitor contact created;
  - workflow "Contact tag added (workflow-audit) -> Create task": published, then tagging the contact created the task within about 20 s;
  - document from the NDA template: sent, signing link copied, client signed ("waiting for Sagar Karmakar");
  - deal moved to "Proposal Sent" and marked Won: dashboard shows Revenue Won $50k and Win Rate 100%.

## Test data left in the dummy agency

- Contact "Audit Test Contact" (`audit-test@example.com`) with one note and one deal.
- Contact "Audit Form Lead" (`audit-form@example.com`) from the public form test.
- Contact "Audit Booking Lead" (`audit-booking@example.com`) and its appointment on 23 Nov.
- Workflow "New Workflow : 1795252635839" (published), and the task it created.
- Document "Simple NDA", signed by the client and waiting for the company signature.
- The deal "Audit Test Contact Opportunity", now Won.
- Wallet: +$25 top-up (test mode) and a +$5 adjustment.
- Three starter document templates (NDA, Proposal, Service Agreement), added by a crawler click.
- The 25 blank templates the crawler created by mistake were deleted.
