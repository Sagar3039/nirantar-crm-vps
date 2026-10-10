import { useState, useEffect } from "react";
import { Outlet, Link, useLocation, useNavigate } from "react-router-dom";
import {
  LayoutDashboard, Building2, Shield, Users, Settings,
  Globe, LogOut, ChevronDown, ArrowRight, Search, Bell, Menu, ChevronLeft, CornerUpLeft
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import { collection, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import QuickNotesWidget from "./QuickNotesWidget";

const platformNavItems = [
  { label: "Platform Overview", icon: LayoutDashboard, path: "/platform/dashboard" },
  { label: "Agencies Management", icon: Shield, path: "/platform/agencies" },
  { label: "All Sub-Accounts", icon: Building2, path: "/platform/sub-accounts" },
  { label: "Global Users & Roles", icon: Users, path: "/platform/users" },
  { label: "Platform Settings", icon: Settings, path: "/platform/settings" },
];

export default function PlatformLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout, setActiveAgencyId } = useAuth();
  const [agencies, setAgencies] = useState([]);
  const [subAccounts, setSubAccounts] = useState([]);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    let isMounted = true;
    const fetchPlatformMeta = async () => {
      try {
        const [agSnap, subSnap] = await Promise.all([
          getDocs(collection(db, "Agency")).catch(() => ({ docs: [] })),
          getDocs(collection(db, "SubAccount")).catch(() => ({ docs: [] })),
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
        {(isMobile || !collapsed) && <span className="flex-1 truncate">{item.label}</span>}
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
      <aside
        className={cn(
          "hidden md:flex flex-col bg-white text-slate-800 border-r border-slate-200/80 flex-shrink-0 transition-all duration-300 z-30 shadow-xs",
          collapsed ? "w-18" : "w-64"
        )}
      >
        <div
          className={cn(
            "flex items-center h-16 px-4 border-b border-slate-100 flex-shrink-0",
            collapsed ? "justify-center" : "justify-between"
          )}
        >
          {!collapsed && (
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-blue-600 rounded-xl flex items-center justify-center flex-shrink-0 shadow-xs text-white">
                <Shield className="w-4 h-4 text-white" />
              </div>
              <div className="flex flex-col">
                <span className="text-sm font-black tracking-tight text-slate-900 leading-none">
                  NIRANTAR
                </span>
                <span className="text-[10px] text-blue-600 font-bold leading-none mt-1 uppercase tracking-wider">
                  Platform Tier
                </span>
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => setCollapsed(!collapsed)}
            className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <Menu className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>

        {!collapsed && (
          <div className="p-3 border-b border-slate-100 flex-shrink-0 bg-slate-50/40">
            <div className="p-2.5 bg-blue-50/80 border border-blue-200/70 rounded-2xl flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold text-xs shadow-xs">
                  <Globe className="w-3.5 h-3.5" />
                </div>
                <div>
                  <p className="text-xs font-bold text-slate-900 leading-tight">Master Console</p>
                  <p className="text-[10px] text-blue-700 font-medium">All Agencies & Users</p>
                </div>
              </div>
              <span className="text-[10px] font-bold bg-blue-600 text-white px-2 py-0.5 rounded-full shadow-2xs">
                Active
              </span>
            </div>
          </div>
        )}

        <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-4 custom-scrollbar">
          <div className="space-y-1">
            {!collapsed && (
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-3 mb-1.5">
                Governance
              </p>
            )}
            {platformNavItems.map((item) => renderNavItem(item, false))}
          </div>
        </nav>

        <div className="p-3 flex-shrink-0 border-t border-slate-100 space-y-2 bg-slate-50/30">
          {!collapsed && (
            <div className="p-3.5 bg-slate-900 border border-slate-800 rounded-2xl text-white shadow-xs space-y-2.5 relative overflow-hidden group">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-lg bg-blue-500/20 flex items-center justify-center">
                  <Building2 className="w-3.5 h-3.5 text-blue-400" />
                </div>
                <p className="text-xs font-bold text-white">Agency Scope</p>
              </div>
              <p className="text-[10px] text-slate-300 leading-relaxed">
                Jump into any agency or sub-account workspace seamlessly.
              </p>
              <button
                type="button"
                onClick={() => {
                  if (agencies.length > 0) setActiveAgencyId(agencies[0].id);
                  navigate("/dashboard");
                }}
                className="w-full py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer flex items-center justify-center gap-1.5"
              >
                <span>Open Agency View</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>
      </aside>

      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent side="left" className="p-0 w-72 bg-white text-slate-800 border-r border-slate-200 flex flex-col font-sans">
          <div className="flex items-center justify-between h-16 px-4 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-blue-600 rounded-xl flex items-center justify-center shadow-xs text-white">
                <Shield className="w-4 h-4 text-white" />
              </div>
              <div className="flex flex-col">
                <span className="text-sm font-black tracking-tight text-slate-900 leading-none">NIRANTAR</span>
                <span className="text-[10px] text-blue-600 font-bold leading-none mt-1 uppercase tracking-wider">Platform Tier</span>
              </div>
            </div>
          </div>
          <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-1">
            {platformNavItems.map((item) => renderNavItem(item, true))}
          </nav>
        </SheetContent>
      </Sheet>

      <div className="flex-1 flex flex-col overflow-hidden">
        <header className="h-16 bg-white/90 border-b border-slate-200/80 backdrop-blur-md flex items-center justify-between px-4 sm:px-6 flex-shrink-0 sticky top-0 z-20">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-2 rounded-xl hover:bg-slate-100 text-slate-700 transition-colors cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>

            <div className="hidden sm:flex items-center gap-2 bg-slate-50 hover:bg-slate-100/80 rounded-2xl px-3.5 py-2 w-72 border border-slate-200/80 transition-all shadow-2xs">
              <Search className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
              <input
                placeholder="Search agencies, users, accounts..."
                className="bg-transparent text-xs text-slate-800 outline-none w-full placeholder:text-slate-400 font-medium"
              />
              <span className="text-[10px] bg-white text-slate-400 border border-slate-200 px-1.5 py-0.5 rounded-md font-mono font-medium shadow-2xs">⌘F</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-all cursor-pointer shadow-2xs"
                >
                  <Building2 className="w-3.5 h-3.5 text-blue-600 flex-shrink-0" />
                  <span className="hidden sm:inline">Switch to Agency</span>
                  <ChevronDown className="w-3 h-3 text-slate-400" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64 p-1.5 rounded-2xl bg-white border-slate-200 shadow-xl">
                <DropdownMenuLabel className="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-2 py-1">
                  Select Agency Workspace
                </DropdownMenuLabel>
                <div className="max-h-56 overflow-y-auto py-1">
                  {agencies.map((ag) => (
                    <DropdownMenuItem
                      key={ag.id}
                      onClick={() => handleSwitchToAgency(ag.id)}
                      className="flex items-center justify-between text-xs py-2 px-2.5 rounded-xl cursor-pointer hover:bg-blue-50 hover:text-blue-700 transition-colors font-medium"
                    >
                      <span className="truncate">{ag.name}</span>
                      <ArrowRight className="w-3 h-3 text-slate-400" />
                    </DropdownMenuItem>
                  ))}
                  {agencies.length === 0 && (
                    <div className="p-3 text-center text-xs text-slate-400">No agencies available</div>
                  )}
                </div>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Quick Notes */}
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
                    className="flex items-center gap-2 pl-2 py-1 pr-2.5 rounded-2xl hover:bg-slate-100/80 transition-colors cursor-pointer"
                  >
                    <div className="w-8 h-8 rounded-xl bg-blue-600 flex items-center justify-center text-xs font-bold text-white shadow-xs">
                      {(user.display_name || user.email || "P")[0].toUpperCase()}
                    </div>
                    <div className="hidden lg:block text-left">
                      <p className="text-xs font-bold text-slate-900 leading-tight truncate max-w-[120px]">
                        {user.display_name || user.email?.split("@")[0]}
                      </p>
                      <p className="text-[10px] text-blue-600 font-semibold truncate max-w-[120px]">
                        Platform Owner
                      </p>
                    </div>
                    <ChevronDown className="w-3 h-3 text-slate-400" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 p-1.5 rounded-2xl bg-white border-slate-200 shadow-xl text-slate-700">
                  <DropdownMenuLabel className="px-2.5 py-2">
                    <p className="text-xs font-bold text-slate-900">{user.display_name || "Platform Owner"}</p>
                    <p className="text-[10px] text-slate-400 truncate">{user.email}</p>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => navigate("/dashboard")}
                    className="text-xs py-2 px-2.5 rounded-xl cursor-pointer hover:bg-slate-50 font-medium"
                  >
                    <CornerUpLeft className="w-3.5 h-3.5 mr-2 text-blue-600" />
                    Switch to Agency View
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => navigate("/platform/settings")}
                    className="text-xs py-2 px-2.5 rounded-xl cursor-pointer hover:bg-slate-50"
                  >
                    <Settings className="w-3.5 h-3.5 mr-2 text-slate-400" />
                    Platform Settings
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={logout}
                    className="text-xs py-2 px-2.5 rounded-xl cursor-pointer text-red-600 hover:bg-red-50"
                  >
                    <LogOut className="w-3.5 h-3.5 mr-2" />
                    Log out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </header>

        <main className="flex-1 overflow-y-auto bg-[#F4F5F7]">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
