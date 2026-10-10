import React, { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ChevronDown,
  ArrowRight,
  Menu,
  X,
  PhoneCall,
  MessageSquare,
  GitBranch,
  Zap,
  Mail,
  Building2,
  Briefcase,
  Shield,
  Layers
} from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";

export default function LandingNavbar() {
  const { isAuthenticated, user } = useAuth();
  const navigate = useNavigate();
  const [scrolled, setScrolled] = useState(false);
  const [activeDropdown, setActiveDropdown] = useState(null);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 20);
    };
    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  const handleConsoleClick = () => {
    if (isAuthenticated) {
      if (user?.agency_access || user?.role === "admin") {
        navigate("/dashboard");
      } else if (user?.assigned_subaccounts?.[0]) {
        navigate(`/account/${user.assigned_subaccounts[0]}/launchpad`);
      } else {
        navigate("/dashboard");
      }
    } else {
      navigate("/login");
    }
  };

  const productDropdown = [
    { name: "Omnichannel Conversations", desc: "WhatsApp, 2-Way SMS, Email & WebRTC Voice", href: "#engage", icon: MessageSquare },
    { name: "Sales Pipelines & Deals", desc: "Kanban deal tracking with revenue forecasting", href: "#engage", icon: GitBranch },
    { name: "Twilio Power Dialer", desc: "Browser WebRTC calling with live voicemail drop", href: "#engage", icon: PhoneCall },
    { name: "Workflow Automation", desc: "No-code event triggers and multi-step actions", href: "#automate", icon: Zap },
    { name: "SendGrid Campaigns", desc: "Broadcast email marketing with high deliverability", href: "#engage", icon: Mail },
    { name: "Multi-Tenant Agency OS", desc: "Sub-accounts, snapshots & client permissions", href: "#automate", icon: Building2 },
  ];

  const solutionsDropdown = [
    { name: "High-Velocity Sales Teams", desc: "Speed-to-lead under 45s and click-to-dial", href: "#solutions", icon: Briefcase },
    { name: "Marketing Agencies & Resellers", desc: "Manage 100+ clients with account snapshots", href: "#solutions", icon: Building2 },
    { name: "Growing Small Businesses", desc: "Replace 6 tools with 1 predictable platform", href: "#solutions", icon: Layers },
    { name: "Enterprise Operations", desc: "Granular RBAC, 99.99% SLA & data isolation", href: "#solutions", icon: Shield },
  ];

  return (
    <header
      className={cn(
        "fixed top-0 left-0 right-0 z-50 transition-all duration-200",
        scrolled
          ? "bg-white/90 backdrop-blur-md border-b border-slate-200/80 shadow-xs py-3"
          : "bg-white/70 backdrop-blur-xs py-4 border-b border-slate-100"
      )}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between">
          {/* Left: Brand Emblem + Links */}
          <div className="flex items-center gap-10">
            <Link to="/" className="flex items-center gap-2.5 group">
              <div className="w-8 h-8 rounded-xl bg-blue-600 p-[1px] shadow-sm flex items-center justify-center">
                <div className="w-full h-full bg-white rounded-[11px] flex items-center justify-center">
                  <svg className="w-4 h-4 text-blue-600" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 2C9.5 6 6 9.5 6 14C6 17.31 8.69 20 12 20C15.31 20 18 17.31 18 14C18 9.5 14.5 6 12 2ZM12 18C10.34 18 9 16.66 9 15C9 13 11 11.5 12 9.5C13 11.5 15 13 15 15C15 16.66 13.66 18 12 18Z" />
                  </svg>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-base font-black text-slate-900 tracking-tight">Nirantar</span>
                <span className="text-[10px] font-black text-blue-600 uppercase tracking-widest bg-blue-50 px-1.5 py-0.5 rounded-md border border-blue-100">CRM</span>
              </div>
            </Link>

            {/* Desktop Navigation */}
            <nav className="hidden lg:flex items-center gap-2 text-xs font-semibold text-slate-600">
              {/* Product dropdown */}
              <div
                className="relative"
                onMouseEnter={() => setActiveDropdown("product")}
                onMouseLeave={() => setActiveDropdown(null)}
              >
                <button
                  className={cn(
                    "flex items-center gap-1 px-3 py-1.5 rounded-xl transition-colors cursor-pointer",
                    activeDropdown === "product" ? "text-slate-950 bg-slate-100" : "hover:text-slate-950 hover:bg-slate-50"
                  )}
                >
                  <span>Products</span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                </button>

                {activeDropdown === "product" && (
                  <div className="absolute top-full left-0 mt-2 w-96 bg-white border border-slate-200/90 rounded-2xl p-3 shadow-xl z-50 space-y-1">
                    {productDropdown.map((p, i) => (
                      <a
                        key={i}
                        href={p.href}
                        onClick={() => setActiveDropdown(null)}
                        className="flex items-start gap-3 p-2.5 rounded-xl hover:bg-slate-50 transition-colors group/item"
                      >
                        <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 border border-blue-100 flex items-center justify-center flex-shrink-0 group-hover/item:bg-blue-600 group-hover/item:text-white transition-colors">
                          <p.icon className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-slate-900 group-hover/item:text-blue-600">{p.name}</p>
                          <p className="text-[11px] text-slate-500 leading-tight">{p.desc}</p>
                        </div>
                      </a>
                    ))}
                  </div>
                )}
              </div>

              {/* Solutions dropdown */}
              <div
                className="relative"
                onMouseEnter={() => setActiveDropdown("solutions")}
                onMouseLeave={() => setActiveDropdown(null)}
              >
                <button
                  className={cn(
                    "flex items-center gap-1 px-3 py-1.5 rounded-xl transition-colors cursor-pointer",
                    activeDropdown === "solutions" ? "text-slate-950 bg-slate-100" : "hover:text-slate-950 hover:bg-slate-50"
                  )}
                >
                  <span>Solutions</span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                </button>

                {activeDropdown === "solutions" && (
                  <div className="absolute top-full left-0 mt-2 w-80 bg-white border border-slate-200/90 rounded-2xl p-3 shadow-xl z-50 space-y-1">
                    {solutionsDropdown.map((s, i) => (
                      <a
                        key={i}
                        href={s.href}
                        onClick={() => setActiveDropdown(null)}
                        className="flex items-start gap-3 p-2.5 rounded-xl hover:bg-slate-50 transition-colors group/item"
                      >
                        <div className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 border border-indigo-100 flex items-center justify-center flex-shrink-0 group-hover/item:bg-indigo-600 group-hover/item:text-white transition-colors">
                          <s.icon className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-slate-900 group-hover/item:text-indigo-600">{s.name}</p>
                          <p className="text-[11px] text-slate-500 leading-tight">{s.desc}</p>
                        </div>
                      </a>
                    ))}
                  </div>
                )}
              </div>

              <a href="#integrations" className="px-3 py-1.5 rounded-xl hover:text-slate-950 hover:bg-slate-50 transition-colors">
                Integrations
              </a>

              <a href="#pricing" className="px-3 py-1.5 rounded-xl hover:text-slate-950 hover:bg-slate-50 transition-colors">
                Pricing
              </a>

              <a href="#developers" className="px-3 py-1.5 rounded-xl hover:text-slate-950 hover:bg-slate-50 transition-colors">
                Docs & APIs
              </a>
            </nav>
          </div>

          {/* Right: Search + Sign In + Dark Pill Action Button */}
          <div className="hidden sm:flex items-center gap-3">
            {!isAuthenticated ? (
              <Link
                to="/login"
                className="text-xs font-bold text-slate-700 hover:text-slate-950 px-3 py-2 transition-colors"
              >
                Sign in
              </Link>
            ) : (
              <span className="text-xs text-slate-600 font-medium hidden xl:inline">
                {user?.full_name?.split(" ")[0] || "User"}
              </span>
            )}

            {/* Dark Pill CTA Button (Cusana exact style) */}
            <button
              onClick={handleConsoleClick}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-xs font-bold bg-slate-950 hover:bg-slate-800 text-white transition-all shadow-sm active:scale-95 cursor-pointer font-sans"
            >
              <span>{isAuthenticated ? "Open Console" : "Request Demo"}</span>
              <ArrowRight className="w-3.5 h-3.5 text-slate-300" />
            </button>
          </div>

          {/* Mobile menu toggle */}
          <div className="flex items-center gap-2 lg:hidden">
            <button
              onClick={handleConsoleClick}
              className="px-3 py-1.5 rounded-full text-[11px] font-bold bg-slate-950 text-white sm:hidden"
            >
              Console
            </button>
            <button
              onClick={() => setMobileOpen(!mobileOpen)}
              className="p-1.5 rounded-xl text-slate-600 hover:text-slate-950 hover:bg-slate-100"
            >
              {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="lg:hidden bg-white border-b border-slate-200 px-4 py-4 space-y-3 text-sm text-slate-700 shadow-xl">
          <a href="#engage" onClick={() => setMobileOpen(false)} className="block py-1.5 font-bold hover:text-blue-600">
            Products
          </a>
          <a href="#solutions" onClick={() => setMobileOpen(false)} className="block py-1.5 font-bold hover:text-blue-600">
            Solutions
          </a>
          <a href="#integrations" onClick={() => setMobileOpen(false)} className="block py-1.5 font-bold hover:text-blue-600">
            Integrations
          </a>
          <a href="#pricing" onClick={() => setMobileOpen(false)} className="block py-1.5 font-bold hover:text-blue-600">
            Pricing
          </a>
          <a href="#developers" onClick={() => setMobileOpen(false)} className="block py-1.5 font-bold hover:text-blue-600">
            Developer Docs
          </a>
          <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
            <Link to="/login" onClick={() => setMobileOpen(false)} className="text-xs font-bold text-slate-900">
              Sign In
            </Link>
            <button
              onClick={() => { setMobileOpen(false); handleConsoleClick(); }}
              className="px-5 py-2 rounded-full bg-slate-950 text-white font-bold text-xs"
            >
              Request Demo &gt;
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
