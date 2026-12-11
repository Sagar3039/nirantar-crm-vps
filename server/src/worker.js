/**
 * Worker process (a second container from the same image: `node src/worker.js`): the outbox worker (events ->
 * handlers) and the job runner (imports, bulk actions, Recycle Bin and tag jobs, src/jobs/runner.js).
 */
import pg from "pg";
import { poolOptions } from "./db/poolOptions.js";
import { createWorker } from "./events/worker.js";
import { defaultHandlers, housekeeping } from "./events/handlers.js";
import { createJobRunner } from "./jobs/runner.js";
import { workflowHandlers } from "./workflows/handler.js";
import { createWorkflowScheduler } from "./workflows/scheduler.js";
import { JOB_HANDLERS } from "./jobs/handlers.js";
import { hubspotImportHandler } from "./hubspot/job.js";
import { loadConfig } from "./config.js";
import { createConversationsContext } from "./conversations/context.js";
import { CONVERSATION_JOB_HANDLERS } from "./conversations/routes.js";
import { conversationsHousekeeping, createScheduledRunner } from "./conversations/scheduler.js";
import { createWorkflowSmsService } from "./conversations/workflowSms.js";
import { registerWorkflowService, workflowServices } from "./workflows/services.js";
import { formNotifyHandler } from "./events/formNotify.js";
import { scoreHandler } from "./scoring/index.js";
import { startLeadAdsSweep } from "./routes/intake.js";
import { startLeadAdsImportSweep } from "./leadAds/api.js";
import { startCalendarWorker } from "./calendars/index.js";
import { startEmailWorker } from "./email/register.js";
import { createConversationEmailSender } from "./records/conversationEmail.js";
import { startBillingWorker } from "./billing/register.js";
import { membershipEventHandlers } from "./memberships/handlers.js";
import { MEMBERSHIP_JOB_HANDLERS } from "./memberships/jobs.js";
import { pruneSiteVisits, startDomainSweep } from "./sites/repo.js";
import { sitesConfig } from "./sites/config.js";
import { promises as dnsPromises } from "node:dns";
import { adminEventHandlers, startAdminWorker } from "./admin/register.js";
import { startAppsWorker } from "./apps/register.js";
import { startHeartbeat } from "./ops/status.js";
import { messagingJobHandlers, startMessagingWorker } from "./conversations/messagingRegister.js";
import { startPhoneHealth } from "./phone/health.js";
import { startSupportMailWorker } from "./support/index.js";
import { startSupportDeskWorker } from "./support/deskApi.js";
import { pruneExports } from "./jobs/contactParityHandlers.js";
import { startLastActivityBackfill } from "./ops/lastActivityBackfill.js";
import { startPushWorker } from "./push/index.js";
import { startWatchdog } from "./ops/watchdog.js";
import { createSesTransport } from "./email/transport.js";
import { startPlatformEventsWorker } from "./platformEvents/worker.js";
import { errorTracker, installCrashHandler } from "./ops/errorTracking.js";

