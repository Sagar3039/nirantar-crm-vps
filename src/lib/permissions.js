import { Sliders, Calendar, Phone, Users } from "lucide-react";

import { lt } from "./libText.js";
/**
 * Single source of truth for the granular module / sub-permission tree used
 * by the "Roles & Permissions" tab in SubAccountStaffManager, and by every
 * place in the app that needs to check whether a staff/viewer user is
 * allowed to see or do something.
 *
 * Shape written to Users/{uid}.permissions:
 *   {
 *     [moduleId]: {
 *       enabled: boolean,        // master switch for the whole module
 *       [subPermissionId]: boolean,
 *     },
 *     ...
 *   }
 *
 * A module/sub-permission that is missing from the stored object is treated
 * as ALLOWED (true) - only an explicit `false` restricts access. This
 * matches the "Save" behavior in SubAccountStaffManager, where every
 * checkbox is either present (checked or unchecked) or the object is empty
 * because permissions were never configured for that user.
 */
export const MODULE_PERMISSIONS_CONFIG = [
  // Only toggles some check reads are listed (docs/audit/TEAM_PERMISSIONS_2026-11-22.md). Removed 2026-11-22 because
  // nothing could enforce them: Audit Logs and Account Settings (admin-only: audit log, business profile, billing,
  // staff), AI Studio, Blogs, Certificates, Communities, and the AI Agents voice / goals boxes (no such features).
  {
    id: "ai_agents",
    get name() { return lt("permissions.modules.ai_agents", {}, "AI Agents"); },
    icon: Sliders,
    subPermissions: [
      { id: "manage_agents", get label() { return lt("permissions.sub.manage_agents", {}, "View & manage AI agents"); } },
    ]
  },
  {
    id: "account_tools",
    get name() { return lt("permissions.modules.account_tools", {}, "Account Tools"); },
    icon: Sliders,
    subPermissions: [
      { id: "custom_fields", get label() { return lt("permissions.sub.custom_fields", {}, "Manage custom fields and custom values"); } },
      { id: "domains", get label() { return lt("permissions.sub.domains", {}, "Manage URL redirects"); } },
      { id: "integrations", get label() { return lt("permissions.sub.integrations", {}, "Configure the website chat widget"); } },
    ]
  },
  {
    id: "automation",
    get name() { return lt("permissions.modules.automation", {}, "Automation"); },
    icon: Sliders,
    subPermissions: [
      { id: "view_workflows", get label() { return lt("permissions.sub.view_workflows", {}, "View automation workflows"); } },
      { id: "edit_workflows", get label() { return lt("permissions.sub.edit_workflows", {}, "Create and edit automation workflows"); } },
      { id: "delete_workflows", get label() { return lt("permissions.sub.delete_workflows", {}, "Delete workflows"); } },
      { id: "publish_workflows", get label() { return lt("permissions.sub.publish_workflows", {}, "Publish and activate workflows"); } },
    ]
  },
  {
    id: "calendars",
    get name() { return lt("permissions.modules.calendars", {}, "Calendars"); },
    icon: Calendar,
    subPermissions: [
      { id: "view_appointments", get label() { return lt("permissions.sub.view_appointments", {}, "View calendar appointments"); } },
      { id: "book_appointments", get label() { return lt("permissions.sub.book_appointments", {}, "Book and schedule appointments"); } },
      { id: "cancel_appointments", get label() { return lt("permissions.sub.cancel_appointments", {}, "Cancel and remove appointments"); } },
      { id: "edit_availability", get label() { return lt("permissions.sub.edit_availability", {}, "Manage calendar settings and availability"); } },
    ]
  },
  {
    id: "contacts",
    get name() { return lt("permissions.modules.contacts", {}, "Contacts"); },
    icon: Users,
    subPermissions: [
      { id: "view_contacts", get label() { return lt("permissions.sub.view_contacts", {}, "View contact records"); } },
      { id: "edit_contacts", get label() { return lt("permissions.sub.edit_contacts", {}, "Create and edit contacts"); } },
      { id: "delete_contacts", get label() { return lt("permissions.sub.delete_contacts", {}, "Delete contacts permanently"); } },
      { id: "export_contacts", get label() { return lt("permissions.sub.export_contacts", {}, "Export contacts to CSV"); } },
      { id: "import_contacts", get label() { return lt("permissions.sub.import_contacts", {}, "Import contacts from CSV"); } },
      { id: "bulk_actions", get label() { return lt("permissions.sub.bulk_actions", {}, "Perform bulk contact operations"); } },
    ]
  },
  {
    id: "conversations",
    get name() { return lt("permissions.modules.conversations", {}, "Conversations"); },
    icon: Phone,
    subPermissions: [
      { id: "view_conversations", get label() { return lt("permissions.sub.view_conversations", {}, "View conversation threads"); } },
      { id: "send_sms", get label() { return lt("permissions.sub.send_sms", {}, "Send SMS messages"); } },
      { id: "send_email", get label() { return lt("permissions.sub.send_email", {}, "Send emails to contacts"); } },
      { id: "make_calls", get label() { return lt("permissions.sub.make_calls", {}, "Make live phone calls via dialer"); } },
      { id: "delete_messages", get label() { return lt("permissions.sub.delete_messages", {}, "Delete conversation messages"); } },
    ]
  },
  {
    id: "opportunities",
    get name() { return lt("permissions.modules.opportunities", {}, "Opportunities"); },
    icon: Sliders,
    subPermissions: [
      { id: "view_deals", get label() { return lt("permissions.sub.view_deals", {}, "View pipeline and deals"); } },
      { id: "create_deals", get label() { return lt("permissions.sub.create_deals", {}, "Create new opportunities"); } },
      { id: "edit_deals", get label() { return lt("permissions.sub.edit_deals", {}, "Move deals between pipeline stages"); } },
      { id: "delete_deals", get label() { return lt("permissions.sub.delete_deals", {}, "Delete opportunity cards"); } },
    ]
  },
  {
    id: "payments",
    get name() { return lt("permissions.modules.payments", {}, "Payments"); },
    icon: Sliders,
    subPermissions: [
      { id: "view_payments", get label() { return lt("permissions.sub.view_payments", {}, "View transactions and revenue"); } },
      { id: "record_payments", get label() { return lt("permissions.sub.record_payments", {}, "Record manual payments and invoices"); } },
      { id: "refund_payments", get label() { return lt("permissions.sub.refund_payments", {}, "Issue refunds"); } },
    ]
  }
];

