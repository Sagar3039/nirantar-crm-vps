/**
 * Tenancy extras on the VPS (ports of the Firebase callables, same data / answers / checks / audit entries):
 *
 *   requestAccess / resolveAccessRequest   access/requestAccess.js ("Request access" / "Ask to upgrade"); AccessRequest
 *                                          rows in access_requests, bell entries in staff_notifications. The grant and
 *                                          the claim of the request are one transaction here (Firebase claimed first
 *                                          and put the request back when the grant failed).
 *   listAccessRequests                     the AccessRequestsPanel query (recipients CONTAINS me, [sub-account,] pending)
 *   getBrandSettings / saveBrandSettings   BrandSettings/{accountId} (firestore.rules: read = tenant read, write =
 *                                          Marketing edit; no audit entry, as on Firebase)
 *   exportAccountData                      accountExport.js + dataRights/exportService.js: start / run / status /
 *                                          download of a full workspace export. Every PostgreSQL table of the workspace
 *                                          (rows with its sub_account_id, scrubbed by the vendored dataRights/scrub.js)
 *                                          as <table>.ndjson in one zip (vendored dataRights/zip.js) in the files store
 *                                          (exports/<acc>/<id>/), 15-minute signed download link, 24 h kept
 *   accountDeletion                        dataRights/api.js: workspace_status / request_workspace / undo_workspace
 *                                          (a workspace admin: SELF_DELETION_GRACE_DAYS, undo only of a deletion the
 *                                          workspace asked for; an agency owner: 24 h); agency_status / request_agency /
 *                                          undo_agency (an agency owner: AGENCY_DELETION_GRACE_DAYS, the request in
 *                                          account_deletion_requests, src/billing/accountDeletion.js; the daily
 *                                          deletion sweep purges after the window). delete_login is not on the VPS
 *                                          (Firebase Auth admin): "unimplemented".
 *   snapshots                              snapshots.js, vendored unchanged, on the Firestore-shaped store of
 *                                          ./snapshotStore.js (components without a VPS table are reported in
 *                                          `not_on_vps` instead of being written)
 */
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { withTx } from "../db/tx.js";
import * as tenancy from "../repo/tenancy.js";
import { isId } from "../lib/ids.js";
import { hit } from "../lib/rateLimit.js";
import { authorize } from "../auth/permissions.js";
import { agencyAccess, moduleGateMessage } from "../billing/service.js";
import { getAccount } from "../billing/accounts.js";
import { core } from "../billing/core.js";
import { createAgencyDeletion } from "../billing/accountDeletion.js";
import { writeBuffer, signPath, diskPath, removeObject, statObject } from "../files/store.js";
import { writeAudit, requestInfo } from "./audit.js";
import { revokeNow } from "../auth/sessions.js";
import { snapshotStore, NOT_ON_VPS } from "./snapshotStore.js";
import {
  fail, activeCaller, requireAccountAccess, requireSubAccountAdmin, requireAgencyOwner, isPlatformAdmin, isAgencyOwner, isSubAccountAdmin, isAgencyOwnerOf,
  assignedOf, actorOf, mutateUser, renderMail, PERMISSION_ACTION_MAP, EXTRA_ACTION_MAP, normalizeStaffPermissions, describePermissionChanges,
} from "./people.js";

const require = createRequire(import.meta.url);
const { scrub } = require("./vendor/scrub.cjs");
const { zipEntry, zipDirectory } = require("./vendor/zip.cjs");
const snapshotsVendor = require("./vendor/snapshots.cjs");
const { wantsEmail } = require("../apps/fb/notifyEmail.cjs");

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR = 3600000;
const J = (v) => JSON.stringify(v ?? null);
const iso = (ms) => new Date(ms).toISOString();

/* ---- access requests (access/requestAccess.js, same constants and texts) -------------------------------------- */

const DAILY_LIMIT = 20;
const ALREADY_ANSWERED = "This request was already answered.";
const MODULE_CONFIG = Object.freeze({
  ai_agents: ["AI Agents", { manage_agents: "View & manage AI agents" }],
  account_tools: ["Account Tools", { custom_fields: "Manage custom fields and custom values", domains: "Manage URL redirects", integrations: "Configure the website chat widget" }],
  automation: ["Automation", { view_workflows: "View automation workflows", edit_workflows: "Create and edit automation workflows", delete_workflows: "Delete workflows", publish_workflows: "Publish and activate workflows" }],
  calendars: ["Calendars", { view_appointments: "View calendar appointments", book_appointments: "Book and schedule appointments", cancel_appointments: "Cancel and remove appointments", edit_availability: "Manage calendar settings and availability" }],
  contacts: ["Contacts", { view_contacts: "View contact records", edit_contacts: "Create and edit contacts", delete_contacts: "Delete contacts permanently", export_contacts: "Export contacts to CSV", import_contacts: "Import contacts from CSV", bulk_actions: "Perform bulk contact operations" }],
  conversations: ["Conversations", { view_conversations: "View conversation threads", send_sms: "Send SMS messages", send_email: "Send emails to contacts", make_calls: "Make live phone calls via dialer", delete_messages: "Delete conversation messages" }],
  opportunities: ["Opportunities", { view_deals: "View pipeline and deals", create_deals: "Create new opportunities", edit_deals: "Move deals between pipeline stages", delete_deals: "Delete opportunity cards" }],
  payments: ["Payments", { view_payments: "View transactions and revenue", record_payments: "Record manual payments and invoices", refund_payments: "Issue refunds" }],
});
const MODULE_PERMISSIONS = Object.freeze(Object.fromEntries(Object.entries(MODULE_CONFIG).map(([id, [, subs]]) => [id, Object.keys(subs)])));
const RECORDINGS_LABEL = "Access Call Recordings";
const VIEW_BOX = Object.freeze({ automation: "view_workflows", calendars: "view_appointments", contacts: "view_contacts", conversations: "view_conversations", opportunities: "view_deals", payments: "view_payments" });
const ADMIN_ROLES = ["sub_account_admin", "sub_account_owner", "subaccount_admin"];
const AGENCY_OWNER_ROLES = ["agency_owner", "agency_admin", "admin", "owner"];

