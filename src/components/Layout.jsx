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
  LayoutDashboard, Building2, GitBranch, Settings, ChevronDown, PuzzleIcon,
  Globe, BookOpen, Handshake, Link2, ExternalLink,
  Camera, Menu, ChevronLeft,
  LogOut, Shield, Check, Lock, Rocket
} from "lucide-react";
import { cn } from "@/lib/utils";
import { BRAND } from "@/lib/brand";
import { BrandMark } from "@/components/brand/BrandMark";
import { useAuth } from "@/lib/AuthContext";
import { listAgencyDocs } from "@/lib/tenancyApi";
import SubAccountSwitcher from "./SubAccountSwitcher";
import QuickNotesWidget from "./QuickNotesWidget";
import Dialer from "./Dialer";
import NavSearchBar from "./search/NavSearchBar";
import NotificationBell from "./notifications/NotificationBell";
import RunningBulkIndicator from "./bulk/RunningBulkIndicator";
import HelpMenu from "@/components/help/HelpMenu";
import ThemeToggle from "@/components/theme/ThemeToggle";
import LanguageMenu from "@/components/i18n/LanguageMenu";
import { useNavTheme } from "@/lib/theme";
import useAgencyBranding, { useApplyBranding } from "@/components/settings/agency/useAgencyBranding";
import PlatformStatusBanner from "@/components/settings/agency/PlatformStatusBanner";
import PlatformMessagesHost from "@/components/platformMessages/PlatformMessagesHost";
import MenuHighlightDot from "@/components/platformMessages/MenuHighlightDot";
import VerifyContactBanner from "@/components/auth/VerifyContactBanner";
import { agencyMenuLinks, customLinkPath, isSafeUrl } from "@/components/settings/agency/customLinks";
import { labEnabled } from "@/components/settings/agency/labs";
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
import { useTranslation } from "@/i18n/react";

const menuNavItems = [
  { labelKey: "nav:main.launchpad", icon: Rocket, path: "/launchpad" },
  { labelKey: "layout.agency_nav.dashboard", icon: LayoutDashboard, path: "/dashboard" },
  { labelKey: "layout.agency_nav.sub_accounts", icon: Building2, path: "/sub-accounts" },
];

const expansionNavItems = [
  { labelKey: "layout.agency_nav.snapshots", icon: Camera, path: "/snapshots" },
  { labelKey: "layout.agency_nav.reselling", icon: GitBranch, path: "/reselling" },
  { labelKey: "layout.agency_nav.add_ons", icon: PuzzleIcon, path: "/add-ons" },
  { labelKey: "layout.agency_nav.affiliate", icon: Handshake, path: "/affiliate" },
  { labelKey: "layout.agency_nav.templates", icon: BookOpen, path: "/templates" },
];

/**
 * Renders the page, or an upgrade wall when the plan does not include it / the subscription is inactive.
 * Role gating: only platform admins and agency owners reach this shell (AgencyGuard sends everyone else to their
 * sub-account), so the only role-hidden items here are the platform-admin tools in the header.
 */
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

/** Name shown in the account menu: Users docs carry full_name / first_name + last_name, rarely display_name. */
function userDisplayName(user) {
  if (!user) return "";
  const parts = `${user.first_name || ""} ${user.last_name || ""}`.trim();
  return (user.full_name || "").trim() || parts || (user.display_name || "").trim() || (user.displayName || "").trim() || "";
}

