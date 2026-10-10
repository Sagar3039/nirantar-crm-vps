import React, { useState } from "react";
import { Puzzle, ArrowRight, PhoneCall, MessageSquare, Mail, CreditCard, Calendar, Zap, Terminal } from "lucide-react";
import { cn } from "@/lib/utils";

export default function IntegrationsEcosystem() {
  const [filter, setFilter] = useState("all");

  const integrations = [
    {
      name: "Twilio Voice (WebRTC)",
      category: "telephony",
      desc: "In-browser dialer, caller ID routing, and call audio recording",
      badge: "Native",
      icon: PhoneCall,
      color: "text-red-400 bg-red-500/10 border-red-500/30"
    },
    {
      name: "Twilio Messaging (SMS/MMS)",
      category: "telephony",
      desc: "2-way SMS with real status callbacks and automated drip triggers",
      badge: "Native",
      icon: MessageSquare,
      color: "text-blue-400 bg-blue-500/10 border-blue-500/30"
    },
    {
      name: "WhatsApp Business API",
      category: "telephony",
      desc: "Official WhatsApp messaging with 24-hour session window detection",
      badge: "Native",
      icon: MessageSquare,
      color: "text-emerald-400 bg-emerald-500/10 border-emerald-500/30"
    },
    {
      name: "Twilio SendGrid V3",
      category: "email",
      desc: "Transactional email API with high inbox delivery & open tracking",
      badge: "Native",
      icon: Mail,
      color: "text-purple-400 bg-purple-500/10 border-purple-500/30"
    },
    {
      name: "Stripe Payments & Billing",
      category: "billing",
      desc: "Instant payment links, subscriptions, invoices and deal triggers",
      badge: "Official",
      icon: CreditCard,
      color: "text-indigo-400 bg-indigo-500/10 border-indigo-500/30"
    },
    {
      name: "Google Calendar & Meet",
      category: "calendar",
      desc: "2-way calendar sync, round-robin booking, and automated invites",
      badge: "Realtime",
      icon: Calendar,
      color: "text-amber-400 bg-amber-500/10 border-amber-500/30"
    },
    {
      name: "Meta / Facebook Lead Ads",
      category: "ads",
      desc: "Instant webhook lead ingestion into subaccounts in &lt; 200ms",
      badge: "Webhook",
      icon: Zap,
      color: "text-cyan-400 bg-cyan-500/10 border-cyan-500/30"
    },
    {
      name: "Cloud Functions & REST API",
      category: "api",
      desc: "Comprehensive HTTPS callable endpoints and outgoing webhooks",
      badge: "V2 API",
      icon: Terminal,
      color: "text-emerald-400 bg-emerald-500/10 border-emerald-500/30"
    }
  ];

  const filtered = filter === "all" ? integrations : integrations.filter(i => i.category === filter);

  return (
    <section className="py-20 lg:py-32 bg-slate-900 border-y border-slate-800/80 text-white relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="text-center max-w-3xl mx-auto space-y-4 mb-14">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/30 text-blue-300 text-xs font-semibold">
            <Puzzle className="w-3.5 h-3.5" />
            <span>Open Integrations Ecosystem</span>
          </div>

          <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-100">
            Plug Into Your Existing Stack
          </h2>

          <p className="text-base sm:text-lg text-slate-400 font-normal">
            Nirantar works seamlessly with industry-standard telecommunications, email infrastructure, billing systems, and ad channels.
          </p>
        </div>

        {/* Filter Pills */}
        <div className="flex items-center gap-2 overflow-x-auto pb-4 mb-8 custom-scrollbar justify-start sm:justify-center">
          {[
            { id: "all", label: "All Integrations" },
            { id: "telephony", label: "Voice & SMS (Twilio)" },
            { id: "email", label: "Email (SendGrid)" },
            { id: "billing", label: "Payments (Stripe)" },
            { id: "ads", label: "Lead Sources" },
            { id: "api", label: "Developer APIs" }
          ].map((cat) => (
            <button
              key={cat.id}
              onClick={() => setFilter(cat.id)}
              className={cn(
                "px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all duration-150 cursor-pointer border",
                filter === cat.id
                  ? "bg-blue-600 text-white border-blue-500 shadow-md shadow-blue-600/20"
                  : "bg-slate-950/60 text-slate-400 border-slate-800 hover:text-white"
              )}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* Cards Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {filtered.map((item, idx) => (
            <div
              key={idx}
              className="p-5 rounded-2xl bg-slate-950/70 border border-slate-800/80 hover:border-blue-500/40 hover:bg-slate-950 transition-all duration-200 group flex flex-col justify-between"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center border", item.color)}>
                    <item.icon className="w-5 h-5" />
                  </div>
                  <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-slate-800 text-slate-300">
                    {item.badge}
                  </span>
                </div>

                <div>
                  <h4 className="text-sm font-bold text-white group-hover:text-blue-300 transition-colors">
                    {item.name}
                  </h4>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                    {item.desc}
                  </p>
                </div>
              </div>

              <div className="pt-4 mt-3 border-t border-slate-800/60 flex items-center text-[11px] font-semibold text-blue-400 group-hover:translate-x-0.5 transition-transform">
                <span>View Integration Docs</span>
                <ArrowRight className="w-3 h-3 ml-1" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
