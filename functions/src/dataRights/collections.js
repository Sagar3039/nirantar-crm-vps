/**
 * Where every Firestore collection stands for data rights: what a workspace export contains, what it leaves out
 * (and why), and what is not workspace data at all.
 *
 * Every collection named in firestore.rules or in billing/lifecycle.js TENANT_COLLECTIONS must appear in exactly one
 * list below: functions/test/data-rights-collections.test.js fails otherwise, so a new collection cannot be added
 * without deciding whether customers get it in their export and whether a purge deletes it.
 */

/**
 * Exported: one "<Collection>.ndjson" per entry, every document whose sub_account_id is the workspace.
 *   key:    the field naming the workspace when it is not sub_account_id (must match lifecycle.js tenantKeys)
 *   byId:   also the document whose id IS the workspace id (one-per-workspace settings docs)
 *   only:   (data) => boolean, keep just these documents
 *   sub:    subcollections exported alongside, as "<Collection>.<sub>.ndjson"
 */
const EXPORT_COLLECTIONS = [
  // Contacts and CRM
  { name: "Contact" }, { name: "Company" }, { name: "Deal" }, { name: "Opportunity" }, { name: "Pipeline" },
  { name: "OpportunityView", only: (d) => d.shared === true }, // personal saved filters stay with their owner
  { name: "Task" }, { name: "Tag" }, { name: "TagCategory" }, { name: "CustomField" }, { name: "CustomValue" },
  { name: "SmartList" }, { name: "Activity" }, { name: "Document" }, { name: "DocumentTemplate" }, { name: "DocumentEvent" },
  // Conversations and calls
  { name: "Conversation" }, { name: "Message" }, { name: "ConversationState" }, { name: "ScheduledMessage" },
  { name: "Snippet" }, { name: "SnippetFolder" }, { name: "ChatWidget" }, { name: "ChatSession", sub: ["messages"] },
  { name: "AIAgent" }, { name: "AISuggestion" }, { name: "AIUsage" }, { name: "CallRecording" },
  { name: "DltRegistry" }, { name: "DltTemplate" }, // India SMS: DLT entity ID, sender headers, approved templates
  // Calendars
  { name: "BookingCalendar" }, { name: "CalendarGroup" }, { name: "CalendarPreferences" }, { name: "CalendarSchedule" },
  { name: "CalendarServiceMenu" }, { name: "CalendarRoom" }, { name: "CalendarEquipment" }, { name: "Appointment" },
  // Marketing
  { name: "Campaign" }, { name: "CampaignRecipient" }, { name: "BulkAction" }, { name: "BulkActionBatch" }, { name: "EmailTemplate" },
  { name: "SmsTemplate" }, { name: "WhatsAppTemplate" }, { name: "TriggerLink" }, { name: "TriggerLinkClick" }, { name: "CountdownTimer" },
  { name: "Affiliate" }, { name: "AdCampaign" }, { name: "BrandSettings", byId: true },
  // Social Planner (functions/src/social): connected accounts (names / status, no tokens), posts with their results,
  // Evergreen categories, RSS feeds. The encrypted sign-ins are in SocialCredential and are never exported.
  { name: "SocialAccount" }, { name: "SocialPost" }, { name: "SocialCategory" }, { name: "SocialRssFeed" },
  // Automation
  { name: "Automation" }, { name: "AutomationVersion" }, { name: "AutomationRun" },
  // Sites, forms, media library
  { name: "Site" }, { name: "SitePage" }, { name: "SiteSlug" }, { name: "SiteDomain" }, { name: "UrlRedirect" },
  { name: "Form" }, { name: "FormSubmission" }, { name: "MediaFile" }, { name: "MediaFolder" }, { name: "Folder" },
  // Facebook & Instagram Lead Ads: each lead form's field mapping, and the log of leads received (no answers: those
  // are on the contact and its activity). Page tokens live in MetaConnection and are never exported.
  { name: "LeadAdsForm" }, { name: "LeadAdsLead" },
  // Reputation
  { name: "Review" }, { name: "ReviewRequest" }, { name: "ReputationSettings", byId: true },
  // Memberships
  { name: "Course" }, { name: "CourseModule" }, { name: "Lesson" }, { name: "Offer" }, { name: "Member" },
  { name: "MemberAccess" }, { name: "LessonProgress" }, { name: "Membership" },
  // Payments taken by the workspace. The Payments module keys its documents by account_id (billing/payments.js).
  { name: "PayProduct", key: "account_id" }, { name: "PayInvoice", key: "account_id" }, { name: "PayLink", key: "account_id" },
  { name: "PayTransaction", key: "account_id" }, { name: "PaySubscription", key: "account_id" },
  { name: "PayEstimate", key: "account_id" }, { name: "PayCoupon", key: "account_id" },
  { name: "PayCreditNote", key: "account_id" }, // credit notes against the workspace's invoices (GST records)
  { name: "PaySettings", key: "account_id", byId: true },
  { name: "Payment" }, { name: "SaasSubscription" },
  // History. RecycleBin: deleted contacts kept for 30 days (functions/src/recycleBin) - still the customer's data.
  { name: "VersionSnapshot" }, { name: "AuditLog" }, { name: "RecycleBin" },
];

