/**
 * Account lifecycle (GoHighLevel parity) - everything that happens to an agency or a
 * sub-account's DATA when its access changes:
 *
 *   - pausing a sub-account (Manage Client -> Pause): its published workflows go back to draft,
 *     its users are locked out, the agency can still open it.
 *   - deleting a sub-account: scheduled, undoable for 24 hours, then its data is purged.
 *   - pausing an agency: every sub-account's published workflows go to draft.
 *   - a cancelled / unpaid agency: data kept for RETENTION_DAYS (reminders at 60/30/5 days
 *     left), then the agency, its sub-accounts, users and tenant data are deleted.
 *
 * createLifecycle({ db, clock, deleteAuthUser }) -> service. `deleteAuthUser(uid)` removes the
 * Firebase Auth login (injected so tests can run without the Admin SDK).
 *
 * Billing records (BillingInvoice, BillingEvent, WalletTransaction) are KEPT after a purge:
 * they are accounting records, not customer data.
 */
const core = require("./core");
const { eraseUserFromIdeas } = require("../agency/ideasErasure");
const { eraseUserFromSupport } = require("../support/erasure");

/** Every collection whose documents belong to one sub-account through `sub_account_id`. */
const TENANT_COLLECTIONS = [
  "AIAgent", "Activity", "AdCampaign", "Appointment", "Automation", "AutomationLock", "AutomationRun", "AutomationSchedule",
  "AutomationSecret", "AutomationState", "AutomationVersion",
  "BookingCalendar", "BrandSettings", "BulkAction", "CalendarConnections", "CalendarEquipment", "CalendarGroup",
  "CalendarPreferences", "CalendarRoom", "CalendarSchedule", "CalendarServiceMenu", "CallRecording", "Campaign",
  "CampaignRecipient", "Company", "Contact", "Conversation", "CountdownTimer", "CustomField", "CustomValue", "Deal",
  "Document", "EmailDomain", "EmailSettings", "EmailTemplate", "Folder", "MediaFile", "Membership", "Message", "OAuthConnections",
  "Opportunity", "PayInvoice", "PayLink", "PayProduct", "PaySubscription", "PayTransaction", "Payment", "Pipeline",
  "QuickNote", "Review", "Site", "SmartList", "SmsTemplate", "Snippet", "SubAccountInvitations", "Tag", "TagCategory",
  "Task", "TriggerLink", "TriggerLinkClick", "TwilioCredentials", "VersionSnapshot", "SaasSubscription",
  // Added with the data-rights review: these held customer data (or secrets) and were left behind by a purge.
  // dataRights/collections.js classifies every collection; functions/test/data-rights-core.test.js keeps
  // this list, the export and firestore.rules in step.
  "AISuggestion", "AIUsage", "AccessRequest", "AccountExport", "Affiliate", "ChatSession", "ChatWidget", "ConversationState",
  "Course", "CourseModule", "DocumentEvent", "DocumentTemplate", "EmailReplyRoute", "Form", "FormSubmission", "Lesson",
  "LessonProgress", "MediaFolder", "Member", "MemberAccess", "Notification", "NotificationEmail", "Offer", "OpportunityView", "PayCoupon",
  "PayEstimate", "PaySettings", "ReputationSettings", "ReviewRequest", "ScheduledMessage", "SendgridEvent", "SiteDomain",
  "SitePage", "SiteSlug", "SiteVisit", "SnippetFolder", "UrlRedirect",
  // India SMS (functions/src/sms/store.js)
  "SmsProviderConfig", "DltRegistry", "DltTemplate", "SmsQueue", "SmsMessageLog",
  // WhatsApp Business Platform (conversations/whatsapp/store.js): the encrypted token, templates, 24-hour-window markers.
  "WhatsAppConnection", "WhatsAppTemplate", "WhatsAppThread",
  // Facebook & Instagram Lead Ads (functions/src/leadAds/store.js)
  "LeadAdsForm", "LeadAdsLead",
  "PayCreditNote",
  "ReportRollup", // report totals (functions/src/reporting/rollup.js)
  // Server bulk jobs' work lists (functions/src/bulkJobs.js)
  "BulkActionChunk",
  // Deleted contacts kept for 30 days (functions/src/recycleBin)
  "RecycleBin",
  // Audit log CSV export records (functions/src/audit/exports.js); the AuditLog entries themselves are kept (KEPT_AFTER_PURGE)
  "AuditExport",
  // Per-batch counters of drip bulk messages (functions/src/bulkMessaging.js)
  "BulkActionBatch",
  // Media Storage: each person's Google Drive / Canva connection (functions/src/media/service.js)
  "MediaConnection",
  // Social Planner (functions/src/social/store.js): accounts, encrypted sign-ins, posts, categories, feeds, invites
  "SocialAccount", "SocialCredential", "SocialPost", "SocialCategory", "SocialRssFeed", "SocialRssItem",
  "SocialOAuthState", "SocialPending", "SocialInvite",
  // Keeps custom field / custom value names unique (functions/src/customSchema/service.js)
  "CustomSchemaLock",
  // Support requests sent from the sub-account and their threads (functions/src/support); screenshots: storagePrefixes
  "SupportRequest", "SupportMessage",
  // Bulk email guard counters (growth/emailGuard.js) and campaigns being sent (marketing.js)
  "EmailDailyStats", "CampaignDispatch",
];
/**
 * The Payments module (billing/payments.js) stamps its documents with `account_id`, not `sub_account_id`: a purge that
 * only matched sub_account_id left every invoice, transaction and Stripe connection of the sub-account behind.
 */
