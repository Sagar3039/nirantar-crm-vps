/**
 * In-app notifications (the top-bar bell). One `Notification` doc per (event, person):
 *
 *   { user_id, sub_account_id, sub_account_name, agency_id, type, title, body, link, record_id, contact_id,
 *     read: false, created_at }
 *
 * Only server code writes them (firestore.rules: the owner may flip read / read_at and delete their own). Every
 * helper here NEVER throws: a notification must not break or block the action it reports.
 *
 * Who gets what:
 *   writeNotification(uid, entry, dedupeId, opts) - one person. Skipped when the person is gone / not active, has
 *                     Users/{uid}.notifications.in_app === false, or has notifications[opts.pref] === false.
 *                     The same event is also emailed when the person's email switches say so, with the bell on or off
 *                     (lib/notifyEmail.js: queued here, sent by the minute job). opts.email: false when the event is
 *                     already emailed another way, else { id, text, rows, platform } (queueNotificationEmail).
 *   notifyMany(uids, entry, dedupePrefix, opts)    - several people (uids or loaded user objects { uid, ... }),
 *                     deduped, minus opts.exclude (uids or emails). Returns the uids that were written.
 *   subAccountAdmins(accountId)                    - active admins of a sub-account (role there sub_account_admin /
 *                     sub_account_owner, the sub-account's own role winning over the account-wide one) + its owner_uid.
 *   agencyOwners(agencyId)                         - active agency owners of an agency.
 *
 * `createNotifier(db)` binds the same helpers to another Firestore (the billing service passes its injected db).
 *
 * Types the bell knows (icons in the browser): new_lead, new_deal, deal_assigned, appointment_booked,
 * appointment_cancelled, task_assigned, client_reply, form_submitted, payment_received, payment_failed,
 * review_received, missed_call, subaccount_created, access_request, access_request_resolved, workflow, document,
 * account_deletion (dataRights/deletion.js: a workspace / the agency was scheduled for deletion, or a login deleted),
 * suggestion_update / suggestion_answer (agency/ideas.js: a suggestion they follow changed status / the team replied),
 * suggestion_new (platform admins: new suggestions, one entry an hour),
 * support_reply / support_status (support/service.js: the team answered their request / changed its status),
 * support_new (platform admins: new support messages, one entry an hour),
 * email_paused (growth/emailGuard.js: bulk email of a workspace is stopped for bounces or spam reports),
 * bulk_action (lib/bulkActionRecord.js: a bulk action they started - import, delete, tags, bulk message - is finished),
 * contact_assigned (automation/staffNotify.js: an existing contact was handed to them),
 * estimate_answered (a customer accepted or declined an estimate),
 * social_post_failed (social/publisher.js: a scheduled post did not go out),
 * connection_lost (lib/connectionLost.js: their mailbox or calendar has to be connected again).
 */

const { queueNotificationEmail } = require("./notifyEmail");

const NOTIFICATION_TYPES = Object.freeze([
  "new_lead", "new_deal", "deal_assigned", "appointment_booked", "appointment_cancelled", "task_assigned", "client_reply",
  "form_submitted", "payment_received", "payment_failed", "review_received", "missed_call", "subaccount_created",
  "access_request", "access_request_resolved", "workflow", "document", "account_deletion",
  "suggestion_update", "suggestion_answer", "suggestion_new",
  "support_reply", "support_status", "support_new",
  "email_paused",
  "contact_assigned", "estimate_answered", "social_post_failed", "connection_lost", "bulk_action",
]);

const ADMIN_ROLES = ["sub_account_admin", "sub_account_owner", "subaccount_admin"];
/** Every role guard.isAgencyOwner treats as an agency owner (agency_owner + legacy names). */
const AGENCY_OWNER_ROLES = ["agency_owner", "agency_admin", "admin", "owner"];

