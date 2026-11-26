/**
 * Firestore triggers that feed real CRM writes into the workflow engine.
 *
 *   Contact      written -> contact_created / contact_updated /
 *                           contact_field_changed / contact_status_changed /
 *                           tag_added / tag_removed / contact_dnd / contact_assigned
 *                           + keeps the contact_* copies on the contact's deals in step
 *                           (contact deleted -> its deals get contact_deleted: true)
 *   Deal         written -> opportunity_created / opportunity_stage_changed /
 *                           opportunity_status_changed / opportunity_changed /
 *                           opportunity_assigned / opportunity_deleted
 *                           + keeps the contact's opportunity_value / opportunity_stage / pipeline in step
 *                           (Deal is the pipeline board's source of truth;
 *                           the Opportunity collection is only a mirror, so
 *                           it is NOT watched - that would double-fire.)
 *   Appointment  written -> appointment_created / appointment_status_changed
 *   Activity     written -> inbound_message_received (SMS / WhatsApp / email), note_added / note_changed,
 *                           task_added / task_completed (+ keeps the task's due reminders in step, sweeps.js)
 *   Appointment  (afterWrite) re-checks Waits anchored to a rescheduled / cancelled appointment
 *   Activity / Appointment / Deal (bookkeeping) also move the contact's last_activity_at forward (lib/lastActivity.js)
 *   Schedule     every minute -> scheduler / task_due_reminder / legacy Task task_completed / review_received
 *                                (sweeps.runMinuteSweeps), then wakes contacts whose Wait / retry / queue time has
 *                                come (batches for ~8 min)
 *   Schedule     daily        -> birthday_reminder (with an optional days-before offset) and custom_date_reminder,
 *                                queued for their local time in each sub-account's time zone; opportunity_stale;
 *                                invoice_overdue + task reminder back-fill (sweeps.runDailySweeps)
 *   HTTPS        automationWebhook -> inbound_webhook (a unique URL per workflow; secret in AutomationSecret; optional
 *                                field mapping + external id; the posted body is kept for {{trigger.body.*}})
 *
 * The mailbox secrets are attached because a workflow's Send Email action
 * sends through the owner's synchronized Gmail / Outlook mailbox.
 */

const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { MAILBOX_SECRETS } = require("../mailbox");
const engine = require("./engine");
const { processEvents } = require("./runner");

// Workflows run inline (the first steps go out within seconds of the write), but never past TRIGGER_BUDGET_MS: steps
// that would run later are parked with resume_at = now and continued by automationResumeWaiting (see runner.advance).
// That is safer than queueing everything: no extra minute of latency for "speed to lead" messages, the work stays
// spread over the trigger instances instead of one scheduler, and a slow webhook / mailbox can no longer let the
// 540 s function timeout cut a run in half (which used to leave it "running" until the stale sweep failed it).
const TRIGGER_BUDGET_MS = 420000;
// Firestore triggers run in us-central1, which sits near its Cloud Run CPU quota: keep the default memory (CPU is
// sized from it). Long runs are bounded by the trigger time budget instead, which parks the rest for the resume worker.
const options = (document) => ({ document, secrets: MAILBOX_SECRETS, retry: false, timeoutSeconds: 540 });

function snapshotData(snap) {
  return snap && snap.exists ? snap.data() : null;
}

/**
 * Shared write handler. Workflows, staff notifications and the optional `afterWrite` job run independently: one of
 * them failing never skips the others (a crashing workflow must not swallow the "assigned to you" email).
 * `bookkeeping` (report roll-ups, the "Contact created" timeline entry) starts at once, alongside the workflows, so it
 * never waits behind a long workflow run.
 */
function writtenHandler(detect, { afterWrite = null, bookkeeping = null } = {}) {
  return async (event) => {
    const deadline = Date.now() + TRIGGER_BUDGET_MS;
    const before = snapshotData(event.data?.before);
    const after = snapshotData(event.data?.after);
    const docId = event.params.docId;
    const label = event.document || docId;
    const books = bookkeeping
      ? Promise.resolve()
        .then(() => bookkeeping(docId, before, after, event.id || null))
        .catch((err) => console.error(`[automation] bookkeeping failed for ${label}:`, err))
      : null;
    let events = [];
    try {
      // Deleted records (opportunity_deleted) carry the last known data.
      const record = after ? { id: docId, ...after } : before ? { id: docId, ...before } : null;
      events = detect(docId, before, after).map((e) => ({ ...e, record }));
    } catch (err) {
      console.error(`[automation] could not read the change to ${label}:`, err);
    }
    if (events.length) {
      try {
        await processEvents(events, event.id, { deadline });
      } catch (err) {
        console.error(`[automation] workflows failed for ${label}:`, err);
      }
      try {
        // My Staff > Notification Settings for the assigned team member.
        await require("./staffNotify").notifyStaff(events);
      } catch (err) {
        console.error(`[automation] staff notifications failed for ${label}:`, err);
      }
    }
    if (afterWrite) {
      try {
        await afterWrite(docId, before, after);
      } catch (err) {
        console.error(`[automation] follow-up job failed for ${label}:`, err);
      }
    }
    if (books) await books;
  };
}

