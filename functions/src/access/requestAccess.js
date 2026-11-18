/**
 * "Ask for access" (src/lib/accessRequests.js in the browser). Someone who hits a locked screen or button tells the
 * people who can unlock it. Callables (us-west1, functions/src/functionRegions.json):
 *
 *   requestAccess({ accountId|null, kind: "role"|"plan", key, label, note, path })
 *     -> { ok: true, duplicate: boolean, recipients: n }
 *     kind "role"  - the person's role lacks a permission. Goes to the sub-account's admins (agency owners when it has
 *                    none); with no sub-account, to the agency owners.
 *     kind "plan"  - the plan / subscription lacks it. Goes to the agency owners (they pay). A "billing:*" key in a
 *                    SaaS client's sub-account also goes to that sub-account's admins (they pay their SaaS plan).
 *     One AccessRequest doc per (person, sub-account, kind, key); asking again within 24 h while it is still pending
 *     is answered { duplicate: true } without notifying anyone again. At most DAILY_LIMIT new requests per person/day.
 *     recipients: 0 means there is nobody else to ask (e.g. the agency owner asking for a plan upgrade).
 *     Bell links: sub-account role requests -> /account/<acc>/settings-account?tab=my-staff&request=<id>; agency-level
 *     role requests and plan requests (agency owners) -> /settings?tab=team&request=<id> (the agency's requests panel);
 *     a SaaS client's billing:* request to its own admins -> /account/<acc>/settings-account?tab=billing.
 *     Grantable keys (below) are labelled by the server ("Contacts: Export contacts to CSV"); the browser's label is
 *     only used for other keys.
 *
 *   resolveAccessRequest({ id, status: "granted"|"dismissed", grant: boolean })
 *     -> { ok: true, granted: boolean }   or   { ok: true, granted: false, reason: "role", role } (nothing changed)
 *     By a recipient (or a platform admin) who can STILL answer it: an admin of the sub-account for sub-account role
 *     requests, the agency owner otherwise (or the SaaS client's admin for its billing request). A request that is
 *     gone or no longer pending -> not-found "This request was already answered." (claimed in a transaction, so two
 *     admins can't both answer it). grant: true on a "role" request whose key is a My Staff module ("payments"),
 *     "module:subPermission" ("contacts:export_contacts") or "recordings" (calling.recordings) switches on exactly that
 *     for the requester in subaccount_access[acc] (created from their account-wide permissions when missing; the
 *     account-wide permissions are never touched, since every other sub-account falls back to them) and audits it as
 *     team.staff_updated. A requester whose role there is not Staff (Viewer) gets nothing written: reason "role", the
 *     request stays pending. Other keys ("settings:*", "agency:*", plan keys) are only marked resolved. The requester
 *     gets an access_request_resolved bell entry.
 *
 * AccessRequest docs are server-written only; recipients, the requester and platform admins may read them
 * (firestore.rules).
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const guard = require("../lib/guard");
const notify = require("../lib/notify");
const { writeAudit } = require("../lib/audit");

const db = () => require("../lib/admin").db;

const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_LIMIT = 20;
const ALREADY_ANSWERED = "This request was already answered.";

/**
 * Server-side mirror of MODULE_PERMISSIONS_CONFIG (src/lib/permissions.js): module id -> its name and checkboxes
 * (id -> label). Only these keys can be granted automatically, and their labels always come from here (never from
 * the browser), so the admin approves exactly what gets switched on.
 */
