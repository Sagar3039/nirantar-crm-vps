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

/** Every collection whose documents belong to one sub-account through `sub_account_id`. */
const TENANT_COLLECTIONS = [
  "AIAgent", "Activity", "AdCampaign", "Appointment", "Automation", "AutomationLock", "AutomationRun", "AutomationSchedule",
  "AutomationSecret", "AutomationState", "AutomationVersion",
  "BookingCalendar", "BrandSettings", "BulkAction", "CalendarConnections", "CalendarEquipment", "CalendarGroup",
  "CalendarPreferences", "CalendarRoom", "CalendarSchedule", "CalendarServiceMenu", "CallRecording", "Campaign",
  "CampaignRecipient", "Company", "Contact", "Conversation", "CountdownTimer", "CustomField", "CustomValue", "Deal",
  "Document", "EmailSettings", "EmailTemplate", "Folder", "MediaFile", "Membership", "Message", "OAuthConnections",
  "Opportunity", "PayInvoice", "PayLink", "PayProduct", "PaySubscription", "PayTransaction", "Payment", "Pipeline",
  "QuickNote", "Review", "Site", "SmartList", "SmsTemplate", "Snippet", "SubAccountInvitations", "Tag", "TagCategory",
  "Task", "TriggerLink", "TriggerLinkClick", "TwilioCredentials", "VersionSnapshot", "SaasSubscription",
];
/** Agency-level collections keyed by `agency_id`. */
const AGENCY_COLLECTIONS = ["AccountSnapshot", "ApiKey", "SaasPlan", "SaasSubscription", "Affiliate", "BrandSettings"];

class LifecycleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BillingError"; // surfaced to the browser the same way billing errors are
    this.code = code;
  }
}
const precondition = (msg) => new LifecycleError("failed-precondition", msg);