const ACCOUNT_ID_KEYED = ["PayProduct", "PayInvoice", "PayLink", "PayTransaction", "PaySubscription", "PayEstimate", "PayCoupon", "PaySettings", "PayCreditNote"];
/** The fields that name the owning sub-account in a collection's documents. */
const tenantKeys = (coll) => (ACCOUNT_ID_KEYED.includes(coll) ? ["account_id", "sub_account_id"] : ["sub_account_id"]);
/** One-per-sub-account documents whose id IS the sub-account id (older ones carry no sub_account_id field). */
const DOC_PER_SUB_ACCOUNT = ["BrandSettings", "PaySettings", "ReputationSettings"];
/** Subcollections that must go before their parent document does (Firestore keeps them otherwise). */
const SUBCOLLECTIONS = { ChatSession: ["messages"] };
/** Agency-level collections keyed by `agency_id`. */
const AGENCY_COLLECTIONS = ["AccountSnapshot", "ApiKey", "SaasPlan", "SaasSubscription", "Affiliate", "BrandSettings"];
/** Customer-requested deletions of a whole agency (dataRights/deletion.js writes them; tick() acts on them). */
const DELETION_REQUESTS = "AccountDeletionRequest";
/**
 * Every workspace-scoped collection the data-rights registry (dataRights/collections.js) knows, exported or excluded,
 * plus the purge list, minus what a purge keeps on purpose (the audit log). Used for the agency's own
 * "agency_default:<agencyId>" documents, which can be in any of them.
 */
function registryCollections() {
  const reg = require("../dataRights/collections");
  const names = new Set([...TENANT_COLLECTIONS, ...reg.EXPORT_COLLECTIONS.map((c) => c.name), ...Object.keys(reg.EXCLUDED_COLLECTIONS)]);
  for (const kept of Object.keys(reg.KEPT_AFTER_PURGE)) names.delete(kept);
  return [...names];
}
/** Uploaded files of a sub-account live under these Cloud Storage prefixes (storage.rules). */
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const storagePrefixes = (accountId) => (SAFE_ID.test(String(accountId || "")) ? [`accounts/${accountId}/`, `exports/${accountId}/`, `support/${accountId}/`] : []);

class LifecycleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BillingError"; // surfaced to the browser the same way billing errors are
    this.code = code;
  }
}
const precondition = (msg) => new LifecycleError("failed-precondition", msg);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** Why a sub-account with recordings on legal hold cannot be scheduled for deletion. */
const legalHoldMessage = (n) => `${plural(n, "call recording")} in this workspace ${n === 1 ? "is" : "are"} on legal hold, so it cannot be deleted. Release the hold on each one first (Call Recordings, open the recording, Release Legal Hold).`;

/** Recordings on legal hold survive a sub-account purge (evidence), together with their audio at Twilio. */
const onLegalHold = (data) => Boolean(data && data.legal_hold === true);
const PAGE = 300;
const RECORDING_PAGE = 200;
/** Time for deleting recording audio at Twilio in one run (lifecycleTick has timeoutSeconds 540). */
const RECORDING_PURGE_BUDGET_MS = 400000;
/**
 * A sub-account whose recording audio still can't be deleted this many days after its purge started (Twilio keeps
 * refusing, or the Twilio account that holds it is gone) is finished anyway: the remaining CallRecording docs and the
 * credentials are deleted and a `sub_account.recording_audio_abandoned` event names the Twilio account(s) to clean
 * up by hand. Without this the sub-account (and its Twilio secrets) would be kept forever.
 */
const RECORDING_PURGE_GIVE_UP_DAYS = 30;
const RECORDING_COUNTS = ["media_deleted", "already_gone", "unverified", "failed", "held", "skipped_time_budget"];

/**
 * Twilio keeps call audio until it is deleted there. `purgeRecordingMedia(accountId, docs, { budgetMs })` deletes
 * the audio of these CallRecording docs and returns counts plus `done`: the ids whose audio is gone (default:
 * lib/callRecording.purgeRecordingMediaDocs). Only those docs are deleted here. Injected so tests run without Twilio.
 */
const defaultPurgeRecordingMedia = (accountId, docs, opts = {}) =>
  require("../lib/callRecording").purgeRecordingMediaDocs(accountId, docs, { budgetMs: opts.budgetMs });

/**
 * `purgeFiles(prefix)` deletes every Cloud Storage object under one prefix (hooks.js passes the real bucket; null in
 * tests = no storage). Only ever called with the prefixes of storagePrefixes(), which need a well-formed id.
 */
