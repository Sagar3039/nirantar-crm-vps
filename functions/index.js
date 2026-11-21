/**
 * Cloud Functions entry point.
 *
 * Every channel (Voice, SMS, WhatsApp, Email) runs through Twilio /
 * Twilio SendGrid. All secrets live only in Firestore docs this file's
 * Admin SDK access can read, and in the SENDGRID_API_KEY secret (see
 * email.js). Firestore rules deny direct client access to the
 * TwilioCredentials and EmailSettings collections - the client can only
 * reach them through the callable functions exported below.
 */

// "/v2/options", not "/v2": the barrel also loads every trigger provider nobody here uses, on each cold start.
const { setGlobalOptions } = require("firebase-functions/v2/options");
setGlobalOptions({
  maxInstances: 2, // regional Cloud Run CPU quota is shared by ~177 functions; hot paths get more below (HOT_FUNCTIONS)
  memory: "256MiB",
  cpu: "gcf_gen1",
  concurrency: 1,
  cors: true,
  // App Check for every callable, off unless APPCHECK_ENFORCE=true (src/lib/appCheck.js, DEPLOY.md). Must stay
  // before the first require below: each onCall reads it when its module loads.
  ...require("./src/lib/appCheck").appCheckGlobalOptions(),
});

const email = require("./src/email");
const mailbox = require("./src/mailbox");
const authUsers = require("./src/auth");
const agencies = require("./src/agencies");
const twilioCredentials = require("./src/twilioCredentials");
const twilioNumbers = require("./src/twilioNumbers");
const twilioMessaging = require("./src/twilioMessaging");
const twilioVoice = require("./src/twilioVoice");
const voiceWebhooks = require("./src/voiceWebhooks");
const marketing = require("./src/marketing");
const tracking = require("./src/tracking");
const bulk = require("./src/bulkMessaging");
const recordings = require("./src/recordings");
const smsWebhooks = require("./src/smsWebhooks");
const otp = require("./src/otp");
const automation = require("./src/automation/triggers");
const subAccountTriggers = require("./src/subAccountTriggers");
const billingApi = require("./src/billing/api");
const snapshots = require("./src/snapshots");
const calendarSync = require("./src/calendarSync");
const calendarBooking = require("./src/calendarBooking");
const accessRequests = require("./src/access/requestAccess");