const MODULE_CONFIG = Object.freeze({
  ai_agents: ["AI Agents", { manage_agents: "View & manage Managed Agents", manage_voice: "View & manage voice AI agents", view_goals: "View voice AI agent goals", manage_goals: "View & manage voice AI agent goals" }],
  audit_logs: ["Audit Logs", { view_logs: "View sub-account audit logs", export_logs: "Export audit activity history" }],
  account_settings: ["Account Settings", { edit_profile: "View & update business profile settings", manage_billing: "Manage subscription and billing", manage_staff: "Add, edit, and remove staff members" }],
  account_tools: ["Account Tools", { custom_fields: "Manage custom fields and custom values", domains: "Manage domains and URL redirects", integrations: "Configure third-party integrations" }],
  ai_studio: ["AI Studio", { ai_prompts: "Create and edit AI conversation prompts", ai_knowledge: "Upload and manage knowledge base documents" }],
  automation: ["Automation", { view_workflows: "View automation workflows", edit_workflows: "Create and edit automation workflows", delete_workflows: "Delete workflows", publish_workflows: "Publish and activate workflows" }],
  blogs: ["Blogs", { write_posts: "Create and edit blog posts", publish_posts: "Publish blog posts live" }],
  calendars: ["Calendars", { view_appointments: "View calendar appointments", book_appointments: "Book and schedule appointments", cancel_appointments: "Cancel and remove appointments", edit_availability: "Manage calendar settings and availability" }],
  certificates: ["Certificates", { issue_cert: "Issue completion certificates", edit_cert_templates: "Design certificate templates" }],
  communities: ["Communities", { view_communities: "Access community groups and channels", moderate_posts: "Moderate and remove user posts" }],
  contacts: ["Contacts", { view_contacts: "View contact records", edit_contacts: "Create and edit contacts", delete_contacts: "Delete contacts permanently", export_contacts: "Export contacts to CSV", import_contacts: "Import contacts from CSV", bulk_actions: "Perform bulk contact operations" }],
  conversations: ["Conversations", { view_conversations: "View conversation threads", send_sms: "Send SMS messages", send_email: "Send emails to contacts", make_calls: "Make live phone calls via dialer", delete_messages: "Delete conversation messages" }],
  opportunities: ["Opportunities", { view_deals: "View pipeline and deals", create_deals: "Create new opportunities", edit_deals: "Move deals between pipeline stages", delete_deals: "Delete opportunity cards" }],
  payments: ["Payments", { view_payments: "View transactions and revenue", record_payments: "Record manual payments and invoices", refund_payments: "Issue refunds" }],
});
/** module id -> its checkbox ids. */
const MODULE_PERMISSIONS = Object.freeze(Object.fromEntries(Object.entries(MODULE_CONFIG).map(([id, [, subs]]) => [id, Object.keys(subs)])));
const RECORDINGS_LABEL = "Access Call Recordings";

/** The "can see it at all" checkbox of a module: turning a module on also ticks it, or the module stays hidden. */
const VIEW_BOX = Object.freeze({
  audit_logs: "view_logs",
  automation: "view_workflows",
  calendars: "view_appointments",
  communities: "view_communities",
  contacts: "view_contacts",
  conversations: "view_conversations",
  opportunities: "view_deals",
  payments: "view_payments",
});

// ---------------------------------------------------------------------------------------------- input ----

const oneLine = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const multiLine = (v, max) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
const cleanKey = (v) => String(v ?? "").trim().replace(/[^A-Za-z0-9_:*.-]/g, "").slice(0, 80);
const cleanPath = (v) => {
  const s = String(v ?? "").trim().slice(0, 200);
  return /^\/(?![/\\])/.test(s) && !/[\s\\\u0000-\u001f\u007f]/.test(s) ? s : "";
};

/** Validates and cleans the browser's payload. Throws invalid-argument. Grantable keys get the server's own label. */
function parseRequest(data) {
  const d = data && typeof data === "object" ? data : {};
  let accountId = d.accountId === undefined || d.accountId === null || d.accountId === "" ? null : d.accountId;
  if (accountId !== null && (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId))) {
    throw new HttpsError("invalid-argument", "accountId is not valid.");
  }
  if (!["role", "plan"].includes(d.kind)) throw new HttpsError("invalid-argument", "kind must be \"role\" or \"plan\".");
  const key = cleanKey(d.key);
  if (!key) throw new HttpsError("invalid-argument", "key is required.");
  const label = keyLabel(key) || oneLine(d.label, 80) || key;
  return { accountId, kind: d.kind, key, label, note: multiLine(d.note, 300), path: cleanPath(d.path) };
}

/** AccessRequest doc id: one per (person, sub-account, kind, key). */
const requestDocId = (uid, accountId, kind, key) => notify.safeId(`${uid}_${accountId || "agency"}_${kind}_${key}`);

/**
 * "payments" -> { module: "payments" }, "contacts:export_contacts" -> { module, sub }, "recordings" (My Staff >
 * "Access Call Recordings", stored as calling.recordings) -> { module: "calling", sub: "recordings", flagOnly },
 * anything else -> null.
 */
function grantableKey(key) {
  if (key === "recordings") return { module: "calling", sub: "recordings", flagOnly: true };
  const [mod, sub, ...rest] = String(key || "").split(":");
  if (rest.length || !Object.prototype.hasOwnProperty.call(MODULE_PERMISSIONS, mod)) return null;
  if (sub === undefined) return { module: mod, sub: null };
  return MODULE_PERMISSIONS[mod].includes(sub) ? { module: mod, sub } : null;
}