function createLifecycle({
  db, clock = () => Date.now(), deleteAuthUser = null, purgeRecordingMedia = defaultPurgeRecordingMedia, timer = () => Date.now(),
  purgeFiles = null,
}) {
  const col = (n) => db.collection(n);
  const iso = (ms) => new Date(ms).toISOString();

  async function log(type, agencyId, data = {}) {
    try {
      await col("BillingEvent").add({ type, account_key: agencyId ? `agency_${agencyId}` : null, agency_id: agencyId || null, data, created_at: iso(clock()) });
    } catch (e) {
      console.warn("[lifecycle] event log failed:", e.message);
    }
  }

  /**
   * Deletes every document of `coll` where field == value (except those `keep` returns true for), in pages. Each
   * page starts after the previous one, so documents that are kept (legal hold) never block the ones behind them.
   * Stops before a new page once timer() reaches `deadline`: { deleted, complete: false } (run it again to carry on).
   */
  async function deletePages(coll, field, value, { keep = null, deadline = Infinity } = {}) {
    let deleted = 0;
    let after = null;
    for (;;) {
      if (timer() >= deadline) return { deleted, complete: false };
      let q = col(coll).where(field, "==", value);
      if (after) q = q.startAfter(after);
      const snap = await q.limit(PAGE).get();
      if (snap.empty) break;
      for (const d of snap.docs) {
        if (keep && keep(d.data())) continue;
        await col(coll).doc(d.id).delete();
        deleted++;
      }
      if (snap.docs.length < PAGE) break;
      after = snap.docs[snap.docs.length - 1];
    }
    return { deleted, complete: true };
  }

  async function deleteWhere(coll, field, value, keep = null) {
    return (await deletePages(coll, field, value, { keep })).deleted;
  }

  /**
   * Deletes the sub-account's call audio at Twilio (while its Twilio credentials still exist), then the
   * CallRecording doc of each recording whose audio is gone. Docs whose audio delete failed or ran out of time are
   * KEPT for the next run; recordings on legal hold are kept with their audio. Stops at `deadline` (timer() ms).
   * Returns null when the sub-account has no recordings, else counts, `remaining` (non-held docs left, at least)
   * and `complete` (true = no recording left that isn't on legal hold).
   */
  async function purgeRecordingAudio(accountId, deadline) {
    if (!purgeRecordingMedia) {
      const n = await deleteWhere("CallRecording", "sub_account_id", accountId, onLegalHold);
      return n ? { docs_deleted: n, remaining: 0, complete: true } : null;
    }
    const out = { docs_deleted: 0, remaining: 0, complete: false };
    for (const k of RECORDING_COUNTS) out[k] = 0;
    let seen = 0;
    let toDelete = 0; // docs not on legal hold, among those seen
    let reachedEnd = false;
    let after = null;
    try {
      for (;;) {
        let q = col("CallRecording").where("sub_account_id", "==", accountId);
        if (after) q = q.startAfter(after);
        const snap = await q.limit(RECORDING_PAGE).get();
        if (snap.empty) { reachedEnd = true; break; }
        const left = deadline - timer();
        if (left <= 0) { out.out_of_time = true; break; } // this page and the rest wait for the next run
        const page = new Set();
        for (const d of snap.docs) if (!onLegalHold(d.data())) page.add(d.id);
        seen += snap.docs.length;
        toDelete += page.size;
        const r = (await purgeRecordingMedia(accountId, snap.docs, { budgetMs: left })) || {};
        for (const k of RECORDING_COUNTS) out[k] += Number(r[k]) || 0;
        for (const id of Array.isArray(r.done) ? r.done : []) {
          if (!page.delete(id)) continue; // only this page's docs, never a held one, never twice
          await col("CallRecording").doc(id).delete();
          out.docs_deleted++;
        }
        if (snap.docs.length < RECORDING_PAGE) { reachedEnd = true; break; }
        if (Number(r.skipped_time_budget) > 0) { out.out_of_time = true; break; }
        after = snap.docs[snap.docs.length - 1];
      }
    } catch (e) {
      console.warn(`[lifecycle] ${accountId}: recording audio purge failed:`, e.message);
      out.error = e.message;
    }
    if (seen === 0 && reachedEnd && !out.error) return null;
    out.remaining = toDelete - out.docs_deleted;
    if (!reachedEnd) out.more_not_checked = true;
    out.complete = reachedEnd && !out.error && out.remaining === 0;
    console.log(`[lifecycle] ${accountId}: recording audio purge`, JSON.stringify(out));
    return out;
  }

  /** Gives up on the audio left at Twilio (see RECORDING_PURGE_GIVE_UP_DAYS): its docs go, the event says where. */
  async function abandonRecordingAudio(accountId, agencyId, startedAt) {
    const creds = await col("TwilioCredentials").where("sub_account_id", "==", accountId).limit(20).get();
    const twilioAccounts = Array.from(new Set(creds.docs.map((d) => d.data().account_sid).filter(Boolean)));
    const dropped = await deleteWhere("CallRecording", "sub_account_id", accountId, onLegalHold);
    console.error(
      `[lifecycle] ${accountId}: gave up deleting the Twilio audio of ${dropped} recording(s) after ${RECORDING_PURGE_GIVE_UP_DAYS} days;`,
      `it stays in Twilio account(s) ${twilioAccounts.join(", ") || "(unknown)"}.`
    );
    await log("sub_account.recording_audio_abandoned", agencyId, {
      sub_account: accountId, recordings: dropped, twilio_account_sids: twilioAccounts, purge_started_at: startedAt,
    });
    return dropped;
  }

  /** Deletes `coll/{parent}/{sub}/*` for every parent document of the sub-account (its documents go right after). */
  async function deleteSubcollection(coll, accountId, sub) {
    let total = 0;
    let after = null;
    for (;;) {
      let q = col(coll).where("sub_account_id", "==", accountId);
      if (after) q = q.startAfter(after);
      const parents = await q.limit(PAGE).get();
      if (parents.empty) break;
      for (const p of parents.docs) {
        const parentRef = col(coll).doc(p.id);
        if (typeof parentRef.collection !== "function") return total; // a store without subcollections (tests)
        for (;;) {
          const snap = await parentRef.collection(sub).limit(PAGE).get();
          if (snap.empty) break;
          for (const d of snap.docs) { await parentRef.collection(sub).doc(d.id).delete(); total++; }
          if (snap.docs.length < PAGE) break;
        }
      }
      if (parents.docs.length < PAGE) break;
      after = parents.docs[parents.docs.length - 1];
    }
    return total;
  }

  /** Deletes `coll/{accountId}` unless it says it belongs to a different sub-account. */
  async function deleteOwnDoc(coll, accountId) {
    const snap = await col(coll).doc(accountId).get();
    if (!snap.exists) return 0;
    const owner = snap.data().sub_account_id || snap.data().account_id;
    if (owner && owner !== accountId) return 0;
    await col(coll).doc(accountId).delete();
    return 1;
  }

  /**
   * Uploaded files (media library, contact documents, attachments, site images, export zips). Never throws: a
   * storage failure is logged as `sub_account.files_not_deleted` with the prefixes, for cleaning up by hand.
   */
  async function purgeUploadedFiles(accountId, agencyId) {
    if (!purgeFiles) return null;
    const prefixes = storagePrefixes(accountId);
    const failed = [];
    for (const prefix of prefixes) {
      try {
        await purgeFiles(prefix);
      } catch (e) {
        failed.push(prefix);
        console.error(`[lifecycle] ${accountId}: files under ${prefix} were not deleted:`, e.message);
      }
    }
    if (failed.length) await log("sub_account.files_not_deleted", agencyId, { sub_account: accountId, prefixes: failed });
    return { prefixes: prefixes.length - failed.length, failed: failed.length };
  }

  async function loadSub(accountId) {
    const s = await col("SubAccount").doc(accountId).get();
    return s.exists ? { id: accountId, ...s.data() } : null;
  }

  async function saveSub(sub) {
    const { id, ...rest } = sub;
    await col("SubAccount").doc(id).set(rest);
  }

  // ------------------------------------------------------------ workflows ----
  /** Published workflows -> draft (GHL does NOT republish them automatically on resume). */
  async function draftWorkflows(accountIds, reason) {
    let count = 0;
    for (const accountId of accountIds) {
      const snap = await col("Automation").where("sub_account_id", "==", accountId).limit(1000).get();
      for (const d of snap.docs) {
        const w = d.data();
        if (w.status !== "active") continue;
        await col("Automation").doc(d.id).set({ ...w, status: "draft", drafted_by_lifecycle: reason, drafted_at: iso(clock()) });
        count++;
      }
    }
    return count;
  }

  async function agencySubAccountIds(agencyId) {
    const snap = await col("SubAccount").where("agency_id", "==", agencyId).limit(5000).get();
    return snap.docs.map((d) => d.id);
  }

  // ---------------------------------------------------- sub-account pause ----
  async function pauseSubAccount(accountId, { by = null, reason = "" } = {}) {
    const sub = await loadSub(accountId);
    if (!sub) throw precondition("Sub-account not found.");
    if (sub.lifecycle_status === "pending_deletion") throw precondition("This sub-account is scheduled for deletion.");
    if (sub.lifecycle_status === "paused") return { ok: true, already: true };
    const drafted = await draftWorkflows([accountId], "subaccount_paused");
    Object.assign(sub, { lifecycle_status: "paused", paused_at: iso(clock()), paused_by: by, pause_reason: String(reason || "").slice(0, 300) });
    await saveSub(sub);
    await log("sub_account.paused", sub.agency_id, { sub_account: accountId, workflows_drafted: drafted });
    return { ok: true, workflows_drafted: drafted };
  }

  async function resumeSubAccount(accountId) {
    const sub = await loadSub(accountId);
    if (!sub) throw precondition("Sub-account not found.");
    if (sub.lifecycle_status !== "paused") throw precondition("This sub-account is not paused.");
    Object.assign(sub, { lifecycle_status: "active", paused_at: null, paused_by: null, pause_reason: null });
    await saveSub(sub);
    await log("sub_account.resumed", sub.agency_id, { sub_account: accountId });
    return { ok: true };
  }

  // ------------------------------------------------- sub-account deletion ----
  /**
   * Schedules the deletion of a sub-account. `graceHours`: how long it can be undone (default: the 24 hours of an
   * agency deleting a client account; a request made from inside the sub-account passes core.SELF_DELETION_GRACE_DAYS,
   * so the agency has time to see it). `scope` records who asked: "agency" (an agency owner or platform admin, also
   * the default) or "workspace" (an admin of the sub-account itself); undoSubAccountDeletion lets the workspace undo
   * only its own requests.
   *
   * One transaction on the SubAccount doc: it re-reads the status and checks for recordings on legal hold, so a hold
   * placed at the same moment (setRecordingLegalHold writes the SubAccount doc too) and a deletion schedule can never
   * both succeed.
   */
  async function scheduleSubAccountDeletion(accountId, { by = null, graceHours = core.SUB_ACCOUNT_UNDO_HOURS, scope = "agency" } = {}) {
    const ref = col("SubAccount").doc(accountId);
    const deletionScope = scope === "workspace" ? "workspace" : "agency";
    const res = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw precondition("Sub-account not found.");
      const sub = snap.data();
      if (sub.lifecycle_status === "pending_deletion") return { ok: true, purge_at: sub.purge_at, already: true, agency_id: sub.agency_id };
      const hours = Number(graceHours);
      if (!Number.isFinite(hours) || hours < core.SUB_ACCOUNT_UNDO_HOURS) throw precondition("The undo window cannot be shorter than 24 hours.");
      const held = await tx.get(col("CallRecording").where("sub_account_id", "==", accountId).where("legal_hold", "==", true).limit(500));
      if (held.docs.length) throw precondition(legalHoldMessage(held.docs.length));
      const now = clock();
      const purgeAt = iso(now + hours * 3600000);
      tx.set(ref, {
        ...sub, lifecycle_status: "pending_deletion", previous_lifecycle_status: sub.lifecycle_status || "active",
        deletion_requested_at: iso(now), deletion_requested_by: by, deletion_scope: deletionScope, purge_at: purgeAt,
      });
      return { ok: true, purge_at: purgeAt, agency_id: sub.agency_id };
    });
    const { agency_id: agencyId, ...out } = res;
    if (out.already) return out;
    await draftWorkflows([accountId], "subaccount_deleted");
    await log("sub_account.deletion_scheduled", agencyId, { sub_account: accountId, purge_at: out.purge_at, scope: deletionScope });
    return out;
  }

  /**
   * `agencyWide`: the caller is an owner of the sub-account's agency or a platform admin; they can undo any deletion.
   * Anyone else (an admin of the sub-account) can undo only a deletion the workspace asked for itself. A pending
   * deletion with no scope recorded (scheduled before scopes existed, from the agency Sub-Accounts page) counts as the
   * agency's. Checked on a fresh read, in one transaction with the undo itself.
   */
  async function undoSubAccountDeletion(accountId, { agencyWide = false } = {}) {
    const ref = col("SubAccount").doc(accountId);
    const agencyId = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw precondition("This sub-account was already deleted and cannot be restored.");
      const sub = snap.data();
      if (sub.lifecycle_status !== "pending_deletion") throw precondition("This sub-account is not scheduled for deletion.");
      if (sub.purge_started_at) throw precondition("The deletion has already started and cannot be undone.");
      if (!agencyWide && sub.deletion_scope !== "workspace") {
        throw new LifecycleError("permission-denied", "The agency asked for this deletion, so only the agency owner can undo it.");
      }
      if (Date.parse(sub.purge_at) <= clock()) {
        const hours = Math.round((Date.parse(sub.purge_at) - Date.parse(sub.deletion_requested_at)) / 3600000);
        const label = Number.isFinite(hours) && hours > 24 && hours % 24 === 0 ? `${hours / 24}-day` : "24-hour";
        throw precondition(`The ${label} undo window has passed.`);
      }
      // P7-5: a sub-account waiting out its undo window does not count against the plan (a replacement can be
      // created meanwhile), so restoring it is a new sub-account as far as the plan limit goes. Checked against the
      // live count in this transaction, under the same per-agency lock createSubAccount takes, so an undo and a
      // create running at the same time cannot both get under the limit.
      const lockRef = sub.agency_id ? col("SubAccountCreateLock").doc(sub.agency_id) : null;
      if (sub.agency_id) {
        await tx.get(lockRef);
        const bill = await tx.get(col("BillingAccount").doc(`agency_${sub.agency_id}`));
        const access = bill.exists ? core.accessFor(bill.data(), clock()) : null;
        const limit = access?.limits?.sub_accounts;
        if (limit !== undefined && limit !== -1) {
          const subs = await tx.get(col("SubAccount").where("agency_id", "==", sub.agency_id).limit(5000));
          const live = subs.docs.filter((d) => d.id !== accountId && d.data().lifecycle_status !== "pending_deletion").length;
          if (live + 1 > limit) {
            throw new LifecycleError("resource-exhausted", `Your ${access.plan_name || "current"} plan includes ${plural(limit, "sub-account")} and you already have ${live}. Delete another sub-account or upgrade your plan before restoring this one.`);
          }
        }
        tx.set(lockRef, { agency_id: sub.agency_id, updated_at: iso(clock()) });
      }
      tx.set(ref, {
        ...sub, lifecycle_status: sub.previous_lifecycle_status === "paused" ? "paused" : "active",
        previous_lifecycle_status: null, deletion_requested_at: null, deletion_requested_by: null, deletion_scope: null, purge_at: null,
      });
      return sub.agency_id || null;
    });
    await log("sub_account.deletion_undone", agencyId, { sub_account: accountId });
    return { ok: true };
  }

  // ---------------------------------------------------------------- purge ----
  /**
   * Deletes the documents of every tenant collection that name `key` as their sub-account (sub_account_id, or
   * account_id for the Payments collections), except CallRecording (purgeRecordingAudio handles those) and, while
   * `keepTwilio`, TwilioCredentials. Stops at `deadline`: { docs, complete: false } means run it again.
   */
  async function purgeTenantDocs(key, collections, { keepTwilio = false, deadline = Infinity } = {}) {
    let docs = 0;
    for (const c of collections) {
      if (c === "CallRecording") continue; // purgeRecordingAudio: only after their audio is gone
      if (c === "TwilioCredentials" && keepTwilio) continue; // still needed to delete the audio left at Twilio
      if (timer() >= deadline) return { docs, complete: false };
      for (const sub of SUBCOLLECTIONS[c] || []) docs += await deleteSubcollection(c, key, sub);
      for (const field of tenantKeys(c)) {
        const r = await deletePages(c, field, key, { deadline });
        docs += r.deleted;
        if (!r.complete) return { docs, complete: false };
      }
    }
    return { docs, complete: true };
  }

  /**
   * Permanently deletes one sub-account and everything in it. The call audio at Twilio goes first; while some of it
   * could not be deleted yet (Twilio error) the sub-account doc stays "pending_deletion" together with those
   * CallRecording docs and its TwilioCredentials, and the next lifecycleTick carries on (everything else is already
   * gone). When `deadline` (timer() ms) is reached first - a very large sub-account, or a run that is out of time - it
   * stops where it is and is likewise left "pending_deletion" for the next lifecycleTick, which carries on from there.
   * Returns { ok, complete, documents, out_of_time? }.
   */
  async function purgeSubAccount(accountId, { deadline = timer() + RECORDING_PURGE_BUDGET_MS } = {}) {
    const sub = await loadSub(accountId);
    const agencyId = sub?.agency_id || null;
    const nowIso = iso(clock());
    const startedAt = sub?.purge_started_at || nowIso;
    // Said before anything goes: the Recycle Bin does not keep the contacts a purge deletes (recycleBin/service.js
    // capture skips a workspace with purge_started_at).
    if (sub && !sub.purge_started_at) await saveSub({ ...sub, purge_started_at: startedAt });
    // Before any document goes: the media purge needs the CallRecording docs and the TwilioCredentials.
    let recordingAudio = await purgeRecordingAudio(accountId, deadline);
    if (recordingAudio && !recordingAudio.complete && clock() - Date.parse(startedAt) >= RECORDING_PURGE_GIVE_UP_DAYS * core.DAY) {
      const abandoned = await abandonRecordingAudio(accountId, agencyId, startedAt);
      recordingAudio = { ...recordingAudio, abandoned, complete: true };
    }
    const audioDone = !recordingAudio || recordingAudio.complete;
    const tenant = await purgeTenantDocs(accountId, TENANT_COLLECTIONS, { keepTwilio: !audioDone, deadline });
    let docs = (recordingAudio?.docs_deleted || 0) + tenant.docs;
    if (!tenant.complete) {
      // Out of time: the rest (and the sub-account doc) waits for the next lifecycleTick.
      if (sub) {
        await saveSub({
          ...sub, lifecycle_status: "pending_deletion", purge_at: sub.purge_at || nowIso, purge_started_at: startedAt,
          purge_pending: "out_of_time", purge_last_run_at: nowIso,
        });
      } else {
        console.warn(`[lifecycle] ${accountId}: no SubAccount doc to resume the purge from.`);
      }
      await log("sub_account.purge_pending", agencyId, { sub_account: accountId, documents: docs, out_of_time: true, ...(recordingAudio ? { recording_audio: recordingAudio } : {}) });
      return { ok: true, complete: false, documents: docs, out_of_time: true };
    }
    for (const c of DOC_PER_SUB_ACCOUNT) docs += await deleteOwnDoc(c, accountId);
    const files = await purgeUploadedFiles(accountId, agencyId);
    // Users: drop the assignment - every member, whichever agency is their own (one person can hold roles in several).
    {
      const users = await col("Users").where("assigned_subaccounts", "array-contains", accountId).limit(5000).get();
      for (const d of users.docs) {
        const u = d.data();
        const assigned = Array.isArray(u.assigned_subaccounts) ? u.assigned_subaccounts : [];
        if (!assigned.includes(accountId)) continue;
        const rest = assigned.filter((x) => x !== accountId);
        const access = { ...(u.subaccount_access || {}) };
        delete access[accountId];
        await col("Users").doc(d.id).set({ ...u, assigned_subaccounts: rest, subaccount_access: access, updated_at: iso(clock()) });
      }
    }
    await col("BillingAccount").doc(`sub_${accountId}`).delete();
    const audioLog = recordingAudio ? { recording_audio: recordingAudio } : {};
    if (!audioDone) {
      // Resume on the next lifecycleTick (it picks up "pending_deletion" sub-accounts whose purge_at has passed -
      // also when this purge came from an agency purge).
      if (sub) {
        await saveSub({
          ...sub, lifecycle_status: "pending_deletion", purge_at: sub.purge_at || nowIso, purge_started_at: startedAt,
          purge_pending: "recording_audio", purge_last_run_at: nowIso,
        });
      } else {
        console.warn(`[lifecycle] ${accountId}: no SubAccount doc to resume the recording audio purge from.`);
      }
      await log("sub_account.purge_pending", agencyId, { sub_account: accountId, documents: docs, ...audioLog });
      return { ok: true, complete: false, documents: docs };
    }
    await col("SubAccount").doc(accountId).delete();
    await log("sub_account.purged", agencyId, { sub_account: accountId, documents: docs, ...audioLog, ...(files ? { files } : {}) });
    return { ok: true, complete: true, documents: docs };
  }

  /**
   * The agency's own settings and credentials are stored like a sub-account's, under the key
   * "agency_default:<agencyId>" (lib/guard agencyDefaultKey, lib/credentialsStore): its Twilio auth token and API
   * secret, its SendGrid key (EmailSettings has no agency_id), Payments documents, templates... Every workspace-scoped
   * collection of the registry (dataRights/collections.js) is purged for that key, the way purgeSubAccount does for a
   * sub-account. Call audio of recordings under the key is deleted at Twilio first if it can be; when it cannot, the
   * agency is going away anyway, so it is given up on at once (logged, as for a sub-account after 30 days) rather than
   * keeping the agency's Twilio credentials around for it. Returns { docs, complete } (complete false: out of time).
   */
  async function purgeAgencyDefaults(agencyId, deadline) {
    const key = require("../lib/guard").agencyDefaultKey(agencyId);
    if (timer() >= deadline) return { docs: 0, complete: false };
    const audio = await purgeRecordingAudio(key, deadline);
    let docs = audio?.docs_deleted || 0;
    if (audio && !audio.complete) {
      if (audio.out_of_time || timer() >= deadline) return { docs, complete: false };
      docs += await abandonRecordingAudio(key, agencyId, iso(clock()));
    }
    const tenant = await purgeTenantDocs(key, registryCollections(), { deadline });
    docs += tenant.docs;
    if (!tenant.complete) return { docs, complete: false };
    for (const c of DOC_PER_SUB_ACCOUNT) docs += await deleteOwnDoc(c, key);
    return { docs, complete: true };
  }

  /**
   * Permanently deletes an agency: sub-accounts, the agency's own settings and credentials (purgeAgencyDefaults),
   * users (and their logins; never a platform admin's), agency-level data, then the Agency doc.
   * Stops at `deadline` (timer() ms) and returns { complete: false, out_of_time: true }: nothing agency-level is deleted
   * until every sub-account has been gone through, and running it again carries on where it stopped (lifecycleTick
   * does, the next day). A sub-account whose call audio cannot be deleted yet is left "pending_deletion" (counted in
   * sub_accounts_pending) and finished by a later lifecycleTick, as before.
   */
  async function purgeAgency(agencyId, { deadline = timer() + RECORDING_PURGE_BUDGET_MS } = {}) {
    const { isPlatformAdmin } = require("../lib/guard");
    const subIds = await agencySubAccountIds(agencyId);
    let pendingSubs = 0;
    const outOfTime = async (stage) => {
      await log("agency.purge_pending", agencyId, { sub_accounts: subIds.length, stage });
      return { ok: true, complete: false, out_of_time: true, sub_accounts: subIds.length, sub_accounts_pending: pendingSubs };
    };
    for (const id of subIds) {
      if (timer() >= deadline) return outOfTime("sub_accounts");
      const r = await purgeSubAccount(id, { deadline });
      if (r.out_of_time) return outOfTime("sub_accounts");
      if (!r.complete) pendingSubs++; // finished by a later lifecycleTick
    }
    const defaults = await purgeAgencyDefaults(agencyId, deadline);
    if (!defaults.complete) return outOfTime("agency_settings");
    for (const c of AGENCY_COLLECTIONS) {
      if (!(await deletePages(c, "agency_id", agencyId, { deadline })).complete) return outOfTime("agency_data");
    }
    const users = await col("Users").where("agency_id", "==", agencyId).limit(5000).get();
    let removedUsers = 0;
    let keptUsers = 0;
    const gone = new Set(subIds);
    for (const d of users.docs) {
      if (isPlatformAdmin(d.data())) continue; // never delete a platform admin's login (either spelling of the role)
      if (timer() >= deadline) return outOfTime("users");
      // Someone who still holds a role in another agency's sub-account keeps their login: only this agency leaves it.
      const u = d.data();
      const elsewhere = [
        ...(Array.isArray(u.assigned_subaccounts) ? u.assigned_subaccounts : []),
        ...Object.keys(u.subaccount_access || {}),
      ].filter((id) => !gone.has(id));
      if (elsewhere.length) {
        const access = Object.fromEntries(Object.entries(u.subaccount_access || {}).filter(([id]) => !gone.has(id)));
        // Their new home is an agency where they still hold a role (as accepting an invitation does for someone with
        // no agency), so every access check that needs a home agency keeps working.
        let home = null;
        for (const id of elsewhere) {
          const snap = await col("SubAccount").doc(id).get();
          if (snap.exists && snap.data()?.agency_id) { home = snap.data().agency_id; break; }
        }
        await col("Users").doc(d.id).set({
          ...u,
          agency_id: home,
          role: u.role === "agency_owner" || u.role === "agency_admin" ? "staff" : u.role,
          assigned_subaccounts: [...new Set(elsewhere)],
          subaccount_access: access,
          updated_at: iso(clock()),
        });
        keptUsers++;
        continue;
      }
      if (deleteAuthUser) await deleteAuthUser(d.id).catch((e) => console.warn("[lifecycle] auth delete failed:", e.message));
      // What they wrote on the platform-wide suggestions board becomes anonymous; their screenshots and votes go.
      await eraseUserFromIdeas(db, d.id, { removeFile: purgeFiles });
      await eraseUserFromSupport(db, d.id, { removeFile: purgeFiles }); // requests sent from the agency view
      await col("Users").doc(d.id).delete();
      removedUsers++;
    }
    await col("BillingAccount").doc(`agency_${agencyId}`).delete();
    await col("Agency").doc(agencyId).delete();
    await log("agency.purged", agencyId, {
      sub_accounts: subIds.length, users: removedUsers, users_kept_elsewhere: keptUsers, agency_settings_documents: defaults.docs,
      ...(pendingSubs ? { sub_accounts_pending: pendingSubs } : {}),
    });
    return { ok: true, complete: true, sub_accounts: subIds.length, users: removedUsers, sub_accounts_pending: pendingSubs };
  }

  // ----------------------------------------------------------------- tick ----
  /**
   * Daily job: purges sub-accounts whose undo window passed, sends deletion reminders and purges agencies whose owner
   * asked for it or whose retention ran out. Re-reads status right before deleting.
   *
   * Nothing in it may hold up the rest: every purge stops at one time budget for the run (RECORDING_PURGE_BUDGET_MS of
   * the function's 540 s) and carries on the next day where it stopped; one that fails is logged and retried the
   * next day; and agency purges only run after the retention reminders have all been sent.
   */
  async function tick(now = clock()) {
    const out = { sub_accounts_purged: 0, sub_accounts_purge_pending: 0, agencies_purged: 0, agencies_purge_pending: 0, reminders: 0, failed: 0 };
    // One budget for the whole run (the function's timeout is 540 s).
    const deadline = timer() + RECORDING_PURGE_BUDGET_MS;
    const failed = async (type, agencyId, data, e) => {
      out.failed++;
      console.error(`[lifecycle] ${type}:`, JSON.stringify(data), e?.message);
      await log(type, agencyId, { ...data, error: String(e?.message || e).slice(0, 300) });
    };
    const pending = await col("SubAccount").where("lifecycle_status", "==", "pending_deletion").limit(500).get();
    for (const d of pending.docs) {
      const purgeAt = Date.parse(d.data().purge_at || "");
      if (!(Number.isFinite(purgeAt) && purgeAt <= now)) continue;
      if (timer() >= deadline) { out.sub_accounts_purge_pending++; continue; } // tomorrow
      try {
        const r = await purgeSubAccount(d.id, { deadline });
        if (r.complete) out.sub_accounts_purged++;
        else out.sub_accounts_purge_pending++;
      } catch (e) {
        await failed("sub_account.purge_failed", d.data().agency_id || null, { sub_account: d.id }, e);
      }
    }

    // Agency purges due now. They run last (below), after every reminder has gone out.
    const agencyPurges = [];
    // Agencies whose owner asked for deletion (dataRights/deletion.js) and whose undo window has passed.
    const requested = await col(DELETION_REQUESTS).where("status", "==", "pending").limit(200).get();
    for (const d of requested.docs) {
      const r = d.data();
      const purgeAt = Date.parse(r.purge_at || "");
      if (r.scope !== "agency" || !r.agency_id || d.id !== `agency_${r.agency_id}` || !Number.isFinite(purgeAt) || purgeAt > now) continue;
      agencyPurges.push({ agencyId: r.agency_id, requestId: d.id, purgeAt: r.purge_at });
    }
    for (const status of core.PURGEABLE_STATUSES) {
      const snap = await col("BillingAccount").where("status", "==", status).limit(500).get();
      for (const d of snap.docs) {
        const acc = { id: d.id, ...d.data() };
        if (acc.scope !== "agency") continue;
        if (!acc.terminated_at) {
          // Locked before the lifecycle existed: start its 90 days now (first reminder at 60 days left).
          // Field updates only: a whole-document write here could undo a wallet movement made meanwhile (B2).
          await col("BillingAccount").doc(d.id).update({ terminated_at: now, deletion_reminders_sent: [] });
          await log("agency.retention_started", acc.owner_id, { deletion_at: iso(now + core.RETENTION_DAYS * core.DAY) });
          continue;
        }
        const delAt = core.deletionAt(acc);
        if (!delAt) continue;
        const agencyId = acc.owner_id;
        const daysLeft = Math.ceil((delAt - now) / core.DAY);
        if (daysLeft <= 0) {
          const fresh = await col("BillingAccount").doc(d.id).get(); // reactivated in the meantime?
          if (!fresh.exists || !core.PURGEABLE_STATUSES.includes(fresh.data().status)) continue;
          // Never delete without warning: the final reminder must have gone out at least 5 days ago.
          const finalDays = Math.min(...core.DELETION_REMINDER_DAYS);
          const finalAt = fresh.data().final_reminder_at || null;
          if (!finalAt) {
            const sent = fresh.data().deletion_reminders_sent || [];
            await col("BillingAccount").doc(d.id).update({ final_reminder_at: now, deletion_reminders_sent: Array.from(new Set([...sent, ...core.DELETION_REMINDER_DAYS])) });
            await log("agency.deletion_reminder", agencyId, { days_left: finalDays, deletion_at: iso(now + finalDays * core.DAY) });
            out.reminders++;
            continue;
          }
          if (now - finalAt < finalDays * core.DAY) continue;
          agencyPurges.push({ agencyId, billingId: d.id });
          continue;
        }
        const sent = acc.deletion_reminders_sent || [];
        const due = core.DELETION_REMINDER_DAYS.find((r) => daysLeft <= r && !sent.includes(r));
        if (due !== undefined) {
          const remindersNow = core.DELETION_REMINDER_DAYS.filter((r) => daysLeft <= r);
          const isFinal = remindersNow.includes(Math.min(...core.DELETION_REMINDER_DAYS));
          await col("BillingAccount").doc(d.id).update({ deletion_reminders_sent: Array.from(new Set([...sent, ...remindersNow])), ...(isFinal ? { final_reminder_at: now } : {}) });
          await log("agency.deletion_reminder", agencyId, { days_left: daysLeft, deletion_at: iso(delAt) });
          out.reminders++;
        }
      }
    }

    // Agency purges, one at a time, each on its own: one that fails or runs out of time is picked up again tomorrow
    // (a requested one stays "pending" with purge_started_at, so it can no longer be undone; a retention one keeps its
    // BillingAccount until the purge has finished) and never stops the others.
    const done = new Set();
    for (const job of agencyPurges) {
      if (timer() >= deadline) { out.agencies_purge_pending++; continue; }
      try {
        if (job.requestId) {
          const ref = col(DELETION_REQUESTS).doc(job.requestId);
          const fresh = await ref.get(); // undone in the meantime?
          if (!fresh.exists || fresh.data().status !== "pending" || fresh.data().purge_at !== job.purgeAt) continue;
          // Marked first: a purge that dies half-way is picked up again by the next run instead of being forgotten.
          const started = { ...fresh.data(), purge_started_at: fresh.data().purge_started_at || iso(now) };
          await ref.set(started);
          const r = done.has(job.agencyId) ? { complete: true } : await purgeAgency(job.agencyId, { deadline });
          if (!r.complete) { out.agencies_purge_pending++; continue; }
          await ref.set({ ...started, status: "purged", purged_at: iso(clock()) });
        } else {
          const fresh = await col("BillingAccount").doc(job.billingId).get(); // reactivated in the meantime?
          if (!fresh.exists || !core.PURGEABLE_STATUSES.includes(fresh.data().status)) continue;
          if (done.has(job.agencyId)) continue;
          const r = await purgeAgency(job.agencyId, { deadline });
          if (!r.complete) { out.agencies_purge_pending++; continue; }
        }
        if (!done.has(job.agencyId)) out.agencies_purged++;
        done.add(job.agencyId);
      } catch (e) {
        await failed("agency.purge_failed", job.agencyId, { agency: job.agencyId, requested: Boolean(job.requestId) }, e);
      }
    }
    return out;
  }

  return {
    draftWorkflows, agencySubAccountIds,
    pauseSubAccount, resumeSubAccount, scheduleSubAccountDeletion, undoSubAccountDeletion,
    purgeSubAccount, purgeAgency, tick,
  };
}

module.exports = {
  createLifecycle, TENANT_COLLECTIONS, AGENCY_COLLECTIONS, DOC_PER_SUB_ACCOUNT, SUBCOLLECTIONS, DELETION_REQUESTS, storagePrefixes,
  ACCOUNT_ID_KEYED, tenantKeys,
  RECORDING_PURGE_BUDGET_MS, RECORDING_PURGE_GIVE_UP_DAYS,
};