module.exports = {
  // OTP Authentication (Twilio Verify)
  authConfig: otp.authConfig, // public: is SMS set up? does the app still need its first admin?
  sendOtp: otp.sendOtp,
  verifyOtp: otp.verifyOtp,
  linkPhoneNumber: otp.linkPhoneNumber,
  authOtpSend: otp.authOtpSend,
  authOtpVerify: otp.authOtpVerify,

  // Access control / staff accounts
  bootstrapFirstAdmin: authUsers.bootstrapFirstAdmin,
  ensureUserProfile: authUsers.ensureUserProfile,
  listUsers: authUsers.listUsers,
  setUserStatus: authUsers.setUserStatus,
  listSubAccountStaff: authUsers.listSubAccountStaff,
  inviteSubAccountStaff: authUsers.inviteSubAccountStaff,
  resendStaffInvite: authUsers.resendStaffInvite,
  requestPasswordReset: authUsers.requestPasswordReset, // branded "forgot password" email (System Emails)
  createSubAccountInvite: authUsers.createSubAccountInvite,
  getSubAccountInvite: authUsers.getSubAccountInvite,
  acceptSubAccountInvite: authUsers.acceptSubAccountInvite,
  listSubAccountInvites: authUsers.listSubAccountInvites,
  revokeSubAccountInvite: authUsers.revokeSubAccountInvite,
  assignSubAccountOwner: authUsers.assignSubAccountOwner,
  updateSubAccountStaff: authUsers.updateSubAccountStaff,
  assignSubAccountStaff: authUsers.assignSubAccountStaff,
  removeSubAccountStaff: authUsers.removeSubAccountStaff,
  repairTenantData: authUsers.repairTenantData,
  addTeamMember: authUsers.addTeamMember,
  subAccountOnWrite: subAccountTriggers.subAccountOnWrite,
  // "Ask for access" on locked screens (src/lib/accessRequests.js): AccessRequest docs + bell notifications.
  requestAccess: accessRequests.requestAccess,
  resolveAccessRequest: accessRequests.resolveAccessRequest,

  // Agencies (Platform Admin manages agencies; Agency Owner manages their own)
  listAgencies: agencies.listAgencies,
  createAgency: agencies.createAgency,
  updateAgency: agencies.updateAgency,
  deleteAgency: agencies.deleteAgency,

  // Public Twilio webhooks (HTTP, not callable - Twilio itself calls these).
  // Configure these URLs in the Twilio Console after deploy - see DEPLOY.md.
  voiceOutbound: voiceWebhooks.voiceOutbound,
  outboundCallStatus: voiceWebhooks.outboundCallStatus, // finalizes outbound call Activity (duration/outcome)
  voiceInbound: voiceWebhooks.voiceInbound,
  voicemailGreeting: voiceWebhooks.voicemailGreeting,
  voicemailRecorded: voiceWebhooks.voicemailRecorded,
  recordingStatus: recordings.recordingStatus, // keeps CallRecording docs in sync with Twilio
  recordingNotice: recordings.recordingNotice, // "this call may be recorded" whisper TwiML
  smsInbound: smsWebhooks.smsInbound, // also the WhatsApp inbound webhook
  smsStatusCallback: smsWebhooks.smsStatusCallback, // real delivery status (queued/sent/delivered/failed)

  // Email (Twilio SendGrid)
  sendEmail: email.sendEmail,
  saveEmailSettings: email.saveEmailSettings,
  getEmailStatus: email.getEmailStatus,
  validateSendGridKey: email.validateSendGridKey, // "Test Connection" without sending a real email

  // Per-user mailbox synchronization (Gmail API / Microsoft Graph). Emails a
  // user composes are sent FROM their synchronized mailbox via sendEmail.
  startMailboxOAuth: mailbox.startMailboxOAuth,
  listMailboxConnections: mailbox.listMailboxConnections,
  setDefaultMailbox: mailbox.setDefaultMailbox,
  disconnectMailbox: mailbox.disconnectMailbox,
  mailboxOAuthCallback: mailbox.mailboxOAuthCallback, // OAuth redirect URI (Google + Microsoft)

  // Calendar sync (Google two-way, Cal.com + Calendly import). See CALENDAR_SYNC.md.
  startCalendarOAuth: calendarSync.startCalendarOAuth,
  calendarOAuthCallback: calendarSync.calendarOAuthCallback, // Google redirect URI
  connectCalendarApiKey: calendarSync.connectCalendarApiKey,
  listCalendarConnections: calendarSync.listCalendarConnections,
  syncCalendarNow: calendarSync.syncCalendarNow,
  listProviderCalendars: calendarSync.listProviderCalendars,
  updateCalendarSettings: calendarSync.updateCalendarSettings,
  disconnectCalendar: calendarSync.disconnectCalendar,
  appointmentCalendarPush: calendarSync.appointmentCalendarPush,
  calendarSyncScheduled: calendarSync.calendarSyncScheduled,
  getBookingAvailability: calendarBooking.getBookingAvailability,
  createBooking: calendarBooking.createBooking,
  getPublicBookingCalendar: calendarBooking.getPublicBookingCalendar,
  getPublicBookingAvailability: calendarBooking.getPublicBookingAvailability,
  createPublicBooking: calendarBooking.createPublicBooking,

  // Twilio credentials / settings
  getTwilioStatus: twilioCredentials.getTwilioStatus,
  listTwilioStatuses: twilioCredentials.listTwilioStatuses,
  saveTwilioCredentials: twilioCredentials.saveTwilioCredentials,
  reprovisionTwilioVoice: twilioCredentials.reprovisionTwilioVoice,
  deleteTwilioCredentials: twilioCredentials.deleteTwilioCredentials,
  setDefaultCountryCode: twilioCredentials.setDefaultCountryCode,

  // Twilio numbers
  validateTwilioCredentials: twilioNumbers.validateTwilioCredentials,
  getTwilioNumbers: twilioNumbers.getTwilioNumbers,
  assignTwilioNumber: twilioNumbers.assignTwilioNumber,
  unassignTwilioNumber: twilioNumbers.unassignTwilioNumber,
  setDefaultTwilioNumber: twilioNumbers.setDefaultTwilioNumber,
  syncTwilioNumberWebhooks: twilioNumbers.syncTwilioNumberWebhooks,

  // Twilio messaging (SMS + WhatsApp) + voice
  sendSms: twilioMessaging.sendSms, // handles "whatsapp:+..." to/from too; now owns the Activity record

  // India SMS: MSG91 provider + TRAI DLT registry (src/sms/). deliverSms routes MSG91 sub-accounts there.
  smsSettings: require("./src/sms").smsSettings, // provider choice, MSG91 key + test, DLT entity / headers / templates, CSV import
  msg91Webhook: require("./src/sms").msg91Webhook, // MSG91 delivery reports -> message status (URL in Settings → SMS Provider)
  smsQueueDrain: require("./src/sms").smsQueueDrain, // every 5 min: promotional SMS queued for 10:00 IST, late delivery reports
  getTwilioVoiceToken: twilioVoice.getTwilioVoiceToken,
  invoke: twilioVoice.invoke, // in-call control: endCall, blindTransfer, setCallHold, start/pause/resume/stopRecording

  // Call recordings
  recordingAudio: recordings.recordingAudio, // authenticated audio stream (Bearer ID token)
  deleteCallRecording: recordings.deleteCallRecording,
  setRecordingLegalHold: recordings.setRecordingLegalHold, // put one recording on legal hold / release it (admins, audited)
  exportAccountData: require("./src/accountExport").exportAccountData, // full sub-account data export (admins, audited)
  accountExportCleanup: require("./src/accountExport").accountExportCleanup, // hourly: export zips are deleted after 24 hours
  accountDeletion: require("./src/dataRights/api").accountDeletion, // customer-requested deletion: workspace / agency (undo window), staff login
  saveRecordingSettings: recordings.saveRecordingSettings, // recording policy / announcement / retention (admins, audited)
  purgeExpiredRecordings: recordings.purgeExpiredRecordings, // daily retention sweep (opt-in per sub-account)

  // Workflows & Automations
  automationOnContactWrite: automation.automationOnContactWrite,
  automationOnDealWrite: automation.automationOnDealWrite,
  automationOnAppointmentWrite: automation.automationOnAppointmentWrite,
  automationOnActivityWrite: automation.automationOnActivityWrite,
  automationOnLinkClick: automation.automationOnLinkClick,
  testWorkflow: automation.testWorkflow,
  automationResumeWaiting: automation.automationResumeWaiting, // wakes contacts after Wait steps
  automationBirthdays: automation.automationBirthdays,
  stopWorkflowEnrollment: automation.stopWorkflowEnrollment,
  enrollContactsInWorkflow: automation.enrollContactsInWorkflow, // Conversations → bulk "Add to workflow"
  automationWebhook: automation.automationWebhook, // Inbound webhook trigger

  // Marketing
  dispatchCampaign: marketing.dispatchCampaign,
  getCampaignStats: marketing.getCampaignStats,
  sendCampaignTest: marketing.sendCampaignTest,
  startBulkMessage: bulk.startBulkMessage, // Contacts → Bulk SMS / Bulk Email
  sendBulkTestEmail: bulk.sendBulkTestEmail,
  controlBulkAction: bulk.controlBulkAction, // pause / resume / cancel (cancel also for contacts jobs)
  bulkActionScheduler: bulk.bulkActionScheduler, // scheduled + drip sends, contacts jobs, stale browser jobs, audit
  bulkActionOnReady: bulk.bulkActionOnReady, // "send now" and contacts jobs start immediately
  bulkJobs: require("./src/bulkJobs").bulkJobs, // Contacts → bulk delete / tags / field / workflow; audit of browser-run ones
  sendTemplateTest: marketing.sendTemplateTest, // "Send test email" on Email Templates
  campaignScheduler: marketing.campaignScheduler, // sends scheduled campaigns
  trackLink: tracking.trackLink, // Trigger Link redirect + click tracking
  trackOpen: tracking.trackOpen, // email open pixel
  trackClick: tracking.trackClick, // campaign email link clicks
  unsubscribe: tracking.unsubscribe, // unsubscribe page
  countdownTimer: tracking.countdownTimer, // embeddable countdown timer page

  // Billing (provider from BILLING_PROVIDER: razorpay | stripe (legacy) | mock - see billing/providers/registry.js)
  billing: billingApi.billing,
  access: billingApi.access, // plan entitlements (drives menus / route guards)
  createSubAccount: billingApi.createSubAccount, // plan-limited sub-account creation
  subAccountLifecycle: billingApi.subAccountLifecycle, // pause / resume / delete with 24h undo
  lifecycleTick: billingApi.lifecycleTick, // daily purges + deletion reminders
  saas: billingApi.saas,
  payments: billingApi.payments,
  publicPayments: billingApi.publicPayments,
  billingTick: billingApi.billingTick,
  billingUsageSweep: billingApi.billingUsageSweep, // queued usage, roll-ups, auto-recharge retries (every 10 min)
  billingLockMirror: billingApi.billingLockMirror, // Agency / SubAccount billing_locked
  tenantLockOnAgency: require("./src/billing/lockMarkers").tenantLockOnAgency, // TenantLock markers for firestore.rules
  tenantLockOnSubAccount: require("./src/billing/lockMarkers").tenantLockOnSubAccount,
  stripeWebhook: billingApi.stripeWebhook,
  razorpayWebhook: billingApi.razorpayWebhook, // Razorpay payments / refunds / disputes / tokens (us-central1, see DEPLOY.md "Razorpay")
  // Billing e-mails (B12) + nightly reconciliation (B18): react to what the engine writes (src/billing/billingJobs.js)
  billingNoticeOnInvoice: require("./src/billing/billingJobs").billingNoticeOnInvoice, // receipts, failed / approval-needed payments
  billingNoticeOnAccount: require("./src/billing/billingJobs").billingNoticeOnAccount, // canceled / suspended, low wallet balance
  billingNoticeOnEvent: require("./src/billing/billingJobs").billingNoticeOnEvent, // deletion reminders, auto-recharge switched off
  billingNoticeTick: require("./src/billing/billingJobs").billingNoticeTick, // daily: trial ends in 7 / 3 / 1 days
  billingReconcile: require("./src/billing/billingJobs").billingReconcile, // nightly: provider payments vs invoices / wallets

  // Snapshots & Templates
  snapshots: snapshots.snapshots,

  // Facebook & Instagram Lead Ads (src/leadAds). Leads arrive through metaWebhook (Page field `leadgen`).
  leadAds: require("./src/leadAds/api").leadAds, // settings, lead forms + field mapping, status, import, retry
  leadAdsSweep: require("./src/leadAds/api").leadAdsSweep, // every 10 minutes: retries, unfinished leads and imports
  // Push notifications (src/push): this browser's registration (callable, us-west1) and a push for every new bell
  // entry (Firestore trigger on Notification, us-central1). Browser side: VITE_FCM_VAPID_KEY (DEPLOY.md).
  pushDevice: require("./src/push").pushDevice,
  pushOnNotificationWrite: require("./src/push").pushOnNotificationWrite,

  // Observability (public HTTP, us-central1): browser error reports for Cloud Error Reporting, and the uptime check
  reportClientError: require("./src/observability").reportClientError,
  // Deployed as systemHealth, not healthz: Google's front end answers 404 for the reserved path /healthz.
  systemHealth: require("./src/observability").healthz,
};