/**
 * Report roll-ups (reporting/report.js applyWrite): contacts, calls / messages and appointments are counted as they are
 * written, so the Reporting pages read totals instead of every record. Records that add nothing return at once; the
 * event id makes a redelivered event count once.
 */
const rollup = (kind) => (docId, before, after, eventId = null) => require("../reporting/report").applyWrite(require("../lib/admin").db, kind, before, after, { eventId });

/** Runs bookkeeping jobs side by side: one failing never stops the others (the first failure is rethrown, logged). */
async function allJobs(jobs) {
  const results = await Promise.allSettled(jobs.map((job) => Promise.resolve().then(job)));
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}

/** New contacts: roll-ups plus a "Contact created" entry on their timeline (lib/contactCreated.js), whoever made them. */
async function contactBookkeeping(docId, before, after, eventId = null) {
  const { db: adminDb } = require("../lib/admin");
  const jobs = [() => rollup("Contact")(docId, before, after, eventId)];
  if (!before && after) jobs.push(() => require("../lib/contactCreated").logContactCreated(adminDb, docId, before, after));
  await allJobs(jobs);
}

/**
 * The contact's "Last Activity" (lib/lastActivity.js: last_activity_at / last_activity_type), next to the roll-ups.
 * `apply` is applyActivityWrite / applyAppointmentWrite / applyDealWrite; writes that are not activity return at once.
 */
const withLastActivity = (apply, books = null) => (docId, before, after, eventId = null) => allJobs([
  ...(books ? [() => books(docId, before, after, eventId)] : []),
  () => require("../lib/lastActivity")[apply](require("../lib/admin").db, before, after),
]);

/** Deals: say so when the loop guard stops a chain of workflow-made changes. */
function logDealHopLimit(docId, before, after) {
  if (after && engine.isAutomationWrite(before, after) && engine.automationHops(after) >= engine.MAX_AUTOMATION_HOPS) {
    console.warn(`[automation] Deal ${docId}: ${engine.automationHops(after)} workflow changes in a row - not triggering more workflows (loop guard).`);
  }
}

/** The Contact / Deal handlers (exported for tests). */
const writeHandlers = {
  Contact: writtenHandler(engine.detectContactEvents, {
    afterWrite: (id, before, after) => require("./opportunityJobs").syncContactToDeals(id, before, after),
    bookkeeping: contactBookkeeping,
  }),
  // Deals created / moved / won / lost by a person count as the contact's activity (bulk moves, the API and imports
  // write no Activity of their own); the contact's opportunity_value / opportunity_stage / pipeline follow its deals.
  Deal: writtenHandler(engine.detectDealEvents, {
    afterWrite: logDealHopLimit,
    bookkeeping: withLastActivity("applyDealWrite", (id, before, after) => require("./opportunityJobs").syncDealToContact(id, before, after)),
  }),
};

const automationOnContactWrite = onDocumentWritten(options("Contact/{docId}"), writeHandlers.Contact);
const automationOnDealWrite = onDocumentWritten(options("Deal/{docId}"), writeHandlers.Deal);
/** Appointments: a reschedule / cancellation re-checks the runs whose Wait counts from this appointment. */
function retargetAppointmentWaits(docId, before, after) {
  return require("./runner").retargetAppointmentWaits(docId, before, after);
}

writeHandlers.Appointment = writtenHandler(engine.detectAppointmentEvents, {
  afterWrite: retargetAppointmentWaits,
  bookkeeping: withLastActivity("applyAppointmentWrite", rollup("Appointment")),
});
const automationOnAppointmentWrite = onDocumentWritten(options("Appointment/{docId}"), writeHandlers.Appointment);

// Clicks recorded by the trackLink endpoint ("Trigger Link Clicked").
const automationOnLinkClick = onDocumentWritten(options("TriggerLinkClick/{docId}"), writtenHandler(engine.detectLinkClickEvents));

// Activity covers inbound messages, notes and tasks (created / completed), so it is watched on every write. A task's
// "Task due reminder" docs follow its due date / status (sweeps.syncTaskReminders; returns at once for non-tasks).
// New messages, calls, notes, tasks, bookings, forms... also move their contact's last_activity_at forward.
writeHandlers.Activity = writtenHandler(engine.detectActivityEvents, {
  afterWrite: (id, before, after) => require("./sweeps").syncTaskReminders(id, before, after),
  bookkeeping: withLastActivity("applyActivityWrite", rollup("Activity")),
});
const automationOnActivityWrite = onDocumentWritten(options("Activity/{docId}"), writeHandlers.Activity);

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { requireActiveUser, requireAccountAccess, requireString, requirePermission, assertStaffCan, loadSubAccount } = require("../lib/guard");
const { db } = require("../lib/admin");
const { runTest, resumeDueRuns, manualEnroll } = require("./runner");
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const crypto = require("node:crypto");
const { enforceRateLimit } = require("../lib/rateLimit");