/** "Payments", "Contacts: Export contacts to CSV", "Access Call Recordings" - or null for keys we can't grant. */
function keyLabel(key) {
  const t = grantableKey(key);
  if (!t) return null;
  if (t.flagOnly) return RECORDINGS_LABEL;
  const [name, subs] = MODULE_CONFIG[t.module];
  return t.sub ? `${name}: ${subs[t.sub]}` : name;
}

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Was the module on (and visible) before? Missing counts as off: the person saw it locked. */
function moduleWasOn(cur) {
  if (cur === true) return true;
  return isObj(cur) && Object.keys(cur).length > 0 && cur.enabled !== false && cur.view !== false && cur.read !== false;
}

/**
 * What a checkbox that was never stored means today on an enabled module, from the generic keys firestore.rules and
 * guard.requirePermission enforce (delete needs an explicit true; everything else is allowed unless false).
 */
function effectiveBox(cur, moduleId, box, maps) {
  if (cur === true) return true;
  const actions = [
    ...Object.entries(maps.PERMISSION_ACTION_MAP[moduleId] || {}).filter(([, boxes]) => boxes.includes(box)).map(([a]) => a),
    ...Object.entries(maps.EXTRA_ACTION_MAP[moduleId] || {}).filter(([, b]) => b === box).map(([a]) => a),
  ];
  return actions.every((a) => (a === "delete" ? cur[a] === true : cur[a] !== false));
}

/**
 * The module's permissions after the grant: only the requested checkbox (plus the module and its "view" box) is
 * switched on. Every other checkbox is written explicitly with what the person could do before (a module that was
 * off or missing: only boxes that were explicitly true), because the My Staff normalizer counts a box that was never
 * stored as ticked - granting "View contacts" must not also grant delete / export / import.
 */
function grantedModule(cur, target, maps) {
  const curObj = isObj(cur) ? cur : {};
  if (target.flagOnly) return { ...curObj, [target.sub]: true }; // calling.recordings: a single flag
  const wasOn = moduleWasOn(cur);
  const mod = {};
  for (const box of MODULE_PERMISSIONS[target.module]) {
    mod[box] = wasOn ? (typeof curObj[box] === "boolean" ? curObj[box] : effectiveBox(cur, target.module, box, maps)) : curObj[box] === true;
  }
  mod.enabled = true;
  if (VIEW_BOX[target.module]) mod[VIEW_BOX[target.module]] = true;
  if (target.sub) mod[target.sub] = true;
  return maps.normalizeStaffPermissions({ [target.module]: mod })[target.module];
}

const displayName = (p, fallback = "Someone") =>
  String(p?.display_name || p?.full_name || [p?.first_name, p?.last_name].filter(Boolean).join(" ") || p?.name || p?.email || fallback).trim().slice(0, 80);

/** May this person work in the sub-account? (platform admin, its owner, its agency's owner, or a member of it). */
function canUseSubAccount(profile, uid, sub, accountId) {
  if (!profile || !sub) return false;
  if (guard.isPlatformAdmin(profile)) return true;
  const ownAgencyOwner = guard.isAgencyOwner(profile) && Boolean(sub.agency_id) && profile.agency_id === sub.agency_id;
  if (ownAgencyOwner) return true;
  if (profile.subaccount_access?.[accountId]?.status === "suspended") return false;
  if (guard.isSubAccountOwnerOf(sub, uid)) return true;
  if (profile.subaccount_access?.[accountId]) return true; // explicitly granted (server-managed)
  return guard.assignedSubaccountsOf(profile).includes(accountId) && Boolean(sub.agency_id) && sub.agency_id === profile.agency_id;
}

async function isSaasClient(sub, accountId) {
  if (sub?.plan_kind === "saas" || sub?.saas_plan_id || sub?.created_via === "saas") return true;
  try {
    const b = await db().collection("BillingAccount").doc(`sub_${accountId}`).get();
    return b.exists && b.data().plan_kind === "saas";
  } catch {
    return false;
  }
}

/** Role keys only the agency owner can unlock (agency settings, copying contacts into another sub-account). */
const agencyRouted = (key) => String(key || "").startsWith("agency:") || key === "automation:copy_contact_target";