const oneLine = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const multiLine = (v, max) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
const cleanKey = (v) => String(v ?? "").trim().replace(/[^A-Za-z0-9_:*.-]/g, "").slice(0, 80);
const cleanPath = (v) => {
  const s = String(v ?? "").trim().slice(0, 200);
  return /^\/(?![/\\])/.test(s) && !/[\s\\\u0000-\u001f\u007f]/.test(s) ? s : "";
};
const safeId = (s) => String(s || "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300);
const cleanLink = (link) => {
  const s = String(link ?? "");
  return /^\/(?![/\\])/.test(s) && !/[\s\\\u0000-\u001f\u007f]/.test(s) ? s.slice(0, 500) : null;
};

export function grantableKey(key) {
  if (key === "recordings") return { module: "calling", sub: "recordings", flagOnly: true };
  const [mod, sub, ...rest] = String(key || "").split(":");
  if (rest.length || !Object.prototype.hasOwnProperty.call(MODULE_PERMISSIONS, mod)) return null;
  if (sub === undefined) return { module: mod, sub: null };
  return MODULE_PERMISSIONS[mod].includes(sub) ? { module: mod, sub } : null;
}
export function keyLabel(key) {
  const t = grantableKey(key);
  if (!t) return null;
  if (t.flagOnly) return RECORDINGS_LABEL;
  const [name, subs] = MODULE_CONFIG[t.module];
  return t.sub ? `${name}: ${subs[t.sub]}` : name;
}
export function parseRequest(data) {
  const d = data && typeof data === "object" ? data : {};
  const accountId = d.accountId === undefined || d.accountId === null || d.accountId === "" ? null : d.accountId;
  if (accountId !== null && (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId))) throw fail("invalid-argument", "accountId is not valid.");
  if (!["role", "plan"].includes(d.kind)) throw fail("invalid-argument", "kind must be \"role\" or \"plan\".");
  const key = cleanKey(d.key);
  if (!key) throw fail("invalid-argument", "key is required.");
  const label = keyLabel(key) || oneLine(d.label, 80) || key;
  return { accountId, kind: d.kind, key, label, note: multiLine(d.note, 300), path: cleanPath(d.path) };
}
export const requestDocId = (uid, accountId, kind, key) => safeId(`${uid}_${accountId || "agency"}_${kind}_${key}`);

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
function moduleWasOn(cur) {
  if (cur === true) return true;
  return isObj(cur) && Object.keys(cur).length > 0 && cur.enabled !== false && cur.view !== false && cur.read !== false;
}
function effectiveBox(cur, moduleId, box) {
  if (cur === true) return true;
  const actions = [
    ...Object.entries(PERMISSION_ACTION_MAP[moduleId] || {}).filter(([, boxes]) => boxes.includes(box)).map(([a]) => a),
    ...Object.entries(EXTRA_ACTION_MAP[moduleId] || {}).filter(([, b]) => b === box).map(([a]) => a),
  ];
  return actions.every((a) => (a === "delete" ? cur[a] === true : cur[a] !== false));
}
export function grantedModule(cur, target) {
  const curObj = isObj(cur) ? cur : {};
  if (target.flagOnly) return { ...curObj, [target.sub]: true };
  const wasOn = moduleWasOn(cur);
  const mod = {};
  for (const box of MODULE_PERMISSIONS[target.module]) {
    mod[box] = wasOn ? (typeof curObj[box] === "boolean" ? curObj[box] : effectiveBox(cur, target.module, box)) : curObj[box] === true;
  }
  mod.enabled = true;
  if (VIEW_BOX[target.module]) mod[VIEW_BOX[target.module]] = true;
  if (target.sub) mod[target.sub] = true;
  return normalizeStaffPermissions({ [target.module]: mod })[target.module];
}

const displayName = (p, fallback = "Someone") =>
  String(p?.display_name || p?.full_name || [p?.first_name, p?.last_name].filter(Boolean).join(" ") || p?.name || p?.email || fallback).trim().slice(0, 80);
const isActive = (u) => Boolean(u) && (u.status || "active") === "active";
const isSubAccountOwnerOf = (sub, uid) => Boolean(sub?.owner_uid && uid && sub.owner_uid === uid);
const notifyAdminOf = (u, acc) => { const scoped = u?.subaccount_access?.[acc]?.role; return scoped ? ADMIN_ROLES.includes(scoped) : ADMIN_ROLES.includes(u?.role); };

export function canUseSubAccount(profile, uid, sub, accountId) {
  if (!profile || !sub) return false;
  if (isPlatformAdmin(profile)) return true;
  if (isAgencyOwner(profile) && Boolean(sub.agency_id) && profile.agency_id === sub.agency_id) return true;
  if (profile.subaccount_access?.[accountId]?.status === "suspended") return false;
  if (isSubAccountOwnerOf(sub, uid)) return true;
  if (profile.subaccount_access?.[accountId]) return true;
  return assignedOf(profile).includes(accountId) && Boolean(sub.agency_id) && sub.agency_id === profile.agency_id;
}
const agencyRouted = (key) => String(key || "").startsWith("agency:") || key === "automation:copy_contact_target";

/* ---- bell (lib/notify.js on PostgreSQL) ------------------------------------------------------------------------ */

async function usersById(db, ids) {
  const out = [];
  for (const id of [...new Set(ids)]) {
    const u = await tenancy.getUserDoc(db, id);
    if (u) out.push({ ...u, uid: id });
  }
  return out;
}
export async function agencyOwners(db, agencyId) {
  if (!agencyId) return [];
  const { rows } = await db.query("SELECT id FROM users WHERE agency_id = $1 AND role = ANY ($2::text[]) ORDER BY id LIMIT 100", [agencyId, AGENCY_OWNER_ROLES]);
  return (await usersById(db, rows.map((r) => r.id))).filter(isActive);
}
export async function subAccountAdmins(db, accountId, sub) {
  if (!accountId) return [];
  const { rows } = await db.query(
    `SELECT id FROM users WHERE $1 = ANY (assigned_subaccounts)
     UNION SELECT user_id FROM user_subaccount_access WHERE sub_account_id = $1 AND role = ANY ($2::text[]) LIMIT 600`,
    [accountId, ADMIN_ROLES],
  );
  const out = (await usersById(db, rows.map((r) => r.id))).filter((u) => isActive(u) && u.subaccount_access?.[accountId]?.status !== "suspended" && notifyAdminOf(u, accountId));
  const ownerUid = sub?.owner_uid;
  if (ownerUid && !out.some((u) => u.uid === ownerUid)) {
    const owner = await tenancy.getUserDoc(db, ownerUid);
    if (isActive(owner) && owner.subaccount_access?.[accountId]?.status !== "suspended") out.push({ ...owner, uid: ownerUid });
  }
  return out;
}
/** writeNotification(uid, entry, dedupeId, { user }): same skip rules; email copy pending when the person wants one. */
export async function writeNotification(db, user, entry, dedupeId) {
  if (!user?.uid || !isActive(user)) return false;
  const prefs = isObj(user.notifications) ? user.notifications : {};
  if (prefs.in_app === false) return false;
  const link = cleanLink(entry.link) || (isId(String(entry.sub_account_id || "")) ? `/account/${entry.sub_account_id}/dashboard` : "/dashboard");
  await db.query(
    `INSERT INTO staff_notifications (id, user_id, sub_account_id, sub_account_name, agency_id, type, title, body, link, record_id, contact_id, email_status, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, link = EXCLUDED.link, read = false, read_at = NULL, data = EXCLUDED.data, created_at = now(), updated_at = now()`,
    [safeId(dedupeId), user.uid, entry.sub_account_id || null, String(entry.sub_account_name || "").slice(0, 200), entry.agency_id || null, String(entry.type),
      String(entry.title || "").slice(0, 200), String(entry.body || "").slice(0, 300), link, entry.record_id || null, entry.contact_id || null,
      wantsEmail(user, entry.type) ? "pending" : null, J(isObj(entry.extra) ? entry.extra : {})],
  );
  return true;
}

/* ---- the module ---------------------------------------------------------------------------------------------- */

