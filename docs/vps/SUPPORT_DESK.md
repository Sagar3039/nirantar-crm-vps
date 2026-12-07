# Support desk (master plan Phase 3)

The customer support desk of Inasuitcase. It is a relational **case** layer on top of the existing support requests: the
old inbox (`/platform/support`) and the in-app Customer Support page keep working, and every request is also a case.

The knowledge base, the public help center and the support assistant (Phase 5) are in `docs/vps/HELP_CENTER.md`.

## Where the code is

| Part | File |
| --- | --- |
| Tables, immutable timeline, migration of old requests | `server/migrations/999zz_support_desk.sql` |
| Lifecycle, severities, modules, channels, plans, default policies, settings checks | `server/src/support/desk/model.js` |
| Business-hours clock (time zones, DST, holidays) | `server/src/support/desk/clock.js` |
| SLA milestones: pause, warning, breach, rebaseline | `server/src/support/desk/sla.js` |
| Queue choice, assignment and escalation timers | `server/src/support/desk/routing.js` |
| Ticket events and customer e-mails | `server/src/support/desk/events.js` |
| Support inbox address, plus addresses, survey tokens | `server/src/support/desk/inbox.js` |
| Email-to-case | `server/src/support/desk/email.js` |
| The desk service: cases, queues, reports, team, macros, worker tick | `server/src/support/desk/service.js` |
| Wiring: hooks around the old actions, `desk_*` actions, public routes, worker | `server/src/support/deskApi.js` |
| Hooks in the `support` callable | `server/src/support/index.js` |
| Inbound e-mail (SES / SendGrid) to the desk | `server/src/email/inbound.js` |
| Agent console | `src/pages/platform/SupportDesk.jsx`, `src/components/support/desk/*` |
| Widget changes | `src/components/support/SupportForm.jsx`, `RequestThread.jsx` |
| Public web form and survey | `src/pages/public/helpdesk/*`, `src/lib/supportPublicApi.js` |
| Browser copy of the lists | `src/lib/supportDeskModel.js` |

## Tables

| Table | Purpose |
| --- | --- |
| `support_cases` | One row per request (`id` = request id). Holds the number, status, severity, tier, module, channel, level, queue, assignee, requester, agency, sub-account, war room, SLA state, CSAT, `migrated` and the reopen fields. |
| `case_events` | The timeline. A trigger stops UPDATE, and stops DELETE except through a cascade. |
| `support_sla_milestones` | One `first_response` and one `resolution` clock per case. Each holds a target, a calendar, its pauses, and when it was met, warned or breached. |
| `support_entitlements` | One row per agency. Holds the plan, an admin override, past due since, grace days and a note. |
| `support_agents` | The support team, who must be platform admins. Holds levels, modules, languages, tiers, capacity, presence and the manager flag. |
| `support_macros` | Canned replies. Each can also set a status or a severity. |
| `support_case_emails` | Message-IDs of the e-mails of each case. They thread replies. |
| `support_daily_limits` | Daily limits of the public web form. |

`support_cases` has `sub_account_id`, so purging a sub-account removes its cases. The child tables cascade. Deleting a login (`eraseLoginFromSupport`) also deletes that person's cases.

## 1. Case lifecycle

The nine states, as the UI labels them:

- New
- Triage
- Assigned
- In Progress
- Waiting on Customer
- Escalated
- Resolved
- Closed
- Reopened

`TRANSITIONS` in `model.js` lists the allowed moves. The server checks every move, and the console offers only the allowed ones.

- **Close an open case:** needs a reason. The reasons are duplicate, spam, no response, merged and confirmed.
- **Reopen:** the customer can reopen a case by replying within **14 days** of Resolved (`reopen_days`). After that the reply form says to send a new request.
- **Auto-close:** the worker closes a case **7 days** after Resolved (`auto_close_days`).
- **Waiting on customer** (`waiting.js`). Both counts are business days from `waiting_since`, on the business-hours calendar, holidays skipped.
  - **Reminder.** After **2** (`waiting_nudge_days`), the customer gets one "Pending closure" e-mail with the closing date. The timeline shows `waiting_nudge`.
  - **Auto-close.** After **5** (`waiting_close_days`), the case closes as **No response**. The customer can still reopen it within the reopen window.
  - **Settings.** Both are set in Support Desk > Settings. 0 turns either off. The reminder must come before the close.
  - **SLA clocks.** Unchanged: they stay paused while the case waits.