const MODULE_IDS = new Set(MODULE_PERMISSIONS_CONFIG.map((m) => m.id));

/**
 * An agency owner who is the owner of THIS sub-account's agency (the server's guard lets them through before any
 * permission check). getScopedUser marks an owner of another agency, who joined the sub-account through an invite
 * (and so has an entry for it), with agencyOwnerHere: false - there they are a member like any other.
 */
export const isAgencyOwnerHere = (user) => Boolean(user?.isAgencyOwner && user.agencyOwnerHere !== false);

/** Roles that always bypass granular permission checks (full access). */
function isUnrestrictedRole(user) {
  return Boolean(user?.isPlatformAdmin || user?.isSubAccountAdmin || isAgencyOwnerHere(user));
}

/**
 * Whether `user` can see/access a module at all (used for sidebar nav /
 * settings-tab gating). Accepts both the current shape
 * (`{ enabled: false, ... }`) and the legacy shapes that may exist on older
 * records (`false`, or `{ view: false }` / `{ read: false }`), so previously
 * stored permission documents keep working.
 */
export function isModuleEnabled(user, moduleId) {
  if (!user) return false;
  if (isUnrestrictedRole(user)) return true;
  if (user.isViewer && !user.permissions) return true; // viewers see read-only nav by default

  const perm = user.permissions?.[moduleId];
  if (perm === undefined || perm === null) return true;
  if (perm === false) return false;
  if (typeof perm === "object") {
    if (perm.enabled === false) return false;
    if (perm.view === false || perm.read === false) return false;
  }
  return true;
}

/**
 * Whether `user` can perform a specific granular action (a sub-permission
 * id from MODULE_PERMISSIONS_CONFIG, e.g. "delete_contacts") within a
 * module. Falls back to `true` when the sub-permission was never
 * explicitly turned off, matching the "unless overridden" default used
 * throughout the Roles & Permissions UI.
 */
export function hasSubPermission(user, moduleId, subPermissionId) {
  if (!user) return false;
  if (isUnrestrictedRole(user)) return true;
  if (user.isViewer) return false;
  if (!isModuleEnabled(user, moduleId)) return false;

  const perm = user.permissions?.[moduleId];
  let value = firstSet(perm, [subPermissionId, ...(SUB_ALIASES[moduleId]?.[subPermissionId] || [])]);
  // The agency Team page stores calls under calling.make_calls.
  if (value === undefined && moduleId === "conversations" && subPermissionId === "make_calls") {
    value = firstSet(user.permissions?.calling, ["make_calls"]);
  }
  if (value === undefined) return !EXPLICIT_GRANT_SUBS.has(subPermissionId);
  return value;
}

/**
 * Legacy keys read when a granular checkbox was never stored (first stored one wins). The agency Team page writes
 * generic keys (contacts.delete, contacts.export_import, calendars.book, conversations.send, ...); older My Staff
 * documents may have only some boxes. Mirrors SUB_ALIASES in functions/src/lib/guard.js.
 */
export const SUB_ALIASES = Object.freeze({
  contacts: { view_contacts: ["view"], edit_contacts: ["edit"], delete_contacts: ["delete"], export_contacts: ["export_import", "export"], import_contacts: ["import"], bulk_actions: ["export_import", "bulk"] },
  opportunities: { view_deals: ["view"], create_deals: ["create", "edit"], edit_deals: ["edit"], delete_deals: ["delete"] },
  automation: { view_workflows: ["view"], edit_workflows: ["edit"], delete_workflows: ["delete"], publish_workflows: ["publish"] },
  calendars: { view_appointments: ["view"], book_appointments: ["book", "create"], cancel_appointments: ["delete"], edit_availability: ["edit"] },
  conversations: { view_conversations: ["view"], send_sms: ["send"], send_email: ["send"], delete_messages: ["delete"] },
  payments: { view_payments: ["view"], record_payments: ["edit"] },
});