/**
 * Callable allowing a sub-account user to test-run an automation against a
 * selected contact. Validates tenant access for both the automation and contact.
 *   dry_run: true -> nothing is sent or written: returns { dry_run: true, plan: [{ stepId, type, outcome, detail, ... }] }
 *                    (conditions evaluated, waits computed, messages rendered for that contact).
 */
const testWorkflow = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  // A test run really sends the workflow's messages: My Staff > Automation > "Create and edit workflows" (viewers never).
  assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "automation", "edit_workflows", "test workflows", await loadSubAccount(accountId));
  const automationId = requireString(request.data?.automationId, "automationId");
  const contactId = requireString(request.data?.contactId, "contactId");
  const dryRun = request.data?.dry_run === true || request.data?.dryRun === true;

  const autoSnap = await db.collection("Automation").doc(automationId).get();
  if (!autoSnap.exists) throw new HttpsError("not-found", "Automation workflow not found.");
  const automation = { id: autoSnap.id, ...autoSnap.data() };
  if (automation.sub_account_id !== accountId) {
    throw new HttpsError("permission-denied", "Automation does not belong to this sub-account.");
  }

  const contactSnap = await db.collection("Contact").doc(contactId).get();
  if (!contactSnap.exists) throw new HttpsError("not-found", "Contact not found.");
  const contact = { id: contactSnap.id, ...contactSnap.data() };
  if (contact.sub_account_id !== accountId) {
    throw new HttpsError("permission-denied", "Contact does not belong to this sub-account.");
  }

  const subSnap = await db.collection("SubAccount").doc(accountId).get();
  const subAccount = subSnap.exists ? { id: subSnap.id, ...subSnap.data() } : null;

  if (dryRun) {
    try {
      const plan = await require("./runner").previewWorkflow(automation, contact, subAccount);
      return { success: true, dry_run: true, plan };
    } catch (err) {
      throw new HttpsError("failed-precondition", err.message || "This workflow cannot be tested.");
    }
  }

  const runId = `test_${Date.now()}_${automationId}`;
  let steps;
  try {
    steps = await runTest(automation, contact, subAccount, runId);
  } catch (err) {
    throw new HttpsError("failed-precondition", err.message || "This workflow cannot be tested.");
  }
  const real = steps.filter((s) => s.status === "success" || s.status === "failed");
  const ok = real.filter((s) => s.status === "success").length;
  const status = !real.length ? "skipped" : ok === real.length ? "success" : ok === 0 ? "failed" : "partial";

  await db.collection("AutomationRun").doc(runId).set({
    sub_account_id: accountId,
    automation_id: automationId,
    automation_name: automation.name || "",
    trigger_type: "manual_test",
    trigger_payload: {},
    contact_id: contactId,
    contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.email || contactId,
    status,
    steps,
    current_node_id: null,
    resume_at: null,
    is_test: true,
    created_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
    expires_at: require("./runner").ttlDate(),
  });

  return { success: true, status, steps, runId };
});

// ---- Wait-step resume (every minute) ---------------------------------------

// First the team's notification emails waiting to go out (lib/notifyEmail.js, at most ~50 s) side by side with the
// time-based triggers (scheduler, task due reminders, legacy task completions, new reviews - sweeps.js, at most ~60 s;
// their runs are queued), then the resume worker loops over due runs for up to ~480 s (5 at a time,
// each claimed in a transaction), see runner.resumeDueRuns.
const automationResumeWaiting = onSchedule(
  { schedule: "every 1 minutes", timeoutSeconds: 540, memory: "512MiB", secrets: MAILBOX_SECRETS, retryCount: 0 },
  async () => {
    const [sweeps, mail] = await Promise.all([
      require("./sweeps").runMinuteSweeps().catch((err) => { console.error("[automation] minute sweeps failed:", err); return null; }),
      require("../lib/notifyEmail").flushNotificationEmails({ deadline: Date.now() + 50000 }),
    ]);
    if (mail.emails || mail.failed) console.log("[automation] notification emails:", mail);
    if (sweeps && Object.values(sweeps).some((r) => r && (r.fired || r.enrolled))) console.log("[automation] minute sweeps:", sweeps);
    const result = await resumeDueRuns({ batchSize: 100 });
    if (result.resumed || result.stale) console.log("[automation] resume sweep:", result);
  }
);

// ---- Daily: birthday reminder + stale opportunities --------------------------
// (One schedule for both: the project is near its Cloud Run CPU quota, so no new function. The schedule itself is
// unchanged: birthday runs are QUEUED for 9:00 in each sub-account's own time zone and started by the resume worker.)