- **Severity:** P1 Critical, P2 High, P3 Medium, P4 Low. The old priorities map as urgent → P1, high → P2, medium or none → P3, low → P4.
- **Module:** taken from the page the request was sent from. A billing topic with no page gives the billing module.
- **Channel:** the in-app widget, email, the web form, or phone (phone is for later).
- **Old status mapping:** the old request status follows the case (`legacyStatusOf`). New, Triage, Assigned, In Progress, Escalated and Reopened show as `open`. Waiting on Customer shows as `answered`. Resolved and Closed show as `solved`.

## 2. Channels

- **Widget.** This is the Customer Support page. A request's `create` opens a case. Replies and "Mark Solved" move the case.
- **Email to case.** Mail to the support inbox opens a case. The inbox is `SUPPORT_INBOX_ADDRESS`; when that is not set, it is `support@<inbound domain>`. A reply is threaded to its case by the first of these that matches:
  1. the plus address `support+<caseId>.<sig>@…`, which is the Reply-To of every case e-mail;
  2. In-Reply-To / References that point to a mail of the case;
  3. `[Case #N]` in the subject, from the same sender.

  The desk ignores auto-replies, duplicates, unknown senders and senders without a plan, and never answers them, so there are no mail loops. Attachments are not stored; the case only notes them.
- **Web form.** `/help-desk/contact` needs no sign-in and posts to `POST /v1/public/support/web-form`. It has a honeypot field and allows 20 requests a day per IP and 5 per e-mail. The e-mail must belong to an Inasuitcase login whose plan includes cases; otherwise the page shows "Support cases come with Gold and Platinum". Web-form cases are marked unverified.
- **Assistant hand-off** (`chat`). "Talk to a Person" in the support assistant opens a case with the conversation as the first message (Gold and Platinum). See `docs/vps/HELP_CENTER.md`.

## 3. Entitlement

| | Free | Gold | Platinum |
| --- | --- | --- | --- |
| Open cases | no | yes | yes |
| SLA | no | business hours | 24x7 |
| Live chat | none | business hours | 24x7 |
| War room | none | notify | full |

- Plans are set per agency, and its sub-accounts and people inherit the plan.
- **The plan follows billing.** An agency with a subscription (`billing_accounts`, scope agency) gets its support plan from its subscription plan, through Settings > General. The defaults: Starter and Unlimited get Gold, Agency Pro gets Platinum, and a plan not in the list gets the default plan. An ended subscription (canceled, expired, trial expired or suspended) gets Free. In Settings > Plans the plan and "past due since" then read from billing and can't be edited.
- Agencies that never subscribed keep the admin's plan. With no row they get the **default plan, Gold**, so nobody loses support when this is released.
- An admin **override** takes precedence over the plan.
- **Past due since:** the paid plan continues for the grace days (default **14**; each agency can have its own number), then the agency drops to Free. For a subscribed agency the date comes from billing (`past_due_since` of the billing account), so nobody types it. Paying clears it. During the grace days the widget says until when support continues. After them it shows "Support cases are paused".
- Platform admins always count as Platinum.
- On Free, the widget shows "Support cases come with Gold and Platinum" with "Browse Help Articles" in place of the form.
- On a paid plan the widget shows a plan line, for example "Gold support: Mon-Fri 09:00-18:00. We reply within your plan's response times."
- For an agency without a subscription, an admin still sets `past_due_since` by hand in Settings > Plans.

## 4. SLA engine

Default targets. Gold runs on the "Business hours (India)" calendar (Mon–Fri 09:00–18:00 Asia/Kolkata); Platinum runs on the 24x7 calendar.

| | Gold first response / resolution | Platinum first response / resolution |
| --- | --- | --- |
| P1 | 1 h / 8 h | 15 min / 4 h |
| P2 | 4 h / 2 business days | 1 h / 1 day |
| P3 | 1 business day / 5 business days | 4 h / 2 days |
| P4 | 2 business days / 10 business days | 1 day / 5 days |

- **Calendars** have per-day hours, a time zone and holidays. The clock uses Intl time zones, so DST is handled.
- **Pauses:** the clock stops while the case is Waiting on Customer. Pauses add up to at most **3 business days** (`pause_cap_days`); after that the clock runs again.
- **Warning and breach:** the worker raises a warning at **75%** of the target (`warn_pct`) and a breach at 100%. A breach notifies the managers through the bell (`support_desk_breach`), and the case shows "SLA breached".
- **Reopen:** sets a new resolution target of 50% of the original.
- **Severity change:** sets new targets for the running clocks.
- **Free plan and migrated cases:** have no clocks.
- **Breach reason codes:** when a case misses an SLA, its SLA card in the case panel asks "Why was it missed?". The agent picks a reason and can add a note, through `desk_breach_reason`. The milestone stores `breach_reason`, `breach_note`, who set it and when, and the timeline records `sla_breach_reason`.
  - **The list:** Support Desk > Settings > SLA breach reasons, one per line. Default: Not enough agents on shift, Complex technical issue, Waiting on a third party, Waiting on engineering, Wrong priority or queue at intake, Missed in the queue, Other.
  - **Reports:** "SLA breach reasons" counts the breaches in the period per reason and per SLA. Breaches with no reason yet are counted as "No reason given yet". A reason removed from the list keeps its count.

