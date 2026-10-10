import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, ArrowUpRight, Download } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";

export default function HeroSection() {
  const { isAuthenticated, user } = useAuth();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState("overview");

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

  return (
    <section className="pt-28 pb-16 lg:pt-36 lg:pb-24 bg-[#FAFAFB] text-slate-900 relative overflow-hidden">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-14 items-center">
          
          {/* Left Column: Headline, Pill, Description, CTAs & Social Proof */}
          <div className="lg:col-span-6 space-y-6 sm:space-y-7 text-left">
            {/* Pill Tag (Cusana style) */}
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-orange-50 border border-orange-200/80 text-orange-700 text-xs font-bold tracking-tight shadow-2xs hover:bg-orange-100 transition-colors cursor-pointer">
              <span className="px-1.5 py-0.5 rounded-full bg-orange-500 text-white text-[10px] font-black uppercase">
                New
              </span>
              <span>Perfectly Organized with New AI Tools</span>
              <ArrowRight className="w-3 h-3 text-orange-600" />
            </div>

            {/* Main Headline with Floating Mini Chart Card */}
            <div className="relative">
              <h1 className="text-4xl sm:text-6xl lg:text-[62px] font-extrabold tracking-tight text-slate-950 leading-[1.08]">
                Turn Customer <br />
                Data into <br />
                <span className="text-orange-500">
                  Sales Success
                </span>
              </h1>

              {/* Floating Mini Glass Stat Card (just like Cusana reference) */}
              <div className="hidden sm:flex absolute right-4 bottom-2 items-center gap-3 p-3 rounded-2xl bg-white/95 border border-slate-200 shadow-xl shadow-slate-900/5 backdrop-blur-md animate-in fade-in slide-in-from-bottom-3 duration-500">
                <div className="space-y-0.5">
                  <span className="text-[10px] text-slate-400 font-semibold block">Deal Overview</span>
                  <div className="flex items-baseline gap-1">
                    <span className="text-sm font-black text-slate-900">$30,148</span>
                    <span className="text-[9px] text-emerald-600 font-bold">+12%</span>
                  </div>
                </div>
                {/* Mini bar chart */}
                <div className="flex items-end gap-1 h-6 pl-1 border-l border-slate-100">
                  <div className="w-1.5 h-3 rounded-full bg-slate-200" />
                  <div className="w-1.5 h-4.5 rounded-full bg-slate-200" />
                  <div className="w-1.5 h-3.5 rounded-full bg-slate-200" />
                  <div className="w-1.5 h-6 rounded-full bg-emerald-500 shadow-xs" />
                </div>
              </div>
            </div>

            {/* Subtitle */}
            <p className="text-base sm:text-lg text-slate-600 font-normal leading-relaxed max-w-xl">
              Manage customer relationships effortlessly with a user-friendly CRM dashboard that centralizes all your key data, Twilio calls, SMS, WhatsApp, and revenue insights.
            </p>

            {/* CTA Buttons */}
            <div className="flex flex-wrap items-center gap-4 pt-1">
              <button
                onClick={handleConsoleClick}
                className="inline-flex items-center justify-center px-7 py-3.5 rounded-2xl text-sm font-bold text-white bg-slate-950 hover:bg-slate-800 shadow-lg shadow-slate-950/15 transition-all duration-150 active:scale-95 cursor-pointer"
              >
                <span>{isAuthenticated ? "Open CRM Console" : "Start 14 Days free trial"}</span>
              </button>

              <a
                href="#engage"
                className="inline-flex items-center gap-1.5 px-5 py-3.5 rounded-2xl text-sm font-bold text-slate-700 hover:text-slate-950 hover:bg-slate-100/80 transition-colors"
              >
                <span>Learn More</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </a>
            </div>

            {/* Social Proof Logos */}
            <div className="pt-8 sm:pt-10 border-t border-slate-200/80 space-y-3">
              <p className="text-xs font-semibold text-slate-400 tracking-wide">
                More than 100+ agencies & revenue teams trust us
              </p>
              <div className="flex flex-wrap items-center gap-6 sm:gap-8 opacity-75 grayscale hover:grayscale-0 transition-all">
                <span className="text-sm font-black tracking-tighter text-slate-800 flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-orange-500" /> HubSpot
                </span>
                <span className="text-sm font-bold tracking-tight text-slate-800">
                  pipedrive
                </span>
                <span className="text-sm font-black tracking-tight text-slate-800 flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600" /> zendesk
                </span>
                <span className="text-sm font-bold tracking-tight text-slate-700 hidden sm:inline">
                  twilio
                </span>
                <span className="text-sm font-bold tracking-tight text-slate-700 hidden sm:inline">
                  stripe
                </span>
              </div>
            </div>
          </div>

          {/* Right Column: Blueprint Schematic Visual Cards Stack (Cusana exact reference) */}
          <div className="lg:col-span-6 relative">
            {/* Blueprint Grid & Corner Crosshairs (+) */}
            <div className="relative p-6 sm:p-10 rounded-3xl bg-white/70 border border-slate-200/90 shadow-2xl shadow-slate-200/60 backdrop-blur-xs">
              
              {/* Corner crosshairs (+) */}
              <span className="absolute -top-2.5 -left-2.5 text-slate-400 font-mono text-xs select-none">+</span>
              <span className="absolute -top-2.5 -right-2.5 text-slate-400 font-mono text-xs select-none">+</span>
              <span className="absolute -bottom-2.5 -left-2.5 text-slate-400 font-mono text-xs select-none">+</span>
              <span className="absolute -bottom-2.5 -right-2.5 text-slate-400 font-mono text-xs select-none">+</span>

              {/* Vertical connector line behind cards */}
              <div className="absolute left-1/2 top-12 bottom-12 w-[1px] bg-slate-200 -translate-x-1/2 pointer-events-none" />

              <div className="space-y-4 sm:space-y-5 relative z-10">
                
                {/* 1. Top Card: Customer Increase Floating Widget */}
                <div className="rounded-2xl bg-white border border-slate-200/90 p-4 sm:p-4.5 shadow-sm flex items-center justify-between gap-4">
                  {/* Overlapping User Avatars */}
                  <div className="flex -space-x-2 overflow-hidden shrink-0">
                    <div className="inline-block h-8 w-8 rounded-full ring-2 ring-white bg-blue-500 text-white font-bold text-xs flex items-center justify-center shadow-xs">
                      SK
                    </div>
                    <div className="inline-block h-8 w-8 rounded-full ring-2 ring-white bg-purple-500 text-white font-bold text-xs flex items-center justify-center shadow-xs">
                      AL
                    </div>
                    <div className="inline-block h-8 w-8 rounded-full ring-2 ring-white bg-emerald-500 text-white font-bold text-xs flex items-center justify-center shadow-xs">
                      EM
                    </div>
                  </div>

                  <div className="text-xs sm:text-sm text-slate-700 font-medium leading-snug">
                    New customers come to your store increased by{" "}
                    <span className="font-extrabold text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded-md border border-emerald-100">
                      +15,400
                    </span>
                  </div>
                </div>

                {/* 2. Middle Main Card: Analytics Overview with Tabs & Chart */}
                <div className="rounded-3xl bg-white border border-slate-200/90 p-5 sm:p-6 shadow-md space-y-4">
                  {/* Tab Selector Header */}
                  <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                    <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-100/80">
                      {["overview", "sales", "order"].map((tab) => (
                        <button
                          key={tab}
                          onClick={() => setActiveTab(tab)}
                          className={`px-3.5 py-1 rounded-lg text-xs font-bold capitalize transition-all cursor-pointer ${
                            activeTab === tab
                              ? "bg-white text-slate-950 shadow-xs"
                              : "text-slate-500 hover:text-slate-800"
                          }`}
                        >
                          {tab}
                        </button>
                      ))}
                    </div>
                    <span className="text-[10px] text-slate-400 font-mono font-medium">Updated 2m ago</span>
                  </div>

                  {/* Stat value & mini charts */}
                  <div className="flex items-end justify-between pt-1">
                    <div className="space-y-1">
                      <div className="flex items-baseline gap-2">
                        <span className="text-3xl sm:text-4xl font-black text-slate-950 tracking-tight">8,458</span>
                        <span className="inline-flex items-center text-xs font-bold text-emerald-600">
                          <ArrowUpRight className="w-3.5 h-3.5" /> 1,124
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 font-medium">
                        Your sales increased this month by around <span className="font-bold text-slate-800">58%</span>
                      </p>
                    </div>

                    {/* Bar Chart Bars (Apr, May, Jun, Jul) */}
                    <div className="flex items-end gap-2 sm:gap-2.5 pb-1">
                      <div className="flex flex-col items-center gap-1.5">
                        <div className="w-3 sm:w-4 h-9 rounded-md bg-slate-200/80" />
                        <span className="text-[10px] font-semibold text-slate-400">Apr</span>
                      </div>
                      <div className="flex flex-col items-center gap-1.5">
                        <div className="w-3 sm:w-4 h-14 rounded-md bg-slate-200/80" />
                        <span className="text-[10px] font-semibold text-slate-400">May</span>
                      </div>
                      <div className="flex flex-col items-center gap-1.5">
                        <div className="w-3 sm:w-4 h-11 rounded-md bg-slate-200/80" />
                        <span className="text-[10px] font-semibold text-slate-400">Jun</span>
                      </div>
                      <div className="flex flex-col items-center gap-1.5">
                        <div className="w-3 sm:w-4 h-18 rounded-md bg-emerald-500 shadow-md shadow-emerald-500/20" />
                        <span className="text-[10px] font-bold text-slate-900">Jul</span>
                      </div>
                    </div>
                  </div>

                  {/* Horizontal mini slider indicator */}
                  <div className="flex items-center justify-center gap-1.5 pt-2 border-t border-slate-100">
                    <span className="w-6 h-1 rounded-full bg-slate-900" />
                    <span className="w-1.5 h-1 rounded-full bg-slate-200" />
                    <span className="w-1.5 h-1 rounded-full bg-slate-200" />
                  </div>
                </div>

                {/* 3. Bottom Card: Total Revenue & Export Data Button */}
                <div className="rounded-2xl bg-white border border-slate-200/90 p-4 sm:p-4.5 shadow-sm flex items-center justify-between gap-4">
                  <div>
                    <span className="text-[11px] text-slate-400 font-semibold uppercase tracking-wider block">Total Revenue</span>
                    <span className="text-xl sm:text-2xl font-black text-slate-950 tracking-tight">$10,850.10</span>
                  </div>

                  <button
                    onClick={handleConsoleClick}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold text-white bg-slate-950 hover:bg-slate-800 transition-all cursor-pointer shadow-xs"
                  >
                    <span>Export Data</span>
                    <Download className="w-3.5 h-3.5 text-slate-300" />
                  </button>
                </div>

              </div>
            </div>
          </div>

        </div>
      </div>
    </section>
  );
}
