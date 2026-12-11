import { Outlet, Link, useLocation, useParams, useNavigate, Navigate } from "react-router-dom";
import PageErrorBoundary from "@/components/PageErrorBoundary";
import PageLoader from "@/components/PageLoader";
import { Suspense } from "react";
import { useEntitlements } from "@/lib/EntitlementsContext";
import UpgradeWall from "@/components/billing/UpgradeWall";
import AccountLockScreen from "@/components/billing/AccountLockScreen";
import StartTrialScreen from "@/components/billing/StartTrialScreen";
import SubAccountStatusBanner from "@/components/billing/SubAccountStatusBanner";
import VerifyContactBanner from "@/components/auth/VerifyContactBanner";
import PlatformMessagesHost from "@/components/platformMessages/PlatformMessagesHost";
import MenuHighlightDot from "@/components/platformMessages/MenuHighlightDot";
import { SUB_PATH_MODULE, SUB_SETTINGS_MODULE, MODULE_LABEL } from "@/lib/planAccess";
import AccessWall from "@/components/access/AccessWall";
import { pageRoleLock, settingsRoleLock, isShownLock } from "@/components/access/SubAccountLocks";
import { useState, useEffect, useMemo } from "react";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";
import NoSubAccountAssigned from "./NoSubAccountAssigned";
import {
  LayoutDashboard, MessageSquare, Calendar, Users, GitBranch,
  Megaphone, Zap, Settings, BarChart3, ChevronLeft, Menu,
  Rocket, Bot, Globe, ShoppingCart, Star,
  HardDrive, Store, CreditCard, ChevronDown,
  Phone, Mail, MessageCircle, Hash, Lock, Tag,
  ClipboardList, Palette, Activity, Link2, History, Target, Headphones,
  LogOut, CornerUpLeft, Shield, Mic, ExternalLink, Scale, Link as LinkIcon, FileSignature, Database
} from "lucide-react";
import {
  useAgencyShell, subAccountMenuLinks, activeAnnouncements, useDismissedAnnouncements,
  MaintenanceBanner, AnnouncementBanner,
} from "@/components/settings/subaccount/shell";
import { cn } from "@/lib/utils";
import { BRAND } from "@/lib/brand";
import { BrandMark } from "@/components/brand/BrandMark";
import { useAuth, hasSubAccountAccess } from "@/lib/AuthContext";
import { getScopedUser, isSubAccountAdminRole } from "@/lib/permissions";
import SubAccountSwitcher from "./SubAccountSwitcher";
import Dialer from "./Dialer";
import IncomingCallListener from "./IncomingCallListener";
import QuickNotesWidget from "./QuickNotesWidget";
import BulkActionTray from "./bulk/BulkActionTray";
import NotificationBell from "./notifications/NotificationBell";
import RunningBulkIndicator from "./bulk/RunningBulkIndicator";
import HelpMenu from "@/components/help/HelpMenu";
import ThemeToggle from "@/components/theme/ThemeToggle";
import LanguageMenu from "@/components/i18n/LanguageMenu";
import { useNavTheme } from "@/lib/theme";
import NavSearchBar from "./search/NavSearchBar";
import { watchSubAccount } from "@/lib/tenancyWrites";
import { setAccountPhoneCountry } from "@/lib/accountPhoneCountry";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useNoIndex } from "@/hooks/usePageHead";
import useIndiaSms from "@/hooks/useIndiaSms";
import AiAssistProvider from "@/components/ai/AiAssistProvider";


/** Plan module per page path. Documents & Contracts is part of Payments (same plan module and permission). */
const PATH_PLAN_MODULE = SUB_PATH_MODULE; // Documents & Contracts is gated with Payments (planAccess.js)

/**
 * Renders the sub-account page, or a wall when its module is not in the plan / the subscription is inactive / the
 * person's role doesn't include it. The walls say why and how to get access (upgrade, or ask an admin).
 *   roleLockFor(segment) - the layout's role lock for a page path (see SubAccountLocks.js); plan is checked here first
 *   outletContext        - handed to the page (Settings reads its per-tab locks from it)
 */