## 5. Routing and escalation

- **Queues** match on modules, languages and plans; an empty field matches anything. The defaults are General, Platinum, Billing & Plans and L2 Technical.
- **Assignment** goes to online agents of the queue's level that are below their capacity (default 8 open cases). The least loaded agent wins, with round robin on a tie. A reopened case goes back to its last agent if that agent can take it ("sticky").
- **L1 → L2:** if a case is not resolved in time, it escalates automatically. The defaults are P2 after 1 h and P3/P4 after 4 h, measured on the case's calendar. A P1 opens the **war room** at once: managers are alerted and the case is flagged.
- **Manual escalation:** goes to L2, L3 or the escalation manager, and needs a handoff summary of at least 10 characters.
- **Worker:** runs every minute under advisory lock 727301. It does auto-assign, the SLA scan, the escalation scan and auto-close. `SUPPORT_DESK_WORKER=off` turns it off.

## 6. Agent console

The console is at `/platform/support-desk`. It appears as "Support Desk" in the platform navigation, and the old inbox has an "Open Support Desk" button.

### Queue

- **View tabs with counts:** My Cases, Unassigned, All Open, SLA at Risk, Escalated, Waiting on Customer, War Room, Resolved & Closed.
- **Search and filters:** search by #case, subject or requester. Filter by severity, plan, product module and assignee.
- **Table:** each row has a checkbox, the case number and subject, the customer, severity and plan pills, status, an **SLA countdown** that updates every 30 s ("1 h 35 m left", "Breached 30 m ago", "Paused (waiting on customer)"), the assignee and the last update.
- **Bulk bar:** "Assign to…", "Move to…", "Severity…", "Close as…".
- **"My presence":** Online, Away or Offline.

### Case panel

The panel opens from a row. Its address is `?case=<id>`. It shows:

- **SLA clocks:** each clock with its target and calendar.
- **Case controls:** Assignee, Severity and Product module, "Move to" with a reason or resolution summary, and "Open War Room" / "Close War Room".
- **Reply to the customer:** a Macro picker, the reply, and "Then" (Waiting on Customer, In Progress or Resolved). The button is "Send Reply".
- **Internal note:** "Add Note".
- **Escalate:** "To" (L2, L3 or the escalation manager), "Open the war room" and a handoff summary.
- **Merge into case:** by "#N".
- **Conversation:** the case's messages.
- **Customer:** the person, agency, sub-account, support plan, recent errors (failed messages in the last 7 days) and other cases.
- **Timeline.**

### Reports

- First-response SLA %
- Resolution SLA %
- CSAT, as the average out of 5 and the share of 4–5 ratings
- First-contact resolution
- Reopen rate
- Escalation rate
- Mean time to resolution
- Backlog by priority: open, breached and unassigned cases per priority

Reports can cover 7, 30 or 90 days or 12 months. Merged, duplicate and spam cases are not counted, and neither are migrated cases.

### Settings

- **Plans:** per agency, with the plan, the override, past due since and grace days.
- **SLA & Routing:**
  - general numbers;
  - SLA hours per plan and priority;
  - the calendar of each plan;
  - L1 → L2 hours;
  - calendars with their hours and holidays;
  - queues.
- **Team:** platform admins with levels, modules, capacity, presence and the manager flag.
- **Macros:** placeholders `{{name}}`, `{{case}}`, `{{agent}}` and `{{subject}}`; a macro can also set a status or severity.

The settings are stored in `platform_settings` under the id `support_desk`.

## 7. Notifications and CSAT

- **Daily manager digest** (`digest.js`). Once a day, every support manager gets one e-mail. Managers are the active `support_agents` with `is_manager`; if there are none, the platform admins get it.
  - **When:** at the hour set in Support Desk > Settings ("Daily manager digest", default 09:00) on the business-hours calendar's clock. Set it to Off to stop it.
  - **Contents:** the SLA breaches of the last 24 hours (counts and the cases), the backlog by priority (open, breached, unassigned) and CSAT for the last 24 hours and the last 7 days.
  - **Once a day:** `support_digests` (migration 999zzv) holds one row per local day, so it is sent once even with several workers.

`events.js` has `createTicketEvents({ deliver })`, which emits these events:

- `ticket.created`
- `ticket.updated`
- `ticket.resolved`
- `ticket.closed`
- `ticket.reopened`