export function createExtras({ pool, mail = null, appUrl = "", files = null, accounts = null, now = () => Date.now(), exportLimits = {}, authAdmin = null }) {
  const tx = (c, fn) => withTx(pool, c ? actorOf(c) : { type: "system" }, fn);
  const limit = async (bucket, key, perMinute) => {
    const r = await hit(pool, bucket, key, perMinute, { now: now() });
    if (!r.ok) throw fail("resource-exhausted", "Too many requests. Please wait a minute and try again.");
  };

  /** firestore.rules write checks for a sub-account record (locks, maintenance, module permission). */
  async function accountCtx(req, accountId, need) {
    const c = await requireAccountAccess(pool, req, accountId);
    const [locks, platform] = await Promise.all([tenancy.getLocks(pool, c.accountId), tenancy.getPlatformSetting(pool, "platform_config")]);
    const ctx = { uid: c.uid, token: c.token, profile: c.profile, accountId: c.accountId, subAccount: c.subAccount, locks, maintenance: platform?.maintenanceMode === true };
    const r = authorize(ctx, need);
    if (!r.ok) throw fail(r.code === "maintenance" ? "unavailable" : r.code === "unauthenticated" ? "unauthenticated" : "permission-denied", r.message);
    return c;
  }

  /* ---- BrandSettings ---- */

  async function getBrandSettings(req, accountId) {
    await requireAccountAccess(pool, req, accountId);
    const { rows } = await pool.query("SELECT doc FROM brand_settings WHERE id = $1", [accountId]);
    return { settings: rows[0] ? { ...rows[0].doc, id: accountId } : null };
  }

  async function saveBrandSettings(req, accountId, body = {}) {
    const c = await accountCtx(req, accountId, { module: "marketing", action: "edit" });
    if (!isObj(body)) throw fail("invalid-argument", "The brand settings must be an object.");
    const patch = {};
    for (const [k, v] of Object.entries(body)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)) throw fail("invalid-argument", `${k} is not a valid field name.`);
      if (k === "id" || v === undefined) continue;
      patch[k] = v;
    }
    if (Buffer.byteLength(J(patch)) > 200 * 1024) throw fail("invalid-argument", "The brand settings are too large.");
    // firestore.rules: the document names its own sub-account (docId == sub_account_id).
    if (patch.sub_account_id !== undefined && patch.sub_account_id !== accountId) throw fail("permission-denied", "This brand board belongs to another sub-account.");
    const t = iso(now());
    return tx(c, async (db) => {
      const { rows } = await db.query(
        `INSERT INTO brand_settings (id, sub_account_id, doc) VALUES ($1, $1, $2::jsonb)
         ON CONFLICT (id) DO UPDATE SET doc = brand_settings.doc || EXCLUDED.doc, updated_at = now() RETURNING doc`,
        [accountId, J({ ...patch, sub_account_id: accountId, updated_at: patch.updated_at || t })],
      );
      return { settings: { ...rows[0].doc, id: accountId } };
    });
  }

  /* ---- access requests ---- */

  async function recipientsFor(db, input, sub, caller, docId) {
    const { accountId, kind, key } = input;
    const out = [];
    const add = (users, link) => {
      for (const u of users) {
        if (!u?.uid || u.uid === caller.uid || out.some((x) => x.user.uid === u.uid)) continue;
        out.push({ user: u, link });
      }
    };
    const agencyId = sub?.agency_id || caller.profile?.agency_id || null;
    if (kind === "role" && agencyRouted(key)) {
      add(await agencyOwners(db, agencyId), `/settings?tab=team&request=${docId}`);
      return out;
    }
    if (kind === "role") {
      if (accountId) {
        const link = `/account/${accountId}/settings-account?tab=my-staff&request=${docId}`;
        const admins = (await subAccountAdmins(db, accountId, sub)).filter((u) => u.uid !== caller.uid);
        add(admins.length ? admins : await agencyOwners(db, sub?.agency_id), link);
      } else {
        add(await agencyOwners(db, agencyId), `/settings?tab=team&request=${docId}`);
      }
      return out;
    }
    add(await agencyOwners(db, agencyId), `/settings?tab=team&request=${docId}`);
    if (accountId && key.startsWith("billing:") && await isSaasClient(db, sub, accountId)) {
      add(await subAccountAdmins(db, accountId, sub), `/account/${accountId}/settings-account?tab=billing`);
    }
    return out;
  }

  async function isSaasClient(db, sub, accountId) {
    if (sub?.plan_kind === "saas" || sub?.saas_plan_id || sub?.created_via === "saas") return true;
    try {
      return (await getAccount(db, `sub_${accountId}`))?.plan_kind === "saas";
    } catch {
      return false;
    }
  }

  function entryTexts(input, requester, sub) {
    const { kind, key, label, note, accountId } = input;
    const subName = sub?.name || "";
    if (kind === "role") {
      const where = subName ? ` in ${subName}` : "";
      return {
        title: `${requester} asked for access to ${label}`,
        body: note || (accountId && !agencyRouted(key)
          ? `${requester} can't use ${label}${where}. You can turn it on in Settings > My Staff.`
          : `${requester} can't use ${label}${accountId ? where : ""}. You can change their access in Settings > Team.`),
      };
    }
    if (key.startsWith("billing:")) return { title: `${requester} asked about billing: ${label}`, body: note || `${subName || "The account"} needs attention: ${label}.` };
    return { title: `${requester} asked to upgrade for ${label}`, body: note || `${label} isn't included in ${subName ? `${subName}'s` : "the current"} plan.` };
  }

  /** Per-person daily cap on new requests (RateLimits access_request_<uid>_<day> on Firebase). */
  async function consumeDailyQuota(db, uid) {
    const day = new Date(Math.floor(now() / DAY_MS) * DAY_MS);
    const { rows } = await db.query(
      `INSERT INTO rate_limits (bucket, key, window_start, count) VALUES ('access_request', $1, $2, 1)
       ON CONFLICT (bucket, key, window_start) DO UPDATE SET count = rate_limits.count + 1 RETURNING count`,
      [String(uid).slice(0, 200), day],
    );
    if (rows[0].count > DAILY_LIMIT) throw fail("resource-exhausted", "You've sent a lot of access requests today. Please try again tomorrow.");
  }
  const notificationPrefix = (docId, count) => `access_request_${docId}_${count}`;

  async function requestAccess(req, data) {
    const caller = await activeCaller(pool, req);
    const input = parseRequest(data);
    let sub = null;
    if (input.accountId) {
      sub = await tenancy.getSubAccountDoc(pool, input.accountId);
      if (!sub) throw fail("not-found", "Sub-account not found.");
      if (!canUseSubAccount(caller.profile, caller.uid, sub, input.accountId)) throw fail("permission-denied", "You do not have access to this sub-account.");
    }
    const docId = requestDocId(caller.uid, input.accountId, input.kind, input.key);
    return tx(caller, async (db) => {
      const { rows } = await db.query("SELECT doc FROM access_requests WHERE id = $1 FOR UPDATE", [docId]);
      const existing = rows[0]?.doc || null;
      if (existing && existing.status === "pending" && Date.parse(existing.created_at) > now() - DAY_MS) {
        return { ok: true, duplicate: true, recipients: Array.isArray(existing.recipients) ? existing.recipients.length : 0 };
      }
      const targets = await recipientsFor(db, input, sub, caller, docId);
      if (!targets.length) return { ok: true, duplicate: false, recipients: 0 };
      await consumeDailyQuota(db, caller.uid);
      const requester = displayName(caller.profile, caller.token?.email || "Someone");
      const count = (Number(existing?.count) || 0) + 1;
      const at = iso(now());
      const agencyId = sub?.agency_id || caller.profile?.agency_id || null;
      const doc = {
        requester_uid: caller.uid, requester_name: requester, requester_email: caller.profile?.email || caller.token?.email || null,
        sub_account_id: input.accountId, sub_account_name: sub?.name || "", agency_id: agencyId, kind: input.kind, key: input.key, label: input.label,
        note: input.note, path: input.path, status: "pending", recipients: targets.map((t) => t.user.uid), count, granted: null, resolved_by: null,
        resolved_by_name: null, resolved_at: null, created_at: at, updated_at: at,
      };
      await db.query(
        `INSERT INTO access_requests (id, sub_account_id, agency_id, requester_uid, status, recipients, doc, created_at, updated_at) VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $7)
         ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, status = 'pending', recipients = EXCLUDED.recipients,
           doc = EXCLUDED.doc, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`,
        [docId, input.accountId, agencyId, caller.uid, doc.recipients, J(doc), at],
      );
      const { title, body } = entryTexts(input, requester, sub);
      for (const { user, link } of targets) {
        await writeNotification(db, user, {
          type: "access_request", title, body, link, sub_account_id: input.accountId, sub_account_name: sub?.name || "", agency_id: agencyId,
          record_id: docId, extra: { access_request_id: docId },
        }, `${notificationPrefix(docId, count)}_${user.uid}`);
      }
      return { ok: true, duplicate: false, recipients: targets.length };
    });
  }

  /** The caller may STILL answer it (requestAccess.js assertCanResolve). -> the sub-account when loaded. */
  async function assertCanResolve(req, caller, reqDoc) {
    const acc = reqDoc.sub_account_id || null;
    if (reqDoc.kind === "role" && acc && !agencyRouted(reqDoc.key)) return (await requireSubAccountAdmin(pool, req, acc)).subAccount;
    const p = caller.profile;
    if (isPlatformAdmin(p)) return null;
    if (isAgencyOwner(p) && reqDoc.agency_id && p.agency_id === reqDoc.agency_id) return null;
    if (acc && reqDoc.kind === "plan") {
      try { return (await requireSubAccountAdmin(pool, req, acc)).subAccount; } catch { /* fall through */ }
    }
    throw fail("permission-denied", "You can no longer answer this request.");
  }

  async function planGrant(db, reqDoc, target, sub) {
    const acc = reqDoc.sub_account_id;
    const uid = reqDoc.requester_uid;
    const person = await tenancy.getUserDoc(db, uid);
    if (!person) throw fail("failed-precondition", "That person no longer has an account.");
    if (person.status !== "active") throw fail("failed-precondition", "That person's account is not active.");
    if (isPlatformAdmin(person) || (isAgencyOwner(person) && sub?.agency_id && person.agency_id === sub.agency_id)
      || isSubAccountOwnerOf(sub, uid) || isSubAccountAdmin(person, acc)) return { already: true };
    const scoped = person.subaccount_access?.[acc];
    if (!assignedOf(person).includes(acc) && !scoped) throw fail("failed-precondition", "That person is no longer on this sub-account's team.");
    if (scoped?.status === "suspended") throw fail("failed-precondition", "That person is disabled in this sub-account.");
    const role = scoped?.role || person.role || "staff";
    if (role !== "staff") return { reason: "role", role };
    const before = (scoped && isObj(scoped.permissions) ? scoped.permissions : null) || person.permissions || {};
    const next = { ...JSON.parse(JSON.stringify(before)), [target.module]: grantedModule(before[target.module], target) };
    return { person, scoped, role, before, next };
  }

  async function resolveAccessRequest(req, data = {}) {
    const caller = await activeCaller(pool, req);
    const id = typeof data.id === "string" ? data.id.trim() : "";
    if (!/^[A-Za-z0-9_-]{1,300}$/.test(id)) throw fail("invalid-argument", "id is required.");
    if (!["granted", "dismissed"].includes(data.status)) throw fail("invalid-argument", "status must be \"granted\" or \"dismissed\".");
    const approve = data.status === "granted";
    const wantsGrant = approve && data.grant === true;
    const { rows } = await pool.query("SELECT doc FROM access_requests WHERE id = $1", [id]);
    if (!rows[0]) throw fail("not-found", ALREADY_ANSWERED);
    const reqDoc = { ...rows[0].doc, id };
    if (!isPlatformAdmin(caller.profile) && !(reqDoc.recipients || []).includes(caller.uid)) throw fail("permission-denied", "This request was not sent to you.");
    if (reqDoc.status !== "pending") throw fail("not-found", ALREADY_ANSWERED);
    const sub = await assertCanResolve(req, caller, reqDoc);
    const acc = reqDoc.sub_account_id || null;
    const target = wantsGrant && reqDoc.kind === "role" && acc ? grantableKey(reqDoc.key) : null;
    const subDoc = target ? sub || (await tenancy.getSubAccountDoc(pool, acc)) : sub;
    const resolver = displayName(caller.profile, "An admin");
    const count = Number(reqDoc.count) || 0;
    const out = await tx(caller, async (db) => {
      const plan = target ? await planGrant(db, reqDoc, target, subDoc) : null;
      if (plan?.reason) return { ok: true, granted: false, reason: plan.reason, role: plan.role };
      const cur = (await db.query("SELECT doc FROM access_requests WHERE id = $1 FOR UPDATE", [id])).rows[0]?.doc;
      if (!cur || cur.status !== "pending" || (Number(cur.count) || 0) !== count) throw fail("not-found", ALREADY_ANSWERED);
      const granted = Boolean(plan);
      const at = iso(now());
      if (plan?.next) {
        const entry = { ...(plan.scoped || {}), role: plan.role, permissions: plan.next, updated_at: at };
        await mutateUser(db, reqDoc.requester_uid, (u) => ({ ...u, subaccount_access: { ...(u.subaccount_access || {}), [acc]: entry }, updated_at: at }));
        const changes = describePermissionChanges(plan.before, plan.next);
        await writeAudit(db, {
          agencyId: subDoc?.agency_id || plan.person.agency_id || null, subAccountId: acc, actor: caller, action: "team.staff_updated", targetType: "user", targetId: reqDoc.requester_uid,
          summary: `Updated ${plan.person.email || plan.person.display_name || reqDoc.requester_uid} (permissions: ${(changes.join("; ") || `${target.module} on`).slice(0, 300)}) - approved access request`,
          metadata: { permission_changes: changes, access_request_id: id, created_sub_account_entry: !plan.scoped }, request: requestInfo(req),
        });
      }
      const doc = { ...cur, status: data.status, granted, resolved_by: caller.uid, resolved_by_name: resolver, resolved_at: at, updated_at: at };
      await db.query("UPDATE access_requests SET status = $2, doc = $3, updated_at = now() WHERE id = $1", [id, data.status, J(doc)]);
      const label = keyLabel(reqDoc.key) || reqDoc.label || reqDoc.key || "access";
      const requester = await tenancy.getUserDoc(db, reqDoc.requester_uid);
      if (requester) {
        await writeNotification(db, { ...requester, uid: reqDoc.requester_uid }, {
          type: "access_request_resolved", title: `Your request for ${label} was ${approve ? "approved" : "declined"}`,
          body: !approve ? `${resolver} declined it.` : granted ? "You have access now. Reload the page if it still looks locked." : `${resolver} approved it.`,
          link: reqDoc.path || (acc ? `/account/${acc}/dashboard` : "/dashboard"), sub_account_id: acc, sub_account_name: reqDoc.sub_account_name || "",
          agency_id: reqDoc.agency_id || null, record_id: id, extra: { access_request_id: id },
        }, `access_request_resolved_${id}_${count || 1}_${reqDoc.requester_uid}`);
      }
      const prefix = notificationPrefix(id, count || 1);
      await db.query("UPDATE staff_notifications SET read = true, read_at = now(), updated_at = now() WHERE id = ANY ($1::text[])",
        [(reqDoc.recipients || []).map((u) => safeId(`${prefix}_${u}`))]);
      return { ok: true, granted };
    });
    return out;
  }

  /** The panel's query: pending requests sent to me ([of one sub-account]); platform admins see the same (theirs). */
  async function listAccessRequests(req, query = {}) {
    const caller = await activeCaller(pool, req);
    const accountId = query.accountId ? String(query.accountId) : null;
    if (accountId && !isId(accountId)) throw fail("invalid-argument", "accountId is not valid.");
    const args = [caller.uid];
    let where = "status = 'pending' AND $1 = ANY (recipients)";
    if (accountId) { args.push(accountId); where += " AND sub_account_id = $2"; }
    const { rows } = await pool.query(`SELECT id, doc FROM access_requests WHERE ${where} ORDER BY created_at DESC LIMIT 200`, args);
    return { requests: rows.map((r) => ({ ...r.doc, id: r.id })) };
  }

  /* ---- data export (dataRights/exportService.js on PostgreSQL) ---- */

  const L = { keepHours: 24, perDay: 4, runBudgetMs: 30000, leaseMs: 130000, pageSize: 500, partBytes: 8 * 1024 * 1024, maxParts: 5000, linkMinutes: 15, recordDays: 30, maxFailures: 5, ...exportLimits };
  /** Tables never exported: delivery plumbing, rate limits, codes, credentials, OAuth state, server secrets. */
  const EXCLUDED_TABLES = new Set(["outbox", "outbox_deliveries", "rate_limits", "verification_codes", "twilio_credentials", "lead_ads_pages", "automation_secrets",
    "email_oauth_states", "app_platform_secrets", "app_social_credentials", "app_social_oauth_states", "tenant_locks", "account_exports", "audit_exports", "api_keys",
    "sub_accounts", "users", "user_subaccount_access", "automation_step_sends", "automation_state", "app_meta_seen", "app_meta_pending", "app_social_pending",
    "report_rollups", "report_rollup_meta", "schema_migrations", "stored_files", "app_whatsapp_connections", "email_mailboxes", "calendar_connections", "staff_notifications",
    "email_reply_routes", "media_zips", "media_connections"]);

  async function exportTables(db) {
    const { rows } = await db.query(
      `SELECT c.table_name, bool_or(c.column_name = 'id') AS has_id FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = current_schema()
        GROUP BY c.table_name HAVING bool_or(c.column_name = 'sub_account_id') ORDER BY c.table_name`,
    );
    return rows.map((r) => r.table_name).filter((t) => !EXCLUDED_TABLES.has(t) && !/(_secrets?|_credentials?|_tokens?|_oauth_states?)$/.test(t));
  }

  function exportView(id, job) {
    if (!job) return null;
    const expired = Date.parse(job.expires_at) <= now();
    const total = job.steps.length + 1;
    const done = job.status === "ready" ? total : Math.min(job.step, job.steps.length);
    return {
      id, status: expired && job.status !== "expired" ? "expired" : job.status, created_at: job.created_at, expires_at: job.expires_at,
      requested_by_email: job.requested_by_email || null, records: job.docs || 0, steps_done: done, steps_total: total,
      current: job.status === "running" ? job.steps[job.step] || null : null, size_bytes: job.file?.size || null, file_name: job.file?.name || null, error: job.error || null,
    };
  }
  const exportPrefix = (job, id) => `exports/${job.sub_account_id}/${id}/`;
  const slug = (s) => String(s || "").normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).toLowerCase();

  async function jobsOf(accountId) {
    const { rows } = await pool.query("SELECT id, doc FROM account_exports WHERE sub_account_id = $1 ORDER BY created_at DESC LIMIT 100", [accountId]);
    return rows.map((r) => ({ id: r.id, job: r.doc }));
  }
  const isLive = (job) => ["running", "finalizing", "ready"].includes(job.status) && Date.parse(job.expires_at) > now();
  const saveJob = (id, job) => pool.query("UPDATE account_exports SET doc = $2, updated_at = now() WHERE id = $1", [id, J(job)]);

  async function loadJob(accountId, exportId) {
    if (typeof exportId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(exportId)) throw fail("invalid-argument", "That export was not found.");
    const { rows } = await pool.query("SELECT doc FROM account_exports WHERE id = $1", [exportId]);
    if (!rows[0] || rows[0].doc.sub_account_id !== accountId) throw fail("not-found", "That export was not found.");
    return rows[0].doc;
  }

  async function startExport(accountId, who, sub, { fresh = false } = {}) {
    const all = await jobsOf(accountId);
    const live = all.find((x) => isLive(x.job));
    if (live && (live.job.status !== "ready" || !fresh)) return { job: exportView(live.id, live.job), created: false };
    if (all.filter((x) => Date.parse(x.job.created_at) > now() - DAY_MS).length >= L.perDay) {
      throw fail("resource-exhausted", `This workspace has already been exported ${L.perDay} times in the last 24 hours. Try again tomorrow.`);
    }
    const t = now();
    const id = randomBytes(12).toString("hex");
    const job = {
      sub_account_id: accountId, agency_id: sub?.agency_id || null, account_name: String(sub?.name || "").slice(0, 200), requested_by: who?.uid || null,
      requested_by_email: who?.email || null, status: "running", created_at: iso(t), updated_at: iso(t), expires_at: iso(t + L.keepHours * HOUR),
      cleanup_at: iso(t + L.keepHours * HOUR), steps: ["_workspace", "_team", ...(await exportTables(pool)), "_files"], step: 0, cursor: null, seq: 0, step_parts: 0,
      entries: [], counts: {}, docs: 0, removed: 0, lease_until: null, failures: 0,
    };
    await pool.query("INSERT INTO account_exports (id, sub_account_id, doc) VALUES ($1, $2, $3)", [id, accountId, J(job)]);
    return { job: exportView(id, job), created: true };
  }

  async function readExportPage(job, pageSize) {
    const acc = job.sub_account_id;
    const step = job.steps[job.step];
    if (step === "_workspace") {
      const sub = await tenancy.getSubAccountDoc(pool, acc);
      return { lines: sub ? [{ id: acc, data: sub }] : [], cursor: null };
    }
    if (step === "_team") {
      const { rows } = await pool.query("SELECT id FROM users WHERE $1 = ANY (assigned_subaccounts) ORDER BY id LIMIT 2000", [acc]);
      const lines = [];
      for (const r of rows) {
        const u = (await tenancy.getUserDoc(pool, r.id)) || {};
        lines.push({ id: r.id, plain: { uid: r.id, name: u.display_name || u.full_name || u.name || null, email: u.email || null,
          role: u.subaccount_access?.[acc]?.role || u.role || null, status: u.subaccount_access?.[acc]?.status || u.status || null } });
      }
      return { lines, cursor: null };
    }
    if (step === "_files") {
      const { rows } = await pool.query("SELECT path, size, content_type, updated_at FROM stored_files WHERE sub_account_id = $1 ORDER BY path LIMIT 20000", [acc]).catch(() => ({ rows: [] }));
      return { lines: rows.map((f) => ({ id: f.path, plain: { path: f.path, size_bytes: Number(f.size) || 0, content_type: f.content_type || null, updated: f.updated_at || null } })), cursor: null };
    }
    if (!/^[a-z_][a-z0-9_]*$/.test(step)) return { lines: [], cursor: null };
    const { rows } = await pool.query(
      `SELECT ctid::text AS _ctid, to_jsonb(t) AS row FROM ${step} t WHERE sub_account_id = $1 AND ($2::text IS NULL OR ctid > $2::tid) ORDER BY ctid LIMIT $3`,
      [acc, job.cursor?.after || null, pageSize],
    );
    const lines = rows.filter((r) => r.row.sub_account_id === acc).map((r) => ({ id: r.row.id ?? r._ctid, data: r.row }));
    return { lines, cursor: rows.length === pageSize ? { after: rows[rows.length - 1]._ctid } : null };
  }

  const partPath = (job, id, seq) => `${exportPrefix(job, id)}parts/${String(seq).padStart(6, "0")}`;
  async function writePart(job, id, name, buffer) {
    if (job.seq >= L.maxParts) throw fail("failed-precondition", "This workspace is too large to export in one file. Contact support and we will prepare it for you.");
    const { bytes, meta } = zipEntry(name, buffer, now());
    await writeBuffer(files, partPath(job, id, job.seq), bytes, { maxBytes: 512 * 1024 * 1024 });
    job.entries.push({ n: meta.name, c: meta.crc, cs: meta.csize, us: meta.usize, s: meta.size, t: meta.time, d: meta.date });
    job.seq += 1;
  }

  async function exportSome(job, id, deadline) {
    const timer = () => Date.now();
    while (job.step < job.steps.length && timer() < deadline) {
      const step = job.steps[job.step];
      const chunks = [];
      let size = 0;
      let count = 0;
      let cursor = job.cursor;
      let finished = false;
      const stats = { removed: 0 };
      for (;;) {
        const page = await readExportPage({ ...job, cursor }, L.pageSize);
        for (const line of page.lines) {
          const body = line.plain || Object.assign({ id: line.id }, scrub(line.data, stats), { id: line.id });
          const buf = Buffer.from(`${JSON.stringify(body)}\n`, "utf8");
          chunks.push(buf);
          size += buf.length;
          count += 1;
        }
        cursor = page.cursor;
        if (!cursor) { finished = true; break; }
        if (size >= L.partBytes || timer() >= deadline) break;
      }
      if (count > 0) {
        const single = finished && job.step_parts === 0;
        await writePart(job, id, single ? `${step}.ndjson` : `${step}-${String(job.step_parts + 1).padStart(4, "0")}.ndjson`, Buffer.concat(chunks));
        job.step_parts += 1;
        job.counts[step] = (job.counts[step] || 0) + count;
        job.docs += count;
        job.removed += stats.removed;
      }
      job.cursor = cursor;
      if (finished) {
        if (!job.counts[step]) job.counts[step] = 0;
        job.step += 1;
        job.cursor = null;
        job.step_parts = 0;
      }
      job.updated_at = iso(now());
      if (count > 0) await saveJob(id, job);
    }
    if (job.step >= job.steps.length && job.status === "running") {
      job.status = "finalizing";
      await saveJob(id, job);
    }
  }

  /** Parts -> one zip (+ README.txt and the directory), then the parts are removed. */
  async function finishExport(job, id) {
    const manifest = Buffer.from([
      `Full data export of ${job.account_name || job.sub_account_id}`, `Workspace id: ${job.sub_account_id}`, `Started: ${job.created_at}`, "",
      "One NDJSON file per table (one JSON record per line). Secrets (passwords, tokens, API keys) are replaced by \"[removed: secret]\".",
      "_files.ndjson lists the uploaded files; download them from the Media Storage page.", "",
      ...Object.entries(job.counts).map(([k, n]) => `${k}: ${n}`),
    ].join("\n"), "utf8");
    if (!job.entries.some((e) => e.n === "README.txt")) await writePart(job, id, "README.txt", manifest);
    const name = `export-${slug(job.account_name) || job.sub_account_id}-${job.created_at.slice(0, 10)}.zip`;
    const zipPath = `${exportPrefix(job, id)}${name}`;
    const target = diskPath(files, zipPath);
    await mkdir(dirname(target), { recursive: true });
    await new Promise((resolve, reject) => {
      const out = createWriteStream(target);
      out.on("error", reject);
      (async () => {
        for (let i = 0; i < job.seq; i++) {
          const buf = await readFile(diskPath(files, partPath(job, id, i)));
          if (!out.write(buf)) await new Promise((r) => out.once("drain", r));
        }
        const dir = zipDirectory(job.entries.map((e) => ({ name: e.n, crc: e.c, csize: e.cs, usize: e.us, size: e.s, time: e.t, date: e.d })));
        out.end(dir, resolve);
      })().catch(reject);
    });
    await rm(diskPath(files, `${exportPrefix(job, id)}parts`), { recursive: true, force: true });
    const st = await statObject(files, zipPath);
    job.file = { path: zipPath, name, size: st?.size || null };
    job.status = "ready";
    job.updated_at = iso(now());
  }

  async function runExport(accountId, exportId) {
    await loadJob(accountId, exportId);
    // Lease: one call works on a job at a time.
    const { rows } = await pool.query(
      `UPDATE account_exports SET doc = jsonb_set(doc, '{lease_until}', to_jsonb($2::text)), updated_at = now()
        WHERE id = $1 AND (doc->>'lease_until' IS NULL OR (doc->>'lease_until')::timestamptz < $3::timestamptz) RETURNING doc`,
      [exportId, iso(now() + L.leaseMs), iso(now())],
    );
    if (!rows[0]) return { job: exportView(exportId, await loadJob(accountId, exportId)), busy: true };
    const job = rows[0].doc;
    if (!["running", "finalizing"].includes(job.status) || Date.parse(job.expires_at) <= now()) {
      job.lease_until = null;
      await saveJob(exportId, job);
      return { job: exportView(exportId, job), busy: false };
    }
    try {
      const deadline = Date.now() + L.runBudgetMs;
      if (job.status === "running") await exportSome(job, exportId, deadline);
      if (job.status === "finalizing") await finishExport(job, exportId);
      job.failures = 0;
    } catch (err) {
      if (err?.code === "failed-precondition") { job.status = "failed"; job.error = err.message; }
      else {
        job.failures = (job.failures || 0) + 1;
        if (job.failures >= L.maxFailures) { job.status = "failed"; job.error = "The export could not be finished. Start a new one."; }
        console.warn(`[export] ${exportId} run failed: ${err?.message || err}`);
      }
    }
    job.lease_until = null;
    await saveJob(exportId, job);
    return { job: exportView(exportId, job), busy: false };
  }

  async function exportDownload(accountId, exportId) {
    const job = await loadJob(accountId, exportId);
    if (job.status !== "ready" || !job.file?.path) throw fail("failed-precondition", "This export is not ready yet.");
    if (Date.parse(job.expires_at) <= now()) throw fail("failed-precondition", "This export has expired. Start a new one.");
    const ttlS = L.linkMinutes * 60;
    const { url, exp } = signPath(files, job.file.path, { ttlS, now: now() });
    return { url, expires_at: iso(exp * 1000), file_name: job.file.name, size_bytes: job.file.size };
  }

  async function mailReady(exportId, accountId) {
    try {
      const { rows } = await pool.query(
        `UPDATE account_exports SET doc = doc || jsonb_build_object('ready_email_at', $3::text) WHERE id = $1 AND sub_account_id = $2 AND doc->>'status' = 'ready'
           AND doc->>'ready_email_at' IS NULL AND doc->>'requested_by_email' IS NOT NULL RETURNING doc`,
        [exportId, accountId, iso(now())],
      );
      const job = rows[0]?.doc;
      if (!job || !mail) return false;
      const name = job.account_name || "your workspace";
      const m = renderMail({ subject: "Your data export is ready", heading: "Your data export is ready",
        intro: `The full export of ${name} is ready to download. It can be downloaded for 24 hours after it was started, then it is deleted.`,
        cta: { label: "Download the Export", url: `${String(appUrl).replace(/\/+$/, "")}/account/${accountId}/settings-account?tab=data` },
        footer: "If you didn't ask for this export, tell another administrator of the workspace." });
      await mail({ accountId: null, to: job.requested_by_email, subject: m.subject, html: m.html, text: m.text, category: "account_export" });
      return true;
    } catch (err) {
      console.warn("[export] ready email not sent:", err?.message || err);
      return false;
    }
  }

  async function exportAccountData(req, data = {}) {
    const c = await requireSubAccountAdmin(pool, req, data.accountId);
    const accountId = c.accountId;
    const action = String(data.action || "");
    if (!action) throw fail("failed-precondition", "The export has changed. Reload this page, then export again.");
    if (!files?.dir) throw fail("unavailable", "File storage is not set up on this server.");
    await limit("account_export", accountId, 60);
    const audit = (auditAction, summary, metadata) => writeAudit(pool, { agencyId: c.subAccount.agency_id || null, subAccountId: accountId, actor: c, action: auditAction,
      targetType: "sub_account", targetId: accountId, summary, metadata, request: requestInfo(req) });
    switch (action) {
      case "start": {
        const res = await startExport(accountId, { uid: c.uid, email: c.token?.email || c.profile?.email || null }, c.subAccount, { fresh: data.fresh === true });
        if (res.created) await audit("subaccount.data_export_started", "Started a full data export", { export_id: res.job.id });
        return res;
      }
      case "run": {
        const res = await runExport(accountId, data.exportId);
        if (res.job?.status === "ready") await mailReady(data.exportId, accountId);
        return res;
      }
      case "status": {
        const [latest] = await jobsOf(accountId);
        return { job: latest ? exportView(latest.id, latest.job) : null };
      }
      case "download": {
        const res = await exportDownload(accountId, data.exportId);
        await audit("subaccount.data_export_downloaded", "Got a download link for a full data export", { export_id: data.exportId, size_bytes: res.size_bytes });
        return res;
      }
      default: throw fail("invalid-argument", "Unknown action.");
    }
  }

  /** Hourly: files of exports past their 24 hours are removed, records 30 days later. */
  async function cleanupExports() {
    let files_removed = 0;
    let records_removed = 0;
    const { rows } = await pool.query("SELECT id, doc FROM account_exports WHERE (doc->>'expires_at')::timestamptz < $1::timestamptz AND doc->>'status' <> 'expired' LIMIT 200", [iso(now())]);
    for (const r of rows) {
      const job = r.doc;
      if (files?.dir) {
        if (job.file?.path) await removeObject(files, job.file.path).catch(() => {});
        await rm(diskPath(files, `${exportPrefix(job, r.id)}parts`), { recursive: true, force: true }).catch(() => {});
      }
      await saveJob(r.id, { ...job, status: "expired", file: null, entries: [] });
      files_removed++;
    }
    const del = await pool.query("DELETE FROM account_exports WHERE (doc->>'expires_at')::timestamptz < $1::timestamptz", [iso(now() - L.recordDays * DAY_MS)]);
    records_removed = del.rowCount;
    return { files_removed, records_removed };
  }

  /* ---- workspace deletion (dataRights/api.js + deletion.js, workspace part) ---- */

  let agencyDeletionSvc = null;
  const agencyDeletion = () => (agencyDeletionSvc ||= createAgencyDeletion({ pool, mail, appUrl, now }));

  const agencyWideFor = (profile, sub) => isPlatformAdmin(profile) || isAgencyOwnerOf(profile, sub);
  const windowLabel = (hours) => (hours % 24 === 0 && hours >= 48 ? `${hours / 24} days` : `${hours} hours`);
  const confirmWord = (sub) => String(sub?.name ?? "").trim() || String(sub?.id ?? "");
  const sameName = (typed, real) => String(typed ?? "").trim() === String(real ?? "").trim() && String(real ?? "").trim() !== "";

  async function workspaceStatus(sub, agencyWide) {
    const pending = sub.lifecycle_status === "pending_deletion";
    const requester = pending && sub.deletion_requested_by ? await tenancy.getUserDoc(pool, sub.deletion_requested_by) : null;
    const graceHours = agencyWide ? core.SUB_ACCOUNT_UNDO_HOURS : core.SELF_DELETION_GRACE_DAYS * 24;
    const scope = pending ? (sub.deletion_scope === "workspace" ? "workspace" : "agency") : null;
    const undoOpen = pending && Date.parse(sub.purge_at || "") > now() && !sub.purge_started_at;
    const mayUndo = agencyWide || scope === "workspace";
    const held = (await pool.query("SELECT count(*)::int AS n FROM call_recordings WHERE sub_account_id = $1 AND legal_hold", [sub.id]).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n;
    return {
      account_id: sub.id, name: sub.name || "", confirm_name: confirmWord(sub), pending, purge_at: pending ? sub.purge_at || null : null,
      requested_at: pending ? sub.deletion_requested_at || null : null,
      requested_by: pending ? (requester?.display_name || requester?.full_name || requester?.name || requester?.email || "an admin") : null,
      requested_from: scope, can_undo: undoOpen && mayUndo, undo_locked: undoOpen && !mayUndo, legal_holds: held, grace_hours: graceHours, grace_label: windowLabel(graceHours),
    };
  }

  async function accountDeletion(req, data = {}) {
    const action = String(data.action || "");
    if (["workspace_status", "request_workspace", "undo_workspace"].includes(action)) {
      const c = await requireSubAccountAdmin(pool, req, data.accountId);
      const sub = { ...c.subAccount, id: c.accountId };
      const agencyWide = agencyWideFor(c.profile, sub);
      if (action === "workspace_status") return workspaceStatus(sub, agencyWide);
      await limit("account_deletion", sub.id, 10);
      if (!accounts) throw fail("unavailable", "Account deletion is not set up on this server.");
      if (action === "request_workspace") {
        if (sub.lifecycle_status === "pending_deletion") return { ok: true, already: true, purge_at: sub.purge_at };
        if (!sameName(data.confirmName, confirmWord(sub))) throw fail("invalid-argument", "Type the name of the workspace exactly as it is shown to confirm.");
        const graceHours = agencyWide ? core.SUB_ACCOUNT_UNDO_HOURS : core.SELF_DELETION_GRACE_DAYS * 24;
        const res = await accounts.scheduleDeletion(c, sub.id, {
          scope: agencyWide ? "agency" : "workspace", graceHours, req, auditAction: "subaccount.deletion_requested",
          summary: `Asked to permanently delete "${sub.name || sub.id}" (can be undone for ${windowLabel(graceHours)})`,
          metadata: { grace_hours: graceHours, requested_from: agencyWide ? "agency" : "workspace" },
        });
        if (res.already) return { ok: true, already: true, purge_at: res.purge_at };
        return { ok: true, purge_at: res.purge_at, grace_hours: graceHours };
      }
      await accounts.undoDeletion(c, sub.id, { agencyWide, req, summary: `Undid the deletion of "${sub.name || sub.id}"` });
      return { ok: true };
    }
    if (["agency_status", "request_agency", "undo_agency"].includes(action)) {
      // dataRights/api.js agencyCaller: the agency owner (a platform admin may name the agency)
      const first = await activeCaller(pool, req);
      const p = first.profile;
      const agencyId = isPlatformAdmin(p) ? String(data.agencyId || p.agency_id || "") : String(p.agency_id || "");
      if (!agencyId) throw fail("failed-precondition", "No agency is linked to your account.");
      const c = await requireAgencyOwner(pool, req, agencyId, first);
      const caller = { uid: c.uid, profile: c.profile, token: c.token || req.token || {} };
      const svc = agencyDeletion();
      try {
        if (action === "agency_status") return await svc.status(agencyId);
        await limit("account_deletion", `agency_${agencyId}`, 10);
        if (action === "request_agency") return await svc.request({ agencyId, caller, confirmName: data.confirmName });
        return await svc.undo({ agencyId, caller });
      } catch (err) {
        if (err?.name === "DeletionError") throw fail(err.code, err.message);
        throw err;
      }
    }
    if (action === "delete_login") return deleteLogin(req, data);
    throw fail("invalid-argument", "Unknown action.");
  }

  /**
   * dataRights delete_login on the VPS: the agency owner (or, with accountId, an admin of that workspace for someone
   * who works only there) deletes a team member: the profile and the ownership stamp go and every session is revoked
   * (src/auth/sessions.js). The Firebase login itself is deleted only when a service-account key exists (optional). Never platform admins, agency owners (unless by a platform admin) or yourself.
   */
  async function deleteLogin(req, data = {}) {
    const targetUid = String(data.uid || "").trim();
    if (!targetUid) throw fail("invalid-argument", "uid is required.");
    let caller;
    let viaAccountId = null;
    if (data.accountId) {
      caller = await requireSubAccountAdmin(pool, req, data.accountId);
      viaAccountId = caller.accountId;
    } else {
      caller = await activeCaller(pool, req);
      if (!isPlatformAdmin(caller.profile) && !isAgencyOwner(caller.profile)) throw fail("permission-denied", "Only the agency owner can delete a login.");
    }
    if (targetUid === caller.uid) throw fail("failed-precondition", "You can't delete your own login here.");
    await limit("login_deletion", caller.profile?.agency_id || caller.uid, 20);
    const target = await tenancy.getUserDoc(pool, targetUid);
    if (!target) throw fail("not-found", "That person was not found.");
    const pa = isPlatformAdmin(caller.profile);
    if (isPlatformAdmin(target)) throw fail("permission-denied", "Platform admins cannot be deleted from here.");
    if (isAgencyOwner(target) && !pa) throw fail("permission-denied", "Agency owners can only be removed by a platform admin.");
    const assigned = [...new Set([...(Array.isArray(target.assigned_subaccounts) ? target.assigned_subaccounts : []), ...Object.keys(target.subaccount_access || {})])];
    if (viaAccountId) {
      if (assigned.some((id) => id !== viaAccountId)) throw fail("failed-precondition", "This person also works in other workspaces. Ask the agency owner to delete their login.");
    } else if (!pa && target.agency_id !== caller.profile.agency_id) {
      throw fail("permission-denied", "You can only delete logins of your own agency.");
    }
    let loginDeleted = false;
    if (authAdmin?.enabled && !String(targetUid).startsWith("pending_")) {
      try {
        await authAdmin.revokeTokens(targetUid);
        loginDeleted = await authAdmin.deleteUser(targetUid);
      } catch (err) {
        throw fail("unavailable", `The login could not be deleted right now (${err?.message || err}). Try again in a minute.`);
      }
    }
    // Without an admin credential the Firebase login stays: it can no longer reach anything (no profile, sessions
    // revoked, a new profile is never made for it by an invite it does not hold).
    if (!String(targetUid).startsWith("pending_")) await revokeNow(pool, targetUid, now());
    await withTx(pool, actorOf(caller), async (db) => {
      await db.query("UPDATE sub_accounts SET owner_uid = NULL, updated_at = now() WHERE owner_uid = $1", [targetUid]);
      await db.query("DELETE FROM users WHERE id = $1", [targetUid]);
      await writeAudit(db, { agencyId: target.agency_id || caller.profile?.agency_id || "platform", subAccountId: viaAccountId, actor: caller, action: "team.login_deleted",
        targetType: "user", targetId: targetUid, summary: `Deleted the login of ${target.email || target.display_name || targetUid}`, metadata: { login_deleted: loginDeleted }, request: requestInfo(req) });
    });
    accounts?.invalidate?.();
    return { ok: true, uid: targetUid, login_deleted: loginDeleted, profile_deleted: true };
  }

  /* ---- snapshots (snapshots.js, vendored) ---- */

  async function snapshots(req, data = {}) {
    const caller = await activeCaller(pool, req);
    const p = caller.profile;
    const action = String(data.action || "");
    const agencyId = isPlatformAdmin(p) ? String(data.agencyId || p.agency_id || "") : p.agency_id;
    if (!agencyId) throw fail("failed-precondition", "No agency is linked to your account.");
    await requireAgencyOwner(pool, req, agencyId, caller);
    await limit("snapshots", agencyId, 60);
    const { db, notOnVps } = snapshotStore(pool, { actor: actorOf(caller) });
    const billing = {
      async assertFeature(agId, feature, label) {
        const access = await agencyAccess(pool, agId);
        if (access.state === "setup_required") throw fail("failed-precondition", "Add a card to start your free trial first (Settings → Billing).");
        if (access.state === "restricted") throw fail("failed-precondition", "Your subscription is inactive. Reactivate it in Settings → Billing to continue.");
        if (!access.features?.[feature]) throw fail("permission-denied", moduleGateMessage(access, feature, label || feature, { feature: true }));
      },
    };
    const svc = snapshotsVendor.createSnapshotsService({ db, billingService: billing, clock: now, audit: (entry) => writeAudit(pool, { ...entry, actor: caller, request: requestInfo(req) }) });
    const onConflict = data.onConflict === "overwrite" ? "overwrite" : "skip";
    const NOT_ON_VPS_KEYS = { SmsTemplate: "sms_templates", Snippet: "snippets", TriggerLink: "trigger_links", SmartList: "smart_lists" };
    /** Components the VPS has no table for were counted as written by the vendored deploy: report them instead. */
    const withNotOnVps = (res) => {
      if (!res || !res.results) return res;
      const not = {};
      for (const coll of NOT_ON_VPS) {
        const key = NOT_ON_VPS_KEYS[coll];
        const n = notOnVps[coll] || 0;
        if (!n || !res.results[key]) continue;
        const r = res.results[key];
        const moved = Math.min(n, r.created + r.overwritten);
        const fromCreated = Math.min(moved, r.created);
        r.created -= fromCreated;
        r.overwritten -= moved - fromCreated;
        if (res.totals) { res.totals.created -= fromCreated; res.totals.overwritten -= moved - fromCreated; }
        not[key] = moved;
      }
      if (Object.keys(not).length) res.not_on_vps = not;
      return res;
    };
    try {
      switch (action) {
        case "list": return { snapshots: await svc.listSnapshots(agencyId) };
        case "create": return await svc.createSnapshot(agencyId, data.snapshot || {}, caller.uid, { actor: caller });
        case "deploy": return withNotOnVps(await svc.deploySnapshot(agencyId, String(data.snapshotId || ""), String(data.targetSubAccountId || ""), { callerUid: caller.uid, actor: caller, onConflict }));
        case "deploy_many": {
          // One sub-account at a time so each result reports its own not_on_vps counts.
          const ids = Array.from(new Set((Array.isArray(data.targetSubAccountIds) ? data.targetSubAccountIds : []).map(String).filter(Boolean)));
          if (!ids.length) throw new Error("Choose at least one sub-account.");
          if (ids.length > 50) throw new Error("Deploy to at most 50 sub-accounts at a time.");
          await billing.assertFeature(agencyId, "snapshots", "Account Snapshots");
          await svc.getSnapshot(agencyId, String(data.snapshotId || ""));
          const results = [];
          for (const id of ids) {
            for (const k of Object.keys(notOnVps)) delete notOnVps[k];
            try {
              results.push(withNotOnVps(await svc.deploySnapshot(agencyId, String(data.snapshotId || ""), id, { callerUid: caller.uid, actor: caller, onConflict, skipFeatureCheck: true })));
            } catch (err) {
              if (err?.name === "CallableError" && err.code !== "failed-precondition") throw err;
              results.push({ ok: false, target_sub_account_id: id, error: err.message });
            }
          }
          return { ok: results.every((r) => r.ok), results, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
        }
        case "delete": return await svc.deleteSnapshot(agencyId, String(data.snapshotId || ""), { actor: caller });
        case "share_link_create": return await svc.createShareLink(agencyId, String(data.snapshotId || ""), { actor: caller });
        case "share_link_revoke": return await svc.revokeShareLink(agencyId, String(data.snapshotId || ""), { actor: caller });
        case "share_preview": return await svc.sharePreview(String(data.token || ""));
        case "share_import": return await svc.importShared(agencyId, String(data.token || ""), caller.uid, { actor: caller });
        default: throw fail("invalid-argument", `Unknown snapshot action "${action}".`);
      }
    } catch (err) {
      if (err?.name === "CallableError") throw err;
      throw fail("failed-precondition", err.message);
    }
  }

  return {
    getBrandSettings, saveBrandSettings, requestAccess, resolveAccessRequest, listAccessRequests, exportAccountData, accountDeletion, snapshots, cleanupExports,
  };
}
