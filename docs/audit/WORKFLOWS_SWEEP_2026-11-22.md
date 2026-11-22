# Workflows / Automation sweep - 2026-11-22

Scope: the Workflows module (list page `src/pages/account/AccountAutomation.jsx`, builder
`src/pages/account/AccountWorkflowBuilder.jsx`, `src/components/automation/**`, agency view `src/pages/Automations.jsx`,
backend `functions/src/automation/**`). Compared against GoHighLevel Workflows. The Activity / Contact trigger handlers
in `triggers.js` were left alone (another agent works there).

Method: read the trigger catalogue, engine, runner, actions, sweeps and callables end to end, then the list page,
builder, run views and wait fields. Each bug below got a test that fails on the old code and passes now (10 of the 12
new backend tests failed on `b89ec5c`; the browser tests import helpers that did not exist).

Line numbers in "Cause" are from `b89ec5c` (before the fixes).

## Bugs fixed

### 1. Editing a running workflow dropped or skipped the contacts waiting in a Wait

- **What people saw:** Wait 1 day → Send SMS A → Send SMS B. Delete SMS A and publish: every contact still waiting
  ended with "The next step no longer exists in this workflow; enrollment ended." and never got SMS B. A step
  inserted right after a Wait was skipped by everyone already waiting. In HighLevel, waiting contacts continue with
  whatever follows the Wait now.
- **Cause:** a parked run stored only the id of the step after the Wait (`current_node_id = entry.next`) and resumed
  there blindly: `functions/src/automation/runner.js:2272` (`let resumeFrom = claimed.current_node_id`), missing step →
  `runner.js:1547`.
- **Fix:** a run parked in a Wait or Drip also stores `wait_node_id`; on resume `resumePoint()` continues with the
  step that follows that Wait in the workflow as it is now (also used for live goal checks). Holds that point at the
  step itself (time window, transient-error retry, time budget, queued start) are unchanged. Runs parked before this
  change fall back to the Wait in their log, only when their stored step no longer exists (a retry is never sent back
  to replay earlier steps). `wait_node_id` is cleared on finish / stop / resume / manual retry.
- **Tests:** `functions/test/workflow-sweep-2026-11.test.js` - "deleting the step right after a Wait…", "a step
  inserted right after a Wait…", "runs parked before wait_node_id existed…", "resumePoint: …".

### 2. A Firestore hiccup after a message was sent made the step retry and send it again

- **What people saw:** a contact could get the same SMS / email / WhatsApp twice (up to five times) when Firestore
  had a short outage right after the provider accepted the message.
- **Cause:** the conversation entry (`Activity`) is written after the send, and its failure ("14 UNAVAILABLE") is
  classified as retryable, so the runner parked the step for another attempt: `runner.js:486` (email), `runner.js:541`
  (SMS), `functions/src/automation/actions/messaging.js:145` (WhatsApp).
- **Fix:** `recordAfterSend()` in the runner: once the provider has accepted the message, a failed bookkeeping write
  is logged and the step succeeds with "It could not be added to the conversation history." Failures before the send
  are retried as before.
- **Tests:** "SMS: a Firestore hiccup recording the sent message does not retry the step (no second SMS)", "email
  and WhatsApp: the same …", plus a control test.

### 3. "Completed" on the Workflows list counted failed runs

