> **Archived report.** A point-in-time note from the Firebase era, kept for history. It does not describe the current VPS app.

# Access-control fixes (GoHighLevel model)

Model: Platform Admin > Agency (owner) > Sub-accounts ("locations") > users assigned to a sub-account.
Every sub-account belongs to exactly one agency. Agency owners see only their agency's sub-accounts;
sub-account admins / staff / viewers see only sub-accounts explicitly assigned to them.

## Root causes fixed
| Symptom | Cause | Fix |
|---|---|---|
| Owner locked out of own agency | `requireAccountAccess` used an undeclared `assigned` -> every callable threw | rewritten, unit-tested (`functions/test/guard-isolation.test.js`) |
| Owner dashboard/contacts/reports empty | pages read whole collections; Firestore rules reject such queries | `src/lib/tenantScope.js` queries per sub-account; used by all agency-tier pages + search |
| Owner "upgraded" only in the browser | AuthContext created Agency/roles client-side and swallowed the permission errors | removed; roles/agencies are granted only by `ensureUserProfile`; error screen if it fails |
| Owner moved into an empty new agency | owner with no `agency_id` got a fresh agency | (see repairTenantData below) + Agency doc self-heal |
| Seeing other agencies' sub-accounts | `/account/:id` gate trusted `agency_access`; auto-backfill assigned `SubAccount.limit(20)` of ANY agency; guard allowed orphans; `null == null` in rules; users could write their own role/assignments | gate checks the sub-account's real `agency_id`; backfills removed; strict rules |
| Platform Twilio/SendGrid record editable by any owner | `agency_default` was a single global record (also used for OTP login SMS) | owners get `agency_default:<agencyId>`; plain `agency_default` is platform-admin only; fallbacks are per-agency |
| Account takeover via `addTeamMember` | existing users' passwords were reset by any owner | refused unless the user already belongs to that agency |

## Deploy
1. `firebase deploy --only firestore:rules`
2. `cd functions && npm ci && firebase deploy --only functions`
3. `npm ci && npm run build && firebase deploy --only hosting`

## One-time data repair (platform admin, browser console while signed in)
Sub-accounts created before agency isolation may have no `agency_id`; they are hidden from owners until assigned.
```js
const call = (n, d) => firebase.functions().httpsCallable(n)(d)   // or httpsCallable(functions, n)
await call('repairTenantData', { dryRun: true })                   // report only
await call('repairTenantData', { agencyId: '<AGENCY_ID>', adoptDefaults: true })
```
`adoptDefaults` moves the legacy platform-level Twilio/Email default into that agency's own default.
It also strips assignments that point at another agency.

## Not verified here
Firestore rules could not be run against the emulator in this environment; test with
`firebase emulators:start` before deploying. Frontend build and function loading were verified.

## Workflow builder (GoHighLevel-style Automation)
- Pages: `src/pages/account/AccountAutomation.jsx` (list, folders, trash, overview) and `AccountWorkflowBuilder.jsx` (`/account/:id/automation/:workflowId`).
- Shared logic: `src/components/automation/workflowModel.js`; backend: `functions/src/automation/{engine,runner,triggers}.js`.
- New Cloud Functions: `automationResumeWaiting` (every minute), `automationBirthdays` (daily 04:00 UTC), `automationWebhook`, `stopWorkflowEnrollment`.
- Deploy: `firebase deploy --only functions,firestore:indexes` (new composite indexes on AutomationRun / Automation).
- Tests: `node tests/run-tests.js` and `cd functions && npm test`.

### Workflow builder - HighLevel parity pass
- Re-entry: default OFF for new workflows (old ones keep ON); a contact is never in one workflow twice at once; appointment triggers always allow repeats.
- Stop on response: only removes contacts the workflow has already texted. New "Wait for reply" step (+ If/Else on "Result of last Wait for reply").
- Time window (days / hours / time zone) holds actions until the window opens. Wait until a date/time. Go to (max 10 jumps).
- New triggers: Contact DND, Task added/completed. New actions: add note, assign / unassign user, update DND, create/update opportunity, update appointment status, internal notification, add to / remove from workflow.
- Builder: Issues, Search steps, Version history (new `AutomationVersion` collection + rule), Keyboard shortcuts, "+ Add", hand tool, Ctrl+wheel zoom. List: Advanced filters, recent-sort and flat-list toggles.
- Bug fixed: "Update contact field" with an empty/invalid status used to blank the contact's status.
- Deploy note: `automationOnActivityCreated` was replaced by `automationOnActivityWrite` (needs to see task completion). Firebase will ask to delete the old function - answer yes.
- Deploy: `firebase deploy --only functions,firestore:rules,firestore:indexes`.

