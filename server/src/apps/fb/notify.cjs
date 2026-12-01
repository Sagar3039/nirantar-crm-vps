/**
 * VPS stand-in for functions/src/lib/notify.js (the top-bar bell): entries go to `staff_notifications`
 * (201_workflows.sql, the table the VPS bell reads), with email_status 'pending' when the person's email switches
 * say so (lib/notifyEmail.js wantsEmail; the email module sends pending copies). Same skip rules as Firebase: gone /
 * inactive people, notifications.in_app === false, notifications[opts.pref] === false. Never throws.
 *
 * createNotifier(getDb, { queueEmails: true }) (customer support + suggestions board, src/support): the Firebase
 * behaviour in full. The e-mail is queued as a NotificationEmail document in getDb() (notifyEmail.cjs
 * queueNotificationEmail: the Firebase template, digest window, per-event id opts.email.id, "platform" sender) and
 * sent by its flush job, also when the bell is switched off; the bell row then has no email_status (the plain-text
 * staff e-mail of the dispatcher would be a second copy). A second write with the same id REPLACES the bell entry
 * (Firestore set(): a second answer on a request shows again, unread), as functions/src/lib/notify.js does.
 */
"use strict";
const { wantsEmail, queueNotificationEmail } = require("./notifyEmail.cjs");

const safeId = (s) => String(s || "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300);
const isActive = (u) => Boolean(u) && (u.status || "active") === "active";
const ADMIN_ROLES = ["sub_account_admin", "sub_account_owner", "subaccount_admin"];
const AGENCY_OWNER_ROLES = ["agency_owner", "agency_admin", "admin", "owner"];

function createNotifier(getDb, { queueEmails = false } = {}) {
  const db = () => (typeof getDb === "function" ? getDb() : getDb);
  const pool = () => db().pool;

  async function loadUser(uid) {
    const snap = await db().collection("Users").doc(String(uid)).get();
    return snap.exists ? { uid: String(uid), ...snap.data() } : null;
  }

  async function writeNotification(uid, entry, dedupeId, opts = {}) {
    try {
      if (!uid || typeof uid !== "string") return false;
      const user = typeof opts.user === "object" && opts.user ? opts.user : await loadUser(uid);
      if (!isActive(user)) return false;
      const prefs = user.notifications && typeof user.notifications === "object" ? user.notifications : {};
      if (opts.pref && prefs[opts.pref] === false) return false;
      if (queueEmails && opts.email !== false) {
        const link = cleanLink(entry.link) || "/notifications";
        await queueNotificationEmail(db(), { ...user, uid }, { ...entry, link }, dedupeId ? safeId(dedupeId) : null, opts.email && typeof opts.email === "object" ? opts.email : {});
      }
      if (prefs.in_app === false) return false;
      const email = !queueEmails && opts.email !== false && wantsEmail(user, entry.type);
      const id = safeId(dedupeId || `${entry.type}_${entry.record_id || Date.now()}_${uid}`);
      const { rowCount } = await pool().query(
        `INSERT INTO staff_notifications (id, user_id, sub_account_id, sub_account_name, agency_id, type, title, body, link, record_id, contact_id, email_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (id) DO ${queueEmails
    ? `UPDATE SET sub_account_id = EXCLUDED.sub_account_id, sub_account_name = EXCLUDED.sub_account_name, agency_id = EXCLUDED.agency_id, type = EXCLUDED.type,
         title = EXCLUDED.title, body = EXCLUDED.body, link = EXCLUDED.link, record_id = EXCLUDED.record_id, contact_id = EXCLUDED.contact_id,
         read = false, read_at = NULL, created_at = now(), updated_at = now() WHERE staff_notifications.user_id = EXCLUDED.user_id`
    : "NOTHING"}`,
        [id, uid, entry.sub_account_id || null, String(entry.sub_account_name || ""), entry.agency_id || null, String(entry.type || "workflow"),
          String(entry.title || "").slice(0, 300), String(entry.body || "").slice(0, 2000), entry.link || null, entry.record_id || null, entry.contact_id || null, email ? "pending" : null],
      );
      return rowCount > 0;
    } catch (err) {
      console.warn("[notify] notification not written:", err?.message);
      return false;
    }
  }

  async function notifyMany(uids, entry, dedupePrefix, opts = {}) {
    const exclude = new Set((opts.exclude || []).map((x) => String(x).toLowerCase()));
    const done = [];
    const seen = new Set();
    for (const u of uids || []) {
      const uid = typeof u === "string" ? u : u?.uid || u?.id;
      if (!uid || seen.has(uid) || exclude.has(String(uid).toLowerCase()) || (u?.email && exclude.has(String(u.email).toLowerCase()))) continue;
      seen.add(uid);
      if (await writeNotification(uid, entry, `${dedupePrefix}_${uid}`, { ...opts, user: typeof u === "object" ? u : undefined })) done.push(uid);
    }
    return done;
  }

  /** Active admins of a sub-account (its own role first) + its owner_uid. */
  async function subAccountAdmins(accountId) {
    try {
      const { rows } = await pool().query(
        `SELECT u.id FROM users u LEFT JOIN user_subaccount_access a ON a.user_id = u.id AND a.sub_account_id = $1
          WHERE coalesce(u.status, 'active') = 'active'
            AND (coalesce(a.role, CASE WHEN $1 = ANY (u.assigned_subaccounts) THEN u.role END) = ANY ($2::text[]))
          UNION SELECT owner_uid FROM sub_accounts WHERE id = $1 AND owner_uid IS NOT NULL`,
        [accountId, ADMIN_ROLES],
      );
      return rows.map((r) => r.id).filter(Boolean);
    } catch {
      return [];
    }
  }

  async function agencyOwners(agencyId) {
    try {
      const { rows } = await pool().query("SELECT id FROM users WHERE agency_id = $1 AND role = ANY ($2::text[]) AND coalesce(status, 'active') = 'active'", [agencyId, AGENCY_OWNER_ROLES]);
      return rows.map((r) => r.id);
    } catch {
      return [];
    }
  }

  return { writeNotification, notifyMany, subAccountAdmins, agencyOwners };
}

const defaultNotifier = createNotifier(() => require("./admin.cjs").db);
const formatMoney = (cents, currency = "USD") => {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format((Number(cents) || 0) / 100);
  } catch {
    return `${currency} ${((Number(cents) || 0) / 100).toFixed(2)}`;
  }
};
const cleanLink = (l) => (/^\/(?![/\\])/.test(String(l || "")) ? String(l) : null);

module.exports = { ...defaultNotifier, createNotifier, safeId, cleanLink, formatMoney, isAdminOf: () => false };
