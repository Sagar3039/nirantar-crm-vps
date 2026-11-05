import { Outlet, Link, useLocation, useParams, useNavigate, Navigate } from "react-router-dom";
import { useEntitlements } from "@/lib/EntitlementsContext";
import UpgradeWall from "@/components/billing/UpgradeWall";
import { SUB_PATH_MODULE, SUB_SETTINGS_MODULE } from "@/lib/planAccess";
import { useState, useEffect, useMemo } from "react";
import NoSubAccountAssigned from "./NoSubAccountAssigned";
import {
  LayoutDashboard, MessageSquare, Calendar, Users, GitBranch,
  Megaphone, Zap, Settings, BarChart3, ChevronLeft, Menu,
  Bell, Rocket, Bot, Globe, ShoppingCart, Star,
  HardDrive, Store, CreditCard, ChevronDown,
  Phone, Mail, MessageCircle, Hash, Lock, Tag, FlaskConical,
  ClipboardList, Palette, Activity, Link2, History, Boxes, Target, Headphones,
  LogOut, CornerUpLeft, Shield, X, Mic
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth, hasSubAccountAccess } from "@/lib/AuthContext";
import { isModuleEnabled, getScopedUser } from "@/lib/permissions";
import { canAccessRecordings } from "@/lib/recordingService";
import SubAccountSwitcher from "./SubAccountSwitcher";
import Dialer from "./Dialer";
import QuickNotesWidget from "./QuickNotesWidget";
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