/** Firestore-safe doc id: [A-Za-z0-9_-], at most 300 chars. */
const safeId = (s) => String(s || "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300);

const isActive = (u) => Boolean(u) && (u.status || "active") === "active";

/**
 * In-app paths only ("/account/x/contacts"): one leading slash not followed by another slash or a backslash, no
 * whitespace, control characters or backslashes anywhere ("//evil.com", "/\evil.com", "/\tevil.com" are external
 * links in a browser). Returns null when unsafe.
 */
const cleanLink = (link) => {
  const s = String(link ?? "");
  return /^\/(?![/\\])/.test(s) && !/[\s\\\u0000-\u001f\u007f]/.test(s) ? s.slice(0, 500) : null;
};

/** Where an entry with an unsafe (or no) link points instead. */
const fallbackLink = (entry) => (/^[A-Za-z0-9_-]{1,128}$/.test(String(entry?.sub_account_id || "")) ? `/account/${entry.sub_account_id}/dashboard` : "/dashboard");

/** Is this person an admin of `accountId`? The role recorded for that sub-account wins over the account-wide role. */
function isAdminOf(user, accountId) {
  const scoped = user?.subaccount_access?.[accountId]?.role;
  if (scoped) return ADMIN_ROLES.includes(scoped);
  return ADMIN_ROLES.includes(user?.role);
}

function createNotifier(dbArg) {
  const getDb = typeof dbArg === "function" ? dbArg : () => dbArg;

  async function loadUser(uid) {
    if (!uid || typeof uid !== "string") return null;
    try {
      const snap = await getDb().collection("Users").doc(uid).get();
      return snap.exists ? { uid: snap.id || uid, ...snap.data() } : null;
    } catch (err) {
      console.warn("[notify] user not loaded:", err?.message);
      return null;
    }
  }

  /**
   * Writes one bell entry. entry: { type, title, body, link, sub_account_id?, sub_account_name?, agency_id?,
   * record_id?, contact_id?, extra? }. opts: { user (already loaded Users doc, skips the read), pref (a
   * notifications.* switch that must not be false), email (see the file comment) }. Returns true when the bell entry
   * was written.
   */
  async function writeNotification(uid, entry, dedupeId, opts = {}) {
    try {
      if (!uid || !entry || !entry.type) return false;
      const user = opts.user && (opts.user.uid || opts.user.id) === uid ? opts.user : await loadUser(uid);
      if (!isActive(user)) return false;
      const prefs = user.notifications || {};
      if (opts.pref && prefs[opts.pref] === false) return false;
      if (opts.email !== false) await queueNotificationEmail(getDb(), { ...user, uid }, { ...entry, link: cleanLink(entry.link) || fallbackLink(entry) }, dedupeId, opts.email || {});
      if (prefs.in_app === false) return false;
      const col = getDb().collection("Notification");
      const ref = dedupeId ? col.doc(safeId(dedupeId)) : col.doc();
      await ref.set({
        user_id: uid,
        sub_account_id: entry.sub_account_id || null,
        sub_account_name: String(entry.sub_account_name || "").slice(0, 200),
        agency_id: entry.agency_id || null,
        type: String(entry.type),
        title: String(entry.title || "").slice(0, 200),
        body: String(entry.body || "").slice(0, 300),
        link: cleanLink(entry.link) || fallbackLink(entry),
        record_id: entry.record_id || null,
        contact_id: entry.contact_id || null,
        ...(entry.extra && typeof entry.extra === "object" ? entry.extra : {}),
        read: false,
        created_at: new Date().toISOString(),
      });
      return true;
    } catch (err) {
      console.warn(`[notify] ${entry?.type || "notification"} not written:`, err?.message);
      return false;
    }
  }

  /**
   * Same entry to several people. `people`: uids or user objects ({ uid, ...Users doc }). opts.exclude: uids / emails
   * that must not get it (whoever did the thing). Dedupe id per person: `${dedupePrefix}_${uid}`. Returns written uids.
   */
  async function notifyMany(people, entry, dedupePrefix, opts = {}) {
    const out = [];
    try {
      const exclude = new Set((opts.exclude || []).filter(Boolean).map((x) => String(x).toLowerCase()));
      const seen = new Set();
      for (const p of people || []) {
        const uid = typeof p === "string" ? p : p?.uid || p?.id;
        if (!uid || seen.has(uid)) continue;
        seen.add(uid);
        const email = typeof p === "object" && p?.email ? String(p.email).toLowerCase() : "";
        if (exclude.has(String(uid).toLowerCase()) || (email && exclude.has(email))) continue;
        const user = typeof p === "object" ? { ...p, uid } : undefined;
        if (await writeNotification(uid, entry, dedupePrefix ? `${dedupePrefix}_${uid}` : null, { ...opts, user })) out.push(uid);
      }
    } catch (err) {
      console.warn("[notify] notifyMany stopped:", err?.message);
    }
    return out;
  }

  /**
   * Active admins of a sub-account (+ its owner_uid). `sub` may be passed when already loaded. Returns user objects.
   * Members (assigned_subaccounts) whose role there is admin, plus people given admin of it directly through
   * subaccount_access[acc].role (server-granted, possibly without the assignment).
   */
  async function subAccountAdmins(accountId, sub = undefined) {
    const out = new Map();
    if (!accountId) return [];
    try {
      const db = getDb();
      let subAccount = sub;
      if (subAccount === undefined) {
        const s = await db.collection("SubAccount").doc(accountId).get();
        subAccount = s.exists ? s.data() : null;
      }
      const consider = (d) => {
        const u = { uid: d.id, ...d.data() };
        if (!isActive(u) || u.subaccount_access?.[accountId]?.status === "suspended") return;
        if (isAdminOf(u, accountId)) out.set(u.uid, u);
      };
      const snap = await db.collection("Users").where("assigned_subaccounts", "array-contains", accountId).limit(500).get();
      snap.docs.forEach(consider);
      if (/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) {
        try {
          const scoped = await db.collection("Users").where(`subaccount_access.${accountId}.role`, "in", ADMIN_ROLES).limit(100).get();
          scoped.docs.forEach(consider);
        } catch (err) {
          console.warn("[notify] scoped sub-account admins not loaded:", err?.message);
        }
      }
      const ownerUid = subAccount?.owner_uid;
      if (ownerUid && !out.has(ownerUid)) {
        const owner = await loadUser(ownerUid);
        if (isActive(owner) && owner.subaccount_access?.[accountId]?.status !== "suspended") out.set(ownerUid, owner);
      }
    } catch (err) {
      console.warn("[notify] sub-account admins not loaded:", err?.message);
    }
    return [...out.values()];
  }

  /** Active agency owners of an agency (every role guard.isAgencyOwner accepts). Returns user objects. */
  async function agencyOwners(agencyId) {
    if (!agencyId) return [];
    try {
      const snap = await getDb().collection("Users").where("agency_id", "==", agencyId).where("role", "in", AGENCY_OWNER_ROLES).limit(100).get();
      return snap.docs.map((d) => ({ uid: d.id, ...d.data() })).filter(isActive);
    } catch (err) {
      console.warn("[notify] agency owners not loaded:", err?.message);
      return [];
    }
  }

  /** subAccountAdmins, or the agency owners when the sub-account has no admin of its own. */
  async function subAccountManagers(accountId, sub = undefined) {
    let subAccount = sub;
    if (subAccount === undefined) {
      try {
        const s = await getDb().collection("SubAccount").doc(accountId).get();
        subAccount = s.exists ? s.data() : null;
      } catch {
        subAccount = null;
      }
    }
    const admins = await subAccountAdmins(accountId, subAccount);
    return admins.length ? admins : agencyOwners(subAccount?.agency_id);
  }

  return { writeNotification, notifyMany, subAccountAdmins, agencyOwners, subAccountManagers, loadUser };
}

const defaultNotifier = createNotifier(() => require("./admin").db);

/** "$12.50" (or "12.50 INR" when the currency is unknown to Intl). */
function formatMoney(cents, currency = "usd") {
  const amount = (Number(cents) || 0) / 100;
  try {
    const cur = String(currency || "usd").toUpperCase();
    return new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", { style: "currency", currency: cur }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${String(currency || "").toUpperCase()}`.trim();
  }
}

module.exports = {
  ...defaultNotifier,
  createNotifier,
  isAdminOf,
  safeId,
  cleanLink,
  formatMoney,
  NOTIFICATION_TYPES,
};