const SWEEP_BUDGET_MS = 480000;

const automationBirthdays = onSchedule(
  { schedule: "every day 04:00", timeZone: "Etc/UTC", timeoutSeconds: 540, memory: "512MiB", secrets: MAILBOX_SECRETS, retryCount: 0 },
  async () => {
    const deadline = Date.now() + SWEEP_BUDGET_MS;
    try {
      const result = await runBirthdayReminders({ deadline });
      if (result.queued) console.log("[automation] birthday sweep:", result);
    } catch (err) {
      console.error("[automation] birthday sweep failed:", err);
    }
    try {
      const result = await require("./opportunityJobs").sweepStaleOpportunities({ deadline });
      if (result.fired) console.log("[automation] stale opportunity sweep:", result);
    } catch (err) {
      console.error("[automation] stale opportunity sweep failed:", err);
    }
    // Invoice overdue + task reminder back-fill (sweeps.js; never throws).
    const daily = await require("./sweeps").runDailySweeps({ deadline });
    if (Object.values(daily).some((r) => r && (r.fired || r.set))) console.log("[automation] daily sweeps:", daily);
    // Documents & Contracts: expiry, automatic reminders, invoices still to create (functions/src/documents/sweep.js).
    try {
      const docs = await require("../documents/service").getService().sweep({ deadline });
      if (docs.expired || docs.reminded || docs.invoices || docs.errors.length) console.log("[documents] daily sweep:", docs);
    } catch (err) {
      console.error("[documents] daily sweep failed:", err);
    }
  }
);

/** Local time at which birthday workflows start by default, in each sub-account's time zone. */
const BIRTHDAY_HOUR = 9;
const CONTACT_PAGE = 500;

/** Every contact of a sub-account, page by page (document-id cursor), only the fields the sweep needs. */
async function* contactPages(subId, pageSize = CONTACT_PAGE, fields = ["date_of_birth", "sub_account_id"]) {
  let last = null;
  for (;;) {
    let q = db.collection("Contact").where("sub_account_id", "==", subId).orderBy("__name__").limit(pageSize);
    if (typeof q.select === "function") q = q.select(...fields);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (!snap.docs.length) return;
    yield snap.docs;
    if (snap.docs.length < pageSize) return;
    last = snap.docs[snap.docs.length - 1];
  }
}

/** Published workflows with a trigger of `type`, grouped by sub-account: Map<subId, [{ automation, trigger }]>. */
async function dateTriggersBySub(types) {
  const bySub = new Map();
  for (const type of types) {
    const snap = await db.collection("Automation").where("status", "==", "active").where("trigger_types", "array-contains", type).get();
    for (const d of snap.docs) {
      const a = { id: d.id, ...d.data() };
      if (!a.sub_account_id || a.deleted_at) continue;
      for (const trigger of engine.getTriggers(a).filter((t) => t.type === type)) {
        if (!bySub.has(a.sub_account_id)) bySub.set(a.sub_account_id, []);
        bySub.get(a.sub_account_id).push({ automation: a, trigger });
      }
    }
  }
  return bySub;
}

/**
 * Daily date reminders, queued for their local time of day in each sub-account's time zone (default 9:00):
 *   birthday_reminder     the contact's birthday, or config.days_before days before it (0-30)
 *   custom_date_reminder  a contact date field (config.field: date_of_birth / custom_fields.<id>), config.offset_days
 *                         days before / after it (config.direction), at config.time; config.every_year repeats it
 *                         yearly (default: yes for date of birth only)
 * For each trigger, the local dates whose time of day falls in the next day (from 2 h ago, so a slow run never misses
 * one) are checked. One enrollment per contact per trigger per occasion (birthdays: per year; run id
 * birthday_<year>_<contact> for on-the-day birthdays, as before). Returns { subAccounts, queued }.
 */