The customer e-mails go straight to the support mailer (`directDelivery`). Each event is also a platform event (`platformEventOf` in `events.js`), so the System workflows run for it:

| Desk event | Platform event |
|---|---|
| `ticket.updated`, an agent's answer | `ticket.replied`. Built-in rule: the "Support replied" highlight. |
| `ticket.resolved` | `ticket.resolved`. Built-in rule: the "Ticket resolved" pop-up. |
| `ticket.created` / `ticket.closed` / `ticket.reopened` | The same name. |
| `ticket.updated`, a customer message | `ticket.updated` |
| `ticket.updated`, an SLA breach | `sla.breached`. No built-in rule. |
| `ticket.updated`, a status move or escalation | None. These are internal. |

- **No second event.** Every case has a request thread row in `app_support_requests`. The widget, e-mail-to-case and the web form all write one. That table's triggers (`999zz_platform_events.sql`) already raise the `ticket.*` events. So the desk sends those only for a case without the row (`legacy_thread` false). Two events would mean two pop-ups.
- **SLA breaches always go out.** The old table has no SLA events.
- **Scope and dedupe key.** The scope is the requester's login, the agency and the sub-account. The dedupe key is `desk:<event>:<case>:<when>`.
- **A requester with no login** (`ticket.*` / `sla.*`) is reached at their e-mail address only. It never falls back to the agency's admins.
- **No duplicate e-mails.** The built-in ticket rules are in-app only, so the customer is never e-mailed twice. `server/test/support-desk-platform-events.test.js` checks this.

The e-mails:

| E-mail | When | Content |
| --- | --- | --- |
| "We got your request" | A case is opened | Priority, "First response within", "Resolution within" and "Support hours". The old "We got your request" copy is no longer sent, so customers do not get two. |
| An agent's reply | The case has no login (email and web-form cases) | The reply. Customers who have a login read replies in the app and the bell. |
| "Your case was escalated" | The case is escalated | Who has the case now. |
| "We resolved your case" | The case is resolved | The resolution summary, a "Rate Our Support" button that opens `/help-desk/feedback/<token>`, and the 14-day reopen window. |
| "Your case is closed" | The case is merged or auto-closed | Why it closed. |
| "We reopened your case" | The team reopens a case | That the case is open again. |

Every e-mail's Reply-To is the case's plus address. Without a support inbox, it is the platform's support contact e-mail.

**CSAT:** the 1–5 stars ("How did we do?") show in the request thread when a case is resolved, and on the survey page from the e-mail. A case can be rated once.

## Migration of the old requests

`999zz_support_desk.sql` backfills one case per `app_support_requests` document:

| Old status | New status |
| --- | --- |
| `open` with a team reply or an assignee | In Progress |
| `open` otherwise | New |
| `answered` | Waiting on Customer |
| `solved` | Resolved |

Each migrated case:

- gets its severity from its priority;
- gets `migrated = true`, tier Gold and a `migrated` timeline event;
- has **no SLA clocks**, so it raises no backdated breaches;
- is left out of the escalation timers;
- closes silently 7 days after Resolved.

The two sides stay in sync both ways: the old inbox's replies, notes and status changes move the case, and the console's actions update the old request.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `SUPPORT_INBOX_ADDRESS` | `support@<SES_INBOUND_DOMAIN>` | The email-to-case inbox. It must be on the inbound domain. |
| `SUPPORT_DESK_SECRET` | `INBOUND_EMAIL_WEBHOOK_KEY` | Signs plus addresses and survey links. With no secret there are neither. |
| `SUPPORT_DESK_WORKER` | on | Set to `off` to stop the worker. |
| `APP_ORIGIN` | — | Base of the links in e-mails. |

## Tests

| File | What it covers |
| --- | --- |
| `tests/support-desk-model.test.js` | Unit tests of the state machine, the business-hours clock (DST, holidays), SLA pauses and the pause cap, warning and breach, routing and the entitlement. Registered in `tests/run-tests.js`. |
| `server/test/support-desk.test.js` | Postgres tests of the lifecycle, the hooks around the old actions, SLA, the worker, escalation, the war room, merge, bulk, macros, reports, email-to-case, the web form, the survey and the migration. |
| `tests/integration/support-desk.integration.mjs` | Page tests (in `npm run test:pages`) of the widget (upgrade prompt, plan line, severity, rating, closed case), the console (views, SLA column, filters, bulk, presence, the whole case panel), reports, settings and the public pages. |

## Not done yet

- The phone channel.
- Storing attachments of email cases.
- Auto-close of cases left Waiting on Customer with no answer.
- Linking the billing webhook to `past_due_since`.
- Retiring the old inbox.
