import { Outlet, Link, useLocation, useParams, useNavigate, Navigate } from "react-router-dom";
import PageErrorBoundary from "@/components/PageErrorBoundary";
import PageLoader from "@/components/PageLoader";
import { Suspense } from "react";
import { useEntitlements } from "@/lib/EntitlementsContext";
import UpgradeWall from "@/components/billing/UpgradeWall";
import AccountLockScreen from "@/components/billing/AccountLockScreen";
import StartTrialScreen from "@/components/billing/StartTrialScreen";
import SubAccountStatusBanner from "@/components/billing/SubAccountStatusBanner";
import { SUB_PATH_MODULE, SUB_SETTINGS_MODULE } from "@/lib/planAccess";
import { useState, useEffect, useMemo } from "react";
import NoSubAccountAssigned from "./NoSubAccountAssigned";
import {
  LayoutDashboard, MessageSquare, Calendar, Users, GitBranch,
  Megaphone, Zap, Settings, BarChart3, ChevronLeft, Menu,
  Bell, Rocket, Bot, Globe, ShoppingCart, Star,
  HardDrive, Store, CreditCard, ChevronDown,
  Phone, Mail, MessageCircle, Hash, Lock, Tag,
  ClipboardList, Palette, Activity, Link2, History, Target, Headphones,
  LogOut, CornerUpLeft, Shield, X, Mic, ExternalLink, Scale, Link as LinkIcon, FileSignature
} from "lucide-react";
import {
  useAgencyShell, subAccountMenuLinks, activeAnnouncements, useDismissedAnnouncements,
  MaintenanceBanner, AnnouncementBanner,
} from "@/components/settings/subaccount/shell";
import { cn } from "@/lib/utils";
import { useAuth, hasSubAccountAccess } from "@/lib/AuthContext";
import { isModuleEnabled, getScopedUser } from "@/lib/permissions";
import { canAccessRecordings } from "@/lib/recordingService";
import SubAccountSwitcher from "./SubAccountSwitcher";
import Dialer from "./Dialer";
import IncomingCallListener from "./IncomingCallListener";
import QuickNotesWidget from "./QuickNotesWidget";
import NotificationBell from "./notifications/NotificationBell";
import NavSearchBar from "./search/NavSearchBar";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Sheet,
  SheetContent,
} from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";


const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};
const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

/** Plan module per page path. Documents & Contracts is part of Payments (same plan module and permission). */
const PATH_PLAN_MODULE = SUB_PATH_MODULE; // Documents & Contracts is gated with Payments (planAccess.js)

/** Renders the sub-account page, or a wall when its module is not in the plan / the subscription is inactive. */
function GatedSubOutlet() {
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
  if (planModule) {
    if (!ent.ready) return null;
    if (!ent.hasModule(planModule)) return <UpgradeWall kind="module" featureKey={planModule} saasClient={saasClient} />;
  }
  return <Outlet />;
}

const mainNavItems = [
  { label: "Launchpad", icon: Rocket, path: "launchpad" },
  { label: "Dashboard", icon: LayoutDashboard, path: "dashboard" },
  { label: "Conversations", icon: MessageSquare, path: "conversations" },
  { label: "Call Recordings", icon: Mic, path: "recordings" },
  { label: "Calendars", icon: Calendar, path: "calendars" },
  { label: "Contacts", icon: Users, path: "contacts" },
  { label: "Opportunities", icon: GitBranch, path: "opportunities" },
  { label: "Payments", icon: ShoppingCart, path: "payments" },
  { label: "Documents & Contracts", icon: FileSignature, path: "documents" },
  { divider: true },
  { label: "AI Agents", icon: Bot, path: "ai-agents" },
  { label: "Marketing", icon: Megaphone, path: "marketing" },
  { label: "Automation", icon: Zap, path: "automation" },
  { label: "Sites", icon: Globe, path: "sites" },
  { label: "Memberships", icon: CreditCard, path: "memberships" },
  { label: "Media Storage", icon: HardDrive, path: "media-storage" },
  { label: "Reputation", icon: Star, path: "reputation" },
  { label: "Reporting", icon: BarChart3, path: "reporting" },
  { label: "App Marketplace", icon: Store, path: "app-marketplace" },
];