// ---- Build-wave modules: each file owns its own exports (no edits to this file needed). ----
for (const name of ["crm", "conversations", "calendars", "payments", "growth", "sites", "agency", "documents"]) {
  const mod = require(`./src/wave/${name}`);
  for (const [k, v] of Object.entries(mod)) {
    if (!v || !v.__endpoint) continue; // helpers shared between modules are not Cloud Functions
    if (module.exports[k]) throw new Error(`Duplicate Cloud Function export "${k}" from wave/${name}.js`);
    module.exports[k] = v;
  }
}

require("./src/lib/appCheck").applyAppCheckExemptions(module.exports); // APPCHECK_EXEMPT, only while enforcing

// ---- Instance caps: every function reserves CPU for its max instances against the regional quota, so most stay
// at 2 and only the traffic-facing entry points get 5. (Explicit per-function settings below 5 are kept.)
// Every per-call Twilio voice webhook is here: Twilio waits on them while the call is being set up, and a refused
// (over max instances) request is error 11200 = a dropped call.
const HOT_FUNCTIONS = [
  "smsInbound", "smsStatusCallback", "voiceInbound", "voiceOutbound", "outboundCallStatus", "recordingStatus",
  "recordingNotice", "voicemailGreeting", "voicemailRecorded",
  "trackOpen", "trackClick", "trackLink", "unsubscribe", "submitForm", "sitesPublic", "api",
  "ensureUserProfile", "access", "sendSms", "sendEmail", "paymentsPublic", "getPublicBookingAvailability",
  "createPublicBooking", "getPublicBookingCalendar", "automationOnActivityWrite", "automationOnContactWrite",
  "emailInbound", "sendgridEvents", "authConfig", "metaWebhook", "chatWidgetApi",
  "whatsappWebhook", // WhatsApp Business Platform: inbound messages + delivery statuses for every connected number
];
// Every onRequest function in this app is a public endpoint (Twilio/SendGrid/Stripe webhooks, OAuth callbacks,
// public forms/sites/API). Declare the public invoker explicitly so `firebase deploy` (re)applies the IAM binding
// on update too - not only on first create (a create that fails half-way otherwise leaves it 403 forever).
for (const fn of Object.values(module.exports)) {
  const ep = fn && fn.__endpoint;
  if (ep && ep.httpsTrigger && !ep.httpsTrigger.invoker) ep.httpsTrigger.invoker = ["public"];
}