/** Destructive boxes: never stored at all means not allowed, as the server and firestore.rules have always required. */
export const EXPLICIT_GRANT_SUBS = Object.freeze(new Set(["delete_contacts", "delete_deals", "delete_workflows", "delete_messages", "cancel_appointments"]));

function firstSet(mod, keys) {
  if (!mod || typeof mod !== "object") return undefined;
  for (const k of keys) if (typeof mod[k] === "boolean") return mod[k];
  return undefined;
}

// Generic create/edit/delete action names, mapped to the closest granular
// sub-permission id per module, for callers that don't want to know the
// exact MODULE_PERMISSIONS_CONFIG sub-permission ids.
const ACTION_ALIASES = {
  contacts: { create: "edit_contacts", edit: "edit_contacts", delete: "delete_contacts" },
  opportunities: { create: "create_deals", edit: "edit_deals", delete: "delete_deals" },
  automation: { create: "edit_workflows", edit: "edit_workflows", delete: "delete_workflows" },
  conversations: { delete: "delete_messages" },
  calendars: { create: "book_appointments", edit: "edit_availability", delete: "cancel_appointments" },
};

/**
 * Back-compat helper: can this user create/edit/delete records in
 * `moduleName` for a sub-account they have access to? platform_admin /
 * agency_owner / sub_account_admin always can; viewer never can; staff
 * follows the granular permission stored for that module (falling back to
 * "allowed" when unconfigured).
 */
export function canPerform(user, moduleName, action) {
  if (!user) return false;
  if (isUnrestrictedRole(user)) return true;
  if (user.isViewer) return false;
  if (!MODULE_IDS.has(moduleName)) return true; // no granular config for this module - don't block

  const subPermissionId = ACTION_ALIASES[moduleName]?.[action];
  if (subPermissionId) return hasSubPermission(user, moduleName, subPermissionId);
  return isModuleEnabled(user, moduleName);
}

/**
 * Role names that make someone an admin of a sub-account, including the legacy "subaccount_admin" spelling.
 * Mirrors ADMIN_ROLE_NAMES / isSubAccountAdmin in functions/src/lib/guard.js.
 */
export const SUB_ACCOUNT_ADMIN_ROLES = Object.freeze(["sub_account_admin", "sub_account_owner", "subaccount_admin"]);

export const isSubAccountAdminRole = (role) => SUB_ACCOUNT_ADMIN_ROLES.includes(role);

/**
 * Returns a user object with role & permissions scoped to a specific sub-account
 * if custom subaccount_access exists.
 *
 * - role: the role recorded for this sub-account wins; without one the account-wide role (and its flags) applies,
 *   like roleFor() in firestore.rules.
 * - permissions: the sub-account's permissions object replaces the account-wide one module by module (a module the sub-account stores wins). The account-wide
 *   object stays available as `globalPermissions` for checks whose server side falls back per permission
 *   (e.g. canAccessRecordings vs staffModulePermission in firestore.rules).
 * - agencyOwnerHere: whether an agency owner owns THIS sub-account's agency. With `subAccount` (the SubAccount doc)
 *   it is exact; without it an entry for the sub-account means they joined it from another agency (their own
 *   agency's sub-accounts need none).
 */
export function getScopedUser(user, accountId, subAccount = null) {
  if (!user || !accountId) return user;
  const scoped = user.subaccount_access?.[accountId];
  const agencyOwnerHere = user.isAgencyOwner
    ? (subAccount ? Boolean(subAccount.agency_id) && subAccount.agency_id === user.agency_id : !scoped)
    : undefined;
  if (!scoped) return agencyOwnerHere === false ? { ...user, agencyOwnerHere } : user;
  const globalPermissions = user.permissions || {};
  // Per module, like the server (guard.moduleMapFor) and firestore.rules: a module this sub-account stores wins.
  const permissions = scoped.permissions ? { ...globalPermissions, ...scoped.permissions } : globalPermissions;
  if (!scoped.role) return { ...user, permissions, globalPermissions, ...(user.isAgencyOwner ? { agencyOwnerHere } : {}) };
  return {
    ...user,
    ...(user.isAgencyOwner ? { agencyOwnerHere } : {}),
    role: scoped.role,
    isSubAccountAdmin: isSubAccountAdminRole(scoped.role),
    isStaff: scoped.role === "staff",
    isViewer: scoped.role === "viewer",
    permissions,
    globalPermissions,
  };
}

/**
 * What a My Staff checkbox shows for a stored module map: the box, else its legacy key (agency Team page), else the
 * default (ticked, except destructive boxes). Lets the editor show what the checks enforce, so opening and saving a
 * person configured on the Team page never turns on something that was off there.
 */
export function storedBoxValue(mod, moduleId, box) {
  const v = firstSet(mod, [box, ...(SUB_ALIASES[moduleId]?.[box] || [])]);
  return v === undefined ? !EXPLICIT_GRANT_SUBS.has(box) : v;
}