### Marketing - real tracking and honest tabs
- New public functions: `trackLink` (Trigger Link redirect + click recording), `trackOpen` (open pixel), `trackClick` (campaign link clicks), `unsubscribe` (GET confirms, POST unsubscribes), `countdownTimer` (iframe page), `campaignScheduler` (sends scheduled campaigns every minute), `sendCampaignTest`, `automationOnLinkClick`.
- Campaign sending: skips unsubscribed / Do-Not-Disturb / no-address / duplicate contacts, HTML-escapes merge tags, adds unsubscribe link + open pixel + click tracking, cannot be sent twice (claim lock), limit raised to 2,000.
- Fixed: scheduled campaigns were never sent; `scheduled_at` was saved without a time zone; double-click sent twice; opens/clicks/unsubscribes were never counted.
- Fixed: social-planner posts were stored as `Campaign` docs and showed up in email campaigns/statistics (and would have been emailed by the scheduler). They are now excluded and use status "planned".
- Trigger Links: real tracked URLs, `{{trigger_link.<key>}}` merge tag (email, SMS, workflows), click analytics, edit, "Trigger link clicked" workflow trigger and "Wait for trigger link click" step.
- Social Planner is a content calendar only (no network connection exists). Ad Manager and Prospecting are manual tools (labelled). Affiliate referrals/sales/earnings are derived from real contacts and won deals; webhook `ref` credits an affiliate.
- Deploy: `firebase deploy --only functions,firestore:rules,firestore:indexes`.

### Email Templates vs Snippets (HighLevel layout)
- Marketing → Emails → Templates = Email Templates only (folders, test email, trigger-link tags, "used by workflows" warning on delete). The dead SMS-template toggle and `SmsTemplatesView` were removed.
- Marketing → Snippets = Text + Email snippets with folders (unchanged layout). Reusable SMS content is a Text Snippet.
- Fixed: legacy `SmsTemplate` → `Snippet` import ran on every snapshot (could create duplicates, and deleted snippets came back). It now runs once, uses the template's id and flags the old doc.
- Fixed: plain-text templates used in campaigns lost all line breaks in HTML email; they are now converted (escaped, line breaks, clickable links).
- New callable `sendTemplateTest`.

### Bulk SMS / Bulk Email (Contacts page) - rebuilt to run on the server
- Old behaviour: a browser loop. Closing the tab stopped the send, and scheduled / drip sends only ran while the Bulk Actions tab was open; Do-Not-Disturb was ignored; duplicate numbers were texted twice; no delivery results.
- New Cloud Functions: `startBulkMessage`, `controlBulkAction` (pause / resume / run now / cancel), `bulkActionScheduler` (every minute), `bulkActionOnReady`, `sendBulkTestEmail`. Recipients are stored per contact (`CampaignRecipient`, `bulk: true`), so opens / clicks / unsubscribes and Twilio delivery results land on the job.
- Delivery modes like HighLevel: all at once, scheduled, drip (batch quantity + repeat after N minutes/hours/days), plus "only on these days / between these hours" with a time zone.
- Skipped automatically (and counted): no phone / invalid email, SMS or email DND, unsubscribed, duplicates (same number with or without country code). Re-checked at send time.
- SMS counter is Unicode-aware (emoji = 70 chars per segment, not 160). Bulk SMS is paced at 45/min so agents can still text; campaign SMS now uses the same sender code (E.164 formatting) and is capped at 400 contacts per send.
- Bulk Actions log: Pending / Completed toggle, per-job results (sent, delivered, failed, skipped, opened, clicked, unsubscribed), per-contact list, pause / resume / run now / cancel, remove finished entries. Old browser-run scheduled jobs are converted automatically. `src/lib/bulkActionRunner.js` was deleted; `BulkAction` writes are now server-only (firestore.rules).
- Deploy: `firebase deploy --only functions,firestore:rules,firestore:indexes`.

### Workflow canvas - pan / zoom / drag and drop (n8n / HighLevel style)
- New: `CanvasSurface.jsx`, `useCanvasViewport.js`, `useStepDrag.js`, `Minimap.jsx`; `moveStep` / `canMoveStep` / `locateStep` in `workflowModel.js`.
- Pan: drag the background, hold Space, or middle button; wheel / trackpad scroll pans (Shift = sideways). Zoom 25-200% toward the cursor with Ctrl/⌘ + wheel or a trackpad pinch; `+` `-` `0` (100%) `1` (fit). The workflow can never be panned fully off screen. Minimap (click / drag to jump, can be hidden).
- Drag and drop: drag a step by its card to move it (into / out of If-Else branches, with everything inside it); drag an action out of the Add panel onto any "+". Ghost, valid-target highlighting, "Drop here", Esc cancels, auto-scroll near the canvas edge (after a short dwell). Dropping a step into itself or where it already is is refused.
- Keyboard: Delete, Ctrl/⌘+D duplicate, Ctrl/⌘+C / V copy-paste a step. Picking an issue / search result scrolls the step into view.
- Tests: unit (`tests/workflow-builder.test.js`) + a real-browser suite with real mouse / wheel / key events: start `npx vite --port 5199`, then `node tests/e2e/canvas.e2e.cjs` (needs puppeteer; set PUPPETEER_PATH / CHROME_PATH if not installed locally).