for (const name of HOT_FUNCTIONS) {
  const ep = module.exports[name] && module.exports[name].__endpoint;
  if (ep && (ep.maxInstances == null || ep.maxInstances < 5)) ep.maxInstances = 5;
}

// ---- Warm instances: only the TwiML endpoints a live call waits on. A cold start there is silence on the line, and
// Twilio drops the call after 15 s. Each entry keeps one idle instance (256 MiB, 1/6 vCPU: about $2.70 a month), so
// keep the list short. Off with WARM_INSTANCES=0 in functions/.env.<project id> (see lib/deployEnv.js), then redeploy
// these functions.
const WARM_FUNCTIONS = [
  "voiceInbound", // every inbound call: the caller hears nothing until this answers with TwiML
  "voiceOutbound", // every dialer call: the agent hears nothing until this answers with TwiML
  "voicemailGreeting", // <Dial action> of an inbound call: an unanswered caller waits on it for the voicemail prompt
  "recordingNotice", // whisper to the person we called, after they pick up (only accounts that record calls)
];
if (require("./src/lib/deployEnv").deployEnv("WARM_INSTANCES") !== "0") {
  for (const name of WARM_FUNCTIONS) {
    const ep = module.exports[name] && module.exports[name].__endpoint;
    if (ep && !(ep.minInstances >= 1)) ep.minInstances = 1; // unset is a ResetValue object, not null
  }
}

