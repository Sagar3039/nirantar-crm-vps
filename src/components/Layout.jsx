import BillingBanner from "@/components/billing/BillingBanner";
import { useState, useEffect } from "react";
import { Outlet, Link, useLocation, useNavigate } from "react-router-dom";
import { useEntitlements } from "@/lib/EntitlementsContext";
import UpgradeWall from "@/components/billing/UpgradeWall";
import { AGENCY_ROUTE_FEATURE } from "@/lib/planAccess";
import {
  LayoutDashboard, Building2, GitBranch, Settings, Bell, ChevronDown, UserSearch, PuzzleIcon,
  Globe, BookOpen, Handshake,
  Camera, Smartphone, Menu, ChevronLeft,
  LogOut, Shield, Check, Sparkles, X
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import { collection, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import SubAccountSwitcher from "./SubAccountSwitcher";
import QuickNotesWidget from "./QuickNotesWidget";
import Dialer from "./Dialer";
import NavSearchBar from "./search/NavSearchBar";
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

const menuNavItems = [
  { label: "Agency Dashboard", icon: LayoutDashboard, path: "/dashboard" },
  { label: "Sub-Accounts", icon: Building2, path: "/sub-accounts" },
  { label: "Prospecting", icon: UserSearch, path: "/prospecting" },
];

const expansionNavItems = [
  { label: "Account Snapshots", icon: Camera, path: "/snapshots", badge: "Soon" },
  { label: "Reselling", icon: GitBranch, path: "/reselling" },
  { label: "Add-Ons", icon: PuzzleIcon, path: "/add-ons" },
  { label: "Affiliate Portal", icon: Handshake, path: "/affiliate", badge: "Soon" },
  { label: "Template Library", icon: BookOpen, path: "/templates" },
];

/** Renders the page, or an upgrade wall when the plan does not include it / the subscription is inactive. */
function GatedOutlet() {
  const { pathname } = useLocation();
  const ent = useEntitlements();
  const rule = AGENCY_ROUTE_FEATURE[pathname];
  if (!ent.permissive && ent.state === "restricted" && pathname !== "/add-ons") return <UpgradeWall restricted />;
  if (rule) {
    if (!ent.ready) return null;
    if (!ent.hasFeature(rule.feature)) return <UpgradeWall featureKey={rule.feature} title={rule.label} />;
  }
  return <Outlet />;
}

export default function Layout() {
  const location = useLocation();
  const ent = useEntitlements();
  const showNav = (item) => {
    const rule = AGENCY_ROUTE_FEATURE[item.path];
    return !rule || (ent.ready && ent.hasFeature(rule.feature));
  };
  const { user, logout, activeAgencyId, setActiveAgencyId } = useAuth();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(() => {
    return localStorage.getItem("nexus_agency_sidebar_collapsed") === "true";
  });
  const [showMobileBanner, setShowMobileBanner] = useState(() => {
    return localStorage.getItem("nexus_dismiss_mobile_companion") !== "true";
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [platformAgencies, setPlatformAgencies] = useState([]);

  const dismissMobileBanner = (e) => {
    e.stopPropagation();
    setShowMobileBanner(false);
    localStorage.setItem("nexus_dismiss_mobile_companion", "true");
  };

  useEffect(() => {
    if (user?.isPlatformAdmin) {
      getDocs(collection(db, "Agency")).then((snap) => {
        setPlatformAgencies(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      }).catch((err) => {
        console.warn("Could not load agencies in layout:", err);
      });
    }
  }, [user?.isPlatformAdmin]);

  const toggleCollapse = () => {
    setCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem("nexus_agency_sidebar_collapsed", String(next));
      return next;
    });
  };

  const isActive = (path) =>
    location.pathname === path || (path !== "/dashboard" && location.pathname.startsWith(path));

  const renderNavItem = (item, isMobile = false) => {
    const active = isActive(item.path);
    const linkContent = (
      <Link
        key={item.path}
        to={item.path}
        onClick={() => isMobile && setMobileMenuOpen(false)}
        className={cn(
          "relative flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all group",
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
        {(isMobile || !collapsed) && (
          <>
            <span className="flex-1 truncate">{item.label}</span>
            {item.badge && (
              <span className="text-[10px] bg-blue-50 text-blue-700 border border-blue-200/80 px-2 py-0.5 rounded-full font-bold leading-none">
                {item.badge}
              </span>
            )}
          </>
        )}
      </Link>
    );

    if (!isMobile && collapsed) {
      return (
        <TooltipProvider key={item.path} delayDuration={100}>
          <Tooltip>
            <TooltipTrigger asChild>{linkContent}</TooltipTrigger>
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

    return linkContent;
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
        {/* Logo Bar */}
        <div
          className={cn(
            "flex items-center h-16 px-4 border-b border-slate-100 flex-shrink-0",
            collapsed ? "justify-center" : "justify-between"
          )}
        >
          {!collapsed && (
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-blue-600 rounded-xl flex items-center justify-center flex-shrink-0 shadow-xs text-white">
                <Sparkles className="w-4 h-4 text-white" />
              </div>
              <div className="flex flex-col">
                <span className="text-sm font-black tracking-tight text-slate-900 leading-none">
                  NIRANTAR
                </span>
                <span className="text-[10px] text-blue-600 font-bold leading-none mt-1 uppercase tracking-wider">
                  Agency Tier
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

        {/* Navigation Items */}
        <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-4 custom-scrollbar">
          {/* Menu Section */}
          <div className="space-y-1">
            {!collapsed && (
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-3 mb-1.5">
                Menu
              </p>
            )}
            {menuNavItems.filter(showNav).map((item) => renderNavItem(item, false))}
          </div>

          {/* Expansion Section */}
          <div className="space-y-1">
            {!collapsed && (
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-3 mb-1.5">
                Expansion & Labs
              </p>
            )}
            {expansionNavItems.filter(showNav).map((item) => renderNavItem(item, false))}
          </div>
        </nav>

        {/* Bottom Promo Card & Settings Footer */}
        <div className="p-3 flex-shrink-0 border-t border-slate-100 space-y-2 bg-slate-50/30">
          {!collapsed && showMobileBanner && (
            <div className="p-3.5 bg-slate-900 border border-slate-800 rounded-2xl text-white shadow-xs space-y-2.5 relative overflow-hidden group">
              <button
                type="button"
                onClick={dismissMobileBanner}
                className="absolute top-2.5 right-2.5 p-1 text-slate-400 hover:text-white hover:bg-slate-800/80 rounded-lg transition-colors cursor-pointer"
                title="Dismiss"
                aria-label="Dismiss mobile companion card"
              >
                <X className="w-3.5 h-3.5" />
              </button>
              <div className="flex items-center gap-2 pr-6">
                <div className="w-6 h-6 rounded-lg bg-blue-500/20 flex items-center justify-center">
                  <Smartphone className="w-3.5 h-3.5 text-blue-400" />
                </div>
                <p className="text-xs font-bold text-white">Mobile Companion</p>
              </div>
              <p className="text-[10px] text-slate-300 leading-relaxed">
                Take your agency pipeline everywhere with live push notifications.
              </p>
              <button
                type="button"
                onClick={() => navigate("/mobile-app")}
                className="w-full py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer"
              >
                Download App
              </button>
            </div>
          )}

          {/* Settings Link */}
          {collapsed ? (
            <TooltipProvider delayDuration={100}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link
                    to="/settings"
                    className={cn(
                      "flex items-center justify-center p-2.5 rounded-xl text-xs font-medium transition-all group",
                      isActive("/settings")
                        ? "bg-[#154D36]/10 text-[#154D36] font-bold"
                        : "text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                    )}
                  >
                    <Settings className="w-4 h-4" />
                  </Link>
                </TooltipTrigger>
                <TooltipContent
                  side="right"
                  className="bg-slate-900 text-white border-slate-800 text-xs font-medium rounded-xl shadow-lg"
                >
                  Agency Settings
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ) : (
            <Link
              to="/settings"
              className={cn(
                "flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all group",
                isActive("/settings")
                  ? "bg-[#154D36]/8 text-[#154D36] font-bold"
                  : "text-slate-500 hover:text-slate-900 hover:bg-slate-100/80"
              )}
            >
              <Settings
                className={cn(
                  "w-4 h-4 flex-shrink-0 transition-colors",
                  isActive("/settings") ? "text-[#154D36]" : "text-slate-400 group-hover:text-slate-700"
                )}
              />
              <span className="flex-1 truncate">Agency Settings</span>
              <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
            </Link>
          )}
        </div>
      </aside>

      {/* Mobile Navigation Sheet */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent
          side="left"
          className="p-0 w-72 bg-white text-slate-800 border-r border-slate-200 flex flex-col font-sans"
        >
          {/* Header */}
          <div className="flex items-center justify-between h-16 px-5 border-b border-slate-100 flex-shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-[#154D36] rounded-xl flex items-center justify-center flex-shrink-0 shadow-xs text-white">
                <Sparkles className="w-4 h-4 text-white" />
              </div>
              <div className="flex flex-col">
                <span className="text-sm font-black tracking-tight text-slate-900 leading-none">
                  NIRANTAR
                </span>
                <span className="text-[10px] text-emerald-700 font-bold leading-none mt-1 uppercase tracking-wider">
                  Agency Tier
                </span>
              </div>
            </div>
          </div>

          {/* Account Switcher */}
          <div className="p-3 border-b border-slate-100 flex-shrink-0 bg-slate-50/50">
            <SubAccountSwitcher collapsed={false} />
          </div>

          {/* Nav Items */}
          <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-4">
            <div className="space-y-1">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-3 mb-1.5">
                Menu
              </p>
              {menuNavItems.filter(showNav).map((item) => renderNavItem(item, true))}
            </div>
            <div className="space-y-1">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-3 mb-1.5">
                Expansion & Labs
              </p>
              {expansionNavItems.filter(showNav).map((item) => renderNavItem(item, true))}
            </div>
          </nav>

          {/* Settings */}
          <div className="p-3 flex-shrink-0 border-t border-slate-100">
            <Link
              to="/settings"
              onClick={() => setMobileMenuOpen(false)}
              className={cn(
                "flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all group",
                isActive("/settings")
                  ? "bg-blue-50/80 text-[#2563EB] font-bold"
                  : "text-slate-500 hover:text-slate-900 hover:bg-slate-100"
              )}
            >
              <Settings className="w-4 h-4 flex-shrink-0 text-slate-400 group-hover:text-slate-700" />
              <span className="flex-1 truncate">Agency Settings</span>
              <span className="w-2 h-2 rounded-full bg-blue-600 flex-shrink-0" />
            </Link>
          </div>
        </SheetContent>
      </Sheet>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Top Header */}
        <header className="h-16 bg-white/90 border-b border-slate-200/80 backdrop-blur-md flex items-center justify-between px-4 sm:px-6 flex-shrink-0 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            {/* Mobile Hamburger Trigger */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-2 rounded-xl hover:bg-slate-100 text-slate-700 transition-colors cursor-pointer"
              aria-label="Open Navigation Menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            {/* In-Place Agency Search Bar with Dropdown */}
            <NavSearchBar
              scope="agency"
              agencyId={activeAgencyId || user?.agency_id}
              agencyName={user?.agency_name || ""}
              user={user}
            />
          </div>

          <div className="flex items-center gap-2.5">
            {/* Platform Admin Switch Buttons */}
            {user?.isPlatformAdmin && (
              <>
                <button
                  type="button"
                  onClick={() => navigate("/platform/dashboard")}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white text-xs font-bold transition-all shadow-xs cursor-pointer"
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Platform View</span>
                </button>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all cursor-pointer shadow-2xs"
                      title="Switch Active Agency Context"
                    >
                      <Shield className="w-3.5 h-3.5 text-blue-600 flex-shrink-0" />
                      <span className="truncate max-w-[110px] sm:max-w-[150px]">
                        {activeAgencyId ? (platformAgencies.find((a) => a.id === activeAgencyId)?.name || "Selected Agency") : "All Agencies"}
                      </span>
                      <ChevronDown className="w-3 h-3 opacity-60 flex-shrink-0" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64 p-1.5 rounded-2xl bg-white border-slate-200 shadow-xl">
                    <DropdownMenuLabel className="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-2 py-1">
                      Platform Admin Agency Scope
                    </DropdownMenuLabel>
                    <DropdownMenuItem
                      onClick={() => setActiveAgencyId(null)}
                      className={cn(
                        "cursor-pointer text-xs flex items-center justify-between py-2 rounded-xl",
                        !activeAgencyId && "bg-blue-50 text-blue-700 font-bold"
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <Globe className="w-3.5 h-3.5 text-blue-600" /> All Agencies (Global)
                      </span>
                      {!activeAgencyId && <Check className="w-3.5 h-3.5 text-blue-600" />}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <div className="max-h-48 overflow-y-auto space-y-0.5">
                      {platformAgencies.map((ag) => {
                        const isSelected = activeAgencyId === ag.id;
                        return (
                          <DropdownMenuItem
                            key={ag.id}
                            onClick={() => setActiveAgencyId(ag.id)}
                            className={cn(
                              "cursor-pointer text-xs flex items-center justify-between py-2 rounded-xl",
                              isSelected && "bg-blue-50 text-blue-700 font-bold"
                            )}
                          >
                            <span className="truncate flex items-center gap-2">
                              <Building2 className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                              <span className="truncate">{ag.name}</span>
                            </span>
                            {isSelected && <Check className="w-3.5 h-3.5 text-blue-600 flex-shrink-0" />}
                          </DropdownMenuItem>
                        );
                      })}
                    </div>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}

            {/* Phone Call / Dialer */}
            <Dialer />

            {/* Quick Notes */}
            <QuickNotesWidget />

            {/* Notification Bell */}
            <button
              type="button"
              className="w-9 h-9 rounded-xl border border-slate-200/80 bg-white hover:bg-slate-50 flex items-center justify-center text-slate-500 hover:text-slate-800 transition-colors shadow-2xs cursor-pointer relative"
              title="Notifications"
            >
              <Bell className="w-4 h-4" />
              <span className="absolute top-2 right-2 w-2 h-2 bg-blue-600 rounded-full ring-2 ring-white" />
            </button>

            {/* User Profile */}
            {user && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="flex items-center gap-2 pl-2 py-1 pr-2.5 rounded-2xl hover:bg-slate-100/80 transition-colors cursor-pointer"
                  >
                    <div className="w-8 h-8 rounded-xl bg-blue-600 flex items-center justify-center text-xs font-bold text-white shadow-xs">
                      {(user.display_name || user.email || "A")[0].toUpperCase()}
                    </div>
                    <div className="hidden lg:block text-left">
                      <p className="text-xs font-bold text-slate-900 leading-tight truncate max-w-[120px]">
                        {user.display_name || user.email?.split("@")[0]}
                      </p>
                      <p className="text-[10px] text-slate-400 truncate max-w-[120px]">
                        {user.email}
                      </p>
                    </div>
                    <ChevronDown className="w-3 h-3 text-slate-400" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 p-1.5 rounded-2xl bg-white border-slate-200 shadow-xl text-slate-700">
                  <DropdownMenuLabel className="px-2.5 py-2">
                    <p className="text-xs font-bold text-slate-900">{user.display_name || "Agency Admin"}</p>
                    <p className="text-[10px] text-slate-400 truncate">{user.email}</p>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {user?.isPlatformAdmin && (
                    <DropdownMenuItem
                      onClick={() => navigate("/platform/dashboard")}
                      className="cursor-pointer text-xs flex items-center gap-2 py-2 rounded-xl font-bold text-[#154D36] hover:bg-emerald-50"
                    >
                      <Globe className="w-3.5 h-3.5" />
                      <span>Platform Console</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onClick={() => navigate("/settings")}
                    className="cursor-pointer text-xs flex items-center gap-2 py-2 rounded-xl hover:bg-slate-50"
                  >
                    <Settings className="w-3.5 h-3.5 text-slate-400" />
                    <span>Agency Settings</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={logout}
                    className="cursor-pointer text-xs flex items-center gap-2 py-2 rounded-xl text-red-600 hover:bg-red-50 font-semibold"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Log out</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </header>

        {/* Main Content Viewport */}
        <BillingBanner />
        <main className="flex-1 overflow-y-auto bg-[#F4F5F7]">
          <GatedOutlet />
        </main>
      </div>

    </div>
  );
}