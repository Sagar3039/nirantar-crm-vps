/**
 * Deletion a customer asks for. Nothing here deletes customer data itself: a request only SCHEDULES the deletion,
 * and the existing daily job (billing/lifecycle.js tick -> purgeSubAccount / purgeAgency) does the deleting once the
 * undo window has passed. Every request and every undo is written to the audit log and told to the agency owners.
 *
 *   workspace (sub-account)   requestWorkspaceDeletion / undoWorkspaceDeletion
 *       An agency owner (or platform admin) gets the usual 24 hours to undo; an admin of the workspace asking for
 *       their own workspace gets core.SELF_DELETION_GRACE_DAYS, so the agency has time to see it. Users of the
 *       workspace are locked out while it waits (as before). Who asked is kept on the SubAccount (deletion_scope):
 *       the agency owners can undo any deletion, the workspace's admins only one the workspace asked for itself.
 *   agency                    requestAgencyDeletion / undoAgencyDeletion
 *       core.AGENCY_DELETION_GRACE_DAYS. The agency keeps working until then. The request is one server-only document,
 *       AccountDeletionRequest/agency_{agencyId}; lifecycle.tick() purges agencies whose request is due.
 *   one staff login           deleteStaffLogin
 *       Removes the sign-in, the profile and that person's own connected mailbox / calendar tokens. It never touches a
 *       record they created or were assigned: those stay in the workspace exactly as they are. What they wrote on the
 *       platform-wide suggestions board becomes anonymous (agency/ideasErasure.js); their support requests are deleted
 *       (support/erasure.js).
 *
 * Legal hold: while any call recording of the workspace (or of any workspace of the agency) is on legal hold, a
 * deletion cannot be requested. The hold has to be released first, on purpose, by an admin (audited). Both sides
 * decide in a transaction that reads the SubAccount docs (and the agency's request doc), and setRecordingLegalHold
 * writes the SubAccount doc when it places a hold, so a hold and a scheduled deletion can never both go through.
 *
 * createDeletionService({ db, lifecycle, clock, notifier, writeAudit, sendEmail, auth }) - all injected for tests.
 * Callers are expected to have passed the guards already (see dataRights/api.js); `caller` is { uid, profile, token }.
 */
const core = require("../billing/core");
const { DELETION_REQUESTS } = require("../billing/lifecycle");
const { eraseUserFromIdeas } = require("../agency/ideasErasure");
const { eraseUserFromSupport } = require("../support/erasure");
const { renderEmail, platformBrand, subjectLine } = require("../lib/emailLayout");
const { logNotSent } = require("../lib/transactionalEmail");

class DeletionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DeletionError";
    this.code = code;
  }
}
const precondition = (msg) => new DeletionError("failed-precondition", msg);
const denied = (msg) => new DeletionError("permission-denied", msg);
const notAllowed = () => new DeletionError("not-found", NOT_ALLOWED);

const HOUR = 3600000;
const PLATFORM_ADMIN_ROLES = ["platform_admin", "platformAdmin"];
const AGENCY_OWNER_ROLES = ["agency_owner", "agency_admin", "admin", "owner"];
const NOTIFICATION_TYPE = "account_deletion";

const sameName = (typed, real) => String(typed ?? "").trim() === String(real ?? "").trim() && String(real ?? "").trim() !== "";
/** What has to be typed to confirm deleting a workspace: its name, or its id when it has no name (never nothing). */
const confirmWord = (sub) => String(sub?.name ?? "").trim() || String(sub?.id ?? "");
/** One answer for "no such person" and "not yours to delete", so the call never says whether a uid exists. */
const NOT_ALLOWED = "That person was not found, or you are not allowed to delete their login.";
const personLabel = (u, fallback = "Someone") => u?.display_name || u?.full_name || u?.name || u?.email || fallback;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "7 days" / "24 hours": how long a window of `hours` is, in the words the screens use. */
function windowLabel(hours) {
  return hours % 24 === 0 && hours > 24 ? `${hours / 24} days` : `${hours} hours`;
}