/** Who can unlock it, each with the page they should open: [{ user, link }] (caller excluded, uids deduped). */
async function recipientsFor(input, sub, caller, docId) {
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
    // Only the agency owners can act on these, even inside a sub-account.
    add(await notify.agencyOwners(agencyId), `/settings?tab=team&request=${docId}`);
    return out;
  }
  if (kind === "role") {
    if (accountId) {
      const link = `/account/${accountId}/settings-account?tab=my-staff&request=${docId}`;
      const admins = (await notify.subAccountAdmins(accountId, sub)).filter((u) => u.uid !== caller.uid);
      add(admins.length ? admins : await notify.agencyOwners(sub?.agency_id), link);
    } else {
      add(await notify.agencyOwners(agencyId), `/settings?tab=team&request=${docId}`);
    }
    return out;
  }
  // kind "plan": whoever pays. The agency's requests panel lives on its Team page.
  add(await notify.agencyOwners(agencyId), `/settings?tab=team&request=${docId}`);
  if (accountId && key.startsWith("billing:") && await isSaasClient(sub, accountId)) {
    add(await notify.subAccountAdmins(accountId, sub), `/account/${accountId}/settings-account?tab=billing`);
  }
  return out;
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
  if (key.startsWith("billing:")) {
    return { title: `${requester} asked about billing: ${label}`, body: note || `${subName || "The account"} needs attention: ${label}.` };
  }
  return { title: `${requester} asked to upgrade for ${label}`, body: note || `${label} isn't included in ${subName ? `${subName}'s` : "the current"} plan.` };
}

/** Per-person daily cap on new requests (duplicates don't count). Throws resource-exhausted. */
async function consumeDailyQuota(uid, now) {
  const day = new Date(now).toISOString().slice(0, 10).replace(/-/g, "");
  const ref = db().collection("RateLimits").doc(`access_request_${notify.safeId(uid)}_${day}`);
  const count = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const next = (snap.exists ? Number(snap.data().count) || 0 : 0) + 1;
    tx.set(ref, { count: next, bucket: "access_request", user_id: uid, updated_at: new Date(now).toISOString() });
    return next;
  });
  if (count > DAILY_LIMIT) {
    throw new HttpsError("resource-exhausted", "You've sent a lot of access requests today. Please try again tomorrow.");
  }
}

const notificationPrefix = (docId, count) => `access_request_${docId}_${count}`;

// ------------------------------------------------------------------------------------------- handlers ----

async function handleRequestAccess(request, { now = Date.now() } = {}) {
  const caller = await guard.requireActiveUser(request);
  const input = parseRequest(request.data);
  let sub = null;
  if (input.accountId) {
    sub = await guard.loadSubAccount(input.accountId);
    if (!sub) throw new HttpsError("not-found", "Sub-account not found.");
    if (!canUseSubAccount(caller.profile, caller.uid, sub, input.accountId)) {
      throw new HttpsError("permission-denied", "You do not have access to this sub-account.");
    }
  }
  const docId = requestDocId(caller.uid, input.accountId, input.kind, input.key);
  const ref = db().collection("AccessRequest").doc(docId);
  const snap = await ref.get();
  const existing = snap.exists ? snap.data() : null;
  if (existing && existing.status === "pending" && Date.parse(existing.created_at) > now - DAY_MS) {
    return { ok: true, duplicate: true, recipients: Array.isArray(existing.recipients) ? existing.recipients.length : 0 };
  }

  const targets = await recipientsFor(input, sub, caller, docId);
  if (!targets.length) return { ok: true, duplicate: false, recipients: 0 };
  await consumeDailyQuota(caller.uid, now);

  const requester = displayName(caller.profile, caller.token?.email || "Someone");
  const count = (Number(existing?.count) || 0) + 1;
  const at = new Date(now).toISOString();
  const agencyId = sub?.agency_id || caller.profile?.agency_id || null;
  await ref.set({
    requester_uid: caller.uid,
    requester_name: requester,
    requester_email: caller.profile?.email || caller.token?.email || null,
    sub_account_id: input.accountId,
    sub_account_name: sub?.name || "",
    agency_id: agencyId,
    kind: input.kind,
    key: input.key,
    label: input.label,
    note: input.note,
    path: input.path,
    status: "pending",
    recipients: targets.map((t) => t.user.uid),
    count,
    granted: null,
    resolved_by: null,
    resolved_by_name: null,
    resolved_at: null,
    created_at: at,
    updated_at: at,
  });

  const { title, body } = entryTexts(input, requester, sub);
  for (const { user, link } of targets) {
    await notify.writeNotification(user.uid, {
      type: "access_request", title, body, link,
      sub_account_id: input.accountId, sub_account_name: sub?.name || "", agency_id: agencyId,
      record_id: docId, extra: { access_request_id: docId },
    }, `${notificationPrefix(docId, count)}_${user.uid}`, { user });
  }
  return { ok: true, duplicate: false, recipients: targets.length };
}