async function runBirthdayReminders({ now = Date.now(), deadline = null } = {}) {
  const T = engine.TRIGGER_TYPES;
  const bySub = await dateTriggersBySub([T.BIRTHDAY_REMINDER, T.CUSTOM_DATE_REMINDER]);
  let queued = 0;
  for (const [subId, entries] of bySub) {
    const sub = await loadSubAccount(subId).catch(() => null);
    const tz = engine.validTimeZone(sub?.timezone) ? sub.timezone : "UTC";
    const plans = entries.map((e) => {
      const cfg = e.trigger.config || {};
      const birthday = e.trigger.type === T.BIRTHDAY_REMINDER;
      const { hour, minute } = engine.parseTimeOfDay(cfg.time, `${BIRTHDAY_HOUR}:00`);
      const daysBefore = Math.max(0, Math.min(Math.floor(Number(cfg.days_before) || 0), 30));
      return {
        ...e, birthday, daysBefore,
        field: birthday ? "date_of_birth" : String(cfg.field || "").replace(/^contact\./, ""),
        everyYear: birthday || engine.reminderEveryYear(cfg),
        slots: engine.localTimesInRange(tz, now - 2 * 3600000, now + 24 * 3600000, hour, minute),
      };
    }).filter((p) => p.slots.length && p.field);
    if (!plans.length) continue;
    const fields = plans.some((p) => p.field.startsWith("custom_fields.")) ? ["date_of_birth", "custom_fields", "sub_account_id"] : ["date_of_birth", "sub_account_id"];
    for await (const docs of contactPages(subId, CONTACT_PAGE, fields)) {
      for (const c of docs) {
        const contact = c.data();
        for (const plan of plans) {
          const value = engine.contactDateValue(contact, plan.field);
          if (value === undefined || value === null || value === "") continue;
          for (const slot of plan.slots) {
            const target = plan.birthday ? engine.addDaysYmd(slot.date, plan.daysBefore) : engine.dateReminderTarget(slot.date, plan.trigger.config || {});
            if (!engine.dateMatchesTarget(value, target, { everyYear: plan.everyYear, timeZone: tz })) continue;
            const year = Number(String(target).slice(0, 4));
            const payload = plan.birthday
              ? { trigger_id: plan.trigger.id, year, date: target, days_before: plan.daysBefore }
              : { trigger_id: plan.trigger.id, field: plan.field, date: target, offset_days: Math.floor(Number(plan.trigger.config?.offset_days) || 0), direction: plan.trigger.config?.direction === "after" ? "after" : "before" };
            const type = plan.birthday ? T.BIRTHDAY_REMINDER : T.CUSTOM_DATE_REMINDER;
            const eventId = plan.birthday
              ? (plan.daysBefore ? `birthday_${year}_d${plan.daysBefore}_${c.id}` : `birthday_${year}_${c.id}`)
              : `datereminder_${String(plan.trigger.id).replace(/[^A-Za-z0-9_-]/g, "")}_${target}_${c.id}`;
            const queueAt = new Date(Math.max(slot.at, now)).toISOString();
            const res = await processEvents([{ subAccountId: subId, contactId: c.id, collection: "Contact", type, payload }], eventId, { onlyAutomationId: plan.automation.id, queueAt, deadline }).catch((err) => {
              console.error(`[automation] date reminder failed for ${plan.automation.id}/${c.id}:`, err);
              return [];
            });
            queued += res.length;
          }
        }
      }
    }
  }
  return { subAccounts: bySub.size, queued };
}

// ---- Inbound webhook -------------------------------------------------------

const WEBHOOK_RATE_LIMIT_PER_MINUTE = 120;

