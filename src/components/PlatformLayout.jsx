import { useState, useEffect, Suspense } from "react";
import { listAgencyDocs, listSubAccountDocs, docsSnap } from "@/lib/tenancyApi";
import PageErrorBoundary from "@/components/PageErrorBoundary";
import PageLoader from "@/components/PageLoader";
import { Outlet, Link, useLocation, useNavigate } from "react-router-dom";
import {
  LayoutDashboard, Building2, Shield, Users, Settings,
  Globe, LogOut, ChevronDown, ArrowRight, Search, Menu, ChevronLeft, CornerUpLeft, Headset, Inbox, Lightbulb
} from "lucide-react";
import { cn } from "@/lib/utils";
import { BRAND } from "@/lib/brand";
import { BrandMark } from "@/components/brand/BrandMark";
import { useAuth } from "@/lib/AuthContext";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import QuickNotesWidget from "./QuickNotesWidget";
import HelpMenu from "@/components/help/HelpMenu";
import ThemeToggle from "@/components/theme/ThemeToggle";
import LanguageMenu from "@/components/i18n/LanguageMenu";
import { useNavTheme } from "@/lib/theme";
import PlatformStatusBanner from "@/components/settings/agency/PlatformStatusBanner";
import VerifyContactBanner from "@/components/auth/VerifyContactBanner";
import PlatformMessagesHost from "@/components/platformMessages/PlatformMessagesHost";
import { useNoIndex } from "@/hooks/usePageHead";
import { useTranslation } from "@/i18n/react";

const platformNavItems = [
  { labelKey: "layout.platform_nav.overview", icon: LayoutDashboard, path: "/platform/dashboard" },
  { labelKey: "layout.platform_nav.agencies", icon: Shield, path: "/platform/agencies" },
  { labelKey: "layout.platform_nav.sub_accounts", icon: Building2, path: "/platform/sub-accounts" },
  { labelKey: "layout.platform_nav.users", icon: Users, path: "/platform/users" },
  { labelKey: "layout.platform_nav.support_desk", icon: Inbox, path: "/platform/support-desk" },
  { labelKey: "layout.platform_nav.support", icon: Headset, path: "/platform/support" },
  { labelKey: "layout.platform_nav.suggestions", icon: Lightbulb, path: "/platform/suggestions" },
  { labelKey: "layout.platform_nav.settings", icon: Settings, path: "/platform/settings" },
];

function platformUserName(user) {
  if (!user) return "";
  const full = user.full_name || [user.first_name, user.last_name].filter(Boolean).join(" ");
  return (full || user.display_name || "").trim();
}