/**
 * What granting would do for the requester in that sub-account, checked BEFORE the request is claimed:
 *   { already: true }              they have full access there already (admin / owner) - nothing to write
 *   { reason: "role", role }       their role there is not Staff (e.g. Viewer): permissions would not apply, so
 *                                  nothing is written and the request stays pending (change the role first)
 *   { apply() }                    writes subaccount_access.<acc> (always per sub-account, never the account-wide
 *                                  permissions, which every other sub-account falls back to) and audits it like
 *                                  the My Staff editor (auth.updateSubAccountStaff)
 * Throws failed-precondition when the person is gone, inactive, disabled there or no longer on the team.
 */
async function planGrant(caller, reqDoc, target, sub) {
  const acc = reqDoc.sub_account_id;
  const uid = reqDoc.requester_uid;
  const userRef = db().collection("Users").doc(uid);
  const snap = await userRef.get();
  if (!snap.exists) throw new HttpsError("failed-precondition", "That person no longer has an account.");
  const person = snap.data();
  // Explicit "active" only: access is granted here, and a profile with no status was never approved.
  if (person.status !== "active") throw new HttpsError("failed-precondition", "That person's account is not active.");
  if (guard.isPlatformAdmin(person) || (guard.isAgencyOwner(person) && sub?.agency_id && person.agency_id === sub.agency_id)
    || guard.isSubAccountOwnerOf(sub, uid) || guard.isSubAccountAdmin(person, acc)) return { already: true };
  const scoped = person.subaccount_access?.[acc];
  if (!guard.assignedSubaccountsOf(person).includes(acc) && !scoped) {
    throw new HttpsError("failed-precondition", "That person is no longer on this sub-account's team.");
  }
  if (scoped?.status === "suspended") throw new HttpsError("failed-precondition", "That person is disabled in this sub-account.");
  const role = scoped?.role || person.role || "staff";
  if (role !== "staff") return { reason: "role", role };

  const auth = require("../auth");
  const before = (scoped && isObj(scoped.permissions) ? scoped.permissions : null) || person.permissions || {};
  const next = { ...JSON.parse(JSON.stringify(before)), [target.module]: grantedModule(before[target.module], target, auth) };
  return {
    async apply() {
      const at = new Date().toISOString();
      // The whole entry through a field path, as updateSubAccountStaff writes it (a merge would keep removed keys).
      const entry = { ...(scoped || {}), role, permissions: next, updated_at: at };
      await userRef.update({ [`subaccount_access.${acc}`]: entry, updated_at: at });
      const changes = auth.describePermissionChanges(before, next);
      await writeAudit({
        agencyId: sub?.agency_id || person.agency_id || null, subAccountId: acc, actor: caller,
        action: "team.staff_updated", targetType: "user", targetId: uid,
        summary: `Updated ${person.email || person.display_name || uid} (permissions: ${(changes.join("; ") || `${target.module} on`).slice(0, 300)}) - approved access request`,
        metadata: { permission_changes: changes, access_request_id: reqDoc.id, created_sub_account_entry: !scoped },
      });
    },
  };
}

/**
 * The caller must STILL be someone who may answer it: an admin of the sub-account for sub-account role requests;
 * the agency's owner (or, for a SaaS client's billing request, an admin of that sub-account) otherwise. Platform admins
 * always. Returns the sub-account when it was loaded.
 */
async function assertCanResolve(request, caller, reqDoc) {
  const acc = reqDoc.sub_account_id || null;
  if (reqDoc.kind === "role" && acc && !agencyRouted(reqDoc.key)) return (await guard.requireSubAccountAdmin(request, acc)).subAccount;
  const p = caller.profile;
  if (guard.isPlatformAdmin(p)) return null;
  if (guard.isAgencyOwner(p) && reqDoc.agency_id && p.agency_id === reqDoc.agency_id) return null;
  if (acc && reqDoc.kind === "plan") {
    try {
      return (await guard.requireSubAccountAdmin(request, acc)).subAccount;
    } catch {
      /* fall through */
    }
  }
  throw new HttpsError("permission-denied", "You can no longer answer this request.");
}