function pick(body, ...keys) {
  for (const k of keys) {
    const v = body[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
  }
  return "";
}

function timingSafeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Affiliate attribution: a webhook / form post that carries `ref`, `affiliate_code` or `referral_code`
 * is credited to that affiliate - but only if the code belongs to an active affiliate of THIS sub-account.
 */
async function resolveAffiliateCode(subAccountId, body) {
  const code = pick(body, "affiliate_code", "referral_code", "ref").toUpperCase();
  if (!code || code.length > 40) return null;
  const snap = await db.collection("Affiliate").where("sub_account_id", "==", subAccountId).where("code", "==", code).limit(1).get();
  if (snap.empty) return null;
  return snap.docs[0].data().status === "paused" ? null : code;
}

/** Map a posted payload to Contact fields. Unknown keys are ignored. */
function contactFromPayload(body) {
  let first = pick(body, "first_name", "firstName", "first name");
  let last = pick(body, "last_name", "lastName", "last name");
  const full = pick(body, "name", "full_name", "fullName");
  if (!first && full) {
    const parts = full.split(/\s+/);
    first = parts.shift() || "";
    last = last || parts.join(" ");
  }
  const tagsRaw = body.tags;
  const tags = Array.isArray(tagsRaw) ? tagsRaw : typeof tagsRaw === "string" ? tagsRaw.split(",") : [];
  return {
    first_name: first,
    last_name: last,
    email: pick(body, "email", "email_address").toLowerCase(),
    phone: pick(body, "phone", "phone_number", "mobile"),
    company: pick(body, "company", "company_name", "organization"),
    source: pick(body, "source", "lead_source"),
    tags: engine.normalizeTags(tags),
  };
}

/**
 * Is `secret` the workflow's inbound-webhook secret? The secret lives server-side in AutomationSecret/{workflowId}
 * (getWorkflowWebhookUrl creates / rotates it; browsers can't read it). Workflows whose secret was never moved there
 * keep their old URL (secret stored in the trigger config) until it is rotated.
 */
async function webhookSecretMatches(automation, secret) {
  const hasTrigger = engine.getTriggers(automation).some((t) => t.type === engine.TRIGGER_TYPES.INBOUND_WEBHOOK);
  if (!hasTrigger) return false;
  const stored = await db.collection("AutomationSecret").doc(automation.id).get();
  if (stored.exists && stored.data().secret) {
    return stored.data().sub_account_id === automation.sub_account_id && timingSafeEqual(stored.data().secret, secret);
  }
  return engine.getTriggers(automation).some((t) => t.type === engine.TRIGGER_TYPES.INBOUND_WEBHOOK && t.config?.webhook_secret && timingSafeEqual(t.config.webhook_secret, secret));
}

/** The sub-account's default country code (Settings → Phone), for phone numbers posted without one. */
async function defaultCountryCode(subId) {
  try {
    const cred = await require("../lib/credentialsStore").getTwilioCredDoc(subId);
    return String(cred?.default_country_code || "91");
  } catch {
    return "91";
  }
}

/** An existing contact of THIS sub-account with this phone number, however it was typed ("+1 555-123", "555123", ...). */
async function findContactByPhone(subId, phone, countryCode) {
  const { getPhoneSearchCandidates } = require("../lib/guard");
  const candidates = getPhoneSearchCandidates(phone, countryCode).slice(0, 30);
  if (!candidates.length) return null;
  const q = await db.collection("Contact").where("sub_account_id", "==", subId).where("phone", "in", candidates).limit(1).get();
  return q.empty ? null : q.docs[0];
}

/**
 *   POST https://<region>-<project>.cloudfunctions.net/automationWebhook/<workflowId>/<secret>
 *
 * Adds (or updates) a contact in the workflow's sub-account from the posted
 * JSON / form fields and enrolls it in that workflow. The URL comes from the getWorkflowWebhookUrl callable
 * (which can also rotate it).
 */
async function automationWebhookHandler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
  const [workflowId, secret] = String(req.path || "").split("/").filter(Boolean);
  if (!workflowId || !secret) return res.status(404).json({ error: "Unknown webhook URL." });
  const deadline = Date.now() + 35000; // the endpoint has 60 s; longer workflows continue in the background

  try {
    const snap = await db.collection("Automation").doc(workflowId).get();
    const automation = snap.exists ? { id: snap.id, ...snap.data() } : null;
    if (!automation || !(await webhookSecretMatches(automation, secret))) return res.status(404).json({ error: "Unknown webhook URL." }); // same answer for bad id and bad secret
    if (automation.status !== "active" || automation.deleted_at) return res.status(409).json({ error: "This workflow is not published." });
    const subId = automation.sub_account_id;
    if (!subId) return res.status(409).json({ error: "Workflow has no sub-account." });

    await enforceRateLimit("webhook", subId, WEBHOOK_RATE_LIMIT_PER_MINUTE);

    const body = req.body && typeof req.body === "object" ? req.body : {};
    // The trigger's field mapping (builder: "Map posted fields"): payload keys -> contact fields / custom fields,
    // each "overwrite" or "only if empty", plus an optional external id used to find the contact.
    const hookCfg = engine.getTriggers(automation).find((t) => t.type === engine.TRIGGER_TYPES.INBOUND_WEBHOOK)?.config || {};
    const mapped = engine.mapWebhookFields(body, hookCfg.mapping, hookCfg.match_key ? { key: hookCfg.match_key, field: hookCfg.match_field } : null);
    const fields = contactFromPayload(body);
    for (const m of mapped.values) {
      if (m.field === "email") fields.email = String(m.value).toLowerCase();
      else if (m.field === "phone") fields.phone = String(m.value);
    }
    if (!fields.email && !fields.phone && !mapped.matchValue) {
      return res.status(400).json({ error: "Send at least an email or phone (or the mapped external id) so the contact can be found or created." });
    }
    // Phone numbers are stored in international format (+<country><number>), like everywhere else in the CRM.
    const countryCode = fields.phone ? await defaultCountryCode(subId) : "91";
    if (fields.phone) {
      const { normalizePhoneNumber } = require("../lib/guard");
      const normalized = normalizePhoneNumber(fields.phone, countryCode);
      if (!normalized && !fields.email && !mapped.matchValue) return res.status(400).json({ error: `"${fields.phone}" is not a valid phone number.` });
      fields.phone = normalized || "";
    }

    // Find an existing contact in THIS sub-account by the mapped external id, then email, then phone (any spelling).
    let existing = null;
    if (mapped.matchValue) {
      const q = await db.collection("Contact").where("sub_account_id", "==", subId).where(mapped.matchField, "==", mapped.matchValue).limit(1).get();
      if (!q.empty) existing = q.docs[0];
    }
    if (!existing && fields.email) {
      const q = await db.collection("Contact").where("sub_account_id", "==", subId).where("email", "==", fields.email).limit(1).get();
      if (!q.empty) existing = q.docs[0];
    }
    if (!existing && fields.phone) existing = await findContactByPhone(subId, fields.phone, countryCode);
    if (!existing && !fields.email && !fields.phone && !mapped.matchValue) {
      return res.status(400).json({ error: "Send at least an email or phone so a contact can be created." });
    }

    const referredBy = await resolveAffiliateCode(subId, body);
    // Mapped values: standard fields / custom fields / tags (the external id is stored in its field too).
    const mappedValues = [...mapped.values.filter((m) => m.field !== "email" && m.field !== "phone")];
    if (mapped.matchValue && !mappedValues.some((m) => m.field === mapped.matchField)) mappedValues.push({ field: mapped.matchField, value: mapped.matchValue, mode: "if_empty" });
    const currentValue = (doc, field) => (field.startsWith("custom_fields.") ? (doc.custom_fields || {})[field.slice(14)] : doc[field]);
    const isBlank = (v) => v === undefined || v === null || String(v).trim() === "";
    let contactId;
    if (existing) {
      contactId = existing.id;
      const current = existing.data();
      const update = {};
      if (referredBy && !current.referred_by) update.referred_by = referredBy; // the first referrer keeps the credit
      for (const k of ["first_name", "last_name", "email", "phone", "company", "source"]) {
        if (fields[k] && !current[k]) update[k] = fields[k]; // fill blanks, never overwrite
      }
      let tags = [...(current.tags || []), ...fields.tags];
      for (const m of mappedValues) {
        if (m.field === "tags") { tags = [...tags, ...m.value]; continue; }
        if (m.mode === "if_empty" && !isBlank(currentValue(current, m.field))) continue;
        update[m.field] = m.value; // "custom_fields.<id>" is a field path, so other custom fields are kept
      }
      const merged = engine.normalizeTags(tags);
      if (merged.length !== engine.normalizeTags(current.tags).length) update.tags = merged;
      if (Object.keys(update).length) await existing.ref.update(update);
    } else {
      const doc = { ...fields };
      const custom = {};
      for (const m of mappedValues) {
        if (m.field === "tags") doc.tags = engine.normalizeTags([...(doc.tags || []), ...m.value]);
        else if (m.field.startsWith("custom_fields.")) custom[m.field.slice(14)] = m.value;
        else doc[m.field] = m.value;
      }
      const created = await db.collection("Contact").add({
        ...doc,
        ...(Object.keys(custom).length ? { custom_fields: custom } : {}),
        status: "lead",
        source: doc.source || "Inbound webhook",
        ...(referredBy ? { referred_by: referredBy } : {}),
        sub_account_id: subId,
        created_date: new Date().toISOString(),
      });
      contactId = created.id;
    }

    const contact = { id: contactId, ...(await db.collection("Contact").doc(contactId).get()).data() };
    const eventId = `webhook_${crypto.randomUUID()}`;
    // The posted body is kept on the run (size-limited) for {{trigger.body.*}} merge tags.
    const kept = engine.sanitizeWebhookBody(body);
    const results = await processEvents(
      [{ subAccountId: subId, contactId, collection: "Contact", type: engine.TRIGGER_TYPES.INBOUND_WEBHOOK, payload: { fields: Object.keys(body).slice(0, 50), ...(kept ? { body: kept } : {}) }, record: contact }],
      eventId,
      { onlyAutomationId: automation.id, deadline }
    );
    return res.status(200).json({ success: true, contact_id: contactId, created: !existing, enrolled: results.length > 0 });
  } catch (err) {
    if (err?.code === "resource-exhausted") return res.status(429).json({ error: "Too many requests." });
    console.error("[automationWebhook] failed:", err);
    return res.status(500).json({ error: "Webhook failed." });
  }
}
const automationWebhook = onRequest({ cors: true, secrets: MAILBOX_SECRETS, timeoutSeconds: 60 }, automationWebhookHandler);

