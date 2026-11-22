/**
 * What is locked for this person inside a sub-account, and how they can get it. Shared by the sidebar (lock icons),
 * the page outlet (full-page walls) and Settings (per-tab walls) so the menu and the page always agree. Locked items
 * stay visible - these descriptors say why they are locked and who can unlock them.
 *
 * Lock descriptor:
 *   null                                   - open
 *   { type: "plan", module }               - the plan doesn't include the module (UpgradeWall)
 *   { type: "role", requestKey, label, reason?, help?, permKey? } - the person's role doesn't (AccessWall)
 *   LOCK_PENDING                           - not known yet (the account doc that decides "is admin here" is loading)
 *
 * Plan wins over role: asking an admin for something the plan doesn't include gets nobody anywhere.
 * Request keys follow src/lib/accessRequests.js: a staff permission module id ("payments", "account_tools"),
 * "recordings", or "settings:<tabId>" for admin-only Settings tabs.
 */
import { hasSubPermission, isModuleEnabled } from "@/lib/permissions";
import { canAccessRecordings } from "@/lib/recordingService";

/** Waiting for the account doc; render nothing yet rather than flash a wall (or a lock) at an admin. */
export const LOCK_PENDING = Object.freeze({ type: "pending" });

/** A lock that should be shown (plan or role), as opposed to open / still loading. */
export const isShownLock = (lock) => lock?.type === "plan" || lock?.type === "role";

/** Sub-account page path -> staff permission module (Settings > My Staff > Roles & Permissions). */
export const PATH_PERM_KEY = {
  conversations: "conversations",
  calendars: "calendars",
  contacts: "contacts",
  opportunities: "opportunities",
  payments: "payments",
  documents: "payments", // Documents & Contracts ride on the Payments permission
  "phone-system": "phone",
  "ai-agents": "ai_agents",
  marketing: "marketing",
  automation: "automation",
  sites: "sites",
  memberships: "memberships",
  "media-storage": "media_storage",
  reputation: "reputation",
  reporting: "reporting",
};

const MY_STAFF_HELP = "An account admin can turn it on for you in Settings > My Staff.";
const ADMIN_ONLY_HELP = "Ask an admin of this account to make the change for you, or to make you an admin.";

/**
 * Lock for a sub-account page (sidebar item / route segment) by ROLE. Plan locks are checked by the caller first.
 * ctx: { isAdmin, scopedUser, pending, label, icon }
 */
export function pageRoleLock(path, { isAdmin, scopedUser, pending, label, icon }) {
  if (isAdmin) return null;
  if (path === "recordings") {
    if (canAccessRecordings(scopedUser)) return null;
    if (pending) return LOCK_PENDING;
    return {
      type: "role",
      permKey: "recordings",
      requestKey: "recordings",
      label,
      icon,
      reason: "Listening to call recordings isn’t part of your role.",
      help: "An account admin can grant 'Access Call Recordings' in Settings > My Staff.",
    };
  }
  const permKey = PATH_PERM_KEY[path];
  if (!permKey || isModuleEnabled(scopedUser, permKey)) return null;
  if (pending) return LOCK_PENDING;
  return {
    type: "role",
    permKey,
    requestKey: permKey,
    label,
    icon,
    reason: path === "documents" ? "Documents & Contracts are part of the Payments permission, which your role doesn't include." : undefined,
    help: path === "documents" ? "An account admin can turn on Payments for you in Settings > My Staff." : undefined,
  };
}

/**
 * Settings tabs that need more than "can use this account". `who`:
 *   "billing" - agency owners (and platform admins) only; SaaS clients' own admins too
 *   "admin"   - admins of this account only
 *   permKey   - admins, or staff whose permission module is on (and, with `sub`, that checkbox ticked)
 */
