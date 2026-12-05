# Platform events, System Workflows and Broadcasts (Phase 2)

Master plan section 5. The platform (not an agency) tells people about things that happen to their account, their
tickets and the product: by email, in-app notification (the bell + web push), in-app pop-up and in-app highlight.

## Pieces

| Piece | Where |
| --- | --- |
| Tables, ticket triggers, `crm_platform_event()` | `server/migrations/999zz_platform_events.sql` |
| Event catalogue, rule / broadcast / preference rules (pure) | `server/src/platformEvents/model.js` |
| `emitPlatformEvent(db, type, payload, scope)` | `server/src/platformEvents/emit.js` |
| Queries (rules, recipients, audiences, delivery log, prefs) | `server/src/platformEvents/store.js` |
| Consumer, dispatcher, sweeps (invites, trials), scheduled broadcasts | `server/src/platformEvents/worker.js` (started by `server/src/worker.js`) |
| HTTP API | `server/src/platformEvents/routes.js` |
| Platform Settings > System Workflows / Broadcasts / Delivery Log | `src/components/platform/settings/*Section.jsx` |
| Pop-up, banners, maintenance banner, menu dots (app shell) | `src/components/platformMessages/` (mounted in `Layout`, `SubAccountLayout`, `PlatformLayout`) |
| Notifications page > Platform messages switches | `src/components/notifications/PlatformMessagePreferences.jsx` |

## Event bus

`platform_events` is a second outbox. `emitPlatformEvent` inserts in the caller's transaction (inside a SAVEPOINT, so
a failed emit never breaks the business write) and `crm_platform_event()` sends `NOTIFY crm_platform_events`.
`dedupe_key` is unique, so emitting the same thing twice is a no-op. The worker reuses `createWorker`
(`server/src/events/worker.js`, now parameterised with `table` / `deliveries` / `channel`): `FOR UPDATE SKIP LOCKED`,
retries with back-off, and one row per handler in `platform_event_deliveries` so a handler never runs twice.
Each matching rule action becomes a `platform_messages` row with dedupe key `ev:<event>:<rule>:<action>:<person>`.

Emitted today:

- `account.invited` (agency team invite, sub-account staff invite, invite link with a set email),
  `account.invitation_accepted`, `account.disabled` / `account.enabled` (user status, sub-account staff status,
  sub-account pause / resume, agency suspend / reactivate), `trial.started` (billing + SaaS trials).
- `account.invitation_expiring` / `account.invitation_expired` and `trial.ending` (7 / 3 / 1 days) / `trial.ended`
  come from worker sweeps (every 5 minutes), deduped per invite / trial.
- Ticket events come from Postgres triggers on `app_support_requests` / `app_support_messages`, so the support code
  is untouched: `ticket.created`, `ticket.updated` (requester wrote again), `ticket.replied` (team reply, not internal),
  `ticket.open`, `ticket.resolved`, `ticket.closed`, `ticket.reopened`. The support desk can also call
  `emitPlatformEvent(db, "ticket.<x>", { ticket, requester }, { subAccountId, userId, dedupeKey })` directly.
- In the catalogue but not emitted (no billing provider yet, Razorpay is a separate track): `payment.*`,
  `subscription.*`, `account.renewed`. They show as "(not sent yet)" in the event picker.

## System Workflows (Platform Settings > Messaging > System Workflows, platform admins only)

WHEN an event happens, IF conditions match (audience role, agency, sub-account, payload field equals), WAIT the
delay, THEN run actions. Each action has a channel, recipients (the person it is about, who did it, agency owners,
sub-account admins, platform admins; optionally not the person who did it), title / message / button with
`{{merge.fields|fallback}}`, and for pop-ups once / until dismissed, for highlights banner / menu item.
"Send me a test" renders the rule with sample data and sends it to the admin.

Built-in workflows (can be edited, turned off or restored, not deleted): invite sent (in-app to agency owners),
invite accepted (in-app + email to agency owners), invite expiring (email to the invitee), account turned off
(email to the person), trial ends in 3 days (in-app + banner), new reply on your ticket (banner), ticket resolved
(pop-up once). Channels were chosen so they do not duplicate the emails the app already sends (invite email,
support notifier, billing trial notices).

## Broadcasts (Platform Settings > Messaging > Broadcasts)

Types: Maintenance notice, Offer, New feature, Newsletter. Audience: everyone or by role, agencies, sub-accounts and
plan status (on a free trial / on a paid plan / no plan yet), with "Check Audience" (count + sample). Channels: any of the four.
Send now or schedule. "Send Test to Me" sends every chosen channel to the admin only. Statistics per channel:
queued, sent, read, failed, skipped, clicked. Scheduled broadcasts can be cancelled; a live maintenance notice can be
ended.

Maintenance notices need a start and end. From sending until the end, `GET /v1/platform-notices` (public) returns it
and every shell shows the amber banner ("Scheduled maintenance ..." / "Maintenance in progress until ..."), which
can be hidden for the browser session only.

## Delivery and preferences

`platform_messages.status`: queued, sent, failed (with the error), skipped (preferences, unsubscribed, cancelled,
expired) or read. Email goes through the existing SES transport with idempotency key `pm:<id>`; offer / feature /
newsletter emails carry a signed unsubscribe link (+ `List-Unsubscribe` one-click) and an open pixel
(`/v1/pm/open`). In-app notifications are `staff_notifications` rows (`pm_<id>`), so the bell and web push pick them
up. Pop-ups and highlights are read by the shell from `GET /v1/me/platform-messages`.

Per-user preferences (`platform_notification_prefs`) per category and channel; account & team, billing and maintenance
messages cannot be turned off. Delivery Log (Platform Settings) lists every message with filters.

## API

Platform admins: `GET /v1/platform/events/catalogue`, `GET /v1/platform/events`, `/v1/platform/system-workflows`
(CRUD, `/:id/enabled`, `/:id/restore`, `/:id/test`), `/v1/platform/broadcasts` (CRUD, `/audience`, `/:id/test`,
`/:id/send`, `/:id/cancel`, `/:id/stats`), `GET /v1/platform/delivery-log`.
Signed in: `GET /v1/me/platform-messages`, `POST /v1/me/platform-messages/:id/seen|dismiss|click`,
`GET|PUT /v1/me/notification-preferences`. Public: `GET /v1/platform-notices`, `GET|POST /v1/unsubscribe/platform`,
`GET /v1/pm/open`.

## Config

`PLATFORM_EVENTS_SECRET` signs unsubscribe / open links (falls back to the stream secret). `APP_ORIGIN` and
`PUBLIC_API_URL` build links. No new required env vars.

## Tests

- `tests/platform-events-rules.test.js`: catalogue, merge fields, rule validation, conditions, prefs, broadcasts,
  shell helpers.
- `server/test/platform-events.test.js`: emit / dedupe, ticket triggers, event to actions per channel, prefs skip,
  sweeps, broadcast audience, send / stats / unsubscribe, API permissions.
- `tests/integration/platform-messages.integration.mjs`: pop-up, banners, maintenance banner, Broadcasts composer.

## Not done yet

- Placeholder (email) invites have no expiry, so "invite expiring" covers invite links with a set email only.
- `ticket.closed` fires once the support desk uses a Closed status.
- Agency / sub-account audience pickers take IDs, not a searchable list.