/**
 * "Remove from workflow" in Enrollment history: takes a waiting contact out of
 * the workflow. Only parked (waiting) enrollments can be stopped - a run that is
 * mid-step finishes on its own.
 */
const stopWorkflowEnrollment = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "automation", "edit_workflows", "manage workflow enrollments", await loadSubAccount(accountId));
  const runId = requireString(request.data?.runId, "runId");

  const ref = db.collection("AutomationRun").doc(runId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Enrollment not found.");
  const run = snap.data();
  if (run.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Enrollment does not belong to this sub-account.");
  // stopRun re-checks "waiting" inside a transaction, counts the stop once and releases the enrollment lock.
  const who = caller.profile?.display_name || caller.profile?.email || "a team member";
  const stopped = run.status === "waiting" && await require("./runner").stopRun(ref, run, `Removed from the workflow manually by ${who}.`);
  if (!stopped) throw new HttpsError("failed-precondition", "Only contacts waiting in the workflow can be removed (this one just moved on or already finished).");
  // Audit log: "Contact Removed from Workflow" by this person.
  await require("../audit/events").workflowEnrollment({
    accountId, actor: caller, removed: true, request,
    automation: { id: run.automation_id || null, name: run.automation_name || "" },
    contact: { id: run.contact_id || null, name: run.contact_name || "" },
  });
  return { success: true };
});