const settingsNavSections = [
  {
    label: "MY BUSINESS",
    items: [
      { id: "business-profile", label: "Business Profile", icon: GitBranch },
      { id: "my-profile", label: "Profile & Password", icon: Lock },
      { id: "billing", label: "Billing", icon: CreditCard },
      { id: "my-staff", label: "My Staff", icon: Users },
      { id: "opportunities-pipelines", label: "Opportunities & Pipelines", icon: GitBranch },
    ]
  },
  {
    label: "BUSINESS SERVICES",
    items: [
      { id: "calendars", label: "Calendars", icon: Calendar },
      { id: "email-sync", label: "Email Synchronization", icon: Mail, badge: "OAuth" },
      { id: "email-services", label: "Email Services", icon: Mail },
      { id: "phone", label: "Phone System", icon: Phone },
      { id: "whatsapp", label: "WhatsApp", icon: MessageCircle },
      { id: "chat-widget", label: "Chat Widget", icon: MessageCircle },
      { id: "compliance", label: "Compliance", icon: Scale },
    ]
  },
  {
    label: "OTHER SETTINGS",
    items: [
      { id: "custom-fields", label: "Custom Fields", icon: Hash },
      { id: "custom-values", label: "Custom Values", icon: Hash },
      { id: "import-data", label: "Import Data", icon: Users },
      { id: "manage-scoring", label: "Manage Scoring", icon: Target },
      { id: "domains", label: "Domains & URL Redirects", icon: Globe },
      { id: "external-tracking", label: "External Tracking", icon: Activity },
      { id: "integrations", label: "Integrations", icon: Link2 },
      { id: "conversation-providers", label: "Conversation Providers", icon: Headphones },
      { id: "tags", label: "Tags", icon: Tag },
      { id: "media-usage", label: "Media Storage Usage", icon: HardDrive },
      { id: "audit-logs", label: "Audit Logs", icon: ClipboardList },
      { id: "version-history", label: "Version History", icon: History },
      { id: "brand-boards", label: "Brand Boards", icon: Palette },
    ]
  }
];