// ---- Regions: the Cloud Run CPU quota is per region, so callables and scheduled jobs are spread over us-east1 and
// us-west1 (src/functionRegions.json). us-central1 keeps only what must stay there: webhooks / onRequest endpoints
// and Firestore triggers. The same file drives client routing (src/lib/callable.js) and lib/functionUrl.js.
const FUNCTION_REGIONS = require("./src/functionRegions.json");
const placed = new Map();
for (const [region, names] of Object.entries(FUNCTION_REGIONS)) {
  if (region.startsWith("_")) continue;
  for (const name of names) {
    if (placed.has(name)) throw new Error(`functionRegions.json lists "${name}" under both ${placed.get(name)} and ${region}`);
    placed.set(name, region);
    const fn = module.exports[name];
    if (!fn || !fn.__endpoint) throw new Error(`functionRegions.json lists unknown function "${name}"`);
    const ep = fn.__endpoint;
    const newHttpOk = ep.httpsTrigger && (FUNCTION_REGIONS._http_outside_central || []).includes(name);
    if (!newHttpOk && (ep.httpsTrigger || ep.eventTrigger || ep.blockingTrigger)) throw new Error(`"${name}" must stay in us-central1 (webhook/trigger)`);
    // _transition: true (all moved regions) or a list of regions whose functions also stay in us-central1 while
    // clients on the previous site build still call them there.
    const tr = FUNCTION_REGIONS._transition;
    const keepCentral = tr === true || (Array.isArray(tr) && tr.includes(region));
    ep.region = keepCentral ? ["us-central1", region] : [region];
  }
}