/**
 * "Add to workflow" from Contacts, Opportunities, an import, Conversations or the API. Enrols the selected contacts
 * into ONE published workflow of this sub-account. Every contact is re-checked on the server (must exist in this
 * sub-account); contacts already in the workflow (or blocked by "allow re-entry: off") are reported as skipped instead
 * of being enrolled twice. The runs are only QUEUED (resume_at now): the call returns right away with the counts and
 * the resume worker starts them within a minute. `source` labels the enrollment history ("Added from Contacts", ...).
 */
const MAX_BULK_ENROLL = 500;
const ENROLL_SOURCES = new Set(["contacts", "pipeline", "import", "conversations", "builder", "api"]);
const enrollContactsInWorkflow = onCall({ secrets: MAILBOX_SECRETS, timeoutSeconds: 540, memory: "512MiB" }, async (request) => {
  await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "contacts", "edit");
  // Enrolling sends the workflow's messages: My Staff > Automation > "Create and edit workflows" too (viewers never).
  assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "automation", "edit_workflows", "add contacts to workflows", await loadSubAccount(accountId));
  const automationId = requireString(request.data?.automationId, "automationId");
  const rawSource = String(request.data?.source || "").trim().toLowerCase();
  const source = ENROLL_SOURCES.has(rawSource) ? rawSource : "api";
  const ids = Array.from(new Set((Array.isArray(request.data?.contactIds) ? request.data.contactIds : []).map(String).filter(Boolean)));
  if (!ids.length) throw new HttpsError("invalid-argument", "Select at least one contact.");
  if (ids.length > MAX_BULK_ENROLL) throw new HttpsError("invalid-argument", `You can add at most ${MAX_BULK_ENROLL} contacts to a workflow at once.`);

  const autoSnap = await db.collection("Automation").doc(automationId).get();
  if (!autoSnap.exists) throw new HttpsError("not-found", "Workflow not found.");
  const automation = { id: autoSnap.id, ...autoSnap.data() };
  if (automation.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Workflow does not belong to this sub-account.");
  if (automation.deleted_at || automation.status !== "active") throw new HttpsError("failed-precondition", "Publish the workflow before adding contacts to it.");
  try {
    if (!engine.compileProgram(engine.getSteps(automation)).startId) throw new Error("It has no steps yet.");
  } catch (err) {
    throw new HttpsError("failed-precondition", `This workflow can't run: ${err.message} Open it in the builder and fix the steps first.`);
  }

  const subSnap = await db.collection("SubAccount").doc(accountId).get();
  const subAccount = subSnap.exists ? { id: subSnap.id, ...subSnap.data() } : null;

  const batchId = `bulk_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const result = { enrolled: 0, queued: 0, skipped: 0, notFound: 0, failed: 0, batchId, source, workflowName: automation.name || "" };
  for (let i = 0; i < ids.length; i += 20) {
    const snaps = await Promise.all(ids.slice(i, i + 20).map((id) => db.collection("Contact").doc(id).get()));
    await Promise.all(snaps.map(async (snap) => {
      const contact = snap.exists && snap.data().sub_account_id === accountId ? { id: snap.id, ...snap.data() } : null;
      if (!contact) { result.notFound++; return; }
      try {
        const status = await manualEnroll(automation, contact, subAccount, { batchId, by: caller.uid || "", source, queue: true, stats: false });
        if (status) result.enrolled++; else result.skipped++;
        // Audit log: "Contact Added to Workflow" by this person.
        if (status) await require("../audit/events").workflowEnrollment({ accountId, agencyId: subAccount?.agency_id || null, actor: caller, automation, contact, request });
      } catch (err) {
        console.error(`[automation] bulk enroll ${contact.id} -> ${automation.id} failed:`, err);
        result.failed++;
      }
    }));
  }
  result.queued = result.enrolled;
  // One counter update for the whole batch (hundreds of increments on one doc would contend).
  if (result.enrolled) await require("./runner").bumpStats(automation.id, { enrolled_total: result.enrolled, enrolled_active: result.enrolled });
  return { success: true, ...result };
});

module.exports = {
  automationOnContactWrite,
  automationOnDealWrite,
  automationOnAppointmentWrite,
  automationOnActivityWrite,
  automationOnLinkClick,
  testWorkflow,
  automationResumeWaiting,
  automationBirthdays,
  automationWebhook,
  stopWorkflowEnrollment,
  enrollContactsInWorkflow,
  resolveAffiliateCode,
  writtenHandler,
  writeHandlers,
  runBirthdayReminders,
  webhookSecretMatches,
  handlers: { automationWebhook: automationWebhookHandler },
  contactFromPayload,
};