export default function PlatformLayout() {
  useNoIndex(); // signed-in or private screen: keep it out of search results
  const { t } = useTranslation("shell");
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout, setActiveAgencyId } = useAuth();
  const navTheme = useNavTheme(); // the look of the sidebar and top bar
  const [agencies, setAgencies] = useState([]);
  const [subAccounts, setSubAccounts] = useState([]);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    let isMounted = true;
    const fetchPlatformMeta = async () => {
      try {
        const [agSnap, subSnap] = await Promise.all([
          listAgencyDocs().then(docsSnap).catch(() => ({ docs: [] })),
          listSubAccountDocs().then(docsSnap).catch(() => ({ docs: [] })),
        ]);
        if (isMounted) {
          setAgencies((agSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
          setSubAccounts((subSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
        }
      } catch (err) {
        console.error("Error loading platform meta:", err);
      }
    };
    fetchPlatformMeta();
    return () => { isMounted = false; };
  }, []);

  const handleSwitchToAgency = (agencyId) => {
    setActiveAgencyId(agencyId);
    navigate("/dashboard");
  };

  const handleSwitchToSubAccount = (subAccountId) => {
    navigate(`/account/${subAccountId}/dashboard`);
  };

  const renderNavItem = (item, isMobile = false) => {
    const active = location.pathname === item.path || (item.path === "/platform/dashboard" && location.pathname === "/platform");
    const iconOnly = !isMobile && collapsed;
    const label = t(item.labelKey);
    const linkContent = (
      <Link
        key={item.path}
        to={item.path}
        aria-current={active ? "page" : undefined}
        aria-label={iconOnly ? label : undefined}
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
        {!iconOnly && <span className="flex-1 truncate">{label}</span>}
      </Link>
    );

    if (iconOnly) {
      return (
        <TooltipProvider key={item.path} delayDuration={100}>
          <Tooltip>
            <TooltipTrigger asChild>{linkContent}</TooltipTrigger>
            <TooltipContent side="right" className="border-line-2 bg-surface-2 text-[12px] font-medium text-ink">
              {label}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      );
    }

    return linkContent;
  };

  const openAgencyView = () => {
    if (agencies.length > 0) setActiveAgencyId(agencies[0].id);
    navigate("/dashboard");
  };

  const brand = (
    <Link to="/platform/dashboard" className="flex min-w-0 items-center gap-2.5 rounded-md">
      <BrandMark size={24} />
      <span className="truncate text-[14px] font-semibold tracking-[-0.01em] text-ink">{BRAND.name}</span>
      <span className="rounded-full border border-line-2 px-1.5 text-[10.5px] font-medium leading-4 text-ink-3">{t("layout.platform")}</span>
    </Link>
  );

  const agencyRow = (isMobile) => {
    const el = (
      <button
        type="button"
        aria-label={!isMobile && collapsed ? t("layout.open_agency_view") : undefined}
        onClick={() => {
          if (isMobile) setMobileMenuOpen(false);
          openAgencyView();
        }}
        className={cn(
          "group flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13.5px] font-medium text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink",
          !isMobile && collapsed && "justify-center px-0"
        )}
      >
        <CornerUpLeft aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-ink-4 group-hover:text-ink-3" />
        {(isMobile || !collapsed) && <span className="flex-1 truncate">{t("layout.open_agency_view")}</span>}
      </button>
    );
    if (!isMobile && collapsed) {
      return (
        <TooltipProvider delayDuration={100}>
          <Tooltip>
            <TooltipTrigger asChild>{el}</TooltipTrigger>
            <TooltipContent side="right" className="border-line-2 bg-surface-2 text-[12px] font-medium text-ink">{t("layout.open_agency_view")}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      );
    }
    return el;
  };

  return (
    <div className="flex h-screen bg-canvas overflow-hidden font-sans">
      <aside data-theme={navTheme}
        className={cn(
          "hidden md:flex flex-col flex-shrink-0 border-r border-line bg-surface-1 text-ink transition-[width] duration-200 z-30",
          collapsed ? "w-[60px]" : "w-[248px]"
        )}
      >
        <div className={cn("flex h-14 flex-shrink-0 items-center px-3", collapsed ? "justify-center" : "justify-between pl-4")}>
          {!collapsed && brand}
          <button
            type="button"
            aria-label={collapsed ? t("layout.expand_sidebar") : t("layout.collapse_sidebar")}
            onClick={() => setCollapsed(!collapsed)}
            className="grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
            title={collapsed ? t("layout.expand_sidebar") : t("layout.collapse_sidebar")}
          >
            {collapsed ? <Menu aria-hidden="true" className="h-4 w-4" /> : <ChevronLeft aria-hidden="true" className="h-4 w-4" />}
          </button>
        </div>

        {!collapsed && (
          <div className="flex-shrink-0 px-3 pb-3">
            <div className="flex h-11 items-center gap-2.5 rounded-lg border border-line bg-surface-2 px-2.5">
              <span className="grid h-6 w-6 flex-shrink-0 place-items-center rounded-md bg-surface-4 ring-1 ring-line-2">
                <Globe aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium leading-4 text-ink">{t("layout.platform_console")}</span>
                <span className="block truncate text-[11.5px] leading-4 text-ink-3">{t("layout.all_agencies_users")}</span>
              </span>
            </div>
          </div>
        )}

        <nav aria-label={t("layout.platform")} className="flex-1 space-y-0.5 overflow-y-auto px-3 py-2 custom-scrollbar">
          {!collapsed && <p className="eyebrow px-2.5 pb-1.5">{t("layout.platform")}</p>}
          {platformNavItems.map((item) => renderNavItem(item, false))}
        </nav>

        <div className="flex-shrink-0 border-t border-line p-3">
          {agencyRow(false)}
        </div>
      </aside>

      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent data-theme={navTheme} side="left" aria-describedby={undefined} className="flex w-72 flex-col border-r border-line bg-surface-1 p-0 font-sans text-ink">
          <SheetTitle className="sr-only">{t("layout.nav_menu")}</SheetTitle>
          <div className="flex h-14 flex-shrink-0 items-center px-4">{brand}</div>
          <nav aria-label={t("layout.platform")} className="flex-1 space-y-0.5 overflow-y-auto px-3 py-2">
            <p className="eyebrow px-2.5 pb-1.5">{t("layout.platform")}</p>
            {platformNavItems.map((item) => renderNavItem(item, true))}
          </nav>
          <div className="flex-shrink-0 border-t border-line p-3">
            {agencyRow(true)}
            <div className="flex gap-1.5 sm:hidden"><ThemeToggle /><LanguageMenu /></div>
          </div>
        </SheetContent>
      </Sheet>

      <div className="flex-1 flex flex-col overflow-hidden">
        <header data-theme={navTheme} className="sticky top-0 z-20 flex h-14 flex-shrink-0 items-center justify-between gap-3 border-b border-line bg-canvas px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <button
              aria-label={t("layout.open_nav_menu")}
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink md:hidden"
            >
              <Menu aria-hidden="true" className="h-[18px] w-[18px]" />
            </button>

            <div className="hidden h-8 w-72 items-center gap-2 rounded-lg border border-line bg-surface-1 px-2.5 transition-colors hover:border-line-2 hover:bg-surface-2 focus-within:border-primary/60 sm:flex lg:w-[360px]">
              <Search aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
              <input
                aria-label={t("layout.search_platform")}
                placeholder={t("layout.search_platform_placeholder")}
                className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-4"
              />
              <span className="pointer-events-none rounded border border-line-2 px-1.5 font-mono text-[10.5px] leading-4 text-ink-3">⌘F</span>
            </div>
          </div>

          <div className="flex flex-shrink-0 items-center gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex h-8 items-center gap-2 rounded-lg border border-line bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-2 hover:bg-surface-2"
                >
                  <Building2 aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
                  <span className="hidden sm:inline">{t("layout.switch_to_agency")}</span>
                  <ChevronDown aria-hidden="true" className="h-3 w-3 text-ink-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64 p-1">
                <DropdownMenuLabel className="eyebrow px-2 py-1.5">{t("layout.agency_workspaces")}</DropdownMenuLabel>
                <div className="max-h-56 space-y-0.5 overflow-y-auto">
                  {agencies.map((ag) => (
                    <DropdownMenuItem
                      key={ag.id}
                      onClick={() => handleSwitchToAgency(ag.id)}
                      className="flex cursor-pointer items-center justify-between text-[13px]"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Building2 aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
                        <span className="truncate">{ag.name}</span>
                      </span>
                      <ArrowRight aria-hidden="true" className="h-3 w-3 text-ink-4" />
                    </DropdownMenuItem>
                  ))}
                  {agencies.length === 0 && (
                    <p className="px-3 py-4 text-center text-[13px] text-ink-3">{t("layout.no_agencies")}</p>
                  )}
                </div>
              </DropdownMenuContent>
            </DropdownMenu>

            <span aria-hidden="true" className="mx-1 hidden h-5 w-px bg-line sm:block" />

            <QuickNotesWidget />
            <HelpMenu supportPath="/platform/support" suggestionsPath="/ideas" />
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
                      {(platformUserName(user) || user.email || "P")[0].toUpperCase()}
                    </span>
                    <span className="hidden max-w-[120px] truncate text-[13px] font-medium text-ink-2 lg:block">
                      {platformUserName(user) || user.email?.split("@")[0]}
                    </span>
                    <ChevronDown aria-hidden="true" className="h-3 w-3 text-ink-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60 p-1">
                  <DropdownMenuLabel className="px-2 py-2 font-normal">
                    <p className="truncate text-[13px] font-medium text-ink">{platformUserName(user) || t("layout.platform_owner")}</p>
                    <p className="truncate text-[12px] text-ink-3">{user.email}</p>
                    <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-ink-3">
                      <Shield aria-hidden="true" className="h-3 w-3 text-ink-4" />
                      {t("layout.platform_owner")}
                    </p>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => navigate("/dashboard")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                    <CornerUpLeft aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    <span>{t("switcher.to_agency")}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate("/platform/settings")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                    <Settings aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    <span>{t("layout.platform_nav.settings")}</span>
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

        <PlatformStatusBanner isPlatformAdmin />
        <PlatformMessagesHost />
        <VerifyContactBanner />
        <main className="flex-1 overflow-y-auto bg-canvas">
          <PageErrorBoundary resetKey={location.pathname}>
            <Suspense fallback={<PageLoader />}>
              <Outlet />
            </Suspense>
          </PageErrorBoundary>
        </main>
      </div>
    </div>
  );
}