export default function Layout() {
  useNoIndex(); // signed-in or private screen: keep it out of search results
  const { t } = useTranslation("shell");
  const location = useLocation();
  const ent = useEntitlements();
  // Pages the plan does not include stay in the menu, muted with a lock, so people know they exist; opening one
  // shows the upgrade wall (GatedOutlet). Nothing is marked locked until plan access has loaded.
  const navLocked = (item) => {
    const rule = AGENCY_ROUTE_FEATURE[item.path];
    return Boolean(rule && ent.ready && !ent.hasFeature(rule.feature));
  };
  const { user, logout, activeAgencyId, setActiveAgencyId } = useAuth();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(() => {
    return localStorage.getItem("nexus_agency_sidebar_collapsed") === "true";
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [platformAgencies, setPlatformAgencies] = useState([]);

  // White label (Agency.company_settings.white_label), custom menu links and Labs flags come from the agency doc.
  const { agency, branding } = useAgencyBranding(user?.agency_id || null);
  useApplyBranding(branding);
  const appName = branding.app_name || branding.portal_title || BRAND.name;
  const navTheme = useNavTheme(); // the look of the sidebars and top bar
  const theme = navTheme; // the logo sits on them
  const logoUrl = (theme === "light" ? branding.logo_light_url || branding.logo_dark_url : branding.logo_dark_url || branding.logo_light_url) || "";
  const customLinks = labEnabled(agency, "agency_custom_links") ? agencyMenuLinks(agency).filter((l) => isSafeUrl(l.url)) : [];

  useEffect(() => {
    if (user?.isPlatformAdmin) {
      listAgencyDocs().then((list) => {
        setPlatformAgencies(list);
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
    const locked = navLocked(item);
    const label = t(item.labelKey);
    const linkContent = (
      <Link
        key={item.path}
        to={item.path}
        aria-current={active ? "page" : undefined}
        aria-label={locked ? t("layout.locked_label", { label }) : iconOnly ? label : undefined}
        title={locked && !iconOnly ? t("layout.locked_hint", { label }) : undefined}
        onClick={() => isMobile && setMobileMenuOpen(false)}
        className={cn(
          "relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13.5px] font-medium transition-colors group",
          active ? "bg-surface-3 text-ink" : locked ? "text-ink-4 hover:bg-surface-2 hover:text-ink-3" : "text-ink-3 hover:bg-surface-2 hover:text-ink",
          iconOnly && "justify-center px-0"
        )}
      >
        {active && (
          <span aria-hidden="true" className="absolute -left-3 top-2 bottom-2 w-[2px] rounded-r-full bg-primary" />
        )}
        <item.icon
          aria-hidden="true"
          className={cn("h-4 w-4 flex-shrink-0 transition-colors", active ? "text-ink-2" : "text-ink-4 group-hover:text-ink-3", locked && !active && "opacity-70")}
        />
        {iconOnly && locked && (
          <Lock aria-hidden="true" className="absolute bottom-1 right-1 h-2.5 w-2.5 text-ink-4" />
        )}
        {!locked && <MenuHighlightDot path={item.path} iconOnly={iconOnly} />}
        {!iconOnly && (
          <>
            <span className="flex-1 truncate">{label}</span>
            {locked ? (
              <Lock aria-hidden="true" className="h-3 w-3 flex-shrink-0 text-ink-4" />
            ) : item.badge && (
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
              {locked ? t("layout.locked_label", { label }) : label}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      );
    }

    return linkContent;
  };

  const settingsItem = { labelKey: "layout.agency_settings", icon: Settings, path: "/settings" };

  const renderCustomLink = (link, isMobile = false) => {
    const iconOnly = !isMobile && collapsed;
    const cls = cn(
      "relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13.5px] font-medium transition-colors group text-ink-3 hover:bg-surface-2 hover:text-ink",
      iconOnly && "justify-center px-0"
    );
    const inner = (
      <>
        <Link2 aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-ink-4 group-hover:text-ink-3" />
        {!iconOnly && <span className="flex-1 truncate">{link.label}</span>}
        {!iconOnly && link.open_mode !== "iframe" && <ExternalLink aria-hidden="true" className="h-3 w-3 flex-shrink-0 text-ink-4" />}
      </>
    );
    if (link.open_mode === "iframe") {
      return (
        <Link key={link.id} to={customLinkPath(link)} aria-label={iconOnly ? link.label : undefined} onClick={() => isMobile && setMobileMenuOpen(false)} className={cn(cls, isActive(customLinkPath(link)) && "bg-surface-3 text-ink")}>
          {inner}
        </Link>
      );
    }
    return (
      <a key={link.id} href={link.url} target="_blank" rel="noopener noreferrer" aria-label={iconOnly ? t("layout.new_tab_label", { label: link.label }) : undefined} className={cls}>
        {inner}
        {!iconOnly && <span className="sr-only">{t("layout.new_tab")}</span>}
      </a>
    );
  };

  const renderNavGroups = (isMobile) => (
    <>
      <div className="space-y-0.5">
        {(isMobile || !collapsed) && <p className="eyebrow px-2.5 pb-1.5">{t("layout.groups.agency")}</p>}
        {menuNavItems.map((item) => renderNavItem(item, isMobile))}
      </div>
      <div className="space-y-0.5">
        {(isMobile || !collapsed) && <p className="eyebrow px-2.5 pb-1.5">{t("layout.groups.grow")}</p>}
        {!isMobile && collapsed && <div aria-hidden="true" className="mx-2 mb-2 border-t border-line" />}
        {expansionNavItems.map((item) => renderNavItem(item, isMobile))}
      </div>
      {customLinks.length > 0 && (
        <div className="space-y-0.5">
          {(isMobile || !collapsed) && <p className="eyebrow px-2.5 pb-1.5">{t("layout.groups.links")}</p>}
          {!isMobile && collapsed && <div aria-hidden="true" className="mx-2 mb-2 border-t border-line" />}
          {customLinks.map((l) => renderCustomLink(l, isMobile))}
        </div>
      )}
    </>
  );

  const brand = (
    <Link to="/dashboard" className="flex min-w-0 items-center gap-2.5 rounded-md">
      {logoUrl ? (
        <img src={logoUrl} alt="" className="h-6 max-w-[120px] flex-shrink-0 object-contain" />
      ) : appName === BRAND.name ? (
        <BrandMark size={24} />
      ) : (
        <span className="grid h-6 w-6 flex-shrink-0 place-items-center rounded-md bg-primary text-[12px] font-semibold text-white">{appName.charAt(0).toUpperCase()}</span>
      )}
      <span className="truncate text-[14px] font-semibold tracking-[-0.01em] text-ink">{appName}</span>
    </Link>
  );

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
            aria-label={collapsed ? t("layout.expand_sidebar") : t("layout.collapse_sidebar")}
            type="button"
            onClick={toggleCollapse}
            className="grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
            title={collapsed ? t("layout.expand_sidebar") : t("layout.collapse_sidebar")}
          >
            {collapsed ? <Menu aria-hidden="true" className="h-4 w-4" /> : <ChevronLeft aria-hidden="true" className="h-4 w-4" />}
          </button>
        </div>

        {/* Account Switcher */}
        <div className="flex-shrink-0 px-3 pb-3">
          <SubAccountSwitcher collapsed={collapsed} />
        </div>

        {/* Navigation Items */}
        <nav aria-label={t("layout.groups.agency")} className="flex-1 space-y-5 overflow-y-auto px-3 py-2 custom-scrollbar">
          {renderNavGroups(false)}
        </nav>

        {/* Footer: settings */}
        <div className="flex-shrink-0 space-y-0.5 border-t border-line p-3">
          {renderNavItem(settingsItem, false)}
        </div>
      </aside>
      )}

      {/* Mobile Navigation Sheet */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent data-theme={navTheme} side="left" aria-describedby={undefined} className="flex w-72 flex-col border-r border-line bg-surface-1 p-0 font-sans text-ink">
          <SheetTitle className="sr-only">{t("layout.nav_menu")}</SheetTitle>
          <div className="flex h-14 flex-shrink-0 items-center px-4">{brand}</div>
          <div className="flex-shrink-0 px-3 pb-3">
            <SubAccountSwitcher collapsed={false} />
          </div>
          <nav aria-label={t("layout.groups.agency")} className="flex-1 space-y-5 overflow-y-auto px-3 py-2">
            {renderNavGroups(true)}
          </nav>
          <div className="flex-shrink-0 space-y-0.5 border-t border-line p-3">
            {renderNavItem(settingsItem, true)}
            <div className="flex gap-1.5 sm:hidden"><ThemeToggle /><LanguageMenu /></div>
          </div>
        </SheetContent>
      </Sheet>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Top Header */}
        <header data-theme={navTheme} className="sticky top-0 z-30 flex h-14 flex-shrink-0 items-center justify-between gap-3 border-b border-line bg-canvas px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink md:hidden"
              aria-label={t("layout.open_nav_menu")}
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
                      title={t("layout.scope.switch")}
                    >
                      <Shield aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
                      <span className="max-w-[150px] truncate">
                        {activeAgencyId ? (platformAgencies.find((a) => a.id === activeAgencyId)?.name || t("layout.scope.selected")) : t("layout.scope.all")}
                      </span>
                      <ChevronDown aria-hidden="true" className="h-3 w-3 flex-shrink-0 text-ink-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64 p-1">
                    <DropdownMenuLabel className="eyebrow px-2 py-1.5">{t("layout.scope.title")}</DropdownMenuLabel>
                    <DropdownMenuItem
                      onClick={() => setActiveAgencyId(null)}
                      className="flex cursor-pointer items-center justify-between text-[13px]"
                    >
                      <span className="flex items-center gap-2">
                        <Globe aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" /> {t("layout.scope.all")}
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
                  <span className="hidden sm:inline">{t("switcher.platform_view")}</span>
                </button>
                <span aria-hidden="true" className="mx-1 hidden h-5 w-px bg-line sm:block" />
              </>
            )}

            {labEnabled(agency, "agency_header_dialer") && <Dialer />}
            {labEnabled(agency, "agency_quick_notes") && <QuickNotesWidget />}
            <RunningBulkIndicator />
            <NotificationBell />
            <HelpMenu supportPath="/support" suggestionsPath="/ideas" />
            {/* On phones these are in the menu: the top bar has no room for them. */}
            <span className="hidden sm:contents"><ThemeToggle /><LanguageMenu /></span>

            {user && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={t("layout.account_menu")}
                    className="ml-1 flex h-8 items-center gap-2 rounded-lg pl-1 pr-1.5 transition-colors hover:bg-surface-3"
                  >
                    <span className="grid h-6 w-6 place-items-center rounded-full bg-surface-4 text-[11px] font-semibold text-ink ring-1 ring-line-2">
                      {(userDisplayName(user) || user.email || "A")[0].toUpperCase()}
                    </span>
                    <span className="hidden max-w-[120px] truncate text-[13px] font-medium text-ink-2 lg:block">
                      {userDisplayName(user) || user.email?.split("@")[0]}
                    </span>
                    <ChevronDown aria-hidden="true" className="h-3 w-3 text-ink-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60 p-1">
                  <DropdownMenuLabel className="px-2 py-2 font-normal">
                    <p className="truncate text-[13px] font-medium text-ink">{userDisplayName(user) || user.email?.split("@")[0] || t("layout.agency_admin")}</p>
                    <p className="truncate text-[12px] text-ink-3">{user.email}</p>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {user?.isPlatformAdmin && (
                    <DropdownMenuItem onClick={() => navigate("/platform/dashboard")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                      <Globe aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                      <span>{t("layout.platform_console")}</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => navigate("/settings")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                    <Settings aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    <span>{t("layout.agency_settings")}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={logout} className="flex cursor-pointer items-center gap-2 text-[13px] text-red-300 focus:text-red-300">
                    <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>{t("layout.log_out")}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </header>

        {/* Main Content Viewport */}
        <PlatformStatusBanner isPlatformAdmin={Boolean(user?.isPlatformAdmin)} />
        <PlatformMessagesHost />
        <BillingBanner />
        <VerifyContactBanner />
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