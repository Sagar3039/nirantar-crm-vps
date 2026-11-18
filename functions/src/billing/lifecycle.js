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

function createLifecycle({
  db, clock = () => Date.now(), deleteAuthUser = null, purgeRecordingMedia = defaultPurgeRecordingMedia, timer = () => Date.now(),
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
   */
  async function deleteWhere(coll, field, value, keep = null) {
    let total = 0;
    let after = null;
    for (;;) {
      let q = col(coll).where(field, "==", value);
      if (after) q = q.startAfter(after);
      const snap = await q.limit(PAGE).get();
      if (snap.empty) break;
      for (const d of snap.docs) {
        if (keep && keep(d.data())) continue;
        await col(coll).doc(d.id).delete();
        total++;
      }
      if (snap.docs.length < PAGE) break;
      after = snap.docs[snap.docs.length - 1];
    }
    return total;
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
  /**
   * Permanently deletes one sub-account and everything in it. The call audio at Twilio goes first; while some of it
   * could not be deleted yet (Twilio error, out of time) the sub-account doc stays "pending_deletion" together with
   * those CallRecording docs and its TwilioCredentials, and the next lifecycleTick carries on (everything else is
   * already gone). Returns { ok, complete, documents }.
   */
  async function purgeSubAccount(accountId, { deadline = timer() + RECORDING_PURGE_BUDGET_MS } = {}) {
    const sub = await loadSub(accountId);
    const agencyId = sub?.agency_id || null;
    const nowIso = iso(clock());
    const startedAt = sub?.purge_started_at || nowIso;
    // Before any document goes: the media purge needs the CallRecording docs and the TwilioCredentials.
    let recordingAudio = await purgeRecordingAudio(accountId, deadline);
    if (recordingAudio && !recordingAudio.complete && clock() - Date.parse(startedAt) >= RECORDING_PURGE_GIVE_UP_DAYS * core.DAY) {
      const abandoned = await abandonRecordingAudio(accountId, agencyId, startedAt);
      recordingAudio = { ...recordingAudio, abandoned, complete: true };
    }
    const audioDone = !recordingAudio || recordingAudio.complete;
    let docs = recordingAudio?.docs_deleted || 0;
    for (const c of TENANT_COLLECTIONS) {
      if (c === "CallRecording") continue; // purgeRecordingAudio: only after their audio is gone
      if (c === "TwilioCredentials" && !audioDone) continue; // still needed to delete the audio left at Twilio
      docs += await deleteWhere(c, "sub_account_id", accountId);
    }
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
    await log("sub_account.purged", agencyId, { sub_account: accountId, documents: docs, ...audioLog });
    return { ok: true, complete: true, documents: docs };
  }

  /** Permanently deletes an agency: sub-accounts, users (and their logins), agency-level data. */
  async function purgeAgency(agencyId, { deadline = timer() + RECORDING_PURGE_BUDGET_MS } = {}) {
    const subIds = await agencySubAccountIds(agencyId);
    let pendingSubs = 0;
    for (const id of subIds) {
      const r = await purgeSubAccount(id, { deadline });
      if (!r.complete) pendingSubs++; // finished by a later lifecycleTick
    }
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
    await log("agency.purged", agencyId, { sub_accounts: subIds.length, users: removedUsers, ...(pendingSubs ? { sub_accounts_pending: pendingSubs } : {}) });
    return { ok: true, sub_accounts: subIds.length, users: removedUsers, sub_accounts_pending: pendingSubs };
  }

  // ----------------------------------------------------------------- tick ----
  /**
   * Daily job: purges sub-accounts whose undo window passed, sends deletion reminders and
   * purges agencies whose retention ran out. Re-reads status right before deleting.
   */
  async function tick(now = clock()) {
    const out = { sub_accounts_purged: 0, sub_accounts_purge_pending: 0, agencies_purged: 0, reminders: 0 };
    // One recording-audio budget for the whole run (the function's timeout is 540 s).
    const deadline = timer() + RECORDING_PURGE_BUDGET_MS;
    const pending = await col("SubAccount").where("lifecycle_status", "==", "pending_deletion").limit(500).get();
    for (const d of pending.docs) {
      const purgeAt = Date.parse(d.data().purge_at || "");
      if (Number.isFinite(purgeAt) && purgeAt <= now) {
        const r = await purgeSubAccount(d.id, { deadline });
        if (r.complete) out.sub_accounts_purged++;
        else out.sub_accounts_purge_pending++;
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
          await purgeAgency(agencyId, { deadline });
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

module.exports = { createLifecycle, TENANT_COLLECTIONS, AGENCY_COLLECTIONS, RECORDING_PURGE_BUDGET_MS, RECORDING_PURGE_GIVE_UP_DAYS };
