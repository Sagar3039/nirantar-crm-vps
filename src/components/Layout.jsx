import BillingBanner from "@/components/billing/BillingBanner";
import PageErrorBoundary from "@/components/PageErrorBoundary";
import PageLoader from "@/components/PageLoader";
import { Suspense } from "react";
import { useState, useEffect } from "react";
import { Outlet, Link, useLocation, useNavigate } from "react-router-dom";
import { useEntitlements } from "@/lib/EntitlementsContext";
import UpgradeWall from "@/components/billing/UpgradeWall";
import AccountLockScreen from "@/components/billing/AccountLockScreen";
import StartTrialScreen from "@/components/billing/StartTrialScreen";
import { AGENCY_ROUTE_FEATURE } from "@/lib/planAccess";
import {
  LayoutDashboard, Building2, GitBranch, Settings, Bell, ChevronDown, UserSearch, PuzzleIcon,
  Globe, BookOpen, Handshake,
  Camera, Smartphone, Menu, ChevronLeft,
  LogOut, Shield, Check, X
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
  // Wait for plan access before showing anything, so a locked account never flashes its pages.
  if (!ent.ready) return null;
  // GHL signup: nothing is usable until a card starts the free trial.
  if (!ent.permissive && ent.state === "setup_required") return <StartTrialScreen />;
  // Settings stays reachable when locked: that is where the agency fixes billing / reactivates.
  // Suspended accounts cannot fix it themselves, so they only get the lock screen.
  const selfFixable = !["suspended", "platform_suspended"].includes(ent.lockReason);
  if (!ent.permissive && ent.state === "restricted" && !(selfFixable && (pathname === "/add-ons" || pathname === "/settings"))) return <AccountLockScreen />;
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

  // The Settings page has its own menu, so the main sidebar steps aside there.
  const isSettingsRoute = location.pathname === "/settings" || location.pathname.startsWith("/settings/");

  const isActive = (path) =>
    location.pathname === path || (path !== "/dashboard" && location.pathname.startsWith(path));

  const renderNavItem = (item, isMobile = false) => {
    const active = isActive(item.path);
    const iconOnly = !isMobile && collapsed;
    const linkContent = (
      <Link
        key={item.path}
        to={item.path}
        aria-current={active ? "page" : undefined}
        aria-label={iconOnly ? item.label : undefined}
        onClick={() => isMobile && setMobileMenuOpen(false)}
        className={cn(
          "relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13.5px] font-medium transition-colors group",
          active ? "bg-surface-3 text-ink" : "text-ink-3 hover:bg-surface-2 hover:text-ink",
          iconOnly && "justify-center px-0"
        )}
      >
        {active && (
          <span aria-hidden="true" className="absolute -left-3 top-2 bottom-2 w-[2px] rounded-r-full bg-primary" />
        )}
        <item.icon
          aria-hidden="true"
          className={cn("h-4 w-4 flex-shrink-0 transition-colors", active ? "text-ink-2" : "text-ink-4 group-hover:text-ink-3")}
        />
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
      </Link>
    );

    if (iconOnly) {
      return (
        <TooltipProvider key={item.path} delayDuration={100}>
          <Tooltip>
            <TooltipTrigger asChild>{linkContent}</TooltipTrigger>
            <TooltipContent side="right" className="border-line-2 bg-surface-2 text-[12px] font-medium text-ink">
              {item.label}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      );
    }

    return linkContent;
  };

  const settingsItem = { label: "Agency Settings", icon: Settings, path: "/settings" };

  const renderNavGroups = (isMobile) => (
    <>
      <div className="space-y-0.5">
        {(isMobile || !collapsed) && <p className="eyebrow px-2.5 pb-1.5">Agency</p>}
        {menuNavItems.filter(showNav).map((item) => renderNavItem(item, isMobile))}
      </div>
      <div className="space-y-0.5">
        {(isMobile || !collapsed) && <p className="eyebrow px-2.5 pb-1.5">Grow</p>}
        {!isMobile && collapsed && <div aria-hidden="true" className="mx-2 mb-2 border-t border-line" />}
        {expansionNavItems.filter(showNav).map((item) => renderNavItem(item, isMobile))}
      </div>
    </>
  );

  const brand = (
    <Link to="/dashboard" className="flex min-w-0 items-center gap-2.5 rounded-md">
      <span className="grid h-6 w-6 flex-shrink-0 place-items-center rounded-md bg-primary text-[12px] font-semibold text-white">N</span>
      <span className="truncate text-[14px] font-semibold tracking-[-0.01em] text-ink">Nirantar</span>
    </Link>
  );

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

        {/* Navigation Items */}
        <nav aria-label="Agency" className="flex-1 space-y-5 overflow-y-auto px-3 py-2 custom-scrollbar">
          {renderNavGroups(false)}
        </nav>

        {/* Footer: mobile app hint + settings */}
        <div className="flex-shrink-0 space-y-0.5 border-t border-line p-3">
          {!collapsed && showMobileBanner && (
            <div className="group/promo relative flex h-8 items-center rounded-md text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink">
              <Link to="/mobile-app" className="flex h-full flex-1 items-center gap-2.5 rounded-md px-2.5 text-[13.5px] font-medium">
                <Smartphone aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-ink-4" />
                <span className="truncate">Get the Mobile App</span>
              </Link>
              <button
                type="button"
                onClick={dismissMobileBanner}
                className="mr-1 grid h-6 w-6 place-items-center rounded text-ink-4 opacity-0 transition-opacity hover:bg-surface-3 hover:text-ink-2 focus-visible:opacity-100 group-hover/promo:opacity-100"
                title="Dismiss"
                aria-label="Dismiss mobile app link"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {renderNavItem(settingsItem, false)}
        </div>
      </aside>
      )}

      {/* Mobile Navigation Sheet */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent side="left" className="flex w-72 flex-col border-r border-line bg-surface-1 p-0 font-sans text-ink">
          <div className="flex h-14 flex-shrink-0 items-center px-4">{brand}</div>
          <div className="flex-shrink-0 px-3 pb-3">
            <SubAccountSwitcher collapsed={false} />
          </div>
          <nav aria-label="Agency" className="flex-1 space-y-5 overflow-y-auto px-3 py-2">
            {renderNavGroups(true)}
          </nav>
          <div className="flex-shrink-0 space-y-0.5 border-t border-line p-3">
            {renderNavItem({ label: "Get the Mobile App", icon: Smartphone, path: "/mobile-app" }, true)}
            {renderNavItem(settingsItem, true)}
          </div>
        </SheetContent>
      </Sheet>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Top Header */}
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
              scope="agency"
              agencyId={activeAgencyId || user?.agency_id}
              agencyName={user?.agency_name || ""}
              user={user}
            />
          </div>

          <div className="flex flex-shrink-0 items-center gap-1.5">
            {user?.isPlatformAdmin && (
              <>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="hidden h-8 items-center gap-2 rounded-lg border border-line bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-2 hover:bg-surface-2 sm:flex"
                      title="Switch agency scope"
                    >
                      <Shield aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
                      <span className="max-w-[150px] truncate">
                        {activeAgencyId ? (platformAgencies.find((a) => a.id === activeAgencyId)?.name || "Selected Agency") : "All Agencies"}
                      </span>
                      <ChevronDown aria-hidden="true" className="h-3 w-3 flex-shrink-0 text-ink-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64 p-1">
                    <DropdownMenuLabel className="eyebrow px-2 py-1.5">Agency Scope</DropdownMenuLabel>
                    <DropdownMenuItem
                      onClick={() => setActiveAgencyId(null)}
                      className="flex cursor-pointer items-center justify-between text-[13px]"
                    >
                      <span className="flex items-center gap-2">
                        <Globe aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" /> All Agencies
                      </span>
                      {!activeAgencyId && <Check aria-hidden="true" className="h-3.5 w-3.5 text-blue-400" />}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <div className="max-h-48 space-y-0.5 overflow-y-auto">
                      {platformAgencies.map((ag) => {
                        const isSelected = activeAgencyId === ag.id;
                        return (
                          <DropdownMenuItem
                            key={ag.id}
                            onClick={() => setActiveAgencyId(ag.id)}
                            className="flex cursor-pointer items-center justify-between text-[13px]"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <Building2 aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
                              <span className="truncate">{ag.name}</span>
                            </span>
                            {isSelected && <Check aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-blue-400" />}
                          </DropdownMenuItem>
                        );
                      })}
                    </div>
                  </DropdownMenuContent>
                </DropdownMenu>
                <button
                  type="button"
                  onClick={() => navigate("/platform/dashboard")}
                  className="flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-2 hover:bg-surface-2"
                >
                  <Globe aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                  <span className="hidden sm:inline">Platform View</span>
                </button>
                <span aria-hidden="true" className="mx-1 hidden h-5 w-px bg-line sm:block" />
              </>
            )}

            <Dialer />
            <QuickNotesWidget />

            <button
              aria-label="Notifications"
              type="button"
              className="relative grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
              title="Notifications"
            >
              <Bell aria-hidden="true" className="h-4 w-4" />
              <span aria-hidden="true" className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-blue-400" />
            </button>

            {user && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Account menu"
                    className="ml-1 flex h-8 items-center gap-2 rounded-lg pl-1 pr-1.5 transition-colors hover:bg-surface-3"
                  >
                    <span className="grid h-6 w-6 place-items-center rounded-full bg-surface-4 text-[11px] font-semibold text-ink ring-1 ring-line-2">
                      {(user.display_name || user.email || "A")[0].toUpperCase()}
                    </span>
                    <span className="hidden max-w-[120px] truncate text-[13px] font-medium text-ink-2 lg:block">
                      {user.display_name || user.email?.split("@")[0]}
                    </span>
                    <ChevronDown aria-hidden="true" className="h-3 w-3 text-ink-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60 p-1">
                  <DropdownMenuLabel className="px-2 py-2 font-normal">
                    <p className="truncate text-[13px] font-medium text-ink">{user.display_name || "Agency Admin"}</p>
                    <p className="truncate text-[12px] text-ink-3">{user.email}</p>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {user?.isPlatformAdmin && (
                    <DropdownMenuItem onClick={() => navigate("/platform/dashboard")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                      <Globe aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                      <span>Platform Console</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => navigate("/settings")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                    <Settings aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    <span>Agency Settings</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={logout} className="flex cursor-pointer items-center gap-2 text-[13px] text-red-300 focus:text-red-300">
                    <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Log Out</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </header>

        {/* Main Content Viewport */}
        <BillingBanner />
        <div className="relative flex min-h-0 flex-1 flex-col">
          <main className="flex-1 overflow-y-auto bg-canvas">
            <PageErrorBoundary resetKey={location.pathname}>
              <Suspense fallback={<PageLoader />}>
                <GatedOutlet />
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