function createLifecycle({ db, clock = () => Date.now(), deleteAuthUser = null }) {
  const col = (n) => db.collection(n);
  const iso = (ms) => new Date(ms).toISOString();

  async function log(type, agencyId, data = {}) {
    try {
      await col("BillingEvent").add({ type, account_key: agencyId ? `agency_${agencyId}` : null, agency_id: agencyId || null, data, created_at: iso(clock()) });
    } catch (e) {
      console.warn("[lifecycle] event log failed:", e.message);
    }
  }

  /** Deletes every document of `coll` where field == value, in pages. Returns how many. */
  async function deleteWhere(coll, field, value) {
    let total = 0;
    for (;;) {
      const snap = await col(coll).where(field, "==", value).limit(300).get();
      if (snap.empty) break;
      for (const d of snap.docs) await col(coll).doc(d.id).delete();
      total += snap.docs.length;
      if (snap.docs.length < 300) break;
    }
    return total;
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
  async function scheduleSubAccountDeletion(accountId, { by = null } = {}) {
    const sub = await loadSub(accountId);
    if (!sub) throw precondition("Sub-account not found.");
    if (sub.lifecycle_status === "pending_deletion") return { ok: true, purge_at: sub.purge_at };
    const now = clock();
    const purgeAt = iso(now + core.SUB_ACCOUNT_UNDO_HOURS * 3600000);
    Object.assign(sub, {
      lifecycle_status: "pending_deletion", previous_lifecycle_status: sub.lifecycle_status || "active",
      deletion_requested_at: iso(now), deletion_requested_by: by, purge_at: purgeAt,
    });
    await saveSub(sub);
    await draftWorkflows([accountId], "subaccount_deleted");
    await log("sub_account.deletion_scheduled", sub.agency_id, { sub_account: accountId, purge_at: purgeAt });
    return { ok: true, purge_at: purgeAt };
  }

  async function undoSubAccountDeletion(accountId) {
    const sub = await loadSub(accountId);
    if (!sub) throw precondition("This sub-account was already deleted and cannot be restored.");
    if (sub.lifecycle_status !== "pending_deletion") throw precondition("This sub-account is not scheduled for deletion.");
    if (Date.parse(sub.purge_at) <= clock()) throw precondition("The 24-hour undo window has passed.");
    Object.assign(sub, {
      lifecycle_status: sub.previous_lifecycle_status === "paused" ? "paused" : "active",
      previous_lifecycle_status: null, deletion_requested_at: null, deletion_requested_by: null, purge_at: null,
    });
    await saveSub(sub);
    await log("sub_account.deletion_undone", sub.agency_id, { sub_account: accountId });
    return { ok: true };
  }

  // ---------------------------------------------------------------- purge ----
  /** Permanently deletes one sub-account and everything in it. */
  async function purgeSubAccount(accountId) {
    const sub = await loadSub(accountId);
    const agencyId = sub?.agency_id || null;
    let docs = 0;
    for (const c of TENANT_COLLECTIONS) docs += await deleteWhere(c, "sub_account_id", accountId);
    // Users: drop the assignment; a user left with no sub-account and no agency role is removed.
    if (agencyId) {
      const users = await col("Users").where("agency_id", "==", agencyId).limit(5000).get();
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
    await col("SubAccount").doc(accountId).delete();
    await log("sub_account.purged", agencyId, { sub_account: accountId, documents: docs });
    return { ok: true, documents: docs };
  }

  /** Permanently deletes an agency: sub-accounts, users (and their logins), agency-level data. */
  async function purgeAgency(agencyId) {
    const subIds = await agencySubAccountIds(agencyId);
    for (const id of subIds) await purgeSubAccount(id);
    for (const c of AGENCY_COLLECTIONS) await deleteWhere(c, "agency_id", agencyId);
    const users = await col("Users").where("agency_id", "==", agencyId).limit(5000).get();
    let removedUsers = 0;
    for (const d of users.docs) {
      if (d.data().role === "platform_admin") continue; // never delete a platform admin's login
      if (deleteAuthUser) await deleteAuthUser(d.id).catch((e) => console.warn("[lifecycle] auth delete failed:", e.message));
      await col("Users").doc(d.id).delete();
      removedUsers++;
    }
    await col("BillingAccount").doc(`agency_${agencyId}`).delete();
    await col("Agency").doc(agencyId).delete();
    await log("agency.purged", agencyId, { sub_accounts: subIds.length, users: removedUsers });
    return { ok: true, sub_accounts: subIds.length, users: removedUsers };
  }

  // ----------------------------------------------------------------- tick ----
  /**
   * Daily job: purges sub-accounts whose undo window passed, sends deletion reminders and
   * purges agencies whose retention ran out. Re-reads status right before deleting.
   */
  async function tick(now = clock()) {
    const out = { sub_accounts_purged: 0, agencies_purged: 0, reminders: 0 };
    const pending = await col("SubAccount").where("lifecycle_status", "==", "pending_deletion").limit(500).get();
    for (const d of pending.docs) {
      const purgeAt = Date.parse(d.data().purge_at || "");
      if (Number.isFinite(purgeAt) && purgeAt <= now) {
        await purgeSubAccount(d.id);
        out.sub_accounts_purged++;
      }
    }
    for (const status of core.PURGEABLE_STATUSES) {
      const snap = await col("BillingAccount").where("status", "==", status).limit(500).get();
      for (const d of snap.docs) {
        const acc = { id: d.id, ...d.data() };
        if (acc.scope !== "agency") continue;
        if (!acc.terminated_at) {
          // Locked before the lifecycle existed: start its 90 days now (first reminder at 60 days left).
          await col("BillingAccount").doc(d.id).set({ ...d.data(), terminated_at: now, deletion_reminders_sent: [] });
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
            await col("BillingAccount").doc(d.id).set({ ...fresh.data(), final_reminder_at: now, deletion_reminders_sent: Array.from(new Set([...sent, ...core.DELETION_REMINDER_DAYS])) });
            await log("agency.deletion_reminder", agencyId, { days_left: finalDays, deletion_at: iso(now + finalDays * core.DAY) });
            out.reminders++;
            continue;
          }
          if (now - finalAt < finalDays * core.DAY) continue;
          await purgeAgency(agencyId);
          out.agencies_purged++;
          continue;
        }
        const sent = acc.deletion_reminders_sent || [];
        const due = core.DELETION_REMINDER_DAYS.find((r) => daysLeft <= r && !sent.includes(r));
        if (due !== undefined) {
          const remindersNow = core.DELETION_REMINDER_DAYS.filter((r) => daysLeft <= r);
          const isFinal = remindersNow.includes(Math.min(...core.DELETION_REMINDER_DAYS));
          await col("BillingAccount").doc(d.id).set({ ...d.data(), deletion_reminders_sent: Array.from(new Set([...sent, ...remindersNow])), ...(isFinal ? { final_reminder_at: now } : {}) });
          await log("agency.deletion_reminder", agencyId, { days_left: daysLeft, deletion_at: iso(delAt) });
          out.reminders++;
        }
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

module.exports = { createLifecycle, TENANT_COLLECTIONS, AGENCY_COLLECTIONS };
