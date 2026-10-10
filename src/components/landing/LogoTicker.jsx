import React from "react";
import { TrendingUp, MessageSquare, PhoneCall, Globe, Shield, Zap } from "lucide-react";

export default function LogoTicker() {
  const logos = [
    { name: "Apex Scale Media", sector: "Growth Agency", icon: Zap },
    { name: "Vanguard Capital", sector: "Financial Services", icon: Shield },
    { name: "Stratum Health", sector: "Healthcare Network", icon: Globe },
    { name: "Meridian Real Estate", sector: "Commercial Brokerage", icon: TrendingUp },
    { name: "OmniCore Logistics", sector: "Enterprise Freight", icon: PhoneCall },
    { name: "Aegis Tech Partners", sector: "B2B SaaS", icon: MessageSquare },
  ];

  const metrics = [
    { value: "$1.4B+", label: "Pipeline Value Orchestrated", subtext: "Tracked across active pipelines" },
    { value: "48.2M+", label: "Omnichannel Messages Sent", subtext: "SMS, WhatsApp & SendGrid delivery" },
    { value: "3.8x", label: "Speed-to-Lead Acceleration", subtext: "Average response under 45 seconds" },
    { value: "99.99%", label: "Cloud Uptime & SLA", subtext: "Enterprise data isolation" },
  ];

  return (
    <section className="bg-slate-900 border-y border-slate-800/80 py-12 lg:py-16 text-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center space-y-2 mb-8">
          <p className="text-xs font-bold uppercase tracking-widest text-slate-400">
            Trusted by 5,000+ Fast-Growing Revenue Teams & Marketing Agencies
          </p>
        </div>

        {/* Logo Cards Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-4">
          {logos.map((logo, idx) => (
            <div
              key={idx}
              className="flex flex-col items-center justify-center p-4 rounded-xl bg-slate-950/60 border border-slate-800/80 hover:border-blue-500/40 hover:bg-slate-950 transition-all duration-200 group text-center"
            >
              <logo.icon className="w-5 h-5 text-slate-500 group-hover:text-blue-400 transition-colors mb-1.5" />
              <span className="text-xs font-bold text-slate-300 group-hover:text-white transition-colors">
                {logo.name}
              </span>
              <span className="text-[10px] text-slate-400 font-medium">
                {logo.sector}
              </span>
            </div>
          ))}
        </div>

        {/* High-Impact Proof Stats Strip */}
        <div className="mt-12 pt-10 border-t border-slate-800/80 grid grid-cols-2 lg:grid-cols-4 gap-6 text-center">
          {metrics.map((m, idx) => (
            <div key={idx} className="space-y-1">
              <p className="text-3xl sm:text-4xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-blue-400 via-indigo-300 to-cyan-300 font-mono">
                {m.value}
              </p>
              <p className="text-xs sm:text-sm font-bold text-white">
                {m.label}
              </p>
              <p className="text-[11px] text-slate-400">
                {m.subtext}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