// GlitchTip when SENTRY_DSN is set (src/ops/errorTracking.js): crashes, and failed job chunks below.
const tracker = errorTracker();
installCrashHandler(tracker, { label: "worker" });

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Missing DATABASE_URL");
  process.exit(1);
}
const pool = new pg.Pool(poolOptions("worker", { connectionString: url, max: 5 })); // timeouts: src/db/poolOptions.js
const connect = async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  return c;
};
// Calendars: reminders, Google / Outlook push + pull (src/calendars/index.js).
const calendarWorker = startCalendarWorker({ pool, config: loadConfig(), log: (m) => console.warn(m) });
const appsWorker = startAppsWorker(pool, { config: loadConfig(), log: (m) => console.warn(m) }); // documents, ... (src/apps/register.js)
const worker = createWorker({ pool, handlers: [...defaultHandlers(), formNotifyHandler(), scoreHandler(), ...workflowHandlers({ log: (m) => console.warn(`[workflows] ${m}`) }), ...calendarWorker.handlers, ...appsWorker.handlers, ...membershipEventHandlers({ log: (m) => console.warn(`[memberships] ${m}`) }), ...adminEventHandlers()], log: (m) => console.warn(`[worker] ${m}`) });
await worker.start({ connect });
// Conversations context shared by the scheduled sender, bulk SMS / WhatsApp and the workflow SMS / WhatsApp steps (same sender rules).
const conversationsCx = createConversationsContext({ pool, config: loadConfig() });
const jobs = createJobRunner({ pool, handlers: { ...JOB_HANDLERS, hubspot_import: hubspotImportHandler(loadConfig()), ...CONVERSATION_JOB_HANDLERS, ...MEMBERSHIP_JOB_HANDLERS, ...messagingJobHandlers(conversationsCx, { config: loadConfig(), log: (m) => console.warn(m) }) }, slots: Number(process.env.JOB_RUNNER_SLOTS) || 2, log: (m) => { console.warn(`[jobs] ${m}`); if (/ failed/.test(m)) tracker.captureMessage(`[jobs] ${m}`, "error", { tags: { process: "worker" } }); } }); // fair scheduling: src/jobs/runner.js
await jobs.start({ connect });
registerWorkflowService("sms", createWorkflowSmsService(conversationsCx));
// Email (campaigns, bulk email, staff notification emails); registers the workflow "email" / "templates" services first.
const email = await startEmailWorker({ pool, connect, log: (m) => console.warn(`[email] ${m}`) });
const workflows = createWorkflowScheduler({ pool, services: workflowServices(), log: (m) => console.warn(`[workflows] ${m}`) });
await workflows.start({ connect });
// Conversations: "Schedule send" messages (src/conversations/scheduler.js).
const scheduled = createScheduledRunner({ cx: conversationsCx, sendEmail: createConversationEmailSender({ pool, email: email.cx.email, files: email.cx.files, mailbox: email.cx.mailboxMail, inbound: email.cx.inbound }), log: (m) => console.warn(`[scheduled] ${m}`) });
// Phone System: hourly webhook check + repair of the numbers of sub-accounts on PostgreSQL (src/phone/health.js).
const phoneHealth = startPhoneHealth(conversationsCx, { log: (m) => console.warn(m) });
scheduled.start();
const leadAds = startLeadAdsSweep(pool, { log: (m) => console.warn(`[lead-ads] ${m}`) });
const leadAdsImports = startLeadAdsImportSweep(pool, { config: loadConfig(), log: (m) => console.warn(m) }); // past-lead imports nobody waits for (src/leadAds/api.js)
const messaging = startMessagingWorker(conversationsCx, { config: loadConfig(), log: (m) => console.warn(m) }); // MSG91 queue, recordings sweep, text recovery, domain checks
const admin = startAdminWorker(pool, { log: (m) => console.warn(m), config: loadConfig() }); // audit retention, report roll-ups, export cleanup
const billing = startBillingWorker(pool, { config: loadConfig(), log: (m) => console.warn(m) }); // billing / payments sweeps + notices (+ the account deletion sweep)
const supportMail = startSupportMailWorker(pool, { config: loadConfig(), log: (m) => console.warn(m) }); // support / suggestion notification e-mails
const supportDesk = startSupportDeskWorker(pool, { config: loadConfig(), log: (m) => console.warn(m) }); // support desk: auto-assign, SLA alerts, escalation timers, auto-close
const push = startPushWorker(pool, { log: (m) => console.warn(m) }); // new bell entries -> the owner's browsers (Web Push / VAPID, src/push)
// Platform events: System workflows (events -> email / bell / pop-up / highlight), broadcasts, invitation + trial sweeps (src/platformEvents).
const platformEvents = await startPlatformEventsWorker(pool, { config: loadConfig(), connect, log: (m) => console.warn(m) });

// Sites: custom domains re-verified every 15 minutes (pending until their DNS points here; verified ones once a day).
const domainSweep = startDomainSweep(pool, { resolver: dnsPromises, targets: sitesConfig().domainTargets, log: (m) => console.warn(`[sites] ${m}`) });

// "Last activity" is communication only: recompute existing contacts once after the deploy that changed the rule
// (resumable, 5,000 contacts per chunk; LAST_ACTIVITY_BACKFILL=off skips it; src/ops/lastActivityBackfill.js).
startLastActivityBackfill(pool, { log: (m) => console.warn(m) });

// Production watchdog: daily invariant checks on the last 48 h of rows, one summary e-mail a day to ALERT_EMAIL when a
// check fails (src/ops/watchdog.js, docs/vps/RELEASE_GATE.md). WATCHDOG=off disables it.
const watchdog = startWatchdog(pool, { transport: createSesTransport({ ...process.env, SES_CONFIGURATION_SET: "" }), log: (m) => console.warn(m) });

// Heartbeat (worker_heartbeats): deploy/vps/health.sh alerts when it is older than 2 minutes; GET /v1/admin/status shows it.
const stopHeartbeat = startHeartbeat(pool, process.env.WORKER_NAME || "worker", { log: (m) => console.warn(`[worker] ${m}`) });

const HOUR = 60 * 60 * 1000;
const tidy = () => Promise.all([housekeeping(pool), conversationsHousekeeping(pool), pruneSiteVisits(pool).then((n) => ({ siteVisitsPruned: n })), pruneExports(pool).then((n) => ({ contactExportPartsPruned: n }))])
  .then((r) => console.log("[worker] housekeeping", Object.assign({}, ...r))).catch((e) => console.warn("[worker] housekeeping failed", e.message));
const tidyTimer = setInterval(tidy, HOUR);
tidy();

const shutdown = async () => {
  clearInterval(tidyTimer);
  domainSweep.stop();
  watchdog.stop();
  stopHeartbeat();
  await workflows.stop();
  await email.stop();
  await scheduled.stop();
  leadAds.stop();
  leadAdsImports.stop();
  phoneHealth.stop();
  calendarWorker.stop();
  billing.stop();
  supportMail.stop();
  supportDesk.stop();
  push.stop();
  await platformEvents.stop();
  messaging.stop();
  admin.stop();
  appsWorker.stop();
  await jobs.stop();
  await worker.stop();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
