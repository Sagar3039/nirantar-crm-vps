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
import { t } from "@/i18n";

/** Waiting for the account doc; render nothing yet rather than flash a wall (or a lock) at an admin. */
export const LOCK_PENDING = Object.freeze({ type: "pending" });

/** A lock that should be shown (plan or role), as opposed to open / still loading. */
export const isShownLock = (lock) => lock?.type === "plan" || lock?.type === "role";

/** Sub-account page path -> staff permission module (Settings > My Staff > Roles & Permissions). */
export const PATH_PERM_KEY = {
  conversations: "conversations",
  "power-dialer": "conversations",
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

// Texts are read when a lock is built (at render), in the person's language: access:locks.*
const myStaffHelp = () => t("access:locks.my_staff_help");
const adminOnlyHelp = () => t("access:locks.admin_only_help");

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
      reason: t("access:locks.recordings.reason"),
      help: t("access:locks.recordings.help"),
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
    reason: path === "documents" ? t("access:locks.documents.reason") : undefined,
    help: path === "documents" ? t("access:locks.documents.help") : undefined,
  };
}

/**
 * Settings tabs that need more than "can use this account". `who`:
 *   "billing" - agency owners (and platform admins) only; SaaS clients' own admins too
 *   "admin"   - admins of this account only
 *   permKey   - admins, or staff whose permission module is on (and, with `sub`, that checkbox ticked)
 * Texts: access:locks.tabs.<tabId>.label / .reason, and .help where `help` is set (else the default help line).
 */
export const SETTINGS_TAB_ACCESS = {
  billing: {
    who: "billing",
    help: true,
  },
  "my-staff": {
    who: "admin",
    help: true,
  },
  "import-data": {
    who: "admin",
  },
  data: {
    who: "admin",
  },
  compliance: {
    who: "admin",
  },
  "sms-provider": {
    who: "admin",
  },
  "manage-scoring": {
    who: "admin",
  },
  integrations: {
    who: "admin",
  },
  "external-tracking": {
    who: "admin",
  },
  "conversation-providers": {
    who: "admin",
  },
  "media-usage": {
    who: "admin",
  },
  // Admin-only whatever the staff "audit_logs" module says: the auditLogs callable (functions/src/wave/audit.js) and the
  // AuditLog rule in firestore.rules only let account admins read the log, so a staff toggle could never open it.
  "audit-logs": {
    who: "admin",
    help: true,
  },
  "custom-fields": {
    who: "account_tools",
    sub: "custom_fields",
    help: true,
  },
  "custom-values": {
    who: "account_tools",
    sub: "custom_fields",
    help: true,
  },
  domains: {
    who: "account_tools",
    sub: "domains",
    help: true,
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
    label: t(`access:locks.tabs.${tabId}.label`),
    reason: t(`access:locks.tabs.${tabId}.reason`),
    help: rule.help ? t(`access:locks.tabs.${tabId}.help`) : rule.who === "admin" ? adminOnlyHelp() : myStaffHelp(),
  };
}