function createDeletionService({
  db, lifecycle, clock = () => Date.now(), notifier = null, writeAudit = async () => null, sendEmail = null, auth = null,
  removeFile = null, // (Storage path) => deletes that file: the person's suggestion and support screenshots
  appUrl = (path) => require("../lib/appUrls").appUrl(path),
}) {
  const col = (n) => db.collection(n);
  const iso = (ms) => new Date(ms).toISOString();
  const requestRef = (agencyId) => col(DELETION_REQUESTS).doc(`agency_${agencyId}`);
  const callerEmail = (caller) => caller?.token?.email || caller?.profile?.email || null;
  const isPlatformAdmin = (p) => PLATFORM_ADMIN_ROLES.includes(p?.role);
  const isAgencyOwnerOf = (p, agencyId) => AGENCY_OWNER_ROLES.includes(p?.role) && Boolean(agencyId) && p?.agency_id === agencyId;

  async function loadDoc(coll, id) {
    if (!id) return null;
    const snap = await col(coll).doc(String(id)).get();
    return snap.exists ? { id: String(id), ...snap.data() } : null;
  }

  /** Recordings on legal hold in one workspace (counted up to 500). */
  async function legalHolds(accountId) {
    const snap = await col("CallRecording").where("sub_account_id", "==", accountId).where("legal_hold", "==", true).limit(500).get();
    return snap.docs.length;
  }

  async function agencyWorkspaces(agencyId) {
    const snap = await col("SubAccount").where("agency_id", "==", agencyId).limit(5000).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  /** One notice by email, from the platform. The sender is injected; a failed email never stops a deletion. */
  async function mail(to, { subject, text, button = null }) {
    if (!sendEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(to || ""))) return;
    try {
      await sendEmail({
        to: String(to).toLowerCase(), subject: subjectLine(subject),
        ...renderEmail({ title: subject, intro: text.split(/\n{2,}/), brand: platformBrand(), button: button ? { label: button.label, url: appUrl(button.path) } : null }),
      });
    } catch (err) {
      logNotSent("deletion", err);
    }
  }
  /** "27 Nov 2026, 3:30 pm IST", the platform's time zone. */
  const whenText = (isoTime) => new Date(isoTime).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short" });

  /** Bell entry + an email to the active owners of the agency (and `alsoTo`, whoever asked for it). Never throws. */
  async function tellAgencyOwners(agencyId, { title, body, link, dedupe, subject, text, button = null, sub = null, except = [], alsoTo = null }) {
    if (!notifier || !agencyId) return [];
    let owners = [];
    try {
      owners = await notifier.agencyOwners(agencyId);
      await notifier.notifyMany(owners, {
        type: NOTIFICATION_TYPE, title, body, link, agency_id: agencyId,
        sub_account_id: sub?.id || null, sub_account_name: sub?.name || "",
      }, dedupe, { exclude: except });
    } catch (err) {
      console.warn("[deletion] owners not notified:", err?.message);
    }
    if (subject) {
      for (const address of new Set([...owners.map((o) => o.email), alsoTo].filter(Boolean).map((e) => String(e).toLowerCase()))) await mail(address, { subject, text, button });
    }
    return owners.map((o) => o.uid);
  }

  // ------------------------------------------------------------ workspace ----
  /**
   * What the "Delete this workspace" screen shows. `agencyWide`: the caller is the agency owner / a platform admin.
   * requested_from: "agency" | "workspace" (a pending deletion with no scope recorded is the agency's). can_undo is
   * for THIS caller; undo_locked: the undo window is open, but only the agency can undo (the agency asked for it).
   * confirm_name: what has to be typed to confirm a request (the name, or the id of a workspace without one).
   */
  async function workspaceStatus(sub, { agencyWide = false } = {}) {
    const pending = sub.lifecycle_status === "pending_deletion";
    const requester = pending && sub.deletion_requested_by ? await loadDoc("Users", sub.deletion_requested_by) : null;
    const graceHours = agencyWide ? core.SUB_ACCOUNT_UNDO_HOURS : core.SELF_DELETION_GRACE_DAYS * 24;
    const scope = pending ? (sub.deletion_scope === "workspace" ? "workspace" : "agency") : null;
    const undoOpen = pending && Date.parse(sub.purge_at || "") > clock() && !sub.purge_started_at;
    const mayUndo = agencyWide || scope === "workspace";
    return {
      account_id: sub.id,
      name: sub.name || "",
      confirm_name: confirmWord(sub),
      pending,
      purge_at: pending ? sub.purge_at || null : null,
      requested_at: pending ? sub.deletion_requested_at || null : null,
      requested_by: pending ? personLabel(requester, "an admin") : null,
      requested_from: scope,
      can_undo: undoOpen && mayUndo,
      undo_locked: undoOpen && !mayUndo,
      legal_holds: await legalHolds(sub.id),
      grace_hours: graceHours,
      grace_label: windowLabel(graceHours),
    };
  }

  /**
   * Schedules the deletion of one workspace. `confirmName` must be the name of the workspace (its id when it has no
   * name), typed by the person (checked here too, so a script cannot skip the dialog); `requireName: false` is for the
   * agency Sub-Accounts page, which already asks for it. The legal-hold check is part of the scheduling transaction
   * (lifecycle.scheduleSubAccountDeletion). Returns { ok, purge_at, grace_hours }.
   */
  async function requestWorkspaceDeletion({ sub, caller, confirmName = "", agencyWide = false, requireName = true }) {
    if (!sub?.id) throw new DeletionError("not-found", "Sub-account not found.");
    if (sub.lifecycle_status === "pending_deletion") return { ok: true, already: true, purge_at: sub.purge_at };
    if (requireName && !sameName(confirmName, confirmWord(sub))) {
      throw new DeletionError("invalid-argument", "Type the name of the workspace exactly as it is shown to confirm.");
    }
    const graceHours = agencyWide ? core.SUB_ACCOUNT_UNDO_HOURS : core.SELF_DELETION_GRACE_DAYS * 24;
    const res = await lifecycle.scheduleSubAccountDeletion(sub.id, { by: caller.uid, graceHours, scope: agencyWide ? "agency" : "workspace" });
    // Someone else's request got there first (same moment): theirs stands, and was audited and announced already.
    if (res.already) return { ok: true, already: true, purge_at: res.purge_at };
    const when = res.purge_at;
    const who = callerEmail(caller) || "An admin";
    const label = windowLabel(graceHours);
    await writeAudit({
      agencyId: sub.agency_id || null, subAccountId: sub.id, actor: caller, action: "subaccount.deletion_requested",
      targetType: "sub_account", targetId: sub.id,
      summary: `Asked to permanently delete "${sub.name || sub.id}" (can be undone for ${label})`,
      metadata: { purge_at: when, grace_hours: graceHours, requested_from: agencyWide ? "agency" : "workspace" },
    });
    await tellAgencyOwners(sub.agency_id, {
      title: `"${sub.name || "A sub-account"}" is scheduled for deletion`,
      body: `${who} asked to delete it. Everything in it is permanently deleted on ${when.slice(0, 10)} unless someone undoes it.`,
      link: "/sub-accounts",
      dedupe: `deletion_${sub.id}_${when}`,
      sub,
      except: [caller.uid],
      subject: `"${sub.name || "A sub-account"}" is scheduled for permanent deletion`,
      text: [
        `${who} asked to permanently delete the sub-account "${sub.name || sub.id}".`,
        "",
        `Its users are locked out now. On ${whenText(when)} everything in it is deleted for good: contacts, conversations, opportunities, calendars, workflows, sites, payments records and uploaded files.`,
        "",
        `To keep it, open Sub-Accounts in the app and choose Undo before then (${label} from the request).`,
      ].join("\n"),
      button: { label: "Open Sub-Accounts", path: "/sub-accounts" },
      alsoTo: callerEmail(caller),
    });
    return { ok: true, purge_at: when, grace_hours: graceHours };
  }

  /**
   * `agencyWide`: the caller is an owner of the workspace's agency or a platform admin, and may undo any deletion.
   * Anyone else may undo only a deletion the workspace itself asked for (lifecycle.undoSubAccountDeletion checks it
   * on a fresh read): what the agency decided, the agency undoes.
   */
  async function undoWorkspaceDeletion({ sub, caller, agencyWide = false }) {
    if (!sub?.id) throw new DeletionError("not-found", "This sub-account was already deleted and cannot be restored.");
    await lifecycle.undoSubAccountDeletion(sub.id, { agencyWide });
    await writeAudit({
      agencyId: sub.agency_id || null, subAccountId: sub.id, actor: caller, action: "subaccount.deletion_undone",
      targetType: "sub_account", targetId: sub.id, summary: `Undid the deletion of "${sub.name || sub.id}"`,
    });
    await tellAgencyOwners(sub.agency_id, {
      title: `"${sub.name || "A sub-account"}" will not be deleted`,
      body: `${callerEmail(caller) || "An admin"} undid the deletion. Nothing was removed. Its workflows are in draft and need to be published again.`,
      link: "/sub-accounts",
      dedupe: `deletion_undone_${sub.id}_${clock()}`,
      sub,
      except: [caller.uid],
    });
    return { ok: true };
  }

  // --------------------------------------------------------------- agency ----
  async function agencyStatus(agencyId) {
    const agency = await loadDoc("Agency", agencyId);
    if (!agency) throw new DeletionError("not-found", "Agency not found.");
    const snap = await requestRef(agencyId).get();
    const req = snap.exists && snap.data().status === "pending" ? snap.data() : null;
    const subs = await agencyWorkspaces(agencyId);
    let held = 0;
    const heldIn = [];
    for (const s of subs) {
      const n = await legalHolds(s.id);
      if (n > 0) { held += n; heldIn.push(s.name || s.id); }
    }
    return {
      agency_id: agencyId,
      name: agency.name || "",
      pending: Boolean(req),
      purge_at: req?.purge_at || null,
      requested_at: req?.requested_at || null,
      requested_by: req?.requested_by_email || null,
      can_undo: Boolean(req) && Date.parse(req.purge_at) > clock() && !req.purge_started_at,
      sub_accounts: subs.map((s) => ({ id: s.id, name: s.name || s.id })),
      legal_holds: held,
      legal_hold_sub_accounts: heldIn,
      grace_days: core.AGENCY_DELETION_GRACE_DAYS,
    };
  }

  async function requestAgencyDeletion({ agencyId, caller, confirmName = "" }) {
    const agency = await loadDoc("Agency", agencyId);
    if (!agency) throw new DeletionError("not-found", "Agency not found.");
    if (!sameName(confirmName, agency.name || agencyId)) {
      throw new DeletionError("invalid-argument", "Type the name of the agency exactly as it is shown to confirm.");
    }
    // One transaction: the request doc, every workspace of the agency and their legal holds are read, then the request
    // is written. setRecordingLegalHold reads the request doc and writes the workspace's SubAccount doc, so a hold
    // placed at the same moment and this request can never both go through.
    const now = clock();
    const purgeAt = iso(now + core.AGENCY_DELETION_GRACE_DAYS * 24 * HOUR);
    const res = await db.runTransaction(async (tx) => {
      const existing = await tx.get(requestRef(agencyId));
      if (existing.exists && existing.data().status === "pending") return { already: true, purge_at: existing.data().purge_at };
      const subsSnap = await tx.get(col("SubAccount").where("agency_id", "==", agencyId).limit(5000));
      for (const d of subsSnap.docs) {
        const held = await tx.get(col("CallRecording").where("sub_account_id", "==", d.id).where("legal_hold", "==", true).limit(500));
        const n = held.docs.length;
        if (n > 0) throw precondition(`${plural(n, "call recording")} in "${d.data().name || d.id}" ${n === 1 ? "is" : "are"} on legal hold, so the agency cannot be deleted. Release the hold on each one first.`);
      }
      tx.set(requestRef(agencyId), {
        scope: "agency", agency_id: agencyId, agency_name: String(agency.name || "").slice(0, 200), status: "pending",
        requested_at: iso(now), requested_by: caller.uid, requested_by_email: callerEmail(caller), purge_at: purgeAt,
      });
      return { already: false, subs: subsSnap.docs.length };
    });
    if (res.already) return { ok: true, already: true, purge_at: res.purge_at };
    const subCount = res.subs;
    const who = callerEmail(caller) || "An owner";
    await writeAudit({
      agencyId, actor: caller, action: "agency.deletion_requested", targetType: "agency", targetId: agencyId,
      summary: `Asked to permanently delete the agency "${agency.name || agencyId}" and its ${plural(subCount, "sub-account")}`,
      metadata: { purge_at: purgeAt, grace_days: core.AGENCY_DELETION_GRACE_DAYS, sub_accounts: subCount },
    });
    await tellAgencyOwners(agencyId, {
      title: "This agency is scheduled for deletion",
      body: `${who} asked to delete the agency. Everything is permanently deleted on ${purgeAt.slice(0, 10)} unless an owner undoes it.`,
      link: "/settings?tab=data-deletion",
      dedupe: `agency_deletion_${agencyId}_${purgeAt}`,
      subject: `"${agency.name || "Your agency"}" is scheduled for permanent deletion`,
      text: [
        `${who} asked to permanently delete the agency "${agency.name || agencyId}".`,
        "",
        `Nothing changes until ${whenText(purgeAt)}. On that date the agency, its ${plural(subCount, "sub-account")}, everything in them, uploaded files and every team login are deleted for good. Invoices and payment records of the subscription are kept as accounting records.`,
        "",
        `To keep the agency, an owner can open Settings > Data & Deletion in the app and choose Undo before then (${core.AGENCY_DELETION_GRACE_DAYS} days from the request).`,
      ].join("\n"),
      button: { label: "Open Data & Deletion", path: "/settings?tab=data-deletion" },
    });
    return { ok: true, purge_at: purgeAt, grace_days: core.AGENCY_DELETION_GRACE_DAYS };
  }

  async function undoAgencyDeletion({ agencyId, caller }) {
    const snap = await requestRef(agencyId).get();
    const req = snap.exists ? snap.data() : null;
    if (!req || req.status !== "pending") throw precondition("This agency is not scheduled for deletion.");
    if (req.purge_started_at || Date.parse(req.purge_at) <= clock()) throw precondition("The undo window has passed.");
    await requestRef(agencyId).set({ ...req, status: "cancelled", cancelled_at: iso(clock()), cancelled_by: caller.uid });
    await writeAudit({
      agencyId, actor: caller, action: "agency.deletion_undone", targetType: "agency", targetId: agencyId,
      summary: `Undid the deletion of the agency "${req.agency_name || agencyId}"`,
    });
    await tellAgencyOwners(agencyId, {
      title: "This agency will not be deleted",
      body: `${callerEmail(caller) || "An owner"} undid the deletion. Nothing was removed.`,
      link: "/settings?tab=data-deletion",
      dedupe: `agency_deletion_undone_${agencyId}_${clock()}`,
      except: [caller.uid],
    });
    return { ok: true };
  }

  /** Is this agency waiting to be deleted? (Used to refuse new legal holds: undo the deletion first.) */
  async function agencyPendingDeletion(agencyId) {
    if (!agencyId) return null;
    const snap = await requestRef(agencyId).get();
    return snap.exists && snap.data().status === "pending" ? snap.data() : null;
  }

  // ---------------------------------------------------------- staff login ----
  /**
   * Who may delete whose login:
   *   - nobody their own, nobody a platform admin;
   *   - a platform admin: anyone else;
   *   - an agency owner: people of their own agency (another owner only while one other active owner remains);
   *   - an admin of a workspace (`viaAccountId`, already checked by the caller): people of the same agency who work ONLY
   *     in that workspace and are not agency owners.
   * And never the server-stamped owner of a workspace: the agency assigns another owner first.
   *
   * Whether the caller may act on this uid at all is settled FIRST, with one answer (NOT_ALLOWED) for "no such person",
   * "a platform admin" and "not yours": nothing here tells a caller whether a uid exists, or what it is, unless that
   * person is theirs to manage. `read(refOrQuery)` reads inside the caller's transaction (deleteStaffLogin).
   */
  async function assertMayDeleteLogin(caller, target, viaAccountId, read) {
    const p = caller.profile || {};
    if (!target) throw notAllowed();
    if (target.id === caller.uid) throw precondition("You cannot delete your own login. Ask another owner or admin.");
    const callerIsPlatform = isPlatformAdmin(p);
    const targetIsOwner = AGENCY_OWNER_ROLES.includes(target.role);
    if (callerIsPlatform) {
      if (isPlatformAdmin(target)) throw denied("Platform admins cannot be deleted from here.");
    } else if (isPlatformAdmin(target)) {
      throw notAllowed();
    } else if (isAgencyOwnerOf(p, target.agency_id)) {
      if (targetIsOwner && target.status === "active") {
        // Read in the same transaction that marks the target as being deleted: two owners deleting each other at the
        // same moment cannot both pass this check, so the agency always keeps an active owner.
        const owners = await read(col("Users").where("agency_id", "==", target.agency_id).where("role", "in", AGENCY_OWNER_ROLES).limit(100));
        const othersActive = owners.docs.filter((d) => d.id !== target.id && d.data().status === "active").length;
        if (othersActive < 1) throw precondition("This is the last active owner of the agency. Make someone else an owner first.");
      }
    } else {
      if (!viaAccountId) throw notAllowed();
      const assigned = Array.isArray(target.assigned_subaccounts) ? target.assigned_subaccounts : [];
      const scoped = Object.keys(target.subaccount_access || {});
      if (!assigned.includes(viaAccountId) && !scoped.includes(viaAccountId)) throw notAllowed();
      // From here on the person is part of the caller's workspace: what follows tells the caller nothing new.
      if (targetIsOwner) throw denied("Agency owners can only be changed from the agency Team page.");
      if ([...assigned, ...scoped].some((id) => id !== viaAccountId)) {
        throw precondition("This person also works in other workspaces. Remove them from this one instead, or ask the agency owner to delete their login.");
      }
      // Someone invited in from another agency is that agency's person: remove them from the workspace instead.
      const wsSnap = await read(col("SubAccount").doc(String(viaAccountId)));
      const ws = wsSnap.exists ? wsSnap.data() : null;
      if (!ws || (target.agency_id && target.agency_id !== ws.agency_id)) {
        throw denied("This person belongs to another agency. Remove them from this workspace instead.");
      }
    }
    const owned = await read(col("SubAccount").where("owner_uid", "==", target.id).limit(20));
    if (owned.docs.length) {
      // Name only the workspaces the caller can see: never one of another agency.
      const visible = owned.docs.filter((d) => callerIsPlatform
        || (Boolean(p.agency_id) && d.data().agency_id === p.agency_id && (isAgencyOwnerOf(p, d.data().agency_id) || d.id === viaAccountId)));
      const names = visible.map((d) => `"${d.data().name || d.id}"`);
      const others = owned.docs.length - visible.length;
      if (others) names.push(names.length ? `${plural(others, "other workspace")}` : plural(others, "workspace"));
      const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
      const fix = visible.length ? "Assign another owner there first (Sub-Accounts, Edit Details)" : "Ask the agency owner to assign another owner there first";
      throw precondition(`${personLabel(target, "This person")} is the owner of ${list}. ${fix}, then delete the login.`);
    }
  }

  async function deleteWhere(coll, field, value) {
    let n = 0;
    for (;;) {
      const snap = await col(coll).where(field, "==", value).limit(200).get();
      if (snap.empty) break;
      for (const d of snap.docs) { await col(coll).doc(d.id).delete(); n++; }
      if (snap.docs.length < 200) break;
    }
    return n;
  }

  /** Puts back the status a profile had before a login deletion that then failed (only if nothing changed it since). */
  async function restoreAfterFailedDeletion(ref, callerUid, startedAt, statusBefore) {
    try {
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? snap.data() : null;
        if (!cur || cur.login_deletion_started_at !== startedAt || cur.login_deletion_started_by !== callerUid) return;
        // The status comes from what this call read, never from the stored copy (a profile field its owner could edit).
        const { login_deletion_started_at: _a, login_deletion_started_by: _b, status_before_login_deletion: _c, status: _d, ...rest } = cur;
        tx.set(ref, statusBefore === null || statusBefore === undefined ? rest : { ...rest, status: statusBefore });
      });
    } catch (err) {
      console.warn("[deletion] could not restore the profile after a failed login deletion:", err?.message);
    }
  }

  /**
   * Deletes one person: sign-in, profile, their own connected mailbox / calendar tokens and their bell notifications.
   * Records they created or own (contacts, deals, tasks, notes, messages, workflows ...) are NOT touched.
   *
   * The decision is one transaction: it reads the target (and, for an agency owner, the agency's other owners), checks
   * that the caller may do it, and marks the profile "suspended" (login_deletion_started_*). Two owners deleting each
   * other at the same moment: the second transaction sees the first one's mark and is refused as the last active owner.
   * If removing the sign-in then fails, the profile gets its status back and the call can be repeated.
   */
  async function deleteStaffLogin({ targetUid, caller, viaAccountId = null }) {
    const uid = String(targetUid || "");
    if (!uid || uid.includes("/")) throw notAllowed();
    const ref = col("Users").doc(uid);
    const startedAt = iso(clock());
    const target = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const t = snap.exists ? { id: uid, ...snap.data() } : null;
      await assertMayDeleteLogin(caller, t, viaAccountId, (q) => tx.get(q));
      const { id: _id, ...data } = t;
      tx.set(ref, {
        ...data, status: "suspended", status_before_login_deletion: t.status ?? null,
        login_deletion_started_at: startedAt, login_deletion_started_by: caller.uid,
      });
      return t;
    });

    // Sign-in first: if anything after this fails, the person is already unable to get in and the call can be repeated.
    let login = "deleted";
    if (auth) {
      try {
        let record = null;
        try {
          record = await auth.getUser(uid);
        } catch (err) {
          if (err?.code !== "auth/user-not-found") throw err;
          login = "already_gone";
        }
        if (record) {
          const claims = record.customClaims || {};
          const isMember = (Array.isArray(claims.member_of) && claims.member_of.length > 0) || claims.portal_login === true;
          if (isMember) {
            // Also a course / membership login of a portal: that login is not ours to remove. End the staff sessions.
            await auth.revokeRefreshTokens(uid);
            login = "kept_member_login";
          } else {
            await auth.deleteUser(uid);
          }
        }
      } catch (err) {
        await restoreAfterFailedDeletion(ref, caller.uid, startedAt, target.status);
        throw err;
      }
    }
    const removed = {
      mailbox_connections: await deleteWhere("OAuthConnections", "uid", uid),
      calendar_connections: await deleteWhere("CalendarConnections", "uid", uid),
      media_connections: await deleteWhere("MediaConnection", "uid", uid), // their Google Drive / Canva for Media Storage
      notifications: await deleteWhere("Notification", "user_id", uid),
      notification_emails: await deleteWhere("NotificationEmail", "user_id", uid),
      push_devices: await deleteWhere("PushDevice", "user_id", uid),
    };
    // Suggestions board: their posts and comments stay, without their name; their votes and follows go.
    const board = await eraseUserFromIdeas(db, uid, { removeFile });
    const support = await eraseUserFromSupport(db, uid, { removeFile }); // their requests, with every message and screenshot
    await col("Users").doc(uid).delete();

    const name = personLabel(target, uid);
    await writeAudit({
      agencyId: target.agency_id || caller.profile?.agency_id || null, subAccountId: viaAccountId || null, actor: caller,
      action: "team.login_deleted", targetType: "user", targetId: uid,
      summary: `Deleted the login of ${name}${target.email && target.email !== name ? ` (${target.email})` : ""}. Their records were kept.`,
      metadata: {
        // The audit entry is what still says who this uid was, for records that name it.
        name: target.display_name || target.full_name || null, email: target.email || null, role: target.role || null,
        workspaces: Array.isArray(target.assigned_subaccounts) ? target.assigned_subaccounts.slice(0, 20) : [],
        login, ...removed, suggestions_made_anonymous: board.posts + board.comments, support_requests_deleted: support.requests,
      },
    });
    await tellAgencyOwners(target.agency_id, {
      title: `The login of ${name} was deleted`,
      body: `${callerEmail(caller) || "An admin"} deleted it. The records they created were kept.`,
      link: "/team",
      dedupe: `login_deleted_${uid}`,
      except: [caller.uid],
    });
    const agency = await loadDoc("Agency", target.agency_id).catch(() => null);
    await mail(target.email, {
      subject: "Your login was deleted",
      text: [
        `Your login${agency?.name ? ` to ${agency.name}` : ""} was deleted by an administrator. You can no longer sign in with it, and your connected mailboxes, calendars and notifications were removed.`,
        "Records you created for the business stay with the business. If you think this is a mistake, contact your administrator.",
      ].join("\n\n"),
    });
    return { ok: true, login, ...removed };
  }

  return {
    workspaceStatus, requestWorkspaceDeletion, undoWorkspaceDeletion,
    agencyStatus, requestAgencyDeletion, undoAgencyDeletion, agencyPendingDeletion,
    deleteStaffLogin, legalHolds,
  };
}

module.exports = { createDeletionService, DeletionError, NOTIFICATION_TYPE, windowLabel, sameName };