/** Renders the sub-account page, or a wall when its module is not in the plan / the subscription is inactive. */
function GatedSubOutlet() {
  const { pathname } = useLocation();
  const ent = useEntitlements();
  const segment = pathname.split("/")[3] || "";
  const planModule = SUB_PATH_MODULE[segment];
  const saasClient = ent.source === "saas";
  if (!ent.permissive && ent.state === "restricted" && segment !== "settings-account") return <UpgradeWall restricted saasClient={saasClient} />;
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
    ]
  },
  {
    label: "OTHER SETTINGS",
    items: [
      { id: "objects", label: "Objects", icon: Boxes },
      { id: "custom-fields", label: "Custom Fields", icon: Hash },
      { id: "custom-values", label: "Custom Values", icon: Hash },
      { id: "import-data", label: "Import Data", icon: Users },
      { id: "manage-scoring", label: "Manage Scoring", icon: Target },
      { id: "domains", label: "Domains & URL Redirects", icon: Globe },
      { id: "external-tracking", label: "External Tracking", icon: Activity },
      { id: "integrations", label: "Integrations", icon: Link2 },
      { id: "private-integrations", label: "Private Integrations", icon: Lock },
      { id: "conversation-providers", label: "Conversation Providers", icon: Headphones },
      { id: "tags", label: "Tags", icon: Tag },
      { id: "labs", label: "Labs", icon: FlaskConical, badge: "New" },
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
  const isOwner =
    docReady &&
    account &&
    (account.owner_uid === user?.uid ||
      (account.owner_email && user?.email && account.owner_email.toLowerCase() === user.email.toLowerCase()) ||
      (account.email && user?.email && account.email.toLowerCase() === user.email.toLowerCase()));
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

  if (checkingAccess) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-slate-50">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-blue-500 rounded-full animate-spin"></div>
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
  const isSubAccountAdmin = user?.isSubAccountAdmin === true || user?.role === "sub_account_admin" || user?.role === "sub_account_owner" || user?.isSubAccountOwner === true;
  const isStaff = user?.isStaff === true || user?.role === "staff";
  const isViewer = user?.isViewer === true || user?.role === "viewer";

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

  const scopedUser = useMemo(() => getScopedUser(user, accountId), [user, accountId]);

  const filteredMainNavItems = mainNavItems.filter((item) => {
    if (item.divider) return true;
    const planModule = SUB_PATH_MODULE[item.path];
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
          ["private-integrations", "integrations", "labs", "objects", "manage-scoring"].includes(item.id) &&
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

  const renderMainNavItem = (item, isMobile = false) => {
    if (item.divider) {
      return <div key="divider" className="my-3 mx-2 border-t border-slate-4
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      
      00" />;
    }
    const fullPath = `/account/${accountId}/${item.path}`;
    const active = location.pathname === fullPath || location.pathname.startsWith(fullPath + '/');

    const linkEl = (
      <Link
        key={item.path}
        to={fullPath}
        onClick={() => isMobile && setMobileMenuOpen(false)}
        className={cn(
          "relative flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-semibold transition-all group",
          active
            ? "bg-blue-50/80 text-[#2563EB] font-bold"
            : "text-slate-500 hover:text-slate-900 hover:bg-slate-100/80",
          !isMobile && collapsed && "justify-center px-2"
        )}
      >
        {active && !collapsed && (
          <span className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-md bg-[#2563EB]" />
        )}
        <item.icon
          className={cn(
            "w-4 h-4 flex-shrink-0 transition-colors",
            active ? "text-[#2563EB]" : "text-slate-400 group-hover:text-slate-700"
          )}
        />
        {(isMobile || !collapsed) && <span className="truncate">{item.label}</span>}
      </Link>
    );

    if (!isMobile && collapsed) {
      return (
        <TooltipProvider key={item.path} delayDuration={100}>
          <Tooltip>
            <TooltipTrigger asChild>{linkEl}</TooltipTrigger>
            <TooltipContent
              side="right"
              className="bg-slate-900 text-white border-slate-800 text-xs font-medium rounded-xl shadow-lg"
            >
              {item.label}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      );
    }

    return linkEl;
  };

  const renderSettingsNavItem = (item, isMobile = false) => {
    const active = activeTab === item.id;
    const btnEl = (
      <button
        key={item.id}
        type="button"
        onClick={() => goToSettingsTab(item.id, isMobile)}
        className={cn(
          "relative w-full text-left px-3 py-2 rounded-xl text-xs transition-all flex items-center gap-2.5 group cursor-pointer font-semibold",
          active
            ? "bg-blue-50/80 text-[#2563EB] font-bold"
            : "text-slate-500 hover:text-slate-900 hover:bg-slate-100/80",
          !isMobile && collapsed && "justify-center px-2"
        )}
      >
        {active && !collapsed && (
          <span className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-md bg-[#2563EB]" />
        )}
        <item.icon
          className={cn(
            "w-3.5 h-3.5 flex-shrink-0 transition-colors",
            active ? "text-[#2563EB]" : "text-slate-400 group-hover:text-slate-700"
          )}
        />
        {(isMobile || !collapsed) && (
          <>
            <span className="truncate flex-1">{item.label}</span>
            {item.badge && (
              <span className="text-[9px] font-bold text-blue-800 bg-blue-100 px-1.5 py-0.5 rounded-full leading-none">
                {item.badge}
              </span>
            )}
          </>
        )}
      </button>
    );

    if (!isMobile && collapsed) {
      return (
        <TooltipProvider key={item.id} delayDuration={100}>
          <Tooltip>
            <TooltipTrigger asChild>{btnEl}</TooltipTrigger>
            <TooltipContent
              side="right"
              className="bg-slate-900 text-white border-slate-800 text-xs font-medium rounded-xl shadow-lg"
            >
              {item.label}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      );
    }

    return btnEl;
  };

  return (
    <div className="flex h-screen bg-[#F4F5F7] overflow-hidden font-sans">
      {/* Desktop Sidebar */}
      <aside
        className={cn(
          "hidden md:flex flex-col bg-white text-slate-800 border-r border-slate-200/80 flex-shrink-0 transition-all duration-300 z-30 shadow-xs",
          collapsed ? "w-18" : "w-64"
        )}
      >
        {/* Logo Header */}
        <div
          className={cn(
            "flex items-center h-16 px-4 border-b border-slate-100 flex-shrink-0",
            collapsed ? "justify-center" : "justify-between"
          )}
        >
          {!collapsed && (
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-blue-600 rounded-xl flex items-center justify-center flex-shrink-0 shadow-xs text-white">
                <GitBranch className="w-4 h-4 text-white" />
              </div>
              <div className="flex flex-col">
                <span className="text-sm font-black tracking-tight text-slate-900 leading-none">
                  NIRANTAR
                </span>
                <span className="text-[10px] text-blue-600 font-bold leading-none mt-1 truncate max-w-[130px] uppercase tracking-wider">
                  {account?.name || "Location Tier"}
                </span>
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={toggleCollapse}
            className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <Menu className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>

        {/* Account Switcher */}
        <div className="p-3 border-b border-slate-100 flex-shrink-0 bg-slate-50/40">
          <SubAccountSwitcher collapsed={collapsed} />
        </div>

        {/* Navigation Section */}
        {!isSettingsRoute ? (
          <nav className="flex-1 py-3 space-y-1 px-3 overflow-y-auto custom-scrollbar">
            {!collapsed && (
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-3 mb-1.5">
                Workspace
              </p>
            )}
            {filteredMainNavItems.map((item) => renderMainNavItem(item, false))}
          </nav>
        ) : (
          <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-3 custom-scrollbar">
            {!collapsed ? (
              <div className="space-y-1 mb-2 pb-2 border-b border-slate-100">
                <button
                  type="button"
                  onClick={() => navigate(`/account/${accountId}/dashboard`)}
                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs font-bold text-slate-700 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer w-full"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>Go Back</span>
                </button>
                <h2 className="px-2.5 pt-1 text-sm font-bold text-slate-900 tracking-tight">Settings</h2>
              </div>
            ) : (
              <div className="mb-2 pb-2 border-b border-slate-100 flex justify-center">
                <button
                  type="button"
                  onClick={() => navigate(`/account/${accountId}/dashboard`)}
                  className="p-2 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                  title="Go Back"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
              </div>
            )}

            {filteredSettingsNavSections.map((section) => (
              <div key={section.label}>
                {!collapsed && (
                  <p className="px-3 pb-1.5 text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                    {section.label}
                  </p>
                )}
                <div className="space-y-0.5">
                  {section.items.map((item) => renderSettingsNavItem(item, false))}
                </div>
              </div>
            ))}
          </nav>
        )}

        {/* Bottom Actions */}
        <div className="p-3 flex-shrink-0 border-t border-slate-100 bg-slate-50/30">
          {!isSettingsRoute ? (
            collapsed ? (
              <TooltipProvider delayDuration={100}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => navigate(`/account/${accountId}/settings-account?tab=business-profile`)}
                      className="w-full flex items-center justify-center p-2.5 rounded-xl text-xs font-medium text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-all cursor-pointer"
                    >
                      <Settings className="w-4 h-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent
                    side="right"
                    className="bg-slate-900 text-white border-slate-800 text-xs font-medium rounded-xl shadow-lg"
                  >
                    Settings
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            ) : (
              <button
                type="button"
                onClick={() => navigate(`/account/${accountId}/settings-account?tab=business-profile`)}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-all group cursor-pointer"
              >
                <Settings className="w-4 h-4 flex-shrink-0 text-slate-400 group-hover:text-slate-700 transition-colors" />
                <span className="flex-1 text-left truncate">Settings</span>
                <span className="w-2 h-2 rounded-full bg-blue-600 flex-shrink-0" />
              </button>
            )
          ) : (
            collapsed ? (
              <TooltipProvider delayDuration={100}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => navigate(`/account/${accountId}/dashboard`)}
                      className="w-full flex items-center justify-center p-2.5 rounded-xl text-xs font-bold text-[#2563EB] bg-blue-50 hover:bg-blue-100 transition-all cursor-pointer"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent
                    side="right"
                    className="bg-slate-900 text-white border-slate-800 text-xs font-medium rounded-xl shadow-lg"
                  >
                    Back to Dashboard
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            ) : (
              <button
                type="button"
                onClick={() => navigate(`/account/${accountId}/dashboard`)}
                className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-bold text-[#2563EB] bg-blue-50/80 hover:bg-blue-100/90 transition-all cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4 flex-shrink-0" />
                <span className="truncate">Back to Dashboard</span>
              </button>
            )
          )}
        </div>
      </aside>

      {/* Mobile Drawer */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent side="left" className="p-0 w-72 bg-white text-slate-800 border-r border-slate-200 flex flex-col">
          {/* Mobile Header */}
          <div className="flex items-center justify-between h-16 px-4 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-blue-600 rounded-xl flex items-center justify-center shadow-xs text-white">
                <GitBranch className="w-4 h-4 text-white" />
              </div>
              <div className="flex flex-col">
                <span className="text-sm font-black tracking-tight text-slate-900 leading-none">NIRANTAR</span>
                <span className="text-[10px] text-blue-600 font-bold leading-none mt-1 truncate max-w-[130px] uppercase tracking-wider">
                  {account?.name || "Location Tier"}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-3 border-b border-slate-100 bg-slate-50/50">
            <SubAccountSwitcher collapsed={false} />
          </div>

          {/* Mobile Nav */}
          <div className="flex-1 overflow-y-auto py-3 px-3">
            {!isSettingsRoute ? (
              <div className="space-y-1">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-3 mb-1.5">
                  Workspace
                </p>
                {filteredMainNavItems.map((item) => renderMainNavItem(item, true))}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1 mb-2 pb-2 border-b border-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      navigate(`/account/${accountId}/dashboard`);
                    }}
                    className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs font-bold text-slate-700 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer w-full"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Go Back</span>
                  </button>
                  <h2 className="px-2.5 pt-1 text-sm font-bold text-slate-900 tracking-tight">Settings</h2>
                </div>

                {filteredSettingsNavSections.map((section) => (
                  <div key={section.label}>
                    <p className="px-3 pb-1.5 text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                      {section.label}
                    </p>
                    <div className="space-y-0.5">
                      {section.items.map((item) => renderSettingsNavItem(item, true))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Mobile Bottom */}
          <div className="p-3 border-t border-slate-100">
            {!isSettingsRoute ? (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  navigate(`/account/${accountId}/settings-account?tab=business-profile`);
                }}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-all cursor-pointer"
              >
                <Settings className="w-4 h-4 flex-shrink-0 text-slate-400" />
                <span className="flex-1 text-left truncate">Settings</span>
                <span className="w-2 h-2 rounded-full bg-blue-600 flex-shrink-0" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  navigate(`/account/${accountId}/dashboard`);
                }}
                className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-bold text-[#2563EB] bg-blue-50/80 hover:bg-blue-100 transition-all cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4 flex-shrink-0" />
                <span className="truncate">Back to Dashboard</span>
              </button>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* Main Container */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Top Header Bar */}
        <header className="h-16 bg-white/90 border-b border-slate-200/80 backdrop-blur-md flex items-center justify-between px-4 sm:px-6 flex-shrink-0 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            {/* Mobile Menu Trigger */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-2 rounded-xl hover:bg-slate-100 text-slate-700 transition-colors cursor-pointer"
              aria-label="Open Navigation Menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            {/* In-Place Top Nav Search Bar with Dropdown */}
            <NavSearchBar
              scope="subaccount"
              accountId={accountId}
              accountName={account?.name || ""}
              user={user}
            />
          </div>

          <div className="flex items-center gap-2.5">
            {account && (
              <span className="hidden md:inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 bg-slate-100/80 px-3 py-1.5 rounded-xl border border-slate-200/60 shadow-2xs">
                <span className="w-2 h-2 rounded-full bg-blue-600" />
                <span className="truncate max-w-[140px]">{account.name}</span>
              </span>
            )}

            <Dialer />

            <QuickNotesWidget />

            <button
              type="button"
              className="w-9 h-9 rounded-xl border border-slate-200/80 bg-white hover:bg-slate-50 flex items-center justify-center text-slate-500 hover:text-slate-800 transition-colors shadow-2xs cursor-pointer relative"
              title="Notifications"
            >
              <Bell className="w-4 h-4" />
              <span className="absolute top-2 right-2 w-2 h-2 bg-blue-600 rounded-full ring-2 ring-white" />
            </button>

            {user && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="flex items-center gap-2 pl-2 py-1 pr-2.5 rounded-2xl hover:bg-slate-100/80 transition-colors cursor-pointer group"
                  >
                    <div className="w-8 h-8 rounded-xl bg-blue-600 flex items-center justify-center text-xs font-bold text-white shadow-xs uppercase">
                      {user.full_name?.[0] || user.email?.[0] || "U"}
                    </div>
                    <div className="hidden lg:block text-left">
                      <p className="text-xs font-bold text-slate-900 leading-tight truncate max-w-[120px]">{user.full_name || "Account User"}</p>
                      <p className="text-[10px] text-slate-400 capitalize truncate max-w-[120px]">{effectiveRole}</p>
                    </div>
                    <ChevronDown className="w-3 h-3 text-slate-400 group-hover:text-slate-700 transition-colors" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 p-1.5 rounded-2xl bg-white border-slate-200 shadow-xl text-slate-700">
                  <DropdownMenuLabel className="px-2.5 py-2">
                    <div className="flex flex-col space-y-0.5">
                      <p className="text-xs font-bold text-slate-900 truncate">{user.full_name || "Account User"}</p>
                      <p className="text-[11px] text-slate-400 truncate">{user.email}</p>
                      <div className="pt-1">
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-blue-50 text-blue-800 border border-blue-200/60 px-2 py-0.5 rounded-full capitalize">
                          <Shield className="w-2.5 h-2.5 text-blue-600" />
                          {effectiveRole}
                        </span>
                      </div>
                    </div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {user?.isPlatformAdmin && (
                    <DropdownMenuItem
                      onClick={() => navigate("/platform/dashboard")}
                      className="cursor-pointer text-xs flex items-center gap-2 py-2 rounded-xl text-blue-700 hover:bg-blue-50 font-bold"
                    >
                      <Globe className="w-3.5 h-3.5" />
                      <span>Switch to Platform View</span>
                    </DropdownMenuItem>
                  )}
                  {hasAgencyAccess && (
                    <DropdownMenuItem
                      onClick={() => navigate("/dashboard")}
                      className="cursor-pointer text-xs flex items-center gap-2 py-2 rounded-xl text-slate-700 hover:bg-slate-50 font-semibold"
                    >
                      <CornerUpLeft className="w-3.5 h-3.5 text-blue-600" />
                      <span>Switch to Agency View</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onClick={() => navigate(`/account/${accountId}/settings-account?tab=my-profile`)}
                    className="cursor-pointer text-xs flex items-center gap-2 py-2 rounded-xl hover:bg-slate-50 font-medium"
                  >
                    <Lock className="w-3.5 h-3.5 text-blue-600" />
                    <span>Change Password</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => navigate(hasAgencyAccess ? "/settings" : `/account/${accountId}/settings-account?tab=email-sync`)}
                    className="cursor-pointer text-xs flex items-center gap-2 py-2 rounded-xl hover:bg-slate-50 font-medium"
                  >
                    <Mail className="w-3.5 h-3.5 text-blue-600" />
                    <span>Email Synchronization</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => navigate(`/account/${accountId}/settings-account?tab=business-profile`)}
                    className="cursor-pointer text-xs flex items-center gap-2 py-2 rounded-xl hover:bg-slate-50"
                  >
                    <Settings className="w-3.5 h-3.5 text-slate-400" />
                    <span>Settings</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => logout()}
                    onClick={() => logout()}
                    className="cursor-pointer text-xs flex items-center gap-2 py-2 rounded-xl text-red-600 hover:bg-red-50 font-semibold"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Log Out</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </header>

        {/* Page Content */}
        <main className="flex-1 overflow-y-auto bg-[#F4F5F7]">
          <GatedSubOutlet />
        </main>
      </div>

    </div>
  );
}