export const SETTINGS_TAB_ACCESS = {
  billing: {
    who: "billing",
    label: "Billing",
    reason: "Billing for this account is managed by your agency.",
    help: "Ask your agency owner to make changes to the plan or payment method.",
  },
  "my-staff": {
    who: "admin",
    label: "My Staff",
    reason: "Only admins of this account can add and manage staff.",
    help: "Ask an admin of this account to add or change a team member for you, or to make you an admin.",
  },
  "import-data": {
    who: "admin",
    label: "Import Data",
    reason: "Only admins of this account can import contacts and other data in bulk.",
  },
  data: {
    who: "admin",
    label: "Export & Delete Data",
    reason: "Only admins of this account can export all of its data or ask for it to be deleted.",
  },
  compliance: {
    who: "admin",
    label: "Compliance",
    reason: "Only admins of this account can view and edit the DLT and A2P 10DLC registration details.",
  },
  "sms-provider": {
    who: "admin",
    label: "SMS Provider",
    reason: "Only admins of this account can choose who sends its SMS or change the provider's keys.",
  },
  "manage-scoring": {
    who: "admin",
    label: "Manage Scoring",
    reason: "Only admins of this account can change the lead scoring rules.",
  },
  integrations: {
    who: "admin",
    label: "Integrations",
    reason: "Only admins of this account can connect or change integrations.",
  },
  "external-tracking": {
    who: "admin",
    label: "External Tracking",
    reason: "Only admins of this account can add or change analytics and ad tracking codes.",
  },
  "conversation-providers": {
    who: "admin",
    label: "Conversation Providers",
    reason: "Only admins of this account can manage the services messages are sent through.",
  },
  "media-usage": {
    who: "admin",
    label: "Media Storage Usage",
    reason: "Only admins of this account can see how much storage it uses.",
  },
  // Admin-only whatever the staff "audit_logs" module says: the auditLogs callable (functions/src/wave/audit.js) and the
  // AuditLog rule in firestore.rules only let account admins read the log, so a staff toggle could never open it.
  "audit-logs": {
    who: "admin",
    label: "Audit Logs",
    reason: "Audit logs are only available to account admins.",
    help: "Ask an admin of this account to look something up for you, or to make you an admin.",
  },
  "custom-fields": {
    who: "account_tools",
    sub: "custom_fields",
    label: "Custom Fields",
    reason: "Custom fields are part of the Account Tools permission, which your role doesn't include.",
    help: "An account admin can turn on Account Tools for you in Settings > My Staff.",
  },
  "custom-values": {
    who: "account_tools",
    sub: "custom_fields",
    label: "Custom Values",
    reason: "Custom values are part of the Account Tools permission, which your role doesn't include.",
    help: "An account admin can turn on Account Tools for you in Settings > My Staff.",
  },
  domains: {
    who: "account_tools",
    sub: "domains",
    label: "Domains & URL Redirects",
    reason: "Domains and URL redirects are part of the Account Tools permission, which your role doesn't include.",
    help: "An account admin can turn on Account Tools for you in Settings > My Staff.",
  },
};

/**
 * Lock for a sub-account Settings tab by ROLE. Plan locks (SUB_SETTINGS_MODULE) are checked by the caller first.
 * ctx: { isAdmin, canManageBilling, scopedUser, pending }
 */
export function settingsRoleLock(tabId, { isAdmin, canManageBilling, scopedUser, pending }) {
  const rule = SETTINGS_TAB_ACCESS[tabId];
  if (!rule) return null;
  let open;
  let requestKey = `settings:${tabId}`;
  let kind = "role";
  if (rule.who === "billing") {
    open = canManageBilling;
    // Only whoever pays can act on billing, so the request goes to the agency owner (and a SaaS client's admins).
    requestKey = "billing:manage";
    kind = "plan";
  }
  else if (rule.who === "admin") open = isAdmin;
  else {
    // `sub`: the tab also needs that Account Tools checkbox (firestore.rules checks it on CustomField / CustomValue /
    // UrlRedirect writes).
    open = isAdmin || (rule.sub ? hasSubPermission(scopedUser, rule.who, rule.sub) : isModuleEnabled(scopedUser, rule.who));
    requestKey = rule.who;
  }
  if (open) return null;
  if (pending) return LOCK_PENDING; // a SaaS client's admin may manage billing - wait for the account doc
  return {
    type: "role",
    kind,
    permKey: rule.who === "billing" || rule.who === "admin" ? undefined : rule.who,
    requestKey,
    label: rule.label,
    reason: rule.reason,
    help: rule.help || (rule.who === "admin" ? ADMIN_ONLY_HELP : MY_STAFF_HELP),
  };
}