/** Workspace-scoped collections that are deliberately NOT exported. The reason is printed in the export's manifest. */
const EXCLUDED_COLLECTIONS = {
  // Credentials: never leave the server, whoever asks.
  TwilioCredentials: "Phone provider credentials (secret).",
  EmailSettings: "Email provider API key (secret).",
  EmailDomain: "Sending-domain ownership tokens (secret).",
  OAuthConnections: "Each person's connected Gmail / Outlook mailbox tokens (secret, personal).",
  CalendarConnections: "Each person's connected calendar tokens and API keys (secret, personal).",
  MediaConnection: "Each person's connected Google Drive / Canva tokens for Media Storage imports (secret, personal).",
  AutomationSecret: "Inbound-webhook secrets of workflows (secret).",
  SubAccountInvitations: "Open invitation links (each link is a way in).",
  EmailReplyRoute: "Reply-to routing tokens for inbound email (secret).",
  PayConnectState: "One-time Stripe connection tokens (secret).",
  SmsProviderConfig: "SMS provider choice with the MSG91 auth key and delivery-report token (secret).",
  WhatsAppConnection: "WhatsApp Business Platform access token and number connection (secret).",
  SocialCredential: "Encrypted sign-ins (access / refresh tokens, Bluesky app passwords) of the connected social accounts (secret).",
  SocialOAuthState: "One-time social account sign-in states (secret, 15 minutes).",
  SocialPending: "Social sign-ins waiting for a choice of pages (encrypted tokens, 30 minutes).",
  SocialInvite: "Client invite links for connecting social accounts (each link is a way in).",
  // Private to one person.
  QuickNote: "Personal scratchpad notes, private to each team member.",
  Notification: "Each person's own bell notifications.",
  NotificationEmail: "Each person's notification emails waiting to go out (removed 14 days later; the text goes as soon as it is sent).",
  AccessRequest: "Requests for access between team members.",
  // support/service.js. Deleted with the person's login (support/erasure.js) or with the workspace.
  SupportRequest: "Each person's own requests to Nirantar support, private to them.",
  SupportMessage: "The messages of each person's own requests to Nirantar support, private to them.",
  // Internal bookkeeping with no customer content.
  AutomationLock: "Internal workflow enrollment locks.",
  AutomationState: "Internal workflow step counters.",
  AutomationSchedule: "Internal workflow wake-up timers.",
  CallRecordingMarker: "Internal call-recording webhook receipts.",
  SendgridEvent: "Internal email-event receipts.",
  EmailDailyStats: "Internal daily counts of emails sent, bounced and reported as spam (the emails themselves are in CampaignRecipient).",
  CampaignDispatch: "Internal note of who is sending a campaign, kept only while it is being sent.",
  SiteVisit: "Internal page-view dedupe markers.",
  // Also holds Stripe events waiting for their subscription (billing/payments.js parkEvent): Stripe ids, amounts and
  // periods only (no customer details), cleared when applied or after 7 days.
  PayWebhookEvent: "Internal payment-webhook receipts.",
  BookingSlotLock: "Internal booking slot locks.",
  SmsQueue: "Promotional SMS waiting for the 10:00-21:00 IST window (each message is also in the Activity export).",
  SmsMessageLog: "Internal MSG91 delivery-report receipts (template used and status of each SMS).",
  WhatsAppThread: "Internal WhatsApp 24-hour reply window markers (time of each customer's last message).",
  SocialRssItem: "Internal RSS feed markers (which feed items already became posts; the posts are in the SocialPost export).",
  // Daily counts only (contacts by source / status, calls, messages, appointments), recomputed from the records above.
  ReportRollup: "Internal report totals, worked out from the exported contacts, activity and appointments.",
  CustomSchemaLock: "Internal locks that keep custom field and custom value names unique (the records are in CustomField / CustomValue).",
  BulkActionChunk: "Internal work lists of server bulk jobs (the contact ids still to process); the job itself is in BulkAction.",
  AccountExport: "Records of data exports like this one.",
  AuditExport: "Records of audit log CSV exports (the entries themselves are in AuditLog; the files expire after 7 days).",
};