export default function SubAccountLayout() {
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
    let cancelled = false;
    _getDoc("SubAccount", accountId)
      .then((res) => {
        if (cancelled) return;
        setAccount(res || null);
        setLoadedFor(accountId);
      })
      .catch((err) => {
        console.warn("Could not load subaccount doc:", err);
        if (cancelled) return;
        setAccount(null);
        setLoadedFor(accountId);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, user?.uid]);

  // Must stay above the early returns below: hooks have to run in the same order on every render. Calling this after
  // them crashed the whole page (blank screen) the moment access finished checking for an agency owner opening one of
  // their sub-accounts, because the "checking access" render and the "ready" render ran a different number of hooks.
  const scopedUser = useMemo(() => getScopedUser(user, accountId), [user, accountId]);
  // Agency-driven shell: white-label, custom menu links, announcements, platform maintenance banner.
  const { agency, branding, platform } = useAgencyShell(docReady ? account?.agency_id : null);
  const customLinks = useMemo(() => subAccountMenuLinks(agency, accountId), [agency, accountId]);
  const announcements = useMemo(() => activeAnnouncements(agency, accountId), [agency, accountId]);
  const { dismissed, dismiss } = useDismissedAnnouncements(user);
  const unreadAnnouncements = announcements.filter((a) => !dismissed.has(a.id)).length;

  if (checkingAccess) {
    return (
      <div role="status" aria-label="Checking access…" className="fixed inset-0 flex items-center justify-center bg-canvas">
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
  const isSubAccountAdmin = ["sub_account_admin", "sub_account_owner"].includes(roleHere) || (!scopedRole && (user?.isSubAccountAdmin === true || user?.isSubAccountOwner === true));
  const isStaff = roleHere === "staff" || (!scopedRole && user?.isStaff === true);
  const isViewer = roleHere === "viewer" || (!scopedRole && user?.isViewer === true);

  // When an agency owner enters a sub-account, check if he is the sub-account admin/owner
  const isSubAccountOwnerOrAdmin =
    Boolean(isOwner) ||
    (isAgencyOwner && account?.agency_id && account.agency_id === user?.agency_id) ||
    user?.subaccount_access?.[accountId]?.role === "sub_account_admin" ||
    user?.subaccount_access?.[accountId]?.role === "sub_account_owner" ||
    (!isAgencyOwner && isSubAccountAdmin);

  // If agency owner is sub-account admin, show as Account Admin; if not, show as normal Staff
  const effectiveRole = isPlatformAdmin
    ? "Platform Admin"
    : isAgencyOwner
    ? isSubAccountOwnerOrAdmin
      ? "Account Admin"
      : "Staff"
    : isSubAccountAdmin
    ? "Account Admin"
    : isViewer
    ? "Viewer"
    : "Staff";

  const effectiveIsSubAccountAdmin = isPlatformAdmin || isSubAccountOwnerOrAdmin;
  const canManageStaff = effectiveIsSubAccountAdmin;
  const canManageBilling = isPlatformAdmin || isAgencyOwner;
  const canManageAdvancedSettings = effectiveIsSubAccountAdmin;

  const modulePermKeyMap = {
    conversations: "conversations",
    calendars: "calendars",
    contacts: "contacts",
    opportunities: "opportunities",
    payments: "payments",
    documents: "payments",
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

  const filteredMainNavItems = mainNavItems.filter((item) => {
    if (item.divider) return true;
    const planModule = PATH_PLAN_MODULE[item.path];
    if (planModule && !(ent.ready && ent.hasModule(planModule))) return false; // not in the plan
    // Call Recordings: admins, or staff an admin granted "Access Call Recordings"
    if (item.path === "recordings") return canAccessRecordings(scopedUser);
    if (effectiveIsSubAccountAdmin) return true;

    // For staff, viewer, and agency owner in a sub-account, check granular module permissions
    const permKey = modulePermKeyMap[item.path];
    if (permKey && !isModuleEnabled(scopedUser, permKey)) return false;
    return true;
  });

  const filteredSettingsNavSections = settingsNavSections
    .map((section) => {
      const items = section.items.filter((item) => {
        if (SUB_SETTINGS_MODULE[item.id] && !(ent.ready && ent.hasModule(SUB_SETTINGS_MODULE[item.id]))) return false;
        if (item.id === "billing" && !canManageBilling) return false;
        if (item.id === "my-staff" && !canManageStaff) return false;
        if (
          ["integrations", "manage-scoring", "compliance", "external-tracking", "conversation-providers", "media-usage"].includes(item.id) &&
          !canManageAdvancedSettings
        ) {
          return false;
        }
        if (item.id === "audit-logs" && !effectiveIsSubAccountAdmin) {
          if (!isModuleEnabled(scopedUser, "audit_logs")) return false;
        }
        if (
          ["custom-fields", "custom-values", "domains"].includes(item.id) &&
          !effectiveIsSubAccountAdmin
        ) {
          if (!isModuleEnabled(scopedUser, "account_tools")) return false;
        }
        return true;
      });
      return { ...section, items };
    })
    .filter((section) => section.items.length > 0);

  const navRowCls = (active, iconOnly) =>
    cn(
      "relative flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13.5px] font-medium transition-colors group",
      active ? "bg-surface-3 text-ink" : "text-ink-3 hover:bg-surface-2 hover:text-ink",
      iconOnly && "justify-center px-0"
    );
  const navIconCls = (active) =>
    cn("h-4 w-4 flex-shrink-0 transition-colors", active ? "text-ink-2" : "text-ink-4 group-hover:text-ink-3");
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
        <p key={`divider-${idx}`} className="eyebrow px-2.5 pb-1.5 pt-5">Grow</p>
      );
    }
    const fullPath = `/account/${accountId}/${item.path}`;
    const active = location.pathname === fullPath || location.pathname.startsWith(fullPath + '/');

    const linkEl = (
      <Link
        key={item.path}
        to={fullPath}
        aria-current={active ? "page" : undefined}
        aria-label={iconOnly ? item.label : undefined}
        onClick={() => isMobile && setMobileMenuOpen(false)}
        className={navRowCls(active, iconOnly)}
      >
        {active && activeBar}
        <item.icon aria-hidden="true" className={navIconCls(active)} />
        {!iconOnly && <span className="truncate">{item.label}</span>}
      </Link>
    );

    return iconOnly ? withTooltip(item.path, item.label, linkEl) : linkEl;
  };

  const renderSettingsNavItem = (item, isMobile = false) => {
    const active = activeTab === item.id;
    const iconOnly = !isMobile && collapsed;
    const btnEl = (
      <button
        key={item.id}
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={() => goToSettingsTab(item.id, isMobile)}
        className={navRowCls(active, iconOnly)}
      >
        {active && activeBar}
        <item.icon aria-hidden="true" className={navIconCls(active)} />
        {!iconOnly && (
          <>
            <span className="flex-1 truncate">{item.label}</span>
            {item.badge && (
              <span className="rounded-full border border-line-2 px-1.5 text-[10.5px] font-medium leading-4 text-ink-3">
                {item.badge}
              </span>
            )}
          </>
        )}
      </button>
    );

    return iconOnly ? withTooltip(item.id, item.label, btnEl) : btnEl;
  };

  const openSettings = () => navigate(`/account/${accountId}/settings-account?tab=business-profile`);

  const settingsRow = (isMobile) => {
    const iconOnly = !isMobile && collapsed;
    const el = (
      <button
        type="button"
        aria-label={iconOnly ? "Settings" : undefined}
        onClick={() => {
          if (isMobile) setMobileMenuOpen(false);
          openSettings();
        }}
        aria-current={isSettingsRoute ? "page" : undefined}
        className={navRowCls(isSettingsRoute, iconOnly)}
      >
        {isSettingsRoute && activeBar}
        <Settings aria-hidden="true" className={navIconCls(isSettingsRoute)} />
        {!iconOnly && <span className="flex-1 truncate">Settings</span>}
      </button>
    );
    return iconOnly ? withTooltip("settings", "Settings", el) : el;
  };

  // White-label: the agency's dark-background logo and portal title (Agency.company_settings.white_label).
  const appName = (branding.portal_title || "").trim() || "Nirantar";
  const logoUrl = branding.logo_dark_url || branding.logo_light_url || "";
  const brand = (
    <div className="flex min-w-0 items-center gap-2.5">
      {logoUrl ? (
        <img src={logoUrl} alt="" className="h-6 max-w-[120px] flex-shrink-0 object-contain" />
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
        aria-label={iconOnly ? `${link.label} (opens in a new tab)` : undefined}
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
          <p className="eyebrow px-2.5 pb-1.5 pt-5">Links</p>
        )}
        {customLinks.map((l) => renderCustomLink(l, isMobile))}
      </>
    );

  const userInitial = (user?.full_name?.[0] || user?.email?.[0] || "U").toUpperCase();

  return (
    <div className="flex h-screen bg-canvas overflow-hidden font-sans">
      {/* Desktop Sidebar - hidden on the Settings page, which has its own menu (with a Back link) */}
      {!isSettingsRoute && (
      <aside
        className={cn(
          "hidden md:flex flex-col flex-shrink-0 border-r border-line bg-surface-1 text-ink transition-[width] duration-200 z-30",
          collapsed ? "w-[60px]" : "w-[248px]"
        )}
      >
        {/* Brand row */}
        <div className={cn("flex h-14 flex-shrink-0 items-center px-3", collapsed ? "justify-center" : "justify-between pl-4")}>
          {!collapsed && brand}
          <button
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            type="button"
            onClick={toggleCollapse}
            className="grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <Menu aria-hidden="true" className="h-4 w-4" /> : <ChevronLeft aria-hidden="true" className="h-4 w-4" />}
          </button>
        </div>

        {/* Account Switcher */}
        <div className="flex-shrink-0 px-3 pb-3">
          <SubAccountSwitcher collapsed={collapsed} />
        </div>

        {/* Navigation - always the main menu */}
        <nav aria-label="Sub-account" className="flex-1 space-y-0.5 overflow-y-auto px-3 py-2 custom-scrollbar">
          {!collapsed && <p className="eyebrow px-2.5 pb-1.5">Workspace</p>}
          {filteredMainNavItems.map((item, i) => renderMainNavItem(item, false, i))}
          {customLinksBlock(false)}
        </nav>

        {/* Bottom Actions */}
        <div className="flex-shrink-0 border-t border-line p-3">
          {settingsRow(false)}
        </div>
      </aside>
      )}

      {/* Settings menu: a second column beside the main sidebar, only on the Settings page */}
      {isSettingsRoute && (
        <aside className="hidden md:flex w-[248px] flex-col flex-shrink-0 border-r border-line bg-surface-1 z-20" aria-label="Settings menu">
          <div className="flex h-14 flex-shrink-0 items-center px-3">
            <button
              type="button"
              onClick={() => navigate(`/account/${accountId}/dashboard`)}
              className="flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
            >
              <ChevronLeft aria-hidden="true" className="h-4 w-4" /> Back to Dashboard
            </button>
          </div>
          <div className="px-5 pb-2">
            <h2 className="text-[14px] font-semibold text-ink">Settings</h2>
            {account?.name && <p className="truncate text-[12px] text-ink-3">{account.name}</p>}
          </div>
          <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-3 custom-scrollbar">
            {filteredSettingsNavSections.map((section) => (
              <div key={section.label} className="space-y-0.5">
                <p className="eyebrow px-2.5 pb-1.5">{section.label}</p>
                {section.items.map((item) => renderSettingsNavItem(item, true))}
              </div>
            ))}
          </nav>
        </aside>
      )}

      {/* Mobile Drawer */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent side="left" className="flex w-72 flex-col border-r border-line bg-surface-1 p-0 text-ink">
          <div className="flex h-14 flex-shrink-0 items-center justify-between px-4">
            {brand}
            <button
              aria-label="Close navigation menu"
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>

          <div className="px-3 pb-3">
            <SubAccountSwitcher collapsed={false} />
          </div>

          <nav aria-label="Sub-account" className="flex-1 space-y-0.5 overflow-y-auto px-3 py-2">
            <p className="eyebrow px-2.5 pb-1.5">Workspace</p>
            {filteredMainNavItems.map((item, i) => renderMainNavItem(item, true, i))}
            {customLinksBlock(true)}
          </nav>

          <div className="border-t border-line p-3">
            {settingsRow(true)}
          </div>
        </SheetContent>
      </Sheet>

      {/* Main Container */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Top Header Bar */}
        <header className="sticky top-0 z-30 flex h-14 flex-shrink-0 items-center justify-between gap-3 border-b border-line bg-canvas px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink md:hidden"
              aria-label="Open navigation menu"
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
            <NotificationBell />

            {announcements.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    aria-label={unreadAnnouncements ? `Announcements, ${unreadAnnouncements} new` : "Announcements"}
                    type="button"
                    className="relative grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                  >
                    <Bell aria-hidden="true" className="h-4 w-4" />
                    {unreadAnnouncements > 0 && <span aria-hidden="true" className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-blue-400" />}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-80 p-1">
                  <DropdownMenuLabel className="eyebrow px-2 py-1.5">Announcements</DropdownMenuLabel>
                  {announcements.slice(0, 10).map((a) => (
                    <div key={a.id} className="rounded-md px-2 py-2">
                      <p className="text-[13px] font-medium text-ink">{a.title}</p>
                      {a.body && <p className="mt-0.5 line-clamp-3 whitespace-pre-line text-[12.5px] text-ink-3">{a.body}</p>}
                      {a.created_at && <p className="mt-1 text-[11.5px] tabular-nums text-ink-4">{new Date(a.created_at).toLocaleDateString()}</p>}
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
                    aria-label="Account menu"
                    className="ml-1 flex h-8 items-center gap-2 rounded-lg pl-1 pr-1.5 transition-colors hover:bg-surface-3"
                  >
                    <span className="grid h-6 w-6 place-items-center rounded-full bg-surface-4 text-[11px] font-semibold text-ink ring-1 ring-line-2">
                      {userInitial}
                    </span>
                    <span className="hidden max-w-[120px] truncate text-[13px] font-medium text-ink-2 lg:block">
                      {user.full_name || user.email?.split("@")[0] || "Account User"}
                    </span>
                    <ChevronDown aria-hidden="true" className="h-3 w-3 text-ink-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60 p-1">
                  <DropdownMenuLabel className="px-2 py-2 font-normal">
                    <p className="truncate text-[13px] font-medium text-ink">{user.full_name || "Account User"}</p>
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
                      <span>Switch to Platform View</span>
                    </DropdownMenuItem>
                  )}
                  {hasAgencyAccess && (
                    <DropdownMenuItem onClick={() => navigate("/dashboard")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                      <CornerUpLeft aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                      <span>Switch to Agency View</span>
                    </DropdownMenuItem>
                  )}
                  {(user?.isPlatformAdmin || hasAgencyAccess) && <DropdownMenuSeparator />}
                  <DropdownMenuItem
                    onClick={() => navigate(`/account/${accountId}/settings-account?tab=my-profile`)}
                    className="flex cursor-pointer items-center gap-2 text-[13px]"
                  >
                    <Lock aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    <span>Change Password</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => navigate(hasAgencyAccess ? "/settings" : `/account/${accountId}/settings-account?tab=email-sync`)}
                    className="flex cursor-pointer items-center gap-2 text-[13px]"
                  >
                    <Mail aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    <span>Email Synchronization</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={openSettings} className="flex cursor-pointer items-center gap-2 text-[13px]">
                    <Settings aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    <span>Settings</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => logout()}
                    onClick={() => logout()}
                    className="flex cursor-pointer items-center gap-2 text-[13px] text-red-300 focus:text-red-300"
                  >
                    <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Log Out</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </header>

        {isSettingsRoute && (
          <nav className="md:hidden flex flex-shrink-0 gap-1 overflow-x-auto border-b border-line bg-canvas px-3 py-2" aria-label="Settings menu">
            {filteredSettingsNavSections.flatMap((section) => section.items).map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={activeTab === item.id ? "page" : undefined}
                onClick={() => goToSettingsTab(item.id)}
                className={cn(
                  "h-7 flex-shrink-0 whitespace-nowrap rounded-md px-2.5 text-[12.5px] font-medium transition-colors",
                  activeTab === item.id ? "bg-surface-4 text-ink" : "text-ink-3 hover:bg-surface-2 hover:text-ink"
                )}
              >
                {item.label}
              </button>
            ))}
          </nav>
        )}

        {/* Page Content */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <MaintenanceBanner platform={platform} />
          <AnnouncementBanner announcements={announcements} dismissed={dismissed} onDismiss={dismiss} />
          <SubAccountStatusBanner accountId={accountId} />
          <main className="flex-1 overflow-y-auto bg-canvas">
            <PageErrorBoundary resetKey={location.pathname}>
              <Suspense fallback={<PageLoader />}>
                <GatedSubOutlet />
              </Suspense>
            </PageErrorBoundary>
          </main>
          {/* Full-page overlays (e.g. the contact import wizard) render here: they cover the page, never the sidebar */}
          <div id="content-overlay-slot" className="pointer-events-none absolute inset-0 z-40 [&>*]:pointer-events-auto" />
        </div>
      </div>

    </div>
  );
}