- **What people saw:** the Completed column (and the Overview's "Completed · Goals Reached") included every failed
  and skipped run, so a workflow that failed for everyone looked like it completed for everyone.
- **Cause:** `src/components/automation/list/workflowListModel.js:46` read `run_count` (bumped for every finished
  run) although the engine keeps `completed_count` (`runner.finishCounters`).
- **Fix:** read `completed_count`; for workflows from before that counter, `run_count - failed_count`. The Failed
  column's tooltip no longer says "last 30 days" (it is the all-time `failed_count`), `AccountAutomation.jsx:641`.
- **Tests:** `tests/workflow-sweep.test.js` "workflow list counters".

### 4. No Retry for partially failed enrollments; header totals disagreed with the list

- **What people saw:** an enrollment where one step failed but others worked ("Partial") had no Retry button and no
  error banner, although the server's `retryWorkflowRun` retries exactly those. The builder's "Failed" total left
  partial runs out while the list counted them.
- **Cause:** `src/components/automation/RunsViews.jsx:372`, `:447`, `:473` showed Retry / the error only for
  `status === "failed"`; `:155` counted only `failed`.
- **Fix:** `canRetryRun()` (failed or partial, never tests) in `runLabels.js`; the Failed total counts
  `failed` + `partial`; the banner skips failures a retry already fixed.
- **Tests:** `tests/workflow-sweep.test.js` "enrollment history".

### 5. Execution logs and test results showed raw step codes

- **What people saw:** "send_sms", "add_tag", "wait" as step names in Execution logs, the run drawer and the real
  test-run result whenever a step had no custom name.
- **Cause:** the runner stores `name = node.name || node.type`; the UI showed that stored value first:
  `RunsViews.jsx:457`, `:608`, `AccountWorkflowBuilder.jsx:1167`.
- **Fix:** `runStepName()` in `runLabels.js`: the step's current name in the workflow, else a real stored name,
  else the catalog label ("Send SMS"), else a readable form of the code.
- **Tests:** `tests/workflow-sweep.test.js` "step names in logs and test results".

### 6. "Wait until the contact replies" ignored a website chat / Facebook / Instagram channel filter

- **What people saw:** a Wait for a reply "by Facebook" ended on any reply (SMS, email, ...), though the builder
  offers those channels.
- **Cause:** `functions/src/automation/actions/flow.js:149` kept the channel only if it was sms / whatsapp / email.
- **Fix:** accept every reply channel (`engine.REPLY_CHANNELS`).
- **Test:** "wait for a reply by Facebook / Instagram / website chat keeps its channel".

### 7. "Create task - due in N days" was a day early for runs between midnight and 05:30 IST

- **What people saw:** a task created at 02:00 in India "due in 1 day" was due today.
- **Cause:** the due date was the UTC date: `functions/src/automation/actions/tasks.js:20`, `:23`.
- **Fix:** whole days are counted on the sub-account's calendar (its time zone; UTC when it has none). Hours stay an
  exact time.
- **Tests:** "Create task 'due in N days' counts days on the sub-account's calendar, not UTC", "Create task in a
  workflow uses the sub-account's time zone for its due date".

### 8. Waits relative to a contact date counted from midnight in the wrong zone

- **What people saw:** "0 hours before the renewal date" fired at 05:30 IST instead of midnight IST in workflows
  whose time window zone is not the sub-account's (workflows deployed from a snapshot have a UTC window).
- **Cause:** `runner.js:1319` took the time window's zone before the sub-account's, while the builder says "midnight
  in the account's time zone" (and `time_of_day` waits / the formatter use the sub-account's).
- **Fix:** `computeEventWait` uses `accountTimeZone()` (the sub-account's zone first).
- **Test:** "a Wait relative to a contact date counts from midnight in the sub-account's zone".

### 9. "Invoice overdue" never fired for partially paid invoices

- **What people saw:** a customer who paid part of an invoice was never reminded about the balance after the due
  date.
- **Cause:** the daily sweep read only `status == "sent"`: `functions/src/automation/sweeps.js:399` (the engine
  already treats partially paid as unpaid).
- **Fix:** read `sent`, `viewed`, `partially_paid`, `overdue` (the engine's unpaid statuses).
- **Test:** "Invoice overdue also fires for a partially paid invoice past its due date".

### 10. Smaller

- `tests/workflow-list.test.js` (24 list-page tests: counters, folders, import / export) existed but was not in
  `tests/run-tests.js`, so `npm test` never ran it. Registered, with the new `tests/workflow-sweep.test.js`.
- "Stop on response" and "Wait for reply" texts said text / WhatsApp / email only; the backend also covers website
  chat, Facebook and Instagram. Texts updated.

## Checked, no change needed

- Trigger catalogue vs backend: every builder trigger has a backend detector / sweep and every backend trigger type
  is offered in the builder (54 types, checked both ways against `engine.VALID_TRIGGERS`).
- Retries: transient send failures back off 1 / 5 / 15 / 60 min, 5 attempts; AI and webhook steps are metered once
  per execution; internal notifications become a permanent failure once someone got them (no double notify).
- Time window maths (IST, overnight windows, DST gaps), `time_of_day` waits and birthday / date reminders use the
  sub-account zone. Wait durations are fixed milliseconds (no DST effect in IST).
- Bulk "add to workflow" goes through BulkAction jobs (`bulkJobs.js` → `runner.manualEnroll`, one counter bump per
  chunk) - unchanged.
- Builder save / publish / publish changes / unpublish refresh the live copy and the conflict stamp; no stale state
  found.

## Left as is (with reason)

- **Snapshot copies keep the source's counters.** `functions/src/snapshots.js:58` strips / resets `enrolled_*` and
  `run_count` but not `completed_count`, `failed_count`, `stopped_count`, `goal_count`, `last_run_status`, so a
  workflow deployed from a snapshot shows the source's Completed / Goal / Failed numbers. Outside the workflow files
  of this sweep (agency snapshots); one-line fix for its owner: add those fields to the strip list and reset them in
  create mode.
- **Unpublish permission differs between list and builder.** The list lets anyone with "edit" unpublish; the builder
  asks for "publish". Firestore rules only guard turning a workflow on, so both work; which one is intended is a
  product decision.
- **Unpublished workflows keep their waiting contacts "Active"** until each one's wait ends (then they are stopped;
  republishing before that lets them continue). Deliberate in the runner; the Active count drops as waits end.