function GatedSubOutlet({ roleLockFor, outletContext }) {
  const { t } = useTranslation("shell");
  const { pathname } = useLocation();
  const ent = useEntitlements();
  const segment = pathname.split("/")[3] || "";
  const planModule = PATH_PLAN_MODULE[segment];
  const saasClient = ent.source === "saas";
  const { accountId } = useParams();
  if (!ent.ready) return null;
  if (!ent.permissive && ent.state === "setup_required") return <StartTrialScreen />;
  // Account admins may still open Settings (billing) to fix a SaaS payment; everyone else gets the lock screen.
  if (!ent.permissive && ent.state === "restricted" && !(segment === "settings-account" && ent.canManageBilling && ent.lockReason?.startsWith("saas_"))) {
    return <AccountLockScreen accountId={accountId} />;
  }

  // Agency sub-account enabled_features gate
  const enabledFeatures = Array.isArray(outletContext?.account?.enabled_features) ? outletContext.account.enabled_features : null;
  if (enabledFeatures && segment && segment !== "launchpad" && segment !== "dashboard" && segment !== "app-marketplace" && segment !== "settings-account" && segment !== "settings" && segment !== "suggestions" && segment !== "support") {
    const mod = PATH_PLAN_MODULE[segment] || segment;
    if (!enabledFeatures.includes(mod) && !enabledFeatures.includes(segment)) {
      return (
        <div className="flex h-full min-h-[400px] flex-col items-center justify-center p-8 text-center">
          <div className="h-12 w-12 rounded-xl bg-surface-2 border border-line flex items-center justify-center text-ink-3 mb-4">
            <Lock className="w-6 h-6" />
          </div>
          <h3 className="text-base font-semibold text-ink">{t("layout.module_disabled.title")}</h3>
          <p className="mt-1 max-w-sm text-[13px] text-ink-3 leading-relaxed">
            {t("layout.module_disabled.body")}
          </p>
        </div>
      );
    }
  }

  if (planModule && !ent.hasModule(planModule)) return <UpgradeWall kind="module" featureKey={planModule} saasClient={saasClient} />;
  const roleLock = roleLockFor ? roleLockFor(segment) : null;
  if (roleLock?.type === "pending") return null; // still finding out whether this person is an admin here
  if (roleLock) {
    return (
      <AccessWall
        label={roleLock.label}
        requestKey={roleLock.requestKey}
        kind={roleLock.kind}
        accountId={accountId}
        reason={roleLock.reason}
        help={roleLock.help}
        icon={roleLock.icon}
      />
    );
  }
  return <Outlet context={outletContext} />;
}

// The English labels below are fallbacks only: the menu shows t("nav:main.<path>") / t("nav:settings.<id>").
const mainNavItems = [
  { label: "Launchpad", icon: Rocket, path: "launchpad" }, // i18n-ignore
  { label: "Dashboard", icon: LayoutDashboard, path: "dashboard" }, // i18n-ignore
  { label: "Conversations", icon: MessageSquare, path: "conversations" }, // i18n-ignore
  { label: "Call Recordings", icon: Mic, path: "recordings" }, // i18n-ignore
  { label: "Calendars", icon: Calendar, path: "calendars" }, // i18n-ignore
  { label: "Contacts", icon: Users, path: "contacts" }, // i18n-ignore
  { label: "Opportunities", icon: GitBranch, path: "opportunities" }, // i18n-ignore
  { label: "Payments", icon: ShoppingCart, path: "payments" }, // i18n-ignore
  { label: "Documents & Contracts", icon: FileSignature, path: "documents" }, // i18n-ignore
  { divider: true },
  { label: "AI Agents", icon: Bot, path: "ai-agents" }, // i18n-ignore
  { label: "Marketing", icon: Megaphone, path: "marketing" }, // i18n-ignore
  { label: "Automation", icon: Zap, path: "automation" }, // i18n-ignore
  { label: "Sites", icon: Globe, path: "sites" }, // i18n-ignore
  { label: "Memberships", icon: CreditCard, path: "memberships" }, // i18n-ignore
  { label: "Media Storage", icon: HardDrive, path: "media-storage" }, // i18n-ignore
  { label: "Reputation", icon: Star, path: "reputation" }, // i18n-ignore
  { label: "Reporting", icon: BarChart3, path: "reporting" }, // i18n-ignore
  { label: "App Marketplace", icon: Store, path: "app-marketplace" }, // i18n-ignore
];

// The English labels below are fallbacks only: the menu shows t("nav:main.<path>") / t("nav:settings.<id>").
const settingsNavSections = [
  {
    key: "my_business",
    label: "MY BUSINESS", // i18n-ignore
    items: [
      { id: "business-profile", label: "Business Profile", icon: GitBranch }, // i18n-ignore
      { id: "my-profile", label: "Profile & Password", icon: Lock }, // i18n-ignore
      { id: "billing", label: "Billing", icon: CreditCard }, // i18n-ignore
      { id: "my-staff", label: "My Staff", icon: Users }, // i18n-ignore
      { id: "opportunities-pipelines", label: "Opportunities & Pipelines", icon: GitBranch }, // i18n-ignore
    ]
  },
  {
    key: "business_services",
    label: "BUSINESS SERVICES", // i18n-ignore
    items: [
      { id: "calendars", label: "Calendars", icon: Calendar }, // i18n-ignore
      { id: "email-sync", label: "Email Synchronization", icon: Mail }, // i18n-ignore
      { id: "email-services", label: "Email Services", icon: Mail }, // i18n-ignore
      { id: "phone", label: "Phone System", icon: Phone }, // i18n-ignore
      { id: "sms-provider", label: "SMS Provider", icon: MessageSquare }, // i18n-ignore
      { id: "whatsapp", label: "WhatsApp", icon: MessageCircle }, // i18n-ignore
      { id: "chat-widget", label: "Chat Widget", icon: MessageCircle }, // i18n-ignore
      { id: "compliance", label: "Compliance", icon: Scale }, // i18n-ignore
    ]
  },
  {
    key: "other_settings",
    label: "OTHER SETTINGS", // i18n-ignore
    items: [
      { id: "contacts", label: "Contacts", icon: Users }, // i18n-ignore
      { id: "custom-fields", label: "Custom Fields", icon: Hash }, // i18n-ignore
      { id: "custom-values", label: "Custom Values", icon: Hash }, // i18n-ignore
      { id: "import-data", label: "Import Data", icon: Users }, // i18n-ignore
      { id: "data", label: "Export & Delete Data", icon: Database }, // i18n-ignore
      { id: "manage-scoring", label: "Manage Scoring", icon: Target }, // i18n-ignore
      { id: "domains", label: "Domains & URL Redirects", icon: Globe }, // i18n-ignore
      { id: "external-tracking", label: "External Tracking", icon: Activity }, // i18n-ignore
      { id: "integrations", label: "Integrations", icon: Link2 }, // i18n-ignore
      { id: "conversation-providers", label: "Conversation Providers", icon: Headphones }, // i18n-ignore
      { id: "tags", label: "Tags", icon: Tag }, // i18n-ignore
      { id: "media-usage", label: "Media Storage Usage", icon: HardDrive }, // i18n-ignore
      { id: "audit-logs", label: "Audit Logs", icon: ClipboardList }, // i18n-ignore
      { id: "version-history", label: "Version History", icon: History }, // i18n-ignore
      { id: "brand-boards", label: "Brand Boards", icon: Palette }, // i18n-ignore
    ]
  }
];