/** Not workspace data: platform or agency level, or keyed by person. Never part of a workspace export. */
const NOT_WORKSPACE_DATA = [
  "Agency", "Users", "User", "SubAccount", // the workspace's own profile and team are exported as _workspace / _team
  "SystemSettings", "System", "AccountSnapshot", "ApiKey", "SaasPlan",
  // Suggestions board (agency/ideas.js): shared by every company, so it belongs to no workspace. When a login is deleted
  // its posts and comments become anonymous and its votes are deleted (agency/ideasErasure.js).
  "Idea", "IdeaVote", "IdeaComment", "IdeaNote", "IdeaTag",
  "BillingAccount", "BillingPaymentMethod", "BillingInvoice", "WalletTransaction", "BillingUsage", "BillingEvent",
  "BillingWebhookEvent", "BillingDispute", "BillingConfig", "BillingProviderOrder", "BillingLock", "UsageEvent",
  "BillingAdjustment", "SaasSignup", "FoundingClaim",
  "BillingNotice", "BillingReconciliation", // billing e-mail idempotency records, reconciliation reports: ids and counts only
  "BillingCreditNote", "TaxDocCounter", // platform / agency credit notes and GST document-number counters (billing/gst.js)
  "OAuthStates", "CalendarSecrets", "RateLimits", "TenantLock", "MemberClaim", "SubAccountCreateLock",
  "LoginCode", // email sign-in codes: salted hashes keyed by a hash of the address (no address, no code), gone within the hour
  "AccountDeletionRequest",
  "PushDevice", // a person's browsers that get push notifications (FCM tokens), keyed by user; removed with their login
  "messages", // ChatSession/{id}/messages, exported with ChatSession
];

/**
 * Exported collections a purge keeps on purpose (everything else exported is deleted by billing/lifecycle.js).
 * AuditLog is the record of who did what, including the deletion itself.
 */
const KEPT_AFTER_PURGE = { AuditLog: "Security audit trail, kept as the record of the deletion." };

/** One-per-workspace documents whose id is the workspace id (deleted by id on purge as well as by sub_account_id). */
const DOC_PER_WORKSPACE = EXPORT_COLLECTIONS.filter((c) => c.byId).map((c) => c.name);

const exportNames = () => EXPORT_COLLECTIONS.map((c) => c.name);

module.exports = { EXPORT_COLLECTIONS, EXCLUDED_COLLECTIONS, NOT_WORKSPACE_DATA, KEPT_AFTER_PURGE, DOC_PER_WORKSPACE, exportNames };