/** Request label: the server's own for grantable keys (older docs may carry a browser label). */
const labelOf = (reqDoc) => keyLabel(reqDoc.key) || reqDoc.label || reqDoc.key || "access";

async function handleResolveAccessRequest(request) {
  const caller = await guard.requireActiveUser(request);
  const data = request.data && typeof request.data === "object" ? request.data : {};
  const id = typeof data.id === "string" ? data.id.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,300}$/.test(id)) throw new HttpsError("invalid-argument", "id is required.");
  if (!["granted", "dismissed"].includes(data.status)) throw new HttpsError("invalid-argument", "status must be \"granted\" or \"dismissed\".");
  const approve = data.status === "granted";
  const wantsGrant = approve && data.grant === true;

  const ref = db().collection("AccessRequest").doc(id);
  const snap = await ref.get();
  // The browser treats not-found as "already answered" (gone, or handled by another admin).
  if (!snap.exists) throw new HttpsError("not-found", ALREADY_ANSWERED);
  const reqDoc = { id, ...snap.data() };
  const isPlatformAdmin = guard.isPlatformAdmin(caller.profile);
  if (!isPlatformAdmin && !(reqDoc.recipients || []).includes(caller.uid)) {
    throw new HttpsError("permission-denied", "This request was not sent to you.");
  }
  if (reqDoc.status !== "pending") throw new HttpsError("not-found", ALREADY_ANSWERED);
  const sub = await assertCanResolve(request, caller, reqDoc);

  const acc = reqDoc.sub_account_id || null;
  const target = wantsGrant && reqDoc.kind === "role" && acc ? grantableKey(reqDoc.key) : null;
  const plan = target ? await planGrant(caller, reqDoc, target, sub || (await guard.loadSubAccount(acc))) : null;
  // Their role there isn't Staff: permissions would do nothing. Leave it pending; the admin changes the role first.
  if (plan?.reason) return { ok: true, granted: false, reason: plan.reason, role: plan.role };
  const granted = Boolean(plan);

  // Claim it: still pending and still the same request (a re-ask bumps count), or someone else answered first.
  const at = new Date().toISOString();
  const resolver = displayName(caller.profile, "An admin");
  const count = Number(reqDoc.count) || 0;
  await db().runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (!cur.exists || cur.data().status !== "pending" || (Number(cur.data().count) || 0) !== count) {
      throw new HttpsError("not-found", ALREADY_ANSWERED);
    }
    tx.update(ref, { status: data.status, granted, resolved_by: caller.uid, resolved_by_name: resolver, resolved_at: at, updated_at: at });
  });
  if (plan?.apply) {
    try {
      await plan.apply();
    } catch (err) {
      // Nothing was switched on: put the request back so it can be answered again.
      await ref.update({ status: "pending", granted: null, resolved_by: null, resolved_by_name: null, resolved_at: null, updated_at: new Date().toISOString() }).catch(() => null);
      throw err;
    }
  }

  const label = labelOf(reqDoc);
  await notify.writeNotification(reqDoc.requester_uid, {
    type: "access_request_resolved",
    title: `Your request for ${label} was ${approve ? "approved" : "declined"}`,
    body: !approve ? `${resolver} declined it.` : granted ? "You have access now. Reload the page if it still looks locked." : `${resolver} approved it.`,
    link: reqDoc.path || (acc ? `/account/${acc}/dashboard` : "/dashboard"),
    sub_account_id: acc, sub_account_name: reqDoc.sub_account_name || "", agency_id: reqDoc.agency_id || null,
    record_id: id, extra: { access_request_id: id },
  }, `access_request_resolved_${id}_${Number(reqDoc.count) || 1}_${reqDoc.requester_uid}`);

  // The other recipients' bell entries are handled now.
  const prefix = notificationPrefix(id, Number(reqDoc.count) || 1);
  for (const uid of reqDoc.recipients || []) {
    await db().collection("Notification").doc(notify.safeId(`${prefix}_${uid}`)).update({ read: true, read_at: at }).catch(() => null);
  }
  return { ok: true, granted };
}

const requestAccess = onCall((request) => handleRequestAccess(request));
const resolveAccessRequest = onCall((request) => handleResolveAccessRequest(request));

module.exports = {
  requestAccess,
  resolveAccessRequest,
  handleRequestAccess,
  handleResolveAccessRequest,
  parseRequest,
  grantableKey,
  keyLabel,
  requestDocId,
  canUseSubAccount,
  MODULE_PERMISSIONS,
  DAILY_LIMIT,
};