export default function SubAccountLayout() {
  const navTheme = useNavTheme(); // the look of the sidebars and top bar
  const theme = navTheme; // the logo sits on them
  const { t } = useTranslation(["nav", "shell"]); // menu labels in the person's interface language (src/i18n)
  /** The menu label in the interface language; the English label in the list is the fallback. */
  const navLabel = (item) => (item?.path ? t(`main.${item.path}`, { defaultValue: item.label }) : item?.label);
  useNoIndex(); // signed-in or private screen: keep it out of search results
  const [collapsed, setCollapsed] = useState(() => {
    return localStorage.getItem("nexus_subaccount_sidebar_collapsed") === "true";
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const location = useLocation();
  const { accountId } = useParams();
  const { user, logout } = useAuth();
  const ent = useEntitlements();
  const navigate = useNavigate();
  const [account, setAccount] = useState(null);

  const [loadedFor, setLoadedFor] = useState(null);
  const assigned = Array.isArray(user?.assigned_subaccounts) ? user.assigned_subaccounts : [];
  const docReady = loadedFor === accountId;
  // Access is decided per sub-account (never "any agency user can open any
  // /account/:id"): platform admins -> any; agency owners -> only when the
  // sub-account's own agency_id is theirs; everyone else -> assigned only.
  // The owner is who the server stamped (owner_uid) - an e-mail match proves nothing.
  const isOwner = docReady && account && Boolean(account.owner_uid) && account.owner_uid === user?.uid;
  const hasAccessToAccount =
    user?.isPlatformAdmin === true ||
    assigned.includes(accountId) ||
    Boolean(isOwner) ||
    (user?.isAgencyOwner === true && docReady && hasSubAccountAccess(user, accountId, account?.agency_id, account));
  const hasAgencyAccess = user?.agency_access === true; // only used for showing the "back to agency" link
  const checkingAccess = !docReady && !assigned.includes(accountId) && !user?.isPlatformAdmin;

  const isSettingsRoute = location.pathname.includes('/settings-account');
  const searchParams = new URLSearchParams(location.search);
  const activeTab = searchParams.get('tab') || 'business-profile';

  const toggleCollapse = () => {
    setCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem("nexus_subaccount_sidebar_collapsed", String(next));
      return next;
    });
  };

  const goToSettingsTab = (tab, isMobile = false) => {
    if (isMobile) setMobileMenuOpen(false);
    navigate(`/account/${accountId}/settings-account?tab=${tab}`);
  };

  useEffect(() => {
    setAccount(null);
    setLoadedFor(null);
    if (!accountId || !user?.uid) return undefined;
    // A VPS sub-account is read from the VPS and read again when its settings change (SSE), so a new name, logo or
    // time zone saved in Settings shows in the shell at once; others: the Firestore document once (src/lib/tenancyWrites.js).
    return watchSubAccount(
      accountId,
      (res) => {
        setAccount(res || null);
        setLoadedFor(accountId);
        setAccountPhoneCountry(res); // contact phone inputs start in this sub-account's country (its time zone)
      },
      (err) => {
        console.warn("Could not load subaccount doc:", err);
        setAccount(null);
        setLoadedFor(accountId);
      },
    );
  }, [accountId, user?.uid]);

  // Must stay above the early returns below: hooks have to run in the same order on every render. Calling this after
  // them crashed the whole page (blank screen) the moment access finished checking for an agency owner opening one of
  // their sub-accounts, because the "checking access" render and the "ready" render ran a different number of hooks.
  // With the account doc, getScopedUser knows whether an agency owner owns THIS sub-account's agency.
  const scopedUser = useMemo(() => getScopedUser(user, accountId, docReady ? account : null), [user, accountId, docReady, account]);
  // the top bar switcher shows this sub-account even when its own list leaves it out
  const openAccount = useMemo(() => (docReady && account ? { id: accountId, ...account } : null), [docReady, account, accountId]);
  // Agency-driven shell: white-label, custom menu links, announcements, platform maintenance banner.
  const { agency, branding, platform } = useAgencyShell(docReady ? account?.agency_id : null);
  const customLinks = useMemo(() => subAccountMenuLinks(agency, accountId), [agency, accountId]);
  const announcements = useMemo(() => activeAnnouncements(agency, accountId), [agency, accountId]);
  const { dismissed, dismiss } = useDismissedAnnouncements(user);
  const unreadAnnouncements = announcements.filter((a) => !dismissed.has(a.id)).length;
  // "SMS Provider" (MSG91) is for India: it leaves the Settings menu everywhere else.
  const indiaSms = useIndiaSms(isSettingsRoute ? accountId : null, docReady ? account : null);

  if (checkingAccess) {
    return (
      <div role="status" aria-label={t("shell:layout.checking_access")} className="fixed inset-0 flex items-center justify-center bg-canvas">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-line-2 border-t-ink-2" />
      </div>
    );
  }

  if (!hasAccessToAccount) {
    if (user?.isAgencyOwner) {
      return <Navigate to="/dashboard" replace />;
    }
    if (assigned.length > 0) {
      return <Navigate to={`/account/${assigned[0]}/dashboard`} replace />;
    }
    return <NoSubAccountAssigned />;
  }

  const isPlatformAdmin = user?.isPlatformAdmin === true;
  const isAgencyOwner = user?.isAgencyOwner === true || user?.role === "agency_owner";
  // The role recorded for THIS sub-account wins over the account-wide role (admin in A, staff in B).
  const scopedRole = user?.subaccount_access?.[accountId]?.role || null;
  const roleHere = scopedRole || user?.role;
  const isSubAccountAdmin = isSubAccountAdminRole(roleHere) || (!scopedRole && (user?.isSubAccountAdmin === true || user?.isSubAccountOwner === true));
  const isViewer = roleHere === "viewer" || (!scopedRole && user?.isViewer === true);

  // When an agency owner enters a sub-account, check if he is the sub-account admin/owner
  const isSubAccountOwnerOrAdmin =
    Boolean(isOwner) ||
    (isAgencyOwner && account?.agency_id && account.agency_id === user?.agency_id) ||
    isSubAccountAdminRole(scopedRole) ||
    (!isAgencyOwner && isSubAccountAdmin);

  // If agency owner is sub-account admin, show as Account Admin; if not, show as normal Staff
  const effectiveRole = isPlatformAdmin
    ? t("shell:layout.roles.platform_admin")
    : isAgencyOwner
    ? isSubAccountOwnerOrAdmin
      ? t("shell:layout.roles.account_admin")
      : t("shell:layout.roles.staff")
    : isSubAccountAdmin
    ? t("shell:layout.roles.account_admin")
    : isViewer
    ? t("shell:layout.roles.viewer")
    : t("shell:layout.roles.staff");

  const effectiveIsSubAccountAdmin = isPlatformAdmin || isSubAccountOwnerOrAdmin;
  // Agency owners pay for their sub-accounts; a SaaS client's own admins pay their agency (the server allows both).
  const canManageBilling = isPlatformAdmin || isAgencyOwner || (ent.source === "saas" && ent.canManageBilling && effectiveIsSubAccountAdmin);

  // Locked items stay in the menu (muted, with a lock) and open a wall that says how to get access - nothing is
  // silently hidden. Plan wins over role. Until the account doc loads we can't tell whether this person is an admin
  // here, so would-be role locks are "pending" (no icon in the menu, nothing rendered by the outlet).
  const lockCtx = { isAdmin: effectiveIsSubAccountAdmin, canManageBilling, scopedUser, pending: !docReady };
  const planLock = (module) => (module && ent.ready && !ent.hasModule(module) ? { type: "plan", module } : null);
  const roleLockFor = (path) => {
    const item = mainNavItems.find((i) => i.path === path);
    const label = item ? navLabel(item) : MODULE_LABEL[PATH_PLAN_MODULE[path]] || t("this_page");
    return pageRoleLock(path, { ...lockCtx, label, icon: item?.icon });
  };
  const settingsLockFor = (tabId) => planLock(SUB_SETTINGS_MODULE[tabId]) || settingsRoleLock(tabId, lockCtx);
  // Handed to the page through the outlet so Settings shows the same locks as this menu.
  // pending: the account doc (owner_uid / agency_id) hasn't loaded, so isAdmin may still turn true - pages wait rather
  // than flash an "only admins" note at an owner or agency owner.
  const outletContext = { account, subAccountAccess: { settingsLockFor, isViewer, isAdmin: effectiveIsSubAccountAdmin, canManageBilling, pending: !docReady } };

  const enabledFeatures = Array.isArray(account?.enabled_features) ? account.enabled_features : null;
  const isFeatureAllowed = (path) => {
    if (!enabledFeatures) return true;
    if (path === "launchpad" || path === "dashboard" || path === "app-marketplace") return true;
    const mod = PATH_PLAN_MODULE[path] || path;
    return enabledFeatures.includes(mod) || enabledFeatures.includes(path);
  };

  const filteredMainNav = mainNavItems.filter((item) => item.divider || isFeatureAllowed(item.path));
  const mainNavWithLocks = filteredMainNav.map((item) =>
    item.divider ? item : { ...item, label: navLabel(item), lock: planLock(PATH_PLAN_MODULE[item.path]) || roleLockFor(item.path) }
  );

  const settingsNavWithLocks = settingsNavSections.map((section) => ({
    ...section,
    label: t(`settings_sections.${section.key}`, { defaultValue: section.label }),
    items: section.items.filter((item) => item.id !== "sms-provider" || indiaSms).map((item) => ({ ...item, label: t(`settings.${item.id}`, { defaultValue: item.label }), lock: settingsLockFor(item.id) })),
  }));

  /** Accessible name for a menu row: "Payments (locked)". */
  const lockedName = (label, lock) => (isShownLock(lock) ? t("locked_name", { label }) : label);
  /** Hover hint on a locked row: what it is and what opening it offers. */
  const lockHint = (label, lock) =>
    lock?.type === "plan"
      ? t("lock_hint_plan", { label })
      : t("lock_hint_role", { label });
  /** Small lock: right of the label when expanded, a badge on the icon when collapsed. */
  const lockMark = <Lock aria-hidden="true" className="ml-auto h-3 w-3 flex-shrink-0 text-ink-4" />;
  const lockBadge = (
    <span aria-hidden="true" className="absolute -bottom-1 -right-1.5 grid h-3 w-3 place-items-center rounded-full bg-surface-1 ring-1 ring-line-2">
      <Lock className="h-2 w-2 text-ink-3" />
    </span>
  );

  const navRowCls = (active, iconOnly, locked = false) =>
    cn(
      "relative flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13.5px] font-medium transition-colors group",
      active ? "bg-surface-3 text-ink" : locked ? "text-ink-4 hover:bg-surface-2 hover:text-ink-3" : "text-ink-3 hover:bg-surface-2 hover:text-ink",
      iconOnly && "justify-center px-0"
    );
  const navIconCls = (active, locked = false) =>
    cn(
      "h-4 w-4 flex-shrink-0 transition-colors",
      active ? "text-ink-2" : locked ? "text-ink-4 opacity-70 group-hover:opacity-100" : "text-ink-4 group-hover:text-ink-3"
    );
  const activeBar = <span aria-hidden="true" className="absolute -left-3 top-2 bottom-2 w-[2px] rounded-r-full bg-primary" />;

  const withTooltip = (key, label, el) => (
    <TooltipProvider key={key} delayDuration={100}>
      <Tooltip>
        <TooltipTrigger asChild>{el}</TooltipTrigger>
        <TooltipContent side="right" className="border-line-2 bg-surface-2 text-[12px] font-medium text-ink">
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );

  const renderMainNavItem = (item, isMobile = false, idx = 0) => {
    const iconOnly = !isMobile && collapsed;
    if (item.divider) {
      return iconOnly ? (
        <div key={`divider-${idx}`} aria-hidden="true" className="mx-2 my-3 border-t border-line" />
      ) : (
        <p key={`divider-${idx}`} className="eyebrow px-2.5 pb-1.5 pt-5">{t("shell:layout.groups.grow")}</p>
      );
    }
    const fullPath = `/account/${accountId}/${item.path}`;
    const active = location.pathname === fullPath || location.pathname.startsWith(fullPath + '/');
    const locked = isShownLock(item.lock);

    // Locked items still navigate: the page shows why it's locked and how to get it.
    const linkEl = (
      <Link
        key={item.path}
        to={fullPath}
        aria-current={active ? "page" : undefined}
        aria-label={iconOnly ? lockedName(item.label, item.lock) : undefined}
        title={locked && !iconOnly ? lockHint(item.label, item.lock) : undefined}
        onClick={() => isMobile && setMobileMenuOpen(false)}
        className={navRowCls(active, iconOnly, locked)}
      >
        {active && activeBar}
        <span className="relative flex flex-shrink-0">
          <item.icon aria-hidden="true" className={navIconCls(active, locked)} />
          {locked && iconOnly && lockBadge}
        </span>
        {!iconOnly && <span className="flex-1 truncate">{item.label}</span>}
        {!locked && <MenuHighlightDot path={fullPath} iconOnly={iconOnly} />}
        {locked && !iconOnly && (
          <>
            {lockMark}
            <span className="sr-only">{t("shell:layout.locked_sr")}</span>
          </>
        )}
      </Link>
    );

    return iconOnly ? withTooltip(item.path, lockedName(item.label, item.lock), linkEl) : linkEl;
  };

  const renderSettingsNavItem = (item, isMobile = false) => {
    const active = activeTab === item.id;
    const iconOnly = !isMobile && collapsed;
    const locked = isShownLock(item.lock);
    const btnEl = (
      <button
        key={item.id}
        type="button"
        aria-current={active ? "page" : undefined}
        aria-label={iconOnly ? lockedName(item.label, item.lock) : undefined}
        title={locked && !iconOnly ? lockHint(item.label, item.lock) : undefined}
        onClick={() => goToSettingsTab(item.id, isMobile)}
        className={navRowCls(active, iconOnly, locked)}
      >
        {active && activeBar}
        <span className="relative flex flex-shrink-0">
          <item.icon aria-hidden="true" className={navIconCls(active, locked)} />
          {locked && iconOnly && lockBadge}
        </span>
        {!iconOnly && (
          <>
            <span className="flex-1 truncate">{item.label}</span>
            {item.badge && (
              <span className="rounded-full border border-line-2 px-1.5 text-[10.5px] font-medium leading-4 text-ink-3">
                {item.badge}
              </span>
            )}
            {locked && (
              <>
                {lockMark}
                <span className="sr-only">{t("shell:layout.locked_sr")}</span>
              </>
            )}
          </>
        )}
      </button>
    );

    return iconOnly ? withTooltip(item.id, lockedName(item.label, item.lock), btnEl) : btnEl;
  };

  const openSettings = () => navigate(`/account/${accountId}/settings-account?tab=business-profile`);

  const settingsRow = (isMobile) => {
    const iconOnly = !isMobile && collapsed;
    const el = (
      <button
        type="button"
        aria-label={iconOnly ? t("shell:layout.settings") : undefined}
        onClick={() => {
          if (isMobile) setMobileMenuOpen(false);
          openSettings();
        }}
        aria-current={isSettingsRoute ? "page" : undefined}
        className={navRowCls(isSettingsRoute, iconOnly)}
      >
        {isSettingsRoute && activeBar}
        <Settings aria-hidden="true" className={navIconCls(isSettingsRoute)} />
        {!iconOnly && <span className="flex-1 truncate">{t("shell:layout.settings")}</span>}
      </button>
    );
    return iconOnly ? withTooltip("settings", t("shell:layout.settings"), el) : el;
  };

  // White-label: the agency's logo for this background and its portal title (Agency.company_settings.white_label).
  const appName = (branding.portal_title || "").trim() || BRAND.name;
  const logoUrl = (theme === "light" ? branding.logo_light_url || branding.logo_dark_url : branding.logo_dark_url || branding.logo_light_url) || "";
  const brand = (
    <div className="flex min-w-0 items-center gap-2.5">
      {logoUrl ? (
        <img src={logoUrl} alt="" className="h-6 max-w-[120px] flex-shrink-0 object-contain" />
      ) : appName === BRAND.name ? (
        <BrandMark size={24} />
      ) : (
        <span aria-hidden="true" className="grid h-6 w-6 flex-shrink-0 place-items-center rounded-md bg-primary text-[12px] font-semibold text-white">{appName[0].toUpperCase()}</span>
      )}
      <span className="truncate text-[14px] font-semibold tracking-[-0.01em] text-ink">{appName}</span>
    </div>
  );

  // Agency custom menu links: "new_tab" opens the URL, "iframe" opens it inside the app.
  const renderCustomLink = (link, isMobile = false) => {
    const iconOnly = !isMobile && collapsed;
    const inApp = link.open_mode === "iframe";
    const path = `/account/${accountId}/custom/${link.id}`;
    const active = inApp && location.pathname === path;
    const inner = (
      <>
        {active && activeBar}
        <LinkIcon aria-hidden="true" className={navIconCls(active)} />
        {!iconOnly && <span className="flex-1 truncate">{link.label}</span>}
        {!iconOnly && !inApp && <ExternalLink aria-hidden="true" className="h-3 w-3 flex-shrink-0 text-ink-4" />}
      </>
    );
    const el = inApp ? (
      <Link
        key={link.id}
        to={path}
        aria-current={active ? "page" : undefined}
        aria-label={iconOnly ? link.label : undefined}
        onClick={() => isMobile && setMobileMenuOpen(false)}
        className={navRowCls(active, iconOnly)}
      >
        {inner}
      </Link>
    ) : (
      <a
        key={link.id}
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={iconOnly ? t("shell:layout.new_tab_label", { label: link.label }) : undefined}
        className={navRowCls(false, iconOnly)}
      >
        {inner}
      </a>
    );
    return iconOnly ? withTooltip(`custom-${link.id}`, link.label, el) : el;
  };
  const customLinksBlock = (isMobile) =>
    customLinks.length > 0 && (
      <>
        {!isMobile && collapsed ? (
          <div aria-hidden="true" className="mx-2 my-3 border-t border-line" />
        ) : (
          <p className="eyebrow px-2.5 pb-1.5 pt-5">{t("shell:layout.groups.links")}</p>
        )}
        {customLinks.map((l) => renderCustomLink(l, isMobile))}
      </>
    );

  const userInitial = (user?.full_name?.[0] || user?.email?.[0] || "U").toUpperCase();

  return (
    <div className="flex h-screen bg-canvas overflow-hidden font-sans">
      {/* Desktop Sidebar - hidden on the Settings page, which has its own menu (with a Back link) */}
      {!isSettingsRoute && (
      <aside data-theme={navTheme}
        className={cn(
          "hidden md:flex flex-col flex-shrink-0 border-r border-line bg-surface-1 text-ink transition-[width] duration-200 z-30",
          collapsed ? "w-[60px]" : "w-[248px]"
        )}
      >
        {/* Brand row */}
        <div className={cn("flex h-14 flex-shrink-0 items-center px-3", collapsed ? "justify-center" : "justify-between pl-4")}>
          {!collapsed && brand}
          <button
            aria-label={collapsed ? t("shell:layout.expand_sidebar") : t("shell:layout.collapse_sidebar")}
            type="button"
            onClick={toggleCollapse}
            className="grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
            title={collapsed ? t("shell:layout.expand_sidebar") : t("shell:layout.collapse_sidebar")}
          >
            {collapsed ? <Menu aria-hidden="true" className="h-4 w-4" /> : <ChevronLeft aria-hidden="true" className="h-4 w-4" />}
          </button>
        </div>

        {/* Account Switcher */}
        <div className="flex-shrink-0 px-3 pb-3">
          <SubAccountSwitcher collapsed={collapsed} openAccount={openAccount} />
        </div>

        {/* Navigation - always the main menu */}
        <nav aria-label={t("shell:layout.sub_account_nav")} className="flex-1 space-y-0.5 overflow-y-auto px-3 py-2 custom-scrollbar">
          {!collapsed && <p className="eyebrow px-2.5 pb-1.5">{t("shell:layout.groups.workspace")}</p>}
          {mainNavWithLocks.map((item, i) => renderMainNavItem(item, false, i))}
          {customLinksBlock(false)}
        </nav>

        {/* Bottom Actions */}
        <div className="flex-shrink-0 space-y-0.5 border-t border-line p-3">
          {settingsRow(false)}
        </div>
      </aside>
      )}

      {/* Settings menu: a second column beside the main sidebar, only on the Settings page */}
      {isSettingsRoute && (
        <aside data-theme={navTheme} className="hidden md:flex w-[248px] flex-col flex-shrink-0 border-r border-line bg-surface-1 z-20" aria-label={t("shell:layout.settings_menu")}>
          <div className="flex h-14 flex-shrink-0 items-center px-3">
            <button
              type="button"
              onClick={() => navigate(`/account/${accountId}/dashboard`)}
              className="flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
            >
              <ChevronLeft aria-hidden="true" className="h-4 w-4" /> {t("shell:layout.back_to_dashboard")}
            </button>
          </div>
          <div className="px-5 pb-2">
            <h2 className="text-[14px] font-semibold text-ink">{t("shell:layout.settings")}</h2>
            {account?.name && <p className="truncate text-[12px] text-ink-3">{account.name}</p>}
          </div>
          <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-3 custom-scrollbar">
            {settingsNavWithLocks.map((section) => (
              <div key={section.key} className="space-y-0.5">
                <p className="eyebrow px-2.5 pb-1.5">{section.label}</p>
                {section.items.map((item) => renderSettingsNavItem(item, true))}
              </div>
            ))}
          </nav>
        </aside>
      )}

      {/* Mobile Drawer */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent data-theme={navTheme} side="left" aria-describedby={undefined} className="flex w-72 flex-col border-r border-line bg-surface-1 p-0 text-ink">
          <SheetTitle className="sr-only">{t("shell:layout.nav_menu")}</SheetTitle>
          <div className="flex h-14 flex-shrink-0 items-center px-4">{brand}</div>

          <div className="px-3 pb-3">
            <SubAccountSwitcher collapsed={false} />
          </div>

          <nav aria-label={t("shell:layout.sub_account_nav")} className="flex-1 space-y-0.5 overflow-y-auto px-3 py-2">
            <p className="eyebrow px-2.5 pb-1.5">{t("shell:layout.groups.workspace")}</p>
            {mainNavWithLocks.map((item, i) => renderMainNavItem(item, true, i))}
            {customLinksBlock(true)}
          </nav>

          <div className="space-y-0.5 border-t border-line p-3">
            {settingsRow(true)}
            <div className="flex gap-1.5 sm:hidden"><ThemeToggle /><LanguageMenu /></div>
          </div>
        </SheetContent>
      </Sheet>

      {/* Main Container */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Top Header Bar */}
        <header data-theme={navTheme} className="sticky top-0 z-30 flex h-14 flex-shrink-0 items-center justify-between gap-3 border-b border-line bg-canvas px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink md:hidden"
              aria-label={t("shell:layout.open_nav_menu")}
            >
              <Menu aria-hidden="true" className="h-[18px] w-[18px]" />
            </button>
            <NavSearchBar
              scope="subaccount"
              accountId={accountId}
              accountName={account?.name || ""}
              user={user}
            />
          </div>

          <div className="flex flex-shrink-0 items-center gap-1.5">
            <Dialer />
            <IncomingCallListener accountId={accountId} />
            <QuickNotesWidget />
            <RunningBulkIndicator />
            <NotificationBell />
            <HelpMenu supportPath={`/account/${accountId}/support`} suggestionsPath={`/account/${accountId}/suggestions`} />
            {/* On phones these are in the menu: the top bar has no room for them. */}
            <span className="hidden sm:contents"><ThemeToggle /><LanguageMenu /></span>

            {announcements.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    aria-label={unreadAnnouncements ? t("shell:layout.announcements_new", { count: unreadAnnouncements }) : t("shell:layout.announcements")}
                    type="button"
                    className="relative grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                  >
                    <Megaphone aria-hidden="true" className="h-4 w-4" />
                    {unreadAnnouncements > 0 && <span aria-hidden="true" className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-blue-400" />}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-80 p-1">
                  <DropdownMenuLabel className="eyebrow px-2 py-1.5">{t("shell:layout.announcements")}</DropdownMenuLabel>
                  {announcements.slice(0, 10).map((a) => (
                    <div key={a.id} className="rounded-md px-2 py-2">
                      <p className="text-[13px] font-medium text-ink">{a.title}</p>
                      {a.body && <p className="mt-0.5 line-clamp-3 whitespace-pre-line text-[12.5px] text-ink-3">{a.body}</p>}
                      {a.created_at && <p className="mt-1 text-[11.5px] tabular-nums text-ink-4">{formatDate(a.created_at, { dateStyle: "short" })}</p>}
                    </div>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {user && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={t("shell:layout.account_menu")}
                    className="ml-1 flex h-8 items-center gap-2 rounded-lg pl-1 pr-1.5 transition-colors hover:bg-surface-3"
                  >
                    <span className="grid h-6 w-6 place-items-center rounded-full bg-surface-4 text-[11px] font-semibold text-ink ring-1 ring-line-2">
                      {userInitial}
                    </span>
                    <span className="hidden max-w-[120px] truncate text-[13px] font-medium text-ink-2 lg:block">
                      {user.full_name || user.email?.split("@")[0] || t("shell:layout.account_user")}
                    </span>
                    <ChevronDown aria-hidden="true" className="h-3 w-3 text-ink-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60 p-1">
                  <DropdownMenuLabel className="px-2 py-2 font-normal">
                    <p className="truncate text-[13px] font-medium text-ink">{user.full_name || t("shell:layout.account_user")}</p>
                    <p className="truncate text-[12px] text-ink-3">{user.email}</p>
                    <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-ink-3">
                      <Shield aria-hidden="true" className="h-3 w-3 text-ink-4" />
                      {effectiveRole}{account?.name ? ` · ${account.name}` : ""}
                    </p>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {user?.isPlatformAdmin && (
                    <DropdownMenuItem onClick={() => navigate("/platform/dashboard")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                      <Globe aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                      <span>{t("shell:switcher.to_platform")}</span>
                    </DropdownMenuItem>
                  )}
                  {hasAgencyAccess && (
                    <DropdownMenuItem onClick={() => navigate("/dashboard")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                      <CornerUpLeft aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                      <span>{t("shell:switcher.to_agency")}</span>
                    </DropdownMenuItem>
                  )}
                  {(user?.isPlatformAdmin || hasAgencyAccess) && <DropdownMenuSeparator />}
                  <DropdownMenuItem
                    onClick={() => navigate(`/account/${accountId}/settings-account?tab=my-profile`)}
                    className="flex cursor-pointer items-center gap-2 text-[13px]"
                  >
                    <Lock aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    <span>{t("shell:layout.change_password")}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => navigate(hasAgencyAccess ? "/settings" : `/account/${accountId}/settings-account?tab=email-sync`)}
                    className="flex cursor-pointer items-center gap-2 text-[13px]"
                  >
                    <Mail aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    <span>{t("settings.email-sync")}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={openSettings} className="flex cursor-pointer items-center gap-2 text-[13px]">
                    <Settings aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    <span>{t("shell:layout.settings")}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => logout()}
                    onClick={() => logout()}
                    className="flex cursor-pointer items-center gap-2 text-[13px] text-red-300 focus:text-red-300"
                  >
                    <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>{t("shell:layout.log_out")}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </header>

        {isSettingsRoute && (
          <nav data-theme={navTheme} className="md:hidden relative flex flex-shrink-0 gap-1 overflow-x-auto border-b border-line bg-canvas px-3 py-2" aria-label={t("shell:layout.settings_menu")}>
            {settingsNavWithLocks.flatMap((section) => section.items).map((item) => {
              const locked = isShownLock(item.lock);
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={activeTab === item.id ? "page" : undefined}
                  title={locked ? lockHint(item.label, item.lock) : undefined}
                  onClick={() => goToSettingsTab(item.id)}
                  className={cn(
                    "flex h-7 flex-shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-[12.5px] font-medium transition-colors",
                    activeTab === item.id
                      ? "bg-surface-4 text-ink"
                      : locked
                      ? "text-ink-4 hover:bg-surface-2 hover:text-ink-3"
                      : "text-ink-3 hover:bg-surface-2 hover:text-ink"
                  )}
                >
                  {item.label}
                  {locked && (
                    <>
                      <Lock aria-hidden="true" className="h-3 w-3 flex-shrink-0 text-ink-4" />
                      <span className="sr-only">{t("shell:layout.locked_sr")}</span>
                    </>
                  )}
                </button>
              );
            })}
          </nav>
        )}

        {/* Page Content */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <MaintenanceBanner platform={platform} />
          <PlatformMessagesHost />
          <AnnouncementBanner announcements={announcements} dismissed={dismissed} onDismiss={dismiss} />
          <SubAccountStatusBanner accountId={accountId} />
          <VerifyContactBanner />
          <main className="flex-1 overflow-y-auto bg-canvas">
            <PageErrorBoundary resetKey={location.pathname}>
              <AiAssistProvider accountId={accountId}>
                <Suspense fallback={<PageLoader />}>
                  <GatedSubOutlet roleLockFor={roleLockFor} outletContext={outletContext} />
                </Suspense>
              </AiAssistProvider>
            </PageErrorBoundary>
          </main>
          {/* Full-page overlays (e.g. the contact import wizard) render here: they cover the page, never the sidebar */}
          <div id="content-overlay-slot" className="pointer-events-none absolute inset-0 z-40 [&>*]:pointer-events-auto" />
        </div>
      </div>

      {/* Running / just-finished bulk actions (imports, deletes, tags, messages...), on every page of the sub-account */}
      <BulkActionTray accountId={accountId} uid={user?.uid || null} canSeeAll={isPlatformAdmin || isAgencyOwner || isSubAccountAdmin} />

    </div>
  );
